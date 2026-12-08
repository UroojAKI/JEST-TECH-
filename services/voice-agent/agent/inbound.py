"""A call the customer makes to the helpline, start to finish, as text in and text out.

    session = InboundSession(crm, llm, caller="+919876500001", language="hi")
    reply = await session.start()            # "Thank you for calling ... How can I help you today?"
    reply = await session.handle("मेरे क्लेम का स्टेटस क्या है?")
    ...until reply.end_call

Same interface as CallSession (the renewal call), so agent/voice_call.py runs either.

Stages:
  OPEN    greeted; waiting for the first request.
  VERIFY  the request needs the caller's account: identity is checked by the CRM with
          fixed lines (the bot never sees the right answer). A caller whose number is
          not in our records skips this and gets general help only.
  TALK    the LLM answers from CUSTOMER DATA (after verification) and approved answers,
          and takes actions: book an appointment, register a complaint, arrange a call
          back, record an opt-out, connect to a person, end the call. Every action is
          done by the CRM and confirmed with a fixed line; the call goes on ("anything
          else?") until the customer is done.
  ENDED   the transcript, outcome and actions have been sent to the CRM.

Risky requests (a person, card/OTP, medical/legal/coverage questions) are handled by
fixed rules in every stage (agent/safety.py, inbound rules).
"""
from __future__ import annotations

import json
import re
import time
from datetime import date, datetime, timedelta
from enum import Enum
from pathlib import Path
from typing import Any, Callable, Protocol

import yaml

from agent.faq import FaqEntry, _parse, drafts_allowed
from agent.identity import vehicle_last4, year_of_birth
from agent.inbound_lines import format_when, spoken_reference
from agent.inbound_prompt import build_inbound_prompt, inbound_tools
from agent.prompt import LANG_NAMES
from agent.lines import LANGUAGES, line
from agent.safety import post_check, pre_route, safe_line
from agent.session import _ANY_DIGITS, _CARD_DIGITS, BotReply, strip_greeting

MAX_CUSTOMER_TURNS = 20       # then a person takes over: the bot is not solving it
MAX_SILENCES = 2
MAX_UNCLEAR_ANSWERS = 2
MAX_LLM_ERRORS = 2
MAX_BOOKING_RETRIES = 2       # times the LLM is told a slot is not free, within one customer turn
# The LLM sometimes asks "Would you like a call back?" and takes the action in the same reply.
# For these actions a question means it has not been agreed yet: ask, and act on the answer.
ASK_FIRST_ACTIONS = {"transfer_to_agent", "schedule_callback", "record_opt_out", "end_call"}
ONCE_PER_CALL = {"schedule_callback": "CALLBACK_SCHEDULED", "record_opt_out": "OPTED_OUT",
                 "register_complaint": "COMPLAINT_REGISTERED"}   # more details are kept in the transcript
_ISO_IN_BRACKETS = re.compile(r"\s*\(\d{4}-\d{2}-\d{2}\)")
_LATIN = re.compile(r"[A-Za-z]")
MIN_COMPLAINT_WORDS = 8        # fewer words from the customer than this: ask what happened first

_ISO_DATE = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
_MONTH_NAMES = ("january", "february", "march", "april", "may", "june", "july", "august", "september",
                "october", "november", "december")
_DAY_MONTH = re.compile(r"\b(\d{1,2})\s+(" + "|".join(_MONTH_NAMES) + r")\b(?:\s+(\d{4}))?", re.I)
_CLOCK = re.compile(r"(?<![\d-])(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b\.?|(?<![\d-])(\d{1,2}):(\d{2})", re.I)


def resolve_when(text: str, today: date) -> str | None:
    """The appointment time the LLM wrote, as YYYY-MM-DDTHH:MM, or None if the day or time is unclear.

    The LLM writes it in many ways ("2026-12-08T11:00", "Tuesday 8 December 2026 (2026-12-08) 11:00",
    "tomorrow 3 PM"), so the time is read here rather than trusting one format. A time without AM/PM
    before 8 is afternoon (office hours are daytime): "3:30" -> 15:30.
    """
    text = text or ""
    if m := _ISO_DATE.search(text):
        day, rest = date(int(m[1]), int(m[2]), int(m[3])), text[:m.start()] + " " + text[m.end():]
    elif m := _DAY_MONTH.search(text):
        year = int(m[3]) if m[3] else today.year
        day = date(year, _MONTH_NAMES.index(m[2].lower()) + 1, int(m[1]))
        if not m[3] and day < today:
            day = day.replace(year=year + 1)
        rest = text[:m.start()] + " " + text[m.end():]
    elif re.search(r"\btomorrow\b", text, re.I):
        day, rest = today + timedelta(days=1), text
    elif re.search(r"\btoday\b", text, re.I):
        day, rest = today, text
    else:
        return None
    t = _CLOCK.search(rest.replace("T", " "))
    if not t:
        return None
    if t[1]:
        hour, minute = int(t[1]) % 12 + (12 if t[3].lower() == "p" else 0), int(t[2] or 0)
    else:
        hour, minute = int(t[4]), int(t[5])
        hour += 12 if hour < 8 else 0
    if hour > 23 or minute > 59:
        return None
    return f"{day.isoformat()}T{hour:02d}:{minute:02d}"


