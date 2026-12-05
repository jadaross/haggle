# H2-04 · Price change execution job (peak timing, undo)

**Phase:** 2 · **Effort:** M · **Depends on:** H2-01, H2-03, H0-01 · **Blocks:** H2-05

## Why
This connects the planner (H2-03) to the guarded write (H2-01) with timing that maximises the value of Vinted's "price reduced" notification. Drops land when people browse, and they're spread out so they don't look like bulk automation.

## Scope

### 1. Job `price-ladder` (extension scheduler)
- Runs hourly ± 20 min. Fetches `GET /v2/pricing/plan` and picks `planned` (or `approved`) changes whose `planned_for` has arrived.
- **Peak windows** (configurable, and learned later in Phase 3):
  - default **Thu–Sun 18:30–21:30** local
  - and **the 25th to the 1st** of the month, also 18:30–21:30

  A change planned outside a peak window is deferred to the next one.
- **Spacing:** at least 30 min between price changes (guard budget) plus 0–20 min of jitter. At most `max_changes_per_day`.
- For each change:
  1. Re-check: the wardrobe item is still active, not reserved, and its price equals `old` (if the user changed it manually, **skip** and mark `superseded`).
  2. `guard.run({type: "price.change", key: "price:${itemId}:${new}", summary: "Elite Eleven sports bra £4.00 → £3.50 (step 2)", execute: () => pricingExec.changePrice(...), undo: () => pricingExec.changePrice(itemId, old)})`.
  3. Report the result to the backend (`POST /v2/pricing/changes/{id}/result` with `executed | dry_run | blocked:<reason> | verify_failed`).

### 2. Modes
`price.change` defaults to `dry_run`, then `approve`. **In approve mode**, the change appears in Today → "Needs you" with the reason text, and approving executes it in the next peak window (not immediately, unless the user clicks "do it now").

### 3. Undo
The audit entry and Pricing tab show **Undo** for 7 days, which restores the old price (itself a guarded `price.change`). Undoing doesn't count against the ladder (it marks the plan row `reverted`, and the planner won't re-plan that step for `min_days_between_changes`).

### 4. Safety
- A type-scoped breaker from H2-01 verify failures stops all price changes until the user resets it.
- Never change the price of an item with an **open offer negotiation** (H1-01 state `negotiating`) or that's **reserved**; defer.
- Never run more than one price change per item per day.

## Out of scope
- The private-first offer step (H2-05) and UI (H2-06), beyond the approval card in Today.

## Acceptance criteria
Fake clock tests cover:
- Outside peak → deferred.
- Inside peak → executed with spacing.
- Manual user change → `superseded`.
- `negotiating` item → deferred.
- `dry_run` → no write.
- Undo → old price restored, and the plan is marked reverted.
- The daily cap holds.

## Verification (user)
1. Run in dry-run for a week; review the "would have dropped" list for sanity.
2. Then set `approve` and approve a few.
3. Check the drops land in the evening and that favouriters engage (messages or offers within 24 h). Note this in the PR or an issue for the Phase 3 learning loop.

## Files owned
The `price-ladder` job in `extension/lib/jobs/`, Today approval card additions, the results endpoint in `v2.py`, tests.
