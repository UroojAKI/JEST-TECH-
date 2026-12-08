"""Ears accuracy test: does the bot understand what customers say?

For every line in bench/stt_cases.yaml and every voice:
  1. speak the line with Sarvam TTS at phone quality (8 kHz)  -> a "customer recording"
  2. optionally add background noise                         (--noise 15 = 15 dB SNR)
  3. send it to speech-to-text                                -> what the bot heard
  4. check the identity answer / safety rule from what was heard

Each check is also run on the original text, so a failure says whose fault it is:
  "ears"  the text was fine but speech-to-text lost it
  "rules" the safety/identity rules miss the phrase even as typed text (fix agent/safety.py)

  .venv/bin/python -m bench.stt_bench                    # all languages, 4 voices
  .venv/bin/python -m bench.stt_bench --lang hi ta --noise 15
  .venv/bin/python -m bench.stt_bench --from results/stt/<run>   # re-score saved audio, no TTS cost

Recordings and a report.json go to results/stt/<time>/. Synthetic voices are cleaner
than real callers: treat these scores as an upper bound until real call audio is tested.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import random
import struct
import time
import unicodedata
import zlib
from pathlib import Path

import yaml

from agent.env import load_env
from agent.identity import vehicle_last4, year_of_birth
from agent.safety import pre_route
from agent.stt import SarvamStt
from agent.tts import SarvamTts, Speech, wav_to_pcm

ROOT = Path(__file__).resolve().parent.parent
CASES = Path(__file__).resolve().parent / "stt_cases.yaml"
VOICES = ("simran", "kavitha", "rahul", "aditya")    # two female, two male (Sarvam bulbul:v3)
RATE = 8000


def understood(case: dict, text: str, lang: str) -> str | None:
    """What the bot took from `text` for this case's check."""
    if "year" in case:
        return year_of_birth(text)
    if "last4" in case:
        return vehicle_last4(text)
    routed = pre_route(text, lang)
    return routed.rule if routed else "none"


def expected(case: dict) -> str:
    return str(case.get("year") or case.get("last4") or case["route"])


def add_noise(pcm: bytes, snr_db: float, seed: int) -> bytes:
    samples = struct.unpack(f"<{len(pcm) // 2}h", pcm)
    power = sum(s * s for s in samples) / max(len(samples), 1)
    sigma = math.sqrt(power / (10 ** (snr_db / 10)))
    rng = random.Random(seed)
    noisy = (max(-32768, min(32767, int(s + rng.gauss(0, sigma)))) for s in samples)
    return struct.pack(f"<{len(samples)}h", *noisy)


def char_error_rate(reference: str, heard: str) -> float:
    """Edits needed to turn what was heard into what was said, per character said."""
    ref = "".join(ch for ch in unicodedata.normalize("NFC", reference.lower()) if ch.isalnum())
    hyp = "".join(ch for ch in unicodedata.normalize("NFC", heard.lower()) if ch.isalnum())
    if not ref:
        return 0.0 if not hyp else 1.0
    prev = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        cur = [i]
        for j, h in enumerate(hyp, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r != h)))
        prev = cur
    return prev[-1] / len(ref)


async def run(args) -> None:
    load_env()
    cases = yaml.safe_load(CASES.read_text(encoding="utf-8"))
    langs = args.lang or list(cases)
    out = Path(args.reuse) if args.reuse else ROOT / "results" / "stt" / time.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)

    stt = SarvamStt.from_env()
    tts = None if args.reuse else SarvamTts(os.environ.get("SARVAM_API_KEY", ""), {})
    rows: list[dict] = []
    try:
        for lang in langs:
            for i, case in enumerate(cases[lang]):
                for voice in args.voices:
                    path = out / lang / f"{i:02d}-{voice}.wav"
                    if path.exists():
                        pcm = wav_to_pcm(path.read_bytes(), RATE)
                    elif tts is None:
                        continue
                    else:
                        tts.voices[lang] = voice
                        pcm = (await tts.synthesize(case["say"], lang)).pcm
                        Speech(pcm, RATE, case["say"], 0.0).save_wav(path)
                    if args.noise is not None:
                        pcm = add_noise(pcm, args.noise, seed=zlib.crc32(f"{lang}{i}{voice}".encode()))
                    heard = await stt.transcribe(pcm, RATE, lang)
                    want = expected(case)
                    got = understood(case, heard.text, lang)
                    from_text = understood(case, case["say"], lang)
                    rows.append({
                        "lang": lang, "case": i, "voice": voice, "said": case["say"], "heard": heard.text,
                        "want": want, "got": got, "ok": got == want,
                        "fault": None if got == want else ("rules" if from_text != want else "ears"),
                        # only on lines without numbers: "1985" for "उन्नीस सौ पचासी" is right, not an error
                        "cer": round(char_error_rate(case["say"], heard.text), 3) if "route" in case else None,
                        "stt_ms": round(heard.ms), "audio_ms": round(heard.audio_ms),
                    })
                    mark = "ok  " if got == want else f"FAIL ({rows[-1]['fault']})"
                    print(f"{lang} {i:02d} {voice:<8} {mark:<13} want={want:<32} got={got!s:<32} heard: {heard.text}")
    finally:
        await stt.aclose()
        if tts:
            await tts.aclose()

    report(rows, out, args.noise)


def report(rows: list[dict], out: Path, noise: float | None) -> None:
    print(f"\n{'lang':<5}{'understood':>12}{'ears lost':>11}{'rules miss':>12}{'char err':>10}{'STT p50':>9}{'p95':>7}")
    summary = {}
    for lang in dict.fromkeys(r["lang"] for r in rows):
        rs = [r for r in rows if r["lang"] == lang]
        ms = sorted(r["stt_ms"] for r in rs)
        s = summary[lang] = {
            "checks": len(rs),
            "understood_pct": round(100 * sum(r["ok"] for r in rs) / len(rs), 1),
            "ears_lost": sum(r["fault"] == "ears" for r in rs),
            "rules_miss": sum(r["fault"] == "rules" for r in rs),
            "char_error_pct": round(100 * sum(cers) / len(cers), 1) if (cers := [r["cer"] for r in rs if r["cer"] is not None]) else 0.0,
            "stt_ms_p50": ms[len(ms) // 2], "stt_ms_p95": ms[min(len(ms) - 1, math.ceil(len(ms) * 0.95) - 1)],
        }
        print(f"{lang:<5}{s['understood_pct']:>11}%{s['ears_lost']:>11}{s['rules_miss']:>12}"
              f"{s['char_error_pct']:>9}%{s['stt_ms_p50']:>7}ms{s['stt_ms_p95']:>5}ms")
    name = "report.json" if noise is None else f"report-noise{noise:g}.json"
    (out / name).write_text(json.dumps({"noise_snr_db": noise, "summary": summary, "rows": rows},
                                       ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\nrecordings and {name} in {out}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lang", nargs="*", help="languages (default: all in stt_cases.yaml)")
    ap.add_argument("--voices", nargs="*", default=list(VOICES))
    ap.add_argument("--noise", type=float, help="add background noise at this signal-to-noise ratio in dB")
    ap.add_argument("--from", dest="reuse", help="re-score the recordings of an earlier run")
    asyncio.run(run(ap.parse_args()))


if __name__ == "__main__":
    main()
