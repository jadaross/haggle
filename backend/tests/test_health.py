async def test_health(nodb_client):
    r = await nodb_client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
