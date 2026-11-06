from agent.crm_client import sign


def test_signature_matches_the_crm_implementation():
    # Reference value computed with the CRM's Node implementation (voice-signature.ts).
    got = sign("k" * 32, "1793850000000", "post", "/api/v1/voice/internal/calls/0b9f/events",
               '{"type":"CALL_ANSWERED"}')
    assert got == "e0363a4e11a6d6d8356510883cc017783057a3cb27769c6a553ea763635eab49"
