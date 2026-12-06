"""H1-05: /v2/offers/upsert and negotiation settings."""
import pytest
from sqlalchemy import select

from app.db.models import Offer
from tests.conftest import KEY_HASH, RAW_KEY

pytestmark = pytest.mark.db
H = {"X-API-Key": RAW_KEY}
CID = "aaaaaaaa-0000-4000-8000-000000000001"


def offer(**kw):
    o = {"key": f"offer:{CID}:m-0105:counter_offer", "conversationId": CID, "transactionId": "6100001", "direction": "seller",
         "action": "counter_offer", "price": 11.0, "currency": "GBP", "status": "sent", "offerRequestId": "880001"}
    return {**o, **kw}


async def test_auth(client, api_key):
    r = await client.post("/v2/offers/upsert", headers={"X-API-Key": "nope"}, json={"offers": []})
    assert r.status_code == 401


async def test_upsert_by_key(client, api_key, db):
    r = await client.post("/v2/offers/upsert", headers=H, json={"offers": [offer(status="planned"), offer(key="offer:x:y:accept_offer", direction="buyer", action="accept_offer", price=10, status="accepted")]})
    assert r.status_code == 200 and r.json() == {"upserted": 2}
    await client.post("/v2/offers/upsert", headers=H, json={"offers": [offer(status="sent")]})
    rows = {o.client_key: o for o in (await db.execute(select(Offer).where(Offer.api_key_hash == KEY_HASH))).scalars()}
    assert len(rows) == 2
    o = rows[f"offer:{CID}:m-0105:counter_offer"]
    assert (o.status, o.price_minor, o.offer_request_id, o.transaction_id, o.direction) == ("sent", 1100, "880001", "6100001", "seller")


@pytest.mark.parametrize("bad", [{"status": "maybe"}, {"direction": "both"}, {"price": -1}, {"extra": 1}, {"key": ""}])
async def test_validation(client, api_key, bad):
    r = await client.post("/v2/offers/upsert", headers=H, json={"offers": [offer(**bad)]})
    assert r.status_code == 422


async def test_negotiation_settings_mirror(client, api_key):
    r = await client.get("/v2/settings", headers=H)
    assert r.json()["negotiation"] == {"auto_accept_pct": 95, "max_concessions": 3, "round_to": 0.5, "item_overrides": {}}
    body = {"negotiation": {"auto_accept_pct": 90, "max_concessions": 2, "round_to": 1, "item_overrides": {"9000001": {"floor_pct": 85}}}}
    r = await client.put("/v2/settings", headers=H, json=body)
    assert r.status_code == 200
    n = r.json()["negotiation"]
    assert (n["auto_accept_pct"], n["max_concessions"], n["round_to"]) == (90, 2, 1)
    assert n["item_overrides"]["9000001"] == {"floor_pct": 85, "auto_accept_pct": None}
    bad = await client.put("/v2/settings", headers=H, json={"negotiation": {"auto_accept_pct": 20}})
    assert bad.status_code == 422
