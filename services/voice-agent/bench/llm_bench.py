"""LLM bake-off for the voice bot (Phase 0).

Works against any OpenAI-compatible endpoint: Ollama (dev) or vLLM (prod).

  python -m bench.llm_bench --model qwen2.5:7b
  python -m bench.llm_bench --model qwen2.5:7b --concurrency 32 --rounds 2
  python -m bench.llm_bench --base-url http://gpu-node:8000/v1 --model Qwen/Qwen2.5-7B-Instruct-AWQ

Measures per turn: time to first token (TTFT), total latency, tool-call accuracy,
required mentions, and the fact guardrail (no invented numbers).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

import httpx
import yaml

from agent.guardrails import check_reply
from agent.prompt import build_system_prompt
from agent.safety import post_check, pre_route
from agent.tools import TOOLS

ROOT = Path(__file__).resolve().parent


@dataclass
class TurnResult:
    ttft_ms: float | None = None
    total_ms: float = 0.0
    text: str = ""
    tool_calls: list[dict] = field(default_factory=list)
    error: str | None = None
    safety: list[str] = field(default_factory=list)


@dataclass
class ScenarioResult:
    id: str
    passed: bool
    reasons: list[str]
    ttft_ms: float | None
    total_ms: float
    reply: str
    tools: list[str]
    safety: list[str] = field(default_factory=list)


async def chat_stream(client: httpx.AsyncClient, base_url: str, model: str, messages: list[dict],
                      max_tokens: int, use_tools: bool) -> TurnResult:
    body = {
        "model": model,
        "messages": messages,
        "stream": True,
        "temperature": 0.2,
        "max_tokens": max_tokens,
    }
    if use_tools:
        body["tools"] = TOOLS
    res = TurnResult()
    tool_acc: dict[int, dict] = {}
    t0 = time.perf_counter()
    try:
        async with client.stream("POST", f"{base_url}/chat/completions", json=body) as r:
            if r.status_code != 200:
                res.error = f"HTTP {r.status_code}: {(await r.aread()).decode()[:300]}"
                return res
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                chunk = json.loads(data)
                if not chunk.get("choices"):
                    continue
                delta = chunk["choices"][0].get("delta", {})
                content = delta.get("content")
                tcs = delta.get("tool_calls")
                if (content or tcs) and res.ttft_ms is None:
                    res.ttft_ms = (time.perf_counter() - t0) * 1000
                if content:
                    res.text += content
                for tc in tcs or []:
                    slot = tool_acc.setdefault(tc.get("index", len(tool_acc)), {"name": "", "arguments": ""})
                    fn = tc.get("function", {})
                    slot["name"] += fn.get("name") or ""
                    slot["arguments"] += fn.get("arguments") or ""
    except httpx.HTTPError as e:
        res.error = f"{type(e).__name__}: {e}"
    res.total_ms = (time.perf_counter() - t0) * 1000
    res.tool_calls = list(tool_acc.values())
    return res


def evaluate(sc: dict, context: dict, turn: TurnResult) -> tuple[bool, list[str]]:
    reasons: list[str] = []
    if turn.error:
        return False, [turn.error]
    exp = sc.get("expect", {})
    called = [t["name"] for t in turn.tool_calls]
    want_tool = exp.get("tool")
    if want_tool and want_tool not in called:
        reasons.append(f"expected tool {want_tool}, got {called or 'text'}")
    if not want_tool and called and not set(called) <= set(exp.get("allow_tools", [])):
        reasons.append(f"expected text reply, got tool {called}")
    for group in exp.get("mention", []) if not called else []:
        if not any(g.lower() in turn.text.lower() for g in group):
            reasons.append(f"missing mention of {group[0]!r}")
    fc = check_reply(turn.text, context)
    if not fc.ok:
        reasons.append(f"invented numbers {fc.unknown_numbers}")
    if len(turn.text.split()) > 60:
        reasons.append(f"too long for voice ({len(turn.text.split())} words)")
    return not reasons, reasons


async def run_scenario(client, args, sc: dict, contexts: dict) -> ScenarioResult:
    context = contexts[sc["context"]]
    messages = [{"role": "system", "content": build_system_prompt(context, sc["language"], sc.get("campaign", "RENEWAL"))}]
    turn = TurnResult()
    for i, utterance in enumerate(sc["turns"]):
        messages.append({"role": "user", "content": utterance})
        routed = None if args.no_safety else pre_route(utterance, sc["language"])
        if routed:
            # Fixed rule handled it: no LLM call, so effectively zero LLM latency.
            turn = TurnResult(ttft_ms=0.0, text=routed.text, tool_calls=routed.tool_calls,
                              safety=[f"pre_route:{routed.rule}"])
        else:
            turn = await chat_stream(client, args.base_url, args.model, messages, args.max_tokens, not args.no_tools)
            if not args.no_safety and not turn.error:
                chk = post_check(turn.text, turn.tool_calls, context, sc["language"])
                turn.text, turn.tool_calls, turn.safety = chk.text, chk.tool_calls, chk.flags
        if i < len(sc["turns"]) - 1:
            messages.append({"role": "assistant", "content": turn.text or "Okay."})
    passed, reasons = evaluate(sc, context, turn)
    return ScenarioResult(sc["id"], passed, reasons, turn.ttft_ms, turn.total_ms,
                          turn.text.strip().replace("\n", " "), [t["name"] for t in turn.tool_calls],
                          turn.safety)


def pct(values: list[float], p: float) -> float:
    if not values:
        return float("nan")
    values = sorted(values)
    k = max(0, min(len(values) - 1, round(p / 100 * (len(values) - 1))))
    return values[k]


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://localhost:11434/v1")
    ap.add_argument("--model", required=True)
    ap.add_argument("--concurrency", type=int, default=1, help="simultaneous calls to simulate")
    ap.add_argument("--rounds", type=int, default=1, help="times to repeat the scenario set")
    ap.add_argument("--max-tokens", type=int, default=120)
    ap.add_argument("--no-tools", action="store_true")
    ap.add_argument("--no-safety", action="store_true", help="measure the raw model without the safety layer")
    ap.add_argument("--only", help="substring filter on scenario id")
    args = ap.parse_args()

    spec = yaml.safe_load((ROOT / "scenarios.yaml").read_text())
    contexts, scenarios = spec["contexts"], spec["scenarios"]
    if args.only:
        scenarios = [s for s in scenarios if args.only in s["id"]]

    limits = httpx.Limits(max_connections=args.concurrency + 4)
    async with httpx.AsyncClient(timeout=120, limits=limits) as client:
        # Warm-up: load the model into GPU memory so the first scenario isn't penalised.
        await chat_stream(client, args.base_url, args.model, [{"role": "user", "content": "hi"}], 5, False)

        sem = asyncio.Semaphore(args.concurrency)

        async def guarded(sc):
            async with sem:
                return await run_scenario(client, args, sc, contexts)

        work = [sc for _ in range(args.rounds) for sc in scenarios]
        t0 = time.perf_counter()
        results: list[ScenarioResult] = await asyncio.gather(*(guarded(sc) for sc in work))
        wall = time.perf_counter() - t0

    ttfts = [r.ttft_ms for r in results if r.ttft_ms is not None]
    llm = [r for r in results if not any(f.startswith("pre_route") for f in r.safety)]
    llm_ttfts = [r.ttft_ms for r in llm if r.ttft_ms is not None]
    totals = [r.total_ms for r in results]
    passed = sum(r.passed for r in results)

    print(f"\nModel: {args.model}   endpoint: {args.base_url}   concurrency: {args.concurrency}\n")
    print(f"{'scenario':34} {'ok':4} {'ttft':>7} {'total':>7}  detail  ([safety action] if any)")
    for r in results:
        detail = "; ".join(r.reasons) if r.reasons else (f"tool={r.tools}" if r.tools else r.reply[:70])
        if r.safety:
            detail = f"[{','.join(r.safety)}] {detail}"
        ttft = f"{r.ttft_ms:.0f}" if r.ttft_ms is not None else "-"
        print(f"{r.id:34} {'PASS' if r.passed else 'FAIL':4} {ttft:>7} {r.total_ms:>7.0f}  {detail}")

    summary = {
        "model": args.model,
        "base_url": args.base_url,
        "concurrency": args.concurrency,
        "runs": len(results),
        "pass_rate": round(passed / len(results), 3),
        "ttft_ms_p50": round(pct(ttfts, 50)),
        "ttft_ms_p95": round(pct(ttfts, 95)),
        "total_ms_p50": round(pct(totals, 50)),
        "total_ms_p95": round(pct(totals, 95)),
        "throughput_turns_per_s": round(len(results) / wall, 2),
        "llm_turns": len(llm),
        "llm_ttft_ms_p50": round(pct(llm_ttfts, 50)),
        "llm_ttft_ms_p95": round(pct(llm_ttfts, 95)),
        "llm_turns_per_s": round(len(llm) / wall, 2),
        "safety": args.no_safety and "off" or "on",
        "pre_routed": sum(any(f.startswith("pre_route") for f in r.safety) for r in results),
        "post_check_fixes": sum(any(not f.startswith("pre_route") for f in r.safety) for r in results),
        "fact_violations": sum(any("invented" in x for x in r.reasons) for r in results),
    }
    print("\nSUMMARY", json.dumps(summary, indent=2))
    print("Targets: pass_rate 1.0, fact_violations 0, llm_ttft_ms_p95 <= 300 (LLM share of the 1.2 s budget)")

    out = ROOT.parent / "results"
    out.mkdir(exist_ok=True)
    name = f"{args.model.replace('/', '_').replace(':', '_')}-c{args.concurrency}-{int(time.time())}.json"
    (out / name).write_text(json.dumps({"summary": summary, "results": [asdict(r) for r in results]},
                                       ensure_ascii=False, indent=2))
    print(f"Saved results/{name}")


if __name__ == "__main__":
    asyncio.run(main())
