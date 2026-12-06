import uuid
from datetime import date, datetime

from sqlalchemy import BigInteger, Boolean, Date, DateTime, ForeignKey, Integer, Numeric, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import BYTEA, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.db.database import Base


class ApiKey(Base):
    __tablename__ = "api_keys"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    key_hash: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    label: Mapped[str | None] = mapped_column(Text, nullable=True)
    platform: Mapped[str] = mapped_column(Text, nullable=False, default="vinted_uk")
    seller_persona: Mapped[str | None] = mapped_column(Text, nullable=True)
    floor_pct: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    daily_limit: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    bundle_tiers: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)  # H0-07
    # H1-05 (0007): {auto_accept_pct, max_concessions, round_to, item_overrides: {item_id: {floor_pct, auto_accept_pct}}}
    negotiation: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    events: Mapped[list["FavouriteEvent"]] = relationship(back_populates="api_key_rel", foreign_keys="FavouriteEvent.api_key_hash", primaryjoin="ApiKey.key_hash == FavouriteEvent.api_key_hash")


class FavouriteEvent(Base):
    __tablename__ = "favourite_events"
    __table_args__ = (UniqueConstraint("platform", "notification_id", name="uq_platform_notification"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    platform: Mapped[str] = mapped_column(Text, nullable=False)
    notification_id: Mapped[str] = mapped_column(Text, nullable=False)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    buyer_id: Mapped[str] = mapped_column(Text, nullable=False)
    buyer_username: Mapped[str | None] = mapped_column(Text, nullable=True)
    item_id: Mapped[str] = mapped_column(Text, nullable=False)
    item_data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    buyer_data: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="received")
    detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())

    api_key_rel: Mapped["ApiKey | None"] = relationship(back_populates="events", foreign_keys=[api_key_hash], primaryjoin="ApiKey.key_hash == FavouriteEvent.api_key_hash")
    messages: Mapped[list["SentMessage"]] = relationship(back_populates="event")


class SentMessage(Base):
    __tablename__ = "sent_messages"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    favourite_event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("favourite_events.id"), nullable=False)
    message_text: Mapped[str] = mapped_column(Text, nullable=False)
    prompt_version: Mapped[str] = mapped_column(Text, nullable=False)
    claude_model: Mapped[str] = mapped_column(Text, nullable=False)
    input_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    output_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    generation_latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    vinted_conversation_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    event: Mapped["FavouriteEvent"] = relationship(back_populates="messages")


class DailyRateLimit(Base):
    __tablename__ = "daily_rate_limits"

    api_key_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    date: Mapped[date] = mapped_column(Date, primary_key=True)
    messages_sent: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


# ── LangGraph checkpoint tables (unused in V1, schema-ready for V2) ──────────

class LangGraphCheckpoint(Base):
    __tablename__ = "checkpoints"

    thread_id: Mapped[str] = mapped_column(Text, primary_key=True)
    checkpoint_ns: Mapped[str] = mapped_column(Text, primary_key=True, default="")
    checkpoint_id: Mapped[str] = mapped_column(Text, primary_key=True)
    parent_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    type: Mapped[str | None] = mapped_column(Text, nullable=True)
    checkpoint: Mapped[dict] = mapped_column(JSONB, nullable=False)
    metadata_: Mapped[dict] = mapped_column("metadata", JSONB, nullable=False, default=dict)


class LangGraphCheckpointBlob(Base):
    __tablename__ = "checkpoint_blobs"

    thread_id: Mapped[str] = mapped_column(Text, primary_key=True)
    checkpoint_ns: Mapped[str] = mapped_column(Text, primary_key=True, default="")
    channel: Mapped[str] = mapped_column(Text, primary_key=True)
    version: Mapped[str] = mapped_column(Text, primary_key=True)
    type: Mapped[str] = mapped_column(Text, nullable=False)
    blob: Mapped[bytes | None] = mapped_column(BYTEA, nullable=True)


class LangGraphCheckpointWrite(Base):
    __tablename__ = "checkpoint_writes"

    thread_id: Mapped[str] = mapped_column(Text, primary_key=True)
    checkpoint_ns: Mapped[str] = mapped_column(Text, primary_key=True, default="")
    checkpoint_id: Mapped[str] = mapped_column(Text, primary_key=True)
    task_id: Mapped[str] = mapped_column(Text, primary_key=True)
    idx: Mapped[int] = mapped_column(Integer, primary_key=True)
    channel: Mapped[str] = mapped_column(Text, nullable=False)
    type: Mapped[str | None] = mapped_column(Text, nullable=True)
    blob: Mapped[bytes] = mapped_column(BYTEA, nullable=False)


# ── v2 core (H0-07, migration 0002_v2_core) ──────────────────────────────────
# All keyed by api_key_hash. Money is integer minor units (pence).

