"""Item fact sheet (H1-03): CRUD, wildcard precedence, contact stripping, extraction, pending questions."""
from __future__ import annotations

import pytest
from sqlalchemy import select

from app.db.models import ItemFact
from app.services.facts import explicit_only, sanitise
from tests.conftest import RAW_KEY
from tests.evals.cases import CONV, request_for

H = {"X-API-Key": RAW_KEY}
ITEM = "9000001"


@pytest.mark.parametrize(
    "raw,clean",
    [
        ("48cm pit to pit", "48cm pit to pit"),
        ("Posts in 1-2 days, text 07700 900123 for quicker", "Posts in 1-2 days, text for quicker"),
        ("see https://example.com/x for more", "see for more"),
        ("email me at a.b@c.co.uk", "email me at"),
        ("insta @thrift.queen", "insta"),
        ("x" * 400, "x" * 300),
    ],
)
def test_sanitise(raw, clean):
    assert sanitise(raw) == clean


def test_explicit_only():
    d = "Pit to pit 48cm, length approx 70cm. Size 10."
    assert explicit_only("48cm", d) and explicit_only("approx 70cm", d) and explicit_only("Smoke free", d)
    assert not explicit_only("19 inches", d)  # a conversion, not in the text
    assert not explicit_only("72cm", d)




@pytest.mark.db
async def test_crud_and_wildcard_precedence(client, api_key):
    r = await client.put("/v2/items/*/facts/postage", headers=H, json={"answer": "I post within 1-2 days"})
    assert r.status_code == 200 and r.json()["item_id"] == "*" and r.json()["source"] == "seller"
    await client.put("/v2/items/*/facts/smoke_pet_free", headers=H, json={"answer": "Smoke and pet free home"})
    await client.put(f"/v2/items/{ITEM}/facts/postage", headers=H, json={"answer": "Posting Monday"})
    await client.put(f"/v2/items/{ITEM}/facts/measurements.pit_to_pit_cm", headers=H, json={"answer": "48cm"})

    got = {f["question_key"]: f for f in (await client.get(f"/v2/items/{ITEM}/facts", headers=H)).json()}
    assert got["postage"]["answer"] == "Posting Monday" and got["postage"]["item_id"] == ITEM
    assert got["smoke_pet_free"]["item_id"] == "*"
    assert got["measurements.pit_to_pit_cm"]["answer"] == "48cm"
    other = {f["question_key"]: f["answer"] for f in (await client.get("/v2/items/9000002/facts", headers=H)).json()}
    assert other == {"postage": "I post within 1-2 days", "smoke_pet_free": "Smoke and pet free home"}

    # update in place, then delete → the default shows again
    r = await client.put(f"/v2/items/{ITEM}/facts/postage", headers=H, json={"answer": "Posting Tuesday"})
    assert r.json()["answer"] == "Posting Tuesday"
    assert (await client.delete(f"/v2/items/{ITEM}/facts/postage", headers=H)).status_code == 204
    assert (await client.delete(f"/v2/items/{ITEM}/facts/postage", headers=H)).status_code == 404
    got = {f["question_key"]: f["answer"] for f in (await client.get(f"/v2/items/{ITEM}/facts", headers=H)).json()}
    assert got["postage"] == "I post within 1-2 days"


@pytest.mark.db
@pytest.mark.parametrize(
    "path,body,status",
    [
        (f"/v2/items/{ITEM}/facts/made_up", {"answer": "x"}, 422),
        (f"/v2/items/{ITEM}/facts/fit", {"answer": "https://x.com"}, 422),  # empty once stripped
        ("/v2/items/abc/facts/fit", {"answer": "ok"}, 422),
    ],
)
async def test_put_validation(client, api_key, path, body, status):
    assert (await client.put(path, headers=H, json=body)).status_code == status


@pytest.mark.db
async def test_contact_details_stripped_on_save(client, api_key):
    r = await client.put(f"/v2/items/{ITEM}/facts/postage", headers=H, json={"answer": "Same day post, WhatsApp 07700 900123"})
    assert r.json()["answer"] == "Same day post, WhatsApp"


