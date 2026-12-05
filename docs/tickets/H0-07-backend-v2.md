# H0-07 · Backend v2: data model, contract, prompts, tests

**Phase:** 0 · **Effort:** L · **Depends on:** H0-00 · **Blocks:** H0-05 (draft endpoint), H1-02, H1-03, H2-02

## Why
The backend only knows "favourite → one message". Phases 1–2 need conversations, item facts, offers, price changes and an audit trail. The current prompt also receives stub data (B1), so it was never tested on real inputs. Do the schema and contract work once, up front.

## Scope

### 1. Data model (one Alembic migration `0002_v2_core`)
All tables are keyed by `api_key_hash` (the existing convention).

| Table | Key columns |
|---|---|
| `items` | `api_key_hash, item_id` (PK pair), `title, price_minor int, currency, brand, size, condition, description, category, color, photos jsonb, url, first_seen_at, last_seen_at, status` (`active / reserved / sold / hidden / closed`) |
| `buyers` | `api_key_hash, buyer_id` (PK), `login, feedback_count, feedback_rating numeric, item_count, city, last_logged_in_at, is_past_buyer bool, first_seen_at` |
| `leads` | `id uuid, api_key_hash, notification_id, item_id, buyer_id, state, reason, conversation_id, transaction_id, created_at, updated_at`. Unique `(api_key_hash, notification_id)`. |
| `conversations` | `api_key_hash, conversation_id` (PK), `item_id, buyer_id, transaction_id, state` (`opened / replied / negotiating / reserved / sold / lost / dormant`), `last_buyer_msg_at, last_seller_msg_at, updated_at` |
| `messages_log` | `id, api_key_hash, conversation_id, direction (in/out), kind, text, offer_price_minor, created_at, generated_by (human / haggle), prompt_version` |
| `offers` | `id, api_key_hash, transaction_id, direction (seller / buyer), price_minor, status (sent / accepted / rejected / countered / expired), created_at` |
| `item_facts` | `id, api_key_hash, item_id, question_key, answer, source (seller / description / inferred), updated_at` |
| `price_changes` | `id, api_key_hash, item_id, old_price_minor, new_price_minor, reason, rule_id, status (planned / dry_run / executed / reverted), planned_for, executed_at` |
| `actions_audit` | mirror of the guard audit entry (H0-01) |
| `item_snapshots` | created in H2-02; **don't** create it here |

- Store money as integer minor units (pence).
- Keep the existing tables. `favourite_events` and `sent_messages` stay for history; new code writes to `leads` and `messages_log`.

### 2. API v2 (new router `app/routers/v2.py`, prefix `/v2`, same `X-API-Key` auth)
| Endpoint | Purpose |
|---|---|
| `POST /v2/leads/draft` | Input: `{lead_id, item: Item, buyer: Buyer, conversation: {messages: Msg[]}\|null, seller: {floor_pct, persona, bundle_tiers?}}`. Output: `{message_text, intended_discount_pct: number\|null, reasoning, prompt_version, model}`. **Idempotent** on `lead_id`, and enforces the server-side daily cap (the existing `HARD_DAILY_CAP` stays). |
| `POST /v2/items/upsert` | Batch upsert of normalised items (from the wardrobe refresh). |
| `POST /v2/buyers/upsert` | Batch upsert of buyers. |
| `POST /v2/audit` | Batch append of guard audit entries. |
| `GET /v2/settings` / `PUT /v2/settings` | Seller persona, floor, bundle tiers mirror. |

Keep `/events/favourite` working for one release (the old extension), and mark it deprecated in OpenAPI.

### 3. Shared schemas
Pydantic models `Item`, `Buyer`, `Msg` matching the extension's normalised models in H0-03 and H0-04 **exactly**. Add a JSON Schema export (`scripts/export_schemas.py` → `docs/schemas/*.json`). The extension tests validate their fixtures against these schemas so the two sides can't drift.

### 4. Prompt `v2_opening` (`app/prompts/v2_opening.py`)
- Uses the real fields: description (truncated to 600 chars), condition, size, brand, favourite count (as demand: "lots of interest" when ≥5), buyer feedback count (as "new member" vs "experienced buyer"), and bundle tiers.
- **Structured output:** have Claude return JSON `{message_text, mentions_price: bool, implied_price: number|null}`. The server computes `intended_discount_pct` and **rejects or regenerates once** if `implied_price < floor` or if the text contains a number that looks like a price below the floor.
- Keep the current style rules: short, casual, no em dashes, don't name Vinted.
- Personal-data rule: never ask for or include contact details, other platforms or payment outside Vinted. (Vinted's personal-data check would flag it, and the ToS bans it.)
- `VERSION = "v2_opening"`.

### 5. Model and service
- Read the `claude-api` skill and pick current model ids. Make the model configurable per task in `config.py`: `model_draft` (Sonnet class) and `model_classify` (Haiku class, used by H1-02).
- `claude_service.py` gains `generate_structured(system, user, schema)` with one retry on JSON parse failure.

### 6. Tests
- Migration up/down.
- Each v2 endpoint: auth, idempotency, cap, and validation errors.
- The `v2_opening` builder with full and sparse inputs (snapshot of the prompt text).
- The floor-violation guard with the fake Claude returning a below-floor price → regenerate → still bad → `422 floor_violation` (the extension then queues for approval).

## Out of scope
- The next-action engine (H1-02), fact-sheet endpoints (H1-03), pricing endpoints (H2).

## Acceptance criteria
- `alembic upgrade head` on a fresh DB, then `pytest` all green.
- The OpenAPI docs show `/v2/*`, and `/events/favourite` is marked deprecated.
- `docs/schemas/{item,buyer,msg}.json` are generated and committed.
- `CLAUDE.md` database table and module layout sections are updated.
- `backend/render.yaml` runs `alembic upgrade head` on deploy.

## Verification (user)
After deploy to Render, `curl -H "X-API-Key: …" $HAGGLE_API/v2/settings` returns 200. Confirm in the deploy logs that `alembic upgrade head` ran.

> **Correction (H0-07 run):** this ticket originally said Render already runs migrations on deploy. It didn't: `render.yaml` had no migration step. H0-07 adds `alembic upgrade head &&` to the start command (the free plan has no pre-deploy command).

## Files owned
`backend/**` (except `tests/conftest.py`, which H0-00 owns; extend it, don't rewrite it), `docs/schemas/**`, and `CLAUDE.md` backend sections.
