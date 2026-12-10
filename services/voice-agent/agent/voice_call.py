"""One live voice call: ears -> brain -> mouth, over any audio connection.

    call = VoiceCall(session, stt, tts, send_json=..., send_audio=..., language="hi")
    await call.start()                  # greeting is spoken
    await call.feed_audio(pcm)          # customer audio as it arrives: 16-bit mono, 8 kHz
    await call.hangup()                 # the customer hung up

The connection is not known here: the web test page (agent/web.py) and the phone line
(agent/phone.py, Asterisk AudioSocket) both use it.

What happens on a call:
  - The customer's speech is cut into utterances by the VAD (end = 700 ms of quiet).
  - Each utterance -> speech-to-text -> CallSession.handle() -> reply spoken piece by piece.
  - Talking over the bot for 400 ms stops the bot (barge-in). Shorter sounds while the
    bot speaks (an echo of the bot, a cough) are ignored, never answered.
  - 7 s of silence after the bot finishes counts as silence for the session
    ("Are you still there?", then the call ends).
  - Utterances that arrive while the bot is still working on a reply wait their turn.

Messages sent with send_json (the page shows them):
  {"type": "state", "value": "listening" | "user" | "thinking" | "bot" | "ended"}
  {"type": "heard", "text", "stt_ms"}                    what the bot understood
  {"type": "bot", "text", "flags", "tool", "outcome"}    what the bot says
  {"type": "latency", "total_ms", "stt_ms", "brain_ms", "voice_ms"}
                      total = from the moment the customer stopped talking to the first bot audio
  {"type": "stop_audio"}                                 customer talked over the bot
  {"type": "level", "value"}                             microphone loudness, about 10 times a second
  {"type": "ended", "outcome", "folder"}
Bot audio goes out with send_audio, as 16-bit mono 8 kHz PCM pieces.

Every call is saved in results/web/<call>/: each customer utterance and bot reply as
WAV, and transcript.json with what was heard, said, and how long each step took.
"""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

from agent.stt import SttError
from agent.tts import Speech, TtsError
from agent.vad import FRAME_BYTES, FRAME_MS, RATE, Vad

BARGE_IN_MS = 400           # this much voice while the bot speaks stops the bot
SILENCE_TIMEOUT_S = 7.0     # quiet this long after the bot finished = silence turn
LEVEL_EVERY_FRAMES = 5      # level meter update: every 100 ms

RESULTS = Path(__file__).resolve().parent.parent / "results" / "web"


