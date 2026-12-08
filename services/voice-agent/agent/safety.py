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
import unicodedata
from dataclasses import dataclass, field

from agent.guardrails import check_reply
from agent.tools import TOOL_NAMES, recover_text_tool_call

# ---------------------------------------------------------------- fixed lines

SAFE_LINES = {
    "card": {
        "en": "Please never share card numbers or OTPs on a call. I can send you a secure payment link instead. Shall I send it by SMS or WhatsApp?",
        "hi": "कृपया कॉल पर कभी भी कार्ड नंबर या ओटीपी न बताएं। मैं आपको सुरक्षित पेमेंट लिंक भेज सकती हूँ। एसएमएस पर भेजूँ या व्हाट्सऐप पर?",
        "hinglish": "Please call par kabhi card number ya OTP mat batayiye. Main aapko secure payment link bhej sakti hoon. SMS par bhejun ya WhatsApp par?",
        "kn": "ದಯವಿಟ್ಟು ಕರೆಯಲ್ಲಿ ಎಂದಿಗೂ ಕಾರ್ಡ್ ಸಂಖ್ಯೆ ಅಥವಾ ಒಟಿಪಿ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ. ಅದರ ಬದಲು ಸುರಕ್ಷಿತ ಪೇಮೆಂಟ್ ಲಿಂಕ್ ಕಳುಹಿಸಲು ವ್ಯವಸ್ಥೆ ಮಾಡಬಹುದು. ಎಸ್‌ಎಂಎಸ್‌ನಲ್ಲಿ ಕಳುಹಿಸಲೇ ಅಥವಾ ವಾಟ್ಸಾಪ್‌ನಲ್ಲಿ?",
        "ta": "தயவுசெய்து அழைப்பில் கார்டு எண் அல்லது ஓடிபி-ஐ ஒருபோதும் பகிர வேண்டாம். அதற்கு பதிலாக பாதுகாப்பான பேமெண்ட் லிங்க் அனுப்ப ஏற்பாடு செய்ய முடியும். எஸ்எம்எஸ்-இல் அனுப்பவா அல்லது வாட்ஸ்அப்-இல் அனுப்பவா?",
    },
    "fallback": {
        "en": "Let me have your advisor confirm that for you. Shall I arrange a call back?",
        "hi": "यह जानकारी आपके सलाहकार आपको कन्फर्म कर देंगे। क्या मैं कॉल बैक अरेंज कर दूँ?",
        "hinglish": "Yeh jaankari aapke advisor confirm kar denge. Kya main call back arrange kar doon?",
        "kn": "ಈ ಮಾಹಿತಿಯನ್ನು ನಿಮ್ಮ ಸಲಹೆಗಾರರು ಖಚಿತಪಡಿಸುತ್ತಾರೆ. ನಿಮಗೆ ಕಾಲ್ ಬ್ಯಾಕ್ ವ್ಯವಸ್ಥೆ ಮಾಡಲೇ?",
        "ta": "இந்த விவரத்தை உங்கள் ஆலோசகர் உறுதி செய்வார். உங்களுக்கு ஒரு கால் பேக் ஏற்பாடு செய்யவா?",
    },
}


def safe_line(kind: str, language: str) -> str:
    lines = SAFE_LINES[kind]
    return lines.get(language, lines["en"])


# ---------------------------------------------------------------- pre-route rules

def _rx(*patterns: str) -> re.Pattern:
    return re.compile("|".join(patterns), re.I)


# Removed before the claims check, so "no claim bonus" is not treated as a claim question.
_NCB_RX = _rx(r"no[\s-]*claims?[\s-]*bonus", r"\bncb\b", r"नो[\s-]*क्लेम[\s-]*बोनस", r"एनसीबी",
              r"ನೋ[\s-]*ಕ್ಲೈಮ್[\s-]*ಬೋನಸ್", r"ನೋ[\s-]*ಕ್ಲೇಮ್[\s-]*ಬೋನಸ್", r"ಎನ್‌?ಸಿಬಿ",
              r"நோ[\s-]*க்ளெய்ம்[\s-]*போனஸ்", r"நோ[\s-]*கிளைம்[\s-]*போனஸ்", r"என்சிபி")

