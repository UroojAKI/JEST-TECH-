"""Which conversation a new call gets: shared by the web test page and the phone line.

    session, crm, who = new_session(llm, inbound=True, lang="hi", caller="+919876500001",
                                    sample="motor", call_id="...", real_crm=False)
    ...
    await crm.aclose()                  # when the call is over

  inbound   a customer called the helpline: InboundSession, with the fake helpline CRM
            (agent/fake_inbound_crm.py) or the real one at CRM_BASE_URL.
  outbound  the bot called a customer about renewal: CallSession. The real CRM is used only
            with real_crm and the CRM's voice call id; otherwise the fake CRM's sample customer.
"""
from __future__ import annotations

import asyncio
import os

from agent.crm_client import CrmInboundClient, CrmVoiceClient
from agent.fake_crm import FakeCrm
from agent.fake_inbound_crm import FakeInboundCrm
from agent.inbound import InboundSession
from agent.session import CallSession


def new_session(llm, *, inbound: bool, lang: str, caller: str, sample: str, call_id: str,
                real_crm: bool, crm_call_id: str | None = None):
    """Returns (session, crm, description). The caller closes crm when the call is over."""
    if inbound:
        crm = (CrmInboundClient(os.environ["CRM_BASE_URL"], os.environ["VOICE_SERVICE_SECRET"])
               if real_crm else FakeInboundCrm(caller))
        session = InboundSession(crm, llm, caller=caller, language=lang, faq_allow_draft=True)
        return session, crm, f"inbound from {caller} ({'real' if real_crm else 'fake'} CRM)"
    if real_crm and crm_call_id:
        crm = CrmVoiceClient(os.environ["CRM_BASE_URL"], os.environ["VOICE_SERVICE_SECRET"])
        return CallSession(crm_call_id, crm, llm), crm, f"outbound, CRM voice call {crm_call_id}"
    crm = FakeCrm(sample, lang, call_id)
    return CallSession(call_id, crm, llm), crm, f"outbound, {sample} sample (fake CRM)"


_tidying: set[asyncio.Task] = set()     # end-of-call work that outlives a cancelled handler: kept from GC


async def shielded(coro) -> None:
    """Runs coro to the end even if the caller is cancelled."""
    task = asyncio.ensure_future(coro)
    _tidying.add(task)
    task.add_done_callback(_tidying.discard)
    await asyncio.shield(task)
