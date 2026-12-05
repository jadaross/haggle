# H1-02 · Backend next-action engine (intent, reply, decision)

**Phase:** 1 · **Effort:** L · **Depends on:** H0-07 · **Blocks:** H1-04, H1-05

## Why
To answer buyers well, Haggle needs to understand each incoming message and decide *what to do*, not just generate text. Price decisions must be **deterministic and auditable**, with the LLM proposing and code enforcing, so Haggle never gives away more than the seller allows.

## Scope

### 1. Endpoint `POST /v2/conversations/{id}/next-action`
Input:
```json
{ "item": Item, "buyer": Buyer, "messages": [Msg], "facts": [{ "question_key": "...", "answer": "..." }],
  "seller": { "floor_pct": 80, "auto_accept_pct": 95, "persona": "...", "bundle_tiers": [...] },
  "offer_bounds": { "min_price": 2.4, "max_price": 4.0 } | null,
  "open_offer": { "direction": "buyer", "price": 3.0, "offer_request_id": "..." } | null }
```
Output:
```json
{ "intent": "question|haggle|availability|ready_to_buy|logistics|smalltalk|hostile|spam_or_offplatform|other",
  "sub_intents": ["measurements"],
  "action": "reply" | "reply_and_offer" | "accept_offer" | "counter_offer" | "decline_offer" | "reserve" | "ask_seller" | "no_action",
  "reply_text": "..." | null,
  "offer_price": 3.6 | null,
  "missing_facts": ["pit_to_pit_cm"],
  "needs_human": true|false, "human_reason": "below floor" | "...",
  "confidence": 0.0-1.0, "prompt_version": "v1_next_action", "model": "..." }
```

### 2. Pipeline (in `app/services/next_action.py`)
1. **Classify** with `model_classify` (Haiku class) into `intent`, `sub_intents` and `missing_facts`. Facts are matched against the `facts` list and the item description. Use a fixed fact-key vocabulary (`measurements.pit_to_pit_cm`, `measurements.length_cm`, `measurements.waist_cm`, `measurements.inseam_cm`, `fit`, `flaws`, `authenticity`, `material`, `postage`, `bundle`, `colour_accuracy`, `smoke_pet_free`, …), defined in `app/prompts/fact_keys.py` and exported to `docs/schemas/fact_keys.json` for H1-03.
2. **Policy** (pure Python, `app/services/negotiation_policy.py`; shared with H1-05):
   - Inputs: list price, floor % (floor = max(list × floor_pct, `offer_bounds.min_price`)), auto-accept %, demand signal (`favouriteCount`, item age), buyer signal (feedback count, past buyer), the current open offer, and the number of prior concessions in this thread (from `messages`).
   - **Haggle:** if a buyer offer is ≥ the auto-accept price → `accept_offer`. If it's ≥ floor → `counter_offer` at the midpoint between the offer and the last seller price, rounded to £0.50. Higher demand means a smaller concession, and there are at most 3 concessions. If it's below the floor → `counter_offer` at the floor + `needs_human` when in approve mode, or decline politely if the offer is under 60% of list.
   - **Ready to buy** → `reserve` (only if a `transactionId` exists) + reply.
   - **Missing facts** → `ask_seller` (the reply is **not** auto-sent; H1-03 asks the seller) unless the description answers it.
   - **Hostile, spam or off-platform** (asks to pay outside Vinted, shares contact details) → `no_action` + `needs_human`.
   - All prices are clamped to `[floor, list]` and to `offer_bounds`. **An LLM output price is never used directly.**
3. **Generate** the reply with `model_draft` (Sonnet class), given the decided action and price. Rules: under 3 sentences, persona, answer only with facts provided (never invent measurements or flaws), and never mention another platform or contact details.
4. **Validate:** a post-check that the reply text contains no price other than `offer_price` or the list price, no URL or phone/email, and no em dashes. Regenerate once; if it fails again → `needs_human`.

### 3. Prompts
`app/prompts/v1_classify.py`, `app/prompts/v1_reply.py`, each with `VERSION`. Use few-shot examples drawn from realistic (synthetic) UK Vinted buyer messages, including:
- "would you take £3?"
- "what's the pit to pit?"
- "can you post today x"
- "is this still available"
- "do you do bundles"
- "can I pay through PayPal" (off-platform → needs_human)

### 4. Persistence
Write `messages_log` (direction `out`, `generated_by: haggle`, `prompt_version`), `offers` (planned), and **don't** mark anything as sent. The extension confirms via `POST /v2/messages/append` after guard execution.

## Out of scope
- UI (H1-04).
- Executing offers on Vinted (H1-05).
- Storing facts (H1-03 owns the `item_facts` endpoints; this ticket only reads the `facts` passed in).

## Acceptance criteria
- `negotiation_policy` is fully unit-tested as a table of cases. Every output price is ≥ floor and ≤ list, and there's property-based testing with `hypothesis` for random inputs.
- Classification eval: `backend/tests/evals/next_action_cases.jsonl` with at least 40 synthetic messages and expected intent and action. A test runs them against the **fake** Claude for wiring. A separate opt-in `pytest -m live_llm` runs the real models and reports accuracy (target ≥ 90% intent accuracy). Don't run it in CI by default.
- The validator rejects replies with off-platform contact, stray prices or em dashes (tests).
- p95 latency under 6 s with real models (measured in the live eval run and noted in the PR).

## Files owned
`backend/app/services/next_action.py`, `backend/app/services/negotiation_policy.py`, `backend/app/prompts/v1_classify.py`, `v1_reply.py`, `fact_keys.py`, the router addition in `v2.py`, `backend/tests/**` for these, and `docs/schemas/fact_keys.json`.
