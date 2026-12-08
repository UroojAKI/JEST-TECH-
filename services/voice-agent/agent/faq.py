"""Approved answers (FAQ) the bot speaks word for word.

The LLM picks an answer by id (action answer_faq); the session speaks the stored text.
Source, in order:
  1. context["faq"] from the CRM (voice_script_versions.content.faq): the company's own
     approved list, already approved when it reaches the bot.
  2. agent/faq.yaml: the default list. Entries with approved: false are drafts and are
     used only when drafts are allowed (VOICE_FAQ_ALLOW_DRAFT=1, local testing).
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

DEFAULT_PATH = Path(__file__).with_name("faq.yaml")
_ID_RX = re.compile(r"^[a-z][a-z0-9_]{1,63}$")
_MAX_ENTRIES = 40
_MAX_ANSWER_CHARS = 600


@dataclass(frozen=True)
class FaqEntry:
    id: str
    applies_to: str
    when: str
    answers: dict
    approved: bool


def drafts_allowed() -> bool:
    return os.environ.get("VOICE_FAQ_ALLOW_DRAFT") == "1"


def _parse(items, *, approved_by_source: bool) -> list[FaqEntry]:
    entries: list[FaqEntry] = []
    if not isinstance(items, list):
        return entries
    for item in items[:_MAX_ENTRIES]:
        if not isinstance(item, dict) or not _ID_RX.match(str(item.get("id", ""))):
            continue
        answers = item.get("answers")
        if not isinstance(answers, dict):
            continue
        answers = {str(k): str(v).strip() for k, v in answers.items()
                   if isinstance(v, str) and v.strip() and len(v) <= _MAX_ANSWER_CHARS}
        entries.append(FaqEntry(
            id=item["id"],
            applies_to=str(item.get("applies_to") or "ALL").upper(),
            when=str(item.get("when") or "")[:300],
            answers=answers,
            approved=approved_by_source or item.get("approved") is True,
        ))
    return entries


@lru_cache(maxsize=1)
def load_default() -> tuple[FaqEntry, ...]:
    return tuple(_parse(yaml.safe_load(DEFAULT_PATH.read_text(encoding="utf-8")), approved_by_source=False))


def line_of_business(context: dict) -> str | None:
    policy = context.get("policy") if isinstance(context.get("policy"), dict) else context
    lob = policy.get("line_of_business")
    return str(lob).upper() if lob else None


def for_call(context: dict, language: str, allow_draft: bool | None = None) -> dict[str, FaqEntry]:
    """The answers usable on this call: right line of business, approved, written in the call's language."""
    if allow_draft is None:
        allow_draft = drafts_allowed()
    crm_list = context.get("faq")
    entries = _parse(crm_list, approved_by_source=True) if crm_list else list(load_default())
    lob = line_of_business(context)
    return {
        e.id: e for e in entries
        if (e.approved or allow_draft)
        and (e.applies_to == "ALL" or e.applies_to == lob)
        and e.answers.get(language)
    }


def faq_tool(faq: dict[str, FaqEntry]) -> dict:
    return {
        "type": "function",
        "function": {
            "name": "answer_faq",
            "description": "Speak one of the APPROVED ANSWERS, word for word, when it answers the customer's question.",
            "parameters": {
                "type": "object",
                "properties": {"id": {"type": "string", "enum": sorted(faq)}},
                "required": ["id"],
            },
        },
    }


def prompt_section(faq: dict[str, FaqEntry]) -> str:
    if not faq:
        return ""
    rows = "\n".join(f"  {e.id}: {e.when}" for e in faq.values())
    return (
        "- APPROVED ANSWERS: if the customer's question matches one of these, call answer_faq with its id "
        "instead of answering yourself. The approved text is spoken word for word.\n" + rows
    )
