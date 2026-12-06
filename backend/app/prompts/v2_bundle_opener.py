"""
v2 bundle opener (H1-06): one message to a buyer who favourited several of the
seller's items within a few hours, instead of one message per item.

It may mention the seller's bundle discount tiers (as percentages) and the items'
listed prices, nothing else. Checked by drafts.check_bundle.

Bump VERSION whenever SYSTEM, USER or the schema changes.
"""
from __future__ import annotations

from app.prompts.v2_opening import _or_dash, describe_bundles, describe_buyer
from app.schemas.v2 import BundleTier, Buyer, Item

VERSION = "v2_bundle_opener"
MAX_ITEMS = 10

SYSTEM = """\
You write a short message for a UK second-hand clothing seller to a buyer who favourited several of their listings.

Style:
- 1 or 2 sentences, starting with "Hey!". Sound like a real person texting, not a salesperson.
- Casual British English. No em dashes or en dashes. At most one exclamation mark, after "Hey".
- Say you noticed they liked a few of your things. You may name one or two items briefly; don't list them all.
- Do not name the marketplace or app.

Prices:
- If bundle discounts are listed, mention the best fitting one as a percentage (for example "I do 10% off 2 or more").
- If no bundle discounts are listed, don't promise a discount; you may say you're happy to do a deal on a bundle.
- Never write any other price, amount or percentage.

Safety:
- Never include or ask for contact details (phone, email, social media handles, links) or mention other platforms or payment outside the marketplace.
- Don't invent facts about the items.

Return JSON only: {"message_text": "..."}\
"""

OUTPUT_SCHEMA: dict = {
    "type": "object",
    "properties": {"message_text": {"type": "string"}},
    "required": ["message_text"],
    "additionalProperties": False,
}

USER = """\
Items the buyer favourited:
{items}

Bundle discounts: {bundles}

Buyer: {buyer}

Seller persona: {persona}

Write the message.\
"""


def describe_items(items: list[Item]) -> str:
    lines = []
    for it in items[:MAX_ITEMS]:
        bits = [b for b in (_or_dash(it.brand), _or_dash(it.size)) if b != "-"]
        extra = f" ({', '.join(bits)})" if bits else ""
        lines.append(f"  - {it.title.strip()}{extra}, £{it.price:.2f}")
    return "\n".join(lines)


def build_user_prompt(*, items: list[Item], buyer: Buyer, persona: str | None, bundle_tiers: list[BundleTier] | None) -> str:
    return USER.format(
        items=describe_items(items),
        bundles=describe_bundles(bundle_tiers),
        buyer=describe_buyer(buyer),
        persona=_or_dash(persona) if persona else "Friendly, honest seller.",
    )


def retry_feedback(reason: str) -> str:
    return (
        f"\n\nYour previous message was rejected ({reason}). Write a new one that follows every rule. "
        "Only the listed bundle percentages may appear. No other prices, contact details, links or platform names."
    )