def _category(value: Any) -> str:
    """The complaint categories the CRM accepts; anything else is OTHER."""
    value = str(value or "").upper()
    return value if value in ("SERVICE", "CLAIM", "POLICY", "PAYMENT") else "OTHER"


def _today(context: dict) -> date:
    m = _ISO_DATE.search(str(context.get("today") or ""))
    return date(int(m[1]), int(m[2]), int(m[3])) if m else date.today()

# ---- the customer is done: "Okay, thank you, bye", "बस इतना ही", "ಸರಿ ಧನ್ಯವಾದ"
# A reply made only of these words ends the call with the goodbye line, instead of trusting the LLM
# to call end_call (it sometimes says goodbye and leaves the line open). FINAL words end the call at
# any time; POLITE words ("thanks", "okay") only after "anything else?" or a reply that asked nothing,
# because "okay, thanks" can also mean yes to "Shall I book 11:30?".
_FINAL = ("bye bye", "bye-bye", "goodbye", "good bye", "bye", "that's all", "thats all", "that is all", "that's it",
          "nothing else", "nothing more", "no more questions",
          "बस इतना ही", "इतना ही", "और कुछ नहीं", "बाय", "अलविदा", "bas itna hi", "aur kuch nahi",
          "ಅಷ್ಟೇ", "ಬೇರೆ ಏನೂ ಇಲ್ಲ", "ಬೇರೇನೂ ಇಲ್ಲ", "ಬೈ",
          "அவ்வளவுதான்", "அவ்வளவு தான்", "வேற ஒன்னும் இல்ல", "வேறு எதுவும் இல்லை", "வேறு ஒன்றும் இல்லை", "பை")
_POLITE = ("thank you so much", "thank you very much", "thank you", "thanks a lot", "thanks", "thank u", "okay", "ok",
           "alright", "all right", "fine", "great", "have a nice day", "have a good day", "you too", "no", "nope",
           "धन्यवाद", "शुक्रिया", "थैंक यू", "थैंक्स", "ठीक है", "ओके", "अच्छा", "जी", "नहीं", "बस", "नमस्ते",
           "dhanyavaad", "shukriya", "theek hai", "thik hai", "nahi", "bas", "namaste",
           "ಧನ್ಯವಾದಗಳು", "ಧನ್ಯವಾದ", "ಥ್ಯಾಂಕ್ಸ್", "ಥ್ಯಾಂಕ್ ಯೂ", "ಸರಿ", "ಓಕೆ", "ಇಲ್ಲ",
           "மிக்க நன்றி", "ரொம்ப நன்றி", "நன்றி", "தேங்க்ஸ்", "தேங்க் யூ", "சரி", "ஓகே", "இல்லை", "இல்ல")
_CLOSING_PUNCT = re.compile(r"[.,!?।;:'\"()-]+")


def closing_kind(text: str) -> str | None:
    """'final' or 'polite' if the customer only said goodbye/thanks words, else None."""
    rest = f" {' '.join(_CLOSING_PUNCT.sub(' ', text.lower()).split())} "
    found: set[str] = set()
    for kind, words in (("final", _FINAL), ("polite", _POLITE)):
        for w in sorted(words, key=len, reverse=True):
            needle = f" {' '.join(_CLOSING_PUNCT.sub(' ', w).split())} "
            while needle in rest:
                rest = rest.replace(needle, " ", 1)
                found.add(kind)
    if rest.strip() or not found:
        return None
    return "final" if "final" in found else "polite"


