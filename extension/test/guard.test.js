import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
// Wednesday 3 Dec 2026, 12:00 London (GMT)
const NOON = new Date("2026-12-03T12:00:00Z").getTime();

let executed;
function action(overrides = {}) {
  return {
    type: "message.reply",
    key: `k-${Math.random()}`,
    summary: "test",
    payload: { text: "hi", csrf_token: "secret" },
    execute: async () => { executed++; return { ok: true }; },
    ...overrides,
  };
}

async function setModes(modes) {
  for (const [t, m] of Object.entries(modes)) await guard.setMode(t, m);
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
  executed = 0;
  guard.setNotifier(async () => {});
  await guard.recordPresence(NOON);
});
afterEach(() => {
  vi.useRealTimers();
  guard.setNotifier(null);
  guard.setAuditSink(null);
});

describe("defaults and migration", () => {
  it("fresh install: every type is dry_run", async () => {
    const s = await guard.getStatus();
    expect(Object.values(s.modes).every((m) => m === "dry_run")).toBe(true);
    expect(Object.keys(s.modes).sort()).toEqual([...guard.ACTION_TYPES].sort());
  });

  it("upgrade: legacy auto becomes approve for message.unsolicited only", async () => {
    await chrome.storage.sync.set({ mode: "auto" });
    const s = await guard.getStatus();
    expect(s.modes["message.unsolicited"]).toBe("approve");
    expect(s.modes["message.reply"]).toBe("dry_run");
    expect(s.modes["price.change"]).toBe("dry_run");
  });

  it("dry_run computes and audits but never executes", async () => {
    const r = await guard.run(action());
    expect(r.status).toBe("dry_run");
    expect(executed).toBe(0);
    const [entry] = await guard.getAuditLog();
    expect(entry).toMatchObject({ status: "dry_run", type: "message.reply" });
    expect(entry.payload.csrf_token).toBe("[redacted]");
  });
});

describe("decision order", () => {
  beforeEach(() => setModes({ "message.reply": "auto" }));

  it("auto executes", async () => {
    const r = await guard.run(action());
    expect(r.status).toBe("executed");
    expect(r.result).toEqual({ ok: true });
    expect(executed).toBe(1);
  });

  it("kill switch beats everything, including dry_run and an open breaker", async () => {
    await guard.setKillSwitch(true);
    await guard.tripBreaker("test");
    await setModes({ "message.reply": "dry_run" });
    expect(await guard.run(action())).toMatchObject({ status: "blocked", reason: "kill_switch" });
  });

  it("open breaker blocks", async () => {
    await guard.tripBreaker("test");
    expect(await guard.run(action())).toMatchObject({ status: "blocked", reason: "circuit_open" });
    expect(executed).toBe(0);
  });

  it("mode off blocks; approve queues", async () => {
    await setModes({ "message.reply": "off" });
    expect(await guard.run(action())).toMatchObject({ status: "blocked", reason: "mode_off" });
    await setModes({ "message.reply": "approve" });
    const a = action({ key: "q1" });
    expect((await guard.run(a)).status).toBe("queued_for_approval");
    expect((await guard.getApprovalQueue()).map((x) => x.key)).toEqual(["q1"]);
    expect(executed).toBe(0);
  });

  it("approval bypasses only the approve step and dequeues on success", async () => {
    await setModes({ "message.reply": "approve" });
    const a = action({ key: "q2" });
    await guard.run(a);
    const r = await guard.run(a, { approved: true });
    expect(r.status).toBe("executed");
    expect(await guard.getApprovalQueue()).toEqual([]);
    // still subject to quiet hours etc.
    vi.setSystemTime(new Date("2026-12-03T23:30:00Z"));
    await guard.recordPresence();
    expect(await guard.run(action({ key: "q3" }), { approved: true })).toMatchObject({ reason: "quiet_hours" });
  });

  it("approval while the type is dry_run still only logs", async () => {
    await setModes({ "message.reply": "dry_run" });
    expect((await guard.run(action(), { approved: true })).status).toBe("dry_run");
    expect(executed).toBe(0);
  });

  it("approval of a type switched off is still blocked", async () => {
    await setModes({ "message.reply": "off" });
    expect(await guard.run(action(), { approved: true })).toMatchObject({ status: "blocked", reason: "mode_off" });
  });

  it("idempotency: the same key executes once", async () => {
    const a = action({ key: "same" });
    expect((await guard.run(a)).status).toBe("executed");
    vi.advanceTimersByTime(HOUR);
    expect(await guard.run(a)).toMatchObject({ status: "blocked", reason: "duplicate" });
    expect(executed).toBe(1);
  });

  it("unknown types and missing keys are programmer errors", async () => {
    await expect(guard.run(action({ type: "favourite.toggle" }))).rejects.toThrow(TypeError);
    await expect(guard.run(action({ key: "" }))).rejects.toThrow(TypeError);
  });
});

