"""Talk to the bot in the terminal: you type what the customer says.

  python -m agent.cli                         # English, motor sample, fake CRM
  python -m agent.cli --lang kn --sample health
  python -m agent.cli --model qwen2.5:14b
  python -m agent.cli --lang ta --model gemma3:12b     # JSON action mode (automatic for Gemma)

Sample identity answers: motor -> 7712, health -> 1985.
Press Enter on an empty line to simulate silence; type /quit to hang up.

With the bot's voice (TTS_PROVIDER: sarvam or vocab; replies saved as WAV in results/audio/<call>/):
  python -m agent.cli --speak

The whole voice loop without a microphone: what you type is spoken in a customer voice,
the bot hears it through speech-to-text, answers, and speaks (both sides saved as WAV):
  python -m agent.cli --voice --lang hi

Against the real CRM (needs a queued voice call id):
  VOICE_SERVICE_SECRET=... python -m agent.cli --crm-url http://localhost:3000 --call-id <id>
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import time
from pathlib import Path

from agent.crm_client import CrmVoiceClient
from agent.env import load_env
from agent.fake_crm import SAMPLES, FakeCrm
from agent.lines import LANGUAGES
from agent.llm import TOOL_MODES, LlmClient
from agent.session import CallSession
from agent.stt import SarvamStt, SttError
from agent.tts import SarvamTts, Speech, TtsError, tts_from_env

DIM, BOLD, RESET = "\033[2m", "\033[1m", "\033[0m"


def show(reply) -> None:
    if reply.text:
        print(f"{BOLD}Bot:{RESET} {reply.text}")
    notes = [*reply.flags]
    if reply.tool:
        notes.append(f"tool={reply.tool}")
    if reply.outcome:
        notes.append(f"outcome={reply.outcome}")
    if notes:
        print(f"{DIM}     [{', '.join(notes)}]{RESET}")


class Speaker:
    """Speaks each bot reply and saves it as turn-NN.wav."""

    def __init__(self, tts, language: str, call_id: str):
        self.tts, self.language, self.turn = tts, language, 0
        self.out = Path(__file__).resolve().parent.parent / "results" / "audio" / f"{call_id}-{int(time.time())}"

    async def say(self, reply) -> None:
        if not reply.text:
            return
        self.turn += 1
        started = time.perf_counter()
        first_ms, parts = None, []
        play_end = gaps_ms = 0.0     # as if each piece played as soon as it was ready and the last one ended
        try:
            async for part in self.tts.stream(reply.text, self.language):
                ready = (time.perf_counter() - started) * 1000
                if first_ms is None:
                    first_ms, play_end = ready, ready
                gaps_ms += max(0.0, ready - play_end)
                play_end = max(play_end, ready) + part.duration_ms
                parts.append(part.pcm)
        except TtsError as e:
            print(f"{DIM}     [voice failed: {e}]{RESET}")
            return
        path = self.out / f"turn-{self.turn:02d}-bot.wav"
        speech = Speech(b"".join(parts), self.tts.sample_rate, reply.text, 0.0)
        speech.save_wav(path)
        print(f"{DIM}     [voice: first audio {first_ms:.0f} ms, {len(parts)} pieces, "
              f"silent gaps {gaps_ms:.0f} ms, {speech.duration_ms / 1000:.1f} s -> {path.name}]{RESET}")


class Listener:
    """Speaks what you typed in a customer voice, then hears it back through speech-to-text."""
    CUSTOMER_VOICE = "rahul"            # a different voice from the bot's

    def __init__(self, language: str, speaker: Speaker):
        self.language, self.speaker = language, speaker
        self.voice = SarvamTts(os.environ.get("SARVAM_API_KEY", ""), {language: self.CUSTOMER_VOICE})
        self.stt = SarvamStt.from_env()

    async def hear(self, typed: str) -> str:
        if not typed.strip():
            return ""                   # silence stays silence
        try:
            spoken = await self.voice.synthesize(typed, self.language)
            spoken.save_wav(self.speaker.out / f"turn-{self.speaker.turn:02d}-customer.wav")
            heard = await self.stt.transcribe(spoken.pcm, spoken.sample_rate, self.language)
        except (TtsError, SttError) as e:
            print(f"{DIM}     [ears failed, using the typed text: {e}]{RESET}")
            return typed
        differs = heard.text.strip(" .।") != typed.strip(" .।")
        print(f"{DIM}     [bot heard in {heard.ms:.0f} ms:{RESET} {heard.text}"
              f"{f'{BOLD}  <- differs from what you typed{RESET}' if differs else ''}")
        return heard.text

    async def aclose(self) -> None:
        await self.voice.aclose()
        await self.stt.aclose()


async def main() -> None:
    load_env()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lang", choices=LANGUAGES, default="en")
    ap.add_argument("--sample", choices=sorted(SAMPLES), default="motor")
    ap.add_argument("--base-url", default=os.environ.get("LLM_BASE_URL", "http://localhost:11434/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "gemma3:12b"))
    ap.add_argument("--tool-mode", choices=TOOL_MODES, default=os.environ.get("LLM_TOOL_MODE"),
                    help="native tool calling or JSON actions (default: json for Gemma, else native)")
    ap.add_argument("--crm-url", help="use the real CRM instead of the fake one")
    ap.add_argument("--call-id", default="local-test-call")
    ap.add_argument("--speak", action="store_true", help="speak each bot reply and save it as WAV")
    ap.add_argument("--voice", action="store_true",
                    help="full voice loop: your typed text is spoken, heard through speech-to-text, then answered")
    args = ap.parse_args()

    if args.crm_url:
        crm = CrmVoiceClient(args.crm_url, os.environ["VOICE_SERVICE_SECRET"])
    else:
        crm = FakeCrm(args.sample, args.lang, args.call_id)
    tool_mode = args.tool_mode or ("json" if "gemma" in args.model.lower() else "native")
    llm = LlmClient(args.base_url, args.model, tool_mode=tool_mode, timeout=30)
    session = CallSession(args.call_id, crm, llm)
    tts = tts_from_env() if (args.speak or args.voice) else None
    speaker = Speaker(tts, args.lang, args.call_id) if tts else None
    listener = Listener(args.lang, speaker) if args.voice else None
    # On a real call this happens while the phone is ringing.
    await asyncio.gather(*([tts.warm_up()] if tts else []), *([listener.stt.warm_up()] if listener else []))

    async def show_and_say(reply) -> None:
        show(reply)
        if speaker:
            await speaker.say(reply)

    print(f"{DIM}Language {args.lang}, sample {args.sample}, model {args.model} ({tool_mode} actions). "
          f"Empty line = silence, /quit = hang up.{RESET}\n")
    try:
        await show_and_say(await session.start())
        while not session.ended:
            try:
                said = await asyncio.to_thread(input, f"{BOLD}You:{RESET} ")
            except EOFError:
                said = "/quit"
            if said.strip() == "/quit":
                await session.hangup()
                break
            await show_and_say(await session.handle(await listener.hear(said) if listener else said))
    finally:
        await llm.aclose()
        await crm.aclose()
        if listener:
            await listener.aclose()
        if tts:
            await tts.aclose()
            print(f"{DIM}Audio saved in {speaker.out}{RESET}")

    if isinstance(crm, FakeCrm):
        final = crm.events[-1] if crm.events else {}
        summary = {k: v for k, v in final.items() if k != "turns"}
        print(f"\n{DIM}Sent to CRM: {json.dumps(summary, ensure_ascii=False)} "
              f"(+{len(final.get('turns', []))} transcript turns){RESET}")
    if session.unsent_event:
        print("WARNING: the final event was not accepted by the CRM.")


if __name__ == "__main__":
    asyncio.run(main())
