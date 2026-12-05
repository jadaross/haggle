# H2-03 · Price ladder engine (demand-aware rules)

**Phase:** 2 · **Effort:** M · **Depends on:** H2-02 · **Blocks:** H2-04, H2-06

## Why
"Reduce the price after X time to keep people engaged." A fixed schedule is a good start, but the right move depends on *why* an item isn't selling. Cutting the price of an item nobody sees wastes margin. The engine decides **what to do per item, per day**, deterministically and explainably.

## Scope

### 1. Settings (backend `seller_settings`, editable in H2-06)
```yaml
ladder:
  enabled: true
  steps:              # days since listed (or since last change) → cumulative % off original
    - { after_days: 7,  pct: 5 }
    - { after_days: 14, pct: 10 }
    - { after_days: 21, pct: 15 }
  min_drop_pct: 5      # from the H2-01 finding
  min_days_between_changes: 5
  floor_pct: 80        # never below floor (per-item override from H1-05 wins)
  max_changes_per_day: 3   # also capped by guard (5/day)
  hold_categories: []      # e.g. ["coats"] Oct–Dec (seasonality, optional)
```
Store the original price per item (`items.original_price_minor`, set on first sight and never changed by Haggle). The ladder percentages are relative to the original price.

### 2. Diagnosis (pure function `diagnose(metrics, settings) → {state, reason}`)

| State | Signal (defaults, tunable) | Recommended action |
|---|---|---|
| `fresh` | age < 7 days | none |
| `hot` | favs_7d ≥ 3, or favs_per_view ≥ 0.08 | **hold**, no drop; maybe raise the auto-accept threshold |
| `price_resistance` | many favourites (≥3 total) but no sale, and days_since_last_fav ≥ 3 | **drop** (next step); consider H2-05 private-first |
| `low_visibility` | views_per_day < 2 after day 7 | **no drop**; flag "visibility" (suggest better photos or title, or a manual bump; Haggle never buys bumps) |
| `listing_problem` | views decent (≥5/day) but favs_per_view < 0.02 | **no drop**; flag "listing" (photos, title, price vs comparables) |
| `stale` | age ≥ 30 days and no favourites in 14 days | drop (next step) **and** flag for manual relist consideration (never automatic) |
| `insufficient_data` | under 2 snapshots | none |

### 3. Planner (`app/services/price_planner.py`)
- Daily: for each active, non-reserved item, run `diagnose` and compute the next ladder step.
- Produce `price_changes` rows with status `planned`: `{item_id, old, new, reason, rule_id, planned_for}`.
- **Price rounding:** to £0.50 below £20 and £1 above (configurable). Never above the current price. Clamp to `max(floor, original × (1 − step%))`. Skip if `(old − new) / old < min_drop_pct`.
- **Rate:** at most `max_changes_per_day`, choosing items by priority: `price_resistance` > `stale` > scheduled steps. Spread `planned_for` across the next peak window (H2-04 does exact timing).
- **Explainability:** a `reason` string for the UI, e.g. "5 favourites, none in 4 days, listed 15 days ago: step 2 (−10%)".
- **Endpoints:**
  - `GET /v2/pricing/plan` (today's plan + diagnoses for all items)
  - `POST /v2/pricing/plan/{id}/skip`
  - `POST /v2/pricing/plan/{id}/approve`
  - `PUT /v2/pricing/settings`

### 4. Interaction with negotiation
After a price change, H1-05's floor still references the **original** price × floor % (configurable: `floor_basis: original | current`, default `original`), so repeated drops can't push offers below the seller's true minimum.

## Out of scope
- Executing price changes (H2-04) and UI (H2-06).

## Acceptance criteria
- Table tests for `diagnose` covering every state and boundary.
- Planner property tests: the new price is ≥ floor, < old price, the drop is ≥ `min_drop_pct`, at most N per day, and there's no change within `min_days_between_changes`.
- Plan generation is idempotent (running twice a day doesn't duplicate).
- `reason` strings are produced for every diagnosis.

## Files owned
`backend/app/services/price_planner.py`, `backend/app/services/diagnose.py`, the pricing routes in `v2.py`, a migration for `original_price_minor` and the settings columns, tests.
