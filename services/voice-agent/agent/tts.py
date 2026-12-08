"""Text-to-speech: the bot's mouth.

    tts = tts_from_env()                                   # TTS_PROVIDER: sarvam (default) or vocab
    speech = await tts.synthesize("Hello Priya.", "en")   # 16-bit mono PCM, 8 kHz
    async for part in tts.stream(reply.text, "en"):        # one part per sentence
        play(part.pcm)

Providers (each language uses one voice, set as "language:voice,..."):
  Sarvam  ready-made voices for en, hi, kn, ta          SARVAM_TTS_VOICES, e.g. "hi:simran,ta:kavitha"
  Vocab   voices cloned from a short recording (en, te) VOCAB_TTS_VOICES,  e.g. "en:hannah_en"

Audio is asked for at 8 kHz, the rate phone calls use, so nothing needs resampling
later. Both return a whole clip per request (no streaming), so stream() splits a
reply into sentences: the first sentence can play while the next is generated.

Fixed lines (greeting, disclosure, closings) repeat on every call, so recent clips
are kept in memory and spoken again without a request.
"""
from __future__ import annotations

import asyncio
import base64
import io
import os
import re
import time
import wave
from collections import OrderedDict
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path

import httpx

PHONE_SAMPLE_RATE = 8000


class TtsError(Exception):
    pass


@dataclass
class Speech:
    pcm: bytes                  # 16-bit signed little-endian, mono
    sample_rate: int
    text: str
    ms: float                   # time taken to get the audio (0 when cached)
    cached: bool = False

    @property
    def duration_ms(self) -> float:
        return len(self.pcm) / 2 / self.sample_rate * 1000

    def save_wav(self, path: str | Path) -> Path:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(self.sample_rate)
            w.writeframes(self.pcm)
        return path


def parse_voices(spec: str) -> dict[str, str]:
    """"en:hannah_en, te:Bhuvana" -> {"en": "hannah_en", "te": "Bhuvana"}"""
    voices = {}
    for item in filter(None, (s.strip() for s in spec.split(","))):
        lang, sep, voice = item.partition(":")
        if not sep or not lang.strip() or not voice.strip():
            raise ValueError(f"bad voice setting {item!r}: expected language:voice")
        voices[lang.strip()] = voice.strip()
    return voices


# A sentence ends at . ! ? or the danda । followed by a space ("18.5" has no space, so it stays whole).
_SENTENCE_END = re.compile(r"(?<=[.!?।])\s+")
_ABBREVIATIONS = ("rs.", "mr.", "mrs.", "ms.", "dr.", "no.", "st.")   # "Rs. 8,450" is not a sentence end
MIN_SENTENCE_CHARS = 25     # shorter pieces are joined to the next one: very short clips sound choppy


# The first sentence of a reply is also split at commas: speech generation takes longer
# for longer text (Sarvam: ~0.3 s for 25 characters, ~1.5 s for 120), and the customer
# waits for the first piece only. Later pieces are generated while earlier ones play.
_CLAUSE_END = re.compile(r"(?<=,)\s+")     # "8,450" has no space after the comma: not split
MIN_PIECE_CHARS = 12


def first_pieces(sentence: str) -> list[str]:
    pieces: list[str] = []
    for clause in _CLAUSE_END.split(sentence):
        if pieces and len(pieces[-1]) < MIN_PIECE_CHARS:
            pieces[-1] = f"{pieces[-1]} {clause}"
        else:
            pieces.append(clause)
    if len(pieces) > 1 and len(pieces[-1]) < MIN_PIECE_CHARS:      # a tiny last piece joins the one before
        pieces[-2:] = [f"{pieces[-2]} {pieces[-1]}"]
    return pieces


def sentences(text: str) -> list[str]:
    parts = [p.strip() for p in _SENTENCE_END.split(text.strip()) if p.strip()]
    merged: list[str] = []
    for part in parts:
        if merged and (len(merged[-1]) < MIN_SENTENCE_CHARS or merged[-1].lower().endswith(_ABBREVIATIONS)):
            merged[-1] = f"{merged[-1]} {part}"
        else:
            merged.append(part)
    return merged


