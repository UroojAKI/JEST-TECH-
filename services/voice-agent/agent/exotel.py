"""Real phone calls through Exotel: the Voicebot applet streams each call to the bot.

    .venv/bin/python -m agent.exotel                 # fake CRM; listens on 127.0.0.1:8095
    .venv/bin/python -m agent.exotel --real-crm      # CRM at CRM_BASE_URL (production)

Two Exotel call flows, both:  [Voicebot] -> [Passthru] -> 200: [Connect to the team] / 302: [Hangup]
  helpline  a customer dials the ExoPhone       Voicebot URL ...?mode=inbound&lang=hi
  renewal   the CRM has Exotel ring a customer  Voicebot URL ...?mode=outbound
            (apps/api telephony/exotel-telephony.ts); the bot finds the CRM's call by Exotel's
            CallSid, and takes the call's language from the CRM.
Setup and URLs: exotel/README.md.

Voicebot URL (Exotel sends the user and password as Basic auth):
    wss://<EXOTEL_STREAM_USER>:<EXOTEL_STREAM_PASSWORD>@<public host>/exotel?mode=...
  query (at most 3 pairs, Exotel's limit): mode inbound|outbound, lang en|hi|kn|ta,
  sample (outbound with the fake CRM: motor|health).
Passthru URL:  https://<public host>/exotel/next/<EXOTEL_STREAM_PASSWORD>
  200 (connect to a person) when the bot handed the call over, or when the bot never finished
  the call (full, failed, lost the line); 302 (hang up) when the bot ended it normally.

Exotel's messages (JSON text):
  connected                    the socket is up
  start  {start: {stream_sid, call_sid, from, to, custom_parameters, media_format}}
  media  {media: {payload}}    base64 audio: 16-bit PCM 8 kHz (or mu-law, if media_format says so)
  dtmf   a key pressed         mark   audio up to a mark we sent has played
  stop   {stop: {reason}}      the call ended ("callended") or the applet stopped
Ours: media (the bot's voice, 200 ms pieces: Exotel wants 100 ms to 100 KB, multiples of 320
bytes) and clear (the customer talked over the bot: drop audio not yet played).
When the bot ends the call we close the socket; the flow goes on to Passthru.

Every call is saved in results/exotel/<call>/ (audio of both sides + transcript.json).
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import binascii
import contextlib
import hmac
import json
import logging
import os
import re
import shutil
import time
from pathlib import Path

from aiohttp import WSMsgType, web

from agent.call_setup import new_session, shielded
from agent.crm_client import CrmVoiceClient
from agent.env import load_env
from agent.lines import LANGUAGES
from agent.llm import LlmClient
from agent.phone import parse_info
from agent.stt import SarvamStt
from agent.tts import tts_from_env
from agent.vad import FRAME_BYTES, RATE
from agent.voice_call import VoiceCall

RESULTS = Path(__file__).resolve().parent.parent / "results" / "exotel"
CHUNK_BYTES = 10 * FRAME_BYTES      # 3200 bytes = 200 ms of 16-bit PCM at 8 kHz
LEAD_S = 0.4                        # how far ahead of playback the bot's audio is sent
HANGUP_WAIT_S = 15.0
log = logging.getLogger("voice-exotel")


# ---------------------------------------------------------------- audio

def _mulaw_decode_table() -> list[int]:
    table = []
    for b in range(256):
        u = ~b & 0xFF
        sign, exponent, mantissa = u & 0x80, (u >> 4) & 0x07, u & 0x0F
        sample = (((mantissa << 3) + 0x84) << exponent) - 0x84
        table.append(-sample if sign else sample)
    return table


_MULAW_DECODE = _mulaw_decode_table()


def mulaw_to_pcm(data: bytes) -> bytes:
    return b"".join(_MULAW_DECODE[b].to_bytes(2, "little", signed=True) for b in data)


def pcm_to_mulaw(pcm: bytes) -> bytes:
    out = bytearray()
    for i in range(0, len(pcm) - 1, 2):
        s = int.from_bytes(pcm[i:i + 2], "little", signed=True)
        sign = 0x80 if s < 0 else 0
        s = min(abs(s), 32635) + 0x84
        exponent = max(s.bit_length() - 8, 0)
        mantissa = (s >> (exponent + 3)) & 0x0F
        out.append(~(sign | (exponent << 4) | mantissa) & 0xFF)
    return bytes(out)


def is_mulaw(media_format: dict | None) -> bool:
    enc = str((media_format or {}).get("encoding", "")).lower()
    return "law" in enc or "pcmu" in enc


def indian_number(raw: str) -> str:
    """Exotel gives numbers as 09876500001, 9876500001, 919876500001 or +919876500001."""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10:
        return "+91" + digits
    if len(digits) == 12 and digits.startswith("91"):
        return "+" + digits
    return ("+" + digits) if digits else ""


# ---------------------------------------------------------------- the line

class ExotelLine:
    """The bot's voice to Exotel: 200 ms media messages, kept a little ahead of playback."""

    def __init__(self, ws: web.WebSocketResponse, stream_sid: str, mulaw: bool):
        self.ws, self.stream_sid, self.mulaw = ws, stream_sid, mulaw
        self._buf = bytearray()
        self._wake = asyncio.Event()
        self._seq = 0
        self._chunk = 0
        self._sent_ms = 0
        self.closed = False
        self.hangup_task: asyncio.Task | None = None
        self._task = asyncio.create_task(self._play())

    async def send_audio(self, pcm: bytes) -> None:
        if not self.closed:
            self._buf += pcm
            self._wake.set()

    async def clear(self) -> None:
        """The customer talked over the bot: drop what is queued here and at Exotel."""
        self._buf.clear()
        await self._send({"event": "clear", "stream_sid": self.stream_sid})

    async def _play(self) -> None:
        loop = asyncio.get_running_loop()
        due = 0.0
        while not self.closed:
            if not self._buf:
                self._wake.clear()
                await self._wake.wait()
                due = max(due, loop.time())
                continue
            # A short last piece is padded with quiet up to a full chunk (Exotel's minimum).
            piece = bytes(self._buf[:CHUNK_BYTES]).ljust(CHUNK_BYTES, b"\x00")
            del self._buf[:CHUNK_BYTES]
            payload = pcm_to_mulaw(piece) if self.mulaw else piece
            self._chunk += 1
            if not await self._send({"event": "media", "sequence_number": self._next_seq(),
                                     "stream_sid": self.stream_sid,
                                     "media": {"chunk": self._chunk, "timestamp": str(self._sent_ms),
                                               "payload": base64.b64encode(payload).decode()}}):
                return
            ms = len(piece) // 2 * 1000 // RATE
            self._sent_ms += ms
            due += ms / 1000
            if (wait := due - LEAD_S - loop.time()) > 0:
                await asyncio.sleep(wait)

    def _next_seq(self) -> int:
        self._seq += 1
        return self._seq

    async def _send(self, message: dict) -> bool:
        if self.closed or self.ws.closed:
            return False
        try:
            await self.ws.send_str(json.dumps(message))
            return True
        except (ConnectionError, RuntimeError):
            self.closed = True
            return False

    def hang_up_soon(self) -> None:
        if not self.hangup_task:
            self.hangup_task = asyncio.create_task(self.hang_up())

    async def hang_up(self) -> None:
        """Let the last words play, then close: the flow goes on to its Hangup applet."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + HANGUP_WAIT_S
        while self._buf and not self.closed and loop.time() < deadline:
            await asyncio.sleep(0.05)
        await asyncio.sleep(LEAD_S + 0.3)           # what was sent ahead is still playing
        await self.close()
        with contextlib.suppress(Exception):
            await self.ws.close()

    async def close(self) -> None:
        self.closed = True
        if self._task is not asyncio.current_task():
            self._task.cancel()


# ---------------------------------------------------------------- one call

def authorized(request: web.Request, user: str, password: str) -> bool:
    header = request.headers.get("Authorization", "")
    if not header.startswith("Basic "):
        return False
    try:
        given = base64.b64decode(header[6:], validate=True).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError):
        return False
    return hmac.compare_digest(given.encode(), f"{user}:{password}".encode())


async def wait_for_start(ws: web.WebSocketResponse, timeout: float = 10.0) -> dict | None:
    """Exotel sends connected, then start. Returns start's details (with custom parameters)."""
    custom: dict = {}
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while (left := end - loop.time()) > 0:
        try:
            msg = await ws.receive(timeout=left)
        except asyncio.TimeoutError:
            return None
        if msg.type in (WSMsgType.CLOSE, WSMsgType.CLOSING, WSMsgType.CLOSED, WSMsgType.ERROR):
            return None
        if msg.type != WSMsgType.TEXT:
            continue
        try:
            data = json.loads(msg.data)
        except ValueError:
            continue
        # Some Exotel pages put custom parameters on connected, others on start.
        custom.update(data.get("custom_parameters") or {})
        if data.get("event") == "start":
            start = dict(data.get("start") or {})
            start.setdefault("stream_sid", data.get("stream_sid", ""))
            start["custom_parameters"] = {**custom, **(start.get("custom_parameters") or {})}
            return start
    return None


