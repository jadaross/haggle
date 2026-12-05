# Haggle 2.0: build progress (Phases 0–2)

Running log for the ticket run. Newest entries at the bottom of each section.

## Status

| Ticket | Status | Commit | Notes |
|---|---|---|---|
| H0-00 | ✅ done | see `git log --grep H0-00` | Vitest + jsdom harness, chrome mock, fake Vinted, fixtures, pytest + Postgres |

## How to run the tests
- `scripts/test.sh` runs both suites.
- Extension: `cd extension && npm ci && npx vitest run`.
- Backend: `cd backend && TEST_DATABASE_URL=postgresql+asyncpg://localhost/haggle_test .venv/bin/pytest`.
  Without `TEST_DATABASE_URL` the DB tests are skipped. The conftest refuses any DB whose name lacks `test` or that is on Render, and always overrides `DATABASE_URL` so `backend/.env` is never used by tests.

## Deviations from tickets
- H0-00: the fake Vinted lives in `test/fake-vinted.js` with a route table (`*` = one path segment). `createStandardFakeVinted()` pre-wires every read fixture, and `test/setup.js` installs a fresh chrome mock + fake Vinted before every test.
- H0-00: added `me.json` and `bundle-discounts.json` fixtures (needed by H0-02/H0-03/H1-06).

## New findings
_(none yet)_

## Blocked / waiting on the user
_(none yet)_
