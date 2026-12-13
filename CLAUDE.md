# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Haggle is a two-part system that auto-messages Vinted buyers who favourite the seller's listings:

1. **Chrome extension** (`extension/`) — polls Vinted's internal notification API, turns new favourites into leads, schedules delayed sends via `chrome.alarms`, drafts the message with the backend at send time, then sends it through Vinted's conversation API (via the safety guard) using the user's live browser session.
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

# Live next-action eval against the real models (opt-in, costs a few pence)
TEST_ANTHROPIC_API_KEY=sk-... pytest -m live_llm -s tests/evals

# Regenerate docs/schemas/*.json after changing app/schemas/v2.py
python scripts/export_schemas.py

# Create a new migration
alembic revision --autogenerate -m "description"

# Apply migrations
alembic upgrade head
```

`backend/.env` is gitignored. Copy `backend/.env.example` and fill in values.

## Extension

No build step. Load it in Chrome via **Extensions → Load unpacked → select the `extension/` directory**.

Tests: `cd extension && npx vitest run` (Vitest; jsdom for the sidebar and popup).

**Sidebar (H0-06)** is several classic content scripts sharing `window.Haggle`, loaded in order by `manifest.json`: `sidebar-util.js` → `sidebar-css.js` → `sidebar-views.js` (pure `(snapshot, ui) → HTML`) → feature files (`sidebar-facts.js` H1-03, `sidebar-inbox.js` H1-04, `sidebar-offers.js` H1-05: they wrap `H.views`, push CSS to `H.extraCss` and click handlers to `H.extraActions[name](el, ctx)`) → `sidebar.js` (Shadow DOM mount + events). UI tests mount the real scripts with `test/sidebar-harness.js`. It talks to the SW only with typed messages (`GET_STATE`, `APPROVE`, `DISCARD`, `SET_MODE`, `SET_KILL_SWITCH`, `RESET_BREAKER`, `SET_QUIET_HOURS`, `SET_BUDGETS`, `SAVE_SETTINGS`, `GET_ITEM_FACTS`, `SAVE_FACT`, `DELETE_FACT`, `GET_CONVERSATION`, `SEND_REPLY` (`withOffer`, `offerPrice`), `REGENERATE_DRAFT`, `DISMISS_DRAFT`, `SET_ITEM_OVERRIDE`, `SEND_NOW` (`id` = one lead, none = every queued lead); `content-script/composer.js` sends `USER_COMPOSING`) and re-renders on the single `STATE_UPDATED` broadcast (sent on sync-storage, `guardState` or `leads` changes). Tabs: Today (Buyers asked cards, waiting for you, dry-run log, recent activity) · Leads (row → item fact drawer) · Inbox (H1-04: list, conversation drawer, J/K/Enter/E) · Pricing placeholder · Settings. Confirmations (breaker reset, enabling auto) are rendered in the sidebar, never `window.confirm`. Budget overrides can only lower the defaults (clamped in the UI, the SW and the guard).

## Architecture

### Request flow

```
Vinted tab (browser)
  └─ job poll-leads (10 min ± 30%, lib/scheduler.js) reads notifications
       └─ new favourite → lead: detected → enriched (item, buyer, existing thread; read-only)
            └─ held 6 h (bundleWindowHours) so more favourites from the buyer join ONE bundle lead
            └─ one-shot alarm send:<leadId> after a human delay (spaced, ≥ 5 min apart)
                 └─ re-check item + thread (throws → no send, backoff, 3 tries)
                      └─ POST /v2/leads/draft (backend: auth → idempotent lead → cap → Claude → floor/content check)
                           └─ floor maths in the extension → guard.run(openInquiry? + sendReply)
                                └─ lead: sent | sent(dryRun) | awaiting_approval | skipped(reason)
                                     └─ ladder:<leadId>:offer at 36 h ± 2 h if the buyer stays silent (lib/ladder.js)
                                          └─ re-check → offer.send (clamped price) → ladder:<leadId>:note 35–60 s later

  └─ job poll-inbox (4 min ± 30% active, 15 min away, paused in quiet hours, lib/conversations.js)
       └─ 1 inbox read → threads only for NEW buyer messages (≤ 5 per run; never mark_as_read)
            └─ store `conversations` (awaiting_seller | awaiting_buyer | negotiating | reserved | sold | dormant)
                 ├─ link leads (sent → replied; buyer_waiting_reply → picked up)
                 ├─ bus event conversation.awaiting_seller (lib/bus.js) → reply co-pilot (lib/copilot.js, same job)
                 │    └─ cached thread + item + buyer + facts (+ seller_options only for price talk) → POST next-action
                 │         └─ draft: auto-eligible → one-shot reply:<convId> after 1–6 min (typing on Vinted cancels) | Inbox tab
                 │              └─ re-read thread (newer buyer msg → redraft; you replied → discard) → guard.run(message.reply)
                 │                   └─ POST /v2/messages/append (generated_by haggle, edited, draft_id); conv → awaiting_buyer
                 └─ POST /v2/conversations/upsert + /v2/messages/append (best-effort)
