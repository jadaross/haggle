"""negotiation_policy (H1-02): a table of cases plus property tests on random inputs."""
from __future__ import annotations

import pytest
from hypothesis import given, settings as hsettings, strategies as st

from app.services import negotiation_policy as policy
from app.services.negotiation_policy import PolicyInput, buyer_price_from_text, count_concessions, decide

# List £30, floor 80% → £24, auto-accept 95% → £28.50, 7 favourites → concede 35% of the gap.
BASE = dict(intent="haggle", list_price=30.0, floor_pct=80, favourite_count=7, has_transaction=True)


def run(**kw):
    return decide(PolicyInput(**{**BASE, **kw}))


CASES = [
    # name, overrides, action, price, needs_human
    ("accept above auto-accept", dict(buyer_offer=29), "accept_offer", 29.0, False),
    ("accept at auto-accept", dict(buyer_offer=28.5), "accept_offer", 28.5, False),
    ("counter between floor and auto-accept", dict(buyer_offer=26), "counter_offer", 28.5, False),
    ("counter at the floor offer", dict(buyer_offer=24), "counter_offer", 28.0, False),
    ("below floor counters at floor for a human", dict(buyer_offer=20), "counter_offer", 24.0, True),
    ("lowball declined", dict(buyer_offer=15), "decline_offer", None, False),
    ("max concessions holds the last price", dict(buyer_offer=26, last_seller_price=27, concessions=3), "counter_offer", 27.0, False),
    ("offer meets the seller's last price", dict(buyer_offer=27, last_seller_price=27, concessions=1), "accept_offer", 27.0, False),
    ("counter that can't beat the offer accepts", dict(buyer_offer=27.6, last_seller_price=27.7, concessions=1), "accept_offer", 27.6, False),
    ("high demand concedes less", dict(buyer_offer=24, favourite_count=12), "counter_offer", 28.5, False),
    ("stale listing concedes more", dict(buyer_offer=24, favourite_count=None, listing_age_days=90), "counter_offer", 26.5, False),
    ("trusted buyer gets a little more", dict(buyer_offer=24, buyer_feedback_count=50), "counter_offer", 27.5, False),
    ("discount request proposes a step", dict(), "reply_and_offer", 28.0, False),
    ("discount request with no room", dict(last_seller_price=24), "reply", None, False),
    ("discount request after max concessions", dict(last_seller_price=26, concessions=3), "reply", 26.0, False),
    ("no transaction: counter goes in the reply", dict(buyer_offer=26, has_transaction=False), "reply", 28.5, False),
    ("no transaction: decline is a plain reply", dict(buyer_offer=15, has_transaction=False), "reply", None, False),
    ("offer bounds raise the floor", dict(buyer_offer=24, min_price=25), "counter_offer", 25.0, True),
    ("offer bounds cap the price", dict(buyer_offer=26, max_price=27), "counter_offer", 26.5, False),
    ("offer bounds conflict with floor", dict(buyer_offer=26, max_price=20), "reply", None, True),
    ("open buyer offer wins over a question", dict(intent="question", buyer_offer=29, buyer_offer_is_open=True), "accept_offer", 29.0, False),
    ("ready to buy reserves", dict(intent="ready_to_buy"), "reserve", None, False),
    ("ready to buy without transaction replies", dict(intent="ready_to_buy", has_transaction=False), "reply", None, False),
    ("reserved item needs a human", dict(buyer_offer=26, item_reserved=True), "reply", None, True),
    ("closed item", dict(intent="question", item_available=False), "no_action", None, True),
    ("missing facts ask the seller", dict(intent="question", missing_facts=("measurements.pit_to_pit_cm",)), "ask_seller", None, True),
    ("answered question replies", dict(intent="question"), "reply", None, False),
    ("availability replies", dict(intent="availability"), "reply", None, False),
    ("logistics replies", dict(intent="logistics"), "reply", None, False),
    ("smalltalk replies", dict(intent="smalltalk"), "reply", None, False),
    ("other replies with a human", dict(intent="other"), "reply", None, True),
    ("hostile", dict(intent="hostile"), "no_action", None, True),
    ("off-platform", dict(intent="spam_or_offplatform", buyer_offer=29), "no_action", None, True),
    ("seller spoke last", dict(intent="question", buyer_spoke_last=False), "no_action", None, False),
    ("low confidence needs a human", dict(intent="availability", confidence=0.3), "reply", None, True),
]


@pytest.mark.parametrize("name,kw,action,price,human", CASES, ids=[c[0] for c in CASES])
def test_policy_table(name, kw, action, price, human):
    d = run(**kw)
    assert (d.action, d.offer_price, d.needs_human) == (action, price, human), d