class _Tts:
    """Shared by every provider: one voice per language, caching, sentence streaming, retry."""
    name = "tts"
    voices_setting = ""

    def __init__(self, voices: dict[str, str], client: httpx.AsyncClient, *,
                 sample_rate: int = PHONE_SAMPLE_RATE, speed: float = 1.0, cache_size: int = 200):
        self.voices = voices
        self.sample_rate = sample_rate
        self.speed = speed
        self._client = client
        self._cache: OrderedDict[tuple[str, str, str], bytes] = OrderedDict()
        self._cache_size = cache_size

    def voice_for(self, language: str) -> str:
        try:
            return self.voices[language]
        except KeyError:
            raise TtsError(f"no voice set for language {language!r} ({self.voices_setting} has "
                           f"{', '.join(sorted(self.voices)) or 'none'})") from None

    async def synthesize(self, text: str, language: str) -> Speech:
        text = text.strip()
        if not text:
            return Speech(b"", self.sample_rate, "", 0.0)
        voice = self.voice_for(language)
        key = (voice, language, text)
        if key in self._cache:
            self._cache.move_to_end(key)
            return Speech(self._cache[key], self.sample_rate, text, 0.0, cached=True)

        started = time.perf_counter()
        pcm = await self._fetch(text, voice, language)
        ms = (time.perf_counter() - started) * 1000

        self._cache[key] = pcm
        if len(self._cache) > self._cache_size:
            self._cache.popitem(last=False)
        return Speech(pcm, self.sample_rate, text, ms)

    async def stream(self, text: str, language: str) -> AsyncIterator[Speech]:
        """Speech one piece at a time; the next piece is generated while this one plays."""
        parts = sentences(text)
        if not parts:
            return
        parts = first_pieces(parts[0]) + parts[1:]
        pending = asyncio.ensure_future(self.synthesize(parts[0], language))
        try:
            for nxt in parts[1:]:
                speech = await pending
                pending = asyncio.ensure_future(self.synthesize(nxt, language))
                yield speech
            yield await pending
        finally:
            if not pending.done():
                pending.cancel()

    async def warm_up(self) -> None:
        """Open the connection before the first reply is needed (saves ~0.7 s of TLS setup)."""
        await warm_up(self._client)

    async def _fetch(self, text: str, voice: str, language: str) -> bytes:
        """16-bit mono PCM at self.sample_rate."""
        raise NotImplementedError

    async def _post(self, url: str, body: dict) -> httpx.Response:
        last = ""
        for attempt in range(2):                    # a server error (5xx) is safe to retry once
            try:
                r = await self._client.post(url, json=body)
            except httpx.HTTPError as e:
                last = f"{type(e).__name__}: {e}"
                continue
            if r.status_code == 200:
                return r
            last = f"HTTP {r.status_code}: {_error_message(r)}"
            if r.status_code < 500:
                break                               # our request is wrong: retrying will not help
            await asyncio.sleep(0.2 * (attempt + 1))
        raise TtsError(f"{self.name} TTS failed ({last})")

    async def aclose(self) -> None:
        await self._client.aclose()


class VocabTts(_Tts):
    """Vocab: voices cloned from a recording (tts-api.vocabdotai.com). Has English and Telugu voices."""
    name = "Vocab"
    voices_setting = "VOCAB_TTS_VOICES"

    def __init__(self, base_url: str, api_key: str, voices: dict[str, str], *, timeout: float = 60.0,
                 transport: httpx.AsyncBaseTransport | None = None, **kwargs):
        if not api_key:
            raise TtsError("VOCAB_API_KEY is not set")
        client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                   headers={"Authorization": f"Bearer {api_key}"})
        super().__init__(voices, client, **kwargs)

    @classmethod
    def from_env(cls, **kwargs) -> VocabTts:
        return cls(os.environ.get("VOCAB_TTS_URL", "http://tts-api.vocabdotai.com"),
                   os.environ.get("VOCAB_API_KEY", ""),
                   parse_voices(os.environ.get("VOCAB_TTS_VOICES", "en:hannah_en")), **kwargs)

    async def _fetch(self, text: str, voice: str, language: str) -> bytes:
        r = await self._post("/v1/audio/speech", {
            "input": text, "voice": voice, "language_id": language, "response_format": "pcm",
            "sample_rate": self.sample_rate, "speed": self.speed})
        if not r.content:
            raise TtsError("Vocab returned no audio")
        return r.content

    async def list_voices(self) -> dict[str, list[str]]:
        """Voices on the account and the languages each was cloned in."""
        r = await self._client.get("/v1/voices")
        r.raise_for_status()
        result = {}
        for v in r.json():
            langs = await self._client.get(f"/v1/voices/{v['id']}/languages")
            result[v["id"]] = langs.json() if langs.status_code == 200 else []
        return result


