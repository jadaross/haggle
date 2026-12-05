import pytest

from app.schemas.v2 import BundleTier, Item
from app.services.drafts import check_draft, prices_in_text, tidy
from tests.v2_payloads import ITEM, reply

item = Item.model_validate(ITEM)  # £30, floor at 80% = £24
TIERS = [BundleTier(min_items=2, discount_pct=10)]


def run(data, tiers=TIERS):
    return check_draft(data, item=item, floor=24.0, bundle_tiers=tiers)


def test_ok_no_price():
    r = run(reply("Hey! Still got these if you're interested, happy to take offers"))
    assert r.ok and r.implied_price is None


def test_ok_price_at_floor():
    r = run(reply("Hey! I could do £24 for you", implied=24))
    assert r.ok and r.implied_price == 24


@pytest.mark.parametrize(
    "data",
    [
        reply("Hey! I could do £25", implied=20),  # model says below floor
        reply("Hey! I could do £20 for you", implied=None),  # text says below floor
        reply("Hey! Happy to knock £10 off", implied=None),  # £30 - £10 = £20
        reply("Hey! Yours for 19 quid"),
        reply("Hey! I'll do 25% off for you"),  # £22.50
    ],
)
def test_floor_violations(data):
    r = run(data)
    assert not r.ok and r.reason == "floor_violation"


def test_bundle_percentage_is_allowed():
    assert run(reply("Hey! Still available, and 10% off if you bundle 2 items")).ok


def test_small_discount_is_derived():
    r = run(reply("Hey! Can knock £3 off if you like"))
    assert r.ok and r.implied_price == 27.0


@pytest.mark.parametrize(
    "text",
    [
        "Hey! Message me on whatsapp",
        "Hey! Email me at someone@example.com",
        "Hey! Call 07700 900123",
        "Hey! See www.example.com",
        "Hey! I can do it cheaper on Depop",
        "Hey! Still on Vinted if you want it",
        "",
    ],
)
def test_content_violations(text):
    r = run(reply(text))
    assert not r.ok and r.reason == "content_violation"


def test_tidy_removes_em_dashes():
    assert tidy("Hey! Still got it — happy to take offers") == "Hey! Still got it, happy to take offers"


def test_prices_in_text_handles_pence():
    assert prices_in_text("£24.50 works", 30.0, set()) == [24.5]
