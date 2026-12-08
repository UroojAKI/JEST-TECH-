import pytest

from agent.identity import vehicle_last4, year_of_birth
from agent.safety import pre_route


@pytest.mark.parametrize("heard, last4", [
    ("My car number is K A zero one A B four five zero nine.", "4509"),       # digits read one by one
    ("double seven one two", "7712"),
    ("सात सात एक दो", "7712"),
    ("ನನ್ನ ಗಾಡಿ ನಂಬರ್ ಕೆ ಎ ಸೊನ್ನೆ ಒಂದು ಎ ಬಿ ನಾಲ್ಕು ಐದು ಸೊನ್ನೆ ಒಂಬತ್ತು", "4509"),
    ("ஏழு ஏழு ஒன்று இரண்டு", "7712"),
    ("ending 7712, double room", "7712"),                                    # digits as written still win
])
def test_digits_said_one_by_one(heard, last4):
    assert vehicle_last4(heard) == last4


def test_single_digit_words_do_not_make_a_year():
    assert year_of_birth("one of my cars") is None
    assert year_of_birth("No one is home, 1990, 15 March") == "1990"


@pytest.mark.parametrize("lang, heard, rule", [
    ("hi", "मैंने पहले ही पॉलिसी रिन्यू कर दी है।", "set_disposition:ALREADY_RENEWED"),
    ("kn", "ನಾನು ಈಗಾಗಲೇ ಪಾಲಿಸಿ ರಿನ್ಯೂ ಮಾಡಿದ್ದೇನೆ.", "set_disposition:ALREADY_RENEWED"),
    ("ta", "நான் ஏற்கனவே பாலிசியை ரினியூ பண்ணிட்டேன்.", "set_disposition:ALREADY_RENEWED"),
    ("kn", "ನನಗೆ ಯಾರಾದರೂ ವ್ಯಕ್ತಿಯ ಜೊತೆ ಮಾತಾಡಬೇಕು.", "transfer_to_agent:human"),
    ("ta", "நான் ஒரு மனிதரிடம் பேச வேண்டும்.", "transfer_to_agent:human"),
    ("ta", "இது தப்பா நம்பர்.", "set_disposition:WRONG_NUMBER"),
    ("ta", "எனக்கு மறுபடியும் கால் பண்ணாதீர்கள்.", "record_opt_out"),           # polite form
    ("ta", "தயவு செய்து கால் பண்ண வேண்டாம்.", "record_opt_out"),
    ("ta", "என்னை அழைக்க வேண்டாம்.", "record_opt_out"),
])
def test_phrases_found_by_the_ears_benchmark(lang, heard, rule):
    assert pre_route(heard, lang).rule == rule


@pytest.mark.parametrize("lang, heard", [
    ("hi", "हाँ, मुझे रिन्यू करना है, लिंक भेज दीजिए।"),
    ("kn", "ಹೌದು, ರಿನ್ಯೂ ಮಾಡಬೇಕು, ಲಿಂಕ್ ಕಳುಹಿಸಿ."),
    ("ta", "ஆமாம், ரினியூ பண்ணணும், லிங்க் அனுப்புங்க."),
])
def test_yes_to_renewal_triggers_no_rule(lang, heard):
    assert pre_route(heard, lang) is None
