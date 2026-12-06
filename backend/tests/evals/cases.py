"""Load next_action_cases.jsonl and turn a case into a /next-action request body."""
from __future__ import annotations

import copy
import json
from pathlib import Path

from tests.v2_payloads import BUYER, ITEM

CASES_FILE = Path(__file__).with_name("next_action_cases.jsonl")
CONV = "aaaaaaaa-0000-4000-8000-0000000000ee"


def load_cases() -> list[dict]:
    return [json.loads(line) for line in CASES_FILE.read_text().splitlines() if line.strip()]


def _msg(i: int, role: str, text: str = "", offer: float | None = None) -> dict:
    m = {
        "id": f"e{i}",
        "conversationId": CONV,
        "senderId": BUYER["id"] if role == "buyer" else "1000001",
        "role": role,
        "kind": "offer" if offer is not None else "text",
        "text": text,
        "createdAt": f"2026-12-01T10:{i:02d}:00Z",
    }
    if offer is not None:
        m["offer"] = {"price": offer, "currency": "GBP"}
    return m


def request_for(case: dict) -> dict:
    ctx = case.get("context") or {}
    msgs = []
    for role, value in ctx.get("history", []):
        if role == "seller_offer":
            msgs.append(_msg(len(msgs), "seller", "", offer=value))
        else:
            msgs.append(_msg(len(msgs), role, value))
    msgs.append(_msg(len(msgs), "buyer", case["message"]))
    body = {
        "item": {**copy.deepcopy(ITEM), **ctx.get("item", {})},
        "buyer": copy.deepcopy(BUYER),
        "messages": msgs,
        "facts": ctx.get("facts", []),
        "seller": {"floor_pct": 80, "persona": "Friendly student clearing out her wardrobe."},
        "transaction_id": ctx.get("transaction_id", "5000001"),
    }
    if "bundle_tiers" in ctx:
        body["seller"]["bundle_tiers"] = ctx["bundle_tiers"]
    if "open_offer" in ctx:
        body["open_offer"] = ctx["open_offer"]
    return body
