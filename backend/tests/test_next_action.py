"""Next-action engine (H1-02): validator, thread context, pipeline wiring (fake Claude) and the endpoint."""
from __future__ import annotations

import pytest
from sqlalchemy import select

from app.db.models import MessageLog, Offer
from app.prompts import fact_keys, v1_classify, v1_reply
from app.schemas.v2 import BundleTier, NextActionRequest
from app.services import next_action
from app.services.claude_service import StructuredGenerationError
from app.services.next_action import validate_reply
from tests.conftest import KEY_HASH, RAW_KEY
from tests.evals.cases import CONV, load_cases, request_for

H = {"X-API-Key": RAW_KEY}
OK_REPLY = {"reply_text": "Thanks for your message, let me know if you have any questions"}


def req_for(case_or_message, **ctx) -> NextActionRequest:
    case = case_or_message if isinstance(case_or_message, dict) else {"message": case_or_message, "context": ctx}
    return NextActionRequest.model_validate(request_for(case))


def classified(intent, missing=(), confidence=0.9, sub=()):
    return {"intent": intent, "sub_intents": list(sub), "missing_facts": list(missing), "confidence": confidence}


# ── validator ──

@pytest.mark.parametrize(
    "text,offer,problem",
    [
        ("Hey, I could do £28 for you", 28.0, None),
        ("They're £30 at the moment", None, None),
        ("I could do £28, or £27 if you're quick", 28.0, "stray price £27.00"),
        ("Sorry, £3 is a bit low for me", None, "stray price £3.00"),
        ("I can do £2 off", 28.0, None),  # £2 off £30 = £28
        ("I can do 15% off", None, "stray price £25.50"),
        ("Happy to do 10% off if you buy two", None, None),  # bundle tier
        ("Message me on 07700 900123", None, "contact details, links or platform names"),
        ("drop me an email at a@b.co", None, "contact details, links or platform names"),
        ("happy to do paypal", None, "contact details, links or platform names"),
        ("see https://example.com", None, "contact details, links or platform names"),
        ("Yes still available — grab it!", None, "em dash"),
        ("", None, "empty reply"),
    ],
)
def test_validate_reply(text, offer, problem):
    problems = validate_reply(text, offer_price=offer, list_price=30.0, bundle_tiers=[BundleTier(min_items=2, discount_pct=10)])
    assert (problems[0] if problems else None) == problem


# ── thread context ──

def test_thread_context_reads_offers_and_text_prices():
    r = req_for(load_cases_by_id()["haggle-max-concessions"])
    ctx = next_action.thread_context(r)
    assert ctx.seller_offers == [28.0, 27.0, 26.0] and ctx.buyer_offer == 24.0 and not ctx.buyer_offer_is_open
    assert ctx.buyer_spoke_last


def test_thread_context_open_offer_wins():
    ctx = next_action.thread_context(req_for(load_cases_by_id()["haggle-open-27"]))
    assert ctx.buyer_offer == 27.0 and ctx.buyer_offer_is_open


def load_cases_by_id():
    return {c["id"]: c for c in load_cases()}


# ── eval set wiring (fake Claude) ──

def test_eval_set_is_big_enough_and_valid():
    cases = load_cases()
    assert len(cases) >= 40
    assert len({c["id"] for c in cases}) == len(cases)
    for c in cases:
        assert c["expected_intent"] in v1_classify.INTENTS
        assert all(k in fact_keys.FACT_KEYS for k in c["missing_facts"])
        req_for(c)  # the request validates


@pytest.mark.parametrize("case", load_cases(), ids=lambda c: c["id"])
async def test_eval_case_wiring(fake_claude, case):
    """The fake classifier returns the expected labels; the policy must then pick the expected action."""
    fake_claude.structured_queue = [classified(case["expected_intent"], case["missing_facts"]), OK_REPLY]
    r = req_for(case)
    out = await next_action.decide_next_action(r, persona=None, tiers=r.seller.bundle_tiers)
    assert out["action"] == case["expected_action"], out["reasoning"]
    assert out["intent"] == case["expected_intent"]
    no_reply = out["action"] in ("no_action", "ask_seller")
    assert (out["reply_text"] is None) == no_reply
    if out["offer_price"] is not None:
        assert 24.0 <= out["offer_price"] <= 30.0


# ── pipeline details ──

async def test_classifier_output_is_sanitised(fake_claude):
    fake_claude.structured_queue = [
        {"intent": "nonsense", "sub_intents": ["x"], "missing_facts": ["made_up", "fit", "measurements.waist_cm"], "confidence": 7},
        OK_REPLY,
    ]
    r = req_for("what size?", facts=[{"question_key": "measurements.waist_cm", "answer": "41cm"}])
    c = await next_action.classify(r)
    assert c.intent == "other" and c.missing_facts == ["fit"] and c.confidence == 1.0


