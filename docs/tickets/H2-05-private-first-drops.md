# H2-05 · Private-first drops (offer top favouriters before a public drop)

**Phase:** 2 · **Effort:** M · **Depends on:** H2-04, H1-05, H1-06 · **Blocks:** —

## Why
Before a public price drop, give your warmest leads first dibs at that price via a **private seller offer**, which only they can see. If one buys, you sell at the new price without dropping it for everyone (and the ladder resets). If not, the public drop goes ahead 24 h later and still notifies everyone. This uses Vinted's own private-offer mechanic, so the reach is targeted and the risk low.

## Scope

### 1. Trigger
When H2-03 plans a drop with reason `price_resistance` and the setting `privateFirst.enabled` is on (default **on** once H1-05 offers are out of dry-run; otherwise off), the planner emits a **pre-step**: `private_offers` with `planned_for = drop.planned_for − 24h`.

### 2. Recipient selection (backend, `app/services/private_first.py`)
- Candidates: buyers who favourited the item (from `leads`) in the last **21 days**, excluding:
  - anyone who already got a Haggle offer on this item in the last 7 days (H1-06 caps)
  - anyone in an active negotiation (handled by H1-05 instead)
  - anyone whose conversation is `lost` or `hostile`
- Rank by lead score: favourited recently > more feedback > past buyer > in a conversation that's `awaiting_buyer`.
- Take the **top 3**. This is deliberately below the "5 or more Users" threshold, and the guard's unsolicited budget still applies.

### 3. Execution (extension)
- Same peak-time windowing as H2-04.
- Per recipient: if there's no conversation, run `openInquiry` (guard `conversation.open`), then `sendOffer` at the planned new price (guard `offer.send`), then a short note (`variant: "private_first_note"`, e.g. "Dropping this soon, wanted to give you first dibs"). Spread these at least 15 min apart.
- If any recipient purchases (H1-01 sees `sold` / the order appears) → cancel the public drop and the remaining offers, and mark the plan `fulfilled_privately`.
- Otherwise the public drop (H2-04) proceeds on schedule.

### 4. Reporting
The plan row records `private_offers_sent`, `private_conversion` (bool), and the revenue difference. This feeds Phase 3 analytics.

## Acceptance criteria
Tests cover:
- Selection excludes all the listed categories and caps at 3.
- A purchase cancels the public drop.
- No purchase → the public drop executes at the same price.
- Guard budgets are respected (if the unsolicited budget is exhausted, offers spill to the next window, and the public drop waits for them or proceeds after 48 h max).
- The new prompt variant has a `VERSION` and tests.

## Verification (user)
Dry-run first: Today shows "would offer £3.50 privately to 3 favourites before dropping publicly tomorrow". Approve once; check that the recipients see the offer in their threads.

## Files owned
`backend/app/services/private_first.py`, the `v2_private_first_note` prompt, planner integration (coordinate with the H2-03 owner), the extension pre-step executor in `lib/jobs/`, tests.
