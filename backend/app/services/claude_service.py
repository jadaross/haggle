from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass

import anthropic

from app.adapters.base import FavouriteEvent
from app.config import settings
from app.prompts import v1_followup, v1_opening

logger = logging.getLogger("haggle.claude")

_client = anthropic.Anthropic(
    api_key=settings.anthropic_api_key,
    timeout=30.0,
    max_retries=1,
)


class GeneratedMessage:
    def __init__(
        self,
        text: str,
        prompt_version: str,
        model: str,
        input_tokens: int,
        output_tokens: int,
        latency_ms: int,
    ) -> None:
        self.text = text
        self.prompt_version = prompt_version
        self.model = model
        self.input_tokens = input_tokens
        self.output_tokens = output_tokens
        self.latency_ms = latency_ms


def generate_opening_message(
    event: FavouriteEvent,
    floor_pct: int,
    seller_persona: str,
) -> GeneratedMessage:
    """
    Call Claude to generate a personalised opening message for a buyer
    who favourited one of the seller's items.
    """
    user_prompt = v1_opening.build_user_prompt(
        title=event.item.title,
        price=event.item.price,
        brand=event.item.brand,
        size=event.item.size,
        condition=event.item.condition,
        description=event.item.description,
        floor_pct=floor_pct,
        buyer_username=event.buyer.username,
        buyer_rating=event.buyer.rating,
        buyer_item_count=event.buyer.item_count,
        seller_persona=seller_persona,
    )

    t0 = time.monotonic()
    response = _client.messages.create(
        model=settings.claude_model,
        max_tokens=256,
        system=v1_opening.SYSTEM,
        messages=[{"role": "user", "content": user_prompt}],
    )
    latency_ms = int((time.monotonic() - t0) * 1000)

    text = response.content[0].text.strip()

    return GeneratedMessage(
        text=text,
        prompt_version=v1_opening.VERSION,
        model=settings.claude_model,
        input_tokens=response.usage.input_tokens,
        output_tokens=response.usage.output_tokens,
        latency_ms=latency_ms,
    )


def generate_followup_message(
    event: FavouriteEvent,
    floor_pct: int,
    seller_persona: str,
) -> GeneratedMessage:
    """Generate a follow-up message when there is prior conversation history."""
    user_prompt = v1_followup.build_user_prompt(
        title=event.item.title,
        price=event.item.price,
        brand=event.item.brand,
        floor_pct=floor_pct,
        buyer_username=event.buyer.username,
        seller_persona=seller_persona,
        previous_messages=event.previous_messages or [],
    )

    t0 = time.monotonic()
    response = _client.messages.create(
        model=settings.claude_model,
        max_tokens=256,
        system=v1_followup.SYSTEM,
        messages=[{"role": "user", "content": user_prompt}],
    )
    latency_ms = int((time.monotonic() - t0) * 1000)

    text = response.content[0].text.strip()

    return GeneratedMessage(
        text=text,
        prompt_version=v1_followup.VERSION,
        model=settings.claude_model,
        input_tokens=response.usage.input_tokens,
        output_tokens=response.usage.output_tokens,
        latency_ms=latency_ms,
    )


# ── v2: structured output (H0-07) ────────────────────────────────────────────

# Models that accept the server-side refusal fallback (`fallbacks: "default"`,
# beta server-side-fallback-2026-07-01). Haiku has no server-side fallback.
_FALLBACK_MODELS = ("claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2")
_FALLBACK_BETA = "server-side-fallback-2026-07-01"


@dataclass
class StructuredResult:
    data: dict
    model: str
    input_tokens: int
    output_tokens: int
    latency_ms: int


class StructuredGenerationError(Exception):
    """kind: refusal | invalid_json | api_error"""

    def __init__(self, kind: str, message: str = "") -> None:
        self.kind = kind
        super().__init__(f"{kind}: {message}" if message else kind)


def _create(**kwargs):
    model = kwargs["model"]
    if model in _FALLBACK_MODELS:
        return _client.beta.messages.create(**kwargs, betas=[_FALLBACK_BETA], fallbacks="default")
    return _client.messages.create(**kwargs)


def generate_structured(
    system: str,
    user: str,
    schema: dict | None = None,
    *,
    model: str | None = None,
    max_tokens: int = 2048,
    prompt_version: str = "",
    effort: str | None = None,
) -> StructuredResult:
    """
    One Claude call that must return a JSON object. With `schema`, the API
    constrains the output (output_config.format). Retries once if the text
    still doesn't parse (e.g. cut off at max_tokens). Raises
    StructuredGenerationError on refusal, API error or a second bad parse.
    """
    model = model or settings.model_draft
    output_config: dict = {"effort": effort or settings.draft_effort}
    if schema is not None:
        output_config["format"] = {"type": "json_schema", "schema": schema}
    kwargs = dict(
        model=model,
        max_tokens=max_tokens,
        system=system,
        messages=[{"role": "user", "content": user}],
        output_config=output_config,
    )

    in_tok = out_tok = 0
    t0 = time.monotonic()
    last_error = ""
    for _attempt in range(2):
        try:
            response = _create(**kwargs)
        except anthropic.APIError as e:
            raise StructuredGenerationError("api_error", type(e).__name__) from e
        in_tok += response.usage.input_tokens
        out_tok += response.usage.output_tokens
        if response.stop_reason == "refusal":
            details = getattr(response, "stop_details", None)
            raise StructuredGenerationError("refusal", str(getattr(details, "category", "") or ""))
        text = "".join(getattr(b, "text", "") for b in response.content if getattr(b, "type", "") == "text")
        try:
            data = json.loads(text)
            if not isinstance(data, dict):
                raise ValueError("not an object")
        except ValueError as e:
            last_error = f"{e} (stop_reason={response.stop_reason})"
            logger.warning("generate_structured %s: unparseable output, retrying: %s", prompt_version, last_error)
            continue
        return StructuredResult(
            data=data,
            model=getattr(response, "model", None) or model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            latency_ms=int((time.monotonic() - t0) * 1000),
        )
    raise StructuredGenerationError("invalid_json", last_error)
