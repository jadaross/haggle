/** H1-05: negotiator (offer step through the guard), offer-then-text flow, reservations, offer settings UI. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import * as buyers from "../lib/buyers.js";
import * as scheduler from "../lib/scheduler.js";
import * as copilot from "../lib/copilot.js";
import * as negotiator from "../lib/negotiator.js";
import { pollInbox } from "../lib/conversations.js";
import { fixture } from "./fake-vinted.js";
import { emit } from "../lib/bus.js";
import { closeAll, mountSidebar } from "./sidebar-harness.js";

const U3 = "aaaaaaaa-0000-4000-8000-000000000003";
const TID = "6100001";
const MIN = 60_000;
let backend;
let notices;

async function tick(promise) {
  let done = false;
  const p = promise.finally(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return p;
}

/** U3: the buyer's open £10 offer request 880001 on the £12 Linen Shirt (floor 80% → £9.60). */
function offerThread() {
  const offer = structuredClone(fixture("conversation-new.json"));
  offer.id = U3;
  offer.opposite_users[0].data = { ...offer.opposite_users[0].data, id: 7000002, login_name: "buyer_bravo" };
  offer.messages = offer.messages.filter((m) => m.message_type !== "legacy_reply" || m.sender_id === "5000001");
  offer.messages = offer.messages.map((m) => (m.sender_id === "7000001" ? { ...m, sender_id: "7000002", data: { ...m.data, entity: { ...m.data.entity, user_id: 7000002 } } } : m));
  return offer;
}

const NA = (over = {}) => ({
  intent: "haggle", sub_intents: [], action: "counter_offer", reply_text: "Can't quite do £10, I've sent you an offer at £11", offer_price: 11,
  missing_facts: [], needs_human: false, human_reason: null, confidence: 0.92, reasoning: "counter", prompt_version: "v",
  model: "m", draft_id: "11111111-2222-4333-8444-555555555555", ...over,
});
const writes = () => fakeVinted.writes().map((r) => `${r.method} ${r.path.replace(/^\/api\/v2/, "")}`);
const REJECT = `PUT /transactions/${TID}/offer_requests/880001/reject`;
const ACCEPT = `PUT /transactions/${TID}/offer_requests/880001/accept`;
const OFFER = `POST /transactions/${TID}/offers`;
const RESERVE = `PUT /transactions/${TID}/reservation`;
const REPLY = `POST /messaging/main/conversations/${U3}/replies`;
const offerBody = () => fakeVinted.writes().find((r) => r.path.endsWith("/offers"))?.body;

async function draft(over = {}) {
  backend.nextAction = () => NA(over);
  await emit("conversation.awaiting_seller", { convId: U3, force: true });
  await tick(copilot.processEvents());
  return copilot.getDraft(U3);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(new Date("2026-12-02T10:00:00Z"));
  scheduler._reset();
  scheduler.register({ name: copilot.REPLY_JOB, run: (ctx) => copilot.runScheduledReply(ctx) });
  scheduler.register({ name: negotiator.UNRESERVE_JOB, run: (ctx) => negotiator.runUnreserve(ctx) });
  notices = [];
  guard.setNotifier(async (title, message) => { notices.push({ title, message }); });
  items._resetInflight();
  buyers._resetInflight();
  chrome._.addTab();
  await chrome.storage.local.set({ meCache: { fetchedAt: Date.now(), user: { id: "5000001", login: "seller_demo" } }, lastPresenceAt: Date.now() });
  await chrome.storage.sync.set({ api_key: "hgl_test", globalFloorPct: 80, quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  const t = { [U3]: offerThread() };
  fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/conversations/*", (req) => ({ json: t[req.path.split("/").pop()] || { messages: [] } }));
  fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { reply: { id: "m-0300" } } });
  fakeVinted.on("PUT", "core.vinted.co.uk/api/v2/transactions/*/offer_requests/*/reject", { json: { code: 0 } });
  fakeVinted.on("PUT", "core.vinted.co.uk/api/v2/transactions/*/offer_requests/*/accept", { json: { code: 0 } });
  fakeVinted.on("POST", "core.vinted.co.uk/api/v2/transactions/*/offers", { json: { code: 0, offer: { id: 1, price: "11.0" } } });
  fakeVinted.on("PUT", "core.vinted.co.uk/api/v2/transactions/*/reservation", { json: { code: 0 } });
  fakeVinted.on("GET", "core.vinted.co.uk/api/v2/transactions/*", { json: fixture("transaction.json") });
  backend = { calls: [], nextAction: () => NA() };
  vi.stubGlobal("fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    backend.calls.push({ url: String(url), method: init?.method || "GET", body });
    let json = { upserted: 1, received: 1, appended: 1 };
    if (String(url).includes("/next-action")) json = backend.nextAction(body);
    else if (String(url).includes("/facts")) json = [];
    return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
  });
  await guard.setMode("message.reply", "approve");
  for (const t2 of ["offer.send", "offer.respond", "reservation.set"]) await guard.setMode(t2, "approve");
  await tick(pollInbox({ notify: async () => {} }));
  fakeVinted.requests.length = 0;
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); closeAll(); });

