/**
 * H0-05 acceptance: scheduler + lead pipeline through the real service worker,
 * with a fake clock, fake Vinted and a fake backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./chrome-mock.js";
import { check, loadSchema } from "./schema-check.js";

const MIN = 60_000;
const NOON = new Date(2026, 11, 7, 12, 0, 0).getTime();
let backend; // { calls: [], respond: (body) => {status, json} }
let guard, leads;

/** Await `p` while fast-forwarding fake timers (read-burst waits, notification jitter). */
async function drive(p) {
  let done = false;
  const out = Promise.resolve(p).finally(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return out;
}

async function bootSW() {
  globalThis.self = globalThis;
  vi.resetModules();
  await import("../background/service-worker.js");
  guard = await import("../lib/guard.js");
  leads = await import("../lib/leads.js");
  guard.setNotifier(async () => {});
}

const sendAlarms = () => [...chrome._.alarms.values()].filter((a) => a.name.startsWith("send:"));
const leadsByState = async () => Object.values(await leads.getLeads()).reduce((m, l) => ((m[l.state] = (m[l.state] || 0) + 1), m), {});
const emptyInbox = () => fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: { conversations: [], pagination: { next_cursor: null } } });

async function fireSend(leadId) {
  const a = chrome._.alarms.get(`send:${leadId}`);
  vi.setSystemTime(Math.max(Date.now(), a.scheduledTime));
  await drive(chrome._.fireAlarm(a.name));
}

