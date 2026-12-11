import json

from agent.llm import parse_json_reply
from agent.prompt import build_system_prompt
from agent.tools import TOOLS


def test_text_reply():
    assert parse_json_reply('{"action": null, "say": "Hello Priya"}') == ("Hello Priya", [])


def test_action_reply():
    text, calls = parse_json_reply('{"action": {"name": "request_payment_link", "args": {"channel": "SMS"}}, "say": ""}')
    assert text == "" and calls[0]["name"] == "request_payment_link"
    assert json.loads(calls[0]["arguments"]) == {"channel": "SMS"}


def test_code_fence_is_accepted():
    assert parse_json_reply('```json\n{"action": null, "say": "வணக்கம்"}\n```') == ("வணக்கம்", [])


def test_missing_args_become_empty():
    _, calls = parse_json_reply('{"action": {"name": "record_opt_out"}, "say": ""}')
    assert calls == [{"name": "record_opt_out", "arguments": "{}"}]


def test_malformed_replies_are_rejected():
    # Rejected replies become an LLM error in the session: never spoken.
    for raw in ['{"say": "hi"', "Sure, I'll send the link", "[1, 2]", '{"action": 5, "say": "x"}']:
        assert parse_json_reply(raw) is None, raw


def test_json_prompt_lists_every_action_and_no_native_rule():
    prompt = build_system_prompt({"broker": "X"}, "ta", tool_mode="json")
    assert all(t["function"]["name"] in prompt for t in TOOLS)
    assert "answer_faq" not in prompt          # offered only when the call has approved FAQ answers
    assert "OUTPUT FORMAT" in prompt and "tool-calling mechanism" not in prompt
    assert "OUTPUT FORMAT" not in build_system_prompt({"broker": "X"}, "ta")


def test_unknown_premium_and_dates_are_made_speakable():
    from agent.prompt import PREMIUM_UNKNOWN, llm_context
    facts, unknown = llm_context({"call_id": "x", "policy": {"expiry_date": "2026-12-18", "renewal_premium_inr": None}})
    assert unknown and facts["policy"]["renewal_premium_inr"] == PREMIUM_UNKNOWN
    assert facts["policy"]["expiry_date"] == "18 December 2026" and "call_id" not in facts
    facts, unknown = llm_context({"renewal_premium_inr": "12,980", "expiry_date": "2026-11-18"})
    assert not unknown and facts["renewal_premium_inr"] == "12,980"
