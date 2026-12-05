# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Haggle is a two-part system that auto-messages Vinted buyers who favourite the seller's listings:

1. **Chrome extension** (`extension/`) — polls Vinted's internal notification API, detects new favourites, schedules delayed sends via `chrome.alarms`, calls the backend to generate a message, then sends it through Vinted's conversation API using the user's live browser session.
2. **FastAPI backend** (`backend/`) — validates the API key, deduplicates events, checks rate limits, calls Claude to generate a personalised opening message, and persists everything to PostgreSQL. Deployed to Render (`backend/render.yaml`).

## Backend commands

All commands run from `backend/`.

```bash
# Install (editable + dev extras)
pip install -e ".[dev]"

# Run locally (reads backend/.env)
uvicorn app.main:app --reload

# Run all tests
pytest

# Run a single test file
pytest tests/path/to/test_file.py

# Create a new migration
alembic revision --autogenerate -m "description"

# Apply migrations
alembic upgrade head
```

`backend/.env` is gitignored. Copy `backend/.env.example` and fill in values.

## Extension

No build step. Load it in Chrome via **Extensions → Load unpacked → select the `extension/` directory**.

## Architecture

### Request flow

```
Vinted tab (browser)
  └─ extension service-worker polls /notifications every 10 min
       └─ new favourite detected → chrome.alarms schedules a send (5–30 min delay)
            └─ alarm fires → POST /events/favourite to backend
                 └─ backend: auth → deduplicate → rate-limit → Claude → persist
                      └─ returns message_text
                           └─ extension calls Vinted /conversations + /replies
                                └─ POST /events/{id}/sent to confirm
```

### Key design decisions

**Every Vinted write goes through `lib/guard.js` (H0-01).** Feature code wraps a write in an action and calls `guard.run({type, key, summary, payload, execute})`; the guard checks, in order: kill switch → circuit breaker → per-type mode (`off | dry_run | approve | auto`, default `dry_run`) → idempotency key → quiet hours (23:00–08:00) → presence (user touched a Vinted tab in the last 12 h) → budgets, then executes and audits. A 403, 429, DataDome challenge or core error code 10/102 trips the breaker for 24 h (reads too). Reads go through `guard.read()` (30 per 10 min, burst 5 per 10 s). `test/no-unguarded-writes.test.js` fails the build if a write bypasses the guard. A user approval skips only the `approve` step; `dry_run` still only logs.

**`lib/vinted-client.js` is the only way to call Vinted (H0-02).** It runs one generic, self-contained injected function (`injectedRequest`) in the most recently focused, fully loaded `www.vinted.co.uk` tab via `chrome.scripting.executeScript`, so session and DataDome cookies ride along. It never opens or navigates tabs; with no tab it throws `VintedError("no_tab")`. Hosts: `core.vinted.co.uk/api/v2` (legacy Rails), `api.vinted.co.uk/<service>` (gateway, adds `Platform: web` + `X-Next-App: marketplace-web`), `api.edge.vinted.co.uk` and `www.vinted.co.uk/web/api`. On a 401 it calls `POST www…/web/api/auth/refresh` and retries once. Failures throw `VintedError` with `kind` ∈ `auth | forbidden | rate_limited | challenge | not_found | envelope | network | no_tab | bad_request | server`. GETs go through `guard.read`; write wrappers live on `vintedWrites` and may only be called inside `guard.run`. Injected functions can only use their own arguments and browser globals (bug B1), so never write another one: add a typed wrapper to `vinted` instead.

**CSRF: bundle constant, trap as override.** Vinted's client sends `X-CSRF-Token: 75f6c9fa-dc8e-4e52-a000-e09dd4084b3e` (a literal in its bundle; it may rotate on their deploys; `CSRF_FALLBACK` in `vinted-client.js`). `content-script/main-world-trap.js` still runs in the page's MAIN world at `document_start` and copies any CSRF it sees on Vinted's own requests to `data-haggle-csrf`. When present, that value wins.

**`chrome.alarms` instead of `setInterval`** — MV3 service workers are killed after ~30s of inactivity. Alarms survive worker termination and are the only reliable timer in MV3.

**Dual-layer rate limiting** — the extension does a client-side check against `chrome.storage` counts; the backend enforces it again against `daily_rate_limits` in Postgres. The backend also applies a hard cap (`HARD_DAILY_CAP`, default 50) regardless of per-key config.

**API keys are stored hashed** — raw keys are SHA-256 hashed (`event_processor.py:hash_key`) before any DB writes. The hash is used as a foreign key across tables.

**Prompt versioning** — every `SentMessage` row records `prompt_version` (set in `app/prompts/v1_opening.py` as `VERSION = "v1_opening"`). When changing the prompt, bump the version string so historical rows stay attributed correctly.