def test_below_floor_reason():
    assert run(buyer_offer=20).human_reason == "below floor"


def test_price_range():
    assert policy.price_range(30, 80, None, None) == (24.0, 30.0)
    assert policy.price_range(30, 80, 25, 28) == (25.0, 28.0)
    assert policy.price_range(30, 80, None, 20) is None


def test_count_concessions():
    assert count_concessions([], 30) == (0, 30)
    assert count_concessions([28, 28, 27, 29, 26], 30) == (3, 26)


@pytest.mark.parametrize(
    "text,price",
    [
        ("would you take £3?", 3.0),
        ("would you take 20?", 20.0),
        ("could you do 22.50", 22.5),
        ("25 quid?", 25.0),
        ("I'll offer you £18", 18.0),
        ("what's the pit to pit?", None),
        ("can you do 2 day delivery", None),
        ("is it 50% off", None),
        ("could you do £500", None),  # far above list: not an offer for this item
    ],
)
def test_buyer_price_from_text(text, price):
    assert buyer_price_from_text(text, 30.0) == price


# ── Properties ───────────────────────────────────────────────────────────────

money = st.floats(min_value=0.5, max_value=2000, allow_nan=False, allow_infinity=False).map(lambda x: round(x, 2))


@st.composite
def inputs(draw):
    list_price = draw(money)
    floor_pct = draw(st.integers(50, 100))
    bounds = draw(st.one_of(st.none(), st.tuples(st.floats(0, 2000), st.floats(0.01, 2000))))
    offer = draw(st.one_of(st.none(), st.floats(0.01, list_price * 1.6).map(lambda x: round(x, 2))))
    last = draw(st.one_of(st.none(), st.floats(0.01, list_price).map(lambda x: round(x, 2))))
    return PolicyInput(
        intent=draw(st.sampled_from(policy.INTENTS)),
        list_price=list_price,
        floor_pct=floor_pct,
        auto_accept_pct=draw(st.integers(50, 100)),
        min_price=round(bounds[0], 2) if bounds else None,
        max_price=round(bounds[1], 2) if bounds else None,
        missing_facts=draw(st.sampled_from([(), ("fit",)])),
        favourite_count=draw(st.one_of(st.none(), st.integers(0, 50))),
        listing_age_days=draw(st.one_of(st.none(), st.integers(0, 400))),
        buyer_feedback_count=draw(st.one_of(st.none(), st.integers(0, 500))),
        buyer_is_past_buyer=draw(st.booleans()),
        buyer_offer=offer,
        buyer_offer_is_open=draw(st.booleans()) if offer is not None else False,
        last_seller_price=last,
        concessions=draw(st.integers(0, 6)),
        max_concessions=draw(st.integers(0, 5)),
        round_to=draw(st.sampled_from([0, 0.5, 1, 5])),
        has_transaction=draw(st.booleans()),
        item_available=draw(st.booleans()),
        item_reserved=draw(st.booleans()),
        buyer_spoke_last=draw(st.booleans()),
        confidence=draw(st.floats(0, 1)),
    )


@hsettings(max_examples=2000, deadline=None)
@given(inputs())
def test_every_price_is_within_floor_and_list(inp):
    d = decide(inp)
    assert d.action in policy.ACTIONS
    if d.offer_price is None:
        assert d.action not in policy.OFFER_ACTIONS
        return
    rng = policy.price_range(inp.list_price, inp.floor_pct, inp.min_price, inp.max_price)
    assert rng is not None
    floor, ceiling = rng
    assert floor - policy.EPS <= d.offer_price <= ceiling + policy.EPS
    assert d.offer_price <= inp.list_price + policy.EPS
    assert d.offer_price >= inp.list_price * inp.floor_pct / 100 - policy.EPS
    if inp.min_price is not None:
        assert d.offer_price >= inp.min_price - policy.EPS
    if inp.max_price is not None:
        assert d.offer_price <= inp.max_price + policy.EPS


@hsettings(max_examples=1000, deadline=None)
@given(inputs())
def test_offers_need_a_transaction_and_never_undercut_the_buyer(inp):
    d = decide(inp)
    if d.action in ("reply_and_offer", "counter_offer", "accept_offer", "decline_offer", "reserve"):
        assert inp.has_transaction
    if d.action == "counter_offer" and inp.buyer_offer is not None:
        assert d.offer_price is not None and d.offer_price >= inp.buyer_offer - policy.EPS
    if d.action == "accept_offer" and inp.buyer_offer is not None:
        assert d.offer_price <= inp.buyer_offer + policy.EPS
    if inp.intent in ("hostile", "spam_or_offplatform") and inp.buyer_spoke_last:
        assert d.action == "no_action" and d.needs_human
