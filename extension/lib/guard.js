/**
 * guard.js — the single choke point for every Vinted write (and the read budget).
 *
 * Ban-safety rules live here and fail closed. Feature code describes a write as
 * an Action and calls guard.run(action); it never calls a vinted-client write
 * method anywhere except inside `action.execute`.
 *
 *   action = { type, key, summary, payload, execute: async () => any, undo?: async () => any }
 *   await guard.run(action)  → { status: "executed"|"dry_run"|"queued_for_approval"|"blocked"|"failed",
 *                                reason?, retryAfterMs?, auditId, result? }
 *
 * Decision order (first failing check wins and is audited):
 *   1 kill switch · 2 circuit breaker (global, then type-scoped) · 3 per-type mode
 *   4 idempotency · 5 quiet hours · 6 presence · 7 budgets · 8 execute + classify
 *
 * All state is in chrome.storage so it survives service-worker restarts.
 */

// ── Constants ────────────────────────────────────────────────────────────────

export const ACTION_TYPES = [
  "message.unsolicited",
  "message.reply",
  "conversation.open",
  "offer.send",
  "offer.respond",
  "price.change",
  "reservation.set",
  "conversation.mark_read",
];
export const MODES = ["off", "dry_run", "approve", "auto"];

/**
 * Composite types used by callers map onto a mode type and a budget bucket.
 * "conversation.open+message" opens a thread and sends the opener in one action.
 */
