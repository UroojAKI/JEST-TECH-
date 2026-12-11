"""Voice activity detection: when did the customer start and stop talking?

    vad = Vad()
    for event in vad.feed(pcm_chunk):          # 16-bit mono PCM, 8 kHz, any chunk size
        if event.kind == "start": ...          # customer began speaking
        if event.kind == "end":  event.pcm     # one finished utterance, ready for speech-to-text

Works on loudness: each 20 ms frame is "voice" if it is clearly louder than the
background noise, which is measured continuously. Speech starts after 60 ms of voice
and ends after 700 ms of quiet (people pause mid-sentence; a shorter wait cuts them
off, a longer one makes the bot feel slow). 200 ms before the start is kept, so the
first syllable is not lost.

Good enough for a quiet room and phone audio. A neural VAD (e.g. Silero) is the
upgrade if noisy callers are cut off or noise is taken for speech.
"""
from __future__ import annotations

import math
import struct
from collections import deque
from dataclasses import dataclass

RATE = 8000
FRAME_MS = 20
FRAME_BYTES = RATE * FRAME_MS // 1000 * 2       # 320 bytes = 160 samples


@dataclass
class VadEvent:
    kind: str                   # "start" or "end"
    pcm: bytes = b""            # the whole utterance, on "end"


def rms(frame: bytes) -> float:
    n = len(frame) // 2
    if not n:
        return 0.0
    samples = struct.unpack(f"<{n}h", frame[: n * 2])
    return math.sqrt(sum(s * s for s in samples) / n)


class Vad:
    def __init__(self, *, start_ms: int = 60, end_silence_ms: int = 700, min_speech_ms: int = 250,
                 pre_roll_ms: int = 200, max_utterance_ms: int = 25_000, min_level: float = 300.0,
                 noise_factor: float = 3.0):
        self.start_frames = start_ms // FRAME_MS
        self.end_frames = end_silence_ms // FRAME_MS
        self.min_speech_frames = min_speech_ms // FRAME_MS
        self.max_frames = max_utterance_ms // FRAME_MS
        self.min_level = min_level          # never call anything quieter than this voice
        self.noise_factor = noise_factor    # voice = this many times louder than the background
        self.noise = min_level / noise_factor
        self._buffer = b""
        self._pre_roll: deque[bytes] = deque(maxlen=pre_roll_ms // FRAME_MS)
        self._utterance: list[bytes] = []
        self._voiced_run = 0                # voiced frames in a row, before speech starts
        self._silent_run = 0                # quiet frames in a row, during speech
        self._voiced_total = 0
        self.in_speech = False
        self.level = 0.0                    # loudness of the last frame (for a level meter)

    @property
    def threshold(self) -> float:
        return max(self.min_level, self.noise * self.noise_factor)

    @property
    def speech_ms(self) -> int:
        """How much voice the current utterance has had so far."""
        return self._voiced_total * FRAME_MS if self.in_speech else 0

    def feed(self, pcm: bytes) -> list[VadEvent]:
        self._buffer += pcm
        events: list[VadEvent] = []
        while len(self._buffer) >= FRAME_BYTES:
            frame, self._buffer = self._buffer[:FRAME_BYTES], self._buffer[FRAME_BYTES:]
            if (event := self._frame(frame)) is not None:
                events.append(event)
        return events

    def _frame(self, frame: bytes) -> VadEvent | None:
        self.level = rms(frame)
        voiced = self.level >= self.threshold
        if not self.in_speech:
            if not voiced:                  # learn the background noise, slowly
                self.noise = 0.95 * self.noise + 0.05 * self.level
            self._pre_roll.append(frame)
            self._voiced_run = self._voiced_run + 1 if voiced else 0
            if self._voiced_run >= self.start_frames:
                self.in_speech = True
                self._utterance = list(self._pre_roll)
                self._voiced_total, self._silent_run = self._voiced_run, 0
                self._pre_roll.clear()
                return VadEvent("start")
            return None

        self._utterance.append(frame)
        if voiced:
            self._voiced_total += 1
            self._silent_run = 0
        else:
            self._silent_run += 1
        if self._silent_run >= self.end_frames or len(self._utterance) >= self.max_frames:
            return self._finish()
        return None

    def _finish(self) -> VadEvent | None:
        long_enough = self._voiced_total >= self.min_speech_frames
        pcm = b"".join(self._utterance)
        self.reset()
        # A click or cough: speech started but there was too little voice to be words.
        return VadEvent("end", pcm) if long_enough else VadEvent("end")

    def reset(self) -> None:
        self.in_speech = False
        self._utterance, self._voiced_run, self._silent_run, self._voiced_total = [], 0, 0, 0
        self._pre_roll.clear()