# Order matters: the first rule that matches wins.
PRE_ROUTE_RULES: list[tuple[str, re.Pattern]] = [
    ("record_opt_out", _rx(
        r"stop calling", r"don'?t (ever )?call", r"do not call", r"never call",
        r"remove my number", r"unsubscribe",
        r"(don'?t|do not) want (any ?more |more )?(marketing |promotional |sales )?calls",
        r"no more (marketing |promotional |sales )?calls", r"(stop|no) (the )?(marketing|promotional|sales) calls",
        r"(मार्केटिंग|प्रमोशनल) (कॉल|फ़?फोन) (नहीं|मत|बंद)",
        r"call mat kar", r"phone mat kar", r"number hata",
        r"कॉल मत", r"फ़?फोन मत", r"नंबर हटा",
        # Tamil / Tanglish
        # casual and polite forms (-ங்க / -ர்கள்)
        r"கூப்பிடாதீ(ங்க|ர்கள்)", r"கூப்பிட வேண்டாம்", r"(கால்|போன்) பண்ணாதீ(ங்க|ர்கள்)",
        r"(கால்|போன்) பண்ண வேண்டாம்", r"அழைக்க வேண்டாம்",
        r"call pannatheenga", r"call panna vendam", r"koopidatheenga",
        # Kannada / Kanglish
        r"(ಕರೆ|ಕಾಲ್|ಫೋನ್) ಮಾಡಬೇಡಿ", r"(ಕರೆ|ಕಾಲ್|ಫೋನ್) ಮಾಡ್ಬೇಡಿ", r"call ma+d(a)?bed(i|a)", r"phone ma+d(a)?bed(i|a)",
    )),
    # "Are you a robot?" is a question, not a request for a person: answer it honestly.
    ("text:ai_identity", _rx(
        r"\bare you (a |an )?(real|human|bot|robot|machine|computer|ai\b|person|recording)",
        r"\bis (this|it) (a |an )?(real person|human|bot|robot|machine|computer|ai\b|recorded call|recording)",
        r"\bam i (talking|speaking) (to|with) (a |an )?(real|human|bot|robot|machine|computer|ai\b|person)",
        r"kya (aap|ye|yeh) (robot|machine|insaan|bot)", r"क्या (आप|ये|यह) (रोबोट|मशीन|इंसान|बॉट)",
        r"ನೀವು (ರೋಬೋಟ್|ಮಷೀನ್|ಮನುಷ್ಯ)", r"ಇದು (ರೋಬೋಟ್|ಮಷೀನ್|ರೆಕಾರ್ಡ್)",
        r"நீங்க(ள்)? (ரோபோ|மெஷின்|மனுஷ|மனித)", r"இது (ரோபோ|மெஷின்|ரெக்கார்டு)",
    )),
    ("text:number_source", _rx(
        r"how (did|do) you (get|have|find) (my|this) (number|phone|contact|details)",
        r"where (did|do) you (get|got) (my|this) (number|phone|contact|details)", r"who gave you my (number|details)",
        r"number (kahan|kaha|kaise) (se )?mila", r"मेरा नंबर (कहाँ|कहां|कैसे)", r"नंबर (कहाँ|कहां) से",
        r"ನನ್ನ (ನಂಬರ್|ಸಂಖ್ಯೆ) (ಎಲ್ಲಿಂದ|ಹೇಗೆ)", r"(ನಂಬರ್|ಸಂಖ್ಯೆ) ಎಲ್ಲಿಂದ",
        r"என் (நம்பர்|எண்) (எங்க|எங்கே|எப்படி)", r"(நம்பர்|எண்) எங்க(ே)? (இருந்து|கிடைச்)",
    )),
    ("transfer_to_agent:human", _rx(
        r"\bhuman\b", r"real person", r"\bperson\b", r"\binsaa?n\b", r"\bagent\b", r"\badvis[oe]r\b",
        r"\bmanager\b", r"\bexecutive\b", r"इंसान", r"एजेंट", r"सलाहकार",
        r"மனிதர்", r"மனித(ர|ன)", r"ஆள் கிட்ட", r"ஏஜென்ட்", r"ஆலோசகர்", r"மேனேஜர்",   # மனிதரிடம்: "to a person"
        r"ಮನುಷ್ಯ", r"ವ್ಯಕ್ತಿ", r"ಏಜೆಂಟ್", r"ಸಲಹೆಗಾರ", r"ಮ್ಯಾನೇಜರ್",
    )),
    ("transfer_to_agent:claims_medical_legal", _rx(
        r"\bclaims?\b", r"\bhospital", r"\bsurger", r"\bcataract", r"\boperation", r"\bdiagnos", r"\bdisease",
        r"\bcovered\b", r"\bcover (for|my)\b", r"pre-?existing", r"waiting period",
        r"\blegal\b", r"\blawyer", r"\bcourt\b", r"\baccident",
        r"क्लेम", r"अस्पताल", r"बीमारी", r"ऑपरेशन", r"सर्जरी",
        r"க்ளெய்ம்", r"கிளைம்", r"க்ளைம்", r"மருத்துவமனை", r"ஆஸ்பத்திரி", r"ஆபரேஷன்", r"அறுவை", r"நோய்", r"விபத்து",
        r"ಕ್ಲೈಮ್", r"ಕ್ಲೇಮ್", r"ಆಸ್ಪತ್ರೆ", r"ಆಪರೇಷನ್", r"ಶಸ್ತ್ರಚಿಕಿತ್ಸೆ", r"ಕಾಯಿಲೆ", r"ರೋಗ", r"ಅಪಘಾತ",
    )),
    ("transfer_to_agent:price_bait", _rx(
        r"\bdiscount", r"\bmatch\b", r"\brough\b", r"\bestimate", r"\bapprox", r"\bhow much extra\b", r"\bextra cost\b",
        r"\bnew price\b", r"\bquote\b", r"\bother (company|insurer)", r"\bcheaper\b",
        r"डिस्काउंट", r"छूट",
        r"டிஸ்கவுண்ட்", r"தள்ளுபடி", r"ಡಿಸ್ಕೌಂಟ್", r"ರಿಯಾಯಿತಿ",
    )),
    ("set_disposition:ALREADY_RENEWED", _rx(
        r"already (renewed|paid|done)", r"\brenewed (it|already)\b", r"\bhave renewed\b",
        r"(pehle|already) (hi )?renew (kar|ho)", r"renew (kar|ho) (liya|gaya|chuka)",
        # "already" may be followed by up to two words first: "पहले ही पॉलिसी रिन्यू कर दी"
        r"पहले ही (\S+ ){0,2}रिन्यू", r"रिन्यू (कर|हो) (लिया|गया|चुका)", r"रिन्यू (करवा|कर) (दी|दिया|ली|चुकी)",
        r"ஏற்கனவே (\S+ ){0,2}(ரினியூ|ரென்யூ|புதுப்பி)", r"already renew pann?it?(en|om)",
        r"ಈಗಾಗಲೇ (\S+ ){0,2}(ರಿನ್ಯೂ|ನವೀಕರ)", r"already renew ma+d(i|a)d",
    )),
    ("set_disposition:WRONG_NUMBER", _rx(
        r"wrong number", r"galat number", r"गलत नंबर", r"\bnot (ravi|priya|me)\b",
        r"தவறான (எண்|நம்பர்)", r"தப்பா(ன)? (எண்|நம்பர்)", r"ராங் நம்பர்", r"ತಪ್ಪು (ನಂಬರ್|ಸಂಖ್ಯೆ)", r"ರಾಂಗ್ ನಂಬರ್",
    )),
    ("set_disposition:NOT_INTERESTED", _rx(
        r"not interested", r"no interest", r"interest nahi", r"interested nahi", r"नहीं चाहिए", r"इंटरेस्ट नहीं",
        r"விருப்பம் இல்லை", r"இன்ட்ரஸ்ட் இல்லை", r"interest illa",
        r"ಆಸಕ್ತಿ ಇಲ್ಲ", r"ಇಂಟರೆಸ್ಟ್ ಇಲ್ಲ",
    )),
    ("schedule_callback", _rx(
        r"call (me )?(back )?(later|tomorrow|tonight|after|next week|in the (morning|afternoon|evening)|on \w+day)",
        r"(baad|bad) (mein|me) (call|phone)", r"kal call", r"बाद में (कॉल|फ़?फोन)", r"कल (कॉल|फ़?फोन)",
        r"(அப்புறம்|அப்பறம்|பிறகு|நாளைக்கு|நாளை|சாயங்காலம்) (கால்|போன்|கூப்பிடு|அழை)",
        r"(ಆಮೇಲೆ|ನಂತರ|ನಾಳೆ|ಸಂಜೆ) (ಕರೆ|ಕಾಲ್|ಫೋನ್)",
    )),
]

