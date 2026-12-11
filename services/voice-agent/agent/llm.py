"""Client for any OpenAI-compatible chat endpoint: Ollama (dev) or vLLM (prod).

Two ways for the model to take an action:
  native  the API's tool calling (Qwen 2.5).
  json    the model replies {"action": ..., "say": ...} (Gemma 3, which has no
          tool calling on Ollama). Converted here into the same TurnResult, so the
          session and the safety layer work the same way for both.

Shared by the benchmark and the live call session.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field

import httpx

from agent.tools import TOOLS


@dataclass
class TurnResult:
    ttft_ms: float | None = None
    total_ms: float = 0.0
    text: str = ""
    tool_calls: list[dict] = field(default_factory=list)
    error: str | None = None
    safety: list[str] = field(default_factory=list)


TOOL_MODES = ("native", "json")


async def chat_stream(client: httpx.AsyncClient, base_url: str, model: str, messages: list[dict],
                      max_tokens: int, use_tools: bool, json_output: bool = False,
                      tools: list[dict] | None = None) -> TurnResult:
    body = {
        "model": model,
        "messages": messages,
        "stream": True,
        "temperature": 0.2,
        "max_tokens": max_tokens,
    }
    if use_tools:
        body["tools"] = tools or TOOLS
    if json_output:
        body["response_format"] = {"type": "json_object"}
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
    except (httpx.HTTPError, ValueError) as e:
        res.error = f"{type(e).__name__}: {e}"
    res.total_ms = (time.perf_counter() - t0) * 1000
    res.tool_calls = list(tool_acc.values())
    return res


def parse_json_reply(raw: str) -> tuple[str, list[dict]] | None:
    """{"action": null | {"name", "args"}, "say": "..."} -> (text, tool_calls). None if malformed."""
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.strip("`").removeprefix("json").strip()
    try:
        obj = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(obj, dict):
        return None
    say = obj.get("say")
    say = say.strip() if isinstance(say, str) else ""
    action = obj.get("action")
    if isinstance(action, dict) and isinstance(action.get("name"), str) and action["name"].strip():
        args = action.get("args") if isinstance(action.get("args"), dict) else {}
        return say, [{"name": action["name"].strip(), "arguments": json.dumps(args, ensure_ascii=False)}]
    if action not in (None, "", "null", "none") and not isinstance(action, dict):
        return None
    return say, []


async def chat(client: httpx.AsyncClient, base_url: str, model: str, messages: list[dict],
               max_tokens: int, tool_mode: str = "native", tools: list[dict] | None = None) -> TurnResult:
    if tool_mode == "native":
        return await chat_stream(client, base_url, model, messages, max_tokens, use_tools=True, tools=tools)
    res = await chat_stream(client, base_url, model, messages, max_tokens, use_tools=False, json_output=True)
    if res.error:
        return res
    parsed = parse_json_reply(res.text)
    if parsed is None:
        # Never speak raw or broken JSON: treat it like a failed model call.
        res.error = f"bad_json: {res.text[:120]!r}"
        res.text = ""
        return res
    res.text, res.tool_calls = parsed
    return res


class LlmClient:
    """One shared HTTP connection pool for all calls on this worker."""

    def __init__(self, base_url: str, model: str, *, tool_mode: str = "native", timeout: float = 10.0,
                 max_tokens: int = 300):
        if tool_mode not in TOOL_MODES:
            raise ValueError(f"tool_mode must be one of {TOOL_MODES}")
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.tool_mode = tool_mode
        self.max_tokens = max_tokens
        self._http = httpx.AsyncClient(timeout=timeout)

    async def reply(self, messages: list[dict], tools: list[dict] | None = None) -> TurnResult:
        return await chat(self._http, self.base_url, self.model, messages, self.max_tokens, self.tool_mode, tools)

    async def aclose(self) -> None:
        await self._http.aclose()
