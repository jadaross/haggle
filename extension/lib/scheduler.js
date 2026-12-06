/**
 * scheduler.js — named jobs on chrome.alarms (H0-05).
 *
 * - Periodic jobs re-arm as ONE-SHOT alarms with ±jitterPct each run, so
 *   request timing is never perfectly regular.
 * - One-shot jobs: `at(name, whenMs, payload)` arms alarm `<name>:<id>`; the
 *   payload is persisted under `schedulerPayloads[alarmName]` so it survives
 *   service-worker restarts.
 * - A per-alarm mutex in storage stops overlapping alarms running a job twice.
 * - While the kill switch is on or the breaker is open nothing runs: periodic
 *   jobs re-arm, one-shots are pushed back (`PAUSED_RETRY_MS`).
 */
import { guard } from "./guard.js";

const MIN = 60_000;
export const PAYLOADS_KEY = "schedulerPayloads";
export const LOCKS_KEY = "schedulerLocks";
export const LOG_KEY = "schedulerLog";
export const LOCK_TTL_MS = 5 * MIN;
export const PAUSED_RETRY_MS = 30 * MIN;
export const NO_TAB_RETRY_MS = 15 * MIN;
const LOG_MAX = 100;
const TAB_URL = "https://www.vinted.co.uk/*";

const jobs = new Map();

/**
 * job = { name, periodMin?, jitterPct = 0.3, requiresTab = true, run: async (ctx) => void,
 *         nextDelayMs?: async () => ms }  // optional: overrides periodMin per run (e.g. presence-aware)
 */
export function register(job) {
  if (!job?.name || typeof job.run !== "function") throw new TypeError("scheduler.register: name and run required");
  if (job.name.includes(":")) throw new TypeError("scheduler.register: ':' is reserved for one-shot ids");
  jobs.set(job.name, { jitterPct: 0.3, requiresTab: true, ...job });
}

export function jobNames() {
  return [...jobs.keys()];
}

export function jitteredMs(periodMin, jitterPct, rand = Math.random) {
  const base = periodMin * MIN;
  return Math.round(base * (1 + (rand() * 2 - 1) * jitterPct));
}

async function getMap(key) {
  return (await chrome.storage.local.get(key))[key] || {};
}

async function log(entry) {
  const r = await chrome.storage.local.get(LOG_KEY);
  const l = r[LOG_KEY] || [];
  l.push({ ts: Date.now(), ...entry });
  if (l.length > LOG_MAX) l.splice(0, l.length - LOG_MAX);
  await chrome.storage.local.set({ [LOG_KEY]: l });
}

async function armPeriodic(job) {
  let ms = null;
  if (job.nextDelayMs) {
    try { ms = await job.nextDelayMs(); } catch { ms = null; }
  }
  if (!(ms > 0)) ms = jitteredMs(job.periodMin, job.jitterPct);
  await chrome.alarms.create(job.name, { when: Date.now() + ms });
}

/** Arm every periodic job that has no alarm yet (call on install/startup/wake). */
export async function start({ runSoon = false } = {}) {
  for (const job of jobs.values()) {
    if (!job.periodMin) continue;
    const existing = await chrome.alarms.get(job.name);
    if (existing) continue;
    if (runSoon) await chrome.alarms.create(job.name, { when: Date.now() + 5_000 });
    else await armPeriodic(job);
  }
}

/** Schedule a one-shot run of job `name` for `id` at `whenMs`. Replaces any existing one. */
export async function at(name, id, whenMs, payload = {}) {
  if (!jobs.has(name)) throw new TypeError(`scheduler.at: unknown job ${name}`);
  const alarmName = `${name}:${id}`;
  const payloads = await getMap(PAYLOADS_KEY);
  payloads[alarmName] = { payload, when: whenMs };
  await chrome.storage.local.set({ [PAYLOADS_KEY]: payloads });
  await chrome.alarms.create(alarmName, { when: whenMs });
  return alarmName;
}

/** Cancel a one-shot. */
export async function cancel(name, id) {
  const alarmName = `${name}:${id}`;
  await chrome.alarms.clear(alarmName);
  const payloads = await getMap(PAYLOADS_KEY);
  delete payloads[alarmName];
  await chrome.storage.local.set({ [PAYLOADS_KEY]: payloads });
}

async function hasVintedTab() {
  const tabs = await chrome.tabs.query({ url: TAB_URL });
  return tabs.some((t) => t.status === "complete" && !t.discarded);
}

async function acquire(alarmName) {
  const locks = await getMap(LOCKS_KEY);
  const held = locks[alarmName];
  if (held && held > Date.now()) return false;
  locks[alarmName] = Date.now() + LOCK_TTL_MS;
  await chrome.storage.local.set({ [LOCKS_KEY]: locks });
  return true;
}

async function release(alarmName) {
  const locks = await getMap(LOCKS_KEY);
  delete locks[alarmName];
  await chrome.storage.local.set({ [LOCKS_KEY]: locks });
}

/**
 * The chrome.alarms.onAlarm handler. Returns false for alarms it doesn't own.
 * A job's run() may call ctx.reschedule(whenMs) to re-arm its one-shot.
 */
export async function handleAlarm(alarm) {
  const alarmName = alarm.name;
  const sep = alarmName.indexOf(":");
  const name = sep >= 0 ? alarmName.slice(0, sep) : alarmName;
  const id = sep >= 0 ? alarmName.slice(sep + 1) : null;
  const job = jobs.get(name);
  if (!job) return false;
  const oneShot = id != null;
  const payloads = oneShot ? await getMap(PAYLOADS_KEY) : null;
  const payload = oneShot ? payloads[alarmName]?.payload ?? {} : null;
  const rearmOneShot = (whenMs) => at(name, id, whenMs, payload);

  const paused = await guard.automationPaused();
  if (paused) {
    await log({ job: alarmName, status: "skipped", reason: paused });
    if (oneShot) await rearmOneShot(Date.now() + PAUSED_RETRY_MS);
    else await armPeriodic(job);
    return true;
  }
  if (job.requiresTab && !(await hasVintedTab())) {
    await log({ job: alarmName, status: "skipped", reason: "no_tab" });
    if (oneShot) await rearmOneShot(Date.now() + NO_TAB_RETRY_MS);
    else await armPeriodic(job);
    return true;
  }
  if (!(await acquire(alarmName))) {
    await log({ job: alarmName, status: "skipped", reason: "already_running" });
    return true;
  }

  let rescheduled = false;
  const ctx = {
    id,
    payload,
    alarmName,
    reschedule: async (whenMs, newPayload) => {
      rescheduled = true;
      await at(name, id, whenMs, newPayload ?? payload);
    },
  };
  try {
    await job.run(ctx);
    await log({ job: alarmName, status: "ok" });
  } catch (err) {
    console.warn(`[Haggle] job ${alarmName} failed:`, err?.message || err);
    await log({ job: alarmName, status: "error", reason: err?.kind || err?.reason || err?.message || String(err) });
  } finally {
    await release(alarmName);
    if (!oneShot) await armPeriodic(job);
    else if (!rescheduled) {
      const p = await getMap(PAYLOADS_KEY);
      delete p[alarmName];
      await chrome.storage.local.set({ [PAYLOADS_KEY]: p });
    }
  }
  return true;
}

/** Run a periodic job now (popup "poll now", sidebar mount). Same pause/tab/mutex rules. */
export async function runNow(name) {
  return handleAlarm({ name });
}

/** Test hook. */
export function _reset() {
  jobs.clear();
}