```

### Key design decisions

**Every Vinted write goes through `lib/guard.js` (H0-01).** Feature code wraps a write in an action and calls `guard.run({type, key, summary, payload, execute})`; the guard checks, in order: kill switch → circuit breaker → per-type mode (`off | dry_run | approve | auto`, default `dry_run`) → idempotency key → quiet hours (23:00–08:00) → presence (user touched a Vinted tab in the last 12 h) → budgets, then executes and audits. A 403, 429, DataDome challenge or core error code 10/102 trips the breaker for 24 h (reads too). Reads go through `guard.read()` (30 per 10 min, burst 5 per 10 s). `test/no-unguarded-writes.test.js` fails the build if a write bypasses the guard. A user approval skips only the `approve` step; `dry_run` still only logs.

**`lib/vinted-client.js` is the only way to call Vinted (H0-02).** It runs one generic, self-contained injected function (`injectedRequest`) in the most recently focused, fully loaded `www.vinted.co.uk` tab via `chrome.scripting.executeScript`, so session and DataDome cookies ride along. It never opens or navigates tabs; with no tab it throws `VintedError("no_tab")`. Hosts: `core.vinted.co.uk/api/v2` (legacy Rails), `api.vinted.co.uk/<service>` (gateway, adds `Platform: web` + `X-Next-App: marketplace-web`), `api.edge.vinted.co.uk` and `www.vinted.co.uk/web/api`. On a 401 it calls `POST www…/web/api/auth/refresh` and retries once. Failures throw `VintedError` with `kind` ∈ `auth | forbidden | rate_limited | challenge | not_found | envelope | network | no_tab | bad_request | server`. GETs go through `guard.read`; write wrappers live on `vintedWrites` and may only be called inside `guard.run`. Injected functions can only use their own arguments and browser globals (bug B1), so never write another one: add a typed wrapper to `vinted` instead.

**CSRF: bundle constant, trap as override.** Vinted's client sends `X-CSRF-Token: 75f6c9fa-dc8e-4e52-a000-e09dd4084b3e` (a literal in its bundle; it may rotate on their deploys; `CSRF_FALLBACK` in `vinted-client.js`). `content-script/main-world-trap.js` still runs in the page's MAIN world at `document_start` and copies any CSRF it sees on Vinted's own requests to `data-haggle-csrf`. When present, that value wins.

**`chrome.alarms` instead of `setInterval`** — MV3 service workers are killed after ~30s of inactivity. Alarms survive worker termination and are the only reliable timer in MV3. `lib/scheduler.js` wraps them: periodic jobs re-arm as jittered one-shots, one-shot payloads live in `schedulerPayloads`, a per-alarm mutex in storage stops double runs, and nothing runs while the kill switch is on or the breaker is open. `background/service-worker.js` is wiring only (jobs, message router, debug helpers).

**Facts (`lib/facts.js`, H1-03)** — backend-only client: `getFacts(itemId)` (10 min cache), `saveFact` (PUT, then bus `facts.updated {itemId, key}`), pending questions cached in `factsPending`, and `extractChanged()` (after `refresh-wardrobe`, ≤ 5 changed descriptions from the JSON-LD cache per run; no Vinted reads). `FACT_LABELS` must match `docs/schemas/fact_keys.json` (tested).

**Reply co-pilot (`lib/copilot.js`, H1-04)** — drafts live in `chrome.storage.local` `replyDrafts` (one per conversation: `ready | scheduled | needs_you | no_action | error | stale | dry_run | sent | dismissed | discarded`). It drafts from the thread `pollInbox` cached in `conversationThreads` (no extra read), and reads `seller_options` only for price talk. Auto-send needs all of: `message.reply` mode `auto`, `needsHuman` false, confidence ≥ 0.8, action `reply`, intent in question (no missing facts) / availability / logistics / smalltalk (`autoEligibility`, table-tested). In dry run the same drafts are "sent" through the guard so the dry-run log shows what auto would do. Guard key `reply:${convId}:${basedOnMsgId}`: never two replies to one buyer message. Offer drafts follow their own guard type's mode (see below): the Vinted step runs first, the text 35–60 s later; if the step fails or is blocked the text is never sent on its own, and after a dry-run step the text is only logged (`guard.run(..., {dryRun: true})`).

**Offers (`lib/negotiator.js` + pure `lib/offer-policy.js`, H1-05)** — plugs into the co-pilot via `setOfferExecutor`. `reply_and_offer` → `sendOffer` (`offer.send`); `counter_offer` with a buyer request → reject + `sendOffer` as ONE `offer.respond` action (guard status `partial` + a notification if only the reject lands; the key counts as done, never retried); `accept_offer` → accept the request (refused below the floor); `decline_offer` → reject; `reserve` → `setReservation(true)` (`reservation.set`) plus a one-shot `unreserve:<tid>` at 48 h that re-reads the transaction and releases it if unpaid (runs as approved; retried hourly while you're away). Every seller price is re-clamped right before the write against a fresh `seller_options` read, the floor (rounded up to the penny) and the list price. Auto only with confidence ≥ 0.8 and accept ≥ auto-accept %, counter/offer ≥ floor + 5 points, reserve always, decline never. Settings: `autoAcceptPct` (95), `maxConcessions` (3), `roundTo` (0.5), `itemOverrides {itemId: {floorPct, autoAcceptPct}}` in sync storage, mirrored to `/v2/settings` `negotiation`. Offer and reservation modes default to dry run like everything else.

**Leads (`lib/leads.js`, H0-05)** are a persisted state machine in `chrome.storage.local` `leads` (pruned after 30 days): `detected → enriched → drafted → sent | awaiting_approval | skipped(reason) | discarded`. Poll never writes or drafts. The send job drafts at send time; `belowFloor()` (deterministic, from `intended_discount_pct` and £/% in the text) forces approval in `auto`. `leads.approve(id, text?)` re-runs the guard with `approved: true`; `leads.discard(id)`. H1-06: a new favourite is held `bundleWindowHours` (6; 0 = off) and later favourites from the same buyer fold into it (`kind: "bundle"`, `itemIds`; the others end `skipped/bundled`); at send time a bundle opens the conversation on its dearest still-active item and drafts with `variant: "bundle_opener"` plus the seller's bundle tiers (settings, else `vinted.bundleDiscounts()`). With `crossSell` on (default off), single openers carry up to 2 same-size active wardrobe items as `suggestions` (`pickSuggestions`). Every opener first checks the touch caps. **Away from the laptop:** errors that mean you're away (Vinted network/5xx/auth/DataDome kinds, `no_tab`, backend unreachable, guard blocks; `awayReason()`) make the lead wait 5–10 min (30–60 for the rest) with `waitReason` and never use a try, until Haggle has held it 48 h (`STALE_MS`, from `createdAt`); after that they count as tries again, and a lead held > 48 h in approve/auto is drafted and goes to Waiting for you (`reason: stale`) instead of sending late. **Send now:** `leads.sendNow(ids|null)` re-plans queued (`enriched`/`scheduled`) leads with `guard.plannedSlots` (first now, then 4–6 min apart inside the unsolicited + global budgets, so ≤ 3 an hour); each still runs the normal send job. Leads tab: Send now per row, Send all now.

**Favourite ladder (`lib/ladder.js`, H1-06)** — after an opener (`leads.onOpenerSent`), one-shot `ladder:<leadId>:offer` at `afterHours` (36) ± 2 h. At run time it cancels unless: lead still `sent`, conversation still `awaiting_buyer`/`opened` and no newer message in a fresh thread read (our opener is matched by `sentMessageId`), item active, favourite count not below (count at send + favourites since) (un-favourite heuristic), first ladder for buyer + item, caps OK; a bundle with active tiers never gets one. Price = `clampOffer(list × (1 − discountPct))` (floor, Vinted bounds, rounding). `offer.send` mode applies (auto only ≥ floor + 5 points, else waits for you in Today as `ladder:<leadId>`, `APPROVE`/`DISCARD`); after a dry-run opener it's only logged. Then the `offer_note` draft goes out as `message.unsolicited` (approved). The inbox watcher cancels it on any buyer/seller message, sale or reservation (`conversations.onLeadConversation`). Settings `favouriteLadder` (`[]` = off), shown as Settings → Favourites. **Touch caps (`lib/touches.js`)**: ≤ 2 Haggle touches per (buyer, item) ever, ≤ 3 per buyer in 7 days; only real sends count.

**Dual-layer rate limiting** — the extension's guard budgets every write (`lib/guard.js`); the backend enforces a daily cap again against `daily_rate_limits` in Postgres. The backend also applies a hard cap (`HARD_DAILY_CAP`, default 50) regardless of per-key config.

**API keys are stored hashed** — raw keys are SHA-256 hashed (`event_processor.py:hash_key`) before any DB writes. The hash is used as a foreign key across tables.

**Texting style (`app/prompts/style.py`)** — every buyer-facing prompt (opener, bundle opener, offer note, reply) includes the shared `STYLE` block: casual, lowercase OK, light punctuation, the item named the way a person says it, no emojis, greeting varies hey/heyy/hiya, "x" only sometimes. `style.variation(seed)` picks the greeting, the "x" (≈ 1 in 3) and, for openers, the angle in code, seeded by lead id or the buyer message so redrafts stay stable and buyers of the same item get different sentences. `tidy()` strips emojis and dashes and writes £24.00 as £24. `BANNED_PHRASES` ("let me know if you're interested", "feel free", "I saw you liked", …) earn one rewrite; a draft is never dropped or sent to `needs_human` over style alone. The seller's own past messages (`voiceExamples` in sync storage, Settings → My voice, ≤ 10 × 300 chars) travel as `seller.voice_examples` and are appended to the prompt. Changing `STYLE` means bumping every prompt that includes it.

**Prompt versioning** — every `SentMessage` row records `prompt_version` (set in `app/prompts/v1_opening.py` as `VERSION = "v1_opening"`). When changing the prompt, bump the version string so historical rows stay attributed correctly.

### Vinted endpoint quirks (verified Dec 2026)

Full reference: `docs/vinted-api.md` (✅ = verified live, 📦 = bundle-only). Things that look wrong but are intentional:

- **Notifications live on the gateway:** `api.vinted.co.uk/inbox-notifications/v1/notifications` is the only notifications endpoint the client calls. `www…/api/v2/notifications` 404s; never probe alternatives.
- **Notifications are filtered after pagination and kept ~7 days.** `total_entries` counts entries the API won't return, so pages are uneven. `vinted.allNotifications()` uses `per_page=50` and pages until an empty page (or `total_pages`, hard stop 10). There's no endpoint listing everyone who favourited an item.
- **Favourite link format:** `/items/{itemId}/want_it/new?offering_id={buyerId}`. `offering_id` is the favouriter, `subject_id` is the item, and the notification's `user_id` is *you*. The legacy `vintedfr://messaging?item_id=X&user_id=Y` format is still parsed. Favourites are `entry_type === 20` (50 = price drop on a favourited item, 290 = feedback nudge). Parse with `vinted-client.js:parseFavourite`.
- **Item and buyer data live in `lib/items.js` and `lib/buyers.js` (H0-03).** `getItem(id)` → `{ok, item}` from the wardrobe cache (15 min) plus JSON-LD (7 days per item); it never returns a £0 stub (`item_unavailable` instead). `getBuyer(id)` caches users + feedback summary for 24 h. The legacy pipeline reads them through `toLegacyItem`/`toLegacyUser` until H0-05.
- **Your own items come from the wardrobe, descriptions from JSON-LD.** `GET core…/wardrobe/{myUserId}/items?per_page=96` returns price (`{amount: "12.0", currency_code}`), brand, size, condition (`status`), photos, `favourite_count`, `view_count` and the reserved/hidden/closed flags. The description, category and colour come from the schema.org `Product` JSON-LD block in `/items/{id}` HTML (~1.6 MB; fetch rarely). `/api/v2/items/{id}` and friends don't exist; never call them.
- **Messages are normalised in `lib/messages.js` (H0-04).** `normaliseMessage` handles both shapes (main: `sender_id`, `data.entity`; legacy: `entity.user_id`, `created_at_ts`; never `m.user_id`, bug B3). `findConversation` only reads the inbox; a conversation is opened only by `vintedWrites.openInquiry` inside `guard.run`. `settings.messagingApi` (sync storage) picks `main` (the default since H0-08 verified every write live on 6 Dec 2026) or `legacy` for writes. `POST /messaging/main/inquiries` needs `item_ids` and `receiver_id` as strings (numbers → 400).
- **Messaging uses `api.vinted.co.uk/messaging/main/*`.** In the inbox, `last_message` is a summary (`message_type: legacy_last_message`, `data.content`). Full threads come from `conversations/{uuid}`. Ids and `sender_id` are strings; `entity.user_id` is a number. Buyer offers are `legacy_offer_request` messages with an `offer_request_id` and numeric `status`.
- **`api.vinted.co.uk` is CORS-blocked from `www.vinted.co.uk`** except for services that send ACAO headers (notifications, messaging, escrow-orders). `api.vinted.co.uk/api/v2/*` doesn't exist. Don't add cross-host fallbacks.

