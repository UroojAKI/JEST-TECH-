"""In-memory stand-in for the CRM's voice API, for local testing without a database.

Behaves like apps/api/src/modules/voice/call-context.service.ts:
  - policy facts are only returned after verification
  - 2 identity attempts, then VERIFICATION_FAILED
Sample answers: motor -> vehicle last 4 "7712", health -> year of birth "1985".
"""
from __future__ import annotations

import copy

MAX_VERIFY_ATTEMPTS = 2

SAMPLES = {
    "motor": {
        "secret": {"vehicle_last4": "7712"},
        "base": {
            "campaign_type": "RENEWAL",
            "broker": "Jest Insurance Brokers",
            "customer_first_name": "Priya",
            "verification": {"method": "VEHICLE_LAST4"},
        },
        "policy": {
            "policy": {
                "insurer": "ICICI Lombard",
                "line_of_business": "MOTOR",
                "product": "Private Car Package Policy",
                "policy_number_last4": "0193",
                "vehicle_reg_last4": "7712",
                "expiry_date": "2026-12-18",
                "renewal_premium_inr": None,
            },
            "approved_benefits": ["Zero depreciation add-on", "Roadside assistance", "Engine protect"],
        },
    },
    "health": {
        "secret": {"year_of_birth": "1985"},
        "base": {
            "campaign_type": "RENEWAL",
            "broker": "Jest Insurance Brokers",
            "customer_first_name": "Ravi",
            "verification": {"method": "YEAR_OF_BIRTH"},
        },
        "policy": {
            "policy": {
                "insurer": "Star Health",
                "line_of_business": "HEALTH",
                "product": "Family Health Optima",
                "policy_number_last4": "4821",
                "vehicle_reg_last4": None,
                "expiry_date": "2026-12-30",
                "renewal_premium_inr": None,
            },
            "approved_benefits": ["Cashless treatment at network hospitals", "Annual free health check-up"],
        },
    },
}


class FakeCrm:
    def __init__(self, sample: str = "motor", language: str = "en", call_id: str = "local-test-call"):
        self.sample = SAMPLES[sample]
        self.language = language
        self.call_id = call_id
        self.verified = False
        self.attempts = 0
        self.events: list[dict] = []

    async def get_context(self, call_id: str) -> dict:
        ctx = copy.deepcopy(self.sample["base"])
        ctx.update(call_id=call_id, language=self.language, script_version=None)
        ctx["verification"].update(verified=self.verified,
                                   attempts_left=max(0, MAX_VERIFY_ATTEMPTS - self.attempts))
        if self.verified:
            ctx.update(copy.deepcopy(self.sample["policy"]))
        return ctx

    async def verify(self, call_id: str, *, year_of_birth: str | None = None,
                     vehicle_last4: str | None = None) -> dict:
        if self.verified:
            return {"verified": True, "attemptsLeft": MAX_VERIFY_ATTEMPTS - self.attempts}
        if self.attempts >= MAX_VERIFY_ATTEMPTS:
            return {"verified": False, "attemptsLeft": 0}
        given = {"year_of_birth": year_of_birth, "vehicle_last4": vehicle_last4}
        self.attempts += 1
        self.verified = any(given.get(k) == v for k, v in self.sample["secret"].items())
        return {"verified": self.verified, "attemptsLeft": max(0, MAX_VERIFY_ATTEMPTS - self.attempts)}

    async def send_event(self, call_id: str, event: dict) -> dict:
        self.events.append(event)
        return {"ok": True}

    async def aclose(self) -> None:
        pass
