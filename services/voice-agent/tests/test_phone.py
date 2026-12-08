"""The phone line: a fake Asterisk talks AudioSocket to the real server over a local socket."""
import asyncio
import json
import uuid

from aiohttp import ClientSession
from aiohttp.test_utils import TestServer

from agent.phone import AUDIO, DTMF, HANGUP, UUID, CallInfo, PhoneServer, frame, parse_info, read_message
from agent.tts import Speech
from agent.vad import FRAME_BYTES, RATE
from agent.voice_call import BARGE_IN_MS
from test_session import ScriptedLlm, text, tool
from test_voice_call import FakeEars, quiet, tone


class Mouth:
    """Every piece of speech is `ms` of audio."""
    def __init__(self, ms=200):
        self.ms = ms

    async def stream(self, text, language):
        for part in text.split(". "):
            yield Speech(b"\x01\x00" * (RATE * self.ms // 1000), RATE, part, 10.0)

    async def warm_up(self):
        pass


class Asterisk:
    """The phone system's side of one call."""
    def __init__(self, port):
        self.port = port
        self.audio: list[tuple[float, bytes]] = []
        self.hung_up = False
        self.closed = asyncio.Event()

    async def dial(self, call_uuid: str):
        self.reader, self.writer = await asyncio.open_connection("127.0.0.1", self.port)
        self.writer.write(frame(UUID, uuid.UUID(call_uuid).bytes))
        await self.writer.drain()
        self._task = asyncio.create_task(self._listen())

    async def _listen(self):
        loop = asyncio.get_running_loop()
        try:
            while True:
                kind, payload = await read_message(self.reader)
                if kind == AUDIO:
                    self.audio.append((loop.time(), payload))
                elif kind == HANGUP:
                    self.hung_up = True
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            self.closed.set()

    async def say(self, pcm: bytes):
        for i in range(0, len(pcm), FRAME_BYTES):
            self.writer.write(frame(AUDIO, pcm[i:i + FRAME_BYTES]))
        await self.writer.drain()

    async def send(self, kind, payload=b""):
        self.writer.write(frame(kind, payload))
        await self.writer.drain()

    async def wait_for_quiet(self, gap=0.3, at_most=10.0):
        """Until no bot audio has arrived for `gap` seconds."""
        loop = asyncio.get_running_loop()
        end = loop.time() + at_most
        await asyncio.sleep(gap)
        while loop.time() < end and (not self.audio or loop.time() - self.audio[-1][0] < gap):
            await asyncio.sleep(0.05)


async def phone(tmp_path, *llm_results, heard=(), mouth=None, info=None):
    server = PhoneServer(ScriptedLlm(*llm_results), FakeEars(*heard), mouth or Mouth(), out_root=tmp_path)
    tcp = await asyncio.start_server(server.handle, "127.0.0.1", 0)
    call_uuid = str(uuid.uuid4())
    server.register(call_uuid, info or CallInfo(mode="outbound", lang="en", sample="motor"))
    line = Asterisk(tcp.sockets[0].getsockname()[1])
    await line.dial(call_uuid)
    return server, tcp, line


def transcript(tmp_path):
    [path] = tmp_path.glob("*/transcript.json")
    return json.loads(path.read_text())


def run(coro):
    return asyncio.run(coro)


def test_greeting_comes_as_20ms_frames_at_the_pace_it_plays(tmp_path):
    async def go():
        server, tcp, line = await phone(tmp_path)
        await line.wait_for_quiet()
        line.writer.close()
        await line.closed.wait()
        tcp.close()
        return line

    line = run(go())
    assert line.audio and all(len(p) == FRAME_BYTES for _, p in line.audio)
    played = line.audio[-1][0] - line.audio[0][0]
    # n frames of 20 ms, less the bit sent ahead: not dumped all at once
    assert played >= (len(line.audio) * 0.02 - 0.06) * 0.8


def test_a_whole_call_ends_with_the_bot_hanging_up(tmp_path):
    async def go():
        server, tcp, line = await phone(
            tmp_path, text("Your car policy ends on 18 December. Shall I renew it?"),
            tool("request_payment_link", channel="SMS"), heard=["7712", "yes send the link"])
        await line.wait_for_quiet()
        await line.say(tone(600) + quiet(800))
        await line.wait_for_quiet()
        await line.say(tone(600) + quiet(800))
        await asyncio.wait_for(line.closed.wait(), timeout=10)
        tcp.close()
        return server, line

    server, line = run(go())
    assert line.hung_up and server.active == 0
    t = transcript(tmp_path)
    assert t["outcome"] == "PAYMENT_LINK_REQUESTED"
    assert [x["text"] for x in t["turns"] if x["speaker"] == "customer"] == ["7712", "yes send the link"]


def test_talking_over_the_bot_stops_its_audio_at_once(tmp_path):
    async def go():
        server, tcp, line = await phone(tmp_path, text("Sure."), heard=["7712"], mouth=Mouth(ms=3000))
        while not line.audio:
            await asyncio.sleep(0.01)
        await line.say(tone(BARGE_IN_MS + 300) + quiet(800))
        stopped_at = asyncio.get_running_loop().time()
        await line.wait_for_quiet()
        early = [p for t, p in line.audio if t < stopped_at + 0.25]
        line.writer.close()
        await line.closed.wait()
        tcp.close()
        return line, early

    line, early = run(go())
    # the 3 s greeting piece was cut: far less than 3 s of it reached the line
    assert len(early) * 0.02 < 1.0
    t = transcript(tmp_path)
    assert any(x.get("event") == "barge_in" for x in t["turns"])
    assert [x["text"] for x in t["turns"] if x["speaker"] == "customer" and x.get("text")] == ["7712"]


def test_caller_hanging_up_ends_the_session(tmp_path):
    async def go():
        server, tcp, line = await phone(tmp_path)
        await line.wait_for_quiet()
        await line.send(DTMF, b"5")                  # a key press is only logged
        await line.send(HANGUP)
        await asyncio.wait_for(line.closed.wait(), timeout=5)
        tcp.close()
        return server

    server = run(go())
    assert server.active == 0 and transcript(tmp_path)["outcome"] is None


def test_helpline_call_uses_the_registered_caller_and_language(tmp_path):
    async def go():
        server, tcp, line = await phone(tmp_path, info=CallInfo(mode="inbound", lang="hi", caller="+919876500001"))
        await line.wait_for_quiet()
        await line.send(HANGUP)
        await asyncio.wait_for(line.closed.wait(), timeout=5)
        tcp.close()

    run(go())
    assert transcript(tmp_path)["language"] == "hi"
    assert next(tmp_path.iterdir()).name.split("-")[2] == "hi"


def test_a_connection_without_a_call_uuid_is_closed(tmp_path):
    async def go():
        server = PhoneServer(ScriptedLlm(), FakeEars(), Mouth(), out_root=tmp_path)
        tcp = await asyncio.start_server(server.handle, "127.0.0.1", 0)
        reader, writer = await asyncio.open_connection("127.0.0.1", tcp.sockets[0].getsockname()[1])
        writer.write(frame(AUDIO, quiet(20)))
        await writer.drain()
        data = await asyncio.wait_for(reader.read(), timeout=5)
        tcp.close()
        return server, data

    server, data = run(go())
    assert data == b"" and server.active == 0 and not list(tmp_path.iterdir())


def test_dialplan_registers_call_details_over_http(tmp_path):
    async def go():
        server = PhoneServer(ScriptedLlm(), FakeEars(), Mouth(), out_root=tmp_path)
        http = TestServer(server.http_app())
        await http.start_server()
        call_uuid = str(uuid.uuid4())
        async with ClientSession() as s:
            ok = await s.post(http.make_url(f"/calls/{call_uuid}"),
                              data={"mode": "inbound", "lang": "kn", "caller": "+91 98765-00002"})
            bad = await s.post(http.make_url("/calls/not-a-uuid"), data={"lang": "kn"})
            statuses = ok.status, bad.status
        await http.close()
        return server, call_uuid, statuses

    server, call_uuid, statuses = run(go())
    assert statuses == (204, 400)
    info = server.take_info(call_uuid)
    assert (info.mode, info.lang, info.caller) == ("inbound", "kn", "+919876500002")
    assert server.take_info(call_uuid).caller == "unknown"      # used once; then the default


def test_unknown_values_fall_back_to_defaults():
    info = parse_info({"mode": "sideways", "lang": "fr", "caller": "abc", "sample": "boat",
                       "crm_call_id": "../../etc"}, "ta")
    assert (info.mode, info.lang, info.caller, info.sample, info.crm_call_id) == \
        ("inbound", "ta", "unknown", "motor", None)
    assert parse_info({"mode": "outbound", "crm_call_id": "clx9abc_1-2"}, "en").crm_call_id == "clx9abc_1-2"
