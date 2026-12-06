"""
v2 opening/first-reply prompt (H0-07).

Built from the real normalised Item/Buyer (no stubs, bug B1). Claude returns
structured JSON (OUTPUT_SCHEMA); app/services/drafts.py checks the floor and
the content rules and regenerates once with `retry_feedback` if needed.

Bump VERSION whenever SYSTEM, USER or the schema changes.
"""
from __future__ import annotations

from app.prompts.style import STYLE
from app.schemas.v2 import BundleTier, Buyer, Item, Msg

VERSION = "v3_opening"  # v3: casual texting style (app/prompts/style.py)
# H1-06: drafts that carry cross-sell suggestions get CROSS_SELL appended; they're recorded as this version.
VERSION_CROSS_SELL = "v3_opening+xsell"

CROSS_SELL = """

Other items of yours in the same size: {suggestions}
If it fits naturally, you may mention ONE of them in a few words (for example "also got a similar top in S if you want a look"). Don't name their prices. It's fine not to mention them.\
"""

DESCRIPTION_LIMIT = 600
HISTORY_LIMIT = 10
HIGH_DEMAND_FAVOURITES = 5
EXPERIENCED_FEEDBACK = 3

SYSTEM = """\
You write short messages for a UK second-hand clothing seller to send to a buyer who favourited one of their things.

The buyer knows why you're messaging: don't say they liked or favourited it. Just mention the thing casually and say it's there if they want it (and that you're open to offers when there's room).
If the conversation below already has messages, reply naturally to the latest one instead.
Do not name the marketplace or app.

""" + STYLE + """


Pricing:
- Never offer, suggest or imply a price below the floor price given to you.
- If there is room to negotiate you may say you're open to offers, or offer a specific price at or above the floor.
- If there is no room, just say it's still available.
- Only mention bundle discounts if they are listed.

Safety:
- Never ask for or include contact details (phone, email, social media handles, links) or mention other platforms.
- Never suggest paying or meeting outside the marketplace.
- Don't invent facts about the item that aren't in the details given.

Return JSON only:
- message_text: the message to send.
- mentions_price: true if the message names any price, discount or amount of money.
- implied_price: the price in pounds the message offers or implies for this one item, or null if it implies none.\
"""

OUTPUT_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "message_text": {"type": "string"},
        "mentions_price": {"type": "boolean"},
        "implied_price": {"type": ["number", "null"]},
    },
    "required": ["message_text", "mentions_price", "implied_price"],
    "additionalProperties": False,
}

USER = """\
Item:
  Title: {title}
  Listed price: £{price:.2f}
  Brand: {brand}
  Size: {size}
  Condition: {condition}
  Category: {category}
  Colour: {color}
  Description: {description}
  Demand: {demand}

Floor price (lowest acceptable): £{floor_price:.2f}
Room to negotiate: {room}
Bundle discounts: {bundles}

Buyer: {buyer}

Seller persona: {persona}

Conversation so far:
{history}

Write the message.\
"""


def floor_price(price: float, floor_pct: int) -> float:
    return round(price * floor_pct / 100, 2)


def describe_demand(favourite_count: int | None) -> str:
    if favourite_count is None:
        return "unknown"
    if favourite_count >= HIGH_DEMAND_FAVOURITES:
        return f"lots of interest ({favourite_count} favourites)"
    return f"some interest ({favourite_count} favourites)"


def describe_buyer(buyer: Buyer) -> str:
    n = buyer.feedback_count
    if n is None:
        return "no profile details"
    if n < EXPERIENCED_FEEDBACK:
        return f"new member ({n} reviews)"
    rating = f", rated {buyer.feedback_rating:.1f}/5" if buyer.feedback_rating is not None else ""
    return f"experienced buyer ({n} reviews{rating})"


def describe_bundles(tiers: list[BundleTier] | None) -> str:
    if not tiers:
        return "none"
    parts = [f"{t.min_items}+ items {t.discount_pct:g}% off" for t in sorted(tiers, key=lambda t: t.min_items)]
    return ", ".join(parts)


def describe_history(messages: list[Msg] | None) -> str:
    useful = [m for m in (messages or []) if m.role in ("buyer", "seller") and m.kind in ("text", "offer")]
    if not useful:
        return "(no messages yet)"
    lines = []
    for m in useful[-HISTORY_LIMIT:]:
        text = m.text.strip()
        if m.kind == "offer" and m.offer is not None:
            text = f"[offer £{m.offer.price:.2f}] {text}".strip()
        lines.append(f"  {m.role}: {text}")
    return "\n".join(lines)


def _or_dash(v: str | None) -> str:
    return (v or "").strip() or "-"


def build_user_prompt(
    *,
    item: Item,
    buyer: Buyer,
    floor_pct: int,
    persona: str | None,
    bundle_tiers: list[BundleTier] | None,
    messages: list[Msg] | None,
    suggestions: list[Item] | None = None,
) -> str:
    fp = floor_price(item.price, floor_pct)
    room_amount = item.price - fp
    room = f"yes, up to £{room_amount:.2f} off" if room_amount >= max(1.0, item.price * 0.05) else "no, priced to sell"
    description = (item.description or "").strip()
    if len(description) > DESCRIPTION_LIMIT:
        description = description[:DESCRIPTION_LIMIT].rstrip() + "…"
    return USER.format(
        title=item.title.strip(),
        price=item.price,
        brand=_or_dash(item.brand),
        size=_or_dash(item.size),
        condition=_or_dash(item.condition),
        category=_or_dash(item.category),
        color=_or_dash(item.color),
        description=description or "-",
        demand=describe_demand(item.favourite_count),
        floor_price=fp,
        room=room,
        bundles=describe_bundles(bundle_tiers),
        buyer=describe_buyer(buyer),
        persona=_or_dash(persona) if persona else "Friendly, honest seller.",
        history=describe_history(messages),
    ) + (CROSS_SELL.format(suggestions=describe_suggestions(suggestions)) if suggestions else "")


def describe_suggestions(items: list[Item]) -> str:
    return "; ".join(
        f"{i.title.strip()}" + (f" ({i.brand.strip()})" if (i.brand or "").strip() else "") for i in items[:2]
    )


def retry_feedback(reason: str, floor: float) -> str:
    return (
        f"\n\nYour previous draft was rejected ({reason}). Write a new one that follows every rule. "
        f"Do not mention any price below £{floor:.2f}, and include no contact details or links."
    )