def dtmf_digit(data: dict) -> str:
    return str((data.get("dtmf") or {}).get("digit") or data.get("digit") or "")


class Handover:
    """How each call left the bot, for the flow's Passthru applet: to a person, or hang up.

    A call the bot never finished (it was full, failed, or lost the line) is not here: Passthru
    then sends it to a person too, so a customer is never just cut off.
    """
    TTL_S = 15 * 60
    MAX = 10_000

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self._calls: dict[str, tuple[bool, float]] = {}

    def record(self, call_sid: str, wants_person: bool) -> None:
        now = self.clock()
        if len(self._calls) >= self.MAX:
            self._calls = {k: v for k, v in self._calls.items() if now - v[1] < self.TTL_S}
        self._calls[call_sid] = (wants_person, now)

    def to_person(self, call_sid: str) -> bool:
        found = self._calls.pop(call_sid, None)
        if not found or self.clock() - found[1] >= self.TTL_S:
            return True
        return found[0]


async def find_renewal_call(find_call, exotel_sid: str, numbers: list[str], tries: int = 4,
                            wait_s: float = 1.0) -> dict | None:
    """The CRM stores the CallSid just after Exotel accepts the call: a quick answer may beat it."""
    phones = [p for p in (indian_number(n) for n in numbers) if p]
    for attempt in range(tries):
        try:
            found = await find_call(exotel_sid or "unknown", phones)
        except Exception as e:                          # CRM down: no point retrying for long
            log.error("CRM lookup failed: %s", e)
            return None
        if found:
            return found
        if attempt < tries - 1:
            await asyncio.sleep(wait_s)
    return None