const TYPE_ALIASES = {
  "conversation.open+message": "message.unsolicited",
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Budget buckets. Both unsolicited types share one bucket. */
export const DEFAULT_BUDGETS = {
  unsolicited: { perHour: 3, perDay: 15, minGapMs: 4 * MIN },
  reply: { perHour: 20, perDay: 120, minGapMs: 45_000 },
  offer: { perHour: 6, perDay: 10, minGapMs: 2 * MIN },
  price: { perHour: 3, perDay: 5, minGapMs: 30 * MIN },
  housekeeping: { perHour: 20, perDay: 100, minGapMs: 10_000 },
  global: { perHour: 25, perDay: 150, minGapMs: 30_000 },
};

const BUCKET_OF = {
  "message.unsolicited": "unsolicited",
  "conversation.open": "unsolicited",
  "message.reply": "reply",
  "offer.send": "offer",
  "offer.respond": "offer",
  "price.change": "price",
  "reservation.set": "housekeeping",
  "conversation.mark_read": "housekeeping",
};

export const DEFAULT_QUIET_HOURS = { enabled: true, start: "23:00", end: "08:00" };
export const PRESENCE_WINDOW_MS = 12 * HOUR;
export const BREAKER_DURATION_MS = 24 * HOUR;
/** Reads: at most 30 per rolling 10 min, and a burst of at most 5 per 10 s. */
export const READ_BUDGET = { perWindow: 30, windowMs: 10 * MIN, burst: 5, burstWindowMs: 10_000, maxWaitMs: 12_000 };
const AUDIT_MAX = 2000;
/** Vinted core error codes that mean "this account/IP is in trouble". */
const BREAKER_CODES = new Set([10, 102]);

const SYNC_KEYS = { modes: "automationModes", kill: "killSwitch", quiet: "quietHours", budgets: "budgetOverrides" };
const LOCAL_KEYS = {
  state: "guardState",
  audit: "auditLog",
  approvals: "approvalQueue",
  reads: "readLog",
  presence: "lastPresenceAt",
};

// ── Errors ───────────────────────────────────────────────────────────────────

export class GuardBlockedError extends Error {
  constructor(reason, { retryAfterMs = null } = {}) {
    super(`guard blocked: ${reason}`);
    this.name = "GuardBlockedError";
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

// ── Small helpers ────────────────────────────────────────────────────────────

const now = () => Date.now();
const rand = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
const uid = () => `a_${now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const modeTypeOf = (type) => TYPE_ALIASES[type] || type;
const bucketOf = (type) => BUCKET_OF[modeTypeOf(type)] || "housekeeping";

// Serialise every guard state mutation inside this worker (async interleavings).
let chain = Promise.resolve();
function locked(fn) {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

let auditSink = null; // async (entries[]) => void — backend /v2/audit (H0-07)
let notifier = null; // optional override for breaker notifications (tests)

function parseHHMM(s) {
  const [h, m] = String(s).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** Pure: is `ts` (local time) inside quiet hours? Returns ms until they end, or 0. */
export function quietHoursRemainingMs(ts, quiet = DEFAULT_QUIET_HOURS) {
  if (!quiet || quiet.enabled === false) return 0;
  const start = parseHHMM(quiet.start);
  const end = parseHHMM(quiet.end);
  if (start === end) return 0;
  const d = new Date(ts);
  const minutes = d.getHours() * 60 + d.getMinutes();
  const inside = start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  if (!inside) return 0;
  const endDate = new Date(ts);
  endDate.setHours(Math.floor(end / 60), end % 60, 0, 0);
  if (endDate.getTime() <= ts) endDate.setDate(endDate.getDate() + 1);
  return endDate.getTime() - ts;
}

/** Pure: check a bucket against its log of timestamps. Returns null or retryAfterMs. */
export function budgetRetryAfter(timestamps, limits, ts) {
  const inHour = timestamps.filter((t) => t > ts - HOUR).sort((a, b) => a - b);
  const inDay = timestamps.filter((t) => t > ts - DAY).sort((a, b) => a - b);
  const waits = [];
  if (inHour.length >= limits.perHour) waits.push(inHour[inHour.length - limits.perHour] + HOUR - ts);
  if (inDay.length >= limits.perDay) waits.push(inDay[inDay.length - limits.perDay] + DAY - ts);
  const last = inDay[inDay.length - 1];
  if (last != null && ts - last < limits.minGapMs) waits.push(last + limits.minGapMs - ts);
  return waits.length ? Math.max(1, ...waits) : null;
}

function redact(value, depth = 0) {
  if (value == null || depth > 4) return value ?? null;
  if (typeof value === "string") return value.length > 280 ? value.slice(0, 280) + "…" : value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (/token|cookie|csrf|password|secret|api_?key|authorization/i.test(k)) out[k] = "[redacted]";
    else if (typeof v === "function") continue;
    else out[k] = redact(v, depth + 1);
  }
  return out;
}

// ── Storage access ───────────────────────────────────────────────────────────

async function getSyncConfig() {
  const r = await chrome.storage.sync.get([SYNC_KEYS.modes, SYNC_KEYS.kill, SYNC_KEYS.quiet, SYNC_KEYS.budgets, "mode"]);
  let modes = r[SYNC_KEYS.modes];
  if (!modes || typeof modes !== "object") {
    modes = migrateModes(r.mode);
    await chrome.storage.sync.set({ [SYNC_KEYS.modes]: modes });
  }
  const full = Object.fromEntries(ACTION_TYPES.map((t) => [t, MODES.includes(modes[t]) ? modes[t] : "dry_run"]));
  return {
    modes: full,
    killSwitch: r[SYNC_KEYS.kill] === true,
    quietHours: { ...DEFAULT_QUIET_HOURS, ...(r[SYNC_KEYS.quiet] || {}) },
    budgets: effectiveBudgets(r[SYNC_KEYS.budgets]),
  };
}

/**
 * Fresh install and upgrade: everything is dry_run. A legacy `mode` the user had
 * chosen (auto/threshold/manual) becomes `approve` for unsolicited messages only;
 * the user re-enables auto deliberately.
 */
export function migrateModes(legacyMode) {
  const modes = Object.fromEntries(ACTION_TYPES.map((t) => [t, "dry_run"]));
  if (legacyMode === "auto" || legacyMode === "threshold" || legacyMode === "manual") {
    modes["message.unsolicited"] = "approve";
  }
  return modes;
}

/** Overrides may only lower limits (minGap may only grow). */
export function effectiveBudgets(overrides = {}) {
  const out = {};
  for (const [bucket, def] of Object.entries(DEFAULT_BUDGETS)) {
    const o = (overrides && overrides[bucket]) || {};
    out[bucket] = {
      perHour: Number.isFinite(o.perHour) ? Math.max(0, Math.min(def.perHour, o.perHour)) : def.perHour,
      perDay: Number.isFinite(o.perDay) ? Math.max(0, Math.min(def.perDay, o.perDay)) : def.perDay,
      minGapMs: Number.isFinite(o.minGapMs) ? Math.max(def.minGapMs, o.minGapMs) : def.minGapMs,
    };
  }
  return out;
}

async function getState() {
  const r = await chrome.storage.local.get(LOCAL_KEYS.state);
  const s = r[LOCAL_KEYS.state] || {};
  return {
    breaker: s.breaker || { open: false },
    typeBreakers: s.typeBreakers || {},
    executedKeys: s.executedKeys || {},
    budgetLog: s.budgetLog || {},
  };
}

async function setState(state) {
  // prune: keys > 30 days, budget timestamps > 24 h
  const cutoffKeys = now() - 30 * DAY;
  for (const [k, ts] of Object.entries(state.executedKeys)) if (ts < cutoffKeys) delete state.executedKeys[k];
  for (const [b, arr] of Object.entries(state.budgetLog)) state.budgetLog[b] = arr.filter((t) => t > now() - DAY);
  await chrome.storage.local.set({ [LOCAL_KEYS.state]: state });
}

function breakerOpen(b, ts = now()) {
  return !!(b && b.open && (!b.until || b.until > ts));
}

async function appendAudit(entry) {
  const r = await chrome.storage.local.get(LOCAL_KEYS.audit);
  const log = r[LOCAL_KEYS.audit] || [];
  log.push(entry);
  if (log.length > AUDIT_MAX) log.splice(0, log.length - AUDIT_MAX);
  await chrome.storage.local.set({ [LOCAL_KEYS.audit]: log });
  if (auditSink) {
    Promise.resolve()
      .then(() => auditSink([entry]))
      .catch(() => {}); // backend audit is best-effort; local log is the source of truth
  }
  return entry;
}

async function notify(title, message) {
  if (notifier) return notifier(title, message);
  try {
    await chrome.notifications.create(`haggle-${now()}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL ? chrome.runtime.getURL("icons/icon-128.png") : "icons/icon-128.png",
      title,
      message,
      priority: 2,
    });
  } catch (_) {
    /* notifications are best effort */
  }
}

