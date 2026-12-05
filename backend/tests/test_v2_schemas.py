import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.schemas.v2 import Buyer, DraftRequest, Item, Msg
from tests.v2_payloads import BUYER, ITEM, MESSAGES, SPARSE_ITEM, draft_request

BACKEND = Path(__file__).resolve().parent.parent


def test_exported_schemas_are_current():
    r = subprocess.run([sys.executable, "scripts/export_schemas.py", "--check"], cwd=BACKEND, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_models_accept_camel_case_wire_format():
    item = Item.model_validate(ITEM)
    assert item.favourite_count == 7 and item.is_reserved is False
    assert Item.model_validate(SPARSE_ITEM).brand is None
    assert Buyer.model_validate(BUYER).feedback_count == 12
    msgs = [Msg.model_validate(m) for m in MESSAGES]
    assert msgs[2].offer.original_price == 30.0
    assert item.model_dump(by_alias=True)["favouriteCount"] == 7


@pytest.mark.parametrize(
    "patch",
    [
        {"price": 0},  # no stub prices (B1)
        {"currency": "EUR"},
        {"surprise": 1},  # unknown field = drift
        {"id": "abc"},
        {"photos": ["x"] * 6},
    ],
)
def test_item_rejects_bad_input(patch):
    with pytest.raises(ValidationError):
        Item.model_validate({**ITEM, **patch})


def test_item_requires_every_key():
    partial = dict(ITEM)
    partial.pop("listedAt")
    with pytest.raises(ValidationError):
        Item.model_validate(partial)


def test_draft_request_envelope_is_snake_case():
    req = DraftRequest.model_validate(draft_request())
    assert req.seller.floor_pct == 80 and req.seller.bundle_tiers[0].discount_pct == 10
