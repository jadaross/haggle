# H2-06 · Pricing tab and comparables

**Phase:** 2 · **Effort:** M · **Depends on:** H2-03, H0-06 (H2-02 for charts) · **Blocks:** —

## Why
The seller needs to see and steer what the pricing engine is doing: why each item is diagnosed the way it is, what's planned, what happened, and whether each price is sensible against the market.

## Scope

### 1. Pricing tab (in the H0-06 shell)
- **Wardrobe table:** item, current and original price, floor, age, views/day, favourites (total and 7d), diagnosis chip (`hot`, `price_resistance`, `low_visibility`, `listing_problem`, `stale`, `fresh`), and the next planned step with date. Sortable, and filterable by diagnosis.
- **Row drawer:**
  - a sparkline of views and favourites over time plus price-change markers (from H2-02 snapshots; inline SVG, no chart library)
  - the reason text
  - per-item overrides: floor %, auto-accept %, **exclude from ladder**, custom steps
  - buttons: approve, skip or "do it now" for a planned change, and Undo for a recent change
- **Ladder settings panel:** edit `steps`, `min_drop_pct`, `min_days_between_changes`, `max_changes_per_day` (capped by guard limits), peak windows, `floor_basis`, and the private-first toggle.
- **Activity:** the last 30 price changes with result, any notification engagement (messages or offers within 24 h of the change, from the H1-01 store), and Undo where available.

### 2. Comparables (best-effort, read-only)
- `vas` / `upload-form-suggestions` endpoints were seen live on the edit page: `item_price_suggestions` and `item_upload/items/similar_sold_items` (`vinted-api.md` §5.3). Their request params weren't captured.
- **Step 1 (agent, read-only):** extend the H2-01 trap capture (same opt-in flag) to also log the **request URL and params, and the response top-level keys**, for those two calls when the user opens an edit page. Document them in `vinted-api.md`.
- **Step 2:** if the params need only the item id or catalogue/brand/size/condition ids available in the captured edit template, add `vinted.priceSuggestion(itemId)` and `vinted.similarSold(itemId)` reads (budgeted: at most 1 call per item per 7 days, cached).
- Show in the drawer: suggested range, the median of similar sold items, and a flag "priced 30% above comparable sales" when relevant. Feed `comparable_median` into H2-03 diagnosis as an optional signal: if it's above comparables and the state is `price_resistance`, allow larger steps.
- If the params can't be satisfied, ship the UI without comparables and leave a follow-up note in the ticket.

## Out of scope
- Listing doctor and bump advisor (Phase 3/4).

## Acceptance criteria
- jsdom tests render the table and drawer from fixture plans and metrics; override edits call the right endpoints; settings inputs reject values above guard limits.
- The sparkline renders with 1, 2 and 30 data points without errors.
- The comparables read path is behind a feature flag and makes zero requests when the flag is off.

## Verification (user)
Open the Pricing tab: every active item has a diagnosis and a reason that matches your intuition about it. Override one item's floor and check that the next planned price respects it.

## Files owned
The Pricing tab UI files under `content-script/`, the comparables additions to `vinted-client.js` and the trap (the capture-flag hunk only), tests, `vinted-api.md` §5.3 updates.