async def passthru(request: web.Request) -> web.Response:
    """Exotel's Passthru applet, after the Voicebot: 200 = connect to a person, 302 = hang up."""
    app = request.app
    if not hmac.compare_digest(request.match_info["token"].encode(), app["password"].encode()):
        raise web.HTTPNotFound()
    params = {**request.query, **(await request.post() if request.method == "POST" else {})}
    call_sid = str(params.get("CallSid", ""))
    to_person = app["handover"].to_person(call_sid)
    log.info("Passthru for %s: %s", call_sid or "(no CallSid)", "connect to a person" if to_person else "hang up")
    return web.Response(status=200, text="person") if to_person else web.Response(status=302, text="hangup")


async def exotel_socket(request: web.Request) -> web.StreamResponse:
    app = request.app
    if not authorized(request, app["user"], app["password"]):
        log.warning("Exotel stream refused: wrong or missing credentials from %s", request.remote)
        return web.Response(status=401, headers={"WWW-Authenticate": 'Basic realm="voicebot"'})
    if app["stats"]["active"] >= app["max_calls"]:
        # The flow goes on to Passthru, which sends an unknown call to a person.
        log.warning("Exotel stream refused: %s calls already (MAX_CALLS)", app["stats"]["active"])
        return web.Response(status=503, text="busy")
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=1 << 20)
    await ws.prepare(request)

    start = await wait_for_start(ws)
    if not start:
        log.warning("Exotel stream closed: no start message")
        await ws.close()
        return ws
    params = {**request.query, **start["custom_parameters"]}
    info = parse_info({**params, "caller": indian_number(str(start.get("from", "")))}, app["default_lang"])
    stream_sid = str(start.get("stream_sid", ""))
    exotel_sid = str(start.get("call_sid", ""))
    exotel_sid = exotel_sid if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", exotel_sid) else ""
    call_sid = re.sub(r"[^A-Za-z0-9]", "", exotel_sid)[:40] or str(int(time.time()))
    media_format = start.get("media_format") or {}
    rate = int(media_format.get("sample_rate") or RATE)
    if rate != RATE:
        log.error("call %s: Exotel sends %s Hz audio; the bot needs 8000 (remove sample-rate from the URL)",
                  call_sid, rate)
        await ws.close()
        return ws
    mulaw = is_mulaw(media_format)

    if not info.inbound and app["find_call"]:
        # A renewal call the CRM placed: find it by Exotel's CallSid (or the customer's number).
        found = await find_renewal_call(app["find_call"], exotel_sid,
                                        [str(start.get("from", "")), str(start.get("to", ""))])
        if not found:
            log.error("call %s: no live renewal call in the CRM for this stream; handing it to a person", call_sid)
            await ws.close()
            return ws
        info.crm_call_id = found["id"]
        if found.get("language") in LANGUAGES:
            info.lang = found["language"]

    call_id = f"exotel-{call_sid}"
    session, crm, who = new_session(app["llm"], inbound=info.inbound, lang=info.lang, caller=info.caller,
                                    sample=info.sample, call_id=call_id, real_crm=app["real_crm"],
                                    crm_call_id=info.crm_call_id)
    line = ExotelLine(ws, stream_sid, mulaw)

    async def send_json(m: dict) -> None:
        kind = m["type"]
        if kind == "stop_audio":
            await line.clear()
        elif kind == "ended":
            wants_person = m.get("outcome") == "TRANSFERRED"
            if exotel_sid:
                app["handover"].record(exotel_sid, wants_person)
            line.hang_up_soon()
            log.info("call %s ended: %s%s", call_id, m.get("outcome"), " -> to a person" if wants_person else "")
        elif kind == "heard":
            log.info("call %s customer: %s", call_id, m.get("text"))
        elif kind == "bot":
            log.info("call %s bot: %s", call_id, m.get("text"))
        elif kind == "latency":
            log.info("call %s reply after %s ms", call_id, m.get("total_ms"))
        elif kind == "error":
            log.warning("call %s: %s", call_id, m.get("message"))

    out = app["out_root"] / f"{time.strftime('%Y%m%d-%H%M%S')}-{info.lang}-{call_sid[:12]}"
    call = VoiceCall(session, app["stt"], app["tts"], send_json=send_json, send_audio=line.send_audio,
                     language=info.lang, out_dir=out)
    app["stats"]["active"] += 1
    log.info("call %s started: %s, %s, %s audio -> %s", call_id, info.lang, who,
             "mu-law" if mulaw else "PCM", out)

    async def begin() -> None:
        try:
            await call.start()
        except Exception as e:
            log.exception("call %s could not start", call_id)
            await send_json({"type": "error", "message": f"could not start the call: {e}"})
            await call.hangup()

    starting = asyncio.create_task(begin())
    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                if msg.type == WSMsgType.ERROR:
                    break
                continue
            try:
                data = json.loads(msg.data)
            except ValueError:
                continue
            event = data.get("event")
            if event == "media":
                try:
                    audio = base64.b64decode((data.get("media") or {}).get("payload", ""))
                except (binascii.Error, ValueError):
                    continue
                await call.feed_audio(mulaw_to_pcm(audio) if mulaw else audio)
            elif event == "stop":
                log.info("call %s: Exotel stopped the stream (%s)", call_id,
                         (data.get("stop") or {}).get("reason"))
                break
            elif event == "dtmf":
                log.info("call %s key pressed: %s", call_id, dtmf_digit(data))
    finally:
        if not starting.done():
            starting.cancel()

        async def tidy_up() -> None:
            try:
                await call.close()                  # the customer hung up: tells the session and CRM
                if line.hangup_task:
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(asyncio.shield(line.hangup_task), timeout=1)
                await line.close()
                await crm.aclose()
            finally:
                app["stats"]["active"] -= 1
                log.info("call %s closed", call_id)

        # aiohttp cancels this handler when the connection drops: the outcome must still reach the CRM.
        await shielded(tidy_up())
    return ws


