"""
Deterministic negotiation policy (H1-02, shared with H1-05).

The LLM classifies and writes; this module decides. It is pure Python with no
I/O so it can be unit- and property-tested. Every price it returns lies in
[floor, ceiling], where

    floor   = max(list × floor_pct, offer_bounds.min_price)
    ceiling = min(list, offer_bounds.max_price)

and is None when that range is empty. No price produced by a model is ever
used: buyer prices come from the open offer or are parsed from the buyer's
text by `buyer_price_from_text`.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

EPS = 0.005

INTENTS = (
    "question",
    "haggle",
    "availability",
    "ready_to_buy",
    "logistics",
    "smalltalk",
    "hostile",
    "spam_or_offplatform",
    "other",
)
ACTIONS = (
    "reply",
    "reply_and_offer",
    "accept_offer",
    "counter_offer",
    "decline_offer",
    "reserve",
    "ask_seller",
    "no_action",
)
OFFER_ACTIONS = ("reply_and_offer", "accept_offer", "counter_offer")

DECLINE_BELOW_PCT = 60  # a buyer offer under 60% of list is declined politely
LOW_CONFIDENCE = 0.5
HIGH_DEMAND_FAVOURITES = 5
VERY_HIGH_DEMAND_FAVOURITES = 10
STALE_LISTING_DAYS = 60
TRUSTED_BUYER_FEEDBACK = 20


@dataclass(frozen=True)
class PolicyInput:
    intent: str
    list_price: float
    floor_pct: float
    auto_accept_pct: float = 95
    min_price: float | None = None  # offer_bounds.min_price
    max_price: float | None = None  # offer_bounds.max_price
    missing_facts: tuple[str, ...] = ()  # already filtered against the provided facts
    favourite_count: int | None = None
    listing_age_days: int | None = None
    buyer_feedback_count: int | None = None
    buyer_is_past_buyer: bool = False
    buyer_offer: float | None = None  # the buyer's open offer, or a price named in their text
    buyer_offer_is_open: bool = False  # True when buyer_offer is a real Vinted offer request
    last_seller_price: float | None = None  # lowest price the seller has offered so far (default: list)
    concessions: int = 0
    max_concessions: int = 3
    round_to: float = 0.5
    has_transaction: bool = False
    item_available: bool = True  # not closed / hidden
    item_reserved: bool = False
    buyer_spoke_last: bool = True
    confidence: float = 1.0


@dataclass(frozen=True)
class Decision:
    action: str
    offer_price: float | None
    needs_human: bool
    human_reason: str | None
    floor: float | None
    ceiling: float | None
    notes: tuple[str, ...] = field(default_factory=tuple)


# ── Price helpers ────────────────────────────────────────────────────────────


def price_range(list_price: float, floor_pct: float, min_price: float | None, max_price: float | None) -> tuple[float, float] | None:
    floor = round(list_price * floor_pct / 100, 2)
    if min_price is not None:
        floor = max(floor, round(min_price, 2))
    ceiling = round(list_price, 2)
    if max_price is not None:
        ceiling = min(ceiling, round(max_price, 2))
    if floor > ceiling + EPS:
        return None
    return floor, ceiling


def clamp(price: float, floor: float, ceiling: float) -> float:
    return round(min(max(price, floor), ceiling), 2)


def round_price(price: float, step: float, floor: float, ceiling: float) -> float:
    """Round to the nearest `step` (e.g. £0.50), then clamp into [floor, ceiling]."""
    if step > 0:
        price = math.floor(price / step + 0.5) * step
    return clamp(price, floor, ceiling)


def concession_weight(inp: PolicyInput) -> float:
    """Share of the gap the seller gives up in one concession: smaller with more demand."""
    w = 0.5
    fav = inp.favourite_count
    if fav is not None and fav >= VERY_HIGH_DEMAND_FAVOURITES:
        w = 0.25
    elif fav is not None and fav >= HIGH_DEMAND_FAVOURITES:
        w = 0.35
    elif inp.listing_age_days is not None and inp.listing_age_days >= STALE_LISTING_DAYS:
        w = 0.6
    if inp.buyer_is_past_buyer or (inp.buyer_feedback_count or 0) >= TRUSTED_BUYER_FEEDBACK:
        w += 0.05
    return w


def counter_price(offer: float, last_seller: float, weight: float, step: float, floor: float, ceiling: float) -> float:
    """Move `weight` of the way from the seller's last price towards the buyer's offer."""
    target = last_seller - weight * (last_seller - offer)
    # Rounding must never ask for more than the seller already offered.
    return min(round_price(target, step, floor, ceiling), clamp(last_seller, floor, ceiling))


def count_concessions(seller_offer_prices: list[float], list_price: float) -> tuple[int, float]:
    """(number of price drops, lowest price offered) from the seller's offers in order."""
    prev = list_price
    n = 0
    for p in seller_offer_prices:
        if p < prev - EPS:
            n += 1
            prev = p
    return n, prev


_MONEY = re.compile(r"£\s*(\d{1,5}(?:[.,]\d{1,2})?)|\b(\d{1,5}(?:\.\d{1,2})?)\s*(?:quid|pounds?|gbp)\b", re.I)
_VERB_NUMBER = re.compile(
    r"\b(?:take|do|accept|go|for|offer|pay|at)\s+(?:you\s+)?(?:£\s*)?(\d{1,5}(?:\.\d{1,2})?)\b(?!\s*(?:%|cm|mm|in|inch|kg|g|items?|days?|x\b))",
    re.I,
)


