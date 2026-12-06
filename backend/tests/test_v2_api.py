import pytest
from sqlalchemy import func, select

from app.config import settings
from app.db.models import ActionAudit, Buyer, DailyRateLimit, Item, Lead
from app.services.claude_service import StructuredGenerationError
from tests.conftest import KEY_HASH, RAW_KEY
from tests.v2_payloads import BUYER, ITEM, MESSAGES, draft_request, reply

pytestmark = pytest.mark.db
H = {"X-API-Key": RAW_KEY}


# ── auth ──

@pytest.mark.parametrize(
    "method,path,body",
    [
        ("post", "/v2/leads/draft", draft_request()),
        ("post", "/v2/items/upsert", {"items": []}),
        ("post", "/v2/buyers/upsert", {"buyers": []}),
        ("post", "/v2/audit", {"entries": []}),
        ("get", "/v2/settings", None),
        ("put", "/v2/settings", {}),
    ],
)
@pytest.mark.parametrize("headers", [{}, {"X-API-Key": "wrong"}])
async def test_auth_required(client, api_key, method, path, body, headers):
    kw = {"headers": headers}
    if body is not None:
        kw["json"] = body
    r = await getattr(client, method)(path, **kw)
    assert r.status_code == 401
    assert r.json()["detail"]["error"] == "invalid_api_key"


# ── settings ──

async def test_settings_get_and_partial_put(client, api_key):
    r = await client.get("/v2/settings", headers=H)
    assert r.status_code == 200
    assert r.json() == {"floor_pct": 80, "seller_persona": "Friendly test seller.", "daily_limit": 20, "bundle_tiers": [], "hard_daily_cap": settings.hard_daily_cap,
                        "negotiation": {"auto_accept_pct": 95, "max_concessions": 3, "round_to": 0.5, "item_overrides": {}}}
    r = await client.put("/v2/settings", headers=H, json={"floor_pct": 85, "bundle_tiers": [{"min_items": 2, "discount_pct": 10}]})
    assert r.status_code == 200
    body = r.json()
    assert body["floor_pct"] == 85 and body["daily_limit"] == 20 and body["bundle_tiers"] == [{"min_items": 2, "discount_pct": 10.0}]
    assert (await client.get("/v2/settings", headers=H)).json()["floor_pct"] == 85


@pytest.mark.parametrize("body", [{"floor_pct": 40}, {"daily_limit": 51}, {"floor_pct": None}, {"bundle_tiers": [{"min_items": 1, "discount_pct": 10}]}, {"nope": 1}])
async def test_settings_validation(client, api_key, body):
    assert (await client.put("/v2/settings", headers=H, json=body)).status_code == 422


# ── upserts / audit ──

async def test_items_upsert_is_idempotent_and_updates(client, api_key, db):
    sold = {**ITEM, "id": "9000003", "isReserved": True}
    r = await client.post("/v2/items/upsert", headers=H, json={"items": [ITEM, sold]})
    assert r.status_code == 200 and r.json() == {"upserted": 2}
    r = await client.post("/v2/items/upsert", headers=H, json={"items": [{**ITEM, "price": 25.5}]})
    assert r.json() == {"upserted": 1}
    rows = {i.item_id: i for i in (await db.execute(select(Item))).scalars()}
    assert len(rows) == 2 and rows["9000001"].price_minor == 2550 and rows["9000003"].status == "reserved"


async def test_items_upsert_validation(client, api_key):
    r = await client.post("/v2/items/upsert", headers=H, json={"items": [{**ITEM, "price": 0}]})
    assert r.status_code == 422


async def test_buyers_upsert(client, api_key, db):
    r = await client.post("/v2/buyers/upsert", headers=H, json={"buyers": [BUYER, BUYER]})
    assert r.json() == {"upserted": 1}
    b = (await db.execute(select(Buyer))).scalar_one()
    assert b.feedback_count == 12 and b.feedback_rating == 4.8


async def test_audit_append_dedupes(client, api_key, db):
    entry = {"id": "a-1", "ts": 1764936000000, "type": "message.unsolicited", "key": "opener:9000001:7000001", "status": "dry_run",
             "reason": None, "summary": "Would message buyer", "payload": {"text": "[redacted]"}, "httpStatus": None, "durationMs": 3, "undoAvailable": False}
    r = await client.post("/v2/audit", headers=H, json={"entries": [entry, {**entry, "id": "a-2"}]})
    assert r.json() == {"received": 2, "inserted": 2}
    r = await client.post("/v2/audit", headers=H, json={"entries": [entry]})
    assert r.json() == {"received": 1, "inserted": 0}
    rows = (await db.execute(select(ActionAudit).order_by(ActionAudit.entry_id))).scalars().all()
    assert [x.entry_id for x in rows] == ["a-1", "a-2"] and rows[0].entry["undoAvailable"] is False


# ── draft ──

