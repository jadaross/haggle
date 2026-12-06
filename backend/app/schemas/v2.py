"""
v2 API contract (H0-07).

`Item`, `Buyer` and `Msg` are the extension's normalised models (H0-03, H0-04)
field-for-field, camelCase on the wire. They forbid unknown fields so the two
sides can't drift silently: `scripts/export_schemas.py` writes them to
`docs/schemas/*.json`, and the extension tests validate their fixtures against
those files. Change a model here → re-export → update the extension.

Request/response envelopes (lead_id, seller, …) are snake_case, as in the ticket.
"""
from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

def _vinted_id():
    return Field(..., min_length=1, max_length=32, pattern=r"^\d+$")


class _Wire(BaseModel):
    """camelCase on the wire, snake_case in Python, unknown fields rejected."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Item(_Wire):
    """Normalised listing (extension lib/items.js)."""

    model_config = ConfigDict(title="Item")

    id: str = _vinted_id()
    title: str = Field(..., min_length=1, max_length=300)
    price: float = Field(..., gt=0, le=100000, description="Major units (pounds). Never 0: unknown price means no Item.")
    currency: Literal["GBP"]
    brand: str | None = Field(..., max_length=200)
    size: str | None = Field(..., max_length=100)
    condition: str | None = Field(..., max_length=100, description='wardrobe `status`, e.g. "Good"')
    description: str | None = Field(..., max_length=10000)
    category: str | None = Field(..., max_length=200)
    color: str | None = Field(..., max_length=100)
    photos: list[str] = Field(..., max_length=5)
    url: str = Field(..., max_length=500)
    favourite_count: int | None = Field(..., ge=0)
    view_count: int | None = Field(..., ge=0)
    is_reserved: bool
    is_hidden: bool
    is_closed: bool
    listed_at: str | None = Field(..., max_length=40)


class Buyer(_Wire):
    """Normalised user who favourited / messages (extension lib/buyers.js). Missing data is null."""

    model_config = ConfigDict(title="Buyer")

    id: str = _vinted_id()
    login: str | None = Field(..., max_length=100)
    feedback_count: int | None = Field(..., ge=0)
    feedback_rating: float | None = Field(..., ge=0, le=5)
    item_count: int | None = Field(..., ge=0)
    city: str | None = Field(..., max_length=100)
    last_logged_in_at: str | None = Field(..., max_length=40)
    is_past_buyer: bool


class MsgOffer(_Wire):
    model_config = ConfigDict(title="MsgOffer")

    price: float = Field(..., ge=0, le=100000)
    currency: str = Field(..., max_length=8)
    original_price: float | None = Field(default=None, ge=0, le=100000)
    # H1-05: buyer offer requests carry an id and a numeric status (10 pending, 20 accepted, 30 declined);
    # `current` is false once a newer offer replaced it.
    offer_request_id: str | None = Field(default=None, max_length=32)
    status: int | None = Field(default=None, ge=0, le=1000)
    current: bool | None = None


class Msg(_Wire):
    """One conversation message, normalised from either messaging shape (extension lib/messages.js)."""

    model_config = ConfigDict(title="Msg")

    id: str | None = Field(..., max_length=64)
    conversation_id: str = Field(..., min_length=1, max_length=64)
    sender_id: str | None = Field(..., max_length=32)
    role: Literal["buyer", "seller", "system"]
    kind: Literal["text", "offer", "system", "other"]
    text: str = Field(..., max_length=4000)
    offer: MsgOffer | None = None
    created_at: str = Field(..., max_length=40, description="ISO 8601")


# ── Envelopes ────────────────────────────────────────────────────────────────


class BundleTier(BaseModel):
    model_config = ConfigDict(extra="forbid")

    min_items: int = Field(..., ge=2, le=20)
    discount_pct: float = Field(..., gt=0, le=50)


class SellerConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    floor_pct: int = Field(..., ge=50, le=100)
    persona: str | None = Field(default=None, max_length=500)
    bundle_tiers: list[BundleTier] | None = Field(default=None, max_length=5)
    voice_examples: list[Annotated[str, Field(max_length=300)]] | None = Field(
        default=None, max_length=10, description="The seller's own past messages; drafts match their voice."
    )


class ConversationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    messages: list[Msg] = Field(default_factory=list, max_length=100)


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lead_id: str = Field(..., min_length=1, max_length=100, description="Idempotency key (the notification id)")
    item: Item
    buyer: Buyer
    conversation: ConversationIn | None = None
    seller: SellerConfig
    # H1-06
    variant: Literal["opener", "offer_note", "bundle_opener"] = Field(
        default="opener",
        description="opener (v2_opening) · offer_note (v2_offer_note: the note with a ladder offer, needs offer_price) · "
        "bundle_opener (v2_bundle_opener: several favourited items, needs items)",
    )
    offer_price: float | None = Field(default=None, gt=0, le=100000, description="offer_note: the offer just sent, in pounds")
    items: list[Item] | None = Field(default=None, max_length=10, description="bundle_opener: every favourited item (item = the dearest)")
    suggestions: list[Item] | None = Field(
        default=None, max_length=2, description="opener: other active items in the same size the message may mention (cross-sell)"
    )

    @model_validator(mode="after")
    def _variant_fields(self):
        if self.variant == "offer_note" and self.offer_price is None:
            raise ValueError("offer_note needs offer_price")
        if self.variant == "bundle_opener" and len(self.items or []) < 2:
            raise ValueError("bundle_opener needs at least 2 items")
        return self


class DraftResponse(BaseModel):
    message_text: str
    intended_discount_pct: float | None
    reasoning: str
    prompt_version: str
    model: str


class UpsertItemsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[Item] = Field(..., max_length=500)


class UpsertBuyersRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    buyers: list[Buyer] = Field(..., max_length=500)


class UpsertResponse(BaseModel):
    upserted: int


ConvState = Literal["opened", "awaiting_seller", "awaiting_buyer", "negotiating", "reserved", "sold", "lost", "dormant"]


class ConversationUpsert(_Wire):
    """A conversation from the extension's inbox store (lib/conversations.js, H1-01)."""

    id: str = Field(..., min_length=1, max_length=64)
    item_ids: list[str] = Field(default_factory=list, max_length=20)
    buyer_id: str | None = Field(default=None, max_length=32)
    transaction_id: str | None = Field(default=None, max_length=32)
    state: ConvState
    last_buyer_msg_at: str | None = Field(default=None, max_length=40)
    last_seller_msg_at: str | None = Field(default=None, max_length=40)
    last_msg_id: str | None = Field(default=None, max_length=64)
    origin: Literal["haggle_lead", "buyer_initiated", "unknown"] = "unknown"
    lead_id: str | None = Field(default=None, max_length=100)


class UpsertConversationsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    conversations: list[ConversationUpsert] = Field(..., max_length=200)


class AppendMessagesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    messages: list[Msg] = Field(..., max_length=500)
    # H1-04: a reply Haggle drafted and the guard sent. Applies to the seller messages in this batch;
    # with draft_id the stored next-action draft row is completed instead of adding a second row.
    generated_by: Literal["human", "haggle"] = "human"
    edited: bool = False
    draft_id: str | None = Field(default=None, max_length=64)


class AppendResponse(BaseModel):
    received: int
    appended: int


class AuditEntry(BaseModel):
    """A guard audit entry (extension lib/guard.js). Extra keys are kept in the stored JSON."""

    model_config = ConfigDict(extra="allow")

    id: str = Field(..., min_length=1, max_length=100)
    ts: int = Field(..., ge=0, description="epoch ms")
    type: str = Field(..., max_length=100)
    key: str | None = Field(default=None, max_length=300)
    status: str = Field(..., max_length=50)
    reason: str | None = Field(default=None, max_length=200)
    summary: str | None = Field(default=None, max_length=1000)
    payload: Any = None
    httpStatus: int | None = None
    durationMs: int | None = None


class AuditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entries: list[AuditEntry] = Field(..., max_length=500)


class AuditResponse(BaseModel):
    received: int
    inserted: int


class ItemOverride(BaseModel):
    model_config = ConfigDict(extra="forbid")

    floor_pct: int | None = Field(default=None, ge=50, le=100)
    auto_accept_pct: int | None = Field(default=None, ge=50, le=100)


class NegotiationSettings(BaseModel):
    """H1-05: mirrored from the extension's sync settings (the extension is the source of truth)."""

    model_config = ConfigDict(extra="forbid")

    auto_accept_pct: int = Field(default=95, ge=50, le=100)
    max_concessions: int = Field(default=3, ge=0, le=10)
    round_to: float = Field(default=0.5, ge=0, le=5)
    item_overrides: dict[str, ItemOverride] = Field(default_factory=dict, max_length=1000)


