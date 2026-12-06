"""
Inbox store sync (H1-01): conversations from the extension's inbox watcher and
the buyer/seller messages in them. Only text and offers are stored, no photos.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import select, text as sql_text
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


async def _complete_draft(db: AsyncSession, key_hash: str, draft_id: str, m: Msg, edited: bool) -> bool:
    """Turn a stored next-action draft into the sent message (H1-04). False if there's no such draft."""
    try:
        did = uuid.UUID(draft_id)
    except ValueError:
        return False
    draft = (
        await db.execute(
            select(MessageLog).where(
                MessageLog.id == did, MessageLog.api_key_hash == key_hash, MessageLog.generated_by == "haggle"
            )
        )
    ).scalar_one_or_none()
    if draft is None:
        return False
    already = (
        await db.execute(
            select(MessageLog).where(
                MessageLog.api_key_hash == key_hash,
                MessageLog.conversation_id == m.conversation_id,
                MessageLog.vinted_message_id == m.id,
            )
        )
    ).scalar_one_or_none()
    if already is not None and already.id != draft.id:
        # The inbox watcher stored it first as a human message: mark that row and drop the draft.
        already.generated_by, already.edited, already.prompt_version = "haggle", edited, draft.prompt_version
        await db.delete(draft)
        return True
    draft.vinted_message_id = m.id
    draft.text = m.text or draft.text
    draft.kind = m.kind
    draft.sent_at = _ts(m.created_at) or datetime.now(timezone.utc)
    draft.edited = edited
    return True


async def append_messages(
    db: AsyncSession,
    key_hash: str,
    msgs: list[Msg],
    *,
    generated_by: str = "human",
    edited: bool = False,
    draft_id: str | None = None,
) -> int:
    """Insert buyer/seller text and offers; repeats (same Vinted message id) are ignored.

    generated_by/edited apply to seller messages. With draft_id, the first seller message
    completes that stored draft instead of adding a row."""
    completed = 0
    rows = []
    for m in msgs:
        if m.role not in ("buyer", "seller") or m.kind not in ("text", "offer") or not m.id:
            continue
        if draft_id and m.role == "seller" and not completed:
            if await _complete_draft(db, key_hash, draft_id, m, edited):
                completed = 1
                continue
        seller = m.role == "seller"
        rows.append(
            dict(
                api_key_hash=key_hash,
                conversation_id=m.conversation_id,
                vinted_message_id=m.id,
                direction="out" if seller else "in",
                kind=m.kind,
                text=m.text or None,
                offer_price_minor=round(m.offer.price * 100) if m.offer else None,
                generated_by=generated_by if seller else "human",
                edited=edited if seller else False,
                sent_at=_ts(m.created_at),
            )
        )
    if not rows:
        return completed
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
    return completed + len(res.fetchall())
