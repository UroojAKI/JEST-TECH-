"""The Exotel line: a fake Exotel Voicebot applet talks to the real server over a WebSocket."""
import asyncio
import base64
import json
import math
import struct

import aiohttp
from aiohttp.test_utils import TestServer

from agent.exotel import (CHUNK_BYTES, Handover, find_renewal_call, prune_results, indian_number, is_mulaw, make_app,
                          mulaw_to_pcm, pcm_to_mulaw)
from agent.vad import FRAME_BYTES, RATE
from agent.voice_call import BARGE_IN_MS
from test_phone import Mouth
from test_session import ScriptedLlm, text, tool
from test_voice_call import FakeEars, quiet, tone

USER, PASSWORD = "exotel", "a" * 24
AUTH = aiohttp.BasicAuth(USER, PASSWORD)


class Exotel:
    """Exotel's side of one call: the Voicebot applet."""
    def __init__(self, ws):
        self.ws = ws
        self.media: list[tuple[float, bytes]] = []
        self.clears = 0
        self.closed = asyncio.Event()
        self.mulaw = False
        self._task = asyncio.create_task(self._listen())

    async def _listen(self):
        loop = asyncio.get_running_loop()
        async for msg in self.ws:
            if msg.type == aiohttp.WSMsgType.TEXT:
                data = json.loads(msg.data)
                if data["event"] == "media":
                    self.media.append((loop.time(), base64.b64decode(data["media"]["payload"])))
                elif data["event"] == "clear":
                    self.clears += 1
        self.closed.set()

    async def start(self, caller="09876500001", encoding="raw", custom=None):
        self.mulaw = encoding == "ulaw"
        await self.ws.send_str(json.dumps({"event": "connected"}))
        await self.ws.send_str(json.dumps({
            "event": "start", "sequence_number": 1, "stream_sid": "s1",
            "start": {"stream_sid": "s1", "call_sid": "CA123", "account_sid": "acc", "from": caller,
                      "to": "08047000000", "custom_parameters": custom or {},
                      "media_format": {"encoding": encoding, "sample_rate": "8000", "bit_rate": "128kbps"}}}))

    async def say(self, pcm: bytes):
        for i in range(0, len(pcm), FRAME_BYTES * 5):           # 100 ms per message
            piece = pcm[i:i + FRAME_BYTES * 5]
            payload = pcm_to_mulaw(piece) if self.mulaw else piece
            await self.ws.send_str(json.dumps({"event": "media", "stream_sid": "s1",
                                               "media": {"chunk": i, "timestamp": "0",
                                                         "payload": base64.b64encode(payload).decode()}}))

    async def stop(self):
        await self.ws.send_str(json.dumps({"event": "stop", "stream_sid": "s1",
                                           "stop": {"call_sid": "CA123", "reason": "callended"}}))

    async def wait_for_quiet(self, gap=0.6, at_most=10.0):
        loop = asyncio.get_running_loop()
        end = loop.time() + at_most
        await asyncio.sleep(gap)
        while loop.time() < end and (not self.media or loop.time() - self.media[-1][0] < gap):
            await asyncio.sleep(0.05)


async def connect(tmp_path, *llm_results, heard=(), mouth=None, query="?mode=outbound&lang=en&sample=motor",
                  auth=AUTH, **app_options):
    app = make_app(ScriptedLlm(*llm_results), FakeEars(*heard), mouth or Mouth(), user=USER, password=PASSWORD,
                   out_root=tmp_path, warm_up=False, **app_options)
    server = TestServer(app)
    await server.start_server()
    http = aiohttp.ClientSession()
    ws = await http.ws_connect(server.make_url("/exotel" + query), auth=auth)
    return app, server, http, Exotel(ws)


async def close(server, http, line, app=None):
    await line.ws.close()
    for _ in range(40):                     # the server tidies up just after the socket closes
        if app is None or app["stats"]["active"] == 0:
            break
        await asyncio.sleep(0.05)
    await http.close()
    await server.close()


def transcript(tmp_path):
    [path] = tmp_path.glob("*/transcript.json")
    return json.loads(path.read_text())


def run(coro):
    return asyncio.run(coro)


def test_greeting_is_sent_in_chunks_exotel_accepts(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path)
        await line.start()
        await line.wait_for_quiet()
        await close(server, http, line)
        return line

    line = run(go())
    assert line.media and all(len(p) == CHUNK_BYTES for _, p in line.media)    # 200 ms, a multiple of 320
    assert CHUNK_BYTES % 320 == 0 and CHUNK_BYTES >= 3200


