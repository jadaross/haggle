"""Offers Haggle sent or answered (H1-05), keyed by the extension's guard idempotency key."""
from __future__ import annotations

from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Offer
from app.schemas.v2 import OfferUpsert


async def upsert_offers(db: AsyncSession, key_hash: str, offers: list[OfferUpsert]) -> int:
    """Insert or update by (api key, key). The last report for a key wins (planned → sent → accepted …)."""
    if not offers:
        return 0
    rows = list(
        {
            o.key: dict(
                api_key_hash=key_hash,
                client_key=o.key,
                conversation_id=o.conversation_id,
                transaction_id=o.transaction_id,
                direction=o.direction,
                action=o.action,
                price_minor=round(o.price * 100),
                currency=o.currency,
                status=o.status,
                offer_request_id=o.offer_request_id,
            )
            for o in offers
        }.values()
    )
    stmt = pg_insert(Offer).values(rows)
    keep = ("api_key_hash", "client_key")
    updatable = {c: stmt.excluded[c] for c in rows[0] if c not in keep}
    updatable["updated_at"] = func.now()
    await db.execute(stmt.on_conflict_do_update(constraint="uq_offers_client_key", set_=updatable))
    return len(rows)
