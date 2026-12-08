"""Real phone calls: Asterisk connects each call to the bot over AudioSocket.

    .venv/bin/python -m agent.phone                     # fake CRM, then dial in (asterisk/README.md)
    .venv/bin/python -m agent.phone --real-crm          # CRM at CRM_BASE_URL

Two listeners, both on 127.0.0.1 (Asterisk runs on the same machine):
  :9093  HTTP   POST /calls/<uuid>  what the call is, sent by the dialplan just before the call
                is handed over (form fields, all optional):
                  mode         inbound (helpline, default) | outbound (renewal)
                  lang         en | hi | kn | ta (default: --lang)
                  caller       the caller's number (helpline: finds the customer)
                  sample       outbound with the fake CRM: motor | health
                  crm_call_id  outbound with --real-crm: the CRM's voice call id
  :9092  TCP    AudioSocket: the call's audio, both ways.

AudioSocket messages are [kind: 1 byte][length: 2 bytes, big-endian][payload]:
  0x01 the call's UUID (first message)    0x10 audio: 16-bit mono PCM, 8 kHz, little-endian
  0x03 a key pressed (DTMF)               0x00 hang up          0xff error
The bot's audio goes back in 20 ms frames at the pace it plays, so that when the customer
talks over the bot the audio not yet sent can be dropped at once (Asterisk would
otherwise play everything already sent).

Every call is saved in results/phone/<call>/ like web calls: audio of both sides and
transcript.json.
"""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import os
import re
import time
import uuid as uuidlib
from dataclasses import dataclass
from pathlib import Path

from aiohttp import web

from agent.call_setup import new_session
from agent.env import load_env
from agent.fake_crm import SAMPLES
from agent.lines import LANGUAGES
from agent.llm import LlmClient
from agent.stt import SarvamStt
from agent.tts import tts_from_env
from agent.vad import FRAME_BYTES, FRAME_MS
from agent.voice_call import VoiceCall

HANGUP, UUID, DTMF, AUDIO, ERROR = 0x00, 0x01, 0x03, 0x10, 0xFF

RESULTS = Path(__file__).resolve().parent.parent / "results" / "phone"
INFO_TTL_S = 60.0           # call details not picked up by a call within this time are dropped
MAX_PENDING = 1000
HANGUP_WAIT_S = 15.0        # when the bot ends the call: longest wait for its last words to play
log = logging.getLogger("voice-phone")


# ---------------------------------------------------------------- the wire format

def frame(kind: int, payload: bytes = b"") -> bytes:
    return bytes([kind]) + len(payload).to_bytes(2, "big") + payload


async def read_message(reader: asyncio.StreamReader) -> tuple[int, bytes]:
    """Raises asyncio.IncompleteReadError when Asterisk closes the connection."""
    head = await reader.readexactly(3)
    n = int.from_bytes(head[1:3], "big")
    return head[0], (await reader.readexactly(n) if n else b"")


class LineAudio:
    """The bot's audio to the phone line, sent at the pace it plays.

    A little is sent ahead (LEAD_S) so a late wake-up never leaves a gap in the voice.
    """
    LEAD_S = 0.06

    def __init__(self, writer: asyncio.StreamWriter):
        self._w = writer
        self._buf = bytearray()
        self._wake = asyncio.Event()
        self.closed = False
        self._hung_up = False
        self.hangup_task: asyncio.Task | None = None
        self._task = asyncio.create_task(self._play())

    async def send_audio(self, pcm: bytes) -> None:
        if not self.closed:
            self._buf += pcm
            self._wake.set()

    def clear(self) -> None:
        """The customer talked over the bot: drop what has not been sent yet."""
        self._buf.clear()

    @property
    def pending_ms(self) -> float:
        return len(self._buf) / FRAME_BYTES * FRAME_MS

    async def _play(self) -> None:
        loop = asyncio.get_running_loop()
        due = 0.0
        while not self.closed:
            if not self._buf:
                self._wake.clear()
                await self._wake.wait()
                due = max(due, loop.time() - self.LEAD_S)   # after a pause, start again from now
                continue
            piece = bytes(self._buf[:FRAME_BYTES])
            del self._buf[:FRAME_BYTES]
            if not await self._write(AUDIO, piece.ljust(FRAME_BYTES, b"\x00")):
                return
            due += FRAME_MS / 1000
            if (wait := due - loop.time()) > 0:
                await asyncio.sleep(wait)

    async def _write(self, kind: int, payload: bytes = b"") -> bool:
        if self.closed:
            return False
        try:
            self._w.write(frame(kind, payload))
            await self._w.drain()
            return True
        except (ConnectionError, RuntimeError):
            self.closed = True
            return False

    def hang_up_soon(self) -> None:
        """The bot ended the call: let its last words play, then hang up."""
        if not self.hangup_task:
            self.hangup_task = asyncio.create_task(self.hang_up())

    async def hang_up(self) -> None:
        if self._hung_up:
            return
        self._hung_up = True
        deadline = asyncio.get_running_loop().time() + HANGUP_WAIT_S
        while self._buf and not self.closed and asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(0.05)
        await asyncio.sleep(self.LEAD_S + 0.2)       # what was sent ahead is still playing
        await self._write(HANGUP)
        await self.close()

    async def close(self) -> None:
        self.closed = True
        if self._task is not asyncio.current_task():
            self._task.cancel()
        with contextlib.suppress(Exception):
            self._w.close()
            await self._w.wait_closed()


