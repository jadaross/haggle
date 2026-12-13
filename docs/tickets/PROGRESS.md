# Haggle 2.0: build progress (Phases 0–2)

Running log for the ticket run. Newest entries at the bottom of each section.

## Status

| Ticket | Status | Commit | Notes |
|---|---|---|---|
| H0-00 | ✅ done | see `git log --grep H0-00` | Vitest + jsdom harness, chrome mock, fake Vinted, fixtures, pytest + Postgres |
| H0-01 | ✅ done | see `git log --grep H0-01` | `lib/guard.js`, `lib/presence.js`, popup kill switch + breaker banner, static write test |
| H0-02 | ✅ done | see `git log --grep H0-02` | `lib/vinted-client.js`; legacy `fetchNotifications` is now a shim (B6, B10 fixed). Verified live read-only. |
| H0-03 | ✅ done | see `git log --grep H0-03` | `lib/items.js` (wardrobe cache 15 min, JSON-LD detail 7 days, `item_unavailable`), `lib/buyers.js` (24 h), legacy `fetchItem`/`fetchUser` deleted, SW shim (`toLegacyItem`/`toLegacyUser`), `debugItem`/`debugBuyer`. B1 test flipped to passing. **Live check pending (user):** see below. |
| H0-04 | ✅ done (writes unverified) | see `git log --grep H0-04` | `lib/messages.js` (normaliser for both shapes, `whoSpokeLast`, read-only `findConversation`, `getConversation`), `vintedWrites.openInquiry/sendReply/markRead` with `messagingApi` flag (default `legacy` until H0-08), `lib/vinted-api.js` deleted, SW migrated (B3, B4 fixed). |
| H0-08 | ✅ done (verified live 6 Dec) | see `git log --grep H0-08` | `lib/debug-write.js` + `self.debugWrite` (refused unless sync `debugWrites: true`; bypasses mode, respects kill switch/breaker, trips on 403/429/DataDome), `vintedWrites.sendOffer`. User steps below. |
| H0-05 | ✅ done | see `git log --grep H0-05` | `lib/scheduler.js`, `lib/leads.js`, `lib/backend-client.js` (`/v2/leads/draft`); SW is 162 lines of wiring. B4/B7/B8 fixed. Deleted `render-client.js`, `rate-limiter.js`, `session.js` (+ the `cookies` permission). **User soak pending** (below). |
| H0-06 | ✅ done | see `git log --grep H0-06` | Sidebar split into `sidebar-util/css/views.js` + `sidebar.js` (shared `window.Haggle`), tabs Today · Leads · Inbox · Pricing · Settings, safety strip, in-sidebar confirms, typed SW messages + `STATE_UPDATED`. Popup mode picker now sets the guard mode for openers. |
| H1-01 | ✅ done (SSE part deferred) | see `git log --grep H1-01` | `lib/conversations.js` (poll-inbox, state store, lead linking), `lib/bus.js`, scheduler `nextDelayMs`; backend `/v2/conversations/upsert`, `/v2/messages/append`, migration `0003_inbox` (deployed 6 Dec: Render log shows `0002_v2_core -> 0003_inbox`; `/v2/messages/append` answers 401 without a key). |
| H0-07 | ✅ done | see `git log --grep H0-07` | Migration `0002_v2_core`, `/v2` router, shared schemas + `docs/schemas/*.json`, `v2_opening` structured prompt, floor/content guard, `generate_structured`, `/admin/api-keys`. Deployed 5 Dec: deploy log shows `0001 → 0002_v2_core`; `/v2/settings` 401s on a bad key (so the DB is reachable), OpenAPI lists `/v2/*` with `/events/favourite` deprecated. |
| H1-02 | ✅ done | see `git log --grep H1-02` | `negotiation_policy.py` (pure; 35-case table + hypothesis), `next_action.py`, prompts `v1_classify` / `v1_reply`, `fact_keys.py` → `docs/schemas/fact_keys.json`, route `POST /v2/conversations/{id}/next-action`, migration `0004_next_action`. Live eval 6 Dec: intent 49/49, action 48/49 before a bundle fix (rechecked live after), p95 5.24 s. |
| H1-03 | ✅ done | see `git log --grep H1-03` | Backend facts endpoints + `v1_extract_facts` + pending questions (migration `0005_facts`); `lib/facts.js`; sidebar `sidebar-facts.js` (Buyers asked cards, item drawer, Settings answers for all items). **User verification pending** (answer a question, see the next buyer's draft use it, after H1-04). |
| H1-04 | ✅ done | see `git log --grep H1-04` | `lib/copilot.js` (draft loop, staleness, auto-eligibility, composing cancel, guarded send, backend append), Inbox tab + conversation drawer (`sidebar-inbox.js`), `content-script/composer.js`; backend `/v2/messages/append` completes drafts (migration `0006_reply_copilot`). **User verification pending** (a week in approve, then check the edit rate). |
| H1-05 | ✅ done | see `git log --grep H1-05` | Backend `/v2/offers/upsert` + `/v2/settings` `negotiation` (migration `0007_offers`, deployed); `acceptOfferRequest/rejectOfferRequest/setReservation`; `lib/offer-policy.js`; `lib/negotiator.js` (atomic counter, guard `partial`, 48 h unreserve); co-pilot offer flow; Settings → Offers, per-item limits in the item drawer, action buttons in the conversation drawer (`sidebar-offers.js`). Fixed: `getSettings` dropped `persona`. **User verification pending** (friend's account: counter, accept above auto-accept, reserve + 48 h unreserve). |
| H1-06 | ✅ done | see `git log --grep H1-06` | Backend `variant` on `/v2/leads/draft` (`v2_offer_note`, `v2_bundle_opener`, cross-sell `suggestions` → `v2_opening+xsell`; no migration). Extension `lib/ladder.js` (36 h follow-up offer + note, cancellation from the inbox watcher, approvals in Today), `lib/touches.js` (caps), 6 h bundling and cross-sell in `lib/leads.js`, Settings → Favourites. **User verification pending** (3 days dry run, then `offer.send: approve`). |

## How to run the tests
- `scripts/test.sh` runs both suites.
- Extension: `cd extension && npm ci && npx vitest run`.
- Backend: `cd backend && TEST_DATABASE_URL=postgresql+asyncpg://localhost/haggle_test .venv/bin/pytest`.
  Without `TEST_DATABASE_URL` the DB tests are skipped. The conftest refuses any DB whose name lacks `test` or that is on Render, and always overrides `DATABASE_URL` so `backend/.env` is never used by tests.

## Deviations from tickets
- H0-00: the fake Vinted lives in `test/fake-vinted.js` with a route table (`*` = one path segment). `createStandardFakeVinted()` pre-wires every read fixture, and `test/setup.js` installs a fresh chrome mock + fake Vinted before every test.
- H0-00: added `me.json` and `bundle-discounts.json` fixtures (needed by H0-02/H0-03/H1-06).
- H0-01: **kill switch semantics:** `killSwitch: true` (sync storage) means *engaged*, i.e. everything stops (reads too). Default off. The old `enabled` toggle still exists as Haggle's on/off.
- H0-01: **breaker auto-closes after 24 h** (the ticket's acceptance criteria) as well as being user-resettable from the popup. The README ground rule says "only the user can reset it"; the ticket text won. Change `BREAKER_DURATION_MS` handling if you want manual-only.
- H0-01: **read budget** is two sliding windows, 30 per 10 min and 5 per 10 s (the "burst ≤ 5"). The burst limit waits ≤ 12 s; the 10-min limit throws `GuardBlockedError("read_budget")` with `retryAfterMs`.
- H0-01: **`dry_run` beats approval.** `guard.run(action, {approved:true})` skips only the `approve` step; in `dry_run` it still only logs. This keeps "nothing leaves in dry-run" absolute.
- H0-01: **migration:** a legacy `mode` of `auto`, `threshold` or `manual` maps to `approve` for `message.unsolicited` (the ticket said only `auto`; `manual`/`threshold` users were already reviewing each message, so `approve` is the faithful equivalent). Everything else is `dry_run`.
- H0-01: execute failures return a fifth status, `failed` (with `error.kind`); budgets count the attempt.
- H0-02: `VintedError` adds `server` (5xx) to the ticket's kinds. HTML where JSON was expected counts as a DataDome challenge (fail closed), so a 5xx HTML error page will trip the breaker. That's deliberate.
- H0-02: fixtures were updated to the live-verified shapes (see `test/fixtures/README.md`).
- H0-07: extra columns beyond the ticket's "key columns": `leads.draft` (jsonb, stores the draft for idempotency), `items.favourite_count/view_count/listed_at` (from the normalised Item, needed by H2), `api_keys.bundle_tiers` (for `/v2/settings`).
- H0-07: `/v2/leads/draft` also refuses drafts with contact details, links or platform names (`422 content_violation`), with the same one-regeneration rule as the floor check. Em dashes are fixed server-side instead of regenerating. A refused lead stays refused (repeat calls return the same 422 without calling Claude); a `rate_limited` or `generation_failed` lead can be retried. Only successful drafts count against the daily cap.
- H0-07: the price check reads `£N`, `N quid/pounds`, `£N off` (→ list price − N) and `N% off` (→ list price × (1 − N%)), except percentages matching a configured bundle tier.
- H0-07: models: `model_draft = claude-sonnet-5-5` (effort `low`, server-side refusal fallback `"default"`), `model_classify = claude-haiku-5-5`. v1 keeps `claude-sonnet-4-6`.
- H0-07: **SDK pin:** Render was installing `anthropic` 2.17.0 (unpinned `>=0.40`) while the local venv had 0.97. `pyproject.toml` now pins `anthropic>=2.17,<3`; the local venv was upgraded to match.
- H0-07: buyer usernames are not sent to Claude (the prompt describes the buyer as new/experienced only).
- H0-07: `Item`/`Buyer`/`Msg` forbid unknown fields and require every key (nullable where the ticket says null). The extension-side fixture validation against `docs/schemas/*.json` lands with H0-03/H0-04, when the normalised fixtures exist.
- H0-01: the legacy service worker now sends **only** through the guard, never creates conversations at poll time (B4), and doesn't send when the re-check fails (B8). This is a stop-gap until H0-05 replaces the pipeline. `lib/vinted-api.js` is allow-listed in the static test until H0-04 deletes it.

- H0-03: `getItem` returns `{ok:true,item}` or `{ok:false,reason:"item_unavailable"}` (not a bare Item) so callers can't mistake a miss for an item. `me` is cached 24 h in `meCache`; buyers in `buyerCache`. Concurrent callers share one in-flight request, so parallel leads still cost one wardrobe call.
- H0-03: JSON-LD fills gaps the wardrobe leaves (brand, photos) and is the only source for items not in your wardrobe. An HTML 404/5xx leaves the item without a description; DataDome/403/429/auth/no-tab errors are rethrown so the lead stops.
- H0-03: `feedbackRating` comes only from `user_feedbacks/summary` (null when the summary is null); `feedbackCount` falls back to the user's `feedback_count`. `listedAt` uses `created_at_ts` or the first photo's `high_resolution.timestamp` when present, else null.
- H0-03: extension-side schema validation of normalised Items/Buyers against `docs/schemas/*.json` now runs in `test/items.test.js` / `test/buyers.test.js` (small validator in `test/schema-check.js`).

- H0-04: `messagingApi` lives in `chrome.storage.sync` and defaults to **`legacy`** (core `/api/v2/conversations` + `/replies {reply:{body}}`, the shape Haggle always sent with), since H0-08 hasn't run. Flip the default to `main` once H0-08 steps 1–3 pass. The flag also picks the read endpoint for UUIDs; numeric ids always read legacy.
- H0-04: legacy has no mark-as-read endpoint, so `markRead` returns `{status:"unsupported"}` on that path.
- H0-04: `role` is `system` for status/action messages even when they carry a sender id (the fixture's "Conversation started" has the buyer's). Photo-only messages get the text `[photo]`; system messages use their `title`.
- H0-04: the Msg schema description says `lib/conversations.js`; the module is `lib/messages.js` as the ticket says. Fix the description in `app/schemas/v2.py` with the next backend change.
- H0-04: the legacy pipeline now reads prior messages through `findConversation` + `getConversation`, so "you already messaged" skips and follow-ups work again; a failed read skips the lead (`conversation_read_error`) rather than guessing.

- H0-05: one-shot alarms are named `<job>:<id>` (`send:<leadId>`), periodic ones by job name. Old `haggle-poll` / `haggle-send-*` alarms are cleared on install/startup.
- H0-05: sends are spaced cumulatively: each lead's send is `max(now, previous scheduled send) + humanDelay` (5–30 min), so a batch of 5 spans ≥ 20 min, and later polls queue behind earlier ones.
- H0-05: enrichment (`detected → enriched`) is retried on later polls, max 3 tries, then `skipped: enrich_failed`. A second lead for the same item+buyer is `skipped: duplicate_lead`.
- H0-05: the send job checks quiet hours **before** drafting (unless the mode is `dry_run`), so no Claude call is wasted at night. Backend 429 → retry in ~3 h; 422 → `skipped: draft_rejected:<reason>` (the backend returns no text to approve); 401 → `skipped: invalid_api_key`; 5xx/network → backoff like a failed re-check.
- H0-05: `sent` with `dryRun: true` is the dry-run end state. Below-floor drafts in `auto` go to `awaiting_approval` (reason `below_floor`) without a guard entry; `approve` mode goes through the guard's queue (reason `mode_approve`).
- H0-05: the old sidebar is fed from `leads` (`likesLog`/`pendingQueue` derived in `getSidebarState`) instead of writing `likes_log`; H0-06 replaces it. The state snapshot also carries `leads` and `guard`.
- H0-05: the session-cookie check is gone: the Vinted client already handles auth (refresh on 401, `auth` errors), and jobs need a Vinted tab anyway.

- H0-06: the sidebar never sees the API key: `GET_STATE` sends `apiKeySet` and the last 4 characters; the key field is write-only.
- H0-06: "Needs you" shows lead approvals (approve / edit / discard) and any non-lead guard approvals (discard only, since their `execute` isn't persisted). Choosing `auto` in a mode selector, or "enable auto" on a dry-run entry, opens the same confirmation listing the limits.
- H0-06: the popup's three modes now map to the guard's `message.unsolicited` mode (`dry_run | approve | auto`); the old `settings.mode` is unused. "Negotiating" became "In queue" (leads enriched/scheduled/drafted).
- H0-06: the old header mode picker and the "done" tab are gone; old `likes_log` / `pending_queue` storage is no longer read or written.

- H1-01: novelty is judged on the inbox's `last_message.id` (stored as `inboxLastMsgId`), not the thread's last id, because the inbox entry is a summary and the ids needn't match.
- H1-01: state precedence is sold > reserved > negotiating > awaiting_seller > dormant (14 days) > awaiting_buyer > opened. "Open offer" = a buyer offer request with status 10 (or none) that's still `current`, or a `current` seller offer. Reservation is read from an inbox status containing "reserv" (unverified: no reservation field is known yet).
- H1-01: thread reads use the gateway (`vinted.conversation`, verified read-only) regardless of `messagingApi`.
- H1-01: a lead becomes `replied` only if it was really sent (not dry-run) and the buyer wrote after it; a `buyer_waiting_reply` lead gets `handoff: inbox_picked_up`. The backend `conversations.state` check now allows `awaiting_seller` / `awaiting_buyer` (`replied` kept for old rows).
- H1-01: the optional SSE hint (`settings.useSSE`, off by default) is **not built yet**; polling covers the acceptance criteria.

- H1-02: **buyer prices** come from `open_offer` (direction buyer) or are parsed from the buyer's latest text (`£N`, `N quid`, "take/do/for N"), never from the classifier. A number above 1.5 × list is ignored.
- H1-02: **policy details** the ticket left open: concession weight 0.5 of the gap (0.35 at ≥ 5 favourites, 0.25 at ≥ 10, 0.6 for listings ≥ 60 days old with < 5 favourites, +0.05 for past buyers or ≥ 20 reviews); counters never exceed the seller's last offered price, and if the rounded counter wouldn't beat the buyer's offer (or the offer meets the seller's last price) it's an `accept_offer`. After `max_concessions` the seller holds the last price. "Any discount?" with no number → `reply_and_offer` one step towards the floor. Below floor → `counter_offer` at the floor + `needs_human` **always** (the extension's mode decides what happens next; H1-05 only auto-sends ≥ floor + 5%). Concessions = price drops across the seller's offer messages (plus a seller `open_offer`).
- H1-02: **no transaction** (no `transaction_id` in the request, a new field) turns offer actions into a plain `reply` carrying the price; `reserve` likewise. A haggle with no number whose classification has `missing_facts` (e.g. "do you do bundles?" with no bundle tiers) goes to `ask_seller` instead of discounting. `ask_seller` and `no_action` generate no reply.
- H1-02: other intents: reserved item + price talk → `reply` + `needs_human`; closed/hidden item → `no_action` + `needs_human`; `other` → `reply` + `needs_human`; classifier confidence < 0.5 → `needs_human`; seller spoke last → `no_action`.
- H1-02: the validator is strict about dashes, but if a regenerated reply's only problem is a dash it's tidied rather than refused. Prices without a `£`/"quid" (e.g. "can't do 24") aren't detected; the prompt forbids restating the buyer's number.
- H1-02: response extras: `reasoning` (policy notes) and `draft_id` (the `messages_log` row). `prompt_version` is `v1_classify+v1_reply` and `model` is both model ids joined with `+` (the ticket's example said `v1_next_action`). No daily cap or idempotency on this endpoint (the ticket asks for neither); every call is two Claude calls.
- H1-02: `offers` gained `conversation_id` and `action`, `transaction_id` became nullable and `status` allows `planned` (migration `0004_next_action`). The extension's later `/v2/messages/append` stores the sent message as a separate row (`generated_by: human`); linking it to the draft is left to H1-04.

- H1-03: pending questions are kept per (item, question) in a new `fact_requests` table; `ask_count` counts distinct conversations, so one buyer asking twice counts once. A wardrobe-wide answer (`*`) clears that question on every item. Extraction also drops any answer containing a number that isn't in the description (a deterministic check against inferred or converted measurements), and replaces only `description`-sourced facts.
- H1-03: next-action merges the stored facts itself (the request's facts win), so the extension doesn't have to send them; `lib/facts.js` `factsForRequest` is still used by the co-pilot when available.
- H1-03: the extension hashes descriptions from the JSON-LD cache (`itemDetailCache`) rather than the wardrobe (which has no description), so only items Haggle has already looked at get extracted. Measurement questions have no "use for all items" option.

- H1-04: the co-pilot runs inside the `poll-inbox` job (right after the watcher) and after a fact is saved, rather than as its own periodic job. At most 5 drafts per run; the rest are re-queued on the bus.
- H1-04: the watcher caches each thread it fetched (`conversationThreads`, last 40 messages), so drafting costs no extra Vinted read. Sending re-reads the thread once (staleness check), like the opener's re-check.
- H1-04: drafts that need approval are not put in the guard's approval queue; they live in the Inbox tab and the Send button calls `guard.run` with `approved: true`. In dry run, auto-eligible drafts still go through `guard.run` after the human delay, so the dry-run log shows "would have replied". `message.reply` off → no drafts (no Claude spend).
- H1-04: `/v2/messages/append` takes `generated_by`, `edited` and `draft_id` at the batch level; with `draft_id`, the stored next-action row becomes the sent message instead of a second row.

- H1-05: offer and reservation modes default to **dry run**, not approve as the ticket says (ground rule: new features ship in dry run). Switch them to approve in Settings to try the friend's-account checks.
- H1-05: the text after an offer waits 35–60 s, not 20–60 s: the guard's global 30 s minimum gap would otherwise block it. After a dry-run offer the text is forced to dry run (`guard.run` `opts.dryRun`), so a reply never mentions an offer that wasn't made.
- H1-05: the guard gained a `partial` status: the key counts as executed (never retried) and the user is notified. Used by the counter (reject landed, new offer failed).
- H1-05: the 48 h unreserve runs as approved (the seller agreed to the hold when reserving), still subject to dry run, kill switch, breakers, quiet hours, presence and budgets. Blocked by presence (you're away), it retries hourly. A transaction counts as purchased when it has an `order` or its `status_title` mentions paid/sold/shipped/completed/cancelled (the numeric statuses aren't documented yet).
- H1-05: an approved "accept" of a buyer request below the floor is refused (accept it on Vinted yourself if you really want to). Declining a price the buyer only wrote in text has no Vinted step, so it's a plain reply.
- H1-05: `offers` rows are keyed by the guard key (`client_key`); the `planned` rows next-action writes are not linked to them.
- Fix (found in H1-05): `getSettings()` reads sync storage with a defaults object, which returns only the listed keys, so `persona` was never read back and never reached a draft. Every setting is now listed.

- H1-06: every new favourite now waits for the bundle window (6 h by default, Settings → Favourites, 0 = off) before its opener, as the ticket says; the H0-05 pipeline tests run with the window off.
- H1-06: the ladder is stored as `favouriteLadder` but only the `offer` step exists (a "final" step is H2). Settings clamp it to 24–96 h and 5–30 %.
- H1-06: the follow-up offer counts as a "Haggle touch" only when it really goes out; dry runs touch nobody, so the caps don't stop a dry-run log.
- H1-06: auto-sending the follow-up needs the same margin as any proactive offer (floor + 5 points); otherwise it waits in Today.
- H1-06: the note after the offer is a `message.unsolicited` action run as approved (it belongs to the offer you or auto mode let through). If drafting it fails, the offer stands alone.
- H1-06: a bundle only checks the dearest item's conversation; a separate thread on another bundled item isn't detected (rare; the caps still apply).
- H1-06: the un-favourite check is a heuristic (count now < count at send + favourites detected since); it may skip a buyer who still favourites the item when somebody else un-favourited it.

## New findings
- 6 Dec (H0-08, user): `openInquiry` on the gateway sent numeric ids and got `400 INVALID_INPUT` ("cannot unmarshal number … item_ids.0 of type string"). The SPA bundle sends both `item_ids` and `receiver_id` as strings, so the wrapper now does too. Nothing was opened, and the breaker stayed closed. **Retried after the fix: ✅ `openInquiry` (gateway) → `{conversationId, transactionId}`**, the first verified live write. Then ✅ `sendReply`, ✅ `sendOffer` (£5.50 on the test transaction; reads back as `legacy_offer` / `offer_message`, `price:{amount,currency_code}`, `current:true`), ✅ `markRead`, all on the gateway, with roles read back as seller. **`MESSAGING_API_DEFAULT` is now `main`.** `debugWrites` switched off again by the user.
- 6 Dec (user test): a friend favourited item 10074945371 (favourite_count went up) but **Vinted sent no favourite notification**; only a "now following you" one (entry_type 30). So some favourites never reach the notifications feed, and Haggle can't see them (there's no "who favourited this" endpoint). Haggle can only act on favourites Vinted notifies about.
- 6 Dec: the 5 Dec favourite (entry_type 20) produced no lead after the upgrade, because the old pipeline had already put it in `seen_events`. Expected; new favourites will create leads.
- **5 Dec 2026, H0-02 live read-only check** (own tab, keys/counts only; all ✅ in `vinted-api.md` updated):
  - Client headers work as-is on core and gateway; the trap had captured a CSRF on page load.
  - Notifications: 13 favourites on one page at `per_page=50`, all in the new `want_it/new?offering_id=` format; `user_id` is always the seller.
  - Wardrobe: 27 items in one call; `price.amount` is a string; `brand`/`size` strings.
  - JSON-LD: `image` is a **string**, `offers.price` a **number**.
  - `user_feedbacks/summary` returns `user_feedback_summary: null` for buyers with no feedback.
  - Inbox `last_message` is a summary (`legacy_last_message`, `data.content`), not a full message. `sender_id` is a string.
  - **Buyer offers are visible read-only:** `legacy_offer_request` / `offer_request_message` with `offer_request_id`, `transaction_id`, `price{amount,currency_code}`, numeric `status` (20 Accepted, 30 Declined; pending presumably 10) and `current`. This answers most of H0-08 step 5 without a write.
  - Sold threads have `data: {escrow_order_id, order_id}` and no `transaction_id`.
  - `seller_options` money fields are `{amount, currency_code}`.

## Blocked / waiting on the user
**Run `scripts/manual-steps.sh`**: a terminal wizard that walks through every step below in order (results go to `~/.haggle-manual-steps`, outside the repo).
- ~~Render Postgres gone~~ **Resolved 5 Dec:** the April free DB had expired (host no longer resolved). With the user's OK a new free `haggle-db` (Postgres 16, `dpg-dca1d367bikc73fcu5b0-a`) was created; the user set `DATABASE_URL` to its internal URL. **It expires 4 Jan 2027.** Before then: upgrade it to a paid plan or move `DATABASE_URL` to a non-expiring Postgres, or the backend goes down again. The old data (including API keys) is lost; issue a new key with `POST /admin/api-keys`.
- **User (H0-05 soak):** reload the extension and leave it in dry-run (the default) for a day with a Vinted tab open. `await debugLeads()` in the SW console should show leads with real prices, and dry-run ones with `draft.text`; the Network tab should show no POST to vinted.co.uk. Then set `message.unsolicited` to `approve` (popup/settings) and approve one by hand.
- **User (H0-08 spike, ≈15 min, writes, you only):** reload the extension, open the SW console, then:
  1. `await chrome.storage.sync.set({debugWrites:true})`
  2. `await debugWrite("openInquiry", {itemId:"…", buyerId:"…"})`: note the response and whether the buyer sees an empty thread.
  3. `await debugWrite("sendReply", {conversationId:"<uuid from 2>", text:"Hi! Still available if you're interested"})`
  4. `await debugConversation("<uuid>", "main")`: your message should show with role `seller`.
  5. `await debugWrite("sendOffer", {transactionId:"<tid from 2>", price:<within seller_options>})`
  6. Optional: a friend makes an offer; run `debugConversation` again.
  7. `await debugWrite("markRead", {conversationId:"<uuid>"})`
  8. `await chrome.storage.sync.set({debugWrites:false})`, then paste the outputs here (ids/names can be redacted). Each call uses the gateway (`main`) API; pass `api:"legacy"` in the args to test the old one.
- **User (H0-04 verification, read-only):** `await debugConversation("<uuid from your inbox URL>")` should show messages with the right `buyer`/`seller` roles (add `"main"` as a second argument to try the gateway read).
- **User (H0-03 verification, read-only):** reload the extension, then in the SW console run `await debugItem("<one of your item ids>")` (should show the right price, brand, size and description) and `await debugBuyer("<a favouriter id>")` (should show a feedback count).
- **User:** issue a new API key (the old one was in the deleted DB) and paste it into the popup.

- Tone (6 Dec, after the first live opener "Hey, I saw you liked my post. Let me know if you're interested." read as a bot): shared casual style in `app/prompts/style.py`, banned stiff phrases (one rewrite, never a dropped lead), emojis stripped, seeded greeting / "x" / opener angle, £24.00 → £24, and Settings → My voice (`voiceExamples` → `seller.voice_examples`). Prompt versions bumped: `v3_opening`, `v3_opening+xsell`, `v3_offer_note`, `v3_bundle_opener`, `v2_reply`. **User step:** paste 5–10 real messages into My voice; review drafts in approve mode for a few days.
- Send now / away fixes (13 Dec): queued openers failed as `recheck_failed` when the laptop woke up offline (each failed re-check used one of 3 tries). Now away-type errors wait without using a try (until the lead is 48 h old), leads held > 48 h wait for approval (`stale`), and the Leads tab has Send now / Send all now (4–6 min apart via `guard.plannedSlots`, guard budgets unchanged). A 4xx or unknown error still uses tries.
