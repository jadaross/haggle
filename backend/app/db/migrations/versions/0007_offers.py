"""offers executor (H1-05): offers.client_key/offer_request_id/updated_at, api_keys.negotiation

Revision ID: 0007_offers
Revises: 0006_reply_copilot
Create Date: 2026-12-06

"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0007_offers"
down_revision: Union[str, None] = "0006_reply_copilot"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("offers", sa.Column("client_key", sa.Text, nullable=True))
    op.add_column("offers", sa.Column("offer_request_id", sa.Text, nullable=True))
    op.add_column("offers", sa.Column("currency", sa.Text, nullable=False, server_default="GBP"))
    op.add_column("offers", sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.create_unique_constraint("uq_offers_client_key", "offers", ["api_key_hash", "client_key"])
    op.add_column(
        "api_keys",
        sa.Column("negotiation", postgresql.JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
    )


def downgrade() -> None:
    op.drop_column("api_keys", "negotiation")
    op.drop_constraint("uq_offers_client_key", "offers", type_="unique")
    for c in ("updated_at", "currency", "offer_request_id", "client_key"):
        op.drop_column("offers", c)