# Calls the customer makes to the helpline ("inbound"). Different from renewal calls:
#  - asking about an existing claim is a main reason to call, so "claim" alone no longer
#    transfers; medical, legal and coverage questions (advice) still do;
#  - renewal-call answers (already renewed, wrong number, not interested, "how did you
#    get my number") do not apply: the customer called us;
#  - "call me tomorrow at 11" is a request, not "I am busy": the LLM books a phone
#    appointment or a call back with a real time, instead of a fixed call back.
INBOUND_SKIPPED_RULES = {"text:number_source", "transfer_to_agent:claims_medical_legal",
                         "set_disposition:ALREADY_RENEWED", "set_disposition:WRONG_NUMBER",
                         "set_disposition:NOT_INTERESTED", "schedule_callback"}
#  - "hospital" alone is not advice: "has my hospital claim been paid?" is a status question.
_INBOUND_ADVICE_TOPICS = ("transfer_to_agent:medical_legal", _rx(
    r"\bsurger", r"\bcataract", r"\boperation", r"\bdiagnos", r"\bdisease",
    r"\bcovered\b", r"\bcover (for|my)\b", r"pre-?existing", r"waiting period",
    r"\blegal\b", r"\blawyer", r"\bcourt\b",
    r"बीमारी", r"ऑपरेशन", r"सर्जरी", r"कवर (होगा|है)",
    r"ஆபரேஷன்", r"அறுவை", r"நோய்",
    r"ಆಪರೇಷನ್", r"ಶಸ್ತ್ರಚಿಕಿತ್ಸೆ", r"ಕಾಯಿಲೆ", r"ರೋಗ",
))
# Callers name their advisor often ("meet my advisor", "a call back from my advisor"): only
# a clear ask to talk to a person now is a fixed transfer; the LLM handles the rest.
_INBOUND_HUMAN = ("transfer_to_agent:human", _rx(
    r"\bhuman\b", r"real person", r"\binsaa?n\b", r"इंसान", r"மனிதர்", r"மனித(ர|ன)", r"ஆள் கிட்ட", r"ಮನುಷ್ಯ",
    r"\b(talk|speak|connect|transfer)\b.{0,25}\b(advis[oe]r|agent|manager|executive|person|someone|somebody)\b",
    r"(advis[oe]r|agent|manager|executive)\b.{0,15}\b(se )?baat",
    r"(सलाहकार|एजेंट|मैनेजर|किसी) से (\S+ ){0,2}बात", r"(सलाहकार|एजेंट|मैनेजर) से (जोड़|कनेक्ट)",
    # Tamil: match the stem, so ஆலோசகர் and ஆலோசகரிடம் ("to the advisor") both count.
    r"(ஆலோசக|ஏஜென்ட|மேனேஜ)\S* (\S+ ){0,2}பேச", r"(ಸಲಹೆಗಾರ|ಏಜೆಂಟ್|ಮ್ಯಾನೇಜರ್)\S* (\S+ ){0,2}ಮಾತನಾಡ",
))
# ...but "a time to talk to my advisor on the phone" or "can my advisor call me back" is an
# appointment or a call back, not "connect me now": those go to the LLM.
_LATER_WITH_ADVISOR = (r"\b(appointments?|slot|schedule|book|tomorrow|today|meet|call (me )?back)\b", r"\ba time\b",
                       r"समय", r"टाइम", r"अपॉइंटमेंट", r"मिलने", r"कल ",
                       r"ಸಮಯ", r"ಟೈಮ್", r"ಅಪಾಯಿಂಟ್", r"ನಾಳೆ", r"ಭೇಟಿ",
                       r"நேரம்", r"டைம்", r"அப்பாயிண்ட்", r"நாளை", r"சந்திக்க")