### Vinted endpoint quirks (verified Dec 2026)

Full reference: `docs/vinted-api.md` (✅ = verified live, 📦 = bundle-only). Things that look wrong but are intentional:

- **Notifications live on the gateway:** `api.vinted.co.uk/inbox-notifications/v1/notifications` is the only notifications endpoint the client calls. `www…/api/v2/notifications` 404s; never probe alternatives.
- **Notifications are filtered after pagination and kept ~7 days.** `total_entries` counts entries the API won't return, so pages are uneven. `vinted.allNotifications()` uses `per_page=50` and pages until an empty page (or `total_pages`, hard stop 10). There's no endpoint listing everyone who favourited an item.
- **Favourite link format:** `/items/{itemId}/want_it/new?offering_id={buyerId}`. `offering_id` is the favouriter, `subject_id` is the item, and the notification's `user_id` is *you*. The legacy `vintedfr://messaging?item_id=X&user_id=Y` format is still parsed. Favourites are `entry_type === 20` (50 = price drop on a favourited item, 290 = feedback nudge). Parse with `vinted-client.js:parseFavourite`.
- **Your own items come from the wardrobe, descriptions from JSON-LD.** `GET core…/wardrobe/{myUserId}/items?per_page=96` returns price (`{amount: "12.0", currency_code}`), brand, size, condition (`status`), photos, `favourite_count`, `view_count` and the reserved/hidden/closed flags. The description, category and colour come from the schema.org `Product` JSON-LD block in `/items/{id}` HTML (~1.6 MB; fetch rarely). `/api/v2/items/{id}` and friends don't exist; never call them.
- **Messaging uses `api.vinted.co.uk/messaging/main/*`.** In the inbox, `last_message` is a summary (`message_type: legacy_last_message`, `data.content`). Full threads come from `conversations/{uuid}`. Ids and `sender_id` are strings; `entity.user_id` is a number. Buyer offers are `legacy_offer_request` messages with an `offer_request_id` and numeric `status`.
- **`api.vinted.co.uk` is CORS-blocked from `www.vinted.co.uk`** except for services that send ACAO headers (notifications, messaging, escrow-orders). `api.vinted.co.uk/api/v2/*` doesn't exist. Don't add cross-host fallbacks.

### Service worker debug helpers

When working on the extension, these are exposed on `self` in the SW console (chrome://extensions → "service worker" link):

- `await debugForceQueue()` — fetch the first favourite notification, bypass dedup, force the result into the pending-review queue regardless of mode. The fastest way to verify the full pipeline (notifs → item/user fetch → backend → queue → sidebar render).
- `await debugForceSend()` — same but respects mode (auto-sends in auto mode).
- `await debugClear()` — wipe `likes_log`, `pending_queue`, `seen_events`, daily counter. Settings (toggle / API key / mode / floor) survive. Used to reset state between test runs.
- `await debugVinted("me")`, `await debugVinted("notifications")`, `await debugVinted("allNotifications")`, … — any read-only `vinted.*` call from `lib/vinted-client.js`.
- `await debugTripBreaker("test")` — trip the global circuit breaker (as if Vinted returned a 403) to check the notification, the popup banner and the reset.
- `self.guard` — the guard itself, e.g. `await guard.getStatus()`.

`chrome.runtime.sendMessage(...)` does NOT work from the SW console — the SW doesn't receive its own outbound messages. Always call the `self.debug*` helpers directly.

### Database tables

| Table | Purpose |
|---|---|
| `api_keys` | Per-seller keys with floor_pct, daily_limit, persona |
| `favourite_events` | One row per notification; status tracks pipeline stage |
| `sent_messages` | Generated messages with token counts and latency |
| `daily_rate_limits` | Rolling daily counter keyed by (api_key_hash, date) |
| `checkpoints*` | LangGraph schema stubs for a future multi-turn V2 |

### Event status lifecycle

`received` → `generating` → `sent` (happy path)  
`received` → `rate_limited` (daily cap hit)

### Backend module layout

- `app/adapters/` — parse raw extension payloads into typed dataclasses (`base.py` defines `FavouriteEvent`, `Item`, `Buyer`)
- `app/services/event_processor.py` — the main pipeline function; orchestrates all steps
- `app/services/claude_service.py` — thin Anthropic SDK wrapper; returns a `GeneratedMessage`
- `app/prompts/v1_opening.py` — prompt templates and `build_user_prompt()`
- `app/routers/` — FastAPI route handlers (events, stats)
- `app/db/` — SQLAlchemy async engine, models, Alembic migrations

## Deployment

Backend deploys to Render via `backend/render.yaml`. Push to `main` triggers a redeploy. The `DATABASE_URL` is injected automatically from the linked Render Postgres instance; `ANTHROPIC_API_KEY` must be set manually in the Render dashboard.