async function pollWithEmptyInbox() {
  emptyInbox();
  await drive(chrome._.fireAlarm("poll-leads"));
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOON, toFake: ["Date", "setTimeout"] });
  chrome._.addTab();
  backend = {
    calls: [],
    respond: () => ({ status: 200, json: { message_text: "Hi! Happy to do £11 if that helps.", intended_discount_pct: 8.3, reasoning: "warm opener", prompt_version: "v2_opening", model: "claude-sonnet-5-5" } }),
  };
  vi.stubGlobal("fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    backend.calls.push({ url: String(url), headers: init?.headers, body });
    const r = backend.respond(body);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  });
  // bundleWindowHours 0: these H0-05 tests cover one opener per favourite (bundling: test/ladder.test.js).
  await chrome.storage.sync.set({ enabled: true, api_key: "hgl_test", globalFloorPct: 80, bundleWindowHours: 0 });
  await bootSW();
  await chrome.storage.local.set({ lastPresenceAt: NOON });
  await chrome.runtime.onInstalled._emit({ reason: "install" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("scheduler", () => {
  it("arms poll-leads and refresh-wardrobe as one-shot alarms", async () => {
    expect(chrome._.alarms.get("poll-leads")).toMatchObject({ periodInMinutes: undefined });
    expect(chrome._.alarms.get("refresh-wardrobe")).toBeTruthy();
    await pollWithEmptyInbox();
    const next = chrome._.alarms.get("poll-leads").scheduledTime - Date.now();
    expect(next).toBeGreaterThanOrEqual(7 * MIN);
    expect(next).toBeLessThanOrEqual(13 * MIN);
  });

  it("kill switch on → no jobs run and no requests are made", async () => {
    await chrome.storage.sync.set({ killSwitch: true });
    await drive(chrome._.fireAlarm("poll-leads"));
    await drive(chrome._.fireAlarm("refresh-wardrobe"));
    expect(fakeVinted.requests).toEqual([]);
    expect(await leads.getLeads()).toEqual({});
    expect(chrome._.alarms.get("poll-leads")).toBeTruthy(); // still armed for later
  });
});

describe("poll-leads", () => {
  it("5 favourites → 5 enriched leads, 0 writes, 5 send alarms spread over ≥ 20 min, no drafting", async () => {
    await pollWithEmptyInbox();
    expect(await leadsByState()).toEqual({ enriched: 5 });
    expect(fakeVinted.writes()).toEqual([]);
    expect(backend.calls).toEqual([]);
    const times = sendAlarms().map((a) => a.scheduledTime).sort();
    expect(times).toHaveLength(5);
    expect(times[0] - NOON).toBeGreaterThanOrEqual(5 * MIN);
    expect(times[4] - times[0]).toBeGreaterThanOrEqual(20 * MIN);
    const l = await leads.getLead("n-1001");
    expect(l).toMatchObject({ itemId: "9000001", buyerId: "7000001", item: { title: "Linen Shirt", price: 12 }, buyer: { feedbackCount: 17 } });
  });

  it("a second poll creates nothing new", async () => {
    await pollWithEmptyInbox();
    const n = sendAlarms().length;
    await drive(chrome._.fireAlarm("poll-leads"));
    expect(sendAlarms()).toHaveLength(n);
    expect(Object.keys(await leads.getLeads())).toHaveLength(5);
  });

  it("existing threads: buyer spoke last → handed to inbox; seller spoke last → skipped", async () => {
    await chrome.storage.sync.set({ messagingApi: "main" });
    await drive(chrome._.fireAlarm("poll-leads")); // standard inbox fixture
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "skipped", reason: "buyer_waiting_reply", handoff: "inbox" });
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("reserved items are skipped", async () => {
    const w = fakeVinted.fixture("wardrobe.json");
    w.items[1].is_reserved = true;
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/wardrobe/*/items", { json: w });
    await pollWithEmptyInbox();
    expect(await leads.getLead("n-1003")).toMatchObject({ state: "skipped", reason: "item_reserved" });
  });
});

describe("send:<leadId>", () => {
  it("dry-run (default) → full draft, state sent(dryRun), zero writes; backend gets the v2 contract", async () => {
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    const l = await leads.getLead("n-1001");
    expect(l).toMatchObject({ state: "sent", dryRun: true, draft: { text: "Hi! Happy to do £11 if that helps.", intendedDiscountPct: 8.3 } });
    expect(fakeVinted.writes()).toEqual([]);
    expect(backend.calls).toHaveLength(1);
    const call = backend.calls[0];
    expect(call.url).toBe("https://haggle-api.onrender.com/v2/leads/draft");
    expect(call.headers["X-API-Key"]).toBe("hgl_test");
    expect(call.body).toMatchObject({ lead_id: "n-1001", conversation: null, seller: { floor_pct: 80, persona: null } });
    expect(check(loadSchema("item"), call.body.item)).toEqual([]);
    expect(check(loadSchema("buyer"), call.body.buyer)).toEqual([]);
    const audit = await guard.getAuditLog({ status: "dry_run" });
    expect(audit.at(-1)).toMatchObject({ type: "conversation.open+message", key: "opener:9000001:7000001" });
  });

  it("the seller's voice examples go with the opener draft", async () => {
    await chrome.storage.sync.set({ voiceExamples: ["hiya yeah still got it x", "  "] });
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(backend.calls[0].body.seller).toMatchObject({ floor_pct: 80, voice_examples: ["hiya yeah still got it x"] });
  });

  it("auto → openInquiry + sendReply through the guard on the gateway (the default)", async () => {
    await guard.setMode("message.unsolicited", "auto");
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: "uuid-100", transaction_id: 6100100 } });
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { id: "m-1" } });
    backend.respond = () => ({ status: 200, json: { message_text: "Hi! Still available if you're interested.", intended_discount_pct: null, reasoning: "", prompt_version: "v2_opening", model: "m" } });
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "sent", dryRun: false, conversationId: "uuid-100", transactionId: "6100100" });
    const w = fakeVinted.writes();
    expect(w.map((x) => x.path)).toEqual(["/messaging/main/inquiries", "/messaging/main/conversations/uuid-100/replies"]);
    expect(w[0].body).toEqual({ item_ids: ["9000001"], receiver_id: "7000001" });
  });

  it("auto → openInquiry + sendReply on the legacy API when opted in", async () => {
    await chrome.storage.sync.set({ messagingApi: "legacy" });
    await guard.setMode("message.unsolicited", "auto");
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/conversations", { json: { code: 0, conversation: { id: 3300100, transaction: { id: 6100100 } } } });
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/conversations/*/replies", { json: { code: 0, reply: { id: 1 } } });
    backend.respond = () => ({ status: 200, json: { message_text: "Hi! Still available if you're interested.", intended_discount_pct: null, reasoning: "", prompt_version: "v2_opening", model: "m" } });
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "sent", dryRun: false, conversationId: "3300100", transactionId: "6100100" });
    expect(fakeVinted.writes().map((w) => w.path)).toEqual(["/api/v2/conversations", "/api/v2/conversations/3300100/replies"]);
  });

  it("buyer spoke last by send time → no send, handed to inbox", async () => {
    await pollWithEmptyInbox();
    await chrome.storage.sync.set({ messagingApi: "main" });
    fakeVinted.clearRoutes();
    const std = (await import("./fake-vinted.js")).createStandardFakeVinted();
    chrome._.setFetch(std.fetch);
    globalThis.fakeVinted = std;
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "skipped", reason: "buyer_waiting_reply", handoff: "inbox" });
    expect(std.writes()).toEqual([]);
    expect(backend.calls).toEqual([]);
  });

  it("re-check throws a real error → no send, rescheduled with backoff; after 3 failures → skipped recheck_failed", async () => {
    await pollWithEmptyInbox();
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", fakeVinted.status(400));
    await fireSend("n-1001");
    let l = await leads.getLead("n-1001");
    expect(l).toMatchObject({ state: "scheduled", tries: 1 });
    expect(chrome._.alarms.get("send:n-1001").scheduledTime - Date.now()).toBeGreaterThanOrEqual(14 * MIN); // 15 min backoff, minus the fake clock the test driver advanced
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "scheduled", tries: 2 });
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "skipped", reason: "recheck_failed" });
    expect(chrome._.alarms.get("send:n-1001")).toBeUndefined();
    expect(fakeVinted.writes()).toEqual([]);
    expect(backend.calls).toEqual([]);
    expect(await guard.automationPaused()).toBeNull(); // a 400 doesn't trip the breaker
  });

  it("quiet hours → rescheduled to after 08:00 + jitter, no draft, no write", async () => {
    await guard.setMode("message.unsolicited", "auto");
    await pollWithEmptyInbox();
    vi.setSystemTime(new Date(2026, 11, 7, 23, 30).getTime());
    await drive(chrome._.fireAlarm("send:n-1001"));
    const l = await leads.getLead("n-1001");
    expect(l).toMatchObject({ state: "scheduled", waitReason: "quiet_hours" });
    const eight = new Date(2026, 11, 8, 8, 0).getTime();
    expect(l.sendAt).toBeGreaterThan(eight);
    expect(l.sendAt).toBeLessThan(eight + 60 * MIN);
    expect(chrome._.alarms.get("send:n-1001").scheduledTime).toBe(l.sendAt);
    expect(backend.calls).toEqual([]);
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("restarting the SW mid-flow (fresh modules, same storage) resumes", async () => {
    await pollWithEmptyInbox();
    const local = chrome.storage.local._dump ? chrome.storage.local._dump() : await chrome.storage.local.get(null);
    const sync = await chrome.storage.sync.get(null);
    const alarms = [...chrome._.alarms.values()];
    const fetchFn = fakeVinted.fetch;
    installChromeMock({ fetch: fetchFn });
    await chrome.storage.local.set(local);
    await chrome.storage.sync.set(sync);
    for (const a of alarms) await chrome.alarms.create(a.name, { when: a.scheduledTime });
    chrome._.addTab();
    await bootSW();
    await fireSend("n-1002");
    expect(await leads.getLead("n-1002")).toMatchObject({ state: "sent", dryRun: true });
    expect(backend.calls).toHaveLength(1);
  });

  it("below floor in auto → awaiting approval; approve sends; discard cancels", async () => {
    await guard.setMode("message.unsolicited", "auto");
    await chrome.storage.sync.set({ messagingApi: "legacy" });
    backend.respond = () => ({ status: 200, json: { message_text: "I could do £8 for you", intended_discount_pct: null, reasoning: "", prompt_version: "v2_opening", model: "m" } });
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/conversations", { json: { code: 0, conversation: { id: 3300101 } } });
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/conversations/*/replies", { json: { code: 0, reply: { id: 2 } } });
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "awaiting_approval", reason: "below_floor", isBelowFloor: true, floorPrice: 9.6 });
    expect(fakeVinted.writes()).toEqual([]);
    expect(await drive(leads.approve("n-1001", "Could do £10?"))).toEqual({ ok: true, dryRun: false });
    expect(fakeVinted.writes()[1].body).toEqual({ reply: { body: "Could do £10?", photo_temp_uuids: null, is_personal_data_sharing_check_skipped: false } });

    await fireSend("n-1002");
    expect(await leads.getLead("n-1002")).toMatchObject({ state: "awaiting_approval" });
    expect(await leads.discard("n-1002")).toEqual({ ok: true });
    expect(await leads.getLead("n-1002")).toMatchObject({ state: "discarded" });
  });

  it("approve mode → guard queues it; approval still respects quiet hours", async () => {
    await guard.setMode("message.unsolicited", "approve");
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "awaiting_approval", reason: "mode_approve" });
    expect((await guard.getApprovalQueue()).map((a) => a.key)).toEqual(["opener:9000001:7000001"]);
    vi.setSystemTime(new Date(2026, 11, 7, 23, 30).getTime());
    expect(await leads.approve("n-1001")).toEqual({ ok: false, error: "blocked:quiet_hours" });
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "awaiting_approval" });
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("422 from the backend → skipped with the refusal reason", async () => {
    backend.respond = () => ({ status: 422, json: { detail: { error: "floor_violation", detail: "x" } } });
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "skipped", reason: "draft_rejected:floor_violation" });
  });
});

describe("floor maths (B7)", () => {
  it("reads prices from the text and the intended discount", () => {
    expect(leads.impliedPrices("£9 or £2 off, or 10% off", 12)).toEqual([9, 10, 10.8]);
    expect(leads.belowFloor({ text: "Still £12", intendedDiscountPct: null, price: 12, floorPct: 80 })).toBe(false);
    expect(leads.belowFloor({ text: "£9.50?", intendedDiscountPct: null, price: 12, floorPct: 80 })).toBe(true);
    expect(leads.belowFloor({ text: "deal?", intendedDiscountPct: 25, price: 12, floorPct: 80 })).toBe(true);
    expect(leads.belowFloor({ text: "deal?", intendedDiscountPct: 20, price: 12, floorPct: 80 })).toBe(false);
  });
});

describe("sidebar routes (H0-06)", () => {
  const ask = (msg) => new Promise((res) => chrome.runtime.onMessage._emit(msg, {}, res));

  it("GET_STATE returns the snapshot the sidebar renders", async () => {
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    const s = await drive(ask({ type: "GET_STATE" }));
    expect(s.settings).toMatchObject({ enabled: true, apiKeySet: true, apiKeyTail: "test", globalFloorPct: 80 });
    expect(JSON.stringify(s)).not.toContain("hgl_test");
    expect(s.guard).toMatchObject({ killSwitch: false, breaker: { open: false } });
    expect(s.audit.dryRun[0]).toMatchObject({ key: "opener:9000001:7000001", payload: { text: "Hi! Happy to do £11 if that helps." } });
    expect(s.leads).toHaveLength(5);
    expect(s.defaults.budgets.unsolicited.perDay).toBe(15);
  });

  it("APPROVE / DISCARD behave like leads.approve / leads.discard", async () => {
    await guard.setMode("message.unsolicited", "approve");
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    await fireSend("n-1002");
    expect((await drive(ask({ type: "GET_STATE" }))).approvals.map((a) => a.id).sort()).toEqual(["n-1001", "n-1002"]);
    await guard.setMode("message.unsolicited", "dry_run");
    expect(await drive(ask({ type: "APPROVE", id: "n-1001", text: "edited" }))).toEqual({ ok: true, dryRun: true });
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "sent", sentText: "edited", dryRun: true });
    expect(await drive(ask({ type: "DISCARD", id: "n-1002" }))).toEqual({ ok: true });
    expect(await leads.getLead("n-1002")).toMatchObject({ state: "discarded" });
    expect(await guard.getApprovalQueue()).toEqual([]);
  });

  it("SET_BUDGETS can only lower the defaults", async () => {
    await drive(ask({ type: "SET_BUDGETS", overrides: { unsolicited: { perHour: 99, perDay: 5 }, bogus: { perDay: 1 } } }));
    const { budgetOverrides } = await chrome.storage.sync.get("budgetOverrides");
    expect(budgetOverrides).toEqual({ unsolicited: { perHour: 3, perDay: 5 } });
    expect((await guard.getStatus()).budgets.unsolicited).toMatchObject({ perHour: 3, perDay: 5 });
  });

  it("kill switch / reset breaker / modes via typed messages", async () => {
    await drive(ask({ type: "SET_KILL_SWITCH", on: true }));
    expect((await guard.getStatus()).killSwitch).toBe(true);
    await drive(ask({ type: "SET_KILL_SWITCH", on: false }));
    await guard.tripBreaker("test");
    await drive(ask({ type: "RESET_BREAKER" }));
    expect(await guard.automationPaused()).toBeNull();
    await drive(ask({ type: "SET_MODE", actionType: "message.reply", mode: "approve" }));
    expect((await guard.getStatus()).modes["message.reply"]).toBe("approve");
  });
});

describe("away from the laptop (asleep, offline, no tab) never fails a lead", () => {
  const offline = () => fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { networkError: true });

  it("offline re-checks wait without using a try, then send once you're back", async () => {
    await pollWithEmptyInbox();
    offline();
    for (let i = 0; i < 6; i++) {
      await fireSend("n-1001");
      const l = await leads.getLead("n-1001");
      expect(l).toMatchObject({ state: "scheduled", waitReason: "offline" });
      expect(l.tries || 0).toBe(0);
      const wait = chrome._.alarms.get("send:n-1001").scheduledTime - Date.now();
      expect(wait).toBeGreaterThan(3 * MIN);
      expect(wait).toBeLessThanOrEqual(10 * MIN);
    }
    emptyInbox(); // back online
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "sent", dryRun: true });
    expect(await guard.automationPaused()).toBeNull();
  });

  it("a Vinted 500 while waking up waits too", async () => {
    await pollWithEmptyInbox();
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", fakeVinted.status(500));
    for (let i = 0; i < 4; i++) await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "scheduled", waitReason: "offline" });
  });

  it("backend unreachable (no Wi-Fi) waits without using a try", async () => {
    await pollWithEmptyInbox();
    backend.respond = () => { throw new TypeError("Failed to fetch"); };
    for (let i = 0; i < 4; i++) await fireSend("n-1001");
    const l = await leads.getLead("n-1001");
    expect(l).toMatchObject({ state: "scheduled", waitReason: "offline" });
    expect(l.tries || 0).toBe(0);
  });

  it("no Vinted tab: the job waits for one, the lead is untouched", async () => {
    await pollWithEmptyInbox();
    const before = await leads.getLead("n-1001");
    for (const t of await chrome.tabs.query({})) chrome._.removeTab(t.id);
    await fireSend("n-1001");
    const after = await leads.getLead("n-1001");
    expect(after.state).toBe(before.state);
    expect(after.tries || 0).toBe(0);
    expect(chrome._.alarms.get("send:n-1001").scheduledTime).toBeGreaterThan(Date.now());
    expect(backend.calls).toEqual([]);
  });

  it("held more than 48 h (you were away for days) → drafted and waits for you instead of sending late", async () => {
    await guard.setMode("message.unsolicited", "auto");
    await pollWithEmptyInbox();
    vi.setSystemTime(Date.now() + 49 * 60 * MIN);
    await chrome.storage.local.set({ lastPresenceAt: Date.now() });
    await drive(chrome._.fireAlarm("send:n-1001"));
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "awaiting_approval", reason: "stale" });
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("past 48 h, offline errors count as tries again (nothing waits forever)", async () => {
    await pollWithEmptyInbox();
    vi.setSystemTime(Date.now() + 49 * 60 * MIN);
    offline();
    for (let i = 0; i < 3; i++) await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "skipped", reason: "recheck_failed" });
  });
});

describe("Send now", () => {
  it("Send all now: first goes now, the rest 4–6 min apart and never more than 3 in an hour", async () => {
    await pollWithEmptyInbox();
    const queued = Object.values(await leads.getLeads()).filter(leads.isSendable);
    expect(queued.length).toBeGreaterThanOrEqual(4);
    const t0 = Date.now();
    const res = await leads.sendNow();
    expect(res.ok).toBe(true);
    const times = res.planned.map((p) => p.sendAt);
    expect(times[0] - t0).toBeLessThan(MIN);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(4 * MIN);
    for (let i = 1; i < Math.min(3, times.length); i++) expect(times[i] - times[i - 1]).toBeLessThanOrEqual(6 * MIN);
    for (let i = 3; i < times.length; i++) expect(times[i] - times[i - 3]).toBeGreaterThanOrEqual(60 * MIN);
    for (const p of res.planned) expect(chrome._.alarms.get(`send:${p.id}`).scheduledTime).toBe(p.sendAt);
  });

  it("Send now on one lead fires it straight away through the normal send job", async () => {
    await guard.setMode("message.unsolicited", "auto");
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: "uuid-100", transaction_id: 6100100 } });
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { id: "m-1" } });
    await pollWithEmptyInbox();
    const before = chrome._.alarms.get("send:n-1001").scheduledTime;
    const res = await leads.sendNow(["n-1001"]);
    expect(res.planned[0].sendAt).toBeLessThan(before);
    expect(res.planned[0].sendAt - Date.now()).toBeLessThan(MIN);
    await fireSend("n-1001");
    expect(await leads.getLead("n-1001")).toMatchObject({ state: "sent", dryRun: false });
    expect(fakeVinted.writes().length).toBe(2);
  });

  it("a second Send now right after waits for the guard's 4 min gap", async () => {
    await guard.setMode("message.unsolicited", "auto");
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: "uuid-100", transaction_id: 6100100 } });
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { id: "m-1" } });
    await pollWithEmptyInbox();
    await leads.sendNow(["n-1001"]);
    await fireSend("n-1001");
    const res = await leads.sendNow(["n-1002"]);
    expect(res.planned[0].sendAt - Date.now()).toBeGreaterThanOrEqual(3 * MIN);
  });

  it("nothing queued → a clear error; sent leads can't be sent again", async () => {
    await pollWithEmptyInbox();
    await fireSend("n-1001");
    expect(await leads.sendNow(["n-1001"])).toEqual({ ok: false, error: "nothing_queued" });
  });
});