// ── Error classification ─────────────────────────────────────────────────────

/**
 * Does this error mean Vinted is unhappy with us? (403, 429, DataDome challenge,
 * core error code 10 InvalidUser / 102 IpBlocked.) Works on VintedError from
 * vinted-client and on plain {status}/{kind}/{code} objects.
 */
export function shouldTripBreaker(err) {
  if (!err) return null;
  const kind = err.kind;
  if (kind === "challenge" || err.ddChallenge) return "datadome_challenge";
  if (kind === "forbidden" || err.status === 403) return "forbidden_403";
  if (kind === "rate_limited" || err.status === 429) return "rate_limited_429";
  if (err.code != null && BREAKER_CODES.has(Number(err.code))) return `vinted_code_${err.code}`;
  return null;
}

async function tripBreakerInternal(reason, { type = null, detail = null } = {}) {
  const state = await getState();
  const entry = { open: true, reason, detail, trippedAt: now(), until: now() + BREAKER_DURATION_MS };
  if (type) state.typeBreakers[type] = entry;
  else state.breaker = entry;
  await setState(state);
  await appendAudit({
    id: uid(), ts: now(), type: type || "*", key: null, summary: `Circuit breaker tripped: ${reason}`,
    payload: detail ? redact(detail) : null, status: "breaker_tripped", reason, httpStatus: null, durationMs: 0,
    undoAvailable: false,
  });
  await notify(
    type ? `Haggle paused ${type}` : "Haggle paused all automation",
    `Vinted pushed back (${reason}). Nothing will be sent for 24 h. Check your account, then reset from the Haggle popup.`,
  );
}

// ── Presence ─────────────────────────────────────────────────────────────────

export async function recordPresence(ts = now()) {
  await chrome.storage.local.set({ [LOCAL_KEYS.presence]: ts });
}

async function lastPresence() {
  const r = await chrome.storage.local.get(LOCAL_KEYS.presence);
  return r[LOCAL_KEYS.presence] || 0;
}

// ── Approval queue ───────────────────────────────────────────────────────────

export async function getApprovalQueue() {
  const r = await chrome.storage.local.get(LOCAL_KEYS.approvals);
  return r[LOCAL_KEYS.approvals] || [];
}

export async function removeApproval(key) {
  const q = await getApprovalQueue();
  await chrome.storage.local.set({ [LOCAL_KEYS.approvals]: q.filter((a) => a.key !== key) });
}

async function enqueueApproval(action, auditId) {
  const q = await getApprovalQueue();
  if (q.some((a) => a.key === action.key)) return;
  q.push({
    key: action.key,
    type: action.type,
    summary: action.summary,
    payload: redact(action.payload),
    source: action.source || null,
    auditId,
    createdAt: now(),
  });
  await chrome.storage.local.set({ [LOCAL_KEYS.approvals]: q });
}

// ── The guard ────────────────────────────────────────────────────────────────

