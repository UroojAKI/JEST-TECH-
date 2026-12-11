"""A stand-in for the CRM's helpline API, for local tests and the web test page.

Sample callers (phone number -> customer):
  +919876500001  Priya  car policy, a claim under assessment       identity: vehicle digits 7712
  +919876500002  Ravi   health policy + lapsed two-wheeler policy,  identity: birth year 1985
                        a settled health claim
  anything else  not in our records

The real CRM will answer the same calls (see agent/inbound.py, InboundCrm). Status codes
are turned into plain words here, as the CRM will do, so the bot reads them out as they are.
"""
from __future__ import annotations

import copy
import itertools
from datetime import datetime, timedelta

MAX_VERIFY_ATTEMPTS = 3
BROKER = "Jest Insurance Brokers"
OPEN_DAYS = range(0, 6)                  # Monday..Saturday
OPEN_FROM, OPEN_UNTIL = 10, 18           # 10 AM to 6 PM; last slot 5:30 PM
COMPLAINT_REPLY_HOURS = 24

CLAIM_STATUS_TEXT = {
    "REPORTED": "Reported, waiting for the insurer to register it",
    "REGISTERED": "Registered with the insurer",
    "SURVEYOR_ASSIGNED": "A surveyor has been assigned",
    "UNDER_ASSESSMENT": "Under assessment by the insurer",
    "APPROVED": "Approved, payment is being processed",
    "REJECTED": "Rejected by the insurer",
    "PAYMENT_PENDING": "Approved, payment is pending",
    "SETTLED": "Settled, the amount has been paid",
    "CLOSED": "Closed",
}
POLICY_STATUS_TEXT = {
    "ACTIVE": "Active", "ISSUED": "Issued", "LAPSED": "Lapsed (expired and not renewed)",
    "RENEWED": "Renewed", "CANCELLED": "Cancelled", "PENDING_RENEWAL": "Due for renewal", "DRAFT": "Not issued yet",
}

CALLERS = {
    "+919876500001": {
        "name": "Priya", "verification": {"method": "VEHICLE_LAST4", "answer": "7712"},
        "advisor": "Anil",
        "policies": [{
            "policy_ending": "0193", "product": "Private Car Package Policy", "insurer": "ICICI Lombard",
            "line_of_business": "MOTOR", "vehicle": "Hyundai i20, KA 01 AB 7712", "status": "ACTIVE",
            "expiry_date": "2026-12-18", "premium_inr": "8,450", "payment_status": "Paid",
        }],
        "claims": [{
            "claim_ending": "4821", "policy_ending": "0193", "status": "UNDER_ASSESSMENT",
            "about": "Rear bumper damage", "reported_on": "2026-11-20", "claimed_inr": "42,000",
            "approved_inr": None,
            "latest_update": "The surveyor inspected the car on 24 November 2026. The insurer is reviewing the repair estimate.",
        }],
    },
    "+919876500002": {
        "name": "Ravi", "verification": {"method": "YEAR_OF_BIRTH", "answer": "1985"},
        "advisor": "Meena",
        "policies": [
            {"policy_ending": "5530", "product": "Family Health Optima", "insurer": "Star Health",
             "line_of_business": "HEALTH", "members": "Ravi, Kavya, Arjun", "sum_insured_inr": "5,00,000",
             "status": "ACTIVE", "expiry_date": "2026-12-30", "premium_inr": "18,200", "payment_status": "Paid"},
            {"policy_ending": "2209", "product": "Two Wheeler Package Policy", "insurer": "Bajaj Allianz",
             "line_of_business": "MOTOR", "vehicle": "Honda Activa, KA 05 HJ 3391", "status": "LAPSED",
             "expiry_date": "2026-10-15", "premium_inr": "1,240", "payment_status": "Not paid"},
        ],
        "claims": [{
            "claim_ending": "7310", "policy_ending": "5530", "status": "SETTLED",
            "about": "Hospital stay for Kavya", "reported_on": "2026-11-02", "claimed_inr": "60,000",
            "approved_inr": "56,000", "latest_update": "56,000 was paid to the bank account ending 4417 on 2 December 2026.",
        }],
    },
}


def _iso_day(d: datetime) -> str:
    return f"{d.strftime('%A')} {d.day} {d.strftime('%B %Y')} ({d.strftime('%Y-%m-%d')})"


