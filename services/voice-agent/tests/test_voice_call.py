"""The live call loop, with fake ears/mouth and a fake clock: no network, no waiting."""
import asyncio
import math
import struct

from agent.fake_crm import FakeCrm
from agent.session import CallSession
from agent.stt import Transcript
from agent.tts import Speech
from agent.vad import FRAME_BYTES, RATE, Vad
from agent.voice_call import BARGE_IN_MS, VoiceCall
from test_session import ScriptedLlm, text, tool


def tone(ms: int, level: int = 6000) -> bytes:
    n = RATE * ms // 1000
    return struct.pack(f"<{n}h", *(int(level * math.sin(2 * math.pi * 300 * i / RATE)) for i in range(n)))


def quiet(ms: int) -> bytes:
    return b"\x00\x00" * (RATE * ms // 1000)


# ---------------------------------------------------------------- VAD

def test_vad_finds_one_utterance_with_its_start():
    vad = Vad()
    events = vad.feed(quiet(500) + tone(800) + quiet(800))
    assert [e.kind for e in events] == ["start", "end"]
    # 800 ms of voice + 200 ms kept before the start + the 700 ms of quiet that ended it
    assert abs(len(events[1].pcm) / 2 / RATE * 1000 - (800 + 200 + 700)) <= 80


def test_vad_short_pause_does_not_end_the_utterance():
    events = Vad().feed(tone(500) + quiet(400) + tone(500) + quiet(800))
    assert [e.kind for e in events] == ["start", "end"]


def test_vad_ignores_a_click():
    events = Vad().feed(quiet(300) + tone(100) + quiet(800))
    assert [e.kind for e in events] == ["start", "end"] and events[1].pcm == b""   # too short to be words


def test_vad_learns_background_noise():
    vad = Vad()
    hum = tone(2000, level=400)                  # steady background hum louder than the minimum level
    vad.feed(hum)
    assert not vad.in_speech
    events = vad.feed(tone(600, level=6000) + tone(800, level=400))
    assert [e.kind for e in events] == ["start", "end"]


def test_vad_accepts_any_chunk_size():
    vad = Vad()
    audio = tone(600) + quiet(800)
    events = []
    for i in range(0, len(audio), 100):           # odd-sized pieces, as a network delivers them
        events += vad.feed(audio[i:i + 100])
    assert [e.kind for e in events] == ["start", "end"]
    assert FRAME_BYTES == 320


# ---------------------------------------------------------------- the call

class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class FakeEars:
    def __init__(self, *texts):
        self.texts = list(texts)

    async def transcribe(self, pcm, rate, language, keyterms=None):
        return Transcript(self.texts.pop(0) if self.texts else "", f"{language}-IN", 120.0, len(pcm) / 16)


class FakeMouth:
    """Every piece of speech is 1 s of audio."""
    async def stream(self, text, language):
        for part in text.split(". "):
            yield Speech(b"\x00\x00" * RATE, RATE, part, 50.0)


class Call:
    def __init__(self, tmp_path, *llm_results, heard=()):
        self.clock = Clock()
        self.json, self.audio = [], []
        self.crm = FakeCrm("motor", "en")
        self.session = CallSession("c", self.crm, ScriptedLlm(*llm_results))

        async def send_json(m):
            self.json.append(m)

        async def send_audio(b):
            self.audio.append(b)

        self.call = VoiceCall(self.session, FakeEars(*heard), FakeMouth(), send_json=send_json,
                              send_audio=send_audio, language="en", out_dir=tmp_path, clock=self.clock)

    def types(self, kind):
        return [m for m in self.json if m["type"] == kind]

    async def start(self):
        # As on the server: the greeting runs in the background while audio keeps arriving.
        self.starting = asyncio.create_task(self.call.start())
        await self.settle()

    async def say(self, ms=600):
        await self.call.feed_audio(tone(ms) + quiet(800))
        await self.settle()

    async def settle(self):
        """Let the call's tasks run (they check the fake clock every 0.1 s of real time)."""
        for _ in range(3):
            await asyncio.sleep(0.12)

    def finish_playing(self):
        self.clock.t = self.call._play_until + 0.01


def run(coro):
    return asyncio.run(coro)


def test_spoken_answer_is_heard_answered_and_timed(tmp_path):
    async def go():
        c = Call(tmp_path, text("Your car policy ends on 18 December. Shall I renew it?"), heard=["7712"])
        await c.start()
        assert c.types("bot")[0]["text"].startswith("Hello Priya") and c.audio
        c.finish_playing()
        await c.say()
        c.finish_playing()
        await c.settle()
        return c

    c = run(go())
    assert c.types("heard")[0]["text"] == "7712"
    assert "18 December" in c.types("bot")[1]["text"]
    lat = c.types("latency")[0]
    assert lat["stt_ms"] == 120 and lat["wait_for_end_ms"] == 700 and lat["total_ms"] >= 700
    assert (tmp_path / "turn-01-customer.wav").exists() and (tmp_path / "turn-01-bot.wav").exists()
    assert c.types("state")[-1]["value"] == "listening"


def test_sounds_while_the_bot_speaks_are_not_answered(tmp_path):
    async def go():
        c = Call(tmp_path, heard=["should never be heard"])
        await c.start()
        assert c.call.bot_speaking
        await c.say(ms=200)                        # a cough or an echo of the bot: shorter than barge-in
        return c

    c = run(go())
    assert not c.types("heard") and not c.types("stop_audio")


def test_talking_over_the_bot_stops_it_and_is_answered(tmp_path):
    async def go():
        c = Call(tmp_path, text("Sure."), heard=["7712"])
        await c.start()
        assert c.call.bot_speaking
        await c.say(ms=BARGE_IN_MS + 300)
        c.finish_playing()
        await c.settle()
        return c

    c = run(go())
    assert c.types("stop_audio") and c.types("heard")[0]["text"] == "7712"


def test_typed_text_skips_the_ears_and_has_no_latency(tmp_path):
    async def go():
        c = Call(tmp_path, text("Your policy ends on 18 December."))
        await c.start()
        c.finish_playing()
        await c.call.typed("7712")
        await c.settle()
        return c

    c = run(go())
    assert c.types("heard")[0] == {"type": "heard", "text": "7712", "typed": True}
    assert not c.types("latency")


def test_call_ends_after_the_bot_closes_it(tmp_path):
    async def go():
        c = Call(tmp_path, text("Your car policy ends on 18 December. Shall I renew it?"),
                 tool("request_payment_link", channel="SMS"), heard=["7712", "yes send the link"])
        await c.start()
        c.finish_playing()
        await c.say()
        c.finish_playing()
        await c.settle()
        await c.say()
        c.finish_playing()
        await c.settle()
        c.finish_playing()
        await c.settle()
        return c

    c = run(go())
    ended = c.types("ended")
    assert ended and ended[0]["outcome"] == "PAYMENT_LINK_REQUESTED"
    assert (tmp_path / "transcript.json").exists()


def test_hanging_up_ends_the_session(tmp_path):
    async def go():
        c = Call(tmp_path)
        await c.start()
        await c.call.hangup()
        return c

    c = run(go())
    assert c.session.ended and c.types("ended")[0]["outcome"] is None
    assert c.crm.events[-1]["outcome"] == "NO_OUTCOME"


class SlowMouth(FakeMouth):
    """The second piece of every reply takes until `release` is set, as a slow speech server would."""
    def __init__(self):
        self.release = asyncio.Event()

    async def stream(self, text, language):
        yield Speech(b"\x00\x00" * RATE, RATE, "first", 50.0)
        await self.release.wait()
        yield Speech(b"\x00\x00" * RATE, RATE, "second", 50.0)


def test_talking_over_the_bot_between_two_pieces_still_stops_it(tmp_path):
    async def go():
        c = Call(tmp_path, text("Sure."), heard=["7712"])
        c.call.tts = SlowMouth()
        await c.start()
        c.finish_playing()                         # first piece has played; the second is not ready yet
        assert c.call.bot_speaking                 # ...but the bot is still in the middle of its reply
        await c.say(ms=BARGE_IN_MS + 300)
        c.call.tts.release.set()
        await c.settle()
        return c

    c = run(go())
    assert c.types("stop_audio") and c.types("heard")[0]["text"] == "7712"