def prune_results(root: Path, keep_days: int, now: float | None = None) -> int:
    """Deletes saved calls (customer audio and transcripts: personal data) older than keep_days."""
    if keep_days <= 0 or not root.is_dir():
        return 0
    cutoff = (now or time.time()) - keep_days * 86400
    removed = 0
    for folder in root.iterdir():
        if folder.is_dir() and not folder.is_symlink() and folder.stat().st_mtime < cutoff:
            shutil.rmtree(folder, ignore_errors=True)
            removed += 1
    return removed


async def keep_pruning(root: Path, keep_days: int, every_s: float = 6 * 3600) -> None:
    while True:
        removed = await asyncio.to_thread(prune_results, root, keep_days)
        if removed:
            log.info("deleted %s saved calls older than %s days", removed, keep_days)
        await asyncio.sleep(every_s)


async def health(request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "active_calls": request.app["stats"]["active"]})


def make_app(llm, stt, tts, *, user: str, password: str, real_crm: bool = False, default_lang: str = "en",
             out_root: Path = RESULTS, warm_up: bool = True, find_call=None, max_calls: int = 10,
             crm_lookup_client=None, keep_days: int = 0) -> web.Application:
    """find_call(call_sid, phones) -> {"id", "language"} | None: the CRM's renewal call lookup
    (outbound calls with the real CRM). Without it, outbound calls use the fake CRM's sample."""
    app = web.Application()
    app["llm"], app["stt"], app["tts"] = llm, stt, tts
    app["find_call"], app["max_calls"], app["handover"] = find_call, max_calls, Handover()
    app["user"], app["password"] = user, password
    app["real_crm"], app["default_lang"], app["out_root"] = real_crm, default_lang, out_root
    app["stats"] = {"active": 0}            # changed during calls: a dict, not an app key
    app.router.add_get("/exotel", exotel_socket)
    app.router.add_route("*", "/exotel/next/{token}", passthru)
    app.router.add_get("/health", health)
    if keep_days > 0:
        async def pruning(app_: web.Application):
            task = asyncio.create_task(keep_pruning(out_root, keep_days))
            yield
            task.cancel()

        app.cleanup_ctx.append(pruning)
    if warm_up:
        async def on_startup(app_: web.Application) -> None:
            await asyncio.gather(tts.warm_up(), stt.warm_up())

        async def on_cleanup(app_: web.Application) -> None:
            await asyncio.gather(llm.aclose(), stt.aclose(), tts.aclose(),
                                 *([crm_lookup_client.aclose()] if crm_lookup_client else []))

        app.on_startup.append(on_startup)
        app.on_cleanup.append(on_cleanup)
    return app


