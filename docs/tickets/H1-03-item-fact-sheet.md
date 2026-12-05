# H1-03 · Item fact sheet (seller knowledge base)

**Phase:** 1 · **Effort:** M · **Depends on:** H0-03, H0-07 (and the fact-key vocabulary from H1-02, so coordinate early) · **Blocks:** quality of H1-04

## Why
Most buyer questions are about measurements, fit, flaws and postage, which the listing often doesn't answer. Haggle must **never invent** these. Instead it asks the seller once, stores the answer, and reuses it for every future buyer of that item, so the seller answers each question at most once per item.

## Scope

### 1. Backend endpoints (in `v2.py`)
- `GET /v2/items/{item_id}/facts` → `[{question_key, answer, source, updated_at}]`
- `PUT /v2/items/{item_id}/facts/{question_key}` `{answer}` → upsert (`source: seller`)
- `POST /v2/items/{item_id}/facts/extract`: runs once per item description change. The classify model extracts facts **explicitly present** in the description (e.g. "pit to pit 48cm" → `measurements.pit_to_pit_cm = 48`) with `source: description`. **No inference.** Called by the extension after the wardrobe refresh when the description hash changes.
- `GET /v2/facts/pending` → questions buyers asked that have no answer yet: `[{item_id, question_key, first_asked_at, ask_count, conversation_ids}]`. Populated by H1-02 whenever `action == ask_seller`.

### 2. Extension
- `extension/lib/facts.js`: a cached client for the endpoints above. `getFacts(itemId)` is passed into next-action calls.
- **Sidebar "Needs you" cards** (in the H0-06 Today view): "rubyn99 asked: what's the pit to pit? (Elite Eleven sports bra)". The card has an inline answer box with **Save & reply**, which saves the fact and triggers H1-04's draft regeneration for every conversation waiting on that fact.
- **Item drawer** (from Leads or Inbox rows): shows all facts for the item, editable, with source badges (`seller` / `description`).
- **Common facts quick-fill:** wardrobe-level defaults that apply to all items (e.g. `postage: "I post within 1–2 days"`, `smoke_pet_free: "Smoke and pet free home"`), stored with `item_id = "*"` and overridden per item.

### 3. Guardrails
- Facts are plain text, max 300 chars, and are stripped of URLs, phone numbers and emails on save (backend validation) so contact details can never end up in auto-replies.

## Out of scope
- Generating replies (H1-02 and H1-04).

## Acceptance criteria
- Backend tests: CRUD, wildcard fallback (`*` vs item-specific precedence), contact-detail stripping, extraction with the fake model (only explicit values; "approx" values are kept with the word "approx").
- Extension tests: answering a pending card calls `PUT` then emits `facts.updated(itemId, key)` on the bus (H1-04 listens).
- A pending question asked by 3 buyers on the same item produces **one** card with `ask_count: 3`.

## Verification (user)
Answer one pending question in the sidebar, then confirm the next buyer asking the same thing gets a draft using your answer (visible in the Inbox tab after H1-04).

## Files owned
`extension/lib/facts.js`, the fact cards and item drawer UI files under `content-script/`, the facts endpoints in `backend/app/routers/v2.py`, `backend/app/services/facts.py`, tests.
