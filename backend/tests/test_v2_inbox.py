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


async def test_append_completes_a_haggle_draft(client, api_key, db, fake_claude):
    """H1-04: the guard sent Haggle's draft (edited); the draft row becomes the sent message."""
    from tests.evals.cases import request_for

    fake_claude.structured_queue = [
        {"intent": "availability", "sub_intents": [], "missing_facts": [], "confidence": 0.9},
        {"reply_text": "Yes, still available"},
    ]
    body = request_for({"message": "still available?", "context": {}})
    for m in body["messages"]:
        m["conversationId"] = CID
    draft_id = (await client.post(f"/v2/conversations/{CID}/next-action", headers=H, json=body)).json()["draft_id"]
    sent = msg("m-0300", role="seller", text="Yes, still available! Posting tomorrow")
    r = await client.post("/v2/messages/append", headers=H, json={"messages": [sent], "generated_by": "haggle", "edited": True, "draft_id": draft_id})
    assert r.json() == {"received": 1, "appended": 1}
    rows = (await db.execute(select(MessageLog).where(MessageLog.api_key_hash == KEY_HASH))).scalars().all()
    assert len(rows) == 1
    row = rows[0]
    assert (str(row.id), row.vinted_message_id, row.generated_by, row.edited, row.prompt_version, row.text) == (
        draft_id, "m-0300", "haggle", True, "v1_reply", "Yes, still available! Posting tomorrow"
    )
    assert row.sent_at is not None
    # the inbox watcher later appends the same message as human: ignored
    await client.post("/v2/messages/append", headers=H, json={"messages": [sent]})
    assert len((await db.execute(select(MessageLog))).scalars().all()) == 1


async def test_append_draft_after_watcher_stored_it(client, api_key, db, fake_claude):
    from tests.evals.cases import request_for

    fake_claude.structured_queue = [
        {"intent": "availability", "sub_intents": [], "missing_facts": [], "confidence": 0.9},
        {"reply_text": "Yes, still available"},
    ]
    body = request_for({"message": "still available?", "context": {}})
    draft_id = (await client.post(f"/v2/conversations/{CID}/next-action", headers=H, json=body)).json()["draft_id"]
    sent = msg("m-0301", role="seller", text="Yes, still available")
    await client.post("/v2/messages/append", headers=H, json={"messages": [sent]})  # watcher first
    await client.post("/v2/messages/append", headers=H, json={"messages": [sent], "generated_by": "haggle", "draft_id": draft_id})
    rows = (await db.execute(select(MessageLog))).scalars().all()
    assert [(r.vinted_message_id, r.generated_by, r.edited, r.prompt_version) for r in rows] == [("m-0301", "haggle", False, "v1_reply")]


async def test_append_haggle_without_draft(client, api_key, db):
    r = await client.post("/v2/messages/append", headers=H, json={"messages": [msg("m-0400"), msg("m-0401", role="seller", text="hi")], "generated_by": "haggle"})
    assert r.json()["appended"] == 2
    rows = {r.vinted_message_id: r.generated_by for r in (await db.execute(select(MessageLog))).scalars()}
    assert rows == {"m-0400": "human", "m-0401": "haggle"}