def test_a_whole_call_ends_with_the_bot_closing_the_stream(tmp_path):
    async def go():
        app, server, http, line = await connect(
            tmp_path, text("Your car policy ends on 18 December. Shall I renew it?"),
            tool("request_payment_link", channel="SMS"), heard=["7712", "yes send the link"])
        await line.start()
        await line.wait_for_quiet()
        await line.say(tone(600) + quiet(800))
        await line.wait_for_quiet()
        await line.say(tone(600) + quiet(800))
        await asyncio.wait_for(line.closed.wait(), timeout=15)
        await close(server, http, line, app)
        return app

    app = run(go())
    assert app["stats"]["active"] == 0
    t = transcript(tmp_path)
    assert t["outcome"] == "PAYMENT_LINK_REQUESTED"
    assert [x["text"] for x in t["turns"] if x["speaker"] == "customer"] == ["7712", "yes send the link"]


def test_talking_over_the_bot_clears_exotels_queue(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path, text("Sure."), heard=["7712"], mouth=Mouth(ms=3000))
        await line.start()
        while not line.media:
            await asyncio.sleep(0.01)
        await line.say(tone(BARGE_IN_MS + 300) + quiet(800))
        await line.wait_for_quiet()
        await close(server, http, line)
        return line

    line = run(go())
    assert line.clears >= 1
    t = transcript(tmp_path)
    assert any(x.get("event") == "barge_in" for x in t["turns"])
    assert [x["text"] for x in t["turns"] if x["speaker"] == "customer" and x.get("text")] == ["7712"]


def test_customer_hanging_up_ends_the_session(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path)
        await line.start()
        await line.wait_for_quiet()
        await line.ws.send_str(json.dumps({"event": "dtmf", "stream_sid": "s1", "dtmf": {"digit": "5"}}))
        await line.stop()
        await asyncio.wait_for(line.closed.wait(), timeout=5)
        await close(server, http, line, app)
        return app

    app = run(go())
    assert app["stats"]["active"] == 0 and transcript(tmp_path)["outcome"] is None


