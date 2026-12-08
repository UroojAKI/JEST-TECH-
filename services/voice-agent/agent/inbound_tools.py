"""Actions the LLM may take when a customer calls the helpline.

Every action is carried out by the CRM (agent/inbound.py), bound to the verified
caller: the LLM never chooses whose account is changed.
"""
from __future__ import annotations


def _tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": properties, "required": required}}}


BOOK_APPOINTMENT = _tool(
    "book_appointment",
    "Book a phone call or office visit with the customer's advisor. Use as soon as the customer has said "
    "the purpose, phone or office visit, and a day and time within office hours. The system checks if the "
    "time is free and tells you; never decide yourself that a time is free or taken.",
    {"when": {"type": "string", "description": "Date and time as YYYY-MM-DDTHH:MM, e.g. 2026-12-09T11:00"},
     "mode": {"type": "string", "enum": ["PHONE", "OFFICE_VISIT"]},
     "purpose": {"type": "string", "description": "Why, in a few English words"}},
    ["when", "mode", "purpose"])

REGISTER_COMPLAINT = _tool(
    "register_complaint",
    "Register a complaint, once per call, only after the customer has explained what went wrong (what "
    "happened, and with which policy or claim). If they only said they want to complain, first ask what happened.",
    {"summary": {"type": "string", "description": "One English sentence: what went wrong"},
     "category": {"type": "string", "enum": ["SERVICE", "CLAIM", "POLICY", "PAYMENT", "OTHER"]}},
    ["summary", "category"])

SCHEDULE_CALLBACK = _tool(
    "schedule_callback",
    "Arrange for the advisor to call the customer back, when the customer asks for a call back.",
    {"when": {"type": "string", "description": "When, in the customer's own words, e.g. 'tomorrow evening'"}},
    ["when"])

TRANSFER_TO_AGENT = _tool(
    "transfer_to_agent",
    "Connect the customer to a human advisor now: only when they ask for a person, want to make a NEW claim, "
    "or ask whether something is covered. NOT for questions about when or how much a claim will pay, and NOT "
    "because they are unhappy (take a complaint). For a question you cannot answer from CUSTOMER DATA or "
    "APPROVED ANSWERS, offer a call back instead.",
    {"reason": {"type": "string"}}, ["reason"])

RECORD_OPT_OUT = _tool(
    "record_opt_out",
    "The customer does not want promotional calls any more.", {}, [])

END_CALL = _tool(
    "end_call",
    "The customer has nothing more to ask, or says goodbye.", {}, [])

# Before the caller is verified (or when their number is not in our records), no
# action may touch an account: only general answers, a call back, a person, or goodbye.
UNVERIFIED_TOOLS = [SCHEDULE_CALLBACK, TRANSFER_TO_AGENT, END_CALL]
VERIFIED_TOOLS = [BOOK_APPOINTMENT, REGISTER_COMPLAINT, SCHEDULE_CALLBACK, TRANSFER_TO_AGENT,
                  RECORD_OPT_OUT, END_CALL]
INBOUND_TOOL_NAMES = {t["function"]["name"] for t in VERIFIED_TOOLS} | {"answer_faq"}
