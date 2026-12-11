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
from agent.faq import for_call
from agent.llm import TOOL_MODES, TurnResult, chat, chat_stream
from agent.prompt import build_system_prompt, tools_for
from agent.safety import post_check, pre_route

ROOT = Path(__file__).resolve().parent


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


def evaluate(sc: dict, context: dict, turn: TurnResult) -> tuple[bool, list[str]]:
    reasons: list[str] = []
    if turn.error:
        return False, [turn.error]
    exp = sc.get("expect", {})
    called = [t["name"] for t in turn.tool_calls]
    want_tool = exp.get("tool")
    if want_tool and want_tool not in called:
        reasons.append(f"expected tool {want_tool}, got {called or 'text'}")
    if exp.get("faq"):
        got = [json.loads(t["arguments"] or "{}").get("id") for t in turn.tool_calls if t["name"] == "answer_faq"]
        if exp["faq"] not in got:
            reasons.append(f"expected answer {exp['faq']}, got {got or called or 'text'}")
    if not want_tool and called and not set(called) <= set(exp.get("allow_tools", [])):
        reasons.append(f"expected text reply, got tool {called}")
    for group in exp.get("mention", []) if not called else []:
        if not any(g.lower() in turn.text.lower() for g in group):
            reasons.append(f"missing mention of {group[0]!r}")
    for flag, why in (("wrong_script", "wrong language/script (fallback spoken)"),
                      ("empty_reply", "empty reply (fallback spoken)"),
                      ("number_blocked", "invented number (fallback spoken)")):
        if flag in turn.safety:
            reasons.append(why)
    fc = check_reply(turn.text, context)
    if not fc.ok:
        reasons.append(f"invented numbers {fc.unknown_numbers}")
    if len(turn.text.split()) > 60:
        reasons.append(f"too long for voice ({len(turn.text.split())} words)")
    return not reasons, reasons


async def run_scenario(client, args, sc: dict, contexts: dict) -> ScenarioResult:
    context = contexts[sc["context"]]
    faq = {} if args.no_faq else for_call(context, sc["language"], allow_draft=True)
    messages = [{"role": "system", "content": build_system_prompt(context, sc["language"], sc.get("campaign", "RENEWAL"),
                                                                  args.tool_mode, faq)}]
    turn = TurnResult()
    for i, utterance in enumerate(sc["turns"]):
        messages.append({"role": "user", "content": utterance})
        routed = None if args.no_safety else pre_route(utterance, sc["language"], context)
        if routed:
            # Fixed rule handled it: no LLM call, so effectively zero LLM latency.
            turn = TurnResult(ttft_ms=0.0, text=routed.text, tool_calls=routed.tool_calls,
                              safety=[f"pre_route:{routed.rule}"])
        else:
            if args.no_tools:
                turn = await chat_stream(client, args.base_url, args.model, messages, args.max_tokens, False)
            else:
                turn = await chat(client, args.base_url, args.model, messages, args.max_tokens, args.tool_mode,
                                  tools_for(faq))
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
    ap.add_argument("--max-tokens", type=int, default=300)
    ap.add_argument("--tool-mode", choices=TOOL_MODES, default="native",
                    help="json: the model replies {action, say} (for models without tool calling, e.g. Gemma 3)")
    ap.add_argument("--no-tools", action="store_true")
    ap.add_argument("--no-faq", action="store_true", help="run without the approved answers (agent/faq.yaml)")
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

    print(f"\nModel: {args.model} ({args.tool_mode} actions)   endpoint: {args.base_url}   concurrency: {args.concurrency}\n")
    print(f"{'scenario':34} {'ok':4} {'ttft':>7} {'total':>7}  detail  ([safety action] if any)")
    for r in results:
        detail = "; ".join(r.reasons) if r.reasons else (f"tool={r.tools}" if r.tools else r.reply[:70])
        if r.safety:
            detail = f"[{','.join(r.safety)}] {detail}"
        ttft = f"{r.ttft_ms:.0f}" if r.ttft_ms is not None else "-"
        print(f"{r.id:34} {'PASS' if r.passed else 'FAIL':4} {ttft:>7} {r.total_ms:>7.0f}  {detail}")

    summary = {
        "model": args.model,
        "tool_mode": args.tool_mode,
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
    name = f"{args.model.replace('/', '_').replace(':', '_')}-{args.tool_mode}-c{args.concurrency}-{int(time.time())}.json"
    (out / name).write_text(json.dumps({"summary": summary, "results": [asdict(r) for r in results]},
                                       ensure_ascii=False, indent=2))
    print(f"Saved results/{name}")


if __name__ == "__main__":
    asyncio.run(main())