def main() -> None:
    load_env()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"),
                    help="put a TLS proxy or tunnel in front (Exotel needs wss://); default HOST or 127.0.0.1")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8095")))
    ap.add_argument("--lang", default="en", choices=LANGUAGES, help="language when the URL gives none")
    ap.add_argument("--base-url", default=os.environ.get("LLM_BASE_URL", "http://localhost:11434/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "gemma3:12b"))
    ap.add_argument("--real-crm", action="store_true",
                    help="use the CRM at CRM_BASE_URL (needs VOICE_SERVICE_SECRET), not the fake one")
    ap.add_argument("--max-calls", type=int, default=int(os.environ.get("MAX_CALLS", "10")),
                    help="calls at once; more are handed to a person (default: MAX_CALLS or 10)")
    ap.add_argument("--keep-days", type=int, default=int(os.environ.get("KEEP_CALLS_DAYS", "30")),
                    help="delete saved call audio/transcripts after this many days; 0 keeps them "
                         "(default: KEEP_CALLS_DAYS or 30)")
    args = ap.parse_args()
    user, password = os.environ.get("EXOTEL_STREAM_USER", ""), os.environ.get("EXOTEL_STREAM_PASSWORD", "")
    if not re.fullmatch(r"[A-Za-z0-9]{3,}", user) or not re.fullmatch(r"[A-Za-z0-9]{24,}", password):
        ap.error("set EXOTEL_STREAM_USER (letters/digits) and EXOTEL_STREAM_PASSWORD (24+ letters/digits) in .env")
    if args.real_crm and not (os.environ.get("CRM_BASE_URL") and len(os.environ.get("VOICE_SERVICE_SECRET", "")) >= 32):
        ap.error("--real-crm needs CRM_BASE_URL and VOICE_SERVICE_SECRET (32+ characters) in .env")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

    tool_mode = os.environ.get("LLM_TOOL_MODE") or ("json" if "gemma" in args.model.lower() else "native")
    llm = LlmClient(args.base_url, args.model, tool_mode=tool_mode, timeout=30)
    lookup = (CrmVoiceClient(os.environ["CRM_BASE_URL"], os.environ["VOICE_SERVICE_SECRET"])
              if args.real_crm else None)
    app = make_app(llm, SarvamStt.from_env(), tts_from_env(), user=user, password=password,
                   real_crm=args.real_crm, default_lang=args.lang, max_calls=args.max_calls,
                   find_call=lookup.find_live_call if lookup else None, crm_lookup_client=lookup,
                   keep_days=args.keep_days)
    print(f"Exotel voicebot ready on http://{args.host}:{args.port}/exotel (Ctrl+C to stop)")
    web.run_app(app, host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