class VoiceCall:
    def __init__(self, session, stt, tts, *, send_json: Callable[[dict], Awaitable[None]],
                 send_audio: Callable[[bytes], Awaitable[None]], language: str,
                 keyterms: list[str] | None = None, out_dir: Path | None = None,
                 clock: Callable[[], float] = time.monotonic):
        self.session, self.stt, self.tts = session, stt, tts
        self.send_json, self.send_audio = send_json, send_audio
        self.language = language
        self.keyterms = keyterms
        self.clock = clock
        self.vad = Vad()
        self.out = out_dir or RESULTS / f"{time.strftime('%Y%m%d-%H%M%S')}-{language}"
        self.out.mkdir(parents=True, exist_ok=True)
        self.log: list[dict] = []
        self.turn = 0
        self.ended = False
        self._play_until = 0.0              # when the bot's audio already sent will finish playing
        self._speaking_task: asyncio.Task | None = None
        self._queue: asyncio.Queue[tuple[bytes, float]] = asyncio.Queue()
        self._worker = asyncio.create_task(self._work())
        self._silence_watch: asyncio.Task | None = None
        self._ignore_utterance = False      # an utterance that started while the bot spoke
        self._speaking = False              # a reply is being turned into audio (pieces may still come)
        self._busy = False                  # a customer turn is being worked on
        self._frames = 0

    # ------------------------------------------------------------------ input

    async def start(self) -> None:
        await self._state("thinking")
        reply = await self.session.start()
        await self._reply(reply, timings={})
        await self._back_to_listening()

    async def feed_audio(self, pcm: bytes) -> None:
        # 20 ms at a time, so barge-in is checked as soon as it happens, whatever the chunk size.
        for i in range(0, len(pcm), FRAME_BYTES):
            if self.ended:
                return
            await self._feed_frame(pcm[i:i + FRAME_BYTES])

    async def _feed_frame(self, pcm: bytes) -> None:
        for event in self.vad.feed(pcm):
            if event.kind == "start":
                # Speech that starts while the bot is talking is only taken if it lasts (barge-in).
                self._ignore_utterance = self.bot_speaking
                if not self._ignore_utterance:
                    self._cancel_silence_watch()
                    await self._state("user")
            elif event.kind == "end":
                ignored, self._ignore_utterance = self._ignore_utterance, False
                if event.pcm and not ignored:
                    self._queue.put_nowait((event.pcm, self.clock()))
                elif not self.bot_speaking and self._queue.empty() and not self._busy:
                    # (while a reply is still being worked out, a noise must not restart the silence timer)
                    await self._state("listening")
                    self._watch_silence()
        if self._ignore_utterance and self.vad.speech_ms >= BARGE_IN_MS and self.bot_speaking:
            await self._barge_in()
        self._frames += 1
        if self._frames >= LEVEL_EVERY_FRAMES:
            self._frames = 0
            await self.send_json({"type": "level", "value": round(min(1.0, self.vad.level / 8000), 3)})

    async def typed(self, text: str) -> None:
        """Text typed on the page instead of spoken: skips the ears."""
        if not self.ended:
            self._cancel_silence_watch()    # the customer has just "said" something
            self._queue.put_nowait((text.encode("utf-8"), -1.0))

    async def hangup(self) -> None:
        if self.ended:
            return
        await self.session.hangup()
        await self._finish()

    @property
    def bot_speaking(self) -> bool:
        """From the first piece of a reply until its audio has finished playing."""
        return self._speaking or self.clock() < self._play_until

    # ------------------------------------------------------------------ turns

    async def _work(self) -> None:
        while True:
            pcm, ended_at = await self._queue.get()
            if self.ended:
                return
            self._busy = True
            try:
                await self._turn(pcm, ended_at)
            except Exception as e:          # one bad turn must not kill the call
                await self.send_json({"type": "error", "message": f"{type(e).__name__}: {e}"})
            finally:
                self._busy = False
            await self._back_to_listening()

    async def _turn(self, pcm: bytes, ended_at: float) -> None:
        self._cancel_silence_watch()
        await self._wait_until_quiet()
        await self._state("thinking")
        self.turn += 1
        timings: dict = {}
        typed = ended_at < 0
        if typed:                           # no speech: no ears, and no reply delay to measure
            text = pcm.decode("utf-8")
            await self.send_json({"type": "heard", "text": text, "typed": True})
        else:
            Speech(pcm, RATE, "", 0.0).save_wav(self.out / f"turn-{self.turn:02d}-customer.wav")
            try:
                heard = await self.stt.transcribe(pcm, RATE, self.language, keyterms=self.keyterms)
            except SttError as e:
                await self.send_json({"type": "error", "message": f"ears: {e}"})
                return
            timings["stt_ms"] = round(heard.ms)
            text = heard.text
            await self.send_json({"type": "heard", "text": text, "stt_ms": timings["stt_ms"]})
            if not text.strip():            # noise, no words: keep listening
                return
        self.log.append({"turn": self.turn, "speaker": "customer", "text": text, **timings})

        started = self.clock()
        reply = await self.session.handle(text)
        timings["brain_ms"] = round((self.clock() - started) * 1000)
        if not typed:
            timings["ended_at"] = ended_at
        await self._reply(reply, timings)

    async def _reply(self, reply, timings: dict) -> None:
        await self.send_json({"type": "bot", "text": reply.text, "flags": list(reply.flags),
                              "tool": reply.tool, "outcome": reply.outcome})
        self.log.append({"turn": self.turn, "speaker": "bot", "text": reply.text, "flags": list(reply.flags),
                         "tool": reply.tool, "outcome": reply.outcome,
                         **{k: v for k, v in timings.items() if k != "ended_at"}})
        if reply.text:
            self._speaking_task = asyncio.create_task(self._speak(reply.text, timings))
            try:
                await self._speaking_task
            except asyncio.CancelledError:
                if asyncio.current_task().cancelling():
                    raise                   # the call itself is being stopped
                # else: only the speaking was stopped (barge-in): carry on listening
        if reply.end_call or self.session.ended:
            await self._wait_until_quiet()
            await self._finish(reply.outcome)

    async def _speak(self, text: str, timings: dict) -> None:
        started = self.clock()
        pieces: list[bytes] = []
        self._speaking = True
        try:
            async for part in self.tts.stream(text, self.language):
                if not pieces:
                    timings["voice_ms"] = round((self.clock() - started) * 1000)
                    await self._state("bot")
                    if "ended_at" in timings:
                        # The customer stopped talking VAD-end-silence before the VAD noticed.
                        total = (self.clock() - timings["ended_at"]) * 1000 + self.vad.end_frames * FRAME_MS
                        lat = {"total_ms": round(total), "stt_ms": timings.get("stt_ms"),
                               "brain_ms": timings.get("brain_ms"), "voice_ms": timings["voice_ms"],
                               "wait_for_end_ms": self.vad.end_frames * FRAME_MS}
                        await self.send_json({"type": "latency", **lat})
                        self.log[-1]["latency"] = lat
                await self.send_audio(part.pcm)
                pieces.append(part.pcm)
                self._play_until = max(self._play_until, self.clock()) + part.duration_ms / 1000
        except TtsError as e:
            await self.send_json({"type": "error", "message": f"voice: {e}"})
        finally:
            self._speaking = False
            if pieces:
                Speech(b"".join(pieces), RATE, text, 0.0).save_wav(self.out / f"turn-{self.turn:02d}-bot.wav")

    async def _barge_in(self) -> None:
        self._ignore_utterance = False      # this utterance is real: it will be answered
        self._play_until = self.clock()
        self._speaking = False
        if self._speaking_task and not self._speaking_task.done():
            self._speaking_task.cancel()
        await self.send_json({"type": "stop_audio"})
        await self._state("user")
        self.log.append({"turn": self.turn, "speaker": "customer", "event": "barge_in"})

    async def _wait_until_quiet(self) -> None:
        while self.bot_speaking:
            await asyncio.sleep(min(0.1, self._play_until - self.clock() + 0.01))

    async def _back_to_listening(self) -> None:
        await self._wait_until_quiet()
        if not self.ended and not self._busy and not self.vad.in_speech and self._queue.empty():
            await self._state("listening")
            self._watch_silence()

    # ------------------------------------------------------------------ silence

    def _watch_silence(self) -> None:
        self._cancel_silence_watch()
        self._silence_watch = asyncio.create_task(self._silence_after(SILENCE_TIMEOUT_S))

    def _cancel_silence_watch(self) -> None:
        if self._silence_watch and not self._silence_watch.done() and \
                self._silence_watch is not asyncio.current_task():
            self._silence_watch.cancel()

    async def _silence_after(self, seconds: float) -> None:
        await asyncio.sleep(seconds)
        if not self.ended and not self.vad.in_speech and self._queue.empty() and not self._busy:
            await self._state("thinking")
            self.log.append({"turn": self.turn, "speaker": "customer", "text": "", "event": "silence"})
            reply = await self.session.handle("")
            await self._reply(reply, {})
            await self._back_to_listening()

    # ------------------------------------------------------------------ end

    async def _finish(self, outcome: str | None = None) -> None:
        if self.ended:
            return
        self.ended = True
        self._cancel_silence_watch()
        if self._worker is not asyncio.current_task():
            self._worker.cancel()
        (self.out / "transcript.json").write_text(
            json.dumps({"language": self.language, "outcome": outcome, "turns": self.log},
                       ensure_ascii=False, indent=1), encoding="utf-8")
        await self._state("ended")
        await self.send_json({"type": "ended", "outcome": outcome, "folder": str(self.out)})

    async def close(self) -> None:
        """The connection is gone: stop everything (hangs up if the call was still on)."""
        if not self.ended:
            try:
                await self.hangup()
            except Exception:
                pass
        for task in (self._worker, self._silence_watch, self._speaking_task):
            if task and not task.done() and task is not asyncio.current_task():
                task.cancel()

    async def _state(self, value: str) -> None:
        await self.send_json({"type": "state", "value": value})
