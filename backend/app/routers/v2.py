"""
API v2 (H0-07). Auth: `X-API-Key: <raw key>` header (hashed before lookup).
Errors: {"detail": {"error": <code>, "detail": <text>}} with the HTTP status.
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Path
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.database import get_db
from app.db.models import ActionAudit, ApiKey
from app.schemas.v2 import (
    AppendMessagesRequest,
    AppendResponse,
    AuditRequest,
    AuditResponse,
    DraftRequest,
    DraftResponse,
    FactExtractRequest,
    FactExtractResponse,
    FactOut,
    FactPut,
    PendingFact,
    NextActionRequest,
    NextActionResponse,
    SettingsOut,
    SettingsUpdate,
    UpsertBuyersRequest,
    UpsertConversationsRequest,
    UpsertItemsRequest,
    UpsertOffersRequest,
    UpsertResponse,
)
from app.services import drafts, facts, inbox, next_action, offers
from app.services.event_processor import ProcessingError, resolve_api_key

router = APIRouter(prefix="/v2", tags=["v2"])

_ERR = {
    401: {"description": "Missing or invalid X-API-Key"},
    422: {"description": "Validation error, or a draft refused (floor_violation / content_violation)"},
}


def _http(e: ProcessingError) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail={"error": e.error_code, "detail": e.message})


async def current_key(
    x_api_key: str | None = Header(default=None, max_length=200),
    db: AsyncSession = Depends(get_db),
) -> ApiKey:
    if not x_api_key:
        raise HTTPException(status_code=401, detail={"error": "invalid_api_key", "detail": "X-API-Key header required."})
    try:
        return await resolve_api_key(db, x_api_key)
    except ProcessingError as e:
        raise _http(e) from e


@router.post(
    "/leads/draft",
    response_model=DraftResponse,
    responses={**_ERR, 429: {"description": "daily_limit_reached"}, 502: {"description": "generation_failed"}},
)
async def draft_lead(body: DraftRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Draft the first message for a lead. Idempotent on `lead_id`: a repeat returns the stored draft."""
    try:
        return await drafts.draft_for_lead(db, key, body)
    except ProcessingError as e:
        raise _http(e) from e


@router.post("/items/upsert", response_model=UpsertResponse, responses=_ERR)
async def items_upsert(body: UpsertItemsRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    n = await drafts.upsert_items(db, key.key_hash, body.items)
    await db.commit()
    return {"upserted": n}


@router.post("/buyers/upsert", response_model=UpsertResponse, responses=_ERR)
async def buyers_upsert(body: UpsertBuyersRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    n = await drafts.upsert_buyers(db, key.key_hash, body.buyers)
    await db.commit()
    return {"upserted": n}


@router.post("/conversations/upsert", response_model=UpsertResponse, responses=_ERR)
async def conversations_upsert(
    body: UpsertConversationsRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)
):
    """Upsert conversations from the extension's inbox store (H1-01). A lead link, once set, is kept."""
    n = await inbox.upsert_conversations(db, key.key_hash, body.conversations)
    await db.commit()
    return {"upserted": n}


@router.post("/offers/upsert", response_model=UpsertResponse, responses=_ERR)
async def offers_upsert(body: UpsertOffersRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Record offers Haggle sent or answered (H1-05), keyed by the extension's guard key."""
    n = await offers.upsert_offers(db, key.key_hash, body.offers)
    await db.commit()
    return {"upserted": n}


@router.post("/messages/append", response_model=AppendResponse, responses=_ERR)
async def messages_append(body: AppendMessagesRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Append buyer/seller text and offer messages (H1-01). System messages and repeats are skipped."""
    n = await inbox.append_messages(
        db, key.key_hash, body.messages, generated_by=body.generated_by, edited=body.edited, draft_id=body.draft_id
    )
    await db.commit()
    return {"received": len(body.messages), "appended": n}


@router.post(
    "/conversations/{conversation_id}/next-action",
    response_model=NextActionResponse,
    responses={**_ERR, 502: {"description": "generation_failed"}},
)
async def conversation_next_action(
    body: NextActionRequest,
    conversation_id: str = Path(..., min_length=1, max_length=64),
    key: ApiKey = Depends(current_key),
    db: AsyncSession = Depends(get_db),
):
    """Classify the buyer's latest message, decide the action and price (deterministic policy) and draft the
    reply (H1-02). The reply is stored as a draft only; nothing is sent."""
    try:
        return await next_action.next_action_for_conversation(db, key, conversation_id, body)
    except ProcessingError as e:
        raise _http(e) from e


ITEM_ID = Path(..., pattern=r"^(\d{1,32}|\*)$", description='A Vinted item id, or "*" for wardrobe-wide defaults')
FACT_KEY = Path(..., min_length=1, max_length=100)


@router.get("/items/{item_id}/facts", response_model=list[FactOut], responses=_ERR)
async def item_facts(item_id: str = ITEM_ID, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Facts for an item (H1-03): wardrobe defaults ("*") overridden by item-specific answers."""
    return await facts.list_facts(db, key.key_hash, item_id)


@router.put("/items/{item_id}/facts/{question_key}", response_model=FactOut, responses=_ERR)
async def item_fact_put(
    body: FactPut, item_id: str = ITEM_ID, question_key: str = FACT_KEY,
    key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db),
):
    """Save the seller's answer (source `seller`). Links, emails, phone numbers and handles are stripped."""
    try:
        return await facts.put_fact(db, key.key_hash, item_id, question_key, body.answer)
    except ProcessingError as e:
        raise _http(e) from e


@router.delete("/items/{item_id}/facts/{question_key}", status_code=204, responses=_ERR)
async def item_fact_delete(
    item_id: str = ITEM_ID, question_key: str = FACT_KEY, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)
):
    if not await facts.delete_fact(db, key.key_hash, item_id, question_key):
        raise HTTPException(status_code=404, detail={"error": "not_found", "detail": "No such fact."})


@router.post(
    "/items/{item_id}/facts/extract",
    response_model=FactExtractResponse,
    responses={**_ERR, 502: {"description": "generation_failed"}},
)
async def item_facts_extract(
    body: FactExtractRequest, item_id: str = ITEM_ID, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)
):
    """Record facts the description states explicitly (source `description`). A repeat with the same description is a no-op."""
    try:
        return await facts.extract(db, key.key_hash, item_id, body.title, body.description)
    except ProcessingError as e:
        raise _http(e) from e