class Item(Base):
    __tablename__ = "items"

    api_key_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    item_id: Mapped[str] = mapped_column(Text, primary_key=True)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    price_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(Text, nullable=False, default="GBP")
    brand: Mapped[str | None] = mapped_column(Text)
    size: Mapped[str | None] = mapped_column(Text)
    condition: Mapped[str | None] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    category: Mapped[str | None] = mapped_column(Text)
    color: Mapped[str | None] = mapped_column(Text)
    photos: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    url: Mapped[str | None] = mapped_column(Text)
    favourite_count: Mapped[int | None] = mapped_column(Integer)
    view_count: Mapped[int | None] = mapped_column(Integer)
    listed_at: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class Buyer(Base):
    __tablename__ = "buyers"

    api_key_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    buyer_id: Mapped[str] = mapped_column(Text, primary_key=True)
    login: Mapped[str | None] = mapped_column(Text)
    feedback_count: Mapped[int | None] = mapped_column(Integer)
    feedback_rating: Mapped[float | None] = mapped_column(Numeric(3, 2, asdecimal=False))
    item_count: Mapped[int | None] = mapped_column(Integer)
    city: Mapped[str | None] = mapped_column(Text)
    last_logged_in_at: Mapped[str | None] = mapped_column(Text)
    is_past_buyer: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class Lead(Base):
    __tablename__ = "leads"
    __table_args__ = (UniqueConstraint("api_key_hash", "notification_id", name="uq_leads_key_notification"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    notification_id: Mapped[str] = mapped_column(Text, nullable=False)
    item_id: Mapped[str | None] = mapped_column(Text)
    buyer_id: Mapped[str | None] = mapped_column(Text)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="received")
    reason: Mapped[str | None] = mapped_column(Text)
    conversation_id: Mapped[str | None] = mapped_column(Text)
    transaction_id: Mapped[str | None] = mapped_column(Text)
    draft: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class Conversation(Base):
    __tablename__ = "conversations"

    api_key_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    conversation_id: Mapped[str] = mapped_column(Text, primary_key=True)
    item_id: Mapped[str | None] = mapped_column(Text)
    buyer_id: Mapped[str | None] = mapped_column(Text)
    transaction_id: Mapped[str | None] = mapped_column(Text)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="opened")
    last_buyer_msg_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_seller_msg_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    item_ids: Mapped[list | None] = mapped_column(JSONB)
    origin: Mapped[str] = mapped_column(Text, nullable=False, default="unknown")  # haggle_lead / buyer_initiated / unknown
    lead_id: Mapped[str | None] = mapped_column(Text)
    last_msg_id: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class MessageLog(Base):
    __tablename__ = "messages_log"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    conversation_id: Mapped[str | None] = mapped_column(Text, index=True)
    direction: Mapped[str] = mapped_column(Text, nullable=False)  # in / out
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    text: Mapped[str | None] = mapped_column(Text)
    offer_price_minor: Mapped[int | None] = mapped_column(Integer)
    generated_by: Mapped[str] = mapped_column(Text, nullable=False, default="human")  # human / haggle
    prompt_version: Mapped[str | None] = mapped_column(Text)
    vinted_message_id: Mapped[str | None] = mapped_column(Text)  # unique per (key, conversation) when set
    edited: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)  # 0006: seller changed Haggle's draft
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class Offer(Base):
    __tablename__ = "offers"
    __table_args__ = (UniqueConstraint("api_key_hash", "client_key", name="uq_offers_client_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    transaction_id: Mapped[str | None] = mapped_column(Text)
    conversation_id: Mapped[str | None] = mapped_column(Text)  # 0004
    direction: Mapped[str] = mapped_column(Text, nullable=False)  # seller / buyer
    action: Mapped[str | None] = mapped_column(Text)  # next-action that planned it (0004)
    price_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)  # planned / sent / accepted / rejected / countered / expired
    client_key: Mapped[str | None] = mapped_column(Text)  # 0007: the extension's guard key, unique per api key
    offer_request_id: Mapped[str | None] = mapped_column(Text)  # 0007: the buyer offer request it answered
    currency: Mapped[str] = mapped_column(Text, nullable=False, default="GBP")  # 0007
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class ItemFact(Base):
    __tablename__ = "item_facts"
    __table_args__ = (UniqueConstraint("api_key_hash", "item_id", "question_key", name="uq_item_facts_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    item_id: Mapped[str] = mapped_column(Text, nullable=False)
    question_key: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)  # seller / description / inferred
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class PriceChange(Base):
    __tablename__ = "price_changes"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    item_id: Mapped[str] = mapped_column(Text, nullable=False)
    old_price_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    new_price_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    rule_id: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="planned")  # planned / dry_run / executed / reverted
    planned_for: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ActionAudit(Base):
    """Mirror of a guard audit entry (extension lib/guard.js, H0-01)."""

    __tablename__ = "actions_audit"
    __table_args__ = (UniqueConstraint("api_key_hash", "entry_id", name="uq_actions_audit_entry"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    entry_id: Mapped[str] = mapped_column(Text, nullable=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    type: Mapped[str] = mapped_column(Text, nullable=False)
    key: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    summary: Mapped[str | None] = mapped_column(Text)
    http_status: Mapped[int | None] = mapped_column(Integer)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    entry: Mapped[dict] = mapped_column(JSONB, nullable=False)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class FactRequest(Base):
    """A question buyers asked about an item that has no answer yet (H1-03, migration 0005)."""

    __tablename__ = "fact_requests"
    __table_args__ = (UniqueConstraint("api_key_hash", "item_id", "question_key", name="uq_fact_requests_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    api_key_hash: Mapped[str] = mapped_column(Text, nullable=False)
    item_id: Mapped[str] = mapped_column(Text, nullable=False)
    question_key: Mapped[str] = mapped_column(Text, nullable=False)
    conversation_ids: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    first_asked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    last_asked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class FactExtraction(Base):
    """Hash of the description facts were last extracted from (H1-03)."""

    __tablename__ = "fact_extractions"

    api_key_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    item_id: Mapped[str] = mapped_column(Text, primary_key=True)
    description_hash: Mapped[str] = mapped_column(Text, nullable=False)
    extracted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