@pytest.mark.db
async def test_extraction_only_explicit(client, api_key, db, fake_claude):
    desc = "Lovely jumper. Pit to pit 48cm, length approx 70cm. Smoke free home."
    fake_claude.structured_queue = [{"facts": [
        {"question_key": "measurements.pit_to_pit_cm", "answer": "48cm"},
        {"question_key": "measurements.length_cm", "answer": "approx 70cm"},
        {"question_key": "measurements.sleeve_cm", "answer": "60cm"},  # not in the description: dropped
        {"question_key": "smoke_pet_free", "answer": "Smoke free home"},
        {"question_key": "made_up", "answer": "x"},
    ]}]
    # a seller answer is never overwritten
    await client.put(f"/v2/items/{ITEM}/facts/smoke_pet_free", headers=H, json={"answer": "Smoke and pet free"})
    r = await client.post(f"/v2/items/{ITEM}/facts/extract", headers=H, json={"title": "Jumper", "description": desc})
    assert r.status_code == 200 and r.json()["skipped"] is False
    got = {f["question_key"]: (f["answer"], f["source"]) for f in r.json()["facts"]}
    assert got == {
        "measurements.pit_to_pit_cm": ("48cm", "description"),
        "measurements.length_cm": ("approx 70cm", "description"),
        "smoke_pet_free": ("Smoke and pet free", "seller"),
    }
    # same description again: no model call
    r = await client.post(f"/v2/items/{ITEM}/facts/extract", headers=H, json={"title": "Jumper", "description": desc})
    assert r.json()["skipped"] is True and len(fake_claude.calls) == 1
    # changed description replaces the description facts
    fake_claude.structured_queue = [{"facts": [{"question_key": "measurements.pit_to_pit_cm", "answer": "50cm"}]}]
    r = await client.post(f"/v2/items/{ITEM}/facts/extract", headers=H, json={"description": "Pit to pit 50cm."})
    got = {f["question_key"]: f["answer"] for f in r.json()["facts"]}
    assert got == {"measurements.pit_to_pit_cm": "50cm", "smoke_pet_free": "Smoke and pet free"}
    assert fake_claude.calls[-1]["model"] == "claude-haiku-5-5"


def _ask(conv_id):
    body = request_for({"message": "what's the pit to pit?", "context": {}})
    for m in body["messages"]:
        m["conversationId"] = conv_id
    return body


@pytest.mark.db
async def test_pending_one_card_per_question(client, api_key, fake_claude):
    ask = {"intent": "question", "sub_intents": [], "missing_facts": ["measurements.pit_to_pit_cm"], "confidence": 0.9}
    convs = [CONV, "conv-b", "conv-c", CONV]  # 3 buyers, one of them asks twice
    fake_claude.structured_queue = [ask] * len(convs)
    for c in convs:
        r = await client.post(f"/v2/conversations/{c}/next-action", headers=H, json=_ask(c))
        assert r.json()["action"] == "ask_seller"
    pending = (await client.get("/v2/facts/pending", headers=H)).json()
    assert len(pending) == 1
    assert pending[0]["item_id"] == ITEM and pending[0]["ask_count"] == 3
    assert sorted(pending[0]["conversation_ids"]) == sorted({CONV, "conv-b", "conv-c"})

    # answering clears it, and the next buyer's next-action gets the answer as a fact
    await client.put(f"/v2/items/{ITEM}/facts/measurements.pit_to_pit_cm", headers=H, json={"answer": "48cm"})
    assert (await client.get("/v2/facts/pending", headers=H)).json() == []
    fake_claude.structured_queue = [
        {"intent": "question", "sub_intents": [], "missing_facts": [], "confidence": 0.9},
        {"reply_text": "It's 48cm pit to pit"},
    ]
    r = await client.post(f"/v2/conversations/conv-d/next-action", headers=H, json=_ask("conv-d"))
    assert r.json()["action"] == "reply"
    reply_prompt = fake_claude.calls[-1]["user"]
    assert "measurements.pit_to_pit_cm: 48cm" in reply_prompt


@pytest.mark.db
async def test_wildcard_answer_clears_pending_everywhere(client, api_key, fake_claude, db):
    ask = {"intent": "logistics", "sub_intents": [], "missing_facts": ["postage"], "confidence": 0.9}
    fake_claude.structured_queue = [ask]
    await client.post(f"/v2/conversations/{CONV}/next-action", headers=H, json=_ask(CONV))
    assert len((await client.get("/v2/facts/pending", headers=H)).json()) == 1
    await client.put("/v2/items/*/facts/postage", headers=H, json={"answer": "Within 2 days"})
    assert (await client.get("/v2/facts/pending", headers=H)).json() == []
    assert (await db.execute(select(ItemFact))).scalars().one().item_id == "*"


@pytest.mark.db
async def test_facts_auth(client, api_key):
    assert (await client.get(f"/v2/items/{ITEM}/facts")).status_code == 401
    assert (await client.get("/v2/facts/pending", headers={"X-API-Key": "nope"})).status_code == 401
