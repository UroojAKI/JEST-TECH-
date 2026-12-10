"""Talk to the bot with your own voice, in the browser.

  .venv/bin/python -m agent.web                 # then open http://localhost:8080
  .venv/bin/python -m agent.web --port 8090 --model qwen2.5:14b
  .venv/bin/python -m agent.web --real-crm      # helpline calls use the CRM at CRM_BASE_URL

On a remote server (VS Code Remote): VS Code forwards the port, so the page opens as
http://localhost:8080 on your laptop. Browsers only allow the microphone on localhost
or https, so use the forwarded address, not the server's IP.

Two kinds of call, both with a fake CRM:
  mode "outbound"  the bot calls a customer about renewal (samples: motor -> 7712, health -> 1985)
  mode "inbound"   a customer calls the helpline (callers in agent/fake_inbound_crm.py:
                   Priya -> 7712, Ravi -> 1985, any other number is not in our records)
Each call is saved in results/web/<call>/ (audio of both sides + transcript.json).

GET /     the test page (agent/static/index.html)
GET /ws   the audio connection, one call per connection:
          first message  {"type": "start", "lang": "hi", "mode": "outbound", "sample": "motor"}
                         {"type": "start", "lang": "hi", "mode": "inbound", "caller": "+919876500001"}
          then           binary frames: microphone audio, 16-bit mono PCM, 8 kHz
                         {"type": "typed", "text": "..."}    text instead of speech
                         {"type": "hangup"}
          answers        bot audio as binary frames (same format) and the JSON messages
                         listed in agent/voice_call.py
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import time
from pathlib import Path

from aiohttp import WSMsgType, web

from agent.call_setup import new_session, shielded
from agent.env import load_env
from agent.fake_crm import SAMPLES
from agent.lines import LANGUAGES
from agent.llm import LlmClient
from agent.stt import SarvamStt
from agent.tts import tts_from_env
from agent.voice_call import VoiceCall

STATIC = Path(__file__).resolve().parent / "static"
log = logging.getLogger("voice-web")


async def index(request: web.Request) -> web.FileResponse:
    return web.FileResponse(STATIC / "index.html")


async def mode(request: web.Request) -> web.Response:
    """Tells the test page whether callers are looked up in the real CRM or in the sample data."""
    return web.json_response({"real_crm": bool(request.app["real_crm"])})


async def call_socket(request: web.Request) -> web.WebSocketResponse:
    app = request.app
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)

    first = await ws.receive()
    try:
        hello = json.loads(first.data) if first.type == WSMsgType.TEXT else {}
    except ValueError:
        hello = {}
    lang = hello.get("lang") if hello.get("lang") in LANGUAGES else "en"
    sample = hello.get("sample") if hello.get("sample") in SAMPLES else "motor"
    inbound = hello.get("mode") == "inbound"
    caller = str(hello.get("caller") or "+919000000000")[:20]
    if hello.get("type") != "start":
        await ws.close(message=b"first message must be {\"type\": \"start\"}")
        return ws

    async def send_json(message: dict) -> None:
        if not ws.closed:
            await ws.send_str(json.dumps(message, ensure_ascii=False))

    async def send_audio(pcm: bytes) -> None:
        if not ws.closed:
            await ws.send_bytes(pcm)

    call_id = f"web-{int(time.time())}"
    session, crm, who = new_session(app["llm"], inbound=inbound, lang=lang, caller=caller, sample=sample,
                                    call_id=call_id, real_crm=app["real_crm"])
    call = VoiceCall(session, app["stt"], app["tts"], send_json=send_json, send_audio=send_audio, language=lang)
    log.info("call %s started: %s, %s -> %s", call_id, lang, who, call.out)

    async def start() -> None:
        try:
            await call.start()
        except Exception as e:
            log.exception("call start failed")
            await send_json({"type": "error", "message": f"could not start the call: {e}"})

    starting = asyncio.create_task(start())
    try:
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                await call.feed_audio(msg.data)
            elif msg.type == WSMsgType.TEXT:
                data = json.loads(msg.data)
                if data.get("type") == "hangup":
                    await call.hangup()
                elif data.get("type") == "typed" and data.get("text", "").strip():
                    await call.typed(data["text"].strip())
            elif msg.type == WSMsgType.ERROR:
                break
    finally:
        if not starting.done():
            starting.cancel()

        async def tidy_up() -> None:
            await call.close()
            await crm.aclose()
            log.info("call %s closed", call_id)

        # aiohttp cancels this handler when the browser goes away: the outcome must still reach the CRM.
        await shielded(tidy_up())
    return ws


async def on_startup(app: web.Application) -> None:
    # Open the connections now, so the first call does not pay for it.
    await asyncio.gather(app["tts"].warm_up(), app["stt"].warm_up())


async def on_cleanup(app: web.Application) -> None:
    await asyncio.gather(app["llm"].aclose(), app["stt"].aclose(), app["tts"].aclose())


def make_app(llm, stt, tts, real_crm: bool = False) -> web.Application:
    app = web.Application()
    app["llm"], app["stt"], app["tts"] = llm, stt, tts
    app["real_crm"] = real_crm
    app.router.add_get("/", index)
    app.router.add_get("/ws", call_socket)
    app.router.add_get("/mode", mode)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def main() -> None:
    load_env()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1", help="127.0.0.1 = only this machine (use port forwarding)")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--base-url", default=os.environ.get("LLM_BASE_URL", "http://localhost:11434/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "gemma3:12b"))
    ap.add_argument("--real-crm", action="store_true",
                    help="helpline calls use the CRM at CRM_BASE_URL (needs VOICE_SERVICE_SECRET), not the fake one")
    args = ap.parse_args()
    if args.real_crm and not (os.environ.get("CRM_BASE_URL") and len(os.environ.get("VOICE_SERVICE_SECRET", "")) >= 32):
        ap.error("--real-crm needs CRM_BASE_URL and VOICE_SERVICE_SECRET (32+ characters) in .env")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

    tool_mode = os.environ.get("LLM_TOOL_MODE") or ("json" if "gemma" in args.model.lower() else "native")
    # LLM_TIMEOUT: seconds to wait for one AI reply. 30 suits a GPU; a laptop without one needs more.
    llm = LlmClient(args.base_url, args.model, tool_mode=tool_mode,
                    timeout=float(os.environ.get("LLM_TIMEOUT", "30")))
    print(f"Voice test page: http://localhost:{args.port}  (model {args.model}, Ctrl+C to stop)")
    web.run_app(make_app(llm, SarvamStt.from_env(), tts_from_env(), real_crm=args.real_crm), host=args.host, port=args.port,
                print=None)


if __name__ == "__main__":
    main()
