"""next-action engine (H1-02): planned offers, linked to a conversation

Revision ID: 0004_next_action
Revises: 0003_inbox
Create Date: 2026-12-06

"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0004_next_action"
down_revision: Union[str, None] = "0003_inbox"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_STATUSES = "'sent','accepted','rejected','countered','expired'"
NEW_STATUSES = "'planned','sent','accepted','rejected','countered','expired'"


def upgrade() -> None:
    op.add_column("offers", sa.Column("conversation_id", sa.Text, nullable=True))
    op.add_column("offers", sa.Column("action", sa.Text, nullable=True))
    op.alter_column("offers", "transaction_id", existing_type=sa.Text, nullable=True)
    op.drop_constraint("ck_offers_status", "offers", type_="check")
    op.create_check_constraint("ck_offers_status", "offers", f"status IN ({NEW_STATUSES})")
    op.create_index("ix_offers_conversation", "offers", ["api_key_hash", "conversation_id"])


def downgrade() -> None:
    op.drop_index("ix_offers_conversation", table_name="offers")
    op.execute("DELETE FROM offers WHERE status = 'planned' OR transaction_id IS NULL")
    op.drop_constraint("ck_offers_status", "offers", type_="check")
    op.create_check_constraint("ck_offers_status", "offers", f"status IN ({OLD_STATUSES})")
    op.alter_column("offers", "transaction_id", existing_type=sa.Text, nullable=False)
    op.drop_column("offers", "action")
    op.drop_column("offers", "conversation_id")
