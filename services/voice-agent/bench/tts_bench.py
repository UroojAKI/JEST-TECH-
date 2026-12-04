"""TTS latency and capacity benchmark for the in-house Matcha-TTS (Tamil code-mix).

Measures, on this GPU:
  1. time to first audio for one call (short / medium / long phrases)
  2. latency when many calls ask for speech at the same time

Speed does not depend on how well the model is trained, so this runs with an
untrained model (same size as the real one) until the real checkpoint arrives.
The untrained duration predictor is replaced by a fixed normal speaking rate,
so the audio length (and therefore the work done) matches real speech.

Run with the TTS repo's environment (not the voice-agent one):
  /home/ubuntu/TTS/.venv/bin/python bench/tts_bench.py
  /home/ubuntu/TTS/.venv/bin/python bench/tts_bench.py --checkpoint /path/best-XXX.ckpt
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import torch
import torchaudio
from omegaconf import OmegaConf

from matcha.cli import load_vocoder
from matcha.models.matcha_tts import MatchaTTS
from matcha.utils.utils import assert_model_downloaded, get_user_data_dir

MEL_SR = 22050
HOP = 256
PHONE_SR = 16000  # what we send to telephony; 8 kHz is also possible

VOCODER_URLS = {
    "hifigan_univ_v1": "https://github.com/shivammehta25/Matcha-TTS-checkpoints/releases/download/v1.0/g_02500000",
    "hifigan_T2_v1": "https://github.com/shivammehta25/Matcha-TTS-checkpoints/releases/download/v1.0/generator_v1",
}

# Renewal-call phrases in the same style as the training data: Tamil + English,
# numbers already spelled out, no punctuation (the symbol set has none).
PHRASES = {
    "short": "வணக்கம் Priya அவர்களே",
    "medium": "உங்கள் motor policy நவம்பர் பதினெட்டு அன்று expire ஆகிறது",
    "long": (
        "உங்கள் renewal premium twelve thousand nine hundred eighty rupees "
        "நீங்கள் விரும்பினால் நான் payment link அனுப்ப ஏற்பாடு செய்கிறேன்"
    ),
}

# 3 frames per token (with blanks between letters) = 6 frames per letter
# = about 14 letters per second, a normal speaking rate.
FRAMES_PER_TOKEN = 2.99  # just under 3 so ceil() gives exactly 3


def build_model(checkpoint: str | None, device: torch.device) -> MatchaTTS:
    if checkpoint:
        model = MatchaTTS.load_from_checkpoint(checkpoint, map_location=device)
    else:
        # Same architecture as configs/model/*.yaml for the Tamil experiment.
        model = MatchaTTS(
            n_vocab=77,
            n_spks=1,
            spk_emb_dim=64,
            n_feats=80,
            encoder=OmegaConf.create({
                "encoder_type": "RoPE Encoder",
                "encoder_params": {
                    "n_feats": 80, "n_channels": 192, "filter_channels": 768, "filter_channels_dp": 256,
                    "n_heads": 2, "n_layers": 6, "kernel_size": 3, "p_dropout": 0.1,
                    "spk_emb_dim": 64, "n_spks": 1, "prenet": True,
                },
                "duration_predictor_params": {"filter_channels_dp": 256, "kernel_size": 3, "p_dropout": 0.1},
            }),
            decoder=OmegaConf.create({
                "channels": [256, 256], "dropout": 0.05, "attention_head_dim": 64, "n_blocks": 1,
                "num_mid_blocks": 2, "num_heads": 2, "act_fn": "snakebeta",
            }),
            cfm=OmegaConf.create({"name": "CFM", "solver": "euler", "sigma_min": 1e-4}),
            data_statistics={"mel_mean": -4.715458, "mel_std": 2.458284},
            out_size=None,
        ).to(device)
        _fix_speaking_rate(model)
    return model.eval()


def _fix_speaking_rate(model: MatchaTTS) -> None:
    """Untrained durations are random; use a fixed normal rate instead."""
    encoder_forward = model.encoder.forward

    def forward(x, x_lengths, spks=None):
        mu_x, logw, x_mask = encoder_forward(x, x_lengths, spks)
        return mu_x, torch.full_like(logw, math.log(FRAMES_PER_TOKEN)), x_mask

    model.encoder.forward = forward


class Synth:
    def __init__(self, model, vocoder, denoiser, device, steps: int):
        self.model, self.vocoder, self.denoiser, self.device, self.steps = model, vocoder, denoiser, device, steps
        self.resample = torchaudio.transforms.Resample(MEL_SR, PHONE_SR).to(device)

    @torch.inference_mode()
    def __call__(self, text: str) -> tuple[float, float]:
        """Returns (seconds taken, seconds of audio produced). Includes phone resampling."""
        t0 = time.perf_counter()
        inp = _tokens(text, self.device)
        out = self.model.synthesise(inp["x"], inp["x_lengths"], n_timesteps=self.steps, temperature=0.667)
        audio = self.vocoder(out["mel"]).clamp(-1, 1)
        audio = self.denoiser(audio.squeeze(1), strength=0.00025)
        phone = self.resample(audio)
        if self.device.type == "cuda":
            torch.cuda.synchronize()
        took = time.perf_counter() - t0
        return took, phone.shape[-1] / PHONE_SR


def _tokens(text: str, device):
    # process_text prints every call; build the same tensors quietly.
    from matcha.text import text_to_sequence
    from matcha.utils.utils import intersperse

    ids = intersperse(text_to_sequence(text, ["basic_cleaners"])[0], 0)
    x = torch.tensor(ids, dtype=torch.long, device=device)[None]
    return {"x": x, "x_lengths": torch.tensor([x.shape[-1]], dtype=torch.long, device=device)}


def pct(values, p):
    s = sorted(values)
    return s[min(len(s) - 1, int(round(p / 100 * (len(s) - 1))))]


def single_call(synth: Synth, runs: int) -> dict:
    res = {}
    for name, text in PHRASES.items():
        times, audio_s = [], 0.0
        for _ in range(runs):
            took, audio_s = synth(text)
            times.append(took * 1000)
        res[name] = {
            "audio_s": round(audio_s, 2),
            "first_audio_ms_p50": round(statistics.median(times), 1),
            "first_audio_ms_p95": round(pct(times, 95), 1),
            "realtime_x": round(audio_s / (statistics.median(times) / 1000), 1),
        }
    return res


def concurrent_calls(synth: Synth, calls: int, seconds: float) -> dict:
    """`calls` callers each request the medium phrase back to back for `seconds`.

    A real call only needs speech ~40% of the time (the customer talks too),
    so this is a harsh test: every caller asks for speech non-stop.
    """
    latencies: list[float] = []
    audio_total = [0.0]
    guard = threading.Lock()
    stop = time.perf_counter() + seconds

    def caller():
        while time.perf_counter() < stop:
            took, audio_s = synth(PHRASES["medium"])
            with guard:
                latencies.append(took * 1000)
                audio_total[0] += audio_s

    t0 = time.perf_counter()
    with ThreadPoolExecutor(calls) as pool:
        for _ in range(calls):
            pool.submit(caller)
    wall = time.perf_counter() - t0
    return {
        "calls": calls,
        "requests": len(latencies),
        "first_audio_ms_p50": round(statistics.median(latencies), 1),
        "first_audio_ms_p95": round(pct(latencies, 95), 1),
        "audio_s_per_s": round(audio_total[0] / wall, 1),
    }


def realistic_calls(synth: Synth, calls: int, seconds: float, customer_s: float = 3.0) -> dict:
    """`calls` live calls: bot speaks a phrase, the audio plays, the customer
    answers for `customer_s` seconds, then the bot speaks again."""
    latencies: list[float] = []
    guard = threading.Lock()
    stop = time.perf_counter() + seconds

    def caller(i):
        time.sleep(i * 0.37 % 7)  # calls don't all start at the same moment
        while time.perf_counter() < stop:
            took, audio_s = synth(PHRASES["medium"])
            with guard:
                latencies.append(took * 1000)
            time.sleep(audio_s + customer_s)

    with ThreadPoolExecutor(calls) as pool:
        list(pool.map(caller, range(calls)))
    return {
        "live_calls": calls,
        "requests": len(latencies),
        "first_audio_ms_p50": round(statistics.median(latencies), 1),
        "first_audio_ms_p95": round(pct(latencies, 95), 1),
        "first_audio_ms_max": round(max(latencies), 1),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--checkpoint", default=None, help="real .ckpt; omit to test speed with an untrained model")
    ap.add_argument("--vocoder", default="hifigan_univ_v1", choices=VOCODER_URLS)
    ap.add_argument("--steps", type=int, default=10, help="ODE steps (the Tamil infer script uses 10)")
    ap.add_argument("--runs", type=int, default=20)
    ap.add_argument("--concurrency", default="1,4,8,16,32")
    ap.add_argument("--seconds", type=float, default=15)
    ap.add_argument("--live-calls", default="25,50,85,120,160", help="realistic test: calls in progress at once")
    ap.add_argument("--live-seconds", type=float, default=40)
    ap.add_argument("--out", default="results/tts_bench.json")
    args = ap.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"device: {torch.cuda.get_device_name(0) if device.type == 'cuda' else 'cpu'}")

    voc_path = get_user_data_dir() / args.vocoder
    assert_model_downloaded(voc_path, VOCODER_URLS[args.vocoder])
    vocoder, denoiser = load_vocoder(args.vocoder, voc_path, device)
    model = build_model(args.checkpoint, device)
    synth = Synth(model, vocoder, denoiser, device, args.steps)

    for _ in range(5):  # warm-up (CUDA kernels, memory pools)
        synth(PHRASES["long"])

    report = {
        "model": args.checkpoint or "untrained (speed test only)",
        "vocoder": args.vocoder,
        "steps": args.steps,
        "single_call": single_call(synth, args.runs),
        "concurrent": [concurrent_calls(synth, int(c), args.seconds) for c in args.concurrency.split(",")],
        "realistic": [realistic_calls(synth, int(c), args.live_seconds) for c in args.live_calls.split(",") if c],
        "gpu_mem_gb": round(torch.cuda.max_memory_allocated() / 1e9, 2) if device.type == "cuda" else None,
    }
    print(json.dumps(report, indent=2, ensure_ascii=False))
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
