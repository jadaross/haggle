"""
POST /v2/conversations/{id}/next-action pipeline (H1-02).

    classify (Haiku, v1_classify) → policy (pure Python, negotiation_policy)
    → generate (Sonnet, v1_reply, given the decided action and price)
    → validate (prices, contact details, dashes) → regenerate once → needs_human

`decide_next_action` does the work without the database; `next_action_for_conversation`
also stores the reply in `messages_log` (direction out, generated_by haggle,
not sent) and a planned row in `offers`. Nothing is marked as sent: the
extension confirms through /v2/messages/append after the guard runs it.
"""
from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.models import ApiKey, MessageLog, Offer
from app.prompts import fact_keys, style, v1_classify, v1_reply
from app.schemas.v2 import BundleTier, FactIn, Msg, NextActionRequest
from app.services import claude_service, facts, negotiation_policy as policy
from app.services.drafts import _CONTACT_PATTERNS, prices_in_text, tidy, upsert_buyers, upsert_items
from app.services.event_processor import ProcessingError

PROMPT_VERSION = f"{v1_classify.VERSION}+{v1_reply.VERSION}"
MAX_REPLY_CHARS = 600
_DASHES = ("—", "–")
STIFF = "stiff phrase: "

# ── Validation ───────────────────────────────────────────────────────────────


def validate_reply(text: str, *, offer_price: float | None, list_price: float, bundle_tiers: list[BundleTier] | None) -> list[str]:
    """Problems with a generated reply; empty when it may be used."""
    problems: list[str] = []
    if not text.strip():
        return ["empty reply"]
    if len(text) > MAX_REPLY_CHARS:
        problems.append("too long")
    if any(d in text for d in _DASHES):
        problems.append("em dash")
    if any(p.search(text) for p in _CONTACT_PATTERNS):
        problems.append("contact details, links or platform names")
    problems += [STIFF + s for s in style.stiff_phrases(text)]
    allowed = [list_price] + ([offer_price] if offer_price is not None else [])
    bundle_pcts = {t.discount_pct for t in (bundle_tiers or [])}
    stray = [p for p in prices_in_text(text, list_price, bundle_pcts) if all(abs(p - a) > policy.EPS for a in allowed)]
    if stray:
        problems.append(f"stray price £{stray[0]:.2f}")
    return problems


# ── Context from the request ─────────────────────────────────────────────────


def _useful(messages: list[Msg]) -> list[Msg]:
    return [m for m in messages if m.role in ("buyer", "seller") and m.kind in ("text", "offer")]


def _age_days(listed_at: str | None) -> int | None:
    if not listed_at:
        return None
    try:
        dt = datetime.fromisoformat(listed_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, (datetime.now(timezone.utc) - dt).days)


@dataclass
class ThreadContext:
    buyer_spoke_last: bool
    latest_buyer: list[Msg]
    seller_offers: list[float]
    buyer_offer: float | None
    buyer_offer_is_open: bool


def thread_context(req: NextActionRequest) -> ThreadContext:
    msgs = _useful(req.messages)
    last_seller_idx = max((i for i, m in enumerate(msgs) if m.role == "seller"), default=-1)
    latest_buyer = [m for m in msgs[last_seller_idx + 1 :] if m.role == "buyer"]
    seller_offers = [m.offer.price for m in msgs if m.role == "seller" and m.kind == "offer" and m.offer]
    oo = req.open_offer
    if oo and oo.direction == "seller" and (not seller_offers or abs(seller_offers[-1] - oo.price) > policy.EPS):
        seller_offers.append(oo.price)

    buyer_offer, is_open = None, False
    if oo and oo.direction == "buyer":
        buyer_offer, is_open = oo.price, True
    else:
        for m in reversed(latest_buyer):
            if m.kind == "offer" and m.offer:
                buyer_offer = m.offer.price
                break
            found = policy.buyer_price_from_text(m.text, req.item.price)
            if found is not None:
                buyer_offer = found
                break
    spoke_last = (bool(msgs) and msgs[-1].role == "buyer") or bool(oo and oo.direction == "buyer")
    return ThreadContext(spoke_last, latest_buyer, seller_offers, buyer_offer, is_open)


# ── Model calls ──────────────────────────────────────────────────────────────


@dataclass
class Classification:
    intent: str
    sub_intents: list[str]
    missing_facts: list[str]
    confidence: float
    model: str