# ---------------------------------------------------------------- call details

@dataclass
class CallInfo:
    mode: str = "inbound"
    lang: str = "en"
    caller: str = "unknown"
    sample: str = "motor"
    crm_call_id: str | None = None

    @property
    def inbound(self) -> bool:
        return self.mode != "outbound"


def parse_info(form, default_lang: str) -> CallInfo:
    """Only known values are taken; anything else falls back to the default."""
    caller = re.sub(r"[^0-9+]", "", str(form.get("caller", "")))[:20]
    crm_call_id = str(form.get("crm_call_id", ""))
    return CallInfo(
        mode="outbound" if form.get("mode") == "outbound" else "inbound",
        lang=form.get("lang") if form.get("lang") in LANGUAGES else default_lang,
        caller=caller or "unknown",
        sample=form.get("sample") if form.get("sample") in SAMPLES else "motor",
        crm_call_id=crm_call_id if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", crm_call_id) else None,
    )


# ---------------------------------------------------------------- the server

class PhoneServer:
    def __init__(self, llm, stt, tts, *, real_crm: bool = False, default_lang: str = "en",
                 out_root: Path = RESULTS):
        self.llm, self.stt, self.tts = llm, stt, tts
        self.real_crm = real_crm
        self.default_lang = default_lang
        self.out_root = out_root
        self._pending: dict[str, tuple[CallInfo, float]] = {}
        self.active = 0

    # call details, from the dialplan

    def register(self, call_uuid: str, info: CallInfo) -> None:
        now = time.monotonic()
        self._pending = {k: v for k, v in self._pending.items() if now - v[1] < INFO_TTL_S}
        if len(self._pending) >= MAX_PENDING:
            raise OverflowError("too many calls waiting")
        self._pending[call_uuid] = (info, now)

    def take_info(self, call_uuid: str) -> CallInfo:
        found = self._pending.pop(call_uuid, None)
        if found and time.monotonic() - found[1] < INFO_TTL_S:
            return found[0]
        log.warning("call %s: no details registered; taken as a helpline call", call_uuid)
        return CallInfo(lang=self.default_lang)

    async def http_register(self, request: web.Request) -> web.Response:
        try:
            call_uuid = str(uuidlib.UUID(request.match_info["uuid"]))
        except ValueError:
            return web.Response(status=400, text="not a UUID")
        try:
            self.register(call_uuid, parse_info(await request.post(), self.default_lang))
        except OverflowError:
            return web.Response(status=503, text="busy")
        return web.Response(status=204)

    async def http_health(self, _request: web.Request) -> web.Response:
        return web.json_response({"ok": True, "active_calls": self.active})

    def http_app(self) -> web.Application:
        app = web.Application(client_max_size=4096)
        app.router.add_post("/calls/{uuid}", self.http_register)
        app.router.add_get("/health", self.http_health)
        return app

    # one call

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            kind, payload = await asyncio.wait_for(read_message(reader), timeout=5)
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionError):
            writer.close()
            return
        if kind != UUID or len(payload) != 16:
            log.warning("AudioSocket connection did not start with a call UUID; closed")
            writer.close()
            return
        call_uuid = str(uuidlib.UUID(bytes=payload))
        info = self.take_info(call_uuid)
        call_id = f"phone-{call_uuid[:8]}"
        session, crm, who = new_session(self.llm, inbound=info.inbound, lang=info.lang, caller=info.caller,
                                        sample=info.sample, call_id=call_id, real_crm=self.real_crm,
                                        crm_call_id=info.crm_call_id)
        line = LineAudio(writer)

        async def send_json(m: dict) -> None:
            kind_ = m["type"]
            if kind_ == "stop_audio":
                line.clear()
            elif kind_ == "ended":
                line.hang_up_soon()
                log.info("call %s ended: %s", call_id, m.get("outcome"))
            elif kind_ == "heard":
                log.info("call %s customer: %s", call_id, m.get("text"))
            elif kind_ == "bot":
                log.info("call %s bot: %s", call_id, m.get("text"))
            elif kind_ == "latency":
                log.info("call %s reply after %s ms", call_id, m.get("total_ms"))
            elif kind_ == "error":
                log.warning("call %s: %s", call_id, m.get("message"))

        out = self.out_root / f"{time.strftime('%Y%m%d-%H%M%S')}-{info.lang}-{call_uuid[:8]}"
        call = VoiceCall(session, self.stt, self.tts, send_json=send_json, send_audio=line.send_audio,
                         language=info.lang, out_dir=out)
        self.active += 1
        log.info("call %s started: %s, %s -> %s", call_id, info.lang, who, out)

        async def start() -> None:
            try:
                await call.start()
            except Exception as e:
                log.exception("call %s could not start", call_id)
                await send_json({"type": "error", "message": f"could not start the call: {e}"})
                await call.hangup()

        starting = asyncio.create_task(start())
        try:
            while not line.closed:
                try:
                    kind, payload = await read_message(reader)
                except (asyncio.IncompleteReadError, ConnectionError):
                    break                                   # Asterisk closed the connection
                if kind == AUDIO:
                    await call.feed_audio(payload)
                elif kind == HANGUP:
                    break
                elif kind == DTMF:
                    log.info("call %s key pressed: %s", call_id, payload.decode("ascii", "replace"))
                elif kind == ERROR:
                    log.warning("call %s: Asterisk reported error %s", call_id, payload.hex())
                    break
        finally:
            if not starting.done():
                starting.cancel()
            await call.close()                              # the customer hung up: tells the session
            if line.hangup_task:
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(asyncio.shield(line.hangup_task), timeout=1)
            await line.close()
            await crm.aclose()
            self.active -= 1
            log.info("call %s closed", call_id)


