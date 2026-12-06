"""H1-01: /v2/conversations/upsert and /v2/messages/append."""
import pytest
from sqlalchemy import select

from app.db.models import Conversation, MessageLog
from tests.conftest import KEY_HASH, RAW_KEY

pytestmark = pytest.mark.db
H = {"X-API-Key": RAW_KEY}
CID = "aaaaaaaa-0000-4000-8000-000000000001"

CONV = {
    "id": CID,
    "itemIds": ["9000001"],
    "buyerId": "7000001",
    "transactionId": "6100001",
    "state": "awaiting_seller",
    "lastBuyerMsgAt": "2026-12-02T09:00:00Z",
    "lastSellerMsgAt": "2026-12-01T10:05:00Z",
    "lastMsgId": "m-0103",
    "origin": "haggle_lead",
    "leadId": "n-1001",
}


def msg(id, role="buyer", kind="text", text="Would you do 10?", offer=None):
    m = {"id": id, "conversationId": CID, "senderId": "7000001" if role == "buyer" else "5000001", "role": role, "kind": kind, "text": text, "createdAt": "2026-12-02T09:00:00Z"}
    if offer:
        m["offer"] = offer
    return m


@pytest.mark.parametrize("path,body", [("/v2/conversations/upsert", {"conversations": []}), ("/v2/messages/append", {"messages": []})])
async def test_auth_required(client, api_key, path, body):
    r = await client.post(path, json=body, headers={"X-API-Key": "nope"})
    assert r.status_code == 401


async def test_conversation_upsert_keeps_lead_link(client, api_key, db):
    r = await client.post("/v2/conversations/upsert", headers=H, json={"conversations": [CONV]})
    assert r.status_code == 200 and r.json() == {"upserted": 1}
    later = {**CONV, "state": "awaiting_buyer", "origin": "unknown", "leadId": None, "lastMsgId": "m-0200"}
    assert (await client.post("/v2/conversations/upsert", headers=H, json={"conversations": [later]})).status_code == 200
    row = (await db.execute(select(Conversation).where(Conversation.api_key_hash == KEY_HASH))).scalar_one()
    assert (row.state, row.origin, row.lead_id, row.last_msg_id, row.item_id, row.item_ids) == ("awaiting_buyer", "haggle_lead", "n-1001", "m-0200", "9000001", ["9000001"])
    assert row.last_buyer_msg_at.isoformat().startswith("2026-12-02T09:00:00")


@pytest.mark.parametrize("bad", [{"state": "replied"}, {"origin": "spam"}, {"extra": 1}, {"id": ""}])
async def test_conversation_validation(client, api_key, bad):
    r = await client.post("/v2/conversations/upsert", headers=H, json={"conversations": [{**CONV, **bad}]})
    assert r.status_code == 422


async def test_messages_append_dedups_and_skips_system(client, api_key, db):
    batch = [
        msg("m-0103"),
        msg("m-0101", role="seller", text="Hi! Still available"),
        msg("m-0105", kind="offer", text="", offer={"price": 10.0, "currency": "GBP", "originalPrice": 12.0}),
        {**msg("m-0100", role="system", kind="system", text="Conversation started"), "senderId": None},
        msg(None),
    ]
    r = await client.post("/v2/messages/append", headers=H, json={"messages": batch})
    assert r.status_code == 200 and r.json() == {"received": 5, "appended": 3}
    r = await client.post("/v2/messages/append", headers=H, json={"messages": batch})
    assert r.json() == {"received": 5, "appended": 0}
    rows = (await db.execute(select(MessageLog).where(MessageLog.api_key_hash == KEY_HASH).order_by(MessageLog.vinted_message_id))).scalars().all()
    assert [(r.vinted_message_id, r.direction, r.kind, r.offer_price_minor) for r in rows] == [
        ("m-0101", "out", "text", None),
        ("m-0103", "in", "text", None),
        ("m-0105", "in", "offer", 1000),
    ]
    assert rows[0].sent_at is not None