async def classify(req: NextActionRequest, tiers: list[BundleTier] | None = None) -> Classification:
    known = [f.question_key for f in req.facts] + (["bundle"] if tiers else [])
    prompt = v1_classify.build_user_prompt(item=req.item, messages=req.messages, fact_keys_known=known, bundle_tiers=tiers)
    try:
        res = await asyncio.to_thread(
            claude_service.generate_structured,
            v1_classify.SYSTEM,
            prompt,
            v1_classify.OUTPUT_SCHEMA,
            model=settings.model_classify,
            max_tokens=1024,
            prompt_version=v1_classify.VERSION,
            effort="low",
        )
    except claude_service.StructuredGenerationError as e:
        raise ProcessingError("generation_failed", f"classify: {e.kind}", status_code=502) from e
    d = res.data
    intent = d.get("intent") if d.get("intent") in policy.INTENTS else "other"
    subs = [str(s)[:40] for s in (d.get("sub_intents") or []) if isinstance(s, str)][:10]
    known_set = set(known)
    missing = []
    for k in d.get("missing_facts") or []:
        if k in fact_keys.FACT_KEYS and k not in known_set and k not in missing:
            missing.append(k)
    conf = d.get("confidence")
    conf = min(1.0, max(0.0, float(conf))) if isinstance(conf, (int, float)) and not isinstance(conf, bool) else 0.0
    return Classification(intent, subs, missing, conf, res.model)


@dataclass
class Reply:
    text: str | None
    problems: list[str]
    model: str | None
    attempts: int


def _variation_seed(req: NextActionRequest) -> str:
    """The buyer message being answered: a redraft of the same reply keeps its sign-off."""
    last = req.messages[-1] if req.messages else None
    return f"{req.item.id}:{getattr(last, 'id', '') or ''}:{getattr(last, 'text', '') or ''}"


async def write_reply(
    req: NextActionRequest, *, action: str, offer_price: float | None, persona: str | None, tiers: list[BundleTier] | None
) -> Reply:
    facts = [(f.question_key, f.answer) for f in req.facts]
    base = v1_reply.build_user_prompt(
        item=req.item,
        messages=req.messages,
        facts=facts,
        action=action,
        offer_price=offer_price,
        persona=persona,
        bundle_tiers=tiers,
    ) + style.voice_block(req.seller.voice_examples) + style.variation(_variation_seed(req), greet=False)
    prompt, problems, text, model = base, [], "", None
    stiff_ok: str | None = None  # a first reply that only sounded stiff, kept if the rewrite breaks a real rule
    for attempt in (1, 2):
        try:
            res = await asyncio.to_thread(
                claude_service.generate_structured,
                v1_reply.SYSTEM,
                prompt,
                v1_reply.OUTPUT_SCHEMA,
                model=settings.model_draft,
                max_tokens=1024,
                prompt_version=v1_reply.VERSION,
            )
        except claude_service.StructuredGenerationError as e:
            raise ProcessingError("generation_failed", f"reply: {e.kind}", status_code=502) from e
        model = res.model
        text = tidy(str(res.data.get("reply_text") or ""))  # dashes → commas, emojis removed
        problems = validate_reply(text, offer_price=offer_price, list_price=req.item.price, bundle_tiers=tiers)
        hard = [p for p in problems if not p.startswith(STIFF)]
        if not problems or (not hard and attempt == 2):
            return Reply(text, [], model, attempt)  # a stiff phrase earns one rewrite, never a needs_human
        if not hard:
            stiff_ok = text
            prompt = base + style.style_feedback([p[len(STIFF):] for p in problems])
        else:
            prompt = base + v1_reply.retry_feedback(hard, offer_price, req.item.price)
    if stiff_ok is not None:
        return Reply(stiff_ok, [], model, 2)
    return Reply(None, problems, model, 2)


# ── Pipeline ─────────────────────────────────────────────────────────────────


def policy_input(req: NextActionRequest, ctx: ThreadContext, c: Classification) -> policy.PolicyInput:
    item, buyer, seller = req.item, req.buyer, req.seller
    concessions, last_seller = policy.count_concessions(ctx.seller_offers, item.price)
    return policy.PolicyInput(
        intent=c.intent,
        list_price=item.price,
        floor_pct=seller.floor_pct,
        auto_accept_pct=seller.auto_accept_pct,
        min_price=req.offer_bounds.min_price if req.offer_bounds else None,
        max_price=req.offer_bounds.max_price if req.offer_bounds else None,
        missing_facts=tuple(c.missing_facts),
        favourite_count=item.favourite_count,
        listing_age_days=_age_days(item.listed_at),
        buyer_feedback_count=buyer.feedback_count,
        buyer_is_past_buyer=buyer.is_past_buyer,
        buyer_offer=ctx.buyer_offer,
        buyer_offer_is_open=ctx.buyer_offer_is_open,
        last_seller_price=last_seller,
        concessions=concessions,
        max_concessions=seller.max_concessions,
        round_to=seller.round_to,
        has_transaction=bool(req.transaction_id),
        item_available=not (item.is_closed or item.is_hidden),
        item_reserved=item.is_reserved,
        buyer_spoke_last=ctx.buyer_spoke_last,
        confidence=c.confidence,
    )