async def serve(server: PhoneServer, host: str, port: int, info_port: int) -> None:
    await asyncio.gather(server.tts.warm_up(), server.stt.warm_up())
    runner = web.AppRunner(server.http_app())
    await runner.setup()
    await web.TCPSite(runner, host, info_port).start()
    tcp = await asyncio.start_server(server.handle, host, port)
    print(f"Phone line ready: AudioSocket {host}:{port}, call details http://{host}:{info_port} (Ctrl+C to stop)")
    try:
        async with tcp:
            await tcp.serve_forever()
    finally:
        await runner.cleanup()
        await asyncio.gather(server.llm.aclose(), server.stt.aclose(), server.tts.aclose())


def main() -> None:
    load_env()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1", help="where Asterisk reaches the bot (keep it local)")
    ap.add_argument("--port", type=int, default=9092, help="AudioSocket port")
    ap.add_argument("--info-port", type=int, default=9093, help="call details port")
    ap.add_argument("--lang", default="en", choices=LANGUAGES, help="language when the dialplan gives none")
    ap.add_argument("--base-url", default=os.environ.get("LLM_BASE_URL", "http://localhost:11434/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "gemma3:12b"))
    ap.add_argument("--real-crm", action="store_true",
                    help="use the CRM at CRM_BASE_URL (needs VOICE_SERVICE_SECRET), not the fake one")
    args = ap.parse_args()
    if args.real_crm and not (os.environ.get("CRM_BASE_URL") and len(os.environ.get("VOICE_SERVICE_SECRET", "")) >= 32):
        ap.error("--real-crm needs CRM_BASE_URL and VOICE_SERVICE_SECRET (32+ characters) in .env")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

    tool_mode = os.environ.get("LLM_TOOL_MODE") or ("json" if "gemma" in args.model.lower() else "native")
    llm = LlmClient(args.base_url, args.model, tool_mode=tool_mode, timeout=30)
    server = PhoneServer(llm, SarvamStt.from_env(), tts_from_env(), real_crm=args.real_crm, default_lang=args.lang)
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(serve(server, args.host, args.port, args.info_port))


if __name__ == "__main__":
    main()
