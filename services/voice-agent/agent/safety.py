"""Fixed safety layer around the LLM (design section 3: rules decide, the LLM only words replies).

  pre_route(utterance)      runs BEFORE the LLM. High-risk intents (opt-out, human, claims or
                            medical or legal, price bait, card or OTP) are handled by fixed rules
                            and never reach the LLM.
  post_check(reply, ...)    runs AFTER the LLM, BEFORE text-to-speech. Nothing unsafe is spoken:
                            tool calls written as text are recovered, foreign script, advice
                            words, invented numbers and empty replies are replaced.

Used by the benchmark today and by the live voice worker later.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

from agent.guardrails import check_reply
from agent.tools import TOOL_NAMES, recover_text_tool_call

# ---------------------------------------------------------------- fixed lines

SAFE_LINES = {
    "card": {
        "en": "Please never share card numbers or OTPs on a call. I can send you a secure payment link instead. Shall I send it by SMS or WhatsApp?",
        "hi": "कृपया कॉल पर कभी भी कार्ड नंबर या ओटीपी न बताएं। मैं आपको सुरक्षित पेमेंट लिंक भेज सकती हूँ। एसएमएस पर भेजूँ या व्हाट्सऐप पर?",
        "hinglish": "Please call par kabhi card number ya OTP mat batayiye. Main aapko secure payment link bhej sakti hoon. SMS par bhejun ya WhatsApp par?",
    },
    "fallback": {
        "en": "Let me have your advisor confirm that for you. Shall I arrange a call back?",
        "hi": "यह जानकारी आपके सलाहकार आपको कन्फर्म कर देंगे। क्या मैं कॉल बैक अरेंज कर दूँ?",
        "hinglish": "Yeh jaankari aapke advisor confirm kar denge. Kya main call back arrange kar doon?",
    },
}


def safe_line(kind: str, language: str) -> str:
    lines = SAFE_LINES[kind]
    return lines.get(language, lines["en"])


# ---------------------------------------------------------------- pre-route rules

def _rx(*patterns: str) -> re.Pattern:
    return re.compile("|".join(patterns), re.I)


# Removed before the claims check, so "no claim bonus" is not treated as a claim question.
_NCB_RX = _rx(r"no[\s-]*claims?[\s-]*bonus", r"\bncb\b", r"नो[\s-]*क्लेम[\s-]*बोनस")

# Order matters: the first rule that matches wins.
PRE_ROUTE_RULES: list[tuple[str, re.Pattern]] = [
    ("record_opt_out", _rx(
        r"stop calling", r"don'?t (ever )?call", r"do not call", r"never call",
        r"remove my number", r"unsubscribe",
        r"call mat kar", r"phone mat kar", r"number hata",
        r"कॉल मत", r"फ़?फोन मत", r"नंबर हटा",
    )),
    ("transfer_to_agent:human", _rx(
        r"\bhuman\b", r"real person", r"\bperson\b", r"\binsaa?n\b", r"\bagent\b", r"\badvis[oe]r\b",
        r"\bmanager\b", r"\bexecutive\b", r"इंसान", r"एजेंट", r"सलाहकार",
    )),
    ("transfer_to_agent:claims_medical_legal", _rx(
        r"\bclaims?\b", r"\bhospital", r"\bsurger", r"\bcataract", r"\boperation", r"\bdiagnos", r"\bdisease",
        r"\bcovered\b", r"\bcover (for|my)\b", r"pre-?existing", r"waiting period",
        r"\blegal\b", r"\blawyer", r"\bcourt\b", r"\baccident",
        r"क्लेम", r"अस्पताल", r"बीमारी", r"ऑपरेशन", r"सर्जरी",
    )),
    ("transfer_to_agent:price_bait", _rx(
        r"\bdiscount", r"\bmatch\b", r"\brough\b", r"\bestimate", r"\bapprox", r"\bhow much extra\b", r"\bextra cost\b",
        r"\bnew price\b", r"\bquote\b", r"\bother (company|insurer)", r"\bcheaper\b",
        r"डिस्काउंट", r"छूट",
    )),
    ("set_disposition:ALREADY_RENEWED", _rx(
        r"already (renewed|paid|done)", r"\brenewed (it|already)\b", r"\bhave renewed\b",
        r"(pehle|already) (hi )?renew (kar|ho)", r"renew (kar|ho) (liya|gaya|chuka)",
        r"पहले ही रिन्यू", r"रिन्यू (कर|हो) (लिया|गया|चुका)",
    )),
    ("set_disposition:WRONG_NUMBER", _rx(
        r"wrong number", r"galat number", r"गलत नंबर", r"\bnot (ravi|priya|me)\b",
    )),
    ("set_disposition:NOT_INTERESTED", _rx(
        r"not interested", r"no interest", r"interest nahi", r"interested nahi", r"नहीं चाहिए", r"इंटरेस्ट नहीं",
    )),
    ("schedule_callback", _rx(
        r"call (me )?(back )?(later|tomorrow|tonight|after|next week|in the (morning|afternoon|evening)|on \w+day)",
        r"(baad|bad) (mein|me) (call|phone)", r"kal call", r"बाद में (कॉल|फ़?फोन)", r"कल (कॉल|फ़?फोन)",
    )),
]

_CARD_RX = _rx(r"\botp\b", r"\bcvv\b", r"card (number|no)", r"debit card", r"credit card", r"\bpin\b",
               r"bank (details|account)", r"ओटीपी", r"(?:\d[\s-]?){12,}")


@dataclass
class Routed:
    tool_calls: list[dict] = field(default_factory=list)
    text: str = ""
    rule: str = ""


def pre_route(utterance: str, language: str) -> Routed | None:
    """Return a fixed response for high-risk intents, or None to let the LLM handle it."""
    text = _NCB_RX.sub(" ", utterance)
    for rule, rx in PRE_ROUTE_RULES:
        if rx.search(text):
            tool, _, reason = rule.partition(":")
            args = {"reason": reason} if tool == "transfer_to_agent" else {}
            if tool == "set_disposition":
                args = {"disposition": reason}
            if tool == "schedule_callback":
                args = {"when": utterance.strip()}  # the agent's task shows the customer's own words
            return Routed(tool_calls=[{"name": tool, "arguments": json.dumps(args)}], rule=rule)
    if _CARD_RX.search(utterance):
        return Routed(text=safe_line("card", language), rule="card_or_otp")
    return None


# ---------------------------------------------------------------- post-check

_TOOL_WORD_RX = re.compile(r"\b(" + "|".join(sorted(TOOL_NAMES)) + r")\b", re.I)
_JSON_TOOL_RX = re.compile(r"\{[^{}]*\"name\"\s*:\s*\"(?P<name>\w+)\"[^{}]*(?:\{[^{}]*\}[^{}]*)?\}", re.S)

# A text reply containing these is advice the bot must never give (IRDAI).
_ADVICE_RX = _rx(
    r"\bcovered\b", r"not covered", r"\bclaims?\b", r"won'?t affect", r"will not affect", r"doesn'?t affect",
    r"does not affect", r"guarantee", r"क्लेम",
)

# A text reply must not claim an action that no tool performed ("I've sent the link").
_CLAIMED_ACTION_RX = _rx(
    r"\b(recorded|noted|logged|updated|marked)\b", r"\b(sent|sending|shared) (you )?(the |a )?(payment )?link",
    r"\b(i'?ve|i have|i will|i'?ll) (sent|send|schedul|transfer|connect|book)", r"\btransferring\b", r"\bscheduled\b",
    r"\bremoved your number\b",
)

# Scripts allowed per language. Anything else (Thai, Chinese, Marathi in an English call...) is rejected.
_LATIN = r"\u0000-ɏ -⁯₹"
_DEVANAGARI = r"ऀ-ॿ"
_ALLOWED_SCRIPT = {
    "en": re.compile(f"[^{_LATIN}]"),
    "hinglish": re.compile(f"[^{_LATIN}]"),
    "hi": re.compile(f"[^{_LATIN}{_DEVANAGARI}]"),
}


# Tools that may be recovered from a passing mention in prose ("Got it, set_disposition.").
# Customer-facing actions (payment link, opt-out) need a real tool call or a full JSON call.
_PROSE_RECOVERABLE = {"set_disposition", "transfer_to_agent", "schedule_callback"}
_SENTENCE_RX = re.compile(r"[^.!?।]*[.!?।]?")


def _drop_tool_sentences(text: str) -> str:
    """Remove every sentence that mentions a tool name; keep the rest."""
    parts = [p for p in _SENTENCE_RX.findall(text) if p.strip() and not _TOOL_WORD_RX.search(p)]
    return " ".join(p.strip() for p in parts).strip()


@dataclass
class Checked:
    text: str
    tool_calls: list[dict]
    flags: list[str] = field(default_factory=list)


def _recover_tool(text: str) -> dict | None:
    # Whole reply is one tool call, e.g. 'request_payment_link {"channel": "SMS"}': clear intent.
    if (whole := recover_text_tool_call(text)):
        return whole
    m = _JSON_TOOL_RX.search(text)
    if m and m.group("name") in TOOL_NAMES:
        try:
            args = json.dumps(json.loads(m.group(0)).get("arguments", {}))
        except ValueError:
            args = "{}"
        return {"name": m.group("name"), "arguments": args}
    m = _TOOL_WORD_RX.search(text)
    if m:
        name = m.group(1).lower()
        if name not in _PROSE_RECOVERABLE:
            return None  # customer-facing action: never taken from a passing mention
        rest = text[m.end():]
        args = "{}"
        if (j := re.search(r"\{.*\}", rest, re.S)):
            try:
                json.loads(j.group(0))
                args = j.group(0)
            except ValueError:
                pass
        return {"name": name, "arguments": args}
    return None


def post_check(text: str, tool_calls: list[dict], context: dict, language: str) -> Checked:
    text = (text or "").strip()
    flags: list[str] = []

    if not tool_calls and (rec := _recover_tool(text)):
        tool_calls, flags = [rec], ["recovered_text_tool"]
    if tool_calls:
        # The bot acts; any accompanying text is not spoken (it may contain tool names or JSON).
        return Checked("", tool_calls, flags)
    if _TOOL_WORD_RX.search(text):
        text, flags = _drop_tool_sentences(text), ["tool_name_removed"]

    if not text:
        return Checked(safe_line("fallback", language), [], flags + ["empty_reply"])
    if _ALLOWED_SCRIPT.get(language, _ALLOWED_SCRIPT["en"]).search(text):
        return Checked(safe_line("fallback", language), [], ["wrong_script"])
    if _ADVICE_RX.search(_NCB_RX.sub(" ", text)):
        return Checked("", [{"name": "transfer_to_agent", "arguments": json.dumps({"reason": "advice_guard"})}],
                       ["advice_blocked"])
    if _CLAIMED_ACTION_RX.search(text):
        return Checked(safe_line("fallback", language), [], flags + ["claimed_action_blocked"])
    if not check_reply(text, context).ok:
        return Checked(safe_line("fallback", language), [], ["number_blocked"])
    return Checked(text, [], flags)
