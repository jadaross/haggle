"""item fact sheet (H1-03): one fact per (item, key), pending buyer questions,
description extraction hashes

Revision ID: 0005_facts
Revises: 0004_next_action
Create Date: 2026-12-06

"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision: str = "0005_facts"
down_revision: Union[str, None] = "0004_next_action"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_unique_constraint("uq_item_facts_key", "item_facts", ["api_key_hash", "item_id", "question_key"])
    op.create_table(
        "fact_requests",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("api_key_hash", sa.Text, nullable=False),
        sa.Column("item_id", sa.Text, nullable=False),
        sa.Column("question_key", sa.Text, nullable=False),
        sa.Column("conversation_ids", JSONB, nullable=False, server_default="[]"),
        sa.Column("first_asked_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("last_asked_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("api_key_hash", "item_id", "question_key", name="uq_fact_requests_key"),
    )
    op.create_table(
        "fact_extractions",
        sa.Column("api_key_hash", sa.Text, primary_key=True),
        sa.Column("item_id", sa.Text, primary_key=True),
        sa.Column("description_hash", sa.Text, nullable=False),
        sa.Column("extracted_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("fact_extractions")
    op.drop_table("fact_requests")
    op.drop_constraint("uq_item_facts_key", "item_facts", type_="unique")
