import pytest

pytestmark = pytest.mark.db


def _payload(api_key, notif_id="n-1", limit=20):
    return {
        "api_key": api_key,
        "platform": "vinted_uk",
        "event": {
            "id": notif_id,
            "detected_at": "2026-12-01T10:00:00Z",
            "buyer": {"id": "7000001", "username": "buyer_alpha", "rating": 0.9, "item_count": 3},
            "item": {"id": "9000001", "title": "Linen Shirt", "price": 12.0, "currency": "GBP"},
        },
        "seller_config": {"floor_pct": 80, "max_messages_per_day": limit},
    }


async def test_happy_path(client, api_key, fake_claude):
    r = await client.post("/events/favourite", json=_payload(api_key))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "generated"
    assert body["message_text"].startswith("Hey!")
    assert fake_claude.calls == [{"kind": "opening", "item": "9000001"}]


async def test_duplicate_returns_duplicate(client, api_key, fake_claude):
    assert (await client.post("/events/favourite", json=_payload(api_key))).status_code == 200
    r = await client.post("/events/favourite", json=_payload(api_key))
    assert r.status_code == 200
    assert r.json()["status"] == "duplicate"
    assert len(fake_claude.calls) == 1


async def test_rate_limited(client, api_key, fake_claude):
    assert (await client.post("/events/favourite", json=_payload(api_key, "n-1", limit=1))).status_code == 200
    r = await client.post("/events/favourite", json=_payload(api_key, "n-2", limit=1))
    assert r.status_code == 429
    assert r.json()["detail"]["error"] == "daily_limit_reached"


async def test_invalid_key(client, fake_claude):
    r = await client.post("/events/favourite", json=_payload("nope"))
    assert r.status_code == 401
