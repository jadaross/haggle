"""H1-06: /v2/leads/draft variants (offer_note, bundle_opener) and cross-sell suggestions."""
import copy

import pytest

from app.prompts import v2_bundle_opener, v2_offer_note, v2_opening
from app.services.drafts import check_bundle
from app.schemas.v2 import BundleTier, Item
from tests.conftest import RAW_KEY
from tests.v2_payloads import ITEM, draft_request, reply

pytestmark = pytest.mark.db
H = {"X-API-Key": RAW_KEY}


def item(id, title, price, **kw):
    return {**copy.deepcopy(ITEM), "id": id, "title": title, "price": price, **kw}


def test_versions():
    assert (v2_offer_note.VERSION, v2_bundle_opener.VERSION, v2_opening.VERSION_CROSS_SELL) == (
        "v3_offer_note", "v3_bundle_opener", "v3_opening+xsell"
    )


# ── offer note ──

async def test_offer_note(client, api_key, fake_claude):
    fake_claude.structured_queue.append(reply("Sent you a little discount if you're still keen 🙂"))
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("n-1:offer", variant="offer_note", offer_price=27))
    assert r.status_code == 200, r.text
    assert r.json()["prompt_version"] == "v3_offer_note"
    call = fake_claude.calls[0]
    assert call["prompt_version"] == "v3_offer_note" and "Offer just sent: £27.00" in call["user"]
    assert call["system"] == v2_offer_note.SYSTEM


async def test_offer_note_naming_a_lower_price_is_regenerated_then_refused(client, api_key, fake_claude):
    fake_claude.structured_queue += [reply("Could do £25 for you", implied=25), reply("Could even do £20", implied=20)]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("n-2:offer", variant="offer_note", offer_price=27))
    assert r.status_code == 422 and r.json()["detail"]["error"] == "floor_violation"
    assert "The only price allowed is £27.00" in fake_claude.calls[1]["user"]


@pytest.mark.parametrize("price", [20, 31])  # below the £24 floor, above the £30 list price
async def test_offer_note_price_outside_floor_and_list(client, api_key, fake_claude, price):
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request(f"n-{price}:offer", variant="offer_note", offer_price=price))
    assert r.status_code == 422 and r.json()["detail"]["error"] == "floor_violation"
    assert fake_claude.calls == []


async def test_offer_note_needs_a_price(client, api_key):
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("n-3:offer", variant="offer_note"))
    assert r.status_code == 422


# ── bundle opener ──

BUNDLE = [item("9000001", "Levi's 501 jeans", 30), item("9000002", "Linen shirt", 12, brand="Zara", size="M"), item("9000003", "Wool scarf", 18)]


async def test_bundle_opener(client, api_key, fake_claude):
    fake_claude.structured_queue.append({"message_text": "Hey! Saw you liked a few of mine, I do 10% off 2 or more"})
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("b-1", variant="bundle_opener", items=BUNDLE))
    assert r.status_code == 200, r.text
    assert r.json()["prompt_version"] == "v3_bundle_opener"
    user = fake_claude.calls[0]["user"]
    assert "Linen shirt (Zara, M), £12.00" in user and "2+ items 10% off" in user
    assert user.index("Levi's 501 jeans") < user.index("Wool scarf") < user.index("Linen shirt")  # dearest first


async def test_bundle_needs_two_items(client, api_key):
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("b-2", variant="bundle_opener", items=BUNDLE[:1]))
    assert r.status_code == 422


@pytest.mark.parametrize("text,ok", [
    ("Hey! I do 10% off 2 or more", True),
    ("Hey! The jeans are £30 and the scarf £18", True),
    ("Hey! I'd do 20% off the lot", False),
    ("Hey! All three for £50?", False),
    ("Hey! £5 off if you take two", False),
    ("Hey! Message me on whatsapp", False),
])
def test_check_bundle(text, ok):
    items = [Item.model_validate(i) for i in BUNDLE]
    assert check_bundle({"message_text": text}, items=items, bundle_tiers=[BundleTier(min_items=2, discount_pct=10)]).ok is ok


# ── cross-sell ──

async def test_cross_sell_suggestions(client, api_key, fake_claude):
    fake_claude.structured_queue.append(reply("Hey! Still available, also have a similar shirt in M"))
    sugg = [item("9000005", "Oxford shirt", 15, brand="Uniqlo")]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("n-x", suggestions=sugg))
    assert r.json()["prompt_version"] == "v3_opening+xsell"
    assert "Other items of yours in the same size: Oxford shirt (Uniqlo)" in fake_claude.calls[0]["user"]


async def test_no_suggestions_keeps_the_plain_opener(client, api_key, fake_claude):
    fake_claude.structured_queue.append(reply("Hey! Still available"))
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("n-y"))
    assert r.json()["prompt_version"] == "v3_opening"
    assert "Other items of yours" not in fake_claude.calls[0]["user"]
