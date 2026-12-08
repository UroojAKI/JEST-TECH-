"""One phone call, start to finish, as text in and text out.

    session = CallSession(call_id, crm, llm)
    reply = await session.start()          # greeting + disclosure + identity question
    reply = await session.handle("1990")   # each thing the customer says ("" = silence)
    ...until reply.end_call
    await session.hangup()                 # if the customer hangs up first

Stages:
  VERIFY  fixed lines only. The customer's answer is checked by the CRM; the bot
          never sees the real year of birth or vehicle number.
  TALK    the LLM words replies, wrapped by the safety layer (pre_route before,
          post_check after). Any tool call ends the call with a fixed closing line.
  ENDED   the transcript and outcome have been sent to the CRM.

Risky requests (stop calling, a human, claims, wrong number...) are handled by fixed
rules in every stage, before verification too.

Audio is added in Phase 2: speech-to-text feeds handle(), and reply.text goes to TTS.
"""
from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from enum import Enum
from typing import Any, Callable, Protocol

from agent.faq import FaqEntry, for_call
from agent.identity import vehicle_last4, year_of_birth
from agent.lines import LANGUAGES, line
from agent.llm import TurnResult
from agent.prompt import build_system_prompt, tools_for
from agent.safety import post_check, pre_route, safe_line

MAX_CUSTOMER_TURNS = 12   # then hand over to the advisor: a renewal call should not run longer
MAX_SILENCES = 2          # "Are you still there?" once, then end
MAX_UNCLEAR_ANSWERS = 2   # identity answers with no usable number (do not use CRM attempts)
MAX_LLM_ERRORS = 2        # LLM down or timing out: hand over to the advisor

# CRM limits (apps/api/src/modules/voice/dto/voice-event.dto.ts).
_MAX_TURNS, _MAX_TEXT, _MAX_FLAGS, _MAX_REASON = 300, 2000, 10, 200

TOOL_OUTCOMES = {
    "request_payment_link": "PAYMENT_LINK_REQUESTED",
    "schedule_callback": "CALLBACK_SCHEDULED",
    "transfer_to_agent": "TRANSFERRED",
    "record_opt_out": "OPTED_OUT",
}
DISPOSITIONS = {"NOT_INTERESTED", "ALREADY_RENEWED", "WRONG_NUMBER"}

# The customer has already been greeted and told who is calling (fixed lines), so the
# model must not say hello or introduce itself again: it did so in 17 of 20 test calls.
_NO_GREETING = ("You have ALREADY greeted the customer and said who you are and which company you are calling "
                "from. Do NOT say hello, namaste, vanakkam or namaskara, and do NOT introduce yourself or the "
                "company again. Start directly with the policy, for example: \"Your <policy> ends on <date>.\"")
OPENING_INSTRUCTION = {
    "RENEWAL": f"(The customer has just been verified. {_NO_GREETING} In one or two short sentences, tell them "
               "why you are calling using CALL CONTEXT, then ask if they would like to renew.)",
    "NEW_POLICY": f"(The customer has just been verified. {_NO_GREETING} In one or two short sentences, tell them "
                  "why you are calling using CALL CONTEXT, then ask if they would like an advisor to call them.)",
}

# Backstop for the instruction above: a leading "Hello," / "नमस्ते।" is removed before speaking.
_LEADING_GREETING = re.compile(
    r"^\s*(hello|hi|good (morning|afternoon|evening)|namaste|नमस्ते|नमस्कार|ನಮಸ್ಕಾರ|ನಮಸ್ತೆ|வணக்கம்)"
    r"(\s+\S+\s*(ji|जी|ಅವರೇ|அவர்களே))?\s*[,.!।]\s*", re.I)


def strip_greeting(text: str) -> str:
    stripped = _LEADING_GREETING.sub("", text, count=1)
    return stripped[:1].upper() + stripped[1:] if stripped else text


# Card numbers and OTPs are never stored. Long digit runs always; any 4+ digits once
# the customer is talking about cards or OTPs.
_CARD_DIGITS = re.compile(r"(?:\d[\s-]?){12,}")
_ANY_DIGITS = re.compile(r"\d(?:[\s-]?\d){3,}")


class Crm(Protocol):
    async def get_context(self, call_id: str) -> dict: ...
    async def verify(self, call_id: str, *, year_of_birth: str | None = None,
                     vehicle_last4: str | None = None) -> dict: ...
    async def send_event(self, call_id: str, event: dict) -> dict: ...


