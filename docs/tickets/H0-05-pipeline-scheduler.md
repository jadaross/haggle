# H0-05 · Job scheduler and lead pipeline rewrite

**Phase:** 0 · **Effort:** L · **Depends on:** H0-01, H0-03, H0-04 (H0-07 for the new backend contract) · **Blocks:** H1-01, H1-06, H2-04

## Why
`background/service-worker.js` (753 lines) mixes polling, generation, scheduling and sending, and carries bugs B4, B7 and B8. Phases 1–2 add several more periodic jobs (inbox, snapshots, price ladder, orders). They need one scheduler, every write going through the guard, and a lead state machine that survives service-worker restarts.

## Scope

### 1. `extension/lib/scheduler.js`
- A registry of named jobs: `{ name, periodMin?, jitterPct, run: async (ctx) => void, requiresTab: true }`.
- Backed by `chrome.alarms`. Periodic jobs get ±`jitterPct` re-randomised each run (create one-shot alarms, not fixed periods, so request timing isn't perfectly regular).
- One-shot jobs: `scheduler.at(name, whenMs, payload)`, with the payload persisted in storage keyed by alarm name.
- A per-job **mutex** in storage, so overlapping alarms don't run the same job twice.
- Skips all jobs while the kill switch is on or the breaker is open; logs "skipped: <reason>".
- Jobs registered in this ticket:
  - `poll-leads`: 10 min ± 30%.
  - `refresh-wardrobe`: 30 min ± 30%.
  - `send:<leadId>`: one-shot.

### 2. Lead state machine (`extension/lib/leads.js`)
`lead = { id: notifId, itemId, buyerId, state, conversationId?, transactionId?, draft?, history[] }`

```
detected → enriched → drafted → scheduled → sent
                 ↘ skipped(reason)   ↘ awaiting_approval → scheduled | discarded
```
- `poll-leads`:
  1. `vinted.notifications()`, then filter `entry_type === 20` through the existing `deduplicator`.
  2. Enrich with `getItem` + `getBuyer` (H0-03). If the item is unavailable, sold, reserved, hidden or closed → `skipped`.
  3. Run `findConversation` (read-only). If a conversation exists and `whoSpokeLast` is `buyer`, **hand it to the inbox flow** (`skipped: buyer_waiting_reply`; Phase 1 picks it up). If it's `seller` → `skipped: you_spoke_last`.
  4. **Don't generate at poll time.** Move to `enriched` and schedule `send:<leadId>` at `now + guard.humanDelay("message.unsolicited")`.
- `send:<leadId>`:
  1. Re-read the item (cache OK) and conversation state (`findConversation` again).
  2. If anything changed, skip with a reason. **If the re-check throws, don't send. Reschedule with backoff, max 3 tries, then `skipped: recheck_failed`** (fixes B8).
  3. Generate via the backend **now**, so the text is fresh (`POST /v2/leads/draft`, contract from H0-07).
  4. Then call `guard.run({ type: conversationId ? "message.unsolicited" : "conversation.open+message", … })`. The execute function calls `openInquiry` only if there's no conversation (fixes B4), then `sendReply`.
  5. Guard result `queued_for_approval` → state `awaiting_approval`. `dry_run` → state `sent(dry_run)` with the draft visible. `blocked:budget|quiet_hours` → reschedule at `retryAfterMs` + jitter.
- **Floor logic (fixes B7):** remove the hard-coded `expectedOffer`. The backend returns `{message_text, intended_discount_pct|null}`. Approval is needed if the message *implies* a price below `floor_pct`, or the mode is `approve`. The price maths is deterministic in the extension, never in the prompt.
- Persist leads in `chrome.storage.local` (`leads` map, prune entries older than 30 days). Keep `likes_log` writing for the current sidebar until H0-06 switches to `leads`.

### 3. Service worker slim-down
`background/service-worker.js` becomes wiring only: register jobs, the message router for the sidebar and popup, and the debug helpers. Keep and port `debugForceQueue`, `debugForceSend` and `debugClear` (`debugForceSend` must still go through the guard) and update `CLAUDE.md`'s debug helper section.

### 4. Approval actions
`handleApprovePending` / `handleSkipPending` become `leads.approve(id, editedText?)`, which re-runs the guard with mode bypass **only for the approval check** (budgets, quiet hours and the breaker still apply), and `leads.discard(id)`.

## Out of scope
- Reply handling (H1).
- Follow-up ladder (H1-06).

## Acceptance criteria
Tests (scheduler with a fake clock, fake-vinted, fake backend) cover:
- Poll with 5 favourites → 5 leads `enriched`, **0 write requests**, and 5 `send:` alarms spread over at least 20 min.
- Send with an existing conversation where the buyer spoke last → no send; the lead is handed to inbox.
- Send where the re-check throws → no send, rescheduled; after 3 failures, `skipped`.
- Kill switch on → no jobs run and no requests are made.
- Quiet hours → `send:` rescheduled to after 08:00 + jitter.
- Dry-run → a full draft exists and zero writes were made.
- Restarting the SW mid-flow (clear module state, keep storage) resumes correctly.

The service worker is under 250 lines.

## Verification (user)
In dry-run mode for 24 h on your real account: the Today view (H0-06) or the SW logs show leads with real prices and drafts, and the Network tab shows no POST to Vinted. Then switch `message.unsolicited` to `approve` and approve one message by hand.

## Files owned
`extension/lib/scheduler.js`, `extension/lib/leads.js`, `extension/background/service-worker.js`, tests, and the `CLAUDE.md` debug-helpers section.
