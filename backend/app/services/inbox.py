"""
Inbox store sync (H1-01): conversations from the extension's inbox watcher and
the buyer/seller messages in them. Only text and offers are stored, no photos.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import func

from app.db.models import Conversation, MessageLog
from app.schemas.v2 import ConversationUpsert, Msg


def _ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


async def upsert_conversations(db: AsyncSession, key_hash: str, convs: list[ConversationUpsert]) -> int:
    if not convs:
        return 0
    rows = list(
        {
            c.id: dict(
                api_key_hash=key_hash,
                conversation_id=c.id,
                item_id=c.item_ids[0] if c.item_ids else None,
                item_ids=c.item_ids,
                buyer_id=c.buyer_id,
                transaction_id=c.transaction_id,
                state=c.state,
                last_buyer_msg_at=_ts(c.last_buyer_msg_at),
                last_seller_msg_at=_ts(c.last_seller_msg_at),
                last_msg_id=c.last_msg_id,
                origin=c.origin,
                lead_id=c.lead_id,
            )
            for c in convs
        }.values()
    )
    stmt = pg_insert(Conversation).values(rows)
    updatable = {c: stmt.excluded[c] for c in rows[0] if c not in ("api_key_hash", "conversation_id")}
    # Never forget a lead link once made.
    updatable["lead_id"] = func.coalesce(stmt.excluded.lead_id, Conversation.lead_id)
    updatable["origin"] = func.coalesce(func.nullif(stmt.excluded.origin, "unknown"), Conversation.origin)
    updatable["updated_at"] = func.now()
    await db.execute(stmt.on_conflict_do_update(index_elements=["api_key_hash", "conversation_id"], set_=updatable))
    return len(rows)


async def append_messages(db: AsyncSession, key_hash: str, msgs: list[Msg]) -> int:
    """Insert buyer/seller text and offers; repeats (same Vinted message id) are ignored."""
    rows = []
    for m in msgs:
        if m.role not in ("buyer", "seller") or m.kind not in ("text", "offer") or not m.id:
            continue
        rows.append(
            dict(
                api_key_hash=key_hash,
                conversation_id=m.conversation_id,
                vinted_message_id=m.id,
                direction="in" if m.role == "buyer" else "out",
                kind=m.kind,
                text=m.text or None,
                offer_price_minor=round(m.offer.price * 100) if m.offer else None,
                generated_by="human",
                sent_at=_ts(m.created_at),
            )
        )
    if not rows:
        return 0
    stmt = (
        pg_insert(MessageLog)
        .values(rows)
        .on_conflict_do_nothing(
            index_elements=["api_key_hash", "conversation_id", "vinted_message_id"],
            index_where=sql_text("vinted_message_id IS NOT NULL"),
        )
        .returning(MessageLog.id)
    )
    res = await db.execute(stmt)
    return len(res.fetchall())
