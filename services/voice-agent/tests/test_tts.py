import asyncio
import json
import wave

import httpx
import pytest

from agent.tts import PHONE_SAMPLE_RATE, Speech, TtsError, VocabTts, parse_voices, sentences


def run(coro):
    return asyncio.run(coro)


class FakeVocab:
    """Answers like Vocab; records requests. `fail` = status codes to return first, in order."""

    def __init__(self, *fail: int):
        self.fail = list(fail)
        self.requests: list[dict] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append({"body": body, "auth": request.headers.get("authorization")})
        if self.fail:
            code = self.fail.pop(0)
            return httpx.Response(code, json={"detail": f"error {code}"})
        return httpx.Response(200, content=b"\x01\x00" * 800)       # 800 samples = 0.1 s at 8 kHz


def make(fake: FakeVocab, voices=None) -> VocabTts:
    return VocabTts("http://vocab.test", "vk_test", voices or {"en": "hannah_en"},
                    transport=httpx.MockTransport(fake))


def test_request_asks_for_phone_audio_in_the_language_voice():
    fake = FakeVocab()
    speech = run(make(fake).synthesize("Hello Priya.", "en"))
    assert fake.requests[0]["auth"] == "Bearer vk_test"
    assert fake.requests[0]["body"] == {"input": "Hello Priya.", "voice": "hannah_en", "language_id": "en",
                                        "response_format": "pcm", "sample_rate": 8000, "speed": 1.0}
    assert speech.sample_rate == PHONE_SAMPLE_RATE and round(speech.duration_ms) == 100


def test_language_without_a_voice_is_a_clear_error():
    with pytest.raises(TtsError, match="no voice set for language 'kn'"):
        run(make(FakeVocab()).synthesize("ನಮಸ್ಕಾರ", "kn"))


def test_server_error_is_retried_once():
    fake = FakeVocab(500)
    assert run(make(fake).synthesize("Hello.", "en")).pcm
    assert len(fake.requests) == 2


def test_bad_request_is_not_retried():
    fake = FakeVocab(400)
    with pytest.raises(TtsError, match="HTTP 400: error 400"):
        run(make(fake).synthesize("Hello.", "en"))
    assert len(fake.requests) == 1


def test_repeated_lines_are_not_requested_again():
    fake = FakeVocab()
    tts = make(fake)

    async def twice():
        await tts.synthesize("This call is recorded.", "en")
        return await tts.synthesize("This call is recorded.", "en")

    assert run(twice()).cached and len(fake.requests) == 1


def test_empty_text_makes_no_request():
    fake = FakeVocab()
    assert run(make(fake).synthesize("  ", "en")).pcm == b"" and not fake.requests


def test_stream_speaks_sentence_by_sentence():
    fake = FakeVocab()
    text = "Your car policy ending 0193 expires on 18 December. Would you like to renew it today?"

    async def collect():
        return [p.text async for p in make(fake).stream(text, "en")]

    assert run(collect()) == ["Your car policy ending 0193 expires on 18 December.",
                              "Would you like to renew it today?"]


@pytest.mark.parametrize("text, expected", [
    ("The premium is Rs. 8,450 this year.", ["The premium is Rs. 8,450 this year."]),
    ("Cover is 18.5 lakh. Shall I send the payment link now?", ["Cover is 18.5 lakh. Shall I send the payment link now?"]),
    ("आपका प्रीमियम 8450 रुपये है। क्या मैं भुगतान लिंक भेज दूँ अभी आपको?",
     ["आपका प्रीमियम 8450 रुपये है।", "क्या मैं भुगतान लिंक भेज दूँ अभी आपको?"]),
    ("Okay. Thank you for your time today, have a good day!", ["Okay. Thank you for your time today, have a good day!"]),
])
def test_sentence_splitting(text, expected):
    assert sentences(text) == expected


def test_voice_setting_is_parsed():
    assert parse_voices("en:hannah_en, te:Bhuvana") == {"en": "hannah_en", "te": "Bhuvana"}
    with pytest.raises(ValueError):
        parse_voices("hannah_en")


def test_wav_file_is_phone_quality(tmp_path):
    path = Speech(b"\x00\x00" * 8000, 8000, "x", 0.0).save_wav(tmp_path / "a.wav")
    with wave.open(str(path)) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()) == (8000, 1, 2, 8000)


@pytest.mark.parametrize("sentence, pieces", [
    ("नमस्ते Ravi जी, मैं Jest Insurance Brokers से बोल रही हूँ, आपकी पॉलिसी के बारे में।",
     ["नमस्ते Ravi जी,", "मैं Jest Insurance Brokers से बोल रही हूँ,", "आपकी पॉलिसी के बारे में।"]),
    ("The premium is Rs 8,450 for this year.", ["The premium is Rs 8,450 for this year."]),   # number comma
    ("Okay, sure.", ["Okay, sure."]),                                                       # too short to split
    ("Hi, Priya, your policy ends soon.", ["Hi, Priya, your policy ends soon."]),         # "Hi, Priya," < 12 chars
])
def test_first_sentence_is_split_at_commas(sentence, pieces):
    from agent.tts import first_pieces
    assert first_pieces(sentence) == pieces


def test_only_the_first_sentence_is_split():
    fake = FakeVocab()
    text = "Hello Priya, your car policy ends on 18 December. If you like, I can send the payment link today."

    async def collect():
        return [p.text async for p in make(fake).stream(text, "en")]

    assert run(collect()) == ["Hello Priya,", "your car policy ends on 18 December.",
                              "If you like, I can send the payment link today."]
