"""
POST /v2/leads/draft pipeline (H0-07).

lead (idempotent on lead_id) → daily cap → Claude (v2_opening, structured) →
floor + content checks → regenerate once → persist the draft on the lead.

A draft that still breaks the floor or the content rules after one
regeneration is refused with 422 (`floor_violation` / `content_violation`);
the extension then queues the lead for human approval.
"""
from __future__ import annotations

import asyncio
import re
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.models import ApiKey, Buyer as BuyerRow, Item as ItemRow, Lead
from app.prompts import style, v2_bundle_opener, v2_offer_note, v2_opening
from app.schemas.v2 import Buyer, BundleTier, DraftRequest, Item
from app.services import claude_service, rate_limiter
from app.services.event_processor import ProcessingError

# ── Content checks ───────────────────────────────────────────────────────────

_MONEY_PATTERNS = [
    # £12, £12.50, £ 12
    re.compile(r"£\s*(\d{1,6}(?:[.,]\d{1,2})?)(\s*off\b)?", re.I),
    # 12 quid / 12 pounds / 12 gbp
    re.compile(r"\b(\d{1,6}(?:\.\d{1,2})?)\s*(?:quid|pounds?|gbp)\b(\s*off\b)?", re.I),
]
_PERCENT_OFF = re.compile(r"\b(\d{1,2}(?:\.\d)?)\s*%\s*off\b", re.I)

_CONTACT_PATTERNS = [
    re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"),  # email
    re.compile(r"(?:\+|\b0)\d[\d\s-]{8,}\d"),  # phone
    re.compile(r"https?://|www\.", re.I),  # links
    re.compile(
        r"\b(?:paypal|whatsapp|instagram|insta|snapchat|telegram|facebook|depop|ebay|bank transfer|"
        r"vinted|sort code|cash on collection)\b",
        re.I,
    ),
]

_EM_DASH = re.compile(r"\s*[—–]\s*")


def tidy(text: str) -> str:
    """Style fixes that don't need a regeneration: dashes become commas, emojis go."""
    text = _EM_DASH.sub(", ", text)
    text = style.EMOJI.sub("", text)
    text = re.sub(r"(£\d+)\.00\b", r"\1", text)  # £24.00 → £24
    return re.sub(r"[ \t]{2,}", " ", text).strip()


def prices_in_text(text: str, list_price: float, bundle_pcts: set[float]) -> list[float]:
    """Single-item prices a message names or implies (discounts converted to a price)."""
    out: list[float] = []
    for pat in _MONEY_PATTERNS:
        for m in pat.finditer(text):
            n = float(m.group(1).replace(",", "."))
            out.append(round(list_price - n, 2) if m.group(2) else n)
    for m in _PERCENT_OFF.finditer(text):
        pct = float(m.group(1))
        if pct in bundle_pcts:
            continue  # a configured bundle discount applies to several items, not this one
        out.append(round(list_price * (1 - pct / 100), 2))
    return out


@dataclass
class CheckResult:
    ok: bool
    reason: str | None  # floor_violation | content_violation
    detail: str
    implied_price: float | None


def check_draft(
    data: dict,
    *,
    item: Item,
    floor: float,
    bundle_tiers: list[BundleTier] | None,
) -> CheckResult:
    text = tidy(str(data.get("message_text") or ""))
    implied = data.get("implied_price")
    implied = float(implied) if isinstance(implied, (int, float)) and not isinstance(implied, bool) else None

    if not text:
        return CheckResult(False, "content_violation", "empty message", implied)
    for pat in _CONTACT_PATTERNS:
        if pat.search(text):
            return CheckResult(False, "content_violation", "contact details, links or platform names", implied)

    eps = 0.005
    if implied is not None and implied < floor - eps:
        return CheckResult(False, "floor_violation", f"implied price £{implied:.2f} below floor", implied)
    bundle_pcts = {t.discount_pct for t in (bundle_tiers or [])}
    named = prices_in_text(text, item.price, bundle_pcts)
    low = [p for p in named if p < floor - eps]
    if low:
        return CheckResult(False, "floor_violation", f"text names £{min(low):.2f}, below floor", implied)
    if implied is None and named:
        implied = min(named)
    if implied is not None and implied >= item.price - eps:
        implied = None  # "still £30" is not a discount
    return CheckResult(True, None, "", implied)


def check_bundle(data: dict, *, items: list[Item], bundle_tiers: list[BundleTier] | None) -> CheckResult:
    """Bundle opener (H1-06): only listed prices and the configured bundle percentages may appear."""
    text = tidy(str(data.get("message_text") or ""))
    if not text:
        return CheckResult(False, "content_violation", "empty message", None)
    for pat in _CONTACT_PATTERNS:
        if pat.search(text):
            return CheckResult(False, "content_violation", "contact details, links or platform names", None)
    eps = 0.005
    listed = [i.price for i in items]
    for pat in _MONEY_PATTERNS:
        for m in pat.finditer(text):
            n = float(m.group(1).replace(",", "."))
            if m.group(2) or not any(abs(n - p) < eps for p in listed):
                return CheckResult(False, "floor_violation", f"names £{n:.2f}, which isn't a listed price", None)
    pcts = {t.discount_pct for t in (bundle_tiers or [])}
    for m in re.finditer(r"\b(\d{1,2}(?:\.\d)?)\s*%", text):
        if float(m.group(1)) not in pcts:
            return CheckResult(False, "floor_violation", f"names {m.group(1)}%, which isn't a bundle tier", None)
    return CheckResult(True, None, "", None)


