"""inbox store (H1-01): conversation origin/lead/last message, message dedup,
awaiting_seller / awaiting_buyer states

Revision ID: 0003_inbox
Revises: 0002_v2_core
Create Date: 2026-12-06

"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "0003_inbox"
down_revision: Union[str, None] = "0002_v2_core"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_STATES = "'opened','replied','negotiating','reserved','sold','lost','dormant'"
NEW_STATES = "'opened','replied','awaiting_seller','awaiting_buyer','negotiating','reserved','sold','lost','dormant'"


def upgrade() -> None:
    op.add_column("conversations", sa.Column("item_ids", JSONB, nullable=True))
    op.add_column("conversations", sa.Column("origin", sa.Text, nullable=False, server_default="unknown"))
    op.add_column("conversations", sa.Column("lead_id", sa.Text, nullable=True))
    op.add_column("conversations", sa.Column("last_msg_id", sa.Text, nullable=True))
    op.drop_constraint("ck_conversations_state", "conversations", type_="check")
    op.create_check_constraint("ck_conversations_state", "conversations", f"state IN ({NEW_STATES})")
    op.create_check_constraint(
        "ck_conversations_origin", "conversations", "origin IN ('haggle_lead','buyer_initiated','unknown')"
    )

    op.add_column("messages_log", sa.Column("vinted_message_id", sa.Text, nullable=True))
    op.add_column("messages_log", sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index(
        "uq_messages_log_vinted_id",
        "messages_log",
        ["api_key_hash", "conversation_id", "vinted_message_id"],
        unique=True,
        postgresql_where=sa.text("vinted_message_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_messages_log_vinted_id", table_name="messages_log")
    op.drop_column("messages_log", "sent_at")
    op.drop_column("messages_log", "vinted_message_id")
    op.drop_constraint("ck_conversations_origin", "conversations", type_="check")
    op.drop_constraint("ck_conversations_state", "conversations", type_="check")
    op.execute("UPDATE conversations SET state = 'replied' WHERE state IN ('awaiting_seller','awaiting_buyer')")
    op.create_check_constraint("ck_conversations_state", "conversations", f"state IN ({OLD_STATES})")
    op.drop_column("conversations", "last_msg_id")
    op.drop_column("conversations", "lead_id")
    op.drop_column("conversations", "origin")
    op.drop_column("conversations", "item_ids")
