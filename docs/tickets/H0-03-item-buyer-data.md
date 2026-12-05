# H0-03 · Item and buyer data: wardrobe cache, JSON-LD, buyer trust

**Phase:** 0 · **Effort:** M · **Depends on:** H0-02 · **Blocks:** H0-05, H1-03, H2-02

## Why
Bug **B1** means every item is currently a £0 stub, which is the main reason messages are generic and floor logic is broken. Bug **B2** adds four failing requests plus a 1.6 MB download per lead. Both verified data sources are cheap and structured (`vinted-api.md` §5).

## Scope

### 1. `extension/lib/items.js`
- **Wardrobe cache:** `getWardrobe({ maxAgeMs = 15 * 60_000 })` calls `vinted.wardrobe(me.id, { perPage: 96 })` and pages until `pagination.total_pages`. It caches in `chrome.storage.local` (`wardrobeCache: {fetchedAt, items}`). `me.id` comes from `vinted.me()`, cached for 24 h.
- **`getItem(itemId)`:**
  1. Look in the wardrobe cache, refreshing once if not found and the cache is older than 2 min.
  2. If there's no description in the item-detail cache, `vinted.itemHtml(id)`, then parse the **JSON-LD** `<script type="application/ld+json">` whose `@type === "Product"` → `description, category, color, image[], brand.name, offers.price`. Parsing happens **service-worker side** on the returned text (no injected helpers). Cache descriptions per item for 7 days in `itemDetailCache`.
  3. If the item isn't in your wardrobe (shouldn't happen for favourites of your own items), use JSON-LD only.
  4. **Never return a stub with price 0.** If no price is known, return `{ ok: false, reason: "item_unavailable" }`, and the pipeline skips the lead with that reason.
- **Normalised `Item` model** (also the backend contract; coordinate with H0-07):
  ```ts
  { id: string, title: string, price: number, currency: "GBP", brand: string|null, size: string|null,
    condition: string|null /* wardrobe.status, e.g. "Good" */, description: string|null,
    category: string|null, color: string|null, photos: string[] /* ≤5 urls */, url: string,
    favouriteCount: number|null, viewCount: number|null, isReserved: boolean, isHidden: boolean,
    isClosed: boolean, listedAt: string|null /* if derivable; else null */ }
  ```
  Map `price.amount` (string) to a number. Photos come from `photos[].url` (or `full_size_url`); take the first 5.

### 2. `extension/lib/buyers.js`
- `getBuyer(userId)` calls `vinted.user(id)` and `vinted.feedbackSummary(id)` in parallel (both counted against the read budget), cached 24 h.
- **Normalised `Buyer`:**
  ```ts
  { id, login, feedbackCount, feedbackRating /* 0–5 */, itemCount, city: string|null,
    lastLoggedInAt: string|null /* from last_loged_on_ts (sic) */, isPastBuyer: boolean /* filled by H2/H1 later; default false */ }
  ```
- Missing data is `null`, never fabricated.

### 3. Remove legacy
Delete `fetchItem`, `extractItemFromRSC`, `fetchUser` and their dead URL candidates from `lib/vinted-api.js`. Update the imports in `service-worker.js` to the new modules, with a **minimal shim** so the old pipeline still runs until H0-05 replaces it: map `Item` to the old field names `price_numeric`, `brand_title`, `size_title`, `status`.

### 4. Request economy
- A normal favourite needs at most **one** wardrobe call per 15 min (shared across leads), **one** item HTML fetch per item per 7 days, and **two** user calls per buyer per 24 h.
- Add a test asserting the request count for a poll with 5 favourites across 2 items and 4 buyers: at most 1 wardrobe, 2 item HTML, and 8 user/feedback requests.

## Out of scope
- Item fact sheet and seller notes (H1-03).
- Snapshots or history (H2-02).

## Acceptance criteria
- The B1 regression test from H0-00 now passes (no stub, real price).
- `getItem` returns the correct normalised item from the `wardrobe.json` + `item-page.html` fixtures, including the description from JSON-LD.
- `item_unavailable` handling: the lead is skipped with a visible reason in the sidebar log.
- Request-count test passes.
- No code path fetches `/api/v2/items/*` (grep test).

## Verification (user, read-only)
SW console: `await self.debugItem("<one of your item ids>")` prints the normalised item with the correct price, brand, size and description. `await self.debugBuyer("<a favouriter id>")` prints the buyer with a feedback count.

## Files owned
`extension/lib/items.js`, `extension/lib/buyers.js`, tests, the removals in `lib/vinted-api.js`, and import lines plus the shim in `background/service-worker.js`.
