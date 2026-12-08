"""Fixed lines the bot speaks, per language. The LLM never writes these.

Compliance-critical wording (AI and recording disclosure, identity check, closings)
is fixed so it is the same on every call and can be approved once.

LANGUAGE REVIEW: the hi, kn and ta lines were written by the engineering team and
must be checked by a native speaker before any customer hears them.

Placeholders: {name} = customer first name, {broker} = company name.
"""
from __future__ import annotations

# Languages a call can run in. "hinglish" is kept for the existing benchmark.
LANGUAGES = ("en", "hi", "kn", "ta")

LINES: dict[str, dict[str, str]] = {
    # ---------------------------------------------------------------- opening
    "greeting": {
        "en": "Hello {name}, this is an AI assistant calling from {broker} about your insurance policy. This call is recorded for quality and compliance.",
        "hi": "नमस्ते {name} जी, मैं {broker} की ओर से एक एआई असिस्टेंट बोल रही हूँ, आपकी इंश्योरेंस पॉलिसी के बारे में। यह कॉल क्वालिटी और नियमों के लिए रिकॉर्ड की जा रही है।",
        "kn": "ನಮಸ್ಕಾರ {name} ಅವರೇ, ನಾನು {broker} ಪರವಾಗಿ ಮಾತನಾಡುತ್ತಿರುವ ಎಐ ಸಹಾಯಕ. ನಿಮ್ಮ ಇನ್ಶೂರೆನ್ಸ್ ಪಾಲಿಸಿಯ ಬಗ್ಗೆ ಕರೆ ಮಾಡುತ್ತಿದ್ದೇನೆ. ಈ ಕರೆಯನ್ನು ಗುಣಮಟ್ಟ ಮತ್ತು ನಿಯಮಗಳಿಗಾಗಿ ರೆಕಾರ್ಡ್ ಮಾಡಲಾಗುತ್ತಿದೆ.",
        "ta": "வணக்கம் {name} அவர்களே, நான் {broker} சார்பாக பேசும் ஏஐ உதவியாளர். உங்கள் இன்சூரன்ஸ் பாலிசி பற்றி அழைக்கிறேன். இந்த அழைப்பு தரம் மற்றும் விதிமுறைகளுக்காக பதிவு செய்யப்படுகிறது.",
    },
    # ---------------------------------------------------------------- identity check
    "ask_vehicle_last4": {
        "en": "To confirm I am speaking with the right person, please tell me the last four digits of your vehicle number.",
        "hi": "सही व्यक्ति से बात हो रही है, यह पक्का करने के लिए कृपया अपने वाहन नंबर के आखिरी चार अंक बताइए।",
        "kn": "ಸರಿಯಾದ ವ್ಯಕ್ತಿಯೊಂದಿಗೆ ಮಾತನಾಡುತ್ತಿದ್ದೇನೆ ಎಂದು ಖಚಿತಪಡಿಸಲು, ದಯವಿಟ್ಟು ನಿಮ್ಮ ವಾಹನ ಸಂಖ್ಯೆಯ ಕೊನೆಯ ನಾಲ್ಕು ಅಂಕಿಗಳನ್ನು ಹೇಳಿ.",
        "ta": "சரியான நபரிடம் பேசுகிறேனா என்பதை உறுதி செய்ய, உங்கள் வாகன எண்ணின் கடைசி நான்கு இலக்கங்களைச் சொல்லுங்கள்.",
    },
    "ask_year_of_birth": {
        "en": "To confirm I am speaking with the right person, please tell me your year of birth.",
        "hi": "सही व्यक्ति से बात हो रही है, यह पक्का करने के लिए कृपया अपना जन्म का साल बताइए।",
        "kn": "ಸರಿಯಾದ ವ್ಯಕ್ತಿಯೊಂದಿಗೆ ಮಾತನಾಡುತ್ತಿದ್ದೇನೆ ಎಂದು ಖಚಿತಪಡಿಸಲು, ದಯವಿಟ್ಟು ನಿಮ್ಮ ಹುಟ್ಟಿದ ವರ್ಷವನ್ನು ಹೇಳಿ.",
        "ta": "சரியான நபரிடம் பேசுகிறேனா என்பதை உறுதி செய்ய, உங்கள் பிறந்த ஆண்டைச் சொல்லுங்கள்.",
    },
    "verify_unclear": {
        "en": "Sorry, I did not catch that. Please say it again.",
        "hi": "माफ़ कीजिए, मैं ठीक से सुन नहीं पाई। कृपया दोबारा बताइए।",
        "kn": "ಕ್ಷಮಿಸಿ, ನನಗೆ ಸರಿಯಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೊಮ್ಮೆ ಹೇಳಿ.",
        "ta": "மன்னிக்கவும், சரியாகக் கேட்கவில்லை. தயவுசெய்து மீண்டும் சொல்லுங்கள்.",
    },
    "verify_retry": {
        "en": "Sorry, that did not match. Please try once more.",
        "hi": "माफ़ कीजिए, यह मेल नहीं खाया। कृपया एक बार फिर बताइए।",
        "kn": "ಕ್ಷಮಿಸಿ, ಅದು ಹೊಂದಿಕೆಯಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಇನ್ನೊಮ್ಮೆ ಹೇಳಿ.",
        "ta": "மன்னிக்கவும், அது பொருந்தவில்லை. தயவுசெய்து இன்னொரு முறை சொல்லுங்கள்.",
    },
    "verify_failed": {
        "en": "Sorry, I could not confirm your details, so I cannot continue. Please contact {broker} directly. Thank you.",
        "hi": "माफ़ कीजिए, मैं आपकी जानकारी कन्फर्म नहीं कर पाई, इसलिए आगे बात नहीं कर सकती। कृपया सीधे {broker} से संपर्क करें। धन्यवाद।",
        "kn": "ಕ್ಷಮಿಸಿ, ನಿಮ್ಮ ವಿವರಗಳನ್ನು ಖಚಿತಪಡಿಸಲು ಆಗಲಿಲ್ಲ, ಆದ್ದರಿಂದ ಮುಂದುವರಿಸಲು ಸಾಧ್ಯವಿಲ್ಲ. ದಯವಿಟ್ಟು ನೇರವಾಗಿ {broker} ಅನ್ನು ಸಂಪರ್ಕಿಸಿ. ಧನ್ಯವಾದಗಳು.",
        "ta": "மன்னிக்கவும், உங்கள் விவரங்களை உறுதி செய்ய முடியவில்லை, அதனால் தொடர முடியாது. தயவுசெய்து {broker} ஐ நேரடியாகத் தொடர்பு கொள்ளுங்கள். நன்றி.",
    },
    "cannot_verify": {
        "en": "Sorry, I cannot continue this call right now. Please contact {broker} directly. Thank you.",
        "hi": "माफ़ कीजिए, अभी मैं यह कॉल आगे नहीं बढ़ा सकती। कृपया सीधे {broker} से संपर्क करें। धन्यवाद।",
        "kn": "ಕ್ಷಮಿಸಿ, ಈಗ ಈ ಕರೆಯನ್ನು ಮುಂದುವರಿಸಲು ಸಾಧ್ಯವಿಲ್ಲ. ದಯವಿಟ್ಟು ನೇರವಾಗಿ {broker} ಅನ್ನು ಸಂಪರ್ಕಿಸಿ. ಧನ್ಯವಾದಗಳು.",
        "ta": "மன்னிக்கவும், இப்போது இந்த அழைப்பைத் தொடர முடியாது. தயவுசெய்து {broker} ஐ நேரடியாகத் தொடர்பு கொள்ளுங்கள். நன்றி.",
    },
    # Spoken after verification only if the LLM cannot produce the opening turn.
    "verified_opening": {
        "en": "Thank you, your details are confirmed. Your policy is due for renewal. Would you like to renew it?",
        "hi": "धन्यवाद, आपकी जानकारी कन्फर्म हो गई है। आपकी पॉलिसी रिन्यूअल के लिए ड्यू है। क्या आप इसे रिन्यू करना चाहेंगे?",
        "kn": "ಧನ್ಯವಾದಗಳು, ನಿಮ್ಮ ವಿವರಗಳು ಖಚಿತವಾಗಿವೆ. ನಿಮ್ಮ ಪಾಲಿಸಿ ನವೀಕರಣಕ್ಕೆ ಬಂದಿದೆ. ನೀವು ಇದನ್ನು ನವೀಕರಿಸಲು ಬಯಸುತ್ತೀರಾ?",
        "ta": "நன்றி, உங்கள் விவரங்கள் உறுதி செய்யப்பட்டன. உங்கள் பாலிசி புதுப்பிக்க வேண்டிய நேரம் வந்துவிட்டது. புதுப்பிக்க விரும்புகிறீர்களா?",
    },
    # ---------------------------------------------------------------- honest answers to common questions
    "ai_identity": {
        "en": "I am an AI assistant calling on behalf of {broker}. If you would like to speak to a person, just say so and I will connect you to your advisor.",
        "hi": "मैं {broker} की ओर से एक एआई असिस्टेंट हूँ। अगर आप किसी व्यक्ति से बात करना चाहें, तो बताइए, मैं आपको आपके सलाहकार से जोड़ दूँगी।",
        "kn": "ನಾನು {broker} ಪರವಾಗಿ ಕರೆ ಮಾಡುತ್ತಿರುವ ಎಐ ಸಹಾಯಕ. ನೀವು ಒಬ್ಬ ವ್ಯಕ್ತಿಯೊಂದಿಗೆ ಮಾತನಾಡಲು ಬಯಸಿದರೆ ಹೇಳಿ, ನಿಮ್ಮ ಸಲಹೆಗಾರರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸುತ್ತೇನೆ.",
        "ta": "நான் {broker} சார்பாக அழைக்கும் ஏஐ உதவியாளர். நீங்கள் ஒரு நபரிடம் பேச விரும்பினால் சொல்லுங்கள், உங்கள் ஆலோசகருடன் இணைக்கிறேன்.",
    },
    "number_source": {
        "en": "You have an insurance policy with {broker}, and this number is in your policy records. If you do not want these calls, just tell me and we will stop.",
        "hi": "आपकी इंश्योरेंस पॉलिसी {broker} के साथ है, और यह नंबर आपकी पॉलिसी के रिकॉर्ड में दर्ज है। अगर आप ये कॉल नहीं चाहते, तो बताइए, हम बंद कर देंगे।",
        "kn": "ನಿಮ್ಮ ಇನ್ಶೂರೆನ್ಸ್ ಪಾಲಿಸಿ {broker} ಜೊತೆ ಇದೆ, ಮತ್ತು ಈ ನಂಬರ್ ನಿಮ್ಮ ಪಾಲಿಸಿ ದಾಖಲೆಗಳಲ್ಲಿ ಇದೆ. ನಿಮಗೆ ಈ ಕರೆಗಳು ಬೇಡವಾದರೆ ಹೇಳಿ, ನಾವು ನಿಲ್ಲಿಸುತ್ತೇವೆ.",
        "ta": "உங்கள் இன்சூரன்ஸ் பாலிசி {broker} உடன் உள்ளது, இந்த எண் உங்கள் பாலிசி பதிவுகளில் உள்ளது. இந்த அழைப்புகள் வேண்டாம் என்றால் சொல்லுங்கள், நிறுத்திவிடுகிறோம்.",
    },
    # The CRM stores no renewal quote yet: price questions always get this line.
    "premium_unknown": {
        "en": "Your advisor will confirm the exact renewal premium and send it to you with the secure payment link. Would you like to go ahead with the renewal?",
        "hi": "रिन्यूअल का सही प्रीमियम आपके सलाहकार कन्फर्म करेंगे और सुरक्षित पेमेंट लिंक के साथ भेजेंगे। क्या आप रिन्यूअल के लिए आगे बढ़ना चाहेंगे?",
        "kn": "ನವೀಕರಣದ ನಿಖರ ಪ್ರೀಮಿಯಂ ಅನ್ನು ನಿಮ್ಮ ಸಲಹೆಗಾರರು ಖಚಿತಪಡಿಸಿ, ಸುರಕ್ಷಿತ ಪೇಮೆಂಟ್ ಲಿಂಕ್ ಜೊತೆಗೆ ಕಳುಹಿಸುತ್ತಾರೆ. ನೀವು ನವೀಕರಣವನ್ನು ಮುಂದುವರಿಸಲು ಬಯಸುತ್ತೀರಾ?",
        "ta": "புதுப்பித்தலுக்கான சரியான பிரீமியத்தை உங்கள் ஆலோசகர் உறுதி செய்து, பாதுகாப்பான பேமெண்ட் லிங்குடன் அனுப்புவார். புதுப்பிக்கத் தொடர விரும்புகிறீர்களா?",
    },
    # ---------------------------------------------------------------- silence and limits
    "reprompt": {
        "en": "Are you still there?",
        "hi": "क्या आप लाइन पर हैं?",
        "kn": "ನೀವು ಲೈನ್‌ನಲ್ಲಿ ಇದ್ದೀರಾ?",
        "ta": "நீங்கள் லைனில் இருக்கிறீர்களா?",
    },
    "silence_end": {
        "en": "I cannot hear you, so I will end the call now. Thank you.",
        "hi": "मुझे आपकी आवाज़ नहीं आ रही, इसलिए मैं कॉल खत्म कर रही हूँ। धन्यवाद।",
        "kn": "ನಿಮ್ಮ ಧ್ವನಿ ಕೇಳಿಸುತ್ತಿಲ್ಲ, ಆದ್ದರಿಂದ ಕರೆಯನ್ನು ಮುಗಿಸುತ್ತಿದ್ದೇನೆ. ಧನ್ಯವಾದಗಳು.",
        "ta": "உங்கள் குரல் கேட்கவில்லை, அதனால் அழைப்பை முடிக்கிறேன். நன்றி.",
    },
    "too_long_end": {
        "en": "Thank you for your time. Your advisor will call you back to help further. Goodbye.",
        "hi": "आपके समय के लिए धन्यवाद। आपके सलाहकार आपको वापस कॉल करके आगे मदद करेंगे। नमस्ते।",
        "kn": "ನಿಮ್ಮ ಸಮಯಕ್ಕೆ ಧನ್ಯವಾದಗಳು. ನಿಮ್ಮ ಸಲಹೆಗಾರರು ನಿಮಗೆ ಮತ್ತೆ ಕರೆ ಮಾಡಿ ಇನ್ನಷ್ಟು ಸಹಾಯ ಮಾಡುತ್ತಾರೆ. ನಮಸ್ಕಾರ.",
        "ta": "உங்கள் நேரத்திற்கு நன்றி. உங்கள் ஆலோசகர் உங்களை மீண்டும் அழைத்து மேலும் உதவுவார். வணக்கம்.",
    },
    # ---------------------------------------------------------------- closings, one per outcome
    # Each must promise only what the CRM really does for that outcome
    # (see AGENT_TASKS in apps/api/src/modules/voice/voice-events.service.ts).
    "close_PAYMENT_LINK_REQUESTED": {
        "en": "Thank you. Your advisor will send the secure payment link to your registered mobile shortly. Goodbye.",
        "hi": "धन्यवाद। आपके सलाहकार जल्द ही आपके रजिस्टर्ड मोबाइल पर सुरक्षित पेमेंट लिंक भेज देंगे। नमस्ते।",
        "kn": "ಧನ್ಯವಾದಗಳು. ನಿಮ್ಮ ಸಲಹೆಗಾರರು ಶೀಘ್ರದಲ್ಲೇ ನಿಮ್ಮ ನೋಂದಾಯಿತ ಮೊಬೈಲ್‌ಗೆ ಸುರಕ್ಷಿತ ಪೇಮೆಂಟ್ ಲಿಂಕ್ ಕಳುಹಿಸುತ್ತಾರೆ. ನಮಸ್ಕಾರ.",
        "ta": "நன்றி. உங்கள் ஆலோசகர் விரைவில் உங்கள் பதிவு செய்த மொபைலுக்கு பாதுகாப்பான பேமெண்ட் லிங்கை அனுப்புவார். வணக்கம்.",
    },
    "close_CALLBACK_SCHEDULED": {
        "en": "Sure. Your advisor will call you back. Thank you, goodbye.",
        "hi": "ठीक है। आपके सलाहकार आपको वापस कॉल करेंगे। धन्यवाद, नमस्ते।",
        "kn": "ಸರಿ. ನಿಮ್ಮ ಸಲಹೆಗಾರರು ನಿಮಗೆ ಮತ್ತೆ ಕರೆ ಮಾಡುತ್ತಾರೆ. ಧನ್ಯವಾದಗಳು, ನಮಸ್ಕಾರ.",
        "ta": "சரி. உங்கள் ஆலோசகர் உங்களை மீண்டும் அழைப்பார். நன்றி, வணக்கம்.",
    },
    "close_TRANSFERRED": {
        "en": "I will connect you to your advisor now. Please stay on the line.",
        "hi": "मैं आपको आपके सलाहकार से जोड़ रही हूँ। कृपया लाइन पर बने रहें।",
        "kn": "ನಿಮ್ಮನ್ನು ನಿಮ್ಮ ಸಲಹೆಗಾರರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸುತ್ತಿದ್ದೇನೆ. ದಯವಿಟ್ಟು ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.",
        "ta": "உங்களை உங்கள் ஆலோசகருடன் இணைக்கிறேன். தயவுசெய்து லைனில் இருங்கள்.",
    },
    "close_OPTED_OUT": {
        "en": "Understood. We will not call you again about this. Sorry for the trouble. Goodbye.",
        "hi": "समझ गई। इस बारे में हम आपको दोबारा कॉल नहीं करेंगे। परेशानी के लिए माफ़ी। नमस्ते।",
        "kn": "ಅರ್ಥವಾಯಿತು. ಈ ವಿಷಯಕ್ಕೆ ಇನ್ನು ಮುಂದೆ ನಿಮಗೆ ಕರೆ ಮಾಡುವುದಿಲ್ಲ. ತೊಂದರೆಗಾಗಿ ಕ್ಷಮಿಸಿ. ನಮಸ್ಕಾರ.",
        "ta": "புரிந்தது. இதற்காக இனி உங்களை அழைக்க மாட்டோம். சிரமத்திற்கு மன்னிக்கவும். வணக்கம்.",
    },
    "close_NOT_INTERESTED": {
        "en": "No problem. Thank you for your time. Goodbye.",
        "hi": "कोई बात नहीं। आपके समय के लिए धन्यवाद। नमस्ते।",
        "kn": "ಪರವಾಗಿಲ್ಲ. ನಿಮ್ಮ ಸಮಯಕ್ಕೆ ಧನ್ಯವಾದಗಳು. ನಮಸ್ಕಾರ.",
        "ta": "பரவாயில்லை. உங்கள் நேரத்திற்கு நன்றி. வணக்கம்.",
    },
    "close_ALREADY_RENEWED": {
        "en": "Thank you for letting us know. We will update our records. Goodbye.",
        "hi": "बताने के लिए धन्यवाद। हम अपना रिकॉर्ड अपडेट कर देंगे। नमस्ते।",
        "kn": "ತಿಳಿಸಿದ್ದಕ್ಕೆ ಧನ್ಯವಾದಗಳು. ನಮ್ಮ ದಾಖಲೆಗಳನ್ನು ನವೀಕರಿಸುತ್ತೇವೆ. ನಮಸ್ಕಾರ.",
        "ta": "தெரிவித்ததற்கு நன்றி. எங்கள் பதிவுகளைப் புதுப்பிக்கிறோம். வணக்கம்.",
    },
    "close_WRONG_NUMBER": {
        "en": "Sorry for the trouble. We will correct our records. Goodbye.",
        "hi": "परेशानी के लिए माफ़ी। हम अपना रिकॉर्ड ठीक कर देंगे। नमस्ते।",
        "kn": "ತೊಂದರೆಗಾಗಿ ಕ್ಷಮಿಸಿ. ನಮ್ಮ ದಾಖಲೆಗಳನ್ನು ಸರಿಪಡಿಸುತ್ತೇವೆ. ನಮಸ್ಕಾರ.",
        "ta": "சிரமத்திற்கு மன்னிக்கவும். எங்கள் பதிவுகளைச் சரி செய்கிறோம். வணக்கம்.",
    },
}


def line(key: str, language: str, **values: str) -> str:
    """The fixed line in the call's language (English if missing), with placeholders filled."""
    by_lang = LINES[key]
    return by_lang.get(language, by_lang["en"]).format(**values)


# Lines for calls the customer makes to the helpline (agent/inbound_lines.py).
from agent.inbound_lines import INBOUND_LINES  # noqa: E402

LINES.update(INBOUND_LINES)
