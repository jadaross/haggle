"""
Item fact sheet (H1-03): answers to buyer questions, per item or for the whole
wardrobe (item_id "*"), so the seller answers each question at most once.

- Item-specific facts override wardrobe defaults ("*").
- Answers are plain text, ≤ 300 chars, with URLs, emails, phone numbers and
  @handles stripped on save, so contact details never reach an auto-reply.
- Description extraction (v1_extract_facts) records only explicit facts and
  never overwrites a seller answer; any answer whose numbers aren't in the
  description is dropped.
- Pending questions come from next-action `ask_seller` results.
"""
from __future__ import annotations

import asyncio
import hashlib
import re

from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.models import FactExtraction, FactRequest, ItemFact
from app.prompts import fact_keys, v1_extract_facts
from app.services import claude_service
from app.services.event_processor import ProcessingError

WILDCARD = "*"
MAX_ANSWER = 300

_STRIP = [
    re.compile(r"https?://\S+|www\.\S+", re.I),
    re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"),
    re.compile(r"(?:\+|\b0)\d[\d\s-]{8,}\d"),
    re.compile(r"(?<![\w])@[A-Za-z0-9_.]{2,}"),
]
_NUM = re.compile(r"\d+(?:[.,]\d+)?")


def sanitise(answer: str) -> str:
    text = str(answer or "")
    for pat in _STRIP:
        text = pat.sub("", text)
    text = re.sub(r"\s+", " ", text).strip(" ,;:-")
    return text[:MAX_ANSWER].strip()


def check_key(question_key: str) -> None:
    if question_key not in fact_keys.FACT_KEYS:
        raise ProcessingError("unknown_fact_key", f"Unknown fact key {question_key!r}.", status_code=422)


def _row(f: ItemFact) -> dict:
    return {
        "item_id": f.item_id,
        "question_key": f.question_key,
        "answer": f.answer,
        "source": f.source,
        "updated_at": f.updated_at.isoformat() if f.updated_at else None,
    }


async def list_facts(db: AsyncSession, key_hash: str, item_id: str) -> list[dict]:
    """Facts for an item: wardrobe defaults overridden by item-specific answers."""
    ids = [WILDCARD] if item_id == WILDCARD else [WILDCARD, item_id]
    rows = (await db.execute(select(ItemFact).where(ItemFact.api_key_hash == key_hash, ItemFact.item_id.in_(ids)))).scalars()
    merged: dict[str, ItemFact] = {}
    for f in sorted(rows, key=lambda f: f.item_id != WILDCARD):  # "*" first, then the item overrides
        merged[f.question_key] = f
    return [_row(f) for k, f in sorted(merged.items())]


async def put_fact(db: AsyncSession, key_hash: str, item_id: str, question_key: str, answer: str, source: str = "seller") -> dict:
    check_key(question_key)
    clean = sanitise(answer)
    if not clean:
        raise ProcessingError("empty_answer", "The answer is empty once contact details are removed.", status_code=422)
    stmt = pg_insert(ItemFact).values(api_key_hash=key_hash, item_id=item_id, question_key=question_key, answer=clean, source=source)
    await db.execute(
        stmt.on_conflict_do_update(
            constraint="uq_item_facts_key", set_={"answer": clean, "source": source, "updated_at": func.now()}
        )
    )
    # Answered: the pending question(s) go away (all items for a wardrobe default).
    cond = [FactRequest.api_key_hash == key_hash, FactRequest.question_key == question_key]
    if item_id != WILDCARD:
        cond.append(FactRequest.item_id == item_id)
    await db.execute(delete(FactRequest).where(*cond))
    row = (
        await db.execute(
            select(ItemFact).where(
                ItemFact.api_key_hash == key_hash, ItemFact.item_id == item_id, ItemFact.question_key == question_key
            )
        )
    ).scalar_one()
    await db.commit()
    return _row(row)


async def delete_fact(db: AsyncSession, key_hash: str, item_id: str, question_key: str) -> bool:
    res = await db.execute(
        delete(ItemFact).where(ItemFact.api_key_hash == key_hash, ItemFact.item_id == item_id, ItemFact.question_key == question_key)
    )
    await db.commit()
    return res.rowcount > 0


# ── Pending questions ────────────────────────────────────────────────────────