class SettingsOut(BaseModel):
    floor_pct: int
    seller_persona: str | None
    daily_limit: int
    bundle_tiers: list[BundleTier]
    hard_daily_cap: int
    negotiation: NegotiationSettings


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    floor_pct: int | None = Field(default=None, ge=50, le=100)
    seller_persona: str | None = Field(default=None, max_length=500)
    daily_limit: int | None = Field(default=None, ge=1, le=50)
    bundle_tiers: list[BundleTier] | None = Field(default=None, max_length=5)
    negotiation: NegotiationSettings | None = None


# ── Offers (H1-05) ───────────────────────────────────────────────────────────


class OfferUpsert(_Wire):
    """An offer Haggle planned, sent or answered (extension lib/negotiator.js). `key` is the guard idempotency key."""

    key: str = Field(..., min_length=1, max_length=200)
    conversation_id: str | None = Field(default=None, max_length=64)
    transaction_id: str | None = Field(default=None, max_length=32)
    direction: Literal["seller", "buyer"]
    action: str | None = Field(default=None, max_length=40)
    price: float = Field(..., ge=0, le=100000)
    currency: str = Field(default="GBP", max_length=8)
    status: Literal["planned", "sent", "accepted", "rejected", "countered", "expired"]
    offer_request_id: str | None = Field(default=None, max_length=32)


class UpsertOffersRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    offers: list[OfferUpsert] = Field(..., max_length=200)


# ── Next action (H1-02) ──────────────────────────────────────────────────────

Intent = Literal[
    "question", "haggle", "availability", "ready_to_buy", "logistics", "smalltalk", "hostile", "spam_or_offplatform", "other"
]
NextActionKind = Literal[
    "reply", "reply_and_offer", "accept_offer", "counter_offer", "decline_offer", "reserve", "ask_seller", "no_action"
]


class FactIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question_key: str = Field(..., min_length=1, max_length=100)
    answer: str = Field(..., min_length=1, max_length=1000)


class NextActionSeller(BaseModel):
    model_config = ConfigDict(extra="forbid")

    floor_pct: int = Field(..., ge=50, le=100)
    auto_accept_pct: int = Field(default=95, ge=50, le=100)
    persona: str | None = Field(default=None, max_length=500)
    bundle_tiers: list[BundleTier] | None = Field(default=None, max_length=5)
    max_concessions: int = Field(default=3, ge=0, le=10)
    round_to: float = Field(default=0.5, ge=0, le=5)
    voice_examples: list[Annotated[str, Field(max_length=300)]] | None = Field(
        default=None, max_length=10, description="The seller's own past messages; drafts match their voice."
    )


class OfferBounds(BaseModel):
    """`vinted.sellerOfferOptions(tid)` → seller_offer_options min/max, in pounds."""

    model_config = ConfigDict(extra="forbid")

    min_price: float = Field(..., ge=0, le=100000)
    max_price: float = Field(..., gt=0, le=100000)


class OpenOffer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    direction: Literal["buyer", "seller"]
    price: float = Field(..., gt=0, le=100000)
    offer_request_id: str | None = Field(default=None, max_length=64)


class NextActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item: Item
    buyer: Buyer
    messages: list[Msg] = Field(..., min_length=1, max_length=100)
    facts: list[FactIn] = Field(default_factory=list, max_length=50)
    seller: NextActionSeller
    offer_bounds: OfferBounds | None = None
    open_offer: OpenOffer | None = None
    transaction_id: str | None = Field(default=None, max_length=32, description="Needed for offers and reserve")


class NextActionResponse(BaseModel):
    intent: Intent
    sub_intents: list[str]
    action: NextActionKind
    reply_text: str | None
    offer_price: float | None
    missing_facts: list[str]
    needs_human: bool
    human_reason: str | None
    confidence: float
    reasoning: str
    prompt_version: str
    model: str
    draft_id: str | None = Field(description="messages_log row of the generated reply (not sent)")


# ── Item facts (H1-03) ───────────────────────────────────────────────────────


class FactOut(BaseModel):
    item_id: str = Field(description='"*" when the answer is a wardrobe-wide default')
    question_key: str
    answer: str
    source: Literal["seller", "description", "inferred"]
    updated_at: str | None


class FactPut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: str = Field(..., min_length=1, max_length=1000, description="Stored stripped of links/contacts, max 300 chars")


class FactExtractRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default="", max_length=300)
    description: str = Field(..., max_length=10000)


class FactExtractResponse(BaseModel):
    skipped: bool = Field(description="True when the description hasn't changed since the last extraction")
    facts: list[FactOut]


class PendingFact(BaseModel):
    item_id: str
    question_key: str
    first_asked_at: str
    ask_count: int
    conversation_ids: list[str]