# ── Persistence helpers ──────────────────────────────────────────────────────


def item_status(item: Item) -> str:
    if item.is_closed:
        return "closed"
    if item.is_hidden:
        return "hidden"
    if item.is_reserved:
        return "reserved"
    return "active"


def item_values(key_hash: str, item: Item) -> dict:
    return dict(
        api_key_hash=key_hash,
        item_id=item.id,
        title=item.title,
        price_minor=round(item.price * 100),
        currency=item.currency,
        brand=item.brand,
        size=item.size,
        condition=item.condition,
        description=item.description,
        category=item.category,
        color=item.color,
        photos=list(item.photos),
        url=item.url,
        favourite_count=item.favourite_count,
        view_count=item.view_count,
        listed_at=item.listed_at,
        status=item_status(item),
    )


def buyer_values(key_hash: str, buyer: Buyer) -> dict:
    return dict(
        api_key_hash=key_hash,
        buyer_id=buyer.id,
        login=buyer.login,
        feedback_count=buyer.feedback_count,
        feedback_rating=buyer.feedback_rating,
        item_count=buyer.item_count,
        city=buyer.city,
        last_logged_in_at=buyer.last_logged_in_at,
        is_past_buyer=buyer.is_past_buyer,
    )


async def upsert_items(db: AsyncSession, key_hash: str, items: list[Item]) -> int:
    if not items:
        return 0
    rows = list({i.id: item_values(key_hash, i) for i in items}.values())
    stmt = pg_insert(ItemRow).values(rows)
    updatable = {c: stmt.excluded[c] for c in rows[0] if c not in ("api_key_hash", "item_id")}
    updatable["last_seen_at"] = _now()
    await db.execute(stmt.on_conflict_do_update(index_elements=["api_key_hash", "item_id"], set_=updatable))
    return len(rows)


async def upsert_buyers(db: AsyncSession, key_hash: str, buyers: list[Buyer]) -> int:
    if not buyers:
        return 0
    rows = list({b.id: buyer_values(key_hash, b) for b in buyers}.values())
    stmt = pg_insert(BuyerRow).values(rows)
    updatable = {c: stmt.excluded[c] for c in rows[0] if c not in ("api_key_hash", "buyer_id")}
    await db.execute(stmt.on_conflict_do_update(index_elements=["api_key_hash", "buyer_id"], set_=updatable))
    return len(rows)


def _now():
    from sqlalchemy.sql import func

    return func.now()


# ── Pipeline ─────────────────────────────────────────────────────────────────


def _reasoning(floor_pct: int, floor: float, item: Item, buyer: Buyer, implied: float | None, attempts: int) -> str:
    offer = (
        f"offers £{implied:.2f} ({(item.price - implied) / item.price * 100:.0f}% off £{item.price:.2f})"
        if implied is not None
        else "names no discount"
    )
    parts = [
        f"Floor £{floor:.2f} ({floor_pct}% of £{item.price:.2f}); message {offer}.",
        f"Demand: {v2_opening.describe_demand(item.favourite_count)}.",
        f"Buyer: {v2_opening.describe_buyer(buyer)}.",
    ]
    if attempts > 1:
        parts.append("Regenerated once after a rejected first draft.")
    return " ".join(parts)


