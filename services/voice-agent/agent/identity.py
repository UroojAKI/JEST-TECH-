"""Read the customer's identity answer from what they said.

The bot never knows the right answer: it only extracts a candidate and the CRM
checks it (POST /verify). Returns None when nothing usable was said, so the bot
asks again without using up one of the CRM's limited attempts.

Speech-to-text writes numbers as digits (Sarvam saaras:v4, "transcribe" mode turns
"nineteen ninety" into 1990). One exception: digits read out one at a time, as people
read a vehicle number ("four five zero nine", "ನಾಲ್ಕು ಐದು ಸೊನ್ನೆ ಒಂಬತ್ತು"), can stay as
words. Those single-digit words, and "double"/"triple", are read here, but only when
the text has no usable number written in digits.
"""
from __future__ import annotations

import re

# Devanagari, Tamil and Kannada digits -> ASCII.
_DIGITS = str.maketrans("०१२३४५६७८९௦௧௨௩௪௫௬௭௮௯೦೧೨೩೪೫೬೭೮೯", "0123456789" * 3)

# Digits said one by one ("19 90", "7 7 1 2") are joined, but only if nothing
# was found in the text as written ("1990, 15 March" must stay 1990).
_SPACED_DIGITS = re.compile(r"(?<=\d)[\s\-]+(?=\d)")
_YEAR = re.compile(r"(?<!\d)(19\d{2}|20\d{2})(?!\d)")
_DIGIT_RUN = re.compile(r"\d+")


_DIGIT_WORDS: dict[str, str] = {}
for _digit, _words in enumerate((
    "zero nought शून्य ज़ीरो जीरो ಸೊನ್ನೆ ಸೊನ್ನ ಜೀರೋ பூஜ்ஜியம் பூஜ்யம் சைபர் ஜீரோ",
    "one एक ಒಂದು ஒன்று ஒண்ணு ஒன்னு",
    "two दो ಎರಡು இரண்டு ரெண்டு",
    "three तीन ಮೂರು மூன்று மூணு",
    "four चार ನಾಲ್ಕು நான்கு நாலு",
    "five पांच पाँच ಐದು ஐந்து அஞ்சு",
    "six छह छः छे ಆರು ஆறு",
    "seven सात ಏಳು ஏழு",
    "eight आठ ಎಂಟು எட்டு",
    "nine नौ ಒಂಬತ್ತು ಒಂಭತ್ತು ஒன்பது",
)):
    for _w in _words.split():
        _DIGIT_WORDS[_w] = str(_digit)
_REPEAT = {"double": 2, "डबल": 2, "ಡಬಲ್": 2, "டபுள்": 2, "triple": 3, "ट्रिपल": 3, "ಟ್ರಿಪಲ್": 3, "ட்ரிபிள்": 3}
_EDGE_PUNCT = ".,!?;:।\"'()"


def _digit_words_to_digits(text: str) -> str:
    """"double seven one two" -> "7 7 1 2"; other words are kept."""
    out: list[str] = []
    pending = ""                            # a "double"/"triple" waiting for its digit
    for token in text.split():
        word = token.strip(_EDGE_PUNCT).lower()
        if word in _REPEAT:
            if pending:
                out.append(pending)
            pending = token
            continue
        digit = _DIGIT_WORDS.get(word)
        if digit is None:
            out.extend([pending, token] if pending else [token])   # "double room": not a number
        else:
            out.extend([digit] * (_REPEAT[pending.strip(_EDGE_PUNCT).lower()] if pending else 1))
        pending = ""
    if pending:
        out.append(pending)
    return " ".join(out)


def _variants(text: str) -> tuple[str, ...]:
    """Ways to read the text, best first: as written, then digits said one by one, then digit words."""
    ascii_text = text.translate(_DIGITS)
    words = _digit_words_to_digits(ascii_text)
    return ascii_text, _SPACED_DIGITS.sub("", ascii_text), _SPACED_DIGITS.sub("", words)


def year_of_birth(text: str) -> str | None:
    for variant in _variants(text):
        if years := _YEAR.findall(variant):
            return years[-1]
    return None


def vehicle_last4(text: str) -> str | None:
    """Indian registration numbers end in a 4-digit number (KA 01 AB 7712 -> 7712)."""
    for variant in _variants(text):
        if runs := [r for r in _DIGIT_RUN.findall(variant) if len(r) >= 4]:
            return runs[-1][-4:]
    return None
