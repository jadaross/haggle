# H0-02 · Unified Vinted client (`lib/vinted-client.js`)

**Phase:** 0 · **Effort:** M · **Depends on:** H0-00 · **Blocks:** H0-03, H0-04, H0-08, H2-01

## Why
`lib/vinted-api.js` has six copy-pasted header blocks, probes dead URLs (B2, B6), relies on a CSRF value that is often missing (B5), and its injected-function pattern caused B1. Every feature after this needs one correct, budgeted, testable client.

## Scope

### 1. `extension/lib/vinted-client.js` (service-worker side)
```js
import { guard } from "./guard.js";   // reads go through guard.read()

export const HOSTS = {
  core: "https://core.vinted.co.uk/api/v2",
  gw:   "https://api.vinted.co.uk",
  edge: "https://api.edge.vinted.co.uk",
  web:  "https://www.vinted.co.uk/web/api",
  www:  "https://www.vinted.co.uk",
};

// Low-level: runs ONE generic, self-contained injected function in a Vinted tab.
export async function request({ host, method = "GET", path, params, body, headers, responseType = "json" }) { … }

// Thin typed wrappers (reads only in this ticket; writes are added by H0-04/H1-05/H2-01):
export const vinted = {
  me:              () => request({ host: "core", path: "/users/current" }),
  notifications:   ({ page = 1, perPage = 20 } = {}) => request({ host: "gw", path: "/inbox-notifications/v1/notifications", params: { page, per_page: perPage } }),
  wardrobe:        (userId, { page = 1, perPage = 96 } = {}) => request({ host: "core", path: `/wardrobe/${userId}/items`, params: { page, per_page: perPage } }),
  user:            (id) => request({ host: "core", path: `/users/${id}` }),
  feedbackSummary: (id) => request({ host: "core", path: "/user_feedbacks/summary", params: { user_id: id } }),
  itemHtml:        (id) => request({ host: "www", path: `/items/${id}`, responseType: "text" }),
  inbox:           (params) => request({ host: "gw", path: "/messaging/main/inbox", params }),
  conversation:    (uuid) => request({ host: "gw", path: `/messaging/main/conversations/${uuid}` }),
  conversationV2:  (id) => request({ host: "core", path: `/conversations/${id}` }),
  transaction:     (tid) => request({ host: "core", path: `/transactions/${tid}` }),
  sellerOfferOptions: (tid) => request({ host: "core", path: `/transactions/${tid}/offers/seller_options` }),
  soldOrders:      ({ page = 1, perPage = 20 } = {}) => request({ host: "gw", path: "/escrow-orders/api/v2/current-user/escrow-orders", params: { page, per_page: perPage, type: "sold" } }),
  bundleDiscounts: () => request({ host: "gw", path: "/messaging/bundles/discounts/settings" }),
};
```

### 2. The injected function (the only one in the codebase)
It must be fully self-contained (see the README ground rules) and does what Vinted's own axios client does (see `vinted-api.md` §2):
- `X-CSRF-Token`: `document.documentElement.dataset.haggleCsrf || "75f6c9fa-dc8e-4e52-a000-e09dd4084b3e"`. The trap value wins when present. Pass the constant in as an argument from `vinted-client.js` (export `CSRF_FALLBACK`) so it can be updated in one place.
- `X-Anon-Id` from the `anon_id` cookie, and `Locale` from `meta[name=iso-locale]` or `<html lang>`, falling back to `en-GB`.
- `Accept: application/json, text/plain, */*`, and `Content-Type: application/json` when there's a body.
- `Platform: web` and `X-Next-App: marketplace-web` for `gw`, `edge` and `web` hosts.
- `credentials: "include"`.
- On `401`: one `POST /web/api/auth/refresh`, then retry once.
- Returns a **plain serialisable object**: `{ ok, status, data | text, code?, message?, ddChallenge: bool, contentType }`.
- **DataDome detection:** `ddChallenge = true` if JSON was expected but the content type is HTML, or the body includes `captcha-delivery.com` / `geo.captcha-delivery`, or the status is 403 with an `x-dd-b` header.

### 3. Error taxonomy (service-worker side)
`request()` throws a `VintedError` with `kind`:
- `auth`: 401 after refresh.
- `forbidden`: 403.
- `rate_limited`: 429.
- `challenge`: DataDome.
- `not_found`: 404.
- `envelope`: core `code != 0`. Keep `code` and `message`.
- `network`
- `no_tab`: no `www.vinted.co.uk` tab.
- `bad_request`: 400. Keep the body `code` and `message`.

`guard` uses `kind` and `code` to decide breaker trips.

### 4. Tab selection
- Prefer the **most recently focused** `www.vinted.co.uk` tab whose `status === "complete"`. Skip discarded or frozen tabs (`tab.discarded`).
- Never open, reload or navigate tabs automatically. Without a tab, throw `no_tab`; the scheduler surfaces "Open Vinted to let Haggle work".

### 4b. Notifications pagination (bug B10)
- `vinted.allNotifications()`: request `per_page=50` and walk `page=1..` until a page comes back **empty**, or `page > pagination.total_pages`, with a hard stop at 10 pages. `total_entries` and `total_pages` count server-filtered entries, so pages are uneven and often far smaller than `per_page`. Never stop just because a page has fewer than `per_page` items. Add a 400–900 ms jitter between pages; every page counts against `guard.read`.
- Parse favourites from `subject_id` (item id) and the link's `offering_id` (favouriter's user id). The current link format is `/items/{itemId}/want_it/new?offering_id={buyerId}`; the older `vintedfr://messaging?item_id=&user_id=` format may still appear, so support both. `n.user_id` is **you** (the seller), not the buyer.
- Notifications are retained by Vinted for only ~7 days (Help 433). Polling every 10 min with full pagination makes sure no favourite expires unseen.

### 5. Delete dead code
Remove `fetchNotifications`, `fetchItem`, `fetchUser` and the header builders from `lib/vinted-api.js` **once H0-03 and H0-04 land**. In this ticket, mark them `@deprecated` and switch `fetchNotifications` to `vinted.notifications()` (fixing B6 immediately). The remaining legacy functions are removed by H0-03 (items and users) and H0-04 (conversations).

### 6. Docs
Update `CLAUDE.md` "Key design decisions" and "Vinted endpoint quirks":
- The CSRF constant and the trap is now an override.
- The three hosts.
- The new client is the only way to call Vinted.
- Remove "no item API" claims and point to `docs/vinted-api.md`.

## Out of scope
- Write wrappers (added in H0-04, H1-05 and H2-01, each inside `guard.run`).
- SSE (H1-01, optional).

## Acceptance criteria
- Tests (fake-vinted plus the serialising `executeScript` mock) cover:
  - headers per host
  - CSRF fallback vs trap override
  - 401 → refresh → retry
  - every error kind
  - DataDome detection on an HTML response
  - tab selection (no tab, discarded tab, most recent)
  - all reads go through `guard.read`
- The injected function passes the "no outer references" mock.
- `fetchNotifications` no longer calls any URL other than `api.vinted.co.uk/inbox-notifications/v1/notifications`.

## Verification (user, read-only)
With a Vinted tab open, run `await self.debugVinted("me")` and `await self.debugVinted("notifications")` in the SW console. Both return data, and the Network tab shows exactly one request each with an `X-CSRF-Token` header.

## Files owned
`extension/lib/vinted-client.js`, `extension/test/vinted-client.test.js`, `CLAUDE.md` (quirks sections), and `lib/vinted-api.js` (deprecations plus the notifications switch only).