def _reasoning(d: policy.Decision, c: Classification, reply: Reply | None) -> str:
    parts = [f"Intent {c.intent} ({c.confidence:.2f})."]
    if d.floor is not None:
        parts.append(f"Range £{d.floor:.2f}–£{d.ceiling:.2f}.")
    parts += [n.rstrip(".") + "." for n in d.notes]
    if reply and reply.attempts > 1:
        parts.append("Reply regenerated once." if reply.text else f"Reply rejected twice ({'; '.join(reply.problems)}).")
    return " ".join(parts)


async def decide_next_action(req: NextActionRequest, *, persona: str | None, tiers: list[BundleTier] | None) -> dict:
    ctx = thread_context(req)
    c = await classify(req, tiers)
    d = policy.decide(policy_input(req, ctx, c))

    reply: Reply | None = None
    needs_human, human_reason = d.needs_human, d.human_reason
    if d.action not in ("no_action", "ask_seller"):
        reply = await write_reply(req, action=d.action, offer_price=d.offer_price, persona=persona, tiers=tiers)
        if reply.text is None:
            needs_human = True
            human_reason = human_reason or "reply failed validation: " + "; ".join(reply.problems)

    return {
        "intent": c.intent,
        "sub_intents": c.sub_intents,
        "action": d.action,
        "reply_text": reply.text if reply else None,
        "offer_price": d.offer_price,
        "missing_facts": c.missing_facts,
        "needs_human": needs_human,
        "human_reason": human_reason,
        "confidence": round(c.confidence, 2),
        "reasoning": _reasoning(d, c, reply),
        "prompt_version": PROMPT_VERSION,
        "model": "+".join(m for m in (c.model, reply.model if reply else None) if m),
    }


async def next_action_for_conversation(db: AsyncSession, api_key: ApiKey, conversation_id: str, req: NextActionRequest) -> dict:
    seller = req.seller
    tiers = seller.bundle_tiers if seller.bundle_tiers is not None else [BundleTier(**t) for t in api_key.bundle_tiers or []]
    persona = seller.persona or api_key.seller_persona
    key_hash = api_key.key_hash

    # Stored facts (H1-03) fill in anything the request didn't send; the request wins.
    sent = {f.question_key for f in req.facts}
    stored = [f for f in await facts.list_facts(db, key_hash, req.item.id) if f["question_key"] not in sent]
    if stored:
        req = req.model_copy(update={"facts": list(req.facts) + [FactIn(question_key=f["question_key"], answer=f["answer"]) for f in stored]})

    out = await decide_next_action(req, persona=persona, tiers=tiers)
    if out["action"] == "ask_seller" and out["missing_facts"]:
        await facts.record_requests(db, key_hash, req.item.id, out["missing_facts"], conversation_id)

    await upsert_items(db, key_hash, [req.item])
    await upsert_buyers(db, key_hash, [req.buyer])

    draft_id = None
    price = out["offer_price"]
    if out["reply_text"]:
        row = MessageLog(
            id=uuid.uuid4(),
            api_key_hash=key_hash,
            conversation_id=conversation_id,
            direction="out",
            kind="offer" if out["action"] in policy.OFFER_ACTIONS else "text",
            text=out["reply_text"],
            offer_price_minor=round(price * 100) if price is not None else None,
            generated_by="haggle",
            prompt_version=v1_reply.VERSION,
        )
        db.add(row)
        draft_id = str(row.id)
    if out["action"] in policy.OFFER_ACTIONS and price is not None:
        db.add(
            Offer(
                api_key_hash=key_hash,
                transaction_id=req.transaction_id,
                conversation_id=conversation_id,
                direction="buyer" if out["action"] == "accept_offer" else "seller",
                action=out["action"],
                price_minor=round(price * 100),
                status="planned",
            )
        )
    await db.commit()
    return {**out, "draft_id": draft_id}
