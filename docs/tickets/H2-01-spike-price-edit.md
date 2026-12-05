# H2-01 · Spike (user-assisted): capture the edit payload and build `changePrice`

**Phase:** 2 · **Effort:** M · **Depends on:** H0-02 · **Blocks:** H2-04

## Why
Price drops are the safest one-to-many lever: Vinted itself notifies every favouriter. But the only way to change a price is `PUT core /item_upload/items/{id}` with `{item: {...full form object...}, push_up, parcel, upload_session_id}` (`vinted-api.md` §5.3), and the item form object's exact shape isn't recoverable statically. Sending a malformed or partial item could wipe fields (photos, description, category). So: **capture a real edit once, then replay it with only the price changed.**

## Agent prep

### 1. Extend `content-script/main-world-trap.js` (MAIN world)
- When `settings.captureEditPayload === true` (passed via a `data-haggle-capture="1"` attribute that the isolated content script sets), wrap `fetch` and XHR `send` to capture the **request body** of `PUT …/item_upload/items/{id}`.
- Post it to the isolated world with `window.postMessage({source:"haggle", type:"EDIT_PAYLOAD", itemId, body})`, **without blocking or altering** the request.
- The isolated content script forwards it to the SW, which stores `editTemplates[itemId] = { capturedAt, body }` in `chrome.storage.local` and prints the top-level and `item.*` keys to the console. **Values stay local**; never send them to the backend.

### 2. Build `lib/pricing-exec.js`
`changePrice(itemId, newPrice)`:
1. Load `editTemplates[itemId]`. If missing → `{ ok:false, reason:"no_template" }`. The UI tells the user "open the edit page for this item and click Save once without changes so Haggle can learn it".
2. **Freshness check:** compare the template's `item.title`, `item.description` (hash) and photo ids against the current wardrobe item and JSON-LD (H0-03). If anything differs (the user edited the item since capture) → `reason: "template_stale"`, and ask for a re-capture.
3. Clone the template and set **only** `item.price` (and, if present, `item.currency`) to the new value, using the same type and format as the captured value (string vs number, decimals). Set `push_up: false`. Generate a fresh `upload_session_id` (a UUID v4, if the captured one looks like a UUID).
4. Return the request for the caller to execute **inside** `guard.run({type:"price.change"})`.
5. After execution, **verify** by re-reading the wardrobe item: the price equals the new price and the title, photo count and description hash are unchanged. If not, the audit entry gets `verify_failed`, the breaker for `price.change` (type-scoped) trips, and the user is alerted to check the item.
6. `undo` restores the old price via the same path.

## User steps (≈10 minutes, on one low-value item)
1. Set `captureEditPayload` on: `await self.debugSet("captureEditPayload", true)`.
2. Open `/items/<id>/edit` for one item and click **Save** without changing anything. The SW console prints the captured keys.
3. Paste the printed **key list** (not values) into the PR.
4. Run `await self.debugWrite("changePrice", {itemId:"<id>", price:<current − 5%>})` (this uses the H0-08 `debugWrite` gate). Check:
   - the item page shows the new price
   - photos, description and category are unchanged
   - optionally, a friend who favourited the item gets the "price reduced" notification. **Record whether a 5% drop triggered it.** If not, try −10% another day and record that too. The threshold is unknown; a blog claims ≥5%.
5. Undo: `await self.debugWrite("changePrice", {itemId:"<id>", price:<original>})`.

## Agent follow-up
- Document the confirmed payload key structure, plus the notification threshold finding, in `vinted-api.md` §5.3.
- Build an anonymised fixture template (synthetic values, real key structure) for tests.
- Set `MIN_DROP_PCT` in pricing config from the finding (default 5% until proven otherwise).

## Acceptance criteria
- Tests: only `item.price` differs between the template and the outgoing body (a deep-diff assertion). Stale template detection works. A verify failure trips the type-scoped breaker.
- Captured templates never leave `chrome.storage.local` (test that no backend call includes them).
- The trap change cannot alter or delay the page's own request (test that the wrapped fetch returns the original promise).

## Files owned
`extension/content-script/main-world-trap.js` (capture hunk), `extension/lib/pricing-exec.js`, `vinted-client.js` (the `updateItem` raw write wrapper), tests, and `vinted-api.md` §5.3.
