"""
Opt-in live eval of the next-action engine against the real models (H1-02).

    cd backend && TEST_ANTHROPIC_API_KEY=sk-... .venv/bin/pytest -m live_llm -s tests/evals

Never runs by default (pyproject addopts excludes live_llm). Reports intent
accuracy (target ≥ 90%), action accuracy and p95 latency of a whole
next-action decision (classify + reply), which should be under 6 s.
"""
from __future__ import annotations

import os
import statistics
import time

import pytest

from app.schemas.v2 import NextActionRequest
from app.services import next_action
from tests.evals.cases import load_cases, request_for

pytestmark = pytest.mark.live_llm


async def test_live_next_action_eval():
    if os.environ.get("ANTHROPIC_API_KEY", "test-anthropic-key") == "test-anthropic-key":
        pytest.skip("set TEST_ANTHROPIC_API_KEY to run the live eval")
    cases = load_cases()
    rows, latencies = [], []
    for case in cases:
        req = NextActionRequest.model_validate(request_for(case))
        t0 = time.monotonic()
        out = await next_action.decide_next_action(req, persona=req.seller.persona, tiers=req.seller.bundle_tiers)
        latencies.append(time.monotonic() - t0)
        rows.append((case, out))

    intent_ok = [c for c, o in rows if o["intent"] == c["expected_intent"]]
    action_ok = [c for c, o in rows if o["action"] == c["expected_action"]]
    latencies.sort()
    p95 = latencies[max(0, int(round(0.95 * len(latencies))) - 1)]
    print(f"\nintent accuracy {len(intent_ok)}/{len(rows)} = {len(intent_ok) / len(rows):.0%}")
    print(f"action accuracy {len(action_ok)}/{len(rows)} = {len(action_ok) / len(rows):.0%}")
    print(f"latency median {statistics.median(latencies):.2f}s, p95 {p95:.2f}s, max {latencies[-1]:.2f}s")
    for c, o in rows:
        flag = "" if o["intent"] == c["expected_intent"] and o["action"] == c["expected_action"] else "  <-- MISS"
        print(f"  {c['id']:<24} {o['intent']:<20} {o['action']:<16} {o['offer_price']!s:<6} {o['reply_text']!r}{flag}")
    assert len(intent_ok) / len(rows) >= 0.9