# ---- a known caller who only wants a call back ("call me tomorrow evening") is not asked to verify:
# a call back to the number they are calling from touches nothing in their account.
_CALLBACK_REQUEST = re.compile("|".join((
    r"\bcall (me )?back\b", r"\bcallback\b", r"\bcall me (later|tomorrow|tonight|after|in the|at|on|next)\b",
    r"(कॉल|फ़ोन|फोन) (कर )?(दीजिए|दीजिये|कीजिए|कीजिये|करिए|करियेगा|कर देना|करें)", r"कॉल ?बैक",
    r"वापस (कॉल|फ़ोन|फोन)", r"\bcall (kar|kariye|kijiye|back)",
    r"(ಕರೆ|ಕಾಲ್|ಫೋನ್) ಮಾಡುತ್ತೀರಾ", r"(ಕರೆ|ಕಾಲ್|ಫೋನ್) ಮಾಡಿ\s*(ಪ್ಲೀಸ್)?\s*[.?!]?\s*$", r"ಕಾಲ್ ?ಬ್ಯಾಕ್", r"ವಾಪಸ್ (ಕರೆ|ಕಾಲ್)",
    r"(கால்|போன்) (பண்ணுங்க|பண்ண முடியுமா|செய்யுங்கள்|செய்ய முடியுமா)", r"கால் ?பேக்",
    r"அழைக்க முடியுமா", r"அழையுங்கள்", r"அழைக்கவும்", r"கூப்பிடுங்க",
)), re.I)

# ---- did the customer say when? A day or a time, in their own words, before anything is booked.
_TIME_WORDS = re.compile("|".join((
    r"(?<!\d)\d{1,2}(?!\d)", r"\b(today|tomorrow|morning|afternoon|evening|noon|monday|tuesday|wednesday|thursday|"
    r"friday|saturday|sunday|next week|o'?clock)\b",
    r"आज", r"कल", r"परसों", r"सुबह", r"दोपहर", r"शाम", r"बजे", r"(सोम|मंगल|बुध|गुरु|शुक्र|शनि|रवि)वार",
    r"\b(aaj|kal|parso|subah|dopahar|shaam|baje)\b",
    r"ಇಂದು", r"ಇವತ್ತು", r"ನಾಳೆ", r"ನಾಡಿದ್ದು", r"ಬೆಳಿಗ್ಗೆ", r"ಮಧ್ಯಾಹ್ನ", r"ಸಂಜೆ", r"ಗಂಟೆ", r"ವಾರ",
    r"இன்று", r"இன்னைக்கு", r"நாளை", r"நாளைக்கு", r"காலை", r"மதியம்", r"மாலை", r"சாயங்காலம்", r"மணி", r"கிழமை",
)), re.I)

_CLOCK_WORDS = re.compile(r"(?<!\d)\d{1,2}(?!\d)|\b(noon|midday)\b", re.I)

FAQ_FILE = Path(__file__).with_name("faq_inbound.yaml")


class Stage(Enum):
    NEW = "new"
    OPEN = "open"
    VERIFY = "verify"
    TALK = "talk"
    ENDED = "ended"


class InboundCrm(Protocol):
    async def lookup_caller(self, phone: str, language: str) -> dict: ...
    async def verify(self, call_id: str, **answer: str | None) -> dict: ...
    async def get_customer_context(self, call_id: str) -> dict: ...
    async def book_appointment(self, call_id: str, *, when: str, mode: str, purpose: str) -> dict: ...
    async def register_complaint(self, call_id: str, *, summary: str, category: str) -> dict: ...
    async def schedule_callback(self, call_id: str, *, when: str) -> dict: ...
    async def record_opt_out(self, call_id: str) -> dict: ...
    async def send_event(self, call_id: str, event: dict) -> dict: ...


def inbound_faq(context: dict, language: str, allow_draft: bool | None = None) -> dict[str, FaqEntry]:
    """Approved helpline answers: the CRM's list if it sends one, else agent/faq_inbound.yaml."""
    if allow_draft is None:
        allow_draft = drafts_allowed()
    crm_list = context.get("faq")
    if crm_list:
        entries = _parse(crm_list, approved_by_source=True)
    else:
        entries = _parse(yaml.safe_load(FAQ_FILE.read_text(encoding="utf-8")) or [], approved_by_source=False)
    return {e.id: e for e in entries if (e.approved or allow_draft) and e.answers.get(language)}