@router.get("/facts/pending", response_model=list[PendingFact], responses=_ERR)
async def facts_pending(key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Questions buyers asked that have no answer yet, one entry per (item, question)."""
    return await facts.pending(db, key.key_hash)


@router.post("/audit", response_model=AuditResponse, responses=_ERR)
async def audit_append(body: AuditRequest, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Append guard audit entries. Re-sending an entry (same id) is a no-op."""
    if not body.entries:
        return {"received": 0, "inserted": 0}
    rows = [
        dict(
            api_key_hash=key.key_hash,
            entry_id=e.id,
            ts=datetime.fromtimestamp(e.ts / 1000, tz=timezone.utc),
            type=e.type,
            key=e.key,
            status=e.status,
            reason=e.reason,
            summary=e.summary,
            http_status=e.httpStatus,
            duration_ms=e.durationMs,
            entry=e.model_dump(mode="json"),
        )
        for e in body.entries
    ]
    res = await db.execute(
        pg_insert(ActionAudit).values(rows).on_conflict_do_nothing(constraint="uq_actions_audit_entry").returning(ActionAudit.id)
    )
    inserted = len(res.fetchall())
    await db.commit()
    return {"received": len(rows), "inserted": inserted}


def _settings_out(key: ApiKey) -> dict:
    return {
        "floor_pct": key.floor_pct,
        "seller_persona": key.seller_persona,
        "daily_limit": key.daily_limit,
        "bundle_tiers": key.bundle_tiers or [],
        "hard_daily_cap": settings.hard_daily_cap,
        "negotiation": key.negotiation or {},
    }


@router.get("/settings", response_model=SettingsOut, responses=_ERR)
async def get_settings(key: ApiKey = Depends(current_key)):
    return _settings_out(key)


@router.put("/settings", response_model=SettingsOut, responses=_ERR)
async def put_settings(body: SettingsUpdate, key: ApiKey = Depends(current_key), db: AsyncSession = Depends(get_db)):
    """Partial update: only fields present in the body change."""
    changes = body.model_dump(exclude_unset=True, mode="json")
    for field in ("floor_pct", "daily_limit"):
        if field in changes and changes[field] is None:
            raise HTTPException(status_code=422, detail={"error": "validation_error", "detail": f"{field} cannot be null"})
    if "bundle_tiers" in changes and changes["bundle_tiers"] is None:
        changes["bundle_tiers"] = []
    if "negotiation" in changes and changes["negotiation"] is None:
        changes["negotiation"] = {}
    for k, v in changes.items():
        setattr(key, k, v)
    await db.commit()
    return _settings_out(key)
