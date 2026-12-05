# H2-02 · Daily wardrobe snapshots and item metrics

**Phase:** 2 · **Effort:** M · **Depends on:** H0-03, H0-07 · **Blocks:** H2-03, H2-06

## Why
Pricing decisions need **trends**, not a single number: views and favourites per day, item age, and the price history. The wardrobe endpoint gives current `view_count` / `favourite_count` per item in one call, so a daily snapshot gives us time series almost for free.

## Scope

### 1. Extension job `snapshot-wardrobe`
- Runs once a day at a random time between 18:00 and 22:00 local (when the user is likely to have Vinted open), with a fallback to the next time a Vinted tab is present.
- Reuses `getWardrobe()` (H0-03): one or two reads.
- Posts `POST /v2/snapshots` with `[{item_id, taken_at, price_minor, view_count, favourite_count, is_reserved, is_hidden, is_closed}]`.

### 2. Backend
- **Migration `0003_snapshots`:** `item_snapshots(api_key_hash, item_id, taken_on date, price_minor, view_count, favourite_count, is_reserved, is_hidden, is_closed)`, PK `(api_key_hash, item_id, taken_on)`, plus an upsert.
- **`items.first_seen_at`** is the listing-age proxy (the API doesn't expose a created date). If the wardrobe exposes `created_at_ts` or similar in future, prefer that.
- **Sold detection:** items that disappear from the wardrobe, or appear in `soldOrders()` (H0-02 read, called by this job once a day), get `status = sold`. Store `sold_at` and `sold_price_minor` from the order. This gives **days-to-sell** and **realised price**.
- **Metrics service** `app/services/item_metrics.py`. Per item:
  - `age_days`
  - `views_7d`, `favs_7d` (deltas)
  - `views_per_day`, `favs_per_view`
  - `days_since_last_fav`
  - `price_changes_count`, `last_price_change_at`
  - `days_since_last_price_change`
- **Endpoint:** `GET /v2/items/metrics` → metrics for all active items.

### 3. Backfill
On first run there's no history. The metrics service must handle 1-day series (deltas null), and H2-03 rules must treat null as "not enough data".

## Out of scope
- Rules (H2-03) and UI (H2-06).

## Acceptance criteria
- Tests: snapshot upsert is idempotent per day; delta maths with gaps (missing days); sold detection from both signals; age from `first_seen_at`.
- Request budget: the job makes at most 3 Vinted reads per day.
- The migration runs up and down cleanly.

## Files owned
The `snapshot-wardrobe` job file in `extension/lib/jobs/`, `backend/app/services/item_metrics.py`, the snapshot and metrics routes in `v2.py`, migration `0003`, tests.