describe("quiet hours", () => {
  beforeEach(() => setModes({ "message.reply": "auto" }));

  it.each([
    ["2026-12-03T22:59:00Z", null],
    ["2026-12-03T23:00:00Z", 9 * HOUR],
    ["2026-12-04T02:30:00Z", 5.5 * HOUR],
    ["2026-12-04T07:59:00Z", MIN],
    ["2026-12-04T08:00:00Z", null],
  ])("at %s", async (iso, retry) => {
    vi.setSystemTime(new Date(iso));
    await guard.recordPresence();
    const r = await guard.run(action());
    if (retry == null) expect(r.status).toBe("executed");
    else expect(r).toMatchObject({ status: "blocked", reason: "quiet_hours", retryAfterMs: retry });
  });

  it("is configurable and can be disabled", async () => {
    await guard.setQuietHours({ start: "11:00", end: "13:00" });
    expect((await guard.run(action())).reason).toBe("quiet_hours");
    await guard.setQuietHours({ enabled: false });
    expect((await guard.run(action())).status).toBe("executed");
  });

  it("pure helper handles same-day windows", () => {
    const q = { enabled: true, start: "01:00", end: "05:00" };
    expect(guard.quietHoursRemainingMs(new Date("2026-12-03T03:00:00Z").getTime(), q)).toBe(2 * HOUR);
    expect(guard.quietHoursRemainingMs(new Date("2026-12-03T06:00:00Z").getTime(), q)).toBe(0);
  });
});

describe("presence", () => {
  beforeEach(() => setModes({ "message.reply": "auto" }));

  it("expires after 12 h without interaction", async () => {
    vi.setSystemTime(NOON + 12 * HOUR - MIN); // 23:59 is quiet hours, so disable them
    await guard.setQuietHours({ enabled: false });
    expect((await guard.run(action())).status).toBe("executed");
    vi.setSystemTime(NOON + 12 * HOUR + MIN);
    expect(await guard.run(action())).toMatchObject({ status: "blocked", reason: "user_absent" });
    expect((await guard.getStatus()).userPresent).toBe(false);
  });
});

describe("budgets", () => {
  it("unsolicited: 4 min gap, 3/hour across both shared types", async () => {
    await setModes({ "message.unsolicited": "auto", "conversation.open": "auto" });
    expect((await guard.run(action({ type: "message.unsolicited" }))).status).toBe("executed");
    const r = await guard.run(action({ type: "conversation.open" }));
    expect(r).toMatchObject({ status: "blocked", reason: "budget" });
    expect(r.retryAfterMs).toBe(4 * MIN);
    vi.advanceTimersByTime(5 * MIN);
    expect((await guard.run(action({ type: "conversation.open+message" }))).status).toBe("executed");
    vi.advanceTimersByTime(5 * MIN);
    expect((await guard.run(action({ type: "message.unsolicited" }))).status).toBe("executed");
    vi.advanceTimersByTime(5 * MIN);
    const r4 = await guard.run(action({ type: "message.unsolicited" }));
    expect(r4.reason).toBe("budget");
    expect(r4.retryAfterMs).toBe(HOUR - 15 * MIN); // oldest of the 3 leaves the hour window
    vi.advanceTimersByTime(r4.retryAfterMs);
    expect((await guard.run(action({ type: "message.unsolicited" }))).status).toBe("executed");
  });

  it("day window: 5 price changes per rolling 24 h, across midnight", async () => {
    await setModes({ "price.change": "auto" });
    await guard.setQuietHours({ enabled: false });
    for (let i = 0; i < 5; i++) {
      expect((await guard.run(action({ type: "price.change" }))).status).toBe("executed");
      vi.advanceTimersByTime(2 * HOUR + MIN); // > 30 min gap, ≤ 3/hour
      await guard.recordPresence();
    }
    const blocked = await guard.run(action({ type: "price.change" }));
    expect(blocked.reason).toBe("budget");
    // first change was at 12:00; now ~22:05 → retry at 12:00 next day
    expect(blocked.retryAfterMs).toBeGreaterThan(13 * HOUR);
    vi.advanceTimersByTime(blocked.retryAfterMs);
    await guard.recordPresence();
    expect((await guard.run(action({ type: "price.change" }))).status).toBe("executed");
  });

  it("global bucket applies across types (30 s gap)", async () => {
    await setModes({ "message.reply": "auto", "reservation.set": "auto" });
    expect((await guard.run(action())).status).toBe("executed");
    vi.advanceTimersByTime(15_000);
    expect(await guard.run(action({ type: "reservation.set" }))).toMatchObject({ reason: "budget", retryAfterMs: 15_000 });
  });

  it("overrides can only lower limits", () => {
    const b = guard.effectiveBudgets({ unsolicited: { perDay: 99, perHour: 1, minGapMs: 1000 } });
    expect(b.unsolicited).toEqual({ perHour: 1, perDay: 15, minGapMs: 4 * MIN });
  });

  it("status reports usage", async () => {
    await setModes({ "message.reply": "auto" });
    await guard.run(action());
    const s = await guard.getStatus();
    expect(s.budgetsUsed.reply).toMatchObject({ hour: 1, day: 1, perDay: 120 });
    expect(s.budgetsRemaining.global.day).toBe(149);
  });
});