class FakeInboundCrm:
    def __init__(self, caller: str, *, now: datetime | None = None):
        self.caller = caller
        self.customer = copy.deepcopy(CALLERS.get(caller))
        self.now = now or datetime.now().replace(second=0, microsecond=0)
        self.attempts = 0
        self.verified = False
        self.events: list[dict] = []
        self.actions: list[dict] = []          # appointments, complaints, call backs, opt-outs
        self.booked: set[datetime] = {self._first_slot() + timedelta(hours=1)}   # one slot already taken
        self._ref = itertools.count(482173)

    # ------------------------------------------------------------------ the call

    async def lookup_caller(self, phone: str, language: str) -> dict:
        """Who is calling? Nothing personal is returned until the caller is verified."""
        ctx = {"call_id": f"in-{phone[-4:]}", "broker": BROKER, "language": language, **self._calendar()}
        if not self.customer:
            return {**ctx, "found": False}
        method = self.customer["verification"]["method"]
        return {**ctx, "found": True,
                "verification": {"method": method, "attempts_left": MAX_VERIFY_ATTEMPTS - self.attempts}}

    async def verify(self, call_id: str, *, year_of_birth: str | None = None,
                     vehicle_last4: str | None = None) -> dict:
        if not self.customer:
            return {"verified": False, "attemptsLeft": 0}
        if self.verified:
            return {"verified": True, "attemptsLeft": MAX_VERIFY_ATTEMPTS - self.attempts}
        if self.attempts >= MAX_VERIFY_ATTEMPTS:
            return {"verified": False, "attemptsLeft": 0}
        self.attempts += 1
        given = year_of_birth if self.customer["verification"]["method"] == "YEAR_OF_BIRTH" else vehicle_last4
        self.verified = given == self.customer["verification"]["answer"]
        return {"verified": self.verified, "attemptsLeft": MAX_VERIFY_ATTEMPTS - self.attempts}

    async def get_customer_context(self, call_id: str) -> dict:
        if not self.verified:
            raise PermissionError("caller not verified")
        c = self.customer
        return {
            "call_id": call_id, "broker": BROKER, **self._calendar(),
            "customer": {"name": c["name"], "advisor": c["advisor"]},
            "policies": [{**p, "status": POLICY_STATUS_TEXT[p["status"]]} for p in c["policies"]],
            "claims": [{**cl, "status": CLAIM_STATUS_TEXT[cl["status"]]} for cl in c["claims"]],
        }

    # ------------------------------------------------------------------ actions

    async def book_appointment(self, call_id: str, *, when: str, mode: str, purpose: str) -> dict:
        try:
            slot = datetime.fromisoformat(when)
        except (TypeError, ValueError):
            return {"ok": False, "reason": "That is not a valid date and time.", "suggestions": self._suggest()}
        problem = self._slot_problem(slot)
        if problem:
            return {"ok": False, "reason": problem, "suggestions": self._suggest(after=slot)}
        self.booked.add(slot)
        ref = str(next(self._ref))
        self.actions.append({"type": "APPOINTMENT", "when": slot.isoformat(), "mode": mode, "purpose": purpose,
                             "reference": ref})
        return {"ok": True, "when": slot.isoformat(), "mode": mode, "reference": ref}

    async def register_complaint(self, call_id: str, *, summary: str, category: str) -> dict:
        ref = str(next(self._ref))
        self.actions.append({"type": "COMPLAINT", "summary": summary, "category": category, "reference": ref})
        return {"ok": True, "reference": ref, "response_hours": COMPLAINT_REPLY_HOURS}

    async def schedule_callback(self, call_id: str, *, when: str) -> dict:
        self.actions.append({"type": "CALLBACK", "when": when, "phone": self.caller})
        return {"ok": True}

    async def record_opt_out(self, call_id: str) -> dict:
        self.actions.append({"type": "OPT_OUT", "phone": self.caller})
        return {"ok": True}

    async def send_event(self, call_id: str, event: dict) -> dict:
        self.events.append(event)
        return {"ok": True}

    async def aclose(self) -> None:
        pass

    # ------------------------------------------------------------------ calendar

    def _calendar(self) -> dict:
        days, d = [], self.now
        free_today = [t for t in self._suggest() if t.startswith(self.now.strftime("%Y-%m-%d"))]
        if free_today:
            days.append(f"{_iso_day(d)} - today, from {free_today[0][11:]}")
        while len(days) < 10:
            d += timedelta(days=1)
            if d.weekday() in OPEN_DAYS:
                days.append(_iso_day(d))
        times = [f"{h}:{m:02d}" for h in range(OPEN_FROM, OPEN_UNTIL) for m in (0, 30)]
        return {"today": _iso_day(self.now), "tomorrow": _iso_day(self.now + timedelta(days=1)),
                "appointments": {"office_hours": "Monday to Saturday, 10 AM to 6 PM",
                                 "bookable_days": days, "times": ", ".join(times)}}

    def _slot_problem(self, slot: datetime) -> str | None:
        if slot <= self.now + timedelta(hours=1):
            return "That time has passed or is too soon."
        if slot > self.now + timedelta(days=30):
            return "Appointments can be booked up to 30 days ahead."
        if slot.weekday() not in OPEN_DAYS:
            return "The office is closed on Sundays."
        if not (OPEN_FROM <= slot.hour < OPEN_UNTIL) or slot.minute not in (0, 30):
            return "Appointments are between 10 AM and 6 PM, on the hour or half hour."
        if slot in self.booked:
            return "That time is already taken."
        return None

    def _first_slot(self) -> datetime:
        d = (self.now + timedelta(days=1)).replace(hour=OPEN_FROM, minute=0)
        while d.weekday() not in OPEN_DAYS:
            d += timedelta(days=1)
        return d

    def _suggest(self, after: datetime | None = None) -> list[str]:
        start = max(after or self.now, self.now + timedelta(hours=1))
        slot = start.replace(minute=0 if start.minute == 0 else 30, second=0, microsecond=0)
        out = []
        while len(out) < 3 and slot < self.now + timedelta(days=30):
            slot += timedelta(minutes=30)
            if not self._slot_problem(slot):
                out.append(slot.isoformat(timespec="minutes"))
        return out
