"""
v2 offer note (H1-06): the short message that goes with a private seller offer,
sent to a favouriter who didn't answer the opener (the favourite ladder's step 2).

The offer price is decided in the extension (floor, discount, Vinted's range);
the model only writes the note and may name no other price. Same output schema
as v2_opening, so the same floor and content checks apply.

Bump VERSION whenever SYSTEM, USER or the schema changes.
"""
from __future__ import annotations

from app.prompts.v2_opening import OUTPUT_SCHEMA, _or_dash, describe_history  # noqa: F401  (OUTPUT_SCHEMA re-exported)
from app.schemas.v2 import Item, Msg

VERSION = "v2_offer_note"

SYSTEM = """\
You write a one-line note for a UK second-hand clothing seller. The seller has just sent a private discounted offer to a buyer who favourited the item and didn't reply to an earlier message.

Style:
- One short sentence, two at most. Warm and low-pressure, like a real person texting. No "Hey" if the conversation already has messages.
- Casual British English. No em dashes or en dashes. At most one exclamation mark. One emoji at most.
- Don't repeat the earlier message, don't chase or guilt the buyer, and don't say the offer expires.
- Do not name the marketplace or app.

Prices:
- The only price you may write is the offer price given to you. You don't have to write it at all ("sent you a little discount" is fine).
- Never write any other amount or percentage.

Safety:
- Never include or ask for contact details (phone, email, social media handles, links) or mention other platforms or payment outside the marketplace.

Return JSON only:
- message_text: the note.
- mentions_price: true if the note names any price, discount or amount of money.
- implied_price: the offer price if the note names it, else null.\
"""

USER = """\
Item: {title} (listed at £{price:.2f}, size {size})
Offer just sent: £{offer:.2f}

Seller persona: {persona}

Conversation so far:
{history}

Write the note.\
"""


def build_user_prompt(*, item: Item, offer_price: float, persona: str | None, messages: list[Msg] | None) -> str:
    return USER.format(
        title=item.title.strip(),
        price=item.price,
        size=_or_dash(item.size),
        offer=offer_price,
        persona=_or_dash(persona) if persona else "Friendly, honest seller.",
        history=describe_history(messages),
    )


def retry_feedback(reason: str, offer_price: float) -> str:
    return (
        f"\n\nYour previous note was rejected ({reason}). Write a new one that follows every rule. "
        f"The only price allowed is £{offer_price:.2f}. No contact details, links or platform names."
    )