def buyer_price_from_text(text: str, list_price: float) -> float | None:
    """The price a buyer proposes in plain text ("would you take £3?", "do 20?"), if any."""
    for pat in (_MONEY, _VERB_NUMBER):
        for m in pat.finditer(text or ""):
            raw = next(g for g in m.groups() if g)
            n = float(raw.replace(",", "."))
            if 0 < n <= list_price * 1.5:
                return n
    return None


# ── Decision ─────────────────────────────────────────────────────────────────


def _d(action, price=None, human=False, reason=None, rng=None, *notes) -> Decision:
    floor, ceiling = rng if rng else (None, None)
    return Decision(action, price, human, reason, floor, ceiling, tuple(n for n in notes if n))


def _haggle(inp: PolicyInput, rng: tuple[float, float]) -> Decision:
    floor, ceiling = rng
    step = inp.round_to
    last = clamp(inp.last_seller_price if inp.last_seller_price is not None else inp.list_price, floor, ceiling)
    exhausted = inp.concessions >= inp.max_concessions
    offer = inp.buyer_offer

    if offer is None:
        # "Any discount?" / "lowest you'd go?": propose a step towards the floor.
        if exhausted:
            return _d("reply", last, False, None, rng, f"max {inp.max_concessions} concessions reached; holding £{last:.2f}")
        proposed = counter_price(floor, last, concession_weight(inp), step, floor, ceiling)
        if proposed >= last - EPS:
            return _d("reply", None, False, None, rng, "no room to discount")
        return _d("reply_and_offer", proposed, False, None, rng, f"discount request; proposing £{proposed:.2f}")

    auto_accept = max(floor, round(inp.list_price * inp.auto_accept_pct / 100, 2))
    if offer >= last - EPS:
        return _d("accept_offer", clamp(offer, floor, ceiling), False, None, rng, f"offer £{offer:.2f} meets the seller's £{last:.2f}")
    if offer >= auto_accept - EPS:
        return _d("accept_offer", clamp(offer, floor, ceiling), False, None, rng, f"offer £{offer:.2f} ≥ auto-accept £{auto_accept:.2f}")

    if offer >= floor - EPS:
        if exhausted:
            return _d("counter_offer", last, False, None, rng, f"max {inp.max_concessions} concessions reached; holding £{last:.2f}")
        counter = counter_price(offer, last, concession_weight(inp), step, floor, ceiling)
        if counter <= offer + EPS:
            return _d("accept_offer", clamp(offer, floor, ceiling), False, None, rng, "counter would not beat the offer")
        return _d("counter_offer", counter, False, None, rng, f"offer £{offer:.2f} ≥ floor; countering £{counter:.2f}")

    if offer < inp.list_price * DECLINE_BELOW_PCT / 100 - EPS:
        return _d("decline_offer", None, False, None, rng, f"offer £{offer:.2f} under {DECLINE_BELOW_PCT}% of list")
    return _d("counter_offer", floor, True, "below floor", rng, f"offer £{offer:.2f} below floor £{floor:.2f}")


def _without_transaction(d: Decision, inp: PolicyInput) -> Decision:
    """Offers need a Vinted transaction; without one the price goes in a plain reply."""
    if inp.has_transaction or d.action not in ("reply_and_offer", "counter_offer", "accept_offer", "decline_offer"):
        return d
    price = None if d.action == "decline_offer" else d.offer_price
    return Decision("reply", price, d.needs_human, d.human_reason, d.floor, d.ceiling, d.notes + ("no transaction: price goes in the reply",))


def decide(inp: PolicyInput) -> Decision:
    rng = price_range(inp.list_price, inp.floor_pct, inp.min_price, inp.max_price)

    if not inp.buyer_spoke_last:
        return _d("no_action", None, False, None, rng, "waiting for the buyer")
    if inp.intent in ("hostile", "spam_or_offplatform"):
        return _d("no_action", None, True, "hostile message" if inp.intent == "hostile" else "off-platform or spam", rng)
    if not inp.item_available:
        return _d("no_action", None, True, "item is no longer listed", rng)

    priced = inp.intent in ("haggle", "ready_to_buy") or inp.buyer_offer_is_open
    if priced and inp.item_reserved:
        d = _d("reply", None, True, "item is reserved", rng)
    elif priced and rng is None:
        d = _d("reply", None, True, "offer bounds conflict with the floor", rng)
    elif inp.intent == "haggle" and inp.buyer_offer is None and inp.missing_facts:
        # e.g. "do you do bundles?" with no bundle tiers: the seller answers, no discount offered.
        d = _d("ask_seller", None, True, "missing facts: " + ", ".join(inp.missing_facts), rng)
    elif inp.buyer_offer_is_open or inp.intent == "haggle":
        d = _haggle(inp, rng)  # type: ignore[arg-type]
    elif inp.intent == "ready_to_buy":
        d = _d("reserve", None, False, None, rng) if inp.has_transaction else _d("reply", None, False, None, rng, "no transaction to reserve")
    elif inp.missing_facts:
        d = _d("ask_seller", None, True, "missing facts: " + ", ".join(inp.missing_facts), rng)
    else:
        d = _d("reply", None, inp.intent == "other", "unclear message" if inp.intent == "other" else None, rng)

    d = _without_transaction(d, inp)
    if not d.needs_human and inp.confidence < LOW_CONFIDENCE:
        d = Decision(d.action, d.offer_price, True, "low classification confidence", d.floor, d.ceiling, d.notes)
    return d
