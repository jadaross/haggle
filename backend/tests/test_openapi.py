async def test_openapi_lists_v2_and_deprecates_v1(nodb_client):
    spec = (await nodb_client.get("/openapi.json")).json()
    paths = spec["paths"]
    for p in ("/v2/leads/draft", "/v2/items/upsert", "/v2/buyers/upsert", "/v2/audit", "/v2/settings"):
        assert p in paths
    assert set(paths["/v2/settings"]) == {"get", "put"}
    assert paths["/events/favourite"]["post"].get("deprecated") is True
    assert "deprecated" not in paths["/v2/leads/draft"]["post"]
