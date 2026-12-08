"""Speech-to-text: the bot's ears.

    stt = SarvamStt.from_env()
    heard = await stt.transcribe(pcm, 8000, "hi")     # one thing the customer said
    reply = await session.handle(heard.text)

Sarvam saaras:v4 in "transcribe" mode writes spoken numbers as digits in every
language ("उन्नीस सौ पचासी" -> "1985"), which the identity check needs. Other modes
do not: "codemix" leaves English numbers as words, "verbatim" leaves all of them.

This sends one finished utterance at a time (under 30 seconds). Sarvam also has a
streaming WebSocket that hears while the customer is still talking; it is used
once the phone line is connected and every millisecond counts.
"""
from __future__ import annotations

import asyncio
import io
import json
import os
import time
import wave
from dataclasses import dataclass

import httpx

from agent.tts import sarvam_language, warm_up

MAX_SECONDS = 29            # Sarvam's REST limit is 30 s per clip


class SttError(Exception):
    pass


@dataclass
class Transcript:
    text: str
    language: str           # what Sarvam heard, e.g. "hi-IN"
    ms: float               # time taken to get the text
    audio_ms: float         # length of the audio


def pcm_to_wav(pcm: bytes, sample_rate: int) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(pcm)
    return buf.getvalue()


class SarvamStt:
    MODEL = "saaras:v4"
    MODE = "transcribe"     # numbers come out as digits

    def __init__(self, api_key: str, *, base_url: str = "https://api.sarvam.ai", timeout: float = 30.0,
                 transport: httpx.AsyncBaseTransport | None = None):
        if not api_key:
            raise SttError("SARVAM_API_KEY is not set")
        self._client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                         headers={"api-subscription-key": api_key})

    @classmethod
    def from_env(cls, **kwargs) -> SarvamStt:
        return cls(os.environ.get("SARVAM_API_KEY", ""), **kwargs)

    async def transcribe(self, pcm: bytes, sample_rate: int, language: str,
                         keyterms: list[str] | None = None) -> Transcript:
        """pcm: 16-bit mono. keyterms: words to listen out for, such as the customer's name or insurer."""
        audio_ms = len(pcm) / 2 / sample_rate * 1000
        if audio_ms > MAX_SECONDS * 1000:
            raise SttError(f"audio is {audio_ms / 1000:.0f} s; send under {MAX_SECONDS} s at a time")
        if not pcm:
            return Transcript("", sarvam_language(language), 0.0, 0.0)

        data = {"model": self.MODEL, "mode": self.MODE, "language_code": sarvam_language(language)}
        if keyterms:
            data["keyterms"] = json.dumps([k[:64] for k in keyterms[:50]], ensure_ascii=False)
        files = {"file": ("speech.wav", pcm_to_wav(pcm, sample_rate), "audio/wav")}

        started = time.perf_counter()
        last = ""
        for attempt in range(2):                    # a server error (5xx) is safe to retry once
            try:
                r = await self._client.post("/speech-to-text", data=data, files=files)
            except httpx.HTTPError as e:
                last = f"{type(e).__name__}: {e}"
                continue
            if r.status_code == 200:
                body = r.json()
                return Transcript((body.get("transcript") or "").strip(),
                                  body.get("language_code") or data["language_code"],
                                  (time.perf_counter() - started) * 1000, audio_ms)
            last = f"HTTP {r.status_code}: {r.text[:200]}"
            if r.status_code < 500:
                break
            await asyncio.sleep(0.2 * (attempt + 1))
        raise SttError(f"Sarvam STT failed ({last})")

    async def warm_up(self) -> None:
        """Open the connection before the customer first speaks."""
        await warm_up(self._client)

    async def aclose(self) -> None:
        await self._client.aclose()