class SarvamTts(_Tts):
    """Sarvam bulbul:v3 (api.sarvam.ai): ready-made voices for English and Indian languages."""
    name = "Sarvam"
    voices_setting = "SARVAM_TTS_VOICES"
    MODEL = "bulbul:v3"

    def __init__(self, api_key: str, voices: dict[str, str], *, base_url: str = "https://api.sarvam.ai",
                 timeout: float = 30.0, transport: httpx.AsyncBaseTransport | None = None, **kwargs):
        if not api_key:
            raise TtsError("SARVAM_API_KEY is not set")
        client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                   headers={"api-subscription-key": api_key})
        super().__init__(voices, client, **kwargs)

    @classmethod
    def from_env(cls, **kwargs) -> SarvamTts:
        return cls(os.environ.get("SARVAM_API_KEY", ""),
                   parse_voices(os.environ.get("SARVAM_TTS_VOICES", DEFAULT_SARVAM_VOICES)), **kwargs)

    async def _fetch(self, text: str, voice: str, language: str) -> bytes:
        r = await self._post("/text-to-speech", {
            "text": text, "target_language_code": sarvam_language(language), "speaker": voice,
            "model": self.MODEL, "speech_sample_rate": self.sample_rate, "pace": self.speed})
        audios = r.json().get("audios") or []
        if not audios:
            raise TtsError("Sarvam returned no audio")
        return b"".join(wav_to_pcm(base64.b64decode(a), self.sample_rate) for a in audios)


DEFAULT_SARVAM_VOICES = "en:simran,hi:simran,kn:simran,ta:simran"
PROVIDERS = {"sarvam": SarvamTts, "vocab": VocabTts}


def tts_from_env(**kwargs) -> _Tts:
    """TTS_PROVIDER=sarvam (default: all four languages) or vocab (English and Telugu voices)."""
    provider = os.environ.get("TTS_PROVIDER", "sarvam").lower()
    if provider not in PROVIDERS:
        raise TtsError(f"unknown TTS_PROVIDER {provider!r}: use {' or '.join(PROVIDERS)}")
    return PROVIDERS[provider].from_env(**kwargs)


async def warm_up(client: httpx.AsyncClient) -> None:
    """Any request opens the connection, which is then kept for the call; the answer does not matter."""
    try:
        await client.get("/", timeout=5)
    except httpx.HTTPError:
        pass


def sarvam_language(language: str) -> str:
    """Sarvam wants BCP-47 codes: en -> en-IN."""
    return language if "-" in language else f"{language}-IN"


def wav_to_pcm(data: bytes, expected_rate: int) -> bytes:
    with wave.open(io.BytesIO(data)) as w:
        if (w.getnchannels(), w.getsampwidth()) != (1, 2):
            raise TtsError(f"unexpected audio: {w.getnchannels()} channels, {w.getsampwidth() * 8}-bit")
        if w.getframerate() != expected_rate:
            raise TtsError(f"audio is {w.getframerate()} Hz, asked for {expected_rate} Hz")
        return w.readframes(w.getnframes())


def _error_message(r: httpx.Response) -> str:
    try:
        data = r.json()
    except ValueError:
        return r.text[:200]
    if isinstance(data, dict):
        if "detail" in data:
            return str(data["detail"])[:200]
        if isinstance(data.get("error"), dict):
            return str(data["error"].get("message", ""))[:200]
    return str(data)[:200]