async def draft_for_lead(db: AsyncSession, api_key: ApiKey, req: DraftRequest) -> dict:
    key_hash = api_key.key_hash

    # 1. Lead row (idempotency key), locked for the rest of the transaction.
    await db.execute(
        pg_insert(Lead)
        .values(
            id=uuid.uuid4(),
            api_key_hash=key_hash,
            notification_id=req.lead_id,
            item_id=req.item.id,
            buyer_id=req.buyer.id,
            state="received",
        )
        .on_conflict_do_nothing(constraint="uq_leads_key_notification")
    )
    lead = (
        await db.execute(
            select(Lead)
            .where(Lead.api_key_hash == key_hash, Lead.notification_id == req.lead_id)
            .with_for_update()
        )
    ).scalar_one()

    if lead.draft:
        await db.commit()
        return dict(lead.draft)
    if lead.state == "draft_rejected":
        await db.commit()
        raise ProcessingError(lead.reason or "floor_violation", "Draft was rejected for this lead.", status_code=422)

    # 2. Daily cap (per-key limit, never above HARD_DAILY_CAP).
    allowed, _ = await rate_limiter.check_rate_limit(db, key_hash, api_key.daily_limit)
    if not allowed:
        lead.state, lead.reason = "rate_limited", "daily_limit_reached"
        await db.commit()
        limit = min(api_key.daily_limit, settings.hard_daily_cap)
        raise ProcessingError("daily_limit_reached", f"Daily limit of {limit} drafts reached.", status_code=429)

    await upsert_items(db, key_hash, [req.item])
    await upsert_buyers(db, key_hash, [req.buyer])

    # 3. Generate, check, regenerate once.
    seller = req.seller
    tiers = seller.bundle_tiers if seller.bundle_tiers is not None else [BundleTier(**t) for t in api_key.bundle_tiers or []]
    persona = seller.persona or api_key.seller_persona
    floor = v2_opening.floor_price(req.item.price, seller.floor_pct)
    messages = req.conversation.messages if req.conversation else None
    variant = req.variant
    if variant == "offer_note":
        # The extension clamps the ladder's offer; a price outside [floor, list] is never written about.
        if req.offer_price < floor - 0.005 or req.offer_price > req.item.price + 0.005:
            lead.state, lead.reason = "draft_rejected", "floor_violation"
            await db.commit()
            raise ProcessingError("floor_violation", f"Offer £{req.offer_price:.2f} is outside £{floor:.2f}–£{req.item.price:.2f}.", status_code=422)
        mod = v2_offer_note
        system, schema, version = mod.SYSTEM, mod.OUTPUT_SCHEMA, mod.VERSION
        base_prompt = mod.build_user_prompt(item=req.item, offer_price=req.offer_price, persona=persona, messages=messages)
        retry = lambda reason: mod.retry_feedback(reason, req.offer_price)  # noqa: E731
        check_fn = lambda data: check_draft(data, item=req.item, floor=req.offer_price, bundle_tiers=None)  # noqa: E731
    elif variant == "bundle_opener":
        items = sorted(req.items or [], key=lambda i: -i.price)
        await upsert_items(db, key_hash, items)
        mod = v2_bundle_opener
        system, schema, version = mod.SYSTEM, mod.OUTPUT_SCHEMA, mod.VERSION
        base_prompt = mod.build_user_prompt(items=items, buyer=req.buyer, persona=persona, bundle_tiers=tiers)
        retry = mod.retry_feedback  # noqa: E731
        check_fn = lambda data: check_bundle(data, items=items, bundle_tiers=tiers)  # noqa: E731
    else:
        system, schema = v2_opening.SYSTEM, v2_opening.OUTPUT_SCHEMA
        version = v2_opening.VERSION_CROSS_SELL if req.suggestions else v2_opening.VERSION
        base_prompt = v2_opening.build_user_prompt(
            item=req.item,
            buyer=req.buyer,
            floor_pct=seller.floor_pct,
            persona=persona,
            bundle_tiers=tiers,
            messages=messages,
            suggestions=req.suggestions,
        )
        retry = lambda reason: v2_opening.retry_feedback(reason, floor)  # noqa: E731
        check_fn = lambda data: check_draft(data, item=req.item, floor=floor, bundle_tiers=tiers)  # noqa: E731

    base_prompt += style.voice_block(seller.voice_examples) + style.variation(req.lead_id, greet=not messages)
    prompt = base_prompt
    check: CheckResult | None = None
    result = None
    stiff_ok = None  # a valid first draft that only failed on style, kept if the rewrite breaks a real rule
    attempts = 0
    for attempts in (1, 2):
        try:
            result = await asyncio.to_thread(
                claude_service.generate_structured,
                system,
                prompt,
                schema,
                model=settings.model_draft,
                max_tokens=2048,
                prompt_version=version,
            )
        except claude_service.StructuredGenerationError as e:
            await db.rollback()
            raise ProcessingError("generation_failed", e.kind, status_code=502) from e
        check = check_fn(result.data)
        if check.ok:
            stiff = style.stiff_phrases(tidy(str(result.data.get("message_text") or "")))
            if not stiff or attempts == 2:
                break  # a stiff phrase earns one rewrite, never a dropped lead
            stiff_ok = (result, check)
            prompt = base_prompt + style.style_feedback(stiff)
            continue
        prompt = base_prompt + retry(check.reason or "")

    assert check is not None and result is not None
    if not check.ok and stiff_ok is not None:
        result, check = stiff_ok
    if not check.ok:
        lead.state, lead.reason = "draft_rejected", check.reason
        await db.commit()
        raise ProcessingError(check.reason or "floor_violation", check.detail, status_code=422)

    implied = check.implied_price
    draft = {
        "message_text": tidy(str(result.data["message_text"])),
        "intended_discount_pct": round((req.item.price - implied) / req.item.price * 100, 1) if implied is not None else None,
        "reasoning": _reasoning(seller.floor_pct, floor, req.item, req.buyer, implied, attempts),
        "prompt_version": version,
        "model": result.model,
    }
    lead.draft, lead.state, lead.reason = draft, "drafted", None
    await rate_limiter.increment_daily_count(db, key_hash)  # commits the lead too
    return draft
