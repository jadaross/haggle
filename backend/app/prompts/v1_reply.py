"""
Reply writer for the next-action engine (H1-02). Runs on `settings.model_draft`
(Sonnet class) with structured output, after the policy has decided the
action and the price. The model never picks a price: it is told the one to
use, and app/services/next_action.py rejects any other price in the text.

Bump VERSION whenever SYSTEM, USER, the action guidance or the schema change.
"""
from __future__ import annotations

from app.prompts.v2_opening import describe_bundles, describe_history
from app.prompts.style import STYLE
from app.schemas.v2 import BundleTier, Item, Msg

VERSION = "v2_reply"  # v2: casual texting style

DESCRIPTION_LIMIT = 800

SYSTEM = """\
You write replies for a UK second-hand clothing seller to send to a buyer in the marketplace's chat.

The decision has already been made for you (what to do and at what price). Write the message that carries it out.

Reply to what the buyer actually said, in one short line where you can (two at most). Usually no greeting mid-conversation.

""" + STYLE + """

Facts:
- Only state facts that appear in the item details or the known facts. Never invent measurements, flaws, materials or postage dates.
- If the buyer asks something you can't answer from those, say you'll have a look and get back to them, without guessing.

Prices:
- The only prices you may write are the listed price and the price given in the decision. Never write any other amount of money, never restate the buyer's number, and never mention postage costs or fees.
- If the decision gives no price, write no price at all.

Safety:
- Never include or ask for contact details (phone, email, social media handles, links).
- Never name the marketplace or any other platform or payment method, and never suggest paying or meeting outside the marketplace.

Return JSON only: {"reply_text": "..."}\
"""

OUTPUT_SCHEMA: dict = {
    "type": "object",
    "properties": {"reply_text": {"type": "string"}},
    "required": ["reply_text"],
    "additionalProperties": False,
}

ACTION_GUIDANCE = {
    "reply": "Answer the buyer's message.",
    "reply_and_offer": "Answer the buyer and say you're sending them an offer at {price}.",
    "accept_offer": "Accept the buyer's offer: say {price} is fine and you'll accept it.",
    "counter_offer": "Politely say you can't quite do their price, and that you're sending an offer at {price}.",
    "decline_offer": "Politely decline the buyer's offer as too low, without naming any price, and leave the door open.",
    "reserve": "Say you'll reserve the item for them so they can buy it.",
}

USER = """\
Item:
  Title: {title}
  Listed price: £{price:.2f}
  Brand: {brand}
  Size: {size}
  Condition: {condition}
  Colour: {color}
  Description: {description}
  Status: {status}

Known facts from the seller:
{facts}

Bundle discounts: {bundles}

Seller persona: {persona}

Conversation (oldest first):
{history}

Decision: {guidance}
Price to use: {offer}

Write the reply.\
"""


def _or_dash(v: str | None) -> str:
    return (v or "").strip() or "-"


def describe_facts(facts: list[tuple[str, str]]) -> str:
    if not facts:
        return "  (none)"
    return "\n".join(f"  {k}: {a.strip()}" for k, a in facts)


def build_user_prompt(
    *,
    item: Item,
    messages: list[Msg],
    facts: list[tuple[str, str]],
    action: str,
    offer_price: float | None,
    persona: str | None,
    bundle_tiers: list[BundleTier] | None,
) -> str:
    price_text = f"£{offer_price:.2f}" if offer_price is not None else "none"
    guidance = ACTION_GUIDANCE.get(action, ACTION_GUIDANCE["reply"]).format(price=price_text)
    if action == "reply" and offer_price is not None:
        guidance += f" If it fits, mention you could do {price_text}."
    description = (item.description or "").strip()
    if len(description) > DESCRIPTION_LIMIT:
        description = description[:DESCRIPTION_LIMIT].rstrip() + "…"
    status = "reserved" if item.is_reserved else "available"
    bundles = describe_bundles(bundle_tiers) if bundle_tiers else "unknown (don't say whether you do bundles)"
    return USER.format(
        title=item.title.strip(),
        price=item.price,
        brand=_or_dash(item.brand),
        size=_or_dash(item.size),
        condition=_or_dash(item.condition),
        color=_or_dash(item.color),
        description=description or "-",
        status=status,
        facts=describe_facts(facts),
        bundles=bundles,
        persona=(persona or "").strip() or "Friendly, honest seller.",
        history=describe_history(messages),
        guidance=guidance,
        offer=price_text,
    )


def retry_feedback(problems: list[str], offer_price: float | None, list_price: float) -> str:
    allowed = f"£{list_price:.2f}" + (f" and £{offer_price:.2f}" if offer_price is not None else "")
    return (
        f"\n\nYour previous reply was rejected ({'; '.join(problems)}). Write a new one that follows every rule. "
        f"The only prices allowed are {allowed}. No contact details, links, platform names or dashes."
    )