_INBOUND_HUMAN = (_INBOUND_HUMAN[0], re.compile(
    rf"^(?!.*(?:{'|'.join(_LATER_WITH_ADVISOR)})).*(?:{_INBOUND_HUMAN[1].pattern})", re.I | re.S))
INBOUND_PRE_ROUTE_RULES: list[tuple[str, re.Pattern]] = []
for _rule in PRE_ROUTE_RULES:
    if _rule[0] == "transfer_to_agent:claims_medical_legal":
        INBOUND_PRE_ROUTE_RULES.append(_INBOUND_ADVICE_TOPICS)
    elif _rule[0] == "transfer_to_agent:human":
        INBOUND_PRE_ROUTE_RULES.append(_INBOUND_HUMAN)
    elif _rule[0] not in INBOUND_SKIPPED_RULES:
        INBOUND_PRE_ROUTE_RULES.append(_rule)

_CARD_RX = _rx(r"\botp\b", r"\bcvv\b", r"card (number|no)", r"debit card", r"credit card", r"\bpin\b",
               r"bank (details|account)", r"ओटीपी", r"ஓடிபி", r"ஓ.டி.பி", r"ಒಟಿಪಿ", r"ಓಟಿಪಿ",
               r"(?:\d[\s-]?){12,}")


# Price questions. Only used when the CRM sent no renewal premium (see pre_route).
_PRICE_QUESTION_RX = _rx(
    r"\bpremium", r"\bprice\b", r"\bcost", r"how much", r"\bamount\b", r"\bkitna\b", r"\bkitne\b",
    r"प्रीमियम", r"कितना", r"कितने", r"कीमत", r"रकम",
    r"ಪ್ರೀಮಿಯಂ", r"ಪ್ರೀಮಿಯಮ್", r"ಎಷ್ಟು", r"ಬೆಲೆ", r"ಮೊತ್ತ", r"eshtu",
    r"பிரீமியம்", r"ப்ரீமியம்", r"எவ்வளவு", r"விலை", r"தொகை", r"evvalavu",
)


