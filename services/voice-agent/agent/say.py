"""Hear the bot's voice: turn text into a WAV file.

  python -m agent.say "Hello Priya, your policy expires on 18 December."
  python -m agent.say --lang hi "नमस्ते, मैं आपकी पॉलिसी के बारे में कॉल कर रही हूँ।"
  python -m agent.say --lang ta --voice kavitha "வணக்கம்"
  python -m agent.say --voices                  # voices on the Vocab account (TTS_PROVIDER=vocab)

Files go to results/audio/ (open them in VS Code to listen).
"""
from __future__ import annotations

import argparse
import asyncio
import time
from pathlib import Path

from agent.env import load_env
from agent.tts import Speech, VocabTts, tts_from_env

OUT_DIR = Path(__file__).resolve().parent.parent / "results" / "audio"


async def list_voices(tts: VocabTts) -> None:
    for voice, langs in (await tts.list_voices()).items():
        print(f"{voice:<16} {', '.join(langs) or '?'}")
    print(f"\nIn use (VOCAB_TTS_VOICES): {', '.join(f'{k}={v}' for k, v in sorted(tts.voices.items()))}")


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("text", nargs="?")
    ap.add_argument("--lang", default="en")
    ap.add_argument("--voice", help="use this voice instead of the one set for the language")
    ap.add_argument("--voices", action="store_true", help="list the account's voices")
    args = ap.parse_args()

    load_env()
    tts = VocabTts.from_env() if args.voices else tts_from_env()
    try:
        if args.voices:
            await list_voices(tts)
            return
        if not args.text:
            ap.error("give the text to speak, or --voices")
        if args.voice:
            tts.voices[args.lang] = args.voice
        parts: list[Speech] = []
        started = time.perf_counter()
        async for part in tts.stream(args.text, args.lang):
            if not parts:
                print(f"first audio after {(time.perf_counter() - started) * 1000:.0f} ms")
            parts.append(part)
            print(f"  {part.ms:5.0f} ms  {part.duration_ms / 1000:4.1f} s audio  {part.text}")
        joined = Speech(b"".join(p.pcm for p in parts), tts.sample_rate, args.text, 0.0)
        path = joined.save_wav(OUT_DIR / f"say-{tts.name.lower()}-{args.lang}-{int(time.time())}.wav")
        print(f"saved {path}")
    finally:
        await tts.aclose()


if __name__ == "__main__":
    asyncio.run(main())
