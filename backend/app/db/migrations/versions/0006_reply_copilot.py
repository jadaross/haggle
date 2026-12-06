"""reply co-pilot (H1-04): messages_log.edited

Revision ID: 0006_reply_copilot
Revises: 0005_facts
Create Date: 2026-12-06

"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0006_reply_copilot"
down_revision: Union[str, None] = "0005_facts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("messages_log", sa.Column("edited", sa.Boolean, nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("messages_log", "edited")