function validate(action) {
  if (!action || typeof action !== "object") throw new TypeError("guard.run: action required");
  const mt = modeTypeOf(action.type);
  if (!ACTION_TYPES.includes(mt)) throw new TypeError(`guard.run: unknown action type ${action.type}`);
  if (!action.key) throw new TypeError("guard.run: action.key (idempotency key) required");
  if (typeof action.execute !== "function") throw new TypeError("guard.run: action.execute required");
}

/**
 * Run a write. opts.approved=true is used when the user approved a queued
 * action: it skips only the approve→queue step. Kill switch, breaker, quiet
 * hours, presence and budgets still apply; "off" still blocks and "dry_run"
 * still only logs. opts.dryRun=true forces a log-only run.
 */
export async function run(action, opts = {}) {
  validate(action);
  return locked(() => decideAndRun(action, opts));
}

async function decideAndRun(action, { approved = false, dryRun = false } = {}) {
  const ts = now();
  const cfg = await getSyncConfig();
  const state = await getState();
  const modeType = modeTypeOf(action.type);
  const base = {
    id: uid(), ts, type: action.type, key: action.key, summary: action.summary || "",
    payload: redact(action.payload), httpStatus: null, durationMs: 0, undoAvailable: false,
  };
  const finish = async (status, reason = null, extra = {}) => {
    const entry = await appendAudit({ ...base, status, reason, ...extra.audit });
    const out = { status, auditId: entry.id };
    if (reason) out.reason = reason;
    if (extra.retryAfterMs != null) out.retryAfterMs = extra.retryAfterMs;
    if ("result" in extra) out.result = extra.result;
    if (extra.error) out.error = extra.error;
    return out;
  };

  // 1. kill switch
  if (cfg.killSwitch) return finish("blocked", "kill_switch");
  // 2. circuit breakers (auto-close after BREAKER_DURATION_MS)
  if (breakerOpen(state.breaker, ts)) {
    return finish("blocked", "circuit_open", { retryAfterMs: state.breaker.until - ts });
  }
  const tb = state.typeBreakers[modeType];
  if (breakerOpen(tb, ts)) return finish("blocked", "circuit_open", { retryAfterMs: tb.until - ts });

  // 3. mode
  const mode = cfg.modes[modeType];
  if (mode === "off") return finish("blocked", "mode_off");
  // dry_run always wins, even over a user approval: nothing leaves in dry-run.
  // opts.dryRun: a step that depends on one that was only logged (e.g. the text after a dry-run offer).
  if (mode === "dry_run" || dryRun) return finish("dry_run", null);
  if (!approved) {
    if (mode === "approve") {
      if (state.executedKeys[action.key]) return finish("blocked", "duplicate");
      const out = await finish("queued_for_approval", null);
      await enqueueApproval(action, out.auditId);
      return out;
    }
  }

  // 4. idempotency
  if (state.executedKeys[action.key]) return finish("blocked", "duplicate");

  // 5. quiet hours
  const quietMs = quietHoursRemainingMs(ts, cfg.quietHours);
  if (quietMs > 0) return finish("blocked", "quiet_hours", { retryAfterMs: quietMs });

  // 6. presence
  if (ts - (await lastPresence()) > PRESENCE_WINDOW_MS) return finish("blocked", "user_absent");

  // 7. budgets (type bucket + global)
  const bucket = bucketOf(action.type);
  const waits = [
    budgetRetryAfter(state.budgetLog[bucket] || [], cfg.budgets[bucket], ts),
    budgetRetryAfter(state.budgetLog.global || [], cfg.budgets.global, ts),
  ].filter((w) => w != null);
  if (waits.length) return finish("blocked", "budget", { retryAfterMs: Math.max(...waits) });

  // 8. execute. The attempt is counted against budgets even if it fails:
  //    a failed write still reached Vinted.
  state.budgetLog[bucket] = [...(state.budgetLog[bucket] || []), ts];
  state.budgetLog.global = [...(state.budgetLog.global || []), ts];
  await setState(state);
  const t0 = now();
  try {
    const result = await action.execute();
    const s2 = await getState();
    s2.executedKeys[action.key] = now();
    await setState(s2);
    if (approved) await removeApproval(action.key);
    return finish("executed", null, {
      result,
      audit: { durationMs: now() - t0, httpStatus: result?.status ?? 200, undoAvailable: typeof action.undo === "function" },
    });
  } catch (err) {
    const trip = shouldTripBreaker(err);
    if (err?.partial) {
      // A multi-step action (e.g. counter = reject + new offer) where the first step landed:
      // never retried (the key counts as executed), and the user is told to finish it by hand.
      const s2 = await getState();
      s2.executedKeys[action.key] = now();
      await setState(s2);
      if (approved) await removeApproval(action.key);
      const out = await finish("partial", err?.kind || err?.message || "partial", {
        result: err.partial,
        error: { kind: err?.kind || null, status: err?.status ?? null, code: err?.code ?? null, message: err?.message || String(err) },
        audit: { durationMs: now() - t0, httpStatus: err?.status ?? null },
      });
      await notify("Haggle: finish this one yourself", `${action.summary || action.type}: only part of it went through (${err?.message || "error"}). Open the conversation on Vinted.`);
      if (trip) await tripBreakerInternal(trip, { detail: { type: action.type, key: action.key, status: err?.status ?? null } });
      return out;
    }
    const out = await finish("failed", err?.kind || err?.message || "error", {
      error: { kind: err?.kind || null, status: err?.status ?? null, code: err?.code ?? null, message: err?.message || String(err) },
      audit: { durationMs: now() - t0, httpStatus: err?.status ?? null },
    });
    if (trip) await tripBreakerInternal(trip, { detail: { type: action.type, key: action.key, status: err?.status ?? null } });
    return out;
  }
}