async def test_draft_happy_path(client, api_key, fake_claude, db):
    fake_claude.structured_queue.append(reply("Hey! Could do £26 if you're keen", implied=26))
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["message_text"] == "Hey! Could do £26 if you're keen"
    assert body["intended_discount_pct"] == 13.3
    assert body["prompt_version"] == "v2_opening" and body["model"] == settings.model_draft
    assert "Floor £24.00" in body["reasoning"]
    call = fake_claude.calls[0]
    assert call["model"] == settings.model_draft and "Listed price: £30.00" in call["user"]
    lead = (await db.execute(select(Lead))).scalar_one()
    assert lead.state == "drafted" and lead.draft["message_text"] == body["message_text"]
    assert (await db.execute(select(func.count()).select_from(Item))).scalar() == 1
    assert (await db.execute(select(DailyRateLimit.messages_sent))).scalar() == 1


async def test_draft_with_conversation(client, api_key, fake_claude):
    fake_claude.structured_queue.append(reply("Hey! Could meet you at £25", implied=25))
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request(conversation={"messages": MESSAGES}))
    assert r.status_code == 200
    assert "[offer £22.00]" in fake_claude.calls[0]["user"]


async def test_draft_is_idempotent(client, api_key, fake_claude, db):
    fake_claude.structured_queue.append(reply("Hey! Still got these if you want them"))
    first = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    second = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert second.status_code == 200 and second.json() == first.json()
    assert len(fake_claude.calls) == 1
    assert (await db.execute(select(DailyRateLimit.messages_sent))).scalar() == 1


async def test_draft_daily_cap(client, api_key, fake_claude, db):
    await client.put("/v2/settings", headers=H, json={"daily_limit": 1})
    fake_claude.structured_queue.append(reply("Hey! Still available"))
    assert (await client.post("/v2/leads/draft", headers=H, json=draft_request("n-1"))).status_code == 200
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("n-2"))
    assert r.status_code == 429 and r.json()["detail"]["error"] == "daily_limit_reached"
    assert len(fake_claude.calls) == 1
    lead = (await db.execute(select(Lead).where(Lead.notification_id == "n-2"))).scalar_one()
    assert lead.state == "rate_limited"


async def test_draft_hard_cap_wins(client, api_key, fake_claude, monkeypatch):
    monkeypatch.setattr(settings, "hard_daily_cap", 0)
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert r.status_code == 429 and fake_claude.calls == []


async def test_floor_violation_regenerates_once_then_422(client, api_key, fake_claude, db):
    fake_claude.structured_queue += [reply("Hey! Yours for £15", implied=15), reply("Hey! £18 and it's yours", implied=18)]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert r.status_code == 422 and r.json()["detail"]["error"] == "floor_violation"
    assert len(fake_claude.calls) == 2
    assert "previous draft was rejected (floor_violation)" in fake_claude.calls[1]["user"]
    lead = (await db.execute(select(Lead))).scalar_one()
    assert lead.state == "draft_rejected" and lead.reason == "floor_violation" and lead.draft is None
    # Not counted against the cap, and a repeat doesn't call Claude again.
    assert (await db.execute(select(DailyRateLimit.messages_sent))).scalar() is None
    again = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert again.status_code == 422 and len(fake_claude.calls) == 2


async def test_floor_violation_fixed_by_regeneration(client, api_key, fake_claude):
    fake_claude.structured_queue += [reply("Hey! Knock £12 off for you"), reply("Hey! Could do £25 for you", implied=25)]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert r.status_code == 200 and r.json()["intended_discount_pct"] == 16.7
    assert "Regenerated once" in r.json()["reasoning"]


async def test_content_violation(client, api_key, fake_claude):
    fake_claude.structured_queue += [reply("Hey! Text me on whatsapp"), reply("Hey! Insta me")]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert r.status_code == 422 and r.json()["detail"]["error"] == "content_violation"


async def test_generation_failure_is_502_and_retryable(client, api_key, fake_claude, db):
    fake_claude.structured_queue += [StructuredGenerationError("refusal"), reply("Hey! Still available")]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    assert r.status_code == 502 and r.json()["detail"] == {"error": "generation_failed", "detail": "refusal"}
    assert (await client.post("/v2/leads/draft", headers=H, json=draft_request())).status_code == 200


@pytest.mark.parametrize(
    "patch",
    [
        {"item": {**ITEM, "price": 0}},
        {"buyer": {**BUYER, "feedbackRating": 7}},
        {"seller": {"floor_pct": 30}},
        {"lead_id": ""},
        {"extra": True},
    ],
)
async def test_draft_validation(client, api_key, fake_claude, patch):
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request(**patch))
    assert r.status_code == 422 and fake_claude.calls == []


async def test_keys_are_isolated(client, api_key, fake_claude, db):
    from app.db.models import ApiKey
    from app.services.event_processor import hash_key

    db.add(ApiKey(key_hash=hash_key("other-key"), label="other"))
    await db.commit()
    fake_claude.structured_queue += [reply("Hey! a"), reply("Hey! b")]
    a = await client.post("/v2/leads/draft", headers=H, json=draft_request())
    b = await client.post("/v2/leads/draft", headers={"X-API-Key": "other-key"}, json=draft_request())
    assert a.json()["message_text"] == "Hey! a" and b.json()["message_text"] == "Hey! b"
    hashes = {x.api_key_hash for x in (await db.execute(select(Lead))).scalars()}
    assert hashes == {KEY_HASH, hash_key("other-key")}
