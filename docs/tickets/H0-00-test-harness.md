# H0-00 · Test harness, fixtures and fake Vinted

**Phase:** 0 · **Effort:** S · **Depends on:** — · **Blocks:** every other ticket

## Why
There are no tests anywhere. Bugs B1 (an injected function referencing an outside helper) and B3 (wrong message field paths) would have been caught by the most basic tests. Every later ticket needs a shared way to test extension code without a real browser or Vinted account.

## Scope

### Extension (`extension/`)
1. Add `extension/package.json` (dev-only; the extension still loads unpacked, with no build step) containing `vitest` and `jsdom`, and the script `"test": "vitest run"`.
2. `extension/test/chrome-mock.js`: an in-memory mock of the `chrome.*` APIs used by the codebase. It covers `storage.sync/local` (get/set/remove with defaults), `alarms` (create/get/clear/onAlarm, with a manual `fire(name)` helper), `tabs.query`, `scripting.executeScript`, `cookies.get`, `runtime.sendMessage/onMessage`, `notifications.create`, and `action.setBadgeText/Color`.
3. `chrome.scripting.executeScript` mock: it must **serialise `func` with `func.toString()` and re-evaluate it in a fresh scope** (`new Function`) before calling it with `args`. That reproduces the real MV3 behaviour, where closures and outer-scope helpers aren't available. Provide `globalThis.fetch` inside that scope from the fake Vinted below.
4. `extension/test/fake-vinted.js`: a `fetch` handler keyed on `METHOD host+path` that returns fixture JSON with configurable status. It records every request (method, URL, headers, body) for assertions, and can simulate 401, 403, 429, a DataDome HTML response, and a core envelope with `code != 0`.
5. `extension/test/fixtures/`: **synthetic** JSON fixtures built from the shapes in `docs/vinted-api.md`. Use made-up ids, names and text. Cover:
   - `notifications.json` (mix of `entry_type` 20, 50 and 290)
   - `wardrobe.json` (3 items)
   - `item-page.html` (minimal HTML containing a JSON-LD `Product` block)
   - `user.json`, `feedback-summary.json`
   - `inbox.json`, `conversation-new.json` (messaging/main shape), `conversation-v2.json` (legacy shape: `entity.user_id`, `created_at_ts`, `entity_type` `message` and `offer_message`)
   - `seller-options.json`, `escrow-orders.json`
6. One smoke test per existing module (`deduplicator`, `rate-limiter`, `storage`) so the harness is proven.
7. **Regression test for B1:** a test that runs the current `fetchItem` through the serialising mock and shows it falls back to the stub (documents the bug; H0-03 flips it to passing).

### Backend (`backend/`)
1. `backend/tests/` with `conftest.py`:
   - An async test client (`httpx.AsyncClient` with an ASGI transport).
   - A test DB. Prefer a Postgres URL from `TEST_DATABASE_URL`; skip DB tests with a clear message if it's unset. Don't fake JSONB with SQLite.
   - A **fake Claude service** fixture that returns deterministic `GeneratedMessage`s.
2. Tests for the existing `/health`, `/events/favourite` happy path, duplicate and rate-limit paths.
3. Add `pytest`, `pytest-asyncio` and `httpx` to the `[dev]` extras if missing.

### CI-lite
- `Makefile` or `scripts/test.sh` at the repo root that runs both suites.

## Out of scope
- Fixing any bug. Only document B1 with a test that is expected to fail.
- Browser e2e (Playwright etc.).

## Acceptance criteria
- `cd extension && npm i && npx vitest run` passes. The B1 regression test is marked `.fails` with a comment pointing to H0-03.
- `cd backend && pytest` passes, or skips DB tests with a clear reason when no DB is configured.
- The `executeScript` mock throws `ReferenceError` for any injected function that references an outer helper. Include a test proving that.
- Fixtures contain no real Vinted data (spot-check: no real usernames or ids from the user's account).

## Files owned
`extension/package.json`, `extension/test/**`, `backend/tests/**`, `backend/pyproject.toml` (dev extras only), `scripts/test.sh`, plus `.gitignore` additions for `node_modules`.