async def test_models_and_prompts(fake_claude):
    fake_claude.structured_queue = [classified("haggle"), OK_REPLY]
    r = req_for("would you take 25?")
    out = await next_action.decide_next_action(r, persona="Chatty", tiers=None)
    classify_call, reply_call = fake_claude.calls
    assert classify_call["model"] == "claude-haiku-5-5" and classify_call["prompt_version"] == v1_classify.VERSION
    assert reply_call["model"] == "claude-sonnet-5-5" and reply_call["prompt_version"] == v1_reply.VERSION
    assert "Price to use: £28.50" in reply_call["user"] and "Chatty" in reply_call["user"]
    assert "buyer_7000001" not in classify_call["user"] + reply_call["user"]  # usernames never go to Claude
    assert out["prompt_version"] == "v1_classify+v1_reply"
    assert out["offer_price"] == 28.5 and out["action"] == "counter_offer"


async def test_reply_regenerated_once_then_needs_human(fake_claude):
    fake_claude.structured_queue = [classified("haggle"), {"reply_text": "I could do £20"}, {"reply_text": "Fine, £21 then"}]
    out = await next_action.decide_next_action(req_for("would you take 25?"), persona=None, tiers=None)
    assert out["reply_text"] is None and out["needs_human"]
    assert out["human_reason"].startswith("reply failed validation: stray price")
    assert "Your previous reply was rejected" in fake_claude.calls[2]["user"]


async def test_reply_regenerated_once_then_ok(fake_claude):
    fake_claude.structured_queue = [classified("availability"), {"reply_text": "Yes! Ping me on insta"}, {"reply_text": "Yes, still available"}]
    out = await next_action.decide_next_action(req_for("still available?"), persona=None, tiers=None)
    assert out["reply_text"] == "Yes, still available" and not out["needs_human"]


async def test_em_dash_only_is_tidied(fake_claude):
    fake_claude.structured_queue = [classified("availability"), {"reply_text": "Yes — still here"}, {"reply_text": "Yes — still here"}]
    out = await next_action.decide_next_action(req_for("still available?"), persona=None, tiers=None)
    assert out["reply_text"] == "Yes, still here"


async def test_no_reply_generated_for_no_action(fake_claude):
    fake_claude.structured_queue = [classified("spam_or_offplatform")]
    out = await next_action.decide_next_action(req_for("can I pay through PayPal"), persona=None, tiers=None)
    assert out["action"] == "no_action" and out["needs_human"] and len(fake_claude.calls) == 1


async def test_classifier_failure_is_502(fake_claude):
    from app.services.event_processor import ProcessingError

    fake_claude.structured_queue = [StructuredGenerationError("refusal")]
    with pytest.raises(ProcessingError) as e:
        await next_action.decide_next_action(req_for("hi"), persona=None, tiers=None)
    assert e.value.status_code == 502 and e.value.error_code == "generation_failed"


# ── endpoint (DB) ──

@pytest.mark.db
async def test_endpoint_auth(client, api_key):
    body = request_for({"message": "hi", "context": {}})
    r = await client.post(f"/v2/conversations/{CONV}/next-action", json=body)
    assert r.status_code == 401


@pytest.mark.db
async def test_endpoint_persists_draft_and_planned_offer(client, api_key, db, fake_claude):
    fake_claude.structured_queue = [classified("haggle"), {"reply_text": "Can't quite do that, I'll send you an offer at £28.50"}]
    body = request_for({"message": "would you take 25?", "context": {}})
    r = await client.post(f"/v2/conversations/{CONV}/next-action", headers=H, json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["action"] == "counter_offer" and out["offer_price"] == 28.5 and out["draft_id"]
    log = (await db.execute(select(MessageLog))).scalar_one()
    assert (log.direction, log.generated_by, log.kind, log.offer_price_minor, log.prompt_version) == ("out", "haggle", "offer", 2850, "v1_reply")
    assert log.sent_at is None and log.vinted_message_id is None and str(log.id) == out["draft_id"]
    offer = (await db.execute(select(Offer))).scalar_one()
    assert (offer.status, offer.direction, offer.action, offer.price_minor, offer.transaction_id, offer.conversation_id) == (
        "planned", "seller", "counter_offer", 2850, "5000001", CONV
    )
    assert offer.api_key_hash == KEY_HASH


@pytest.mark.db
async def test_endpoint_ask_seller_stores_nothing(client, api_key, db, fake_claude):
    fake_claude.structured_queue = [classified("question", ["measurements.pit_to_pit_cm"])]
    body = request_for({"message": "what's the pit to pit?", "context": {}})
    r = await client.post(f"/v2/conversations/{CONV}/next-action", headers=H, json=body)
    out = r.json()
    assert out["action"] == "ask_seller" and out["reply_text"] is None and out["draft_id"] is None
    assert out["missing_facts"] == ["measurements.pit_to_pit_cm"]
    assert (await db.execute(select(MessageLog))).first() is None and (await db.execute(select(Offer))).first() is None


@pytest.mark.db
async def test_endpoint_validation(client, api_key):
    body = request_for({"message": "hi", "context": {}})
    body["messages"] = []
    assert (await client.post(f"/v2/conversations/{CONV}/next-action", headers=H, json=body)).status_code == 422
