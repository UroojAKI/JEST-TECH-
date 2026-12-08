from agent.crm_client import sign


def test_signature_matches_the_crm_implementation():
    # Reference value computed with the CRM's Node implementation (voice-signature.ts).
    got = sign("k" * 32, "1793850000000", "post", "/api/v1/voice/internal/calls/0b9f/events",
               '{"type":"CALL_ANSWERED"}')
    assert got == "e0363a4e11a6d6d8356510883cc017783057a3cb27769c6a553ea763635eab49"


def test_inbound_client_talks_to_the_helpline_endpoints():
    """A whole helpline call through the real client, against a fake CRM over HTTP."""
    import asyncio
    import json

    import httpx

    from agent.crm_client import CrmInboundClient, sign
    from agent.inbound import InboundSession
    from tests.test_session import ScriptedLlm, tool

    secret = "s" * 32
    seen: list[tuple[str, str, dict]] = []
    replies = {
        ("POST", "/api/v1/voice/internal/inbound/calls"): {
            "call_id": "c-1", "broker": "Jest Insurance Brokers", "found": True,
            "verification": {"method": "YEAR_OF_BIRTH", "attempts_left": 2},
            "today": "Monday 7 December 2026 (2026-12-07)"},
        ("POST", "/api/v1/voice/internal/inbound/calls/c-1/verify"): {"verified": True, "attemptsLeft": 1},
        ("GET", "/api/v1/voice/internal/inbound/calls/c-1/context"): {
            "customer": {"name": "Ravi", "advisor": "Meena"}, "policies": [], "claims": []},
        ("POST", "/api/v1/voice/internal/inbound/calls/c-1/complaints"): {
            "ok": True, "reference": "000482", "response_hours": 24},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.content.decode()
        assert request.headers["x-voice-signature"] == sign(
            secret, request.headers["x-voice-timestamp"], request.method, request.url.path, body)
        seen.append((request.method, request.url.path, json.loads(body) if body else {}))
        return httpx.Response(200, json={"data": replies.get((request.method, request.url.path), {"ok": True})})

    crm = CrmInboundClient("http://crm.test", secret)
    crm._http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    llm = ScriptedLlm(tool("register_complaint", summary="Claim paid short with no reason", category="claims"),
                      tool("end_call"))
    s = InboundSession(crm, llm, caller="+919876500002", language="en", clock=iter(range(100)).__next__)

    async def call():
        await s.start()
        await s.handle("I want to complain about my claim, it was paid short and nobody told me why")
        r = await s.handle("1985")
        assert "0 0 0 4 8 2" in r.text
        await s.handle("No, that's all")
        await crm.aclose()

    asyncio.run(call())
    paths = [(m, p.removeprefix("/api/v1/voice/internal/inbound/calls")) for m, p, _ in seen]
    assert paths == [("POST", ""), ("POST", "/c-1/events"), ("POST", "/c-1/verify"), ("GET", "/c-1/context"),
                     ("POST", "/c-1/events"), ("POST", "/c-1/complaints"), ("POST", "/c-1/events")]
    assert seen[0][2] == {"callerPhone": "+919876500002", "language": "en"}
    assert seen[2][2] == {"yearOfBirth": "1985"}
    assert seen[5][2] == {"summary": "Claim paid short with no reason", "category": "OTHER"}   # "claims" is not a category
    end = seen[-1][2]
    assert end["type"] == "CALL_ENDED" and end["outcome"] == "COMPLAINT_REGISTERED" and end["direction"] == "INBOUND"
    assert set(end) <= {"type", "direction", "outcome", "verified", "durationSeconds", "modelVersion", "reason",
                        "actions", "turns"}                     # the CRM refuses unknown fields
    assert all(set(a) <= {"type", "when", "mode", "reference"} for a in end["actions"])
