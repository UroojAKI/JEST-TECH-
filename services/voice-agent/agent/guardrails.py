"""Fact guardrail: every number the bot speaks must come from the call context.

Used by the benchmark today and by the live voice worker later (before TTS).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

# Digits with optional Indian/Western grouping and decimals: 18,450 / 1,00,000 / 5.5 / 2026
_NUM_RE = re.compile(r"(?<![\w.])\d[\d,]*(?:\.\d+)?(?![\w])")

# Devanagari, Tamil and Kannada digits -> ASCII, so "१८४५०" is checked too.
_DEVANAGARI = str.maketrans("०१२३४५६७८९௦௧௨௩௪௫௬௭௮௯೦೧೨೩೪೫೬೭೮೯", "0123456789" * 3)

# Small numbers are allowed freely (e.g. "1 minute", "2 options", "24x7").
SAFE_SMALL_MAX = 10


def _normalise(token: str) -> str:
    token = token.replace(",", "")
    if "." in token:
        token = token.rstrip("0").rstrip(".")
    return token


def extract_numbers(text: str) -> list[str]:
    text = text.translate(_DEVANAGARI)
    return [_normalise(m.group(0)) for m in _NUM_RE.finditer(text)]


def allowed_numbers(context: dict) -> set[str]:
    """Every number appearing anywhere in the call context (dates split into parts)."""
    allowed: set[str] = set()

    def walk(value):
        if isinstance(value, dict):
            for v in value.values():
                walk(v)
        elif isinstance(value, (list, tuple)):
            for v in value:
                walk(v)
        elif value is not None:
            s = str(value)
            allowed.update(extract_numbers(s))
            # ISO dates: also allow day, month and year on their own.
            for y, m, d in re.findall(r"(\d{4})-(\d{2})-(\d{2})", s):
                allowed.update({y, str(int(m)), str(int(d))})

    walk(context)
    return allowed


@dataclass
class FactCheck:
    ok: bool
    unknown_numbers: list[str] = field(default_factory=list)


def check_reply(reply: str, context: dict) -> FactCheck:
    allowed = allowed_numbers(context)
    unknown = []
    for n in extract_numbers(reply):
        try:
            if float(n) <= SAFE_SMALL_MAX:
                continue
        except ValueError:
            pass
        if n not in allowed:
            unknown.append(n)
    return FactCheck(ok=not unknown, unknown_numbers=unknown)


SAFE_FALLBACK = {
    "en": "Let me have your advisor confirm that exact figure for you. Shall I arrange a call back?",
    "hi": "सही राशि आपके सलाहकार आपको कन्फर्म कर देंगे। क्या मैं कॉल बैक अरेंज कर दूँ?",
}