describe("counter offer", () => {
  it("is one atomic offer.respond action (reject + offer), then the text 20–60 s later", async () => {
    await draft();
    const r = await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(r).toMatchObject({ ok: true, offer: true });
    expect(writes()).toEqual([REJECT, OFFER]);
    expect(offerBody()).toEqual({ offer: { price: "11.00", currency: "GBP" } });
    const audit = (await guard.getAuditLog()).filter((e) => e.type.startsWith("offer."));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ type: "offer.respond", status: "executed", key: `offer:${U3}:m-0105:counter_offer`, payload: { price: 11, offerRequestId: "880001" } });
    const upsert = backend.calls.find((c) => c.url.endsWith("/v2/offers/upsert"));
    expect(upsert.body.offers.map((o) => [o.direction, o.status, o.price])).toEqual([["buyer", "countered", 10], ["seller", "sent", 11]]);

    const d = await copilot.getDraft(U3);
    expect(d).toMatchObject({ state: "scheduled", offerDone: true, reason: "after_offer" });
    expect(d.sendAt - Date.now()).toBeGreaterThanOrEqual(35_000);
    expect(d.sendAt - Date.now()).toBeLessThanOrEqual(60_000);
    vi.setSystemTime(d.sendAt + 1000);
    await tick(copilot.runScheduledReply({ id: U3, payload: { convId: U3, basedOnMsgId: d.basedOnMsgId }, reschedule: async () => {} }));
    expect(writes()).toEqual([REJECT, OFFER, REPLY]); // the text after the offer, never before
    expect((await copilot.getDraft(U3)).state).toBe("sent");
  });

  it("reject lands but the offer fails → audit 'partial', the seller is alerted, no text is sent", async () => {
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/transactions/*/offers", fakeVinted.status(500));
    await draft();
    const r = await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(r).toEqual({ ok: false, error: "partial" });
    expect(writes()).toEqual([REJECT, OFFER]);
    const [entry] = (await guard.getAuditLog()).filter((e) => e.type === "offer.respond");
    expect(entry.status).toBe("partial");
    expect(notices.some((n) => /finish this one yourself/i.test(n.title))).toBe(true);
    expect(await copilot.getDraft(U3)).toMatchObject({ state: "ready", reason: "partial" });
    // Never retried: the key counts as done.
    await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(writes().filter((w) => w === REJECT)).toHaveLength(1);
  });

  it("a blocked offer means no text that references it", async () => {
    await guard.setMode("offer.respond", "off");
    await draft();
    const r = await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(r).toEqual({ ok: false, error: "mode_off" });
    expect(writes()).toEqual([]);
    expect(await copilot.getDraft(U3)).toMatchObject({ state: "ready", error: "Offer not sent: mode_off" });
  });

  it("re-clamps the price against a fresh seller_options read, the floor and the list price", async () => {
    await draft({ offer_price: 11 });
    const reads = fakeVinted.requests.filter((r) => r.path.includes("seller_options")).length;
    await tick(copilot.sendDraft(U3, { approved: true, withOffer: true, offerPrice: 5 })); // slider dragged under the floor
    expect(fakeVinted.requests.filter((r) => r.path.includes("seller_options")).length).toBe(reads + 1);
    expect(offerBody().offer.price).toBe("10.00"); // floor £9.60 → rounded up to the 50p step
  });

  it("no valid price (floor above Vinted's max) → nothing sent", async () => {
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/transactions/*/offers/seller_options", { json: { code: 0, seller_offer_options: { min_price: { amount: "5.0" }, max_price: { amount: "9.0" } } } });
    await draft();
    const r = await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(r.error).toBe("no_valid_price");
    expect(writes()).toEqual([]);
  });
});

