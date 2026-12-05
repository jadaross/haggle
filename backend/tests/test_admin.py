import pytest

pytestmark = pytest.mark.db


@pytest.mark.parametrize("headers", [{}, {"X-Admin-Secret": "wrong"}])
async def test_admin_requires_secret(client, headers):
    r = await client.post("/admin/api-keys", headers=headers, json={})
    assert r.status_code == 401


async def test_issued_key_works_and_only_hash_is_stored(client, db):
    r = await client.post("/admin/api-keys", headers={"X-Admin-Secret": "test-secret"}, json={"label": "me"})
    assert r.status_code == 201
    raw = r.json()["api_key"]
    assert raw.startswith("hgl_") and len(raw) > 40
    s = await client.get("/v2/settings", headers={"X-API-Key": raw})
    assert s.status_code == 200 and s.json()["floor_pct"] == 80
    from sqlalchemy import select

    from app.db.models import ApiKey

    stored = (await db.execute(select(ApiKey.key_hash))).scalars().all()
    assert raw not in stored and len(stored) == 1


async def test_admin_hidden_from_openapi(nodb_client):
    assert not any(p.startswith("/admin") for p in (await nodb_client.get("/openapi.json")).json()["paths"])
