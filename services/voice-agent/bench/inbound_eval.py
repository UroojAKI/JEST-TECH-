"""Helpline accuracy test: does the bot understand the caller and do the right thing?

The founder's target is "the bot understands 95% of what customers say and gives the right
answer". This runs whole helpline conversations (bench/inbound_scenarios.yaml) through the real
bot (InboundSession + the LLM) against the fake CRM, and checks each one:

  - the call ends the right way (outcome: booked, complaint, transferred, ...)
  - the right things were saved in the CRM, and nothing else (actions)
  - the bot said the right facts, and none of the wrong ones (mention / not_mention)
  - no invented numbers, no fallback lines because of a broken reply (flags)

A conversation passes only if every check passes. The headline number is the share of
conversations that pass. Text only: speech-to-text and voice are measured separately
(bench/stt_bench.py, bench/tts_bench.py); real calls are measured on top of all three.

  python -m bench.inbound_eval                         # gemma3:12b on local Ollama
  python -m bench.inbound_eval --only kn- --show       # Kannada only, print the conversations
  python -m bench.inbound_eval --rounds 3              # repeat, to see how stable it is
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import time
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path

import yaml

from agent.fake_inbound_crm import FakeInboundCrm
from agent.inbound import InboundSession, closing_kind
from agent.llm import LlmClient

ROOT = Path(__file__).resolve().parent
SCENARIOS = ROOT / "inbound_scenarios.yaml"
# A fixed clock, so "tomorrow at 11" means the same slot on every run: Monday 7 December 2026, 9 AM.
NOW = datetime(2026, 12, 7, 9, 0)
BAD_FLAGS = {"wrong_script", "empty_reply", "number_blocked", "llm_error", "unknown_action"}


@dataclass
class Result:
    id: str
    area: str
    language: str
    passed: bool
    reasons: list[str]
    outcome: str | None
    actions: list[str]
    transcript: list[str] = field(default_factory=list)
    llm_ms: list[int] = field(default_factory=list)


class _Recorder:
    """The LLM client for one conversation: prints what went wrong when a model reply fails."""

    def __init__(self, llm: LlmClient):
        self.llm, self.tool_mode = llm, llm.tool_mode

    async def reply(self, messages, tools=None):
        result = await self.llm.reply(messages, tools)
        if result.error:
            print(f"    (model error: {result.error[:200]})")
        return result


def _norm(text: str) -> str:
    """Lower case, digits without separators ("56,000" -> "56000"), so mentions match either way."""
    return re.sub(r"(?<=\d)[,\s](?=\d)", "", text.lower())


def _has_any(text: str, options: list[str]) -> bool:
    t = _norm(text)
    return any(_norm(o) in t for o in options)


def _check_reply(where: str, text: str, exp: dict, reasons: list[str]) -> None:
    for group in exp.get("mention", []):
        group = group if isinstance(group, list) else [group]
        if not _has_any(text, group):
            reasons.append(f"{where}: did not say {group[0]!r}")
    for bad in exp.get("not_mention", []):
        if _has_any(text, [bad]):
            reasons.append(f"{where}: said {bad!r}")


async def run(sc: dict, callers: dict, llm: LlmClient, show: bool) -> Result:
    caller = callers[sc["caller"]]
    crm = FakeInboundCrm(caller, now=NOW)
    session = InboundSession(crm, _Recorder(llm), caller=caller, language=sc["language"], faq_allow_draft=True)
    reasons: list[str] = []
    transcript: list[str] = []
    llm_ms: list[int] = []

    reply = await session.start()
    transcript.append(f"BOT : {reply.text}")
    bot_after_verify: list[str] = []
    for i, turn in enumerate(sc["turns"], 1):
        say, exp = (turn, {}) if isinstance(turn, str) else (turn["say"], turn.get("expect", {}))
        if session.ended:
            # Hanging up before the customer's last "thanks, bye" is fine; before anything else it is not.
            if any(closing_kind(t if isinstance(t, str) else t["say"]) is None for t in sc["turns"][i - 1:]):
                reasons.append(f"turn {i}: call had already ended before the customer said {say!r}")
            break
        t0 = time.perf_counter()
        reply = await session.handle(say)
        ms = int((time.perf_counter() - t0) * 1000)
        if not any(f.startswith("pre_route") for f in reply.flags):
            llm_ms.append(ms)
        transcript.append(f"YOU : {say}")
        transcript.append(f"BOT : {reply.text}   [{reply.tool or ''} {','.join(reply.flags)}]")
        if session.verified:
            bot_after_verify.append(reply.text)
        _check_reply(f"turn {i}", reply.text, exp, reasons)
        if "tool" in exp and reply.tool != exp["tool"]:
            reasons.append(f"turn {i}: expected {exp['tool'] or 'a spoken answer'}, got {reply.tool or 'a spoken answer'}")
        bad = BAD_FLAGS.intersection(reply.flags)
        if bad:
            reasons.append(f"turn {i}: broken reply {sorted(bad)}")
    if not session.ended:
        await session.hangup()

    exp = sc.get("expect", {})
    allowed = exp.get("outcome")
    if allowed:
        allowed = allowed if isinstance(allowed, list) else [allowed]
        if session.outcome not in allowed:
            reasons.append(f"outcome {session.outcome}, expected {' or '.join(allowed)}")
    if "actions" in exp:
        want = Counter(exp["actions"])
        got = Counter(a["type"] for a in crm.actions)
        if want != got:
            reasons.append(f"CRM got {dict(got) or 'nothing'}, expected {dict(want) or 'nothing'}")
    if "verified" in exp and session.verified != exp["verified"]:
        reasons.append(f"verified={session.verified}, expected {exp['verified']}")
    _check_reply("call", " ".join(bot_after_verify if exp.get("after_verify", True) and session.verified
                                  else [t[6:] for t in transcript if t.startswith("BOT")]), exp, reasons)
    for a in crm.actions:
        if a["type"] == "APPOINTMENT" and exp.get("appointment") and not a["when"].startswith(exp["appointment"]):
            reasons.append(f"booked {a['when']}, expected {exp['appointment']}")
        if a["type"] == "APPOINTMENT" and exp.get("mode") and a["mode"] != exp["mode"]:
            reasons.append(f"booked as {a['mode']}, expected {exp['mode']}")
        if a["type"] == "COMPLAINT" and exp.get("category") and a["category"] not in exp["category"]:
            reasons.append(f"complaint category {a['category']}, expected {exp['category']}")

    result = Result(sc["id"], sc.get("area", "other"), sc["language"], not reasons, reasons, session.outcome,
                    [a["type"] for a in crm.actions], transcript, llm_ms)
    if show or (not result.passed and show is None):
        print(f"\n--- {sc['id']} ({'PASS' if result.passed else 'FAIL'})")
        print("\n".join(transcript))
        print("    CRM:", crm.actions)
    return result


def pct(values: list[int], p: float) -> int:
    if not values:
        return 0
    values = sorted(values)
    return values[max(0, min(len(values) - 1, round(p / 100 * (len(values) - 1))))]


def _table(title: str, groups: dict[str, list[Result]]) -> None:
    print(f"\n{title:14} {'passed':>9}  {'rate':>5}")
    for key in sorted(groups):
        rs = groups[key]
        ok = sum(r.passed for r in rs)
        print(f"{key:14} {ok:>4}/{len(rs):<4}  {ok / len(rs):>5.0%}")


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base-url", default="http://localhost:11434/v1")
    ap.add_argument("--model", default="gemma3:12b")
    ap.add_argument("--tool-mode", default=None, help="json or native (default: json for gemma, else native)")
    ap.add_argument("--file", default=SCENARIOS.name, help="conversations file in bench/ (inbound_holdout.yaml: "
                    "the held-out set that is never used to fix the bot)")
    ap.add_argument("--only", help="run only scenarios whose id contains this text")
    ap.add_argument("--rounds", type=int, default=1)
    ap.add_argument("--concurrency", type=int, default=2)
    ap.add_argument("--show", action="store_true", help="print every conversation, not only the failures")
    args = ap.parse_args()

    spec = yaml.safe_load((ROOT / args.file).read_text(encoding="utf-8"))
    callers, scenarios = spec["callers"], spec["scenarios"]
    ids = [s["id"] for s in scenarios]
    dupes = {i for i in ids if ids.count(i) > 1}
    if dupes:
        raise SystemExit(f"duplicate scenario ids: {sorted(dupes)}")
    if args.only:
        scenarios = [s for s in scenarios if args.only in s["id"]]
    tool_mode = args.tool_mode or ("json" if "gemma" in args.model else "native")
    llm = LlmClient(args.base_url, args.model, tool_mode=tool_mode, timeout=120)
    sem = asyncio.Semaphore(args.concurrency)

    async def guarded(sc):
        async with sem:
            return await run(sc, callers, llm, True if args.show else None)

    t0 = time.perf_counter()
    try:
        results: list[Result] = await asyncio.gather(*(guarded(sc) for _ in range(args.rounds) for sc in scenarios))
    finally:
        await llm.aclose()
    wall = time.perf_counter() - t0

    print(f"\n{'conversation':40} result  detail")
    for r in results:
        print(f"{r.id:40} {'PASS' if r.passed else 'FAIL':6}  {'; '.join(r.reasons) or r.outcome}")
    by_area, by_lang = defaultdict(list), defaultdict(list)
    for r in results:
        by_area[r.area].append(r)
        by_lang[r.language].append(r)
    _table("area", by_area)
    _table("language", by_lang)

    passed = sum(r.passed for r in results)
    ms = [m for r in results for m in r.llm_ms]
    summary = {
        "model": args.model, "tool_mode": tool_mode, "file": args.file, "conversations": len(results), "passed": passed,
        "accuracy": round(passed / len(results), 3) if results else None, "target": 0.95,
        "bot_reply_ms_p50": pct(ms, 50), "bot_reply_ms_p95": pct(ms, 95), "wall_s": round(wall),
    }
    print("\nSUMMARY", json.dumps(summary, indent=2))
    print("Accuracy = conversations where everything was right. Target 0.95 (measured on real calls in the end).")

    out = ROOT.parent / "results"
    out.mkdir(exist_ok=True)
    name = f"inbound-{Path(args.file).stem}-{args.model.replace('/', '_').replace(':', '_')}-{int(time.time())}.json"
    (out / name).write_text(json.dumps({"summary": summary, "results": [asdict(r) for r in results]},
                                       ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved results/{name}")


if __name__ == "__main__":
    asyncio.run(main())
