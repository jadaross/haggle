"""Snapshot tests for the v2_opening builder. Set UPDATE_SNAPSHOTS=1 to rewrite after a deliberate change (and bump VERSION)."""
import os
from pathlib import Path

import pytest

from app.prompts import v2_opening
from app.schemas.v2 import BundleTier, Buyer, Item, Msg
from tests.v2_payloads import BUYER, ITEM, MESSAGES, NEW_BUYER, SPARSE_ITEM

SNAP = Path(__file__).parent / "snapshots"


def _check(name: str, text: str):
    path = SNAP / name
    if os.environ.get("UPDATE_SNAPSHOTS") or not path.exists():
        path.write_text(text)
    assert text == path.read_text()


def test_full_prompt_snapshot():
    text = v2_opening.build_user_prompt(
        item=Item.model_validate({**ITEM, "description": "x" * 700}),
        buyer=Buyer.model_validate(BUYER),
        floor_pct=80,
        persona="Friendly student clearing out my wardrobe.",
        bundle_tiers=[BundleTier(min_items=3, discount_pct=15), BundleTier(min_items=2, discount_pct=10)],
        messages=[Msg.model_validate(m) for m in MESSAGES],
    )
    assert "x" * 600 + "…" in text and "x" * 601 not in text
    assert "lots of interest (7 favourites)" in text
    assert "experienced buyer (12 reviews, rated 4.8/5)" in text
    assert "2+ items 10% off, 3+ items 15% off" in text
    assert "Remember to keep payments" not in text  # system messages are dropped
    assert "buyer_7000001" not in text  # no usernames sent to the model
    _check("v2_opening_full.txt", text)


def test_sparse_prompt_snapshot():
    text = v2_opening.build_user_prompt(
        item=Item.model_validate(SPARSE_ITEM),
        buyer=Buyer.model_validate(NEW_BUYER),
        floor_pct=95,
        persona=None,
        bundle_tiers=None,
        messages=None,
    )
    assert "Demand: unknown" in text and "new member (0 reviews)" in text
    assert "no, priced to sell" in text and "(no messages yet)" in text
    _check("v2_opening_sparse.txt", text)


@pytest.mark.parametrize("n,expected", [(None, "unknown"), (0, "some interest"), (4, "some interest"), (5, "lots of interest")])
def test_demand(n, expected):
    assert v2_opening.describe_demand(n).startswith(expected)


def test_system_prompt_rules():
    s = v2_opening.SYSTEM
    for rule in ("No em dashes", "Do not name the marketplace", "contact details", "below the floor"):
        assert rule in s
    assert "—" not in s
    assert v2_opening.VERSION == "v3_opening"