/**
 * Budgeted read. Throws GuardBlockedError("kill_switch"|"circuit_open"|"read_budget").
 * Waits briefly (≤ READ_BUDGET.maxWaitMs) when only the burst limit is hit.
 * Errors from `fn` are classified like writes: 403/429/DataDome/10/102 trip the breaker.
 */
export async function read(fn, { label = "read", sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const wait = await locked(async () => {
    const cfg = await getSyncConfig();
    if (cfg.killSwitch) throw new GuardBlockedError("kill_switch");
    const state = await getState();
    if (breakerOpen(state.breaker)) throw new GuardBlockedError("circuit_open", { retryAfterMs: state.breaker.until - now() });
    const r = await chrome.storage.local.get(LOCAL_KEYS.reads);
    const ts = now();
    const log = (r[LOCAL_KEYS.reads] || []).filter((t) => t > ts - READ_BUDGET.windowMs);
    if (log.length >= READ_BUDGET.perWindow) {
      throw new GuardBlockedError("read_budget", { retryAfterMs: log[log.length - READ_BUDGET.perWindow] + READ_BUDGET.windowMs - ts });
    }
    const burst = log.filter((t) => t > ts - READ_BUDGET.burstWindowMs);
    let waitMs = 0;
    if (burst.length >= READ_BUDGET.burst) {
      waitMs = burst[burst.length - READ_BUDGET.burst] + READ_BUDGET.burstWindowMs - ts;
      if (waitMs > READ_BUDGET.maxWaitMs) throw new GuardBlockedError("read_budget", { retryAfterMs: waitMs });
    }
    log.push(ts + waitMs); // reserve the slot
    await chrome.storage.local.set({ [LOCAL_KEYS.reads]: log });
    return waitMs;
  });
  if (wait > 0) await sleep(wait);
  try {
    return await fn();
  } catch (err) {
    const trip = shouldTripBreaker(err);
    if (trip) await locked(() => tripBreakerInternal(trip, { detail: { label, status: err?.status ?? null } }));
    throw err;
  }
}

/** Jittered delay before a write of `type`. Schedule with chrome.alarms, not setTimeout. */
export function humanDelay(type) {
  const mt = modeTypeOf(type);
  if (mt === "message.unsolicited" || mt === "conversation.open") return rand(5 * MIN, 30 * MIN);
  if (mt === "message.reply") return rand(1 * MIN, 6 * MIN);
  return rand(30_000, 120_000);
}

/**
 * When the next `n` writes of `type` could go, given the budgets already used
 * (its bucket and the global one): each at least `gapMs(i)` after the previous.
 * A plan only: guard.run still checks every write when it happens.
 */
export async function plannedSlots(type, n, { from = now(), gapMs = () => 0 } = {}) {
  const cfg = await getSyncConfig();
  const state = await getState();
  const buckets = [...new Set([bucketOf(type), "global"])];
  const logs = Object.fromEntries(buckets.map((b) => [b, [...(state.budgetLog[b] || [])]]));
  const out = [];
  let t = from;
  for (let i = 0; i < n; i++) {
    if (i > 0) t = Math.max(t, out[i - 1] + gapMs(i));
    for (let guardLoop = 0; guardLoop < 50; guardLoop++) {
      const waits = buckets.map((b) => budgetRetryAfter(logs[b], cfg.budgets[b], t)).filter((w) => w != null);
      if (!waits.length) break;
      t += Math.max(...waits);
    }
    out.push(t);
    for (const b of buckets) logs[b].push(t);
  }
  return out;
}

export async function getStatus() {
  const ts = now();
  const cfg = await getSyncConfig();
  const state = await getState();
  const used = {};
  const remaining = {};
  for (const [bucket, lim] of Object.entries(cfg.budgets)) {
    const log = state.budgetLog[bucket] || [];
    const hour = log.filter((t) => t > ts - HOUR).length;
    const day = log.filter((t) => t > ts - DAY).length;
    used[bucket] = { hour, day, perHour: lim.perHour, perDay: lim.perDay };
    remaining[bucket] = { hour: Math.max(0, lim.perHour - hour), day: Math.max(0, lim.perDay - day) };
  }
  const presence = await lastPresence();
  const b = state.breaker;
  const typeBreakers = Object.fromEntries(
    Object.entries(state.typeBreakers)
      .filter(([, v]) => breakerOpen(v, ts))
      .map(([k, v]) => [k, { open: true, reason: v.reason, until: v.until }]),
  );
  return {
    killSwitch: cfg.killSwitch,
    breaker: breakerOpen(b, ts) ? { open: true, reason: b.reason, until: b.until, trippedAt: b.trippedAt } : { open: false },
    typeBreakers,
    modes: cfg.modes,
    quietHours: cfg.quietHours,
    quietHoursActive: quietHoursRemainingMs(ts, cfg.quietHours) > 0,
    userPresent: ts - presence <= PRESENCE_WINDOW_MS,
    lastPresenceAt: presence || null,
    budgets: cfg.budgets,
    budgetsUsed: used,
    budgetsRemaining: remaining,
  };
}

/** Does any automation need to stop right now? Used by the scheduler. */
export async function automationPaused() {
  const cfg = await getSyncConfig();
  if (cfg.killSwitch) return "kill_switch";
  const state = await getState();
  if (breakerOpen(state.breaker)) return "circuit_open";
  return null;
}

/** User action only (popup "Reset (I checked my account)"). */
export async function resetBreaker({ type = null } = {}) {
  return locked(async () => {
    const state = await getState();
    if (type) delete state.typeBreakers[type];
    else state.breaker = { open: false };
    await setState(state);
    await appendAudit({
      id: uid(), ts: now(), type: type || "*", key: null, summary: "Circuit breaker reset by user", payload: null,
      status: "breaker_reset", reason: null, httpStatus: null, durationMs: 0, undoAvailable: false,
    });
  });
}

export async function tripBreaker(reason, opts = {}) {
  return locked(() => tripBreakerInternal(reason, opts));
}

export async function setMode(type, mode) {
  if (!ACTION_TYPES.includes(type)) throw new TypeError(`unknown action type ${type}`);
  if (!MODES.includes(mode)) throw new TypeError(`unknown mode ${mode}`);
  const cfg = await getSyncConfig();
  await chrome.storage.sync.set({ [SYNC_KEYS.modes]: { ...cfg.modes, [type]: mode } });
}

export async function setKillSwitch(on) {
  await chrome.storage.sync.set({ [SYNC_KEYS.kill]: !!on });
}

export async function setQuietHours(q) {
  await chrome.storage.sync.set({ [SYNC_KEYS.quiet]: { ...DEFAULT_QUIET_HOURS, ...q } });
}

export async function setBudgetOverrides(overrides) {
  // Stored as given; effectiveBudgets() clamps so they can only lower limits.
  await chrome.storage.sync.set({ [SYNC_KEYS.budgets]: overrides || {} });
}

export async function getAuditLog({ limit = 200, status = null } = {}) {
  const r = await chrome.storage.local.get(LOCAL_KEYS.audit);
  let log = r[LOCAL_KEYS.audit] || [];
  if (status) log = log.filter((e) => [].concat(status).includes(e.status));
  return log.slice(-limit);
}

export function setAuditSink(fn) {
  auditSink = fn;
}

export function setNotifier(fn) {
  notifier = fn;
}

export const guard = {
  plannedSlots,
  run,
  read,
  humanDelay,
  getStatus,
  automationPaused,
  resetBreaker,
  tripBreaker,
  setMode,
  setKillSwitch,
  setQuietHours,
  setBudgetOverrides,
  getAuditLog,
  getApprovalQueue,
  removeApproval,
  recordPresence,
  setAuditSink,
  setNotifier,
};
export default guard;
