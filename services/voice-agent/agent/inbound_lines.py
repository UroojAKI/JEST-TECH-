"""Fixed lines for calls the customer makes to the helpline. The LLM never writes these.

Merged into agent.lines.LINES, so line("in_greeting", "hi", broker=...) works as usual.

LANGUAGE REVIEW: the hi, kn and ta lines were written by the engineering team and
must be checked by a native speaker before any customer hears them.

Placeholders: {broker} company name, {name} customer first name, {when} a spoken date
and time (format_when), {reference} complaint reference, {hours} reply time.
"""
from __future__ import annotations

from datetime import datetime

INBOUND_LINES: dict[str, dict[str, str]] = {
    "in_greeting": {
        "en": "Thank you for calling {broker}. I am an AI assistant, and this call is recorded for quality and compliance. How can I help you today?",
        "hi": "{broker} को कॉल करने के लिए धन्यवाद। मैं एक एआई असिस्टेंट हूँ, और यह कॉल क्वालिटी और नियमों के लिए रिकॉर्ड की जा रही है। बताइए, मैं आपकी क्या मदद कर सकती हूँ?",
        "kn": "{broker} ಗೆ ಕರೆ ಮಾಡಿದ್ದಕ್ಕೆ ಧನ್ಯವಾದಗಳು. ನಾನು ಎಐ ಸಹಾಯಕ, ಮತ್ತು ಈ ಕರೆಯನ್ನು ಗುಣಮಟ್ಟ ಮತ್ತು ನಿಯಮಗಳಿಗಾಗಿ ರೆಕಾರ್ಡ್ ಮಾಡಲಾಗುತ್ತಿದೆ. ಇಂದು ನಾನು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಲಿ?",
        "ta": "{broker} க்கு அழைத்ததற்கு நன்றி. நான் ஒரு ஏஐ உதவியாளர், இந்த அழைப்பு தரம் மற்றும் விதிமுறைகளுக்காக பதிவு செய்யப்படுகிறது. இன்று நான் உங்களுக்கு எப்படி உதவலாம்?",
    },
    # Said before the identity question when the caller asks for something personal.
    "in_verify_first": {
        "en": "Sure, I can help with that.",
        "hi": "ज़रूर, मैं इसमें आपकी मदद कर सकती हूँ।",
        "kn": "ಖಂಡಿತ, ಅದಕ್ಕೆ ನಾನು ಸಹಾಯ ಮಾಡಬಹುದು.",
        "ta": "நிச்சயமாக, அதற்கு நான் உதவ முடியும்.",
    },
    "in_verified": {
        "en": "Thank you, {name}.",
        "hi": "धन्यवाद, {name} जी।",
        "kn": "ಧನ್ಯವಾದಗಳು, {name} ಅವರೇ.",
        "ta": "நன்றி, {name} அவர்களே.",
    },
    "in_verify_failed": {
        "en": "I am sorry, I could not confirm your details, so I cannot share account information on this call. I will connect you to an advisor who can help. Please stay on the line.",
        "hi": "माफ़ कीजिए, मैं आपकी जानकारी की पुष्टि नहीं कर पाई, इसलिए इस कॉल पर खाते की जानकारी नहीं दे सकती। मैं आपको एक सलाहकार से जोड़ रही हूँ जो आपकी मदद करेंगे। कृपया लाइन पर बने रहें।",
        "kn": "ಕ್ಷಮಿಸಿ, ನಿಮ್ಮ ವಿವರಗಳನ್ನು ಖಚಿತಪಡಿಸಲು ಆಗಲಿಲ್ಲ, ಆದ್ದರಿಂದ ಈ ಕರೆಯಲ್ಲಿ ಖಾತೆಯ ಮಾಹಿತಿ ನೀಡಲು ಸಾಧ್ಯವಿಲ್ಲ. ನಿಮಗೆ ಸಹಾಯ ಮಾಡುವ ಸಲಹೆಗಾರರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸುತ್ತಿದ್ದೇನೆ. ದಯವಿಟ್ಟು ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.",
        "ta": "மன்னிக்கவும், உங்கள் விவரங்களை உறுதி செய்ய முடியவில்லை, அதனால் இந்த அழைப்பில் கணக்கு விவரங்களைச் சொல்ல முடியாது. உங்களுக்கு உதவக்கூடிய ஆலோசகருடன் இணைக்கிறேன். தயவுசெய்து லைனில் இருங்கள்.",
    },
    "in_appointment_PHONE": {
        "en": "I have booked a phone appointment with your advisor for {when}. Is there anything else I can help you with?",
        "hi": "मैंने आपके सलाहकार के साथ {when} के लिए फ़ोन अपॉइंटमेंट बुक कर दिया है। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ನಿಮ್ಮ ಸಲಹೆಗಾರರೊಂದಿಗೆ {when} ಫೋನ್ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಿದ್ದೇನೆ. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "உங்கள் ஆலோசகருடன் {when} ஃபோன் அப்பாயின்ட்மென்ட் புக் செய்துள்ளேன். வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    "in_appointment_OFFICE_VISIT": {
        "en": "I have booked an office visit with your advisor for {when}. Is there anything else I can help you with?",
        "hi": "मैंने आपके सलाहकार के साथ {when} के लिए ऑफ़िस विज़िट बुक कर दी है। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ನಿಮ್ಮ ಸಲಹೆಗಾರರೊಂದಿಗೆ {when} ಆಫೀಸ್ ಭೇಟಿ ಬುಕ್ ಮಾಡಿದ್ದೇನೆ. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "உங்கள் ஆலோசகருடன் {when} அலுவலக சந்திப்பு புக் செய்துள்ளேன். வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    "in_complaint": {
        "en": "I have registered your complaint. Your reference number is {reference}. Our team will contact you within {hours} hours. Is there anything else I can help you with?",
        "hi": "मैंने आपकी शिकायत दर्ज कर ली है। आपका रेफ़रेंस नंबर है {reference}। हमारी टीम {hours} घंटों में आपसे संपर्क करेगी। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ನಿಮ್ಮ ದೂರನ್ನು ದಾಖಲಿಸಿದ್ದೇನೆ. ನಿಮ್ಮ ರೆಫರೆನ್ಸ್ ಸಂಖ್ಯೆ {reference}. ನಮ್ಮ ತಂಡ {hours} ಗಂಟೆಗಳಲ್ಲಿ ನಿಮ್ಮನ್ನು ಸಂಪರ್ಕಿಸುತ್ತದೆ. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "உங்கள் புகாரை பதிவு செய்துள்ளேன். உங்கள் ரெஃபரன்ஸ் எண் {reference}. எங்கள் குழு {hours} மணி நேரத்தில் உங்களைத் தொடர்பு கொள்ளும். வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    # Asked when the customer wants to complain but has not said what happened yet.
    "in_complaint_ask": {
        "en": "I am sorry to hear that. Please tell me what happened, and I will register your complaint.",
        "hi": "यह सुनकर मुझे खेद है। कृपया बताइए क्या हुआ, मैं आपकी शिकायत दर्ज कर दूँगी।",
        "kn": "ಅದನ್ನು ಕೇಳಿ ಬೇಸರವಾಯಿತು. ದಯವಿಟ್ಟು ಏನಾಯಿತು ಎಂದು ಹೇಳಿ, ನಾನು ನಿಮ್ಮ ದೂರನ್ನು ದಾಖಲಿಸುತ್ತೇನೆ.",
        "ta": "அதைக் கேட்டு வருந்துகிறேன். என்ன நடந்தது என்று சொல்லுங்கள், உங்கள் புகாரைப் பதிவு செய்கிறேன்.",
    },
    "in_callback": {
        "en": "I have arranged a call back from your advisor, {when}. Is there anything else I can help you with?",
        "hi": "मैंने आपके सलाहकार से कॉल बैक की व्यवस्था कर दी है, {when}। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ನಿಮ್ಮ ಸಲಹೆಗಾರರಿಂದ ಕಾಲ್ ಬ್ಯಾಕ್ ವ್ಯವಸ್ಥೆ ಮಾಡಿದ್ದೇನೆ, {when}. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "உங்கள் ஆலோசகரிடமிருந்து கால் பேக் ஏற்பாடு செய்துள்ளேன், {when}. வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    # The customer did not say when.
    "in_callback_soon": {
        "en": "I have asked your advisor to call you back as soon as they can. Is there anything else I can help you with?",
        "hi": "मैंने आपके सलाहकार से जल्द से जल्द आपको कॉल बैक करने को कहा है। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ನಿಮ್ಮ ಸಲಹೆಗಾರರು ಆದಷ್ಟು ಬೇಗ ನಿಮಗೆ ಕರೆ ಮಾಡುವಂತೆ ಹೇಳಿದ್ದೇನೆ. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "உங்கள் ஆலோசகர் கூடிய விரைவில் உங்களை அழைக்கும்படி சொல்லியிருக்கிறேன். வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    # When the time the LLM wrote cannot be said in the caller's language (e.g. English words on a Hindi call).
    "in_callback_no_time": {
        "en": "I have arranged a call back from your advisor at the time you asked for. Is there anything else I can help you with?",
        "hi": "मैंने आपके बताए समय पर आपके सलाहकार से कॉल बैक की व्यवस्था कर दी है। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ನೀವು ಹೇಳಿದ ಸಮಯಕ್ಕೆ ನಿಮ್ಮ ಸಲಹೆಗಾರರಿಂದ ಕಾಲ್ ಬ್ಯಾಕ್ ವ್ಯವಸ್ಥೆ ಮಾಡಿದ್ದೇನೆ. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "நீங்கள் சொன்ன நேரத்தில் உங்கள் ஆலோசகரிடமிருந்து கால் பேக் ஏற்பாடு செய்துள்ளேன். வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    # The LLM tried to book before the customer said a day or time.
    "in_appointment_ask_time": {
        "en": "Sure. Which day and time would suit you? We are open Monday to Saturday, 10 AM to 6 PM.",
        "hi": "ज़रूर। आपके लिए कौन सा दिन और समय ठीक रहेगा? हम सोमवार से शनिवार, सुबह 10 से शाम 6 बजे तक खुले हैं।",
        "kn": "ಖಂಡಿತ. ನಿಮಗೆ ಯಾವ ದಿನ ಮತ್ತು ಸಮಯ ಅನುಕೂಲ? ನಾವು ಸೋಮವಾರದಿಂದ ಶನಿವಾರ, ಬೆಳಿಗ್ಗೆ 10 ರಿಂದ ಸಂಜೆ 6 ರವರೆಗೆ ತೆರೆದಿರುತ್ತೇವೆ.",
        "ta": "சரி. உங்களுக்கு எந்த நாள், எந்த நேரம் வசதியாக இருக்கும்? நாங்கள் திங்கள் முதல் சனி வரை, காலை 10 முதல் மாலை 6 வரை திறந்திருக்கிறோம்.",
    },
    "in_opt_out": {
        "en": "Done. You will not receive promotional calls from us any more. Is there anything else I can help you with?",
        "hi": "हो गया। अब आपको हमारी ओर से प्रमोशनल कॉल नहीं आएँगी। क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ಆಯಿತು. ಇನ್ನು ಮುಂದೆ ನಮ್ಮಿಂದ ಪ್ರಚಾರದ ಕರೆಗಳು ಬರುವುದಿಲ್ಲ. ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "சரி. இனி எங்களிடமிருந்து விளம்பர அழைப்புகள் வராது. வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    "in_anything_else": {
        "en": "Is there anything else I can help you with?",
        "hi": "क्या मैं आपकी और कोई मदद कर सकती हूँ?",
        "kn": "ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?",
        "ta": "வேறு ஏதாவது உதவி வேண்டுமா?",
    },
    "in_goodbye": {
        "en": "Thank you for calling {broker}. Have a good day.",
        "hi": "{broker} को कॉल करने के लिए धन्यवाद। आपका दिन शुभ हो।",
        "kn": "{broker} ಗೆ ಕರೆ ಮಾಡಿದ್ದಕ್ಕೆ ಧನ್ಯವಾದಗಳು. ನಿಮ್ಮ ದಿನ ಶುಭವಾಗಿರಲಿ.",
        "ta": "{broker} க்கு அழைத்ததற்கு நன்றி. இனிய நாளாக அமையட்டும்.",
    },
    # Something the bot tried (booking, complaint) failed on the CRM side: a person takes over.
    "in_action_failed": {
        "en": "Sorry, I could not do that right now. I will connect you to an advisor. Please stay on the line.",
        "hi": "माफ़ कीजिए, मैं अभी यह नहीं कर पाई। मैं आपको एक सलाहकार से जोड़ रही हूँ। कृपया लाइन पर बने रहें।",
        "kn": "ಕ್ಷಮಿಸಿ, ಈಗ ಅದನ್ನು ಮಾಡಲು ಆಗಲಿಲ್ಲ. ನಿಮ್ಮನ್ನು ಸಲಹೆಗಾರರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸುತ್ತಿದ್ದೇನೆ. ದಯವಿಟ್ಟು ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.",
        "ta": "மன்னிக்கவும், இப்போது அதைச் செய்ய முடியவில்லை. உங்களை ஆலோசகருடன் இணைக்கிறேன். தயவுசெய்து லைனில் இருங்கள்.",
    },
}

_WEEKDAYS = {
    "en": ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"),
    "hi": ("सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार"),
    "kn": ("ಸೋಮವಾರ", "ಮಂಗಳವಾರ", "ಬುಧವಾರ", "ಗುರುವಾರ", "ಶುಕ್ರವಾರ", "ಶನಿವಾರ", "ಭಾನುವಾರ"),
    "ta": ("திங்கள்கிழமை", "செவ்வாய்க்கிழமை", "புதன்கிழமை", "வியாழக்கிழமை", "வெள்ளிக்கிழமை", "சனிக்கிழமை",
           "ஞாயிற்றுக்கிழமை"),
}
_MONTHS = {
    "en": ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"),
    "hi": ("जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर",
           "दिसंबर"),
    "kn": ("ಜನವರಿ", "ಫೆಬ್ರವರಿ", "ಮಾರ್ಚ್", "ಏಪ್ರಿಲ್", "ಮೇ", "ಜೂನ್", "ಜುಲೈ", "ಆಗಸ್ಟ್", "ಸೆಪ್ಟೆಂಬರ್", "ಅಕ್ಟೋಬರ್",
           "ನವೆಂಬರ್", "ಡಿಸೆಂಬರ್"),
    "ta": ("ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்", "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்",
           "நவம்பர்", "டிசம்பர்"),
}
# Part of the day said before the time in Indian languages: (before this hour, word)
_DAY_PARTS = {
    "hi": ((12, "सुबह"), (16, "दोपहर"), (24, "शाम")),
    "kn": ((12, "ಬೆಳಿಗ್ಗೆ"), (16, "ಮಧ್ಯಾಹ್ನ"), (24, "ಸಂಜೆ")),
    "ta": ((12, "காலை"), (16, "மதியம்"), (24, "மாலை")),
}


def format_when(when: datetime, language: str) -> str:
    """A date and time as people say it: "Tuesday, 8 December at 11:30 AM" / "मंगलवार, 8 दिसंबर, सुबह 11:30 बजे"."""
    lang = language if language in _WEEKDAYS else "en"
    day, month = _WEEKDAYS[lang][when.weekday()], _MONTHS[lang][when.month - 1]
    hour12 = when.hour % 12 or 12
    clock = f"{hour12}:{when.minute:02d}" if when.minute else f"{hour12}"
    if lang == "en":
        return f"{day}, {when.day} {month} at {clock} {'AM' if when.hour < 12 else 'PM'}"
    part = next(word for limit, word in _DAY_PARTS[lang] if when.hour < limit)
    if lang == "hi":
        return f"{day}, {when.day} {month}, {part} {clock} बजे"
    if lang == "kn":
        return f"{day}, {month} {when.day}, {part} {clock}ಕ್ಕೆ"
    return f"{day}, {month} {when.day}, {part} {clock} மணிக்கு"


def spoken_reference(reference: str) -> str:
    """"482173" -> "4 8 2 1 7 3": a reference number is read digit by digit, never as one big number."""
    return " ".join(reference)