class InboundSession:
    def __init__(self, crm: InboundCrm, llm: Any, *, caller: str, language: str,
                 clock: Callable[[], float] = time.monotonic, faq_allow_draft: bool | None = None):
        self.crm, self.llm, self.caller = crm, llm, caller
        self.language = language if language in LANGUAGES else "en"
        self.clock = clock
        self._faq_allow_draft = faq_allow_draft
        self.stage = Stage.NEW
        self.call_id = ""
        self.context: dict = {}
        self.verified = False
        self.messages: list[dict] = []
        self.turns: list[dict] = []
        self.actions: list[dict] = []
        self.faq: dict[str, FaqEntry] = {}
        self.outcome: str | None = None
        self.unsent_event: dict | None = None
        self._pending_request = ""
        self._asked_about = ""        # the action the bot asked the customer to agree to, last turn
        self._complaint_details_asked = False     # we asked "what happened?": the next answer is the complaint
        self._silences = self._unclear = self._llm_errors = self._customer_turns = 0
        self._started = 0.0

    @property
    def ended(self) -> bool:
        return self.stage is Stage.ENDED

    # ------------------------------------------------------------------ public

    async def start(self) -> BotReply:
        if self.stage is not Stage.NEW:
            raise RuntimeError("call already started")
        self._started = self.clock()
        self.context = await self.crm.lookup_caller(self.caller, self.language)
        self.call_id = self.context.get("call_id", "")
        self.faq = inbound_faq(self.context, self.language, self._faq_allow_draft)
        await self._send({"type": "CALL_ANSWERED", "direction": "INBOUND"})
        self.stage = Stage.OPEN
        return self._say(self._line("in_greeting"))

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

        routed = pre_route(utterance, self.language, self.context, inbound=True)
        is_card = bool(routed and routed.rule == "card_or_otp")
        heard = _CARD_DIGITS.sub("[redacted]", utterance)
        heard = _ANY_DIGITS.sub("[redacted]", heard) if is_card else heard
        self._record("CUSTOMER", heard)

        if routed and routed.tool_calls and routed.tool_calls[0]["name"] == "transfer_to_agent":
            return await self._act(routed.tool_calls, flags=(f"pre_route:{routed.rule}",), started=t0)
        if self._customer_turns > MAX_CUSTOMER_TURNS:
            return await self._end("TRANSFERRED", self._line("close_TRANSFERRED"), reason="turn_limit",
                                   tool="transfer_to_agent")

        if self.stage is Stage.VERIFY:
            if is_card:
                return self._say(self._ask_identity(), flags=("pre_route:card_or_otp",), started=t0)
            if routed and routed.text:
                return self._say(f"{routed.text} {self._ask_identity()}", flags=(f"pre_route:{routed.rule}",),
                                 started=t0)
            return await self._verify(heard, started=t0)

        if routed and routed.tool_calls:     # opt-out or call back said outright: the account is needed
            if self.stage is Stage.OPEN and self._needs_verification():
                return self._ask_to_verify(heard, started=t0)
            if self.stage is Stage.TALK:
                self.messages.append({"role": "user", "content": heard})
            return await self._act(routed.tool_calls, flags=(f"pre_route:{routed.rule}",), started=t0)

        if self.stage is Stage.OPEN:
            if routed and routed.text:       # "Are you a robot?", card/OTP warning: answer, keep listening
                return self._say(routed.text, flags=(f"pre_route:{routed.rule}",), started=t0)
            if self._needs_verification() and not _CALLBACK_REQUEST.search(heard):
                return self._ask_to_verify(heard, started=t0)
            self._begin_talk(verified=False)

        # ---- TALK
        if not routed and self._customer_is_done(heard):
            return await self._end(self._summary_outcome("RESOLVED"), self._line("in_goodbye"), tool="end_call",
                                   flags=("pre_route:goodbye",), started=t0)
        self.messages.append({"role": "user", "content": heard})
        if routed and routed.text:
            return self._say(routed.text, flags=(f"pre_route:{routed.rule}",), started=t0, to_llm=True)
        return await self._llm_turn(started=t0)

    async def hangup(self, reason: str = "customer_hung_up") -> None:
        if self.stage is Stage.NEW:
            self.stage = Stage.ENDED
            return
        if not self.ended:
            await self._end(self._summary_outcome("NO_OUTCOME"), "", reason=reason)

    # ------------------------------------------------------------------ identity

    def _needs_verification(self) -> bool:
        """A known caller is verified before anything is said or done about their account."""
        return bool(self.context.get("found") and (self.context.get("verification") or {}).get("method"))

    def _ask_to_verify(self, request: str, started: float) -> BotReply:
        self._pending_request = request
        self.stage = Stage.VERIFY
        return self._say(f"{self._line('in_verify_first')} {self._ask_identity()}", started=started)

    def _ask_identity(self) -> str:
        method = (self.context.get("verification") or {}).get("method")
        return self._line("ask_vehicle_last4" if method == "VEHICLE_LAST4" else "ask_year_of_birth")

    async def _verify(self, heard: str, started: float) -> BotReply:
        method = (self.context.get("verification") or {}).get("method")
        answer = {"vehicle_last4": vehicle_last4(heard)} if method == "VEHICLE_LAST4" \
            else {"year_of_birth": year_of_birth(heard)}
        if not any(answer.values()):
            self._unclear += 1
            if self._unclear > MAX_UNCLEAR_ANSWERS:
                return await self._end("TRANSFERRED", self._line("in_verify_failed"), reason="identity_answer_unclear",
                                       tool="transfer_to_agent")
            return self._say(self._line("verify_unclear"), flags=("identity_unclear",), started=started)
        try:
            result = await self.crm.verify(self.call_id, **answer)
        except Exception:
            return await self._end("TRANSFERRED", self._line("in_action_failed"), reason="crm_verify_error",
                                   tool="transfer_to_agent")
        if not result.get("verified"):
            if result.get("attemptsLeft", 0) > 0:
                return self._say(self._line("verify_retry"), flags=("identity_mismatch",), started=started)
            return await self._end("TRANSFERRED", self._line("in_verify_failed"), reason="identity_mismatch",
                                   tool="transfer_to_agent")
        try:
            self.context = {**self.context, **await self.crm.get_customer_context(self.call_id)}
        except Exception:
            return await self._end("TRANSFERRED", self._line("in_action_failed"), reason="crm_context_error",
                                   tool="transfer_to_agent")
        self.verified = True
        await self._send({"type": "VERIFIED"})
        self._begin_talk(verified=True)
        # Now answer what they asked for in the first place.
        self.messages.append({"role": "user", "content": self._pending_request})
        thanks = self._line("in_verified", name=(self.context.get("customer") or {}).get("name") or "")
        routed = pre_route(self._pending_request, self.language, self.context, inbound=True)
        if routed and routed.tool_calls:     # e.g. "don't call me again": a fixed action, not the LLM
            return await self._act(routed.tool_calls, flags=(f"pre_route:{routed.rule}",), started=started,
                                   prefix=thanks)
        return await self._llm_turn(started=started, prefix=thanks)

    # ------------------------------------------------------------------ talk

    def _begin_talk(self, verified: bool) -> None:
        self.stage = Stage.TALK
        self.faq = inbound_faq(self.context, self.language, self._faq_allow_draft)
        self._tools = inbound_tools(verified, self.faq)
        prompt = build_inbound_prompt(self.context, self.language, verified=verified,
                                      tool_mode=getattr(self.llm, "tool_mode", "native"), faq=self.faq,
                                      known=bool(self.context.get("found")))
        history = [m for m in self.messages if m["role"] != "system"]
        self.messages = [{"role": "system", "content": prompt}, *history]

    async def _llm_turn(self, started: float, prefix: str = "", retries: int = 0) -> BotReply:
        result = await self.llm.reply(self.messages, self._tools)
        if (result.error or not (result.text or result.tool_calls)) and not retries:
            result = await self.llm.reply(self.messages, self._tools)     # one quick retry: usually a glitch
        if result.error:
            self._llm_errors += 1
            if self._llm_errors >= MAX_LLM_ERRORS:
                return await self._end("TRANSFERRED", self._line("in_action_failed"), reason="llm_unavailable",
                                       tool="transfer_to_agent")
            return self._say(f"{prefix} {safe_line('fallback', self.language)}".strip(), flags=("llm_error",),
                             started=started, to_llm=True)
        tool_calls, asked_first = result.tool_calls, False
        name = tool_calls[0]["name"] if tool_calls else ""
        already_asked, self._asked_about = self._asked_about, ""
        said = self._last_customer_words()
        asked_for_callback = bool(_CALLBACK_REQUEST.search(said))
        # "Call me back this evening" said outright: do it, even if the LLM only talked about it or asked
        # "Shall I?" (the customer then says bye and the call back is lost). It may still pick a phone
        # appointment instead: that is also an answer.
        if not retries and asked_for_callback and _TIME_WORDS.search(said) and name in ("", "schedule_callback") \
                and not any(a["type"] == "CALLBACK_SCHEDULED" for a in self.actions):
            if not name:
                tool_calls = [{"name": "schedule_callback", "arguments": json.dumps({"when": said}, ensure_ascii=False)}]
            name, already_asked = "schedule_callback", "customer asked"
        # Asked once already: the customer has answered, so act (the LLM may pick a different
        # action than it offered, e.g. a call back instead of a transfer: that is their answer).
        if name in ASK_FIRST_ACTIONS and not already_asked and (result.text or "").rstrip().endswith("?"):
            tool_calls, asked_first = [], True
            self._asked_about = name          # if it asks again after the customer's answer, act
        if name in ONCE_PER_CALL and any(a["type"] == ONCE_PER_CALL[name] for a in self.actions):
            if retries >= 1:
                return self._say(f"{prefix} {self._line('in_anything_else')}".strip(), flags=("repeat_action",),
                                 started=started, to_llm=True)
            self.messages.append({"role": "user", "content": f"(SYSTEM: {name} is already done on this call. "
                                  "Do not do it again. Answer the customer's last message.)"})
            return await self._llm_turn(started=started, prefix=prefix, retries=retries + 1)
        if self._complaint_details_asked and name not in ("register_complaint", "transfer_to_agent"):
            # We asked "what happened?" and they told us: that is the complaint, whatever the LLM thinks.
            if not retries:
                self.messages.append({"role": "user", "content": "(SYSTEM: the customer has just described their "
                                      "complaint. Call register_complaint now with an English summary of it.)"})
                return await self._llm_turn(started=started, prefix=prefix, retries=retries + 1)
            tool_calls = [{"name": "register_complaint", "arguments": json.dumps(
                {"summary": said[:300], "category": "OTHER"}, ensure_ascii=False)}]
        self._complaint_details_asked = False
        checked = post_check(result.text, tool_calls, self.context, self.language, inbound=True)
        if "wrong_script" in checked.flags and not retries:      # e.g. English instead of Kannada: once more
            self.messages.append({"role": "user", "content": f"(SYSTEM: reply again, in "
                                  f"{LANG_NAMES.get(self.language, 'English')} script only.)"})
            reply = await self._llm_turn(started=started, prefix=prefix, retries=1)
            self.messages = [m for m in self.messages if not m["content"].startswith("(SYSTEM: reply again")]
            return reply
        if asked_first:
            checked.flags.append("asked_before_acting")
        if checked.tool_calls:
            return await self._act(checked.tool_calls, flags=tuple(checked.flags), started=started,
                                   prefix=prefix, retries=retries)
        text = strip_greeting(checked.text)
        return self._say(f"{prefix} {text}".strip(), flags=tuple(checked.flags), started=started,
                         to_llm=True, llm_text=text)

    async def _act(self, tool_calls: list[dict], flags: tuple[str, ...], started: float,
                   prefix: str = "", retries: int = 0) -> BotReply:
        call = tool_calls[0]
        name = call["name"]
        try:
            args = json.loads(call.get("arguments") or "{}")
        except ValueError:
            args = {}
        if name in self.faq:                  # the LLM sometimes names the answer itself as the action
            name, args = "answer_faq", {"id": name}
        flags = flags + (f"action:{name}",)

        if name == "transfer_to_agent":
            return await self._end("TRANSFERRED", self._line("close_TRANSFERRED"), tool=name, flags=flags,
                                   reason=str(args.get("reason") or "")[:80] or None, started=started)
        if name == "end_call":
            return await self._end(self._summary_outcome("RESOLVED"), self._line("in_goodbye"), tool=name,
                                   flags=flags, started=started)
        if name == "answer_faq":
            entry = self.faq.get(str(args.get("id")))
            if not entry:
                return self._say(f"{prefix} {safe_line('fallback', self.language)}".strip(),
                                 flags=flags + ("unknown_faq",), started=started, to_llm=True)
            text = entry.answers[self.language]
            if not text.rstrip().endswith("?"):
                text = f"{text} {self._line('in_anything_else')}"
            return self._say(f"{prefix} {text}".strip(), flags=flags, started=started, to_llm=True, llm_text=text)

        # Everything below changes something in the CRM: only for a verified caller,
        # except a call back to the number they are calling from.
        if not self.verified and name != "schedule_callback":
            return self._say(f"{prefix} {safe_line('fallback', self.language)}".strip(),
                             flags=flags + ("needs_verification",), started=started, to_llm=True)
        try:
            if name == "book_appointment":
                return await self._book(args, flags, started, prefix, retries)
            if name == "register_complaint":
                said = " ".join(m["content"] for m in self.messages if m["role"] == "user"
                                and not m["content"].startswith("(SYSTEM"))
                if len(said.split()) < MIN_COMPLAINT_WORDS:     # "I want to complain": hear it first
                    self._complaint_details_asked = True
                    return self._say(f"{prefix} {self._line('in_complaint_ask')}".strip(),
                                     flags=flags + ("complaint_details_asked",), started=started, to_llm=True)
                res = await self.crm.register_complaint(self.call_id, summary=str(args.get("summary") or "")[:300],
                                                        category=_category(args.get("category")))
                self._did("COMPLAINT_REGISTERED", reference=res["reference"])
                text = self._line("in_complaint", reference=spoken_reference(res["reference"]),
                                  hours=str(res.get("response_hours", 24)))
            elif name == "schedule_callback":
                when = _ISO_IN_BRACKETS.sub("", str(args.get("when") or "")).strip()[:80]
                if not self._customer_gave_time():          # the LLM made up "this evening": not the customer's
                    when = ""
                await self.crm.schedule_callback(self.call_id, when=when)
                self._did("CALLBACK_SCHEDULED", when=when or None)
                if not when:
                    text = self._line("in_callback_soon")
                # Their whole sentence, or English words in another language: do not read it back.
                elif when == self._last_customer_words()[:80] or (self.language != "en" and _LATIN.search(when)):
                    text = self._line("in_callback_no_time")
                else:
                    text = self._line("in_callback", when=when)
            elif name == "record_opt_out":
                await self.crm.record_opt_out(self.call_id)
                self._did("OPTED_OUT")
                text = self._line("in_opt_out")
            else:
                return self._say(f"{prefix} {safe_line('fallback', self.language)}".strip(),
                                 flags=flags + ("unknown_action",), started=started, to_llm=True)
        except Exception:
            return await self._end("TRANSFERRED", self._line("in_action_failed"), reason=f"crm_error:{name}",
                                   tool="transfer_to_agent", flags=flags, started=started)
        return self._say(f"{prefix} {text}".strip(), flags=flags, tool=name, started=started, to_llm=True,
                         llm_text=text)

    async def _book(self, args: dict, flags: tuple[str, ...], started: float, prefix: str,
                    retries: int) -> BotReply:
        if not self._customer_gave_time(clock=True):    # the LLM picked a time the customer never said
            said = self._last_customer_words()
            if _CALLBACK_REQUEST.search(said):          # "call me tomorrow afternoon": a call back, no fixed time
                return await self._act([{"name": "schedule_callback",
                                         "arguments": json.dumps({"when": said}, ensure_ascii=False)}],
                                       flags=flags + ("callback_not_appointment",), started=started, prefix=prefix)
            return self._say(f"{prefix} {self._line('in_appointment_ask_time')}".strip(),
                             flags=flags + ("appointment_time_asked",), started=started, to_llm=True)
        mode = args.get("mode") if args.get("mode") in ("PHONE", "OFFICE_VISIT") else "PHONE"
        when = resolve_when(str(args.get("when") or ""), _today(self.context))
        if not when:
            self.messages.append({"role": "user", "content": "(SYSTEM: the appointment was NOT booked: the day "
                                  "and time are not clear. Ask the customer which day and time they want.)"})
            if retries >= MAX_BOOKING_RETRIES:
                return await self._end("TRANSFERRED", self._line("in_action_failed"), reason="booking_failed",
                                       tool="transfer_to_agent", flags=flags, started=started)
            return await self._llm_turn(started=started, prefix=prefix, retries=retries + 1)
        res = await self.crm.book_appointment(self.call_id, when=when, mode=mode,
                                              purpose=str(args.get("purpose") or "")[:120])
        if res.get("ok"):
            when = format_when(datetime.fromisoformat(res["when"]), self.language)
            self._did("APPOINTMENT_BOOKED", when=res["when"], mode=mode, reference=res.get("reference"))
            text = self._line(f"in_appointment_{mode}", when=when)
            return self._say(f"{prefix} {text}".strip(), flags=flags, tool="book_appointment", started=started,
                             to_llm=True, llm_text=text)
        # Not free: the LLM is told why and which times are free, and asks the customer again.
        free = [format_when(datetime.fromisoformat(s), "en") + f" ({s})" for s in res.get("suggestions", [])]
        self.context.setdefault("appointments", {})["free_times_offered"] = free     # numbers it may now say
        self.messages.append({"role": "user", "content":
                              f"(SYSTEM: the appointment was NOT booked: {res.get('reason', 'not available')} "
                              f"Free times: {'; '.join(free) or 'none soon'}. Tell the customer briefly and ask "
                              f"which time they want. Do not book until they choose.)"})
        if retries >= MAX_BOOKING_RETRIES:
            return await self._end("TRANSFERRED", self._line("in_action_failed"), reason="booking_failed",
                                   tool="transfer_to_agent", flags=flags, started=started)
        return await self._llm_turn(started=started, prefix=prefix, retries=retries + 1)

    # ------------------------------------------------------------------ helpers

    def _customer_is_done(self, heard: str) -> bool:
        kind = closing_kind(heard)
        if kind != "polite":
            return kind == "final"
        last = next((t["text"] for t in reversed(self.turns) if t["speaker"] == "BOT"), "")
        return not last.rstrip().endswith("?") or last.rstrip().endswith(self._line("in_anything_else"))

    def _last_customer_words(self) -> str:
        return next((m["content"] for m in reversed(self.messages)
                     if m["role"] == "user" and not m["content"].startswith("(SYSTEM")), "")

    def _customer_gave_time(self, clock: bool = False) -> bool:
        """Did the customer say when (a day or time)? clock=True: an hour ("at 3", "11:30", "noon")."""
        rx = _CLOCK_WORDS if clock else _TIME_WORDS
        return any(rx.search(m["content"]) for m in self.messages
                   if m["role"] == "user" and not m["content"].startswith("(SYSTEM"))

    def _did(self, kind: str, **details: Any) -> None:
        self.actions.append({"type": kind, **{k: v for k, v in details.items() if v is not None}})

    def _summary_outcome(self, default: str) -> str:
        """The call's main outcome: the most important thing that was done on it."""
        kinds = [a["type"] for a in self.actions]
        for kind in ("COMPLAINT_REGISTERED", "APPOINTMENT_BOOKED", "CALLBACK_SCHEDULED", "OPTED_OUT"):
            if kind in kinds:
                return kind
        return default

    def _line(self, key: str, **values: str) -> str:
        return line(key, self.language, broker=self.context.get("broker") or "us", **values)

    def _say(self, text: str, *, flags: tuple[str, ...] = (), started: float | None = None, tool: str | None = None,
             to_llm: bool = False, llm_text: str | None = None) -> BotReply:
        self._record("BOT", text, flags=flags, started=started, tool=tool)
        if to_llm:
            self.messages.append({"role": "assistant", "content": llm_text if llm_text is not None else text})
        return BotReply(text=text, flags=flags, tool=tool)

    async def _end(self, outcome: str, text: str, *, reason: str | None = None, tool: str | None = None,
                   flags: tuple[str, ...] = (), started: float | None = None) -> BotReply:
        self.stage = Stage.ENDED
        self.outcome = outcome
        if text:
            self._record("BOT", text, tool=tool, flags=flags, started=started)
        event = {"type": "CALL_ENDED", "direction": "INBOUND", "outcome": outcome, "verified": self.verified,
                 "durationSeconds": max(0, int(self.clock() - self._started)),
                 "modelVersion": getattr(self.llm, "model", None), "reason": reason,
                 "actions": self.actions, "turns": self.turns[-200:]}
        await self._send({k: v for k, v in event.items() if v is not None}, final=True)
        return BotReply(text=text, end_call=True, transfer=outcome == "TRANSFERRED", outcome=outcome,
                        tool=tool, flags=flags)

    async def _send(self, event: dict, final: bool = False) -> None:
        try:
            await self.crm.send_event(self.call_id, event)
            if final:
                self.unsent_event = None
        except Exception:
            if final:
                self.unsent_event = event

    def _record(self, speaker: str, text: str, *, tool: str | None = None, flags: tuple[str, ...] = (),
                started: float | None = None) -> None:
        turn: dict[str, Any] = {"seq": len(self.turns), "speaker": speaker, "text": text[:2000]}
        if tool:
            turn["toolName"] = tool
        if flags:
            turn["safetyFlags"] = list(flags)[:10]
        if started is not None:
            turn["latencyMs"] = max(0, int((self.clock() - started) * 1000))
        self.turns.append(turn)