describe("accept, decline, modes", () => {
  it("accepts the buyer's request; never below the floor", async () => {
    await draft({ action: "accept_offer", offer_price: 10 });
    expect((await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }))).ok).toBe(true);
    expect(writes()).toEqual([ACCEPT]);

    await chrome.storage.sync.set({ globalFloorPct: 90 }); // £10.80 floor: the £10 request is now under it
    await chrome.storage.local.remove(copilot.DRAFTS_KEY);
    await guard.setMode("offer.respond", "approve");
    const d = await draft({ action: "accept_offer", offer_price: 10 });
    const r = await negotiator.executeOffer({ draft: { ...d, basedOnMsgId: "other" }, approved: true });
    expect(r).toEqual({ ok: false, error: "below_floor" });
    expect(writes()).toEqual([ACCEPT]);
  });

  it("declines the request", async () => {
    await draft({ action: "decline_offer", offer_price: null, reply_text: "Sorry, that's a bit low for me" });
    await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(writes()[0]).toBe(REJECT);
  });

  it("default modes: offers stay in dry run even with replies on auto", async () => {
    await chrome.storage.sync.remove("automationModes"); // a fresh install
    await guard.setMode("message.reply", "auto");
    const status = await guard.getStatus();
    for (const t of ["offer.send", "offer.respond", "reservation.set"]) expect(status.modes[t]).toBe("dry_run");
    const d = await draft();
    expect(d.state).toBe("scheduled"); // eligible counter: dry run logs it after the delay
    vi.setSystemTime(d.sendAt + 1000);
    await tick(copilot.runScheduledReply({ id: U3, payload: { convId: U3, basedOnMsgId: d.basedOnMsgId }, reschedule: async () => {} }));
    expect(writes()).toEqual([]);
    expect((await guard.getAuditLog({ status: "dry_run" })).map((e) => e.type)).toEqual(["offer.respond", "message.reply"]);
  });

  it("auto: only above the thresholds", async () => {
    await guard.setMode("offer.respond", "auto");
    await guard.setMode("message.reply", "auto");
    expect((await draft({ offer_price: 10 })).state).toBe("ready"); // £10 < floor + 5 points (£10.20)
    await chrome.storage.local.remove(copilot.DRAFTS_KEY);
    const d = await draft({ offer_price: 11 });
    expect(d.state).toBe("scheduled");
    vi.setSystemTime(d.sendAt + 1000);
    await tick(copilot.runScheduledReply({ id: U3, payload: { convId: U3, basedOnMsgId: d.basedOnMsgId }, reschedule: async () => {} }));
    expect(writes()).toEqual([REJECT, OFFER]);
  });
});