describe("circuit breaker", () => {
  beforeEach(() => setModes({ "message.reply": "auto" }));

  it.each([
    [{ kind: "forbidden", status: 403 }, "forbidden_403"],
    [{ kind: "rate_limited", status: 429 }, "rate_limited_429"],
    [{ kind: "challenge" }, "datadome_challenge"],
    [{ kind: "envelope", code: 10 }, "vinted_code_10"],
    [{ kind: "envelope", code: 102 }, "vinted_code_102"],
  ])("trips on %o", async (errProps, reason) => {
    const notes = [];
    guard.setNotifier(async (title, msg) => notes.push(title));
    const r = await guard.run(action({ execute: async () => { throw Object.assign(new Error("x"), errProps); } }));
    expect(r.status).toBe("failed");
    const s = await guard.getStatus();
    expect(s.breaker).toMatchObject({ open: true, reason });
    expect(notes).toHaveLength(1);
  });

  it("does not trip on 404 / bad request / other envelope codes", async () => {
    for (const e of [{ kind: "not_found", status: 404 }, { kind: "bad_request", status: 400 }, { kind: "envelope", code: 104 }]) {
      await guard.run(action({ execute: async () => { throw Object.assign(new Error("x"), e); } }));
      vi.advanceTimersByTime(MIN);
    }
    expect((await guard.getStatus()).breaker.open).toBe(false);
  });

  it("auto-closes after 24 h, and the user can reset it earlier", async () => {
    await guard.tripBreaker("test");
    vi.advanceTimersByTime(24 * HOUR - MIN);
    await guard.recordPresence();
    expect((await guard.run(action())).reason).toBe("circuit_open");
    vi.advanceTimersByTime(2 * MIN);
    await guard.recordPresence();
    expect((await guard.run(action())).status).toBe("executed");

    await guard.tripBreaker("again");
    await guard.resetBreaker();
    vi.advanceTimersByTime(MIN);
    expect((await guard.run(action())).status).toBe("executed");
  });

  it("type-scoped breaker blocks only that type", async () => {
    await setModes({ "price.change": "auto" });
    await guard.tripBreaker("verify_failed", { type: "price.change" });
    expect((await guard.run(action({ type: "price.change" }))).reason).toBe("circuit_open");
    expect((await guard.run(action())).status).toBe("executed");
    expect((await guard.getStatus()).typeBreakers["price.change"].open).toBe(true);
  });

  it("with the breaker open, reads are refused before any request", async () => {
    await guard.tripBreaker("test");
    const fn = vi.fn();
    await expect(guard.read(fn)).rejects.toMatchObject({ reason: "circuit_open" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("reads trip the breaker too", async () => {
    await expect(guard.read(async () => { throw Object.assign(new Error("dd"), { kind: "challenge" }); })).rejects.toThrow("dd");
    expect((await guard.getStatus()).breaker.reason).toBe("datadome_challenge");
  });
});

describe("read budget", () => {
  it("allows a burst of 5, then waits, and refuses past 30 per 10 min", async () => {
    const sleeps = [];
    const sleep = async (ms) => { sleeps.push(ms); vi.advanceTimersByTime(ms); };
    for (let i = 0; i < 5; i++) await guard.read(async () => i, { sleep });
    expect(sleeps).toEqual([]);
    await guard.read(async () => 0, { sleep });
    expect(sleeps).toEqual([10_000]);
    for (let i = 0; i < 24; i++) await guard.read(async () => 0, { sleep });
    await expect(guard.read(async () => 0, { sleep })).rejects.toMatchObject({ reason: "read_budget" });
  });

  it("kill switch blocks reads", async () => {
    await guard.setKillSwitch(true);
    await expect(guard.read(async () => 1)).rejects.toMatchObject({ reason: "kill_switch" });
  });
});

describe("audit and pacing", () => {
  it("keeps the last 2000 entries and calls the sink", async () => {
    const sink = vi.fn(async () => {});
    guard.setAuditSink(sink);
    const log = Array.from({ length: 2000 }, (_, i) => ({ id: `old${i}` }));
    await chrome.storage.local.set({ auditLog: log });
    await guard.run(action());
    const all = await guard.getAuditLog({ limit: 5000 });
    expect(all).toHaveLength(2000);
    expect(all[0].id).toBe("old1");
    await Promise.resolve();
    expect(sink).toHaveBeenCalledOnce();
  });

  it("humanDelay ranges", () => {
    for (let i = 0; i < 100; i++) {
      const u = guard.humanDelay("message.unsolicited");
      expect(u).toBeGreaterThanOrEqual(5 * MIN);
      expect(u).toBeLessThanOrEqual(30 * MIN);
      const r = guard.humanDelay("message.reply");
      expect(r).toBeGreaterThanOrEqual(MIN);
      expect(r).toBeLessThanOrEqual(6 * MIN);
      const o = guard.humanDelay("price.change");
      expect(o).toBeGreaterThanOrEqual(30_000);
      expect(o).toBeLessThanOrEqual(120_000);
    }
  });
});
