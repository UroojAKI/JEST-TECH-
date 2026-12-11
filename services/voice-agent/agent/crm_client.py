"""Signed client for the CRM's internal voice API (apps/api/src/modules/voice).

Every request carries:
  x-voice-timestamp: unix milliseconds
  x-voice-signature: hex HMAC-SHA256 of "<timestamp>.<METHOD>.<path>.<raw body>"
The CRM rejects unsigned, tampered or >5-minute-old requests.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import time
from urllib.parse import urlsplit

import httpx

API_PREFIX = "/api/v1/voice/internal/calls"


def sign(secret: str, timestamp: str, method: str, path: str, body: str) -> str:
    msg = f"{timestamp}.{method.upper()}.{path}.{body}".encode()
    return hmac.new(secret.encode(), msg, hashlib.sha256).hexdigest()


class CrmVoiceClient:
    def __init__(self, base_url: str, secret: str, timeout: float = 5.0):
        if len(secret) < 32:
            raise ValueError("VOICE_SERVICE_SECRET must be at least 32 characters")
        self._base = base_url.rstrip("/")
        self._secret = secret
        self._http = httpx.AsyncClient(timeout=timeout)

    async def _request(self, method: str, path: str, payload: dict | None = None) -> dict:
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False) if payload is not None else ""
        url = self._base + path
        ts = str(int(time.time() * 1000))
        headers = {
            "x-voice-timestamp": ts,
            "x-voice-signature": sign(self._secret, ts, method, urlsplit(url).path, body),
        }
        if payload is not None:
            headers["content-type"] = "application/json"
        r = await self._http.request(method, url, content=body.encode() if body else None, headers=headers)
        r.raise_for_status()
        data = r.json()
        # The CRM wraps responses as {"data": ...} via its response interceptor.
        return data.get("data", data) if isinstance(data, dict) else data

    async def get_context(self, call_id: str) -> dict:
        return await self._request("GET", f"{API_PREFIX}/{call_id}/context")

    async def verify(self, call_id: str, *, year_of_birth: str | None = None, vehicle_last4: str | None = None) -> dict:
        answer = {k: v for k, v in {"yearOfBirth": year_of_birth, "vehicleLast4": vehicle_last4}.items() if v}
        return await self._request("POST", f"{API_PREFIX}/{call_id}/verify", answer)

    async def send_event(self, call_id: str, event: dict) -> dict:
        return await self._request("POST", f"{API_PREFIX}/{call_id}/events", event)

    async def find_live_call(self, provider_call_id: str, phones: list[str]) -> dict | None:
        """The renewal call a phone stream belongs to: {"id", "language"}, or None if the CRM has none."""
        try:
            return await self._request("POST", f"{API_PREFIX}/lookup",
                                       {"providerCallId": provider_call_id, "phones": phones})
        except httpx.HTTPStatusError as e:
            if e.response.status_code == 404:
                return None
            raise

    async def aclose(self) -> None:
        await self._http.aclose()


INBOUND_PREFIX = "/api/v1/voice/internal/inbound/calls"


class CrmInboundClient(CrmVoiceClient):
    """The CRM side of the AI helpline (customers calling in): the real InboundCrm of agent/inbound.py.

    Same signing as renewal calls; endpoints in apps/api/src/modules/voice/inbound-voice.controller.ts.
    Account data and actions are refused by the CRM until it has verified the caller.
    """

    async def lookup_caller(self, phone: str, language: str) -> dict:
        return await self._request("POST", INBOUND_PREFIX, {"callerPhone": phone, "language": language})

    async def verify(self, call_id: str, *, year_of_birth: str | None = None, vehicle_last4: str | None = None) -> dict:
        answer = {k: v for k, v in {"yearOfBirth": year_of_birth, "vehicleLast4": vehicle_last4}.items() if v}
        return await self._request("POST", f"{INBOUND_PREFIX}/{call_id}/verify", answer)

    async def get_customer_context(self, call_id: str) -> dict:
        return await self._request("GET", f"{INBOUND_PREFIX}/{call_id}/context")

    async def book_appointment(self, call_id: str, *, when: str, mode: str, purpose: str) -> dict:
        return await self._request("POST", f"{INBOUND_PREFIX}/{call_id}/appointments",
                                   {"when": when, "mode": mode, "purpose": purpose})

    async def register_complaint(self, call_id: str, *, summary: str, category: str) -> dict:
        return await self._request("POST", f"{INBOUND_PREFIX}/{call_id}/complaints",
                                   {"summary": summary, "category": category})

    async def schedule_callback(self, call_id: str, *, when: str) -> dict:
        return await self._request("POST", f"{INBOUND_PREFIX}/{call_id}/callbacks", {"when": when} if when else {})

    async def record_opt_out(self, call_id: str) -> dict:
        return await self._request("POST", f"{INBOUND_PREFIX}/{call_id}/opt-out", {})

    async def send_event(self, call_id: str, event: dict) -> dict:
        return await self._request("POST", f"{INBOUND_PREFIX}/{call_id}/events", event)