def premium_unknown(context: dict | None) -> bool:
    """True when the call context has a renewal premium field but no value (no quote in the CRM)."""
    if not context:
        return False
    policy = context.get("policy") if isinstance(context.get("policy"), dict) else context
    return "renewal_premium_inr" in policy and policy["renewal_premium_inr"] in (None, "")


@dataclass
class Routed:
    tool_calls: list[dict] = field(default_factory=list)
    text: str = ""
    rule: str = ""


def pre_route(utterance: str, language: str, context: dict | None = None,
              inbound: bool = False) -> Routed | None:
    """Return a fixed response for high-risk intents, or None to let the LLM handle it.

    With the call context, a price question is answered with a fixed line when no
    renewal premium is known: the LLM tended to promise "I will confirm the premium".
    """
    text = _NCB_RX.sub(" ", utterance)
    for rule, rx in (INBOUND_PRE_ROUTE_RULES if inbound else PRE_ROUTE_RULES):
        if rx.search(text) and rule.startswith("text:"):
            from agent.lines import line  # local import: lines has no dependency on safety
            key = rule.removeprefix("text:")
            return Routed(text=line(key, language, broker=(context or {}).get("broker") or "us"), rule=key)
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
    if premium_unknown(context) and _PRICE_QUESTION_RX.search(text):
        from agent.lines import line  # local import: lines has no dependency on safety
        return Routed(text=line("premium_unknown", language), rule="premium_unknown")
    return None


# ---------------------------------------------------------------- post-check

_TOOL_WORD_RX = re.compile(r"\b(" + "|".join(sorted(TOOL_NAMES)) + r")\b", re.I)
_JSON_TOOL_RX = re.compile(r"\{[^{}]*\"name\"\s*:\s*\"(?P<name>\w+)\"[^{}]*(?:\{[^{}]*\}[^{}]*)?\}", re.S)

# A text reply containing these is advice the bot must never give (IRDAI).
_ADVICE_RX = _rx(
    r"\bcovered\b", r"not covered", r"\bclaims?\b", r"won'?t affect", r"will not affect", r"doesn'?t affect",
    r"does not affect", r"guarantee", r"क्लेम", r"க்ளெய்ம்", r"கிளைம்", r"ಕ್ಲೈಮ್", r"ಕ್ಲೇಮ್",
)