### Service worker debug helpers

When working on the extension, these are exposed on `self` in the SW console (chrome://extensions → "service worker" link):

- `await debugForceQueue()` — take the first favourite notification, rebuild its lead from scratch (bypasses dedup), enrich, draft now and stop at `awaiting_approval` regardless of mode. The fastest way to verify the full pipeline (notifs → item/buyer → backend → lead → sidebar).
- `await debugForceSend()` — same, but then goes through `guard.run` and respects the mode (dry-run only logs).
- `await debugLeads()` — all leads, newest first. `await debugConversations()` — the inbox store. `await debugDrafts()` — reply drafts; `await debugDraft("<uuid>")` — redraft one conversation now (backend call; respects the mode, dry run only logs). `await debugRunJob("poll-leads")` runs a job now (same pause/tab/mutex rules).
- `await debugClear()` — wipe leads, `seen_events`, scheduler payloads/locks and `send:*` alarms. Settings (toggle / API key / modes / floor) survive. Used to reset state between test runs.
- `await debugVinted("me")`, `await debugVinted("notifications")`, `await debugVinted("allNotifications")`, … — any read-only `vinted.*` call from `lib/vinted-client.js`.
- `await debugItem("<itemId>")` / `await debugBuyer("<userId>")` — the normalised `Item` (`lib/items.js`: wardrobe + JSON-LD, cached) and `Buyer` (`lib/buyers.js`, fresh read).
- `await debugConversation("<uuid>")` / `await debugFindConversation(itemId, buyerId)` — normalised messages with roles (`lib/messages.js`), and the read-only inbox lookup.
- `await debugTripBreaker("test")` — trip the global circuit breaker (as if Vinted returned a 403) to check the notification, the popup banner and the reset.
- `await debugWrite(name, args)` — H0-08 only: one hand-run write (`openInquiry | sendReply | sendOffer | markRead`), refused unless `chrome.storage.sync` `debugWrites` is `true`. Agents never run it.
- `self.guard` — the guard itself, e.g. `await guard.getStatus()`.

`chrome.runtime.sendMessage(...)` does NOT work from the SW console — the SW doesn't receive its own outbound messages. Always call the `self.debug*` helpers directly.

### Database tables

All v2 tables are keyed by `api_key_hash`; money is integer minor units (pence).

| Table | Purpose |
|---|---|
| `api_keys` | Per-seller keys with floor_pct, daily_limit, persona, bundle_tiers (jsonb) |
| `leads` | One row per favourite notification (`notification_id` = the extension's `lead_id`, unique per key). `state`/`reason` track the pipeline; `draft` (jsonb) stores the generated draft so `/v2/leads/draft` is idempotent |
| `items` | Normalised listings (from `/v2/items/upsert` and drafts); `status` ∈ active/reserved/sold/hidden/closed |
| `buyers` | Normalised buyers (feedback count/rating, item count, `is_past_buyer`) |
| `conversations` | One per Vinted conversation; `state` ∈ opened/replied/negotiating/reserved/sold/lost/dormant |
| `messages_log` | Every message in/out; `generated_by` human/haggle, `prompt_version` |
| `offers` | Offers on a transaction or conversation (`client_key` = the extension's guard key, `offer_request_id`) (seller/buyer; planned/sent/accepted/rejected/countered/expired; `action` = the next-action that planned it) |
| `item_facts` | Answers to buyer questions per item (seller/description/inferred), H1-03 |
| `price_changes` | Planned and executed price changes (planned/dry_run/executed/reverted), H2 |
| `actions_audit` | Mirror of the extension guard's audit log (`/v2/audit`, deduped on entry id) |
| `daily_rate_limits` | Rolling daily counter keyed by (api_key_hash, date); v1 sends and v2 drafts both count |
| `favourite_events`, `sent_messages` | v1 history (deprecated `/events/favourite`); new code doesn't write them |
| `checkpoints*` | LangGraph schema stubs (unused) |

### Lead states (v2)

`received` → `drafted` (happy path) · `rate_limited` (daily cap hit; retryable) · `draft_rejected` (`reason` = floor_violation / content_violation after one regeneration; the extension queues it for approval). H0-05 adds the extension-side states.

### API v2 (`app/routers/v2.py`, `X-API-Key` header)

- `POST /v2/leads/draft`: `{lead_id, item: Item, buyer: Buyer, conversation: {messages: Msg[]}|null, seller: {floor_pct, persona, bundle_tiers?, voice_examples?}, variant?: opener|offer_note|bundle_opener, offer_price?, items?: Item[], suggestions?: Item[]}` (prompt versions are now `v3_opening`, `v3_offer_note`, `v3_bundle_opener`, `v2_reply`: see Texting style. H1-06: `offer_note` = `v2_offer_note`, needs `offer_price` within [floor, list] and may name no other price; `bundle_opener` = `v2_bundle_opener`, 2–10 `items`, only listed prices and tier percentages pass `check_bundle`; `suggestions` ≤ 2 add a cross-sell paragraph, recorded as `v2_opening+xsell`) → `{message_text, intended_discount_pct, reasoning, prompt_version, model}`. Idempotent on `lead_id`; enforces min(per-key daily_limit, `HARD_DAILY_CAP`) (429). The draft is checked for prices below the floor and for contact details, links or platform names; one regeneration, then `422 floor_violation | content_violation`. Claude failures (refusal, API error, bad JSON twice) → `502 generation_failed`.
- `POST /v2/items/upsert`, `POST /v2/buyers/upsert` (batches ≤ 500), `POST /v2/audit` (guard entries), `GET|PUT /v2/settings` (partial PUT).
- `POST /v2/offers/upsert` (H1-05, ≤ 200, camelCase `OfferUpsert`): upsert by the extension's guard key (`offers.client_key`); `/v2/settings` also carries `negotiation {auto_accept_pct, max_concessions, round_to, item_overrides}`. Migration `0007_offers`.
- `POST /v2/conversations/upsert` (≤ 200, camelCase `ConversationUpsert`; a lead link once set is kept) and `POST /v2/messages/append` (`Msg[]` ≤ 500; buyer/seller text and offers only, deduped on the Vinted message id) — H1-01, migration `0003_inbox`.
- `POST /v2/conversations/{id}/next-action` (H1-02): `{item, buyer, messages: Msg[], facts: [{question_key, answer}], seller: {floor_pct, auto_accept_pct=95, persona?, bundle_tiers?, max_concessions=3, round_to=0.5, voice_examples?}, offer_bounds?: {min_price, max_price}, open_offer?: {direction, price, offer_request_id?}, transaction_id?}` → `{intent, sub_intents, action, reply_text, offer_price, missing_facts, needs_human, human_reason, confidence, reasoning, prompt_version, model, draft_id}`. Classify (Haiku, `v1_classify`) → **deterministic policy** (`app/services/negotiation_policy.py`: every price in [max(list × floor_pct, offer_bounds.min), min(list, offer_bounds.max)], never a model's number; buyer prices come from `open_offer` or are parsed from the buyer's text) → reply (Sonnet, `v1_reply`) → validator (only the list price and `offer_price` may appear, no contact details/links/platform names/dashes; one regeneration, then `needs_human`). Offers and `reserve` need `transaction_id`; without one the price goes in a plain `reply`. The reply is stored in `messages_log` (out, `haggle`, unsent) and offers as `offers.status = planned`; nothing is marked sent. Fact keys are a fixed vocabulary (`app/prompts/fact_keys.py` → `docs/schemas/fact_keys.json`).
- Facts (H1-03): `GET /v2/items/{item_id}/facts` (item answers override wardrobe defaults stored under `item_id = "*"`), `PUT|DELETE /v2/items/{item_id}/facts/{question_key}` (`{answer}`, source `seller`; links/emails/phones/handles stripped, ≤ 300 chars), `POST /v2/items/{item_id}/facts/extract` (`{title, description}`; Haiku `v1_extract_facts`, explicit facts only, every number must appear in the description, never overwrites a seller answer, no-op when the description hash is unchanged), `GET /v2/facts/pending` (one entry per item+question, `ask_count` = distinct conversations). Next-action merges stored facts into the request and records `ask_seller` questions as pending. Migration `0005_facts`.
- `Item`, `Buyer`, `Msg` (`app/schemas/v2.py`) are the extension's normalised models, camelCase, unknown fields rejected. After changing one (or `fact_keys.py`) run `python scripts/export_schemas.py` (writes `docs/schemas/*.json`; a test fails while they're stale).
- `/events/favourite` is deprecated (one release, old extension only).
- `POST /admin/api-keys` (header `X-Admin-Secret: $HAGGLE_SECRET_KEY`, hidden from OpenAPI) issues a new API key and returns the raw key once. Use it after a database reset; Render's free Postgres accepts no external connections.

### Models

`config.py`: `model_draft = "claude-sonnet-5-5"` (drafting, effort `low`), `model_classify = "claude-haiku-5-5"` (H1-02 classifier, effort `low`). v1 keeps `claude_model`. `claude_service.generate_structured()` uses structured outputs (`output_config.format` json_schema), retries once on unparseable JSON, sends Sonnet/Opus calls with the server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`), and raises `StructuredGenerationError(kind)` on refusal or API error. The SDK is pinned to `anthropic>=2.17,<3` (what Render installs). Buyer usernames are never sent to Claude.

### Backend module layout

- `app/routers/` — route handlers: `v2.py` (current), `events.py` (deprecated v1), `stats.py`
- `app/schemas/v2.py` — the shared contract (`Item`, `Buyer`, `Msg`) and v2 request/response models
- `app/services/drafts.py` — the `/v2/leads/draft` pipeline, floor and content checks, item/buyer upserts
- `app/services/next_action.py` + `negotiation_policy.py` — the next-action pipeline and the pure, property-tested price policy (H1-02; H1-05 reuses the policy)
- `app/services/claude_service.py` — Anthropic SDK wrapper: `generate_structured()` (v2) and the v1 generators
- `app/prompts/v2_opening.py` — v2 prompt, output schema and `build_user_prompt()` (H1-06: `v2_offer_note.py`, `v2_bundle_opener.py` variants); `v1_classify.py` / `v1_reply.py` / `fact_keys.py` for next-action; `v1_opening.py` / `v1_followup.py` for the deprecated path
- `app/services/event_processor.py` — v1 pipeline; also `hash_key` / `resolve_api_key` used by v2 auth
- `app/adapters/` — v1 payload parsing
- `app/services/inbox.py` — conversation and message sync (H1-01)
- `app/db/` — SQLAlchemy async engine, models, Alembic migrations (`0001` initial, `0002_v2_core`, `0003_inbox`, `0004_next_action`)

## Deployment

Backend deploys to Render via `backend/render.yaml`. A push to `main` that touches `backend/` triggers a redeploy (Render ignores changes outside `rootDir`). The start command runs `alembic upgrade head` before uvicorn, so migrations apply on every deploy and a failing migration fails the deploy. Never push a red backend. The `DATABASE_URL` is injected automatically from the linked Render Postgres instance; `ANTHROPIC_API_KEY` must be set manually in the Render dashboard.
