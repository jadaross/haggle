# Haggle 2.0: build progress (Phases 0–2)

Running log for the ticket run. Newest entries at the bottom of each section.

## Status

| Ticket | Status | Commit | Notes |
|---|---|---|---|
| H0-00 | ✅ done | see `git log --grep H0-00` | Vitest + jsdom harness, chrome mock, fake Vinted, fixtures, pytest + Postgres |
| H0-01 | ✅ done | see `git log --grep H0-01` | `lib/guard.js`, `lib/presence.js`, popup kill switch + breaker banner, static write test |
| H0-02 | ✅ done | see `git log --grep H0-02` | `lib/vinted-client.js`; legacy `fetchNotifications` is now a shim (B6, B10 fixed). Verified live read-only. |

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
- H0-01: the legacy service worker now sends **only** through the guard, never creates conversations at poll time (B4), and doesn't send when the re-check fails (B8). This is a stop-gap until H0-05 replaces the pipeline. `lib/vinted-api.js` is allow-listed in the static test until H0-04 deletes it.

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
_(none yet)_