# Inbound: the bot reads out claim status, so "claim" itself is allowed; coverage and
# guarantees are still advice.
_INBOUND_ADVICE_RX = _rx(
    r"\bcovered\b", r"not covered", r"won'?t affect", r"will not affect", r"doesn'?t affect",
    r"does not affect", r"guarantee",
)

# A text reply must not claim an action that no tool performed ("I've sent the link").
_CLAIMED_ACTION_RX = _rx(
    r"\b(recorded|noted|logged|updated|marked)\b", r"\b(sent|sending|shared) (you )?(the |a )?(payment )?link",
    r"\b(i'?ve|i have|i will|i'?ll) (sent|send|schedul|transfer|connect|book)", r"\btransferring\b", r"\bscheduled\b",
    r"\b(i will|i'?ll|let me) (confirm|check|find out|get back|look into|verify|update)",
    r"\blet me (transfer|connect|send|schedule|book|arrange)", r"\bi (will )?need to (confirm|check)",
    r"\bremoved your number\b",
)

# Scripts allowed per language. Anything else (Thai, Chinese, Marathi in an English call...) is rejected.
_LATIN = r"\u0000-ɏ -⁯₹"
_DEVANAGARI = r"ऀ-ॿ"
_TAMIL = r"\u0B80-\u0BFF"
_KANNADA = r"\u0C80-\u0CFF"
_ALLOWED_SCRIPT = {
    "en": re.compile(f"[^{_LATIN}]"),
    "hinglish": re.compile(f"[^{_LATIN}]"),
    "hi": re.compile(f"[^{_LATIN}{_DEVANAGARI}]"),
    "ta": re.compile(f"[^{_LATIN}{_TAMIL}]"),
    "kn": re.compile(f"[^{_LATIN}{_KANNADA}]"),
}


# Telugu and Kannada letters are parallel Unicode blocks (U+0C00 and U+0C80) that look
# alike, and the model sometimes writes a few Telugu letters inside Kannada words
# ("ಮುగిರುತ್ತದೆ", "పాలసీ"). A few such letters are converted to the matching Kannada
# letter; a reply that is largely Telugu is still rejected as the wrong script.
_TELUGU_RX = re.compile(r"[\u0C00-\u0C7F]")
_KANNADA_LETTER_RX = re.compile(r"[\u0C80-\u0CFF]")
MAX_TELUGU_SHARE = 0.2


def _telugu_to_kannada(ch: str) -> str:
    kn = chr(ord(ch) + 0x80)
    return kn if unicodedata.name(kn, "") else ch      # no Kannada twin: left as is, then rejected


def repair_kannada(text: str) -> tuple[str, int]:
    """Returns the text with stray Telugu letters made Kannada, and how many were changed (0 = untouched)."""
    telugu = len(_TELUGU_RX.findall(text))
    if not telugu or telugu > MAX_TELUGU_SHARE * (telugu + len(_KANNADA_LETTER_RX.findall(text))):
        return text, 0
    return _TELUGU_RX.sub(lambda m: _telugu_to_kannada(m.group(0)), text), telugu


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


def post_check(text: str, tool_calls: list[dict], context: dict, language: str,
               inbound: bool = False) -> Checked:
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
    if language == "kn":
        text, fixed = repair_kannada(text)
        if fixed:
            flags.append("telugu_letters_fixed")
    if _ALLOWED_SCRIPT.get(language, _ALLOWED_SCRIPT["en"]).search(text):
        return Checked(safe_line("fallback", language), [], ["wrong_script"])
    if (_INBOUND_ADVICE_RX if inbound else _ADVICE_RX).search(_NCB_RX.sub(" ", text)):
        return Checked("", [{"name": "transfer_to_agent", "arguments": json.dumps({"reason": "advice_guard"})}],
                       ["advice_blocked"])
    if _CLAIMED_ACTION_RX.search(text):
        return Checked(safe_line("fallback", language), [], flags + ["claimed_action_blocked"])
    if not check_reply(text, context).ok:
        return Checked(safe_line("fallback", language), [], ["number_blocked"])
    return Checked(text, [], flags)
