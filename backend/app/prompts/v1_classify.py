"""
Buyer-message classifier for the next-action engine (H1-02). Runs on
`settings.model_classify` (Haiku class) with structured output.

It only labels the message. Prices and actions are decided in code
(app/services/negotiation_policy.py). Bump VERSION whenever SYSTEM, USER,
the examples or the schema change.
"""
from __future__ import annotations

from app.prompts import fact_keys
from app.prompts.v2_opening import describe_bundles, describe_history
from app.schemas.v2 import BundleTier, Item, Msg

VERSION = "v1_classify"

DESCRIPTION_LIMIT = 800

INTENTS = [
    "question",
    "haggle",
    "availability",
    "ready_to_buy",
    "logistics",
    "smalltalk",
    "hostile",
    "spam_or_offplatform",
    "other",
]

_FACTS = "\n".join(f"- {k}: {d}" for k, d in fact_keys.FACT_KEYS.items())

SYSTEM = f"""\
You label messages that buyers send to a UK second-hand clothing seller on a resale marketplace. You do not reply.

Pick the one intent that best describes the buyer's latest message(s):
- question: asks about the item itself (size, measurements, fit, flaws, material, authenticity, photos).
- haggle: asks for a lower price, names a price below the listed one, makes or answers an offer, asks for the lowest price or a discount (including bundle discounts).
- availability: asks whether the item is still available or still for sale.
- ready_to_buy: says they will buy it now, asks the seller to reserve or hold it, or says they have paid or are about to.
- logistics: postage, delivery, when it will be sent, collection.
- smalltalk: thanks, greetings, compliments, "ok", with no request.
- hostile: rude, abusive or threatening.
- spam_or_offplatform: asks to pay or talk outside the marketplace (PayPal, bank transfer, WhatsApp, phone, email, social media), shares contact details or links, or is spam or a scam.
- other: none of the above, or you can't tell.

If the message mixes intents, choose by this priority: spam_or_offplatform, hostile, haggle, ready_to_buy, question, logistics, availability, smalltalk, other.

sub_intents: short lowercase tags for everything the buyer asks about, e.g. "measurements", "postage_time", "bundle", "lowest_price", "photos". Empty if none.

missing_facts: fact keys (from the list below) the buyer asks about that are NOT answered by the item details or the known facts. Leave a key out if the description or the known facts already answer it. Only use keys from this list:
{_FACTS}

confidence: 0 to 1, how sure you are of the intent.

Examples (item: £30 jeans, description mentions "smoke-free home", no measurements):
- "would you take £3?" → haggle, sub_intents ["offer"], missing_facts []
- "what's the pit to pit?" → question, ["measurements"], ["measurements.pit_to_pit_cm"]
- "can you post today x" → logistics, ["postage_time"], ["postage"]
- "is this still available" → availability, [], []
- "do you do bundles" → haggle, ["bundle"], ["bundle"]
- "can I pay through PayPal" → spam_or_offplatform, ["payment"], []
- "is it from a smoke free home?" → question, ["smoke_pet_free"], [] (the description answers it)
- "I'll take it, can you reserve it for me?" → ready_to_buy, ["reserve"], []
- "lovely, thanks!" → smalltalk, [], []\
"""

OUTPUT_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "intent": {"type": "string", "enum": INTENTS},
        "sub_intents": {"type": "array", "items": {"type": "string"}},
        "missing_facts": {"type": "array", "items": {"type": "string", "enum": list(fact_keys.FACT_KEYS)}},
        "confidence": {"type": "number"},
    },
    "required": ["intent", "sub_intents", "missing_facts", "confidence"],
    "additionalProperties": False,
}

USER = """\
Item:
  Title: {title}
  Listed price: £{price:.2f}
  Brand: {brand}
  Size: {size}
  Condition: {condition}
  Description: {description}
  Bundle discounts: {bundles}

Known facts (already answered by the seller): {facts}

Conversation (oldest first):
{history}

Label the buyer's latest message(s).\
"""


def _or_dash(v: str | None) -> str:
    return (v or "").strip() or "-"


def build_user_prompt(
    *, item: Item, messages: list[Msg], fact_keys_known: list[str], bundle_tiers: list[BundleTier] | None = None
) -> str:
    description = (item.description or "").strip()
    if len(description) > DESCRIPTION_LIMIT:
        description = description[:DESCRIPTION_LIMIT].rstrip() + "…"
    return USER.format(
        title=item.title.strip(),
        price=item.price,
        brand=_or_dash(item.brand),
        size=_or_dash(item.size),
        condition=_or_dash(item.condition),
        description=description or "-",
        bundles=describe_bundles(bundle_tiers) if bundle_tiers else "unknown (the seller hasn't said)",
        facts=", ".join(sorted(set(fact_keys_known))) or "none",
        history=describe_history(messages),
    )