async def record_requests(db: AsyncSession, key_hash: str, item_id: str, question_keys: list[str], conversation_id: str) -> None:
    """Note that a buyer asked these unanswered questions (from next-action ask_seller). Caller commits.

    ask_count is the number of distinct conversations, so one buyer asking twice counts once."""
    for k in question_keys:
        if k not in fact_keys.FACT_KEYS:
            continue
        stmt = pg_insert(FactRequest).values(
            api_key_hash=key_hash, item_id=item_id, question_key=k, conversation_ids=[conversation_id]
        )
        current = FactRequest.conversation_ids
        await db.execute(
            stmt.on_conflict_do_update(
                constraint="uq_fact_requests_key",
                set_={
                    "conversation_ids": case(
                        (current.op("?")(conversation_id), current), else_=current.op("||")(stmt.excluded.conversation_ids)
                    ),
                    "last_asked_at": func.now(),
                },
            )
        )


async def pending(db: AsyncSession, key_hash: str) -> list[dict]:
    """Questions with no answer yet (neither item-specific nor a wardrobe default), oldest first."""
    answered = (
        select(ItemFact.id)
        .where(
            ItemFact.api_key_hash == key_hash,
            ItemFact.question_key == FactRequest.question_key,
            or_(ItemFact.item_id == FactRequest.item_id, ItemFact.item_id == WILDCARD),
        )
        .exists()
    )
    rows = (
        await db.execute(
            select(FactRequest).where(FactRequest.api_key_hash == key_hash, ~answered).order_by(FactRequest.first_asked_at)
        )
    ).scalars()
    return [
        {
            "item_id": r.item_id,
            "question_key": r.question_key,
            "first_asked_at": r.first_asked_at.isoformat(),
            "ask_count": len(r.conversation_ids or []),
            "conversation_ids": list(r.conversation_ids or []),
        }
        for r in rows
    ]


# ── Extraction from the description ──────────────────────────────────────────


def description_hash(description: str) -> str:
    return hashlib.sha256(description.strip().encode()).hexdigest()


def explicit_only(answer: str, description: str) -> bool:
    """Every number in the answer must appear in the description (no conversions, no guesses)."""
    have = {n.replace(",", ".") for n in _NUM.findall(description)}
    return all(n.replace(",", ".") in have for n in _NUM.findall(answer))


async def extract(db: AsyncSession, key_hash: str, item_id: str, title: str, description: str) -> dict:
    if item_id == WILDCARD:
        raise ProcessingError("bad_item", "Extraction needs a real item id.", status_code=422)
    h = description_hash(description)
    prev = await db.get(FactExtraction, (key_hash, item_id))
    if prev and prev.description_hash == h:
        return {"skipped": True, "facts": await list_facts(db, key_hash, item_id)}

    found: list[tuple[str, str]] = []
    if description.strip():
        try:
            res = await asyncio.to_thread(
                claude_service.generate_structured,
                v1_extract_facts.SYSTEM,
                v1_extract_facts.build_user_prompt(title=title, description=description),
                v1_extract_facts.OUTPUT_SCHEMA,
                model=settings.model_classify,
                max_tokens=2048,
                prompt_version=v1_extract_facts.VERSION,
                effort="low",
            )
        except claude_service.StructuredGenerationError as e:
            raise ProcessingError("generation_failed", f"extract: {e.kind}", status_code=502) from e
        seen = set()
        for f in res.data.get("facts") or []:
            k, a = f.get("question_key"), sanitise(f.get("answer") or "")
            if k in fact_keys.FACT_KEYS and k not in seen and a and explicit_only(a, description):
                seen.add(k)
                found.append((k, a))

    # Replace this item's description-sourced facts; never touch seller answers.
    await db.execute(
        delete(ItemFact).where(ItemFact.api_key_hash == key_hash, ItemFact.item_id == item_id, ItemFact.source == "description")
    )
    for k, a in found:
        await db.execute(
            pg_insert(ItemFact)
            .values(api_key_hash=key_hash, item_id=item_id, question_key=k, answer=a, source="description")
            .on_conflict_do_nothing(constraint="uq_item_facts_key")
        )
    await db.execute(
        pg_insert(FactExtraction)
        .values(api_key_hash=key_hash, item_id=item_id, description_hash=h)
        .on_conflict_do_update(index_elements=["api_key_hash", "item_id"], set_={"description_hash": h, "extracted_at": func.now()})
    )
    await db.commit()
    return {"skipped": False, "facts": await list_facts(db, key_hash, item_id)}
