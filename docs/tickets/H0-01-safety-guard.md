# H0-01 · Safety guard: budgets, pacing, circuit breaker, kill switch, dry-run, audit

**Phase:** 0 · **Effort:** L · **Depends on:** H0-00 · **Blocks:** every ticket that writes to Vinted

## Why
The user's top constraint is **not getting banned**. Vinted's terms (from 8 Oct 2026) prohibit external automation tools, bulk relisting, and "unsolicited or mass messages that are sent to 5 or more Users", and Vinted runs automated detection plus DataDome. A tool that runs unattended can't decide case by case. The safety rules must be enforced in **one choke point** that every write passes through and that fails closed.

## Scope

### 1. `extension/lib/guard.js`: the choke point
```js
// Every Vinted write is described as an Action and executed only via guard.run().
// action = {
//   type: "message.unsolicited" | "message.reply" | "conversation.open" | "offer.send"
//       | "offer.respond" | "price.change" | "reservation.set" | "conversation.mark_read",
//   key: string,              // idempotency key, e.g. `msg:${conversationId}:${hash(text)}`
//   summary: string,          // human-readable, shown in the audit log and Today view
//   payload: object,          // whatever execute() needs
//   execute: async () => any, // performs the Vinted call (via vinted-client)
//   undo?: async () => any,   // optional (e.g. restore old price)
// }
const result = await guard.run(action);
// → { status: "executed" | "dry_run" | "queued_for_approval" | "blocked", reason?, auditId }
```
Decision order (the first failing check wins, and is logged):
1. **Kill switch** off → `blocked:kill_switch`.
2. **Circuit breaker** open → `blocked:circuit_open`.
3. **Per-type mode** (`off | dry_run | approve | auto`, stored in `chrome.storage.sync.automationModes`, default `dry_run` for every type):
   - `off` → blocked.
   - `dry_run` → log only.
   - `approve` → push to the approval queue (the existing `pendingQueue` concept, generalised).
4. **Idempotency:** `key` already executed → `blocked:duplicate`.
5. **Quiet hours** (default 23:00–08:00 local, configurable) → `blocked:quiet_hours`. The caller may reschedule.
6. **Presence:** no user interaction with a Vinted tab in the last 12 h → `blocked:user_absent`. The content script posts a heartbeat on `pointerdown` / `keydown` / `visibilitychange`, throttled to 1 per minute.
7. **Budgets** (rolling windows, persisted in `chrome.storage.local`):

   | type | per hour | per day | min gap |
   |---|---|---|---|
   | `message.unsolicited` + `conversation.open` (shared bucket) | 3 | 15 | 4 min |
   | `message.reply` | 20 | 120 | 45 s |
   | `offer.send` / `offer.respond` | 6 | 10 | 2 min |
   | `price.change` | 3 | 5 | 30 min |
   | `reservation.set`, `conversation.mark_read` | 20 | 100 | 10 s |
   | **global (all writes)** | 25 | 150 | 30 s |

   When over budget → `blocked:budget` with `retryAfterMs`.
8. Execute, then classify the result through the client's error taxonomy (from H0-02). Any of these **trips the breaker for 24 h**: `403`, `429`, a DataDome challenge, or Vinted error code `10` (InvalidUser) or `102` (IpBlocked).
9. Write an **audit entry**: `{id, ts, type, key, summary, payload (redacted), status, reason, httpStatus, durationMs, undoAvailable}`. Keep the last 2,000 entries in `chrome.storage.local`, and also POST them to the backend `/audit` (H0-07) when available.

### 2. Read budget: `guard.read(fn)`
- A token bucket of **30 reads per 10 min**, plus **burst ≤ 5**. Polls must call through it.
- Applies the same breaker classification (reads can trip it too).

### 3. Pacing helper
`guard.humanDelay(type)` returns a jittered delay: 5–30 min for unsolicited messages, 1–6 min for replies, 30–120 s for others. Callers schedule with `chrome.alarms`, not `setTimeout` (MV3 service-worker lifetime).

### 4. UI hooks (the minimal UI is in H0-06; this ticket provides the API)
- `guard.getStatus()` → `{killSwitch, breaker:{open, reason, until}, modes, budgetsRemaining, quietHoursActive, userPresent}`.
- `guard.resetBreaker()` (user action only, called from the popup).
- `guard.setMode(type, mode)`, `guard.setKillSwitch(bool)`.
- A desktop notification (`chrome.notifications`) when the breaker trips.

### 5. Popup changes (`popup/popup.html|js`)
- A big **kill switch** toggle at the top.
- A breaker banner with reason, time, and a "Reset (I checked my account)" button.

### 6. Static enforcement test
Add `extension/test/no-unguarded-writes.test.js`. It greps `extension/**/*.js`, excluding `lib/vinted-client.js`, `lib/guard.js` and tests, for `method: "POST"|"PUT"|"DELETE"|"PATCH"` and `.post(`/`.put(`/`.delete(` against Vinted hosts, and fails if any are found. Feature code must call client write methods **only** inside an `execute` passed to `guard.run`. Also lint that `vinted-client` write methods are only imported by modules that import `guard`.

## Out of scope
- The approval-queue UI beyond the existing pending list (H0-06 and H1-04).
- Backend audit storage (H0-07 provides the `/audit` endpoint; until then the guard only logs locally).

## Acceptance criteria
- Unit tests cover every decision branch, budget windows across hour and day boundaries, idempotency, quiet hours across midnight, presence expiry, breaker trip on each trigger and its 24 h auto-close, and kill switch precedence.
- Default modes are `dry_run` for all action types on fresh install **and after upgrade** (migrate the existing `mode` setting: existing `auto` becomes `approve` for `message.unsolicited`; the user re-enables auto deliberately).
- The `no-unguarded-writes` test passes against the refactored code. It fails today against `lib/vinted-api.js` (expected; H0-02 and H0-04 fix that).
- With the breaker open, no Vinted request of any kind leaves the extension (verified with fake-vinted request recording).

## Verification (user)
1. Load the unpacked extension and toggle the kill switch: the Today view and popup reflect it.
2. In DevTools, simulate a 403 with the debug helper `self.debugTripBreaker("test")`: a notification appears, polling stops, and Reset restores it.

## Files owned
`extension/lib/guard.js`, `extension/lib/presence.js` (heartbeat helper), `extension/popup/*`, `extension/test/guard*.test.js`, `extension/test/no-unguarded-writes.test.js`. Touches `content-script/sidebar.js` only to add the presence heartbeat (a small, isolated hunk).
