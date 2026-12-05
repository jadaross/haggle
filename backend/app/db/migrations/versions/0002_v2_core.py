"""v2 core: items, buyers, leads, conversations, messages_log, offers,
item_facts, price_changes, actions_audit; api_keys.bundle_tiers (H0-07)

Revision ID: 0002_v2_core
Revises: 0001
Create Date: 2026-12-05

"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision: str = "0002_v2_core"
down_revision: Union[str, None] = "0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

NOW = sa.text("now()")
UUID_PK = lambda: sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()"))  # noqa: E731
TS = lambda name, nullable=False: sa.Column(  # noqa: E731
    name, sa.DateTime(timezone=True), nullable=nullable, server_default=None if nullable else NOW
)


def upgrade() -> None:
    op.add_column("api_keys", sa.Column("bundle_tiers", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")))

    op.create_table(
        "items",
        sa.Column("api_key_hash", sa.Text, primary_key=True),
        sa.Column("item_id", sa.Text, primary_key=True),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("price_minor", sa.Integer, nullable=False),
        sa.Column("currency", sa.Text, nullable=False, server_default="GBP"),
        sa.Column("brand", sa.Text),
        sa.Column("size", sa.Text),
        sa.Column("condition", sa.Text),
        sa.Column("description", sa.Text),
        sa.Column("category", sa.Text),
        sa.Column("color", sa.Text),
        sa.Column("photos", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("url", sa.Text),
        sa.Column("favourite_count", sa.Integer),
        sa.Column("view_count", sa.Integer),
        sa.Column("listed_at", sa.Text),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
        TS("first_seen_at"),
        TS("last_seen_at"),
        sa.CheckConstraint("status IN ('active','reserved','sold','hidden','closed')", name="ck_items_status"),
    )

    op.create_table(
        "buyers",
        sa.Column("api_key_hash", sa.Text, primary_key=True),
        sa.Column("buyer_id", sa.Text, primary_key=True),
        sa.Column("login", sa.Text),
        sa.Column("feedback_count", sa.Integer),
        sa.Column("feedback_rating", sa.Numeric(3, 2)),
        sa.Column("item_count", sa.Integer),
        sa.Column("city", sa.Text),
        sa.Column("last_logged_in_at", sa.Text),
        sa.Column("is_past_buyer", sa.Boolean, nullable=False, server_default=sa.false()),
        TS("first_seen_at"),
    )

    op.create_table(
        "leads",
        UUID_PK(),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("notification_id", sa.Text, nullable=False),
        sa.Column("item_id", sa.Text),
        sa.Column("buyer_id", sa.Text),
        sa.Column("state", sa.Text, nullable=False, server_default="received"),
        sa.Column("reason", sa.Text),
        sa.Column("conversation_id", sa.Text),
        sa.Column("transaction_id", sa.Text),
        sa.Column("draft", JSONB),
        TS("created_at"),
        TS("updated_at"),
        sa.UniqueConstraint("api_key_hash", "notification_id", name="uq_leads_key_notification"),
    )
    op.create_index("ix_leads_api_key_hash", "leads", ["api_key_hash"])

    op.create_table(
        "conversations",
        sa.Column("api_key_hash", sa.Text, primary_key=True),
        sa.Column("conversation_id", sa.Text, primary_key=True),
        sa.Column("item_id", sa.Text),
        sa.Column("buyer_id", sa.Text),
        sa.Column("transaction_id", sa.Text),
        sa.Column("state", sa.Text, nullable=False, server_default="opened"),
        TS("last_buyer_msg_at", nullable=True),
        TS("last_seller_msg_at", nullable=True),
        TS("updated_at"),
        sa.CheckConstraint(
            "state IN ('opened','replied','negotiating','reserved','sold','lost','dormant')",
            name="ck_conversations_state",
        ),
    )

    op.create_table(
        "messages_log",
        UUID_PK(),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("conversation_id", sa.Text),
        sa.Column("direction", sa.Text, nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("text", sa.Text),
        sa.Column("offer_price_minor", sa.Integer),
        sa.Column("generated_by", sa.Text, nullable=False, server_default="human"),
        sa.Column("prompt_version", sa.Text),
        TS("created_at"),
        sa.CheckConstraint("direction IN ('in','out')", name="ck_messages_log_direction"),
        sa.CheckConstraint("generated_by IN ('human','haggle')", name="ck_messages_log_generated_by"),
    )
    op.create_index("ix_messages_log_api_key_hash", "messages_log", ["api_key_hash"])
    op.create_index("ix_messages_log_conversation_id", "messages_log", ["conversation_id"])

    op.create_table(
        "offers",
        UUID_PK(),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("transaction_id", sa.Text, nullable=False),
        sa.Column("direction", sa.Text, nullable=False),
        sa.Column("price_minor", sa.Integer, nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        TS("created_at"),
        sa.CheckConstraint("direction IN ('seller','buyer')", name="ck_offers_direction"),
        sa.CheckConstraint(
            "status IN ('sent','accepted','rejected','countered','expired')", name="ck_offers_status"
        ),
    )
    op.create_index("ix_offers_api_key_hash", "offers", ["api_key_hash"])

    op.create_table(
        "item_facts",
        UUID_PK(),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("item_id", sa.Text, nullable=False),
        sa.Column("question_key", sa.Text, nullable=False),
        sa.Column("answer", sa.Text, nullable=False),
        sa.Column("source", sa.Text, nullable=False),
        TS("updated_at"),
        sa.CheckConstraint("source IN ('seller','description','inferred')", name="ck_item_facts_source"),
    )
    op.create_index("ix_item_facts_api_key_hash", "item_facts", ["api_key_hash"])

    op.create_table(
        "price_changes",
        UUID_PK(),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("item_id", sa.Text, nullable=False),
        sa.Column("old_price_minor", sa.Integer, nullable=False),
        sa.Column("new_price_minor", sa.Integer, nullable=False),
        sa.Column("reason", sa.Text),
        sa.Column("rule_id", sa.Text),
        sa.Column("status", sa.Text, nullable=False, server_default="planned"),
        TS("planned_for", nullable=True),
        TS("executed_at", nullable=True),
        sa.CheckConstraint(
            "status IN ('planned','dry_run','executed','reverted')", name="ck_price_changes_status"
        ),
    )
    op.create_index("ix_price_changes_api_key_hash", "price_changes", ["api_key_hash"])

    op.create_table(
        "actions_audit",
        UUID_PK(),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("entry_id", sa.Text, nullable=False),
        sa.Column("ts", sa.DateTime(timezone=True), nullable=False),
        sa.Column("type", sa.Text, nullable=False),
        sa.Column("key", sa.Text),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("reason", sa.Text),
        sa.Column("summary", sa.Text),
        sa.Column("http_status", sa.Integer),
        sa.Column("duration_ms", sa.Integer),
        sa.Column("entry", JSONB, nullable=False),
        TS("received_at"),
        sa.UniqueConstraint("api_key_hash", "entry_id", name="uq_actions_audit_entry"),
    )
    op.create_index("ix_actions_audit_api_key_hash", "actions_audit", ["api_key_hash"])


def downgrade() -> None:
    for t in (
        "actions_audit",
        "price_changes",
        "item_facts",
        "offers",
        "messages_log",
        "conversations",
        "leads",
        "buyers",
        "items",
    ):
        op.drop_table(t)
    op.drop_column("api_keys", "bundle_tiers")