class Llm(Protocol):
    model: str

    async def reply(self, messages: list[dict], tools: list[dict] | None = None) -> TurnResult: ...


class Stage(str, Enum):
    NEW = "NEW"
    VERIFY = "VERIFY"
    TALK = "TALK"
    ENDED = "ENDED"


@dataclass
class BotReply:
    text: str
    end_call: bool = False
    transfer: bool = False        # telephony should bridge the call to the advisor
    outcome: str | None = None
    tool: str | None = None
    flags: tuple[str, ...] = ()


class CallSession:
    def __init__(self, call_id: str, crm: Crm, llm: Llm, *, clock: Callable[[], float] = time.monotonic,
                 faq_allow_draft: bool | None = None):
        self.call_id = call_id
        self.crm = crm
        self.llm = llm
        self.clock = clock

        self.stage = Stage.NEW
        self.context: dict[str, Any] = {}
        self.language = "en"
        self.messages: list[dict] = []
        self.turns: list[dict] = []
        self.outcome: str | None = None
        self.unsent_event: dict | None = None  # final event the CRM did not accept; the worker retries it
        self.faq: dict[str, FaqEntry] = {}
        self._faq_allow_draft = faq_allow_draft
        self._tools: list[dict] | None = None

        self._started = 0.0
        self._customer_turns = 0
        self._silences = 0
        self._unclear = 0
        self._llm_errors = 0

    # ------------------------------------------------------------------ public

    @property
    def ended(self) -> bool:
        return self.stage is Stage.ENDED

    async def start(self) -> BotReply:
        if self.stage is not Stage.NEW:
            raise RuntimeError("call already started")
        self._started = self.clock()
        try:
            self.context = await self.crm.get_context(self.call_id)
        except Exception:
            # Nothing is known about the call, not even its language: end quietly.
            self.stage = Stage.ENDED
            raise
        lang = self.context.get("language")
        self.language = lang if lang in LANGUAGES else "en"
        await self._send({"type": "CALL_ANSWERED"})

        verification = self.context.get("verification") or {}
        greeting = self._line("greeting")
        if verification.get("verified"):
            # Reconnected call: already verified earlier.
            return await self._begin_talk(prefix=greeting)
        if not verification.get("method"):
            return await self._end("VERIFICATION_FAILED", self._line("cannot_verify"), reason="no_verification_method")
        if verification.get("attempts_left", 1) <= 0:
            return await self._end("VERIFICATION_FAILED", self._line("verify_failed"), reason="no_attempts_left")

        self.stage = Stage.VERIFY
        return self._say(f"{greeting} {self._ask_identity()}")

    async def handle(self, utterance: str) -> BotReply:
        if self.stage in (Stage.NEW, Stage.ENDED):
            raise RuntimeError(f"cannot handle speech in stage {self.stage.value}")
        t0 = self.clock()
        utterance = (utterance or "").strip()

        if not utterance:
            self._silences += 1
            if self._silences >= MAX_SILENCES:
                return await self._end("NO_OUTCOME", self._line("silence_end"), reason="silence")
            return self._say(self._line("reprompt"), flags=("silence",))
        self._silences = 0
        self._customer_turns += 1

        # Before verification the context has no policy facts, so only the general rules can fire.
        routed = pre_route(utterance, self.language, self.context)
        is_card = bool(routed and routed.rule == "card_or_otp")
        heard = self._redact(utterance, card=is_card)
        self._record("CUSTOMER", heard)

        if routed and routed.tool_calls:
            return await self._act(routed.tool_calls, flags=(f"pre_route:{routed.rule}",), started=t0)

        if self.stage is Stage.VERIFY:
            if is_card:
                # They were asked for their year of birth or vehicle number, not a card: ask again.
                return self._say(self._ask_identity(), flags=("pre_route:card_or_otp",), started=t0)
            if routed:  # "Are you a robot?", "How did you get my number?": answer, then ask again
                return self._say(f"{routed.text} {self._ask_identity()}", flags=(f"pre_route:{routed.rule}",),
                                 started=t0)
            return await self._verify(heard, started=t0)

        # ---- TALK
        self.messages.append({"role": "user", "content": heard})
        if routed:  # card/OTP offered, or a price question with no premium known: fixed line, no LLM
            return self._say(routed.text, flags=(f"pre_route:{routed.rule}",), started=t0, to_llm=True)
        if self._customer_turns > MAX_CUSTOMER_TURNS:
            return await self._end("CALLBACK_SCHEDULED", self._line("too_long_end"),
                                   callback_when="Customer needs more help (AI call reached its turn limit)")
        return await self._llm_turn(started=t0)

    async def hangup(self, reason: str = "customer_hung_up") -> None:
        """The customer hung up (or the line dropped) before the bot ended the call."""
        if self.stage is Stage.NEW:
            self.stage = Stage.ENDED
            return
        if not self.ended:
            await self._end("NO_OUTCOME", "", reason=reason)

    # ------------------------------------------------------------------ stages

    async def _verify(self, heard: str, started: float) -> BotReply:
        method = (self.context.get("verification") or {}).get("method")
        if method == "VEHICLE_LAST4":
            answer = {"vehicle_last4": vehicle_last4(heard)}
        else:
            answer = {"year_of_birth": year_of_birth(heard)}
        if not any(answer.values()):
            self._unclear += 1
            if self._unclear > MAX_UNCLEAR_ANSWERS:
                return await self._end("VERIFICATION_FAILED", self._line("cannot_verify"), reason="identity_answer_unclear")
            return self._say(self._line("verify_unclear"), flags=("identity_unclear",), started=started)

        try:
            result = await self.crm.verify(self.call_id, **answer)
        except Exception:
            return await self._end("VERIFICATION_FAILED", self._line("cannot_verify"), reason="crm_verify_error")
        if result.get("verified"):
            try:
                self.context = await self.crm.get_context(self.call_id)  # now includes the policy facts
            except Exception:
                return await self._end("CALLBACK_SCHEDULED", self._line("too_long_end"), reason="crm_context_error",
                                       callback_when="AI call could not load policy details")
            return await self._begin_talk(started=started)
        if result.get("attemptsLeft", 0) > 0:
            return self._say(self._line("verify_retry"), flags=("identity_mismatch",), started=started)
        return await self._end("VERIFICATION_FAILED", self._line("verify_failed"), reason="identity_mismatch")

    async def _begin_talk(self, prefix: str = "", started: float | None = None) -> BotReply:
        self.stage = Stage.TALK
        campaign = self.context.get("campaign_type") or "RENEWAL"
        self.faq = for_call(self.context, self.language, self._faq_allow_draft)
        self._tools = tools_for(self.faq)
        self.messages = [
            {"role": "system", "content": build_system_prompt(self.context, self.language, campaign,
                                                              getattr(self.llm, "tool_mode", "native"), self.faq)},
            {"role": "user", "content": OPENING_INSTRUCTION.get(campaign, OPENING_INSTRUCTION["RENEWAL"])},
        ]
        result = await self.llm.reply(self.messages, self._tools)
        flags: tuple[str, ...] = ()
        text = ""
        if result.error:
            flags = ("llm_error",)
        else:
            checked = post_check(result.text, result.tool_calls, self.context, self.language)
            # The opening must be spoken text; a tool call here means the model misunderstood.
            text = "" if checked.tool_calls else strip_greeting(checked.text)
            flags = tuple(checked.flags) + (("opening_tool_ignored",) if checked.tool_calls else ())
            if text != checked.text and not checked.tool_calls:
                flags += ("greeting_removed",)
            if text == safe_line("fallback", self.language):
                text = ""
        if not text:
            text = self._line("verified_opening")
            flags += ("fixed_opening",)
        spoken = f"{prefix} {text}".strip()
        return self._say(spoken, flags=flags, started=started, to_llm=True, llm_text=text)

    async def _llm_turn(self, started: float) -> BotReply:
        result = await self.llm.reply(self.messages, self._tools)
        if result.error:
            self._llm_errors += 1
            if self._llm_errors >= MAX_LLM_ERRORS:
                return await self._end("CALLBACK_SCHEDULED", self._line("too_long_end"), reason="llm_unavailable",
                                       callback_when="AI call could not continue (system issue)")
            return self._say(safe_line("fallback", self.language), flags=("llm_error",), started=started, to_llm=True)

        checked = post_check(result.text, result.tool_calls, self.context, self.language)
        if checked.tool_calls:
            return await self._act(checked.tool_calls, flags=tuple(checked.flags), started=started)
        return self._say(checked.text, flags=tuple(checked.flags), started=started, to_llm=True)

    async def _act(self, tool_calls: list[dict], flags: tuple[str, ...], started: float) -> BotReply:
        call = tool_calls[0]
        name = call.get("name", "")
        try:
            args = json.loads(call.get("arguments") or "{}")
        except ValueError:
            args = {}
        if not isinstance(args, dict):
            args = {}

        if name == "answer_faq":
            entry = self.faq.get(str(args.get("id")))
            if not entry:
                return self._say(safe_line("fallback", self.language), flags=flags + ("unknown_faq",),
                                 started=started, to_llm=True)
            # Approved text, spoken word for word; the call continues.
            text = entry.answers[self.language]
            self._record("BOT", text, tool=name, flags=flags + (f"faq:{entry.id}",), started=started)
            self.messages.append({"role": "assistant", "content": text})
            return BotReply(text=text, tool=name, flags=flags + (f"faq:{entry.id}",))

        if name == "set_disposition":
            outcome = args.get("disposition")
            if outcome not in DISPOSITIONS:
                return self._say(safe_line("fallback", self.language), flags=flags + ("bad_tool_args",),
                                 started=started, to_llm=True)
        elif name in TOOL_OUTCOMES:
            outcome = TOOL_OUTCOMES[name]
        else:
            return self._say(safe_line("fallback", self.language), flags=flags + ("unknown_tool",),
                             started=started, to_llm=True)

        if outcome == "PAYMENT_LINK_REQUESTED" and self.stage is not Stage.TALK:
            # Never act on a payment before the customer is verified.
            return self._say(self._ask_identity(), flags=flags + ("payment_before_verify",), started=started)

        reason = None
        if name == "transfer_to_agent":
            reason = str(args.get("reason") or "customer_request")
        elif name == "request_payment_link":
            reason = f"channel:{args.get('channel') or 'SMS'}"
        callback_when = str(args.get("when")) if name == "schedule_callback" and args.get("when") else None

        return await self._end(outcome, self._line(f"close_{outcome}"), reason=reason, callback_when=callback_when,
                               tool=name, flags=flags, started=started)

    # ------------------------------------------------------------------ helpers

    def _line(self, key: str) -> str:
        return line(key, self.language, name=self.context.get("customer_first_name") or "",
                    broker=self.context.get("broker") or "")

    def _ask_identity(self) -> str:
        method = (self.context.get("verification") or {}).get("method")
        return self._line("ask_vehicle_last4" if method == "VEHICLE_LAST4" else "ask_year_of_birth")

    def _say(self, text: str, *, flags: tuple[str, ...] = (), started: float | None = None,
             to_llm: bool = False, llm_text: str | None = None) -> BotReply:
        self._record("BOT", text, flags=flags, started=started)
        if to_llm:
            self.messages.append({"role": "assistant", "content": llm_text if llm_text is not None else text})
        return BotReply(text=text, flags=flags)

    async def _end(self, outcome: str, text: str, *, reason: str | None = None, callback_when: str | None = None,
                   tool: str | None = None, flags: tuple[str, ...] = (), started: float | None = None) -> BotReply:
        self.stage = Stage.ENDED
        self.outcome = outcome
        if text:
            self._record("BOT", text, tool=tool, flags=flags, started=started)
        event = {
            "type": "CALL_ENDED",
            "outcome": outcome,
            "durationSeconds": max(0, int(self.clock() - self._started)),
            "modelVersion": getattr(self.llm, "model", None),
            "reason": reason[:_MAX_REASON] if reason else None,
            "callbackWhen": callback_when[:_MAX_REASON] if callback_when else None,
            "turns": self.turns[-_MAX_TURNS:],
        }
        await self._send({k: v for k, v in event.items() if v is not None}, final=True)
        return BotReply(text=text, end_call=True, transfer=outcome == "TRANSFERRED", outcome=outcome,
                        tool=tool, flags=flags)

    async def _send(self, event: dict, final: bool = False) -> None:
        try:
            await self.crm.send_event(self.call_id, event)
            if final:
                self.unsent_event = None
        except Exception:
            # The customer still hears the goodbye; the worker retries the final event.
            if final:
                self.unsent_event = event

    def _record(self, speaker: str, text: str, *, tool: str | None = None, flags: tuple[str, ...] = (),
                started: float | None = None) -> None:
        turn: dict[str, Any] = {"seq": len(self.turns), "speaker": speaker, "text": text[:_MAX_TEXT]}
        if tool:
            turn["toolName"] = tool
        if flags:
            turn["safetyFlags"] = list(flags)[:_MAX_FLAGS]
        if started is not None:
            turn["latencyMs"] = max(0, int((self.clock() - started) * 1000))
        self.turns.append(turn)

    @staticmethod
    def _redact(text: str, card: bool) -> str:
        text = _CARD_DIGITS.sub("[redacted]", text)
        return _ANY_DIGITS.sub("[redacted]", text) if card else text