describe("reservation", () => {
  it("reserves, then auto-unreserves after 48 h if unpaid (re-checked first)", async () => {
    await draft({ intent: "ready_to_buy", action: "reserve", offer_price: null, reply_text: "Reserved for you!" });
    await tick(copilot.sendDraft(U3, { approved: true, withOffer: true }));
    expect(writes()).toEqual([RESERVE]);
    expect(fakeVinted.writes()[0].body).toEqual({ reserved: true });
    const alarm = chrome._.alarms.get(`unreserve:${TID}`);
    expect(alarm.scheduledTime - Date.now()).toBe(48 * 60 * MIN);

    vi.setSystemTime(alarm.scheduledTime + 1000);
    // Away for the whole 48 h: blocked by presence, retried in about an hour rather than dropped.
    const rescheduled = [];
    const away = await tick(negotiator.runUnreserve({ id: TID, payload: { transactionId: TID, reservedAt: 1 }, reschedule: async (w) => rescheduled.push(w) }));
    expect(away).toMatchObject({ status: "blocked", reason: "user_absent" });
    expect(rescheduled[0] - Date.now()).toBeGreaterThanOrEqual(50 * MIN);
    await chrome.storage.local.set({ lastPresenceAt: Date.now() });
    const { schedulerPayloads } = await chrome.storage.local.get("schedulerPayloads");
    const ctx = { id: TID, payload: schedulerPayloads[`unreserve:${TID}`].payload, reschedule: async () => {} };
    expect(await tick(negotiator.runUnreserve(ctx))).toMatchObject({ status: "executed" });
    expect(fakeVinted.requests.some((r) => r.method === "GET" && r.path === `/api/v2/transactions/${TID}`)).toBe(true);
    expect(fakeVinted.writes().at(-1)).toMatchObject({ method: "PUT", body: { reserved: false } });
  });

  it("leaves a paid item reserved", async () => {
    const tx = fixture("transaction.json");
    tx.transaction.order = { id: 77 };
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/transactions/*", { json: tx });
    const r = await tick(negotiator.runUnreserve({ id: TID, payload: { transactionId: TID, reservedAt: 1 }, reschedule: async () => {} }));
    expect(r).toEqual({ status: "purchased" });
    expect(fakeVinted.writes()).toEqual([]);
  });
});

describe("offer settings UI", () => {
  const snap = () => ({
    settings: { enabled: true, apiKeySet: true, autoAcceptPct: 90, maxConcessions: 2, roundTo: 1 },
    guard: { breaker: { open: false }, modes: {}, budgets: {}, quietHours: {} }, defaults: { budgets: {}, quietHours: {} },
    approvals: [], audit: { dryRun: [], executed: [] },
    leads: [{ id: "n-1", state: "sent", itemId: "9000001", buyerId: "7", item: { title: "Linen Shirt", price: 12 }, buyer: { login: "b" }, createdAt: Date.now() }],
    facts: { pending: [], labels: {}, common: [], defaults: {} }, inbox: { rows: [] },
  });

  it("Settings saves auto-accept, max concessions and rounding", async () => {
    vi.useRealTimers();
    const m = mountSidebar(snap());
    await m.openTab("settings");
    expect(m.$('[data-neg="autoAcceptPct"]').value).toBe("90");
    expect(m.$('[data-neg="roundTo"]').value).toBe("1");
    m.$('[data-neg="maxConcessions"]').value = "4";
    await m.click('[data-action="save-negotiation"]');
    expect(m.sent.find((x) => x.type === "SAVE_SETTINGS")).toEqual({ type: "SAVE_SETTINGS", settings: { autoAcceptPct: 90, maxConcessions: 4, roundTo: 1 } });
  });

  it("the item drawer sets per-item limits", async () => {
    vi.useRealTimers();
    const m = mountSidebar(snap(), {
      respond: (msg) => msg.type === "GET_ITEM_FACTS"
        ? { ok: true, item: { title: "Linen Shirt", price: 12 }, facts: [], override: { floorPct: 85 }, defaults: { floorPct: 75, autoAcceptPct: 95 } }
        : { ok: true, override: { floorPct: 85, autoAcceptPct: 98 } },
    });
    await m.openTab("leads");
    await m.click(".lead-row");
    expect(m.$('[data-override="floorPct"]').value).toBe("85");
    expect(m.$('[data-override="autoAcceptPct"]').placeholder).toBe("95");
    m.$('[data-override="autoAcceptPct"]').value = "98";
    await m.click('[data-action="save-item-override"]');
    expect(m.sent.find((x) => x.type === "SET_ITEM_OVERRIDE")).toEqual({ type: "SET_ITEM_OVERRIDE", itemId: "9000001", floorPct: "85", autoAcceptPct: "98" });
  });
});
