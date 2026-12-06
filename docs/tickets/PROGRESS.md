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
| H0-08 | ⏳ prep done, waiting on user | see `git log --grep H0-08` | `lib/debug-write.js` + `self.debugWrite` (refused unless sync `debugWrites: true`; bypasses mode, respects kill switch/breaker, trips on 403/429/DataDome), `vintedWrites.sendOffer`. User steps below. |
| H0-07 | ✅ done | see `git log --grep H0-07` | Migration `0002_v2_core`, `/v2` router, shared schemas + `docs/schemas/*.json`, `v2_opening` structured prompt, floor/content guard, `generate_structured`, `/admin/api-keys`. Deployed 5 Dec: deploy log shows `0001 → 0002_v2_core`; `/v2/settings` 401s on a bad key (so the DB is reachable), OpenAPI lists `/v2/*` with `/events/favourite` deprecated. |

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

## New findings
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
- ~~Render Postgres gone~~ **Resolved 5 Dec:** the April free DB had expired (host no longer resolved). With the user's OK a new free `haggle-db` (Postgres 16, `dpg-dca1d367bikc73fcu5b0-a`) was created; the user set `DATABASE_URL` to its internal URL. **It expires 4 Jan 2027.** Before then: upgrade it to a paid plan or move `DATABASE_URL` to a non-expiring Postgres, or the backend goes down again. The old data (including API keys) is lost; issue a new key with `POST /admin/api-keys`.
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
