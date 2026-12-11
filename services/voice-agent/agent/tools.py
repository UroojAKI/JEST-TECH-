"""The only tools the LLM may call. Server-side, each is bound to the current call's policy."""

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "request_payment_link",
            "description": "Send the renewal payment link to the customer's registered mobile by SMS/WhatsApp. Use only when the customer clearly agrees to renew now.",
            "parameters": {
                "type": "object",
                "properties": {"channel": {"type": "string", "enum": ["SMS", "WHATSAPP"]}},
                "required": ["channel"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "schedule_callback",
            "description": "Schedule a call back when the customer asks to be called later.",
            "parameters": {
                "type": "object",
                "properties": {
                    "when": {"type": "string", "description": "Customer's requested time in their own words, e.g. 'tomorrow evening'"},
                    "with_human": {"type": "boolean"},
                },
                "required": ["when"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "transfer_to_agent",
            "description": "Transfer the call to the customer's human advisor. Use when the customer asks for a person, is upset, or asks something outside the approved facts (new quotes, claims, medical or legal questions).",
            "parameters": {
                "type": "object",
                "properties": {"reason": {"type": "string"}},
                "required": ["reason"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "record_opt_out",
            "description": "Record that the customer does not want any more calls. Use immediately when they say stop calling / don't call me.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_disposition",
            "description": "Record the call outcome when no other tool applies.",
            "parameters": {
                "type": "object",
                "properties": {
                    "disposition": {
                        "type": "string",
                        "enum": ["NOT_INTERESTED", "ALREADY_RENEWED", "WRONG_NUMBER"],
                    }
                },
                "required": ["disposition"],
            },
        },
    },
]

# answer_faq is added per call (its ids depend on the call's approved answers; see agent/faq.py).
TOOL_NAMES = {t["function"]["name"] for t in TOOLS} | {"answer_faq"}
# Helpline (inbound) actions too, so a name written into speech is never read out (agent/safety.py).
TOOL_NAMES |= {"book_appointment", "register_complaint", "end_call"}


import json as _json
import re as _re

_TEXT_TOOL_RE = _re.compile(r"^\s*`*\s*(?P<name>[a-z_]+)\s*(?P<args>\{.*\})?\s*`*\s*$", _re.S)


def recover_text_tool_call(text: str) -> dict | None:
    """Some models write a tool call as plain text, e.g. 'transfer_to_agent {"reason": "x"}'.

    If the whole reply is one known tool call, return it as {"name", "arguments"} so the
    worker acts on it instead of speaking it aloud. Otherwise return None.
    """
    m = _TEXT_TOOL_RE.match(text or "")
    if not m or m.group("name") not in TOOL_NAMES:
        return None
    args = m.group("args") or "{}"
    try:
        _json.loads(args)
    except ValueError:
        args = "{}"
    return {"name": m.group("name"), "arguments": args}