def test_helpline_call_takes_caller_from_exotel_and_language_from_the_url(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path, query="?mode=inbound&lang=hi")
        await line.start(caller="09876500001", encoding="ulaw")
        await line.wait_for_quiet()
        await line.stop()
        await asyncio.wait_for(line.closed.wait(), timeout=5)
        await close(server, http, line)
        return line

    line = run(go())
    assert transcript(tmp_path)["language"] == "hi"
    assert line.media and all(len(p) == CHUNK_BYTES // 2 for _, p in line.media)   # mu-law: 1 byte a sample


def test_custom_parameters_from_exotel_override_the_url(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path, query="?mode=inbound&lang=en")
        await line.start(custom={"lang": "ta"})
        await line.wait_for_quiet()
        await line.stop()
        await asyncio.wait_for(line.closed.wait(), timeout=5)
        await close(server, http, line)

    run(go())
    assert transcript(tmp_path)["language"] == "ta"


def test_wrong_or_missing_password_is_refused(tmp_path):
    async def go():
        app = make_app(ScriptedLlm(), FakeEars(), Mouth(), user=USER, password=PASSWORD,
                       out_root=tmp_path, warm_up=False)
        server = TestServer(app)
        await server.start_server()
        statuses = []
        async with aiohttp.ClientSession() as http:
            for auth in (None, aiohttp.BasicAuth(USER, "b" * 24)):
                try:
                    await http.ws_connect(server.make_url("/exotel"), auth=auth)
                    statuses.append(101)
                except aiohttp.WSServerHandshakeError as e:
                    statuses.append(e.status)
        await server.close()
        return statuses

    assert run(go()) == [401, 401]
    assert not list(tmp_path.iterdir())


def test_mulaw_round_trip_keeps_the_sound():
    n = 800
    pcm = struct.pack(f"<{n}h", *(int(8000 * math.sin(2 * math.pi * 300 * i / RATE)) for i in range(n)))
    back = struct.unpack(f"<{n}h", mulaw_to_pcm(pcm_to_mulaw(pcm)))
    orig = struct.unpack(f"<{n}h", pcm)
    assert max(abs(a - b) for a, b in zip(orig, back)) < 300        # mu-law steps at this loudness
    assert mulaw_to_pcm(b"\xff") == b"\x00\x00"                     # mu-law silence


def test_formats_and_numbers():
    assert is_mulaw({"encoding": "ulaw"}) and is_mulaw({"encoding": "audio/x-mulaw"})
    assert not is_mulaw({"encoding": "raw"}) and not is_mulaw({"encoding": "slin"}) and not is_mulaw(None)
    assert indian_number("09876500001") == "+919876500001"
    assert indian_number("9876500001") == "+919876500001"
    assert indian_number("919876500001") == "+919876500001"
    assert indian_number("+91 98765 00001") == "+919876500001"
    assert indian_number("") == ""


# ---------------------------------------------------------------- renewal calls and hand-over

class Lookup:
    """The CRM's renewal call lookup."""
    def __init__(self, *answers):
        self.answers = list(answers)
        self.asked = []

    async def __call__(self, call_sid, phones):
        self.asked.append((call_sid, phones))
        return self.answers.pop(0) if self.answers else None


def test_renewal_call_is_found_in_the_crm_by_exotels_call_sid(tmp_path):
    lookup = Lookup(None, {"id": "voice-call-1", "language": "kn"})      # found on the second try

    async def go():
        app, server, http, line = await connect(tmp_path, query="?mode=outbound", find_call=lookup)
        await line.start(caller="09876500001")
        await line.wait_for_quiet(at_most=15)
        await line.stop()
        await asyncio.wait_for(line.closed.wait(), timeout=5)
        await close(server, http, line, app)

    run(go())
    assert lookup.asked[0] == ("CA123", ["+919876500001", "+918047000000"])
    assert transcript(tmp_path)["language"] == "kn"              # the CRM's language, not the URL's


def test_renewal_call_unknown_to_the_crm_is_closed_and_handed_to_a_person(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path, query="?mode=outbound", find_call=Lookup())
        await line.start()
        await asyncio.wait_for(line.closed.wait(), timeout=10)
        status = await (await http.get(server.make_url(f"/exotel/next/{PASSWORD}?CallSid=CA123"))).text()
        await close(server, http, line, app)
        return line, status

    line, status = run(go())
    assert not line.media and status == "person" and not list(tmp_path.iterdir())


def test_passthru_connects_a_person_only_when_the_bot_handed_over(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path)
        app["handover"].record("CA-bye", False)
        app["handover"].record("CA-person", True)
        url = lambda sid, token=PASSWORD: server.make_url(f"/exotel/next/{token}?CallSid={sid}")
        codes = []
        for target in (url("CA-bye"), url("CA-person"), url("CA-unknown"), url("CA-person", token="wrong")):
            r = await http.get(target, allow_redirects=False)
            codes.append(r.status)
        r = await http.post(server.make_url(f"/exotel/next/{PASSWORD}"), data={"CallSid": "CA-bye"},
                            allow_redirects=False)
        codes.append(r.status)
        await close(server, http, line, app)
        return codes

    # hang up; person; never finished by the bot -> person; wrong token; already answered -> person
    assert run(go()) == [302, 200, 200, 404, 200]


def test_bot_ending_a_call_with_a_transfer_is_recorded_for_passthru(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path, text("Sure."), tool("transfer_to_agent", reason="asked"),
                                                heard=["7712", "let me talk to a person"])
        await line.start()
        await line.wait_for_quiet()
        await line.say(tone(600) + quiet(800))
        await line.wait_for_quiet()
        await line.say(tone(600) + quiet(800))
        await asyncio.wait_for(line.closed.wait(), timeout=15)
        r = await http.get(server.make_url(f"/exotel/next/{PASSWORD}?CallSid=CA123"), allow_redirects=False)
        await close(server, http, line, app)
        return r.status

    assert run(go()) == 200
    assert transcript(tmp_path)["outcome"] == "TRANSFERRED"


def test_calls_beyond_the_limit_are_refused(tmp_path):
    async def go():
        app, server, http, line = await connect(tmp_path, max_calls=1)
        await line.start()
        await line.wait_for_quiet()
        try:
            await http.ws_connect(server.make_url("/exotel"), auth=AUTH)
            status = 101
        except aiohttp.WSServerHandshakeError as e:
            status = e.status
        await close(server, http, line, app)
        return status

    assert run(go()) == 503


def test_handover_forgets_old_calls():
    t = [0.0]
    book = Handover(clock=lambda: t[0])
    book.record("CA1", False)
    t[0] = Handover.TTL_S + 1
    assert book.to_person("CA1") is True                 # too old to trust: a person


def test_lookup_gives_up_when_the_crm_is_down():
    async def broken(sid, phones):
        raise RuntimeError("connection refused")

    assert run(find_renewal_call(broken, "CA1", ["9876500001"], wait_s=0)) is None


def test_saved_calls_are_deleted_after_the_retention_period(tmp_path):
    import os
    old, new = tmp_path / "old-call", tmp_path / "new-call"
    for folder in (old, new):
        folder.mkdir()
        (folder / "transcript.json").write_text("{}")
    os.utime(old, (0, 1_000_000))
    now = 1_000_000 + 31 * 86400
    os.utime(new, (0, now - 86400))
    assert prune_results(tmp_path, 30, now=now) == 1
    assert not old.exists() and new.exists()
    assert prune_results(tmp_path, 0, now=now) == 0           # 0 = keep everything
