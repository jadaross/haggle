/** H1-06: favourite follow-up ladder, multi-favourite bundling, touch caps, cross-sell. Fake clock + fixtures. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import * as buyers from "../lib/buyers.js";
import * as scheduler from "../lib/scheduler.js";
import * as leads from "../lib/leads.js";
import * as ladder from "../lib/ladder.js";
import { pollInbox } from "../lib/conversations.js";
import { recordTouch, touchCapReason } from "../lib/touches.js";
import { fixture } from "./fake-vinted.js";
import { closeAll, mountSidebar } from "./sidebar-harness.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const START = new Date("2026-12-07T12:00:00Z").getTime();
const CONV = "uuid-100";
const OPENER = "Hey! Still available if you're interested.";
const NOTE = "Sent you a little discount if you're still keen 🙂";
let backend;

async function tick(promise) {
  let done = false;
  const p = Promise.resolve(promise).finally(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return p;
}

const writes = () => fakeVinted.writes().map((r) => `${r.method} ${r.path.replace(/^\/api\/v2/, "")}`);
const drafts = () => backend.calls.filter((c) => c.url.endsWith("/v2/leads/draft")).map((c) => c.body);
const iso = (ms) => new Date(ms).toISOString();
const here = () => chrome.storage.local.set({ lastPresenceAt: Date.now() });

/** Favourite notifications: [notificationId, itemId, buyerId, minutes after START]. */
function favourites(list) {
  const base = fixture("notifications.json");
  const tpl = base.notifications.find((n) => n.entry_type === 20);
  const notifications = list.map(([id, item, buyer, min]) => ({
    ...tpl, id, link: `/items/${item}/want_it/new?offering_id=${buyer}`, subject_id: Number(item), updated_at: iso(START + min * MIN),
  }));
  fakeVinted.on("GET", "api.vinted.co.uk/inbox-notifications/v1/notifications", (req) =>
    ({ json: { ...base, notifications: Number(req.query.page || 1) > 1 ? [] : notifications } }));
}

/** The thread after the opener: our message, plus any `extra` messages. */
function thread(extra = [], sentAt = START + 3 * MIN) {
  return {
    id: CONV, allow_reply: true,
    data: { transaction_id: 6100100, items: [{ inventory_item_id: 9000001 }] },
    opposite_users: [{ type: "member", data: { id: 7000001, login_name: "buyer_alpha" } }],
    messages: [
      { id: "m-9", conversation_id: CONV, created_at: iso(sentAt), sender_id: "5000001", message_type: "legacy_reply",
        data: { entity_type: "message", created_at_ts: iso(sentAt), entity: { id: 1, user_id: 5000001, body: OPENER } } },
      ...extra,
    ],
  };
}
const buyerMsg = (id, at, body) => ({
  id, conversation_id: CONV, created_at: iso(at), sender_id: "7000001", message_type: "legacy_reply",
  data: { entity_type: "message", created_at_ts: iso(at), entity: { id: 2, user_id: 7000001, body } },
});

function wardrobe(patch = {}) {
  const w = structuredClone(fixture("wardrobe.json"));
  for (const it of w.items) Object.assign(it, patch[it.id] || {});
  fakeVinted.on("GET", "core.vinted.co.uk/api/v2/wardrobe/*/items", { json: w });
}

/** Poll, then send lead `id` at its alarm time. */
async function openerSent(id = "n-1") {
  await tick(leads.pollLeads());
  const a = chrome._.alarms.get(`send:${id}`);
  vi.setSystemTime(Math.max(Date.now(), a.scheduledTime));
  await here();
  return tick(leads.sendLead(id));
}

async function runStep(leadId, step = "offer") {
  const a = chrome._.alarms.get(`ladder:${leadId}:${step}`);
  if (a) vi.setSystemTime(Math.max(Date.now(), a.scheduledTime));
  await here();
  const p = (await chrome.storage.local.get("schedulerPayloads")).schedulerPayloads?.[`ladder:${leadId}:${step}`]?.payload || { leadId, step };
  await tick(ladder.runLadder({ id: `${leadId}:${step}`, payload: p, reschedule: async (w) => scheduler.at(ladder.LADDER_JOB, `${leadId}:${step}`, w, p) }));
  return leads.getLead(leadId);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(START);
  scheduler._reset();
  scheduler.register({ name: leads.SEND_JOB, run: (ctx) => leads.sendLead(ctx.payload.leadId, ctx) });
  scheduler.register({ name: ladder.LADDER_JOB, run: (ctx) => ladder.runLadder(ctx) });
  guard.setNotifier(async () => {});
  items._resetInflight();
  buyers._resetInflight();
  chrome._.addTab();
  await chrome.storage.local.set({ meCache: { fetchedAt: Date.now(), user: { id: "5000001", login: "seller_demo" } }, lastPresenceAt: Date.now() });
  await chrome.storage.sync.set({ enabled: true, api_key: "hgl_test", globalFloorPct: 80, bundleWindowHours: 0, quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  favourites([["n-1", "9000001", "7000001", 0]]);
  fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: { conversations: [], pagination: { next_cursor: null } } });
  fakeVinted.on("GET", `api.vinted.co.uk/messaging/main/conversations/${CONV}`, { json: thread() });
  fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: CONV, transaction_id: 6100100 } });
  fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { id: "m-9" } });
  fakeVinted.on("POST", "core.vinted.co.uk/api/v2/transactions/*/offers", { json: { code: 0, offer: { id: 1 } } });
  backend = { calls: [] };
  vi.stubGlobal("fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    backend.calls.push({ url: String(url), body });
    let json = { upserted: 1, received: 1, appended: 1 };
    if (String(url).endsWith("/v2/leads/draft")) {
      const text = body.variant === "offer_note" ? NOTE : body.variant === "bundle_opener" ? "Hey! Saw you liked a few of mine, I do 10% off 2 or more" : OPENER;
      json = { message_text: text, intended_discount_pct: null, reasoning: "", prompt_version: body.variant || "v2_opening", model: "m" };
    }
    return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
  });
  for (const t of ["message.unsolicited", "offer.send"]) await guard.setMode(t, "auto");
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); closeAll(); });

describe("follow-up offer", () => {
  it("silent buyer → an offer at 36 h ± 2 h at the clamped price, then a short note", async () => {
    const sent = await openerSent();
    expect(sent).toMatchObject({ state: "sent", dryRun: false, conversationId: CONV, favCountAtSend: 6, sentMessageId: "m-9" });
    expect(sent.ladder).toMatchObject({ state: "scheduled", step: "offer", discountPct: 10 });
    const wait = chrome._.alarms.get("ladder:n-1:offer").scheduledTime - sent.sentAt;
    expect(wait).toBeGreaterThanOrEqual(34 * HOUR);
    expect(wait).toBeLessThanOrEqual(38 * HOUR);

    fakeVinted.requests.length = 0;
    const lead = await runStep("n-1");
    // £12 list, 10% off = £10.80 → rounded to 50p = £11 (floor £9.60, Vinted min £7.20).
    expect(lead.ladder).toMatchObject({ state: "offer_sent", price: 11 });
    expect(writes()).toEqual(["POST /transactions/6100100/offers"]);
    expect(fakeVinted.writes()[0].body).toEqual({ offer: { price: "11.00", currency: "GBP" } });
    const audit = (await guard.getAuditLog({ status: "executed" })).at(-1);
    expect(audit).toMatchObject({ type: "offer.send", key: "ladder:n-1:offer" });

    expect(chrome._.alarms.get("ladder:n-1:note").scheduledTime).toBe(lead.ladder.noteAt);
    const note = lead.ladder.noteAt - lead.ladder.offerAt;
    expect(note).toBeGreaterThanOrEqual(35_000);
    expect(note).toBeLessThanOrEqual(60_000);
    const after = await runStep("n-1", "note");
    expect(after.ladder).toMatchObject({ noteSent: true, noteText: NOTE });
    expect(drafts().at(-1)).toMatchObject({ lead_id: "n-1:offer_note", variant: "offer_note", offer_price: 11 });
    expect(fakeVinted.writes().at(-1)).toMatchObject({ path: `/messaging/main/conversations/${CONV}/replies` });
    expect(await touchCapReason("7000001", ["9000001"])).toBe("cap_pair"); // opener + offer: no third touch
  });

  it("the buyer replies at 20 h → the inbox watcher cancels the offer step", async () => {
    await openerSent();
    vi.setSystemTime(START + 20 * HOUR);
    const inbox = structuredClone(fixture("inbox.json"));
    const c = { ...inbox.conversations[0], id: CONV, data: { inventory_items: [{ id: 9000001, title: "Linen Shirt", photos: [] }] } };
    c.last_message = { ...c.last_message, id: "m-2", conversation_id: CONV, created_at: iso(Date.now()), sender_id: "7000001", data: { content: "Is it still there?" } };
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: { conversations: [c], pagination: { next_cursor: null } } });
    fakeVinted.on("GET", `api.vinted.co.uk/messaging/main/conversations/${CONV}`, { json: thread([buyerMsg("m-2", Date.now(), "Is it still there?")]) });
    await tick(pollInbox({ notify: async () => {} }));
    const lead = await leads.getLead("n-1");
    expect(lead.state).toBe("replied");
    expect(lead.ladder).toMatchObject({ state: "cancelled", reason: "conversation_awaiting_seller" });
    expect(chrome._.alarms.get("ladder:n-1:offer")).toBeUndefined();
  });

  it("a message you typed yourself stops it; our own opener (even with a skewed clock) doesn't", async () => {
    const sent = await openerSent();
    const mine = { ...buyerMsg("m-3", sent.sentAt + 2 * HOUR, "x"), sender_id: "5000001" };
    mine.data.entity.user_id = 5000001;
    fakeVinted.on("GET", `api.vinted.co.uk/messaging/main/conversations/${CONV}`, { json: thread([mine], sent.sentAt + 20 * MIN) });
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "cancelled", reason: "you_messaged" });
  });

  it("a reply the inbox hasn't seen yet still stops it (the step re-reads the thread)", async () => {
    await openerSent();
    fakeVinted.on("GET", `api.vinted.co.uk/messaging/main/conversations/${CONV}`, { json: thread([buyerMsg("m-2", START + 30 * HOUR, "maybe")]) });
    fakeVinted.requests.length = 0;
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "cancelled", reason: "buyer_replied" });
    expect(writes()).toEqual([]);
  });

  it("the item is reserved at 30 h → cancelled", async () => {
    await openerSent();
    wardrobe({ 9000001: { is_reserved: true } });
    fakeVinted.requests.length = 0;
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "cancelled", reason: "item_reserved" });
    expect(writes()).toEqual([]);
  });

  it("probably un-favourited (count dropped, no new favourites) → skipped", async () => {
    await openerSent();
    wardrobe({ 9000001: { favourite_count: 5 } });
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "cancelled", reason: "maybe_unfavourited" });
  });

  it("dry run: the opener and the offer are only logged, with the price", async () => {
    for (const t of ["message.unsolicited", "offer.send"]) await guard.setMode(t, "dry_run");
    const sent = await openerSent();
    expect(sent).toMatchObject({ state: "sent", dryRun: true, ladder: { state: "scheduled", dryRun: true } });
    const lead = await runStep("n-1");
    expect(lead.ladder).toMatchObject({ state: "dry_run", price: 11 });
    expect(fakeVinted.writes()).toEqual([]);
    expect((await guard.getAuditLog({ status: "dry_run" })).at(-1).summary).toMatch(/^Follow-up offer £11\.00 \(was £12\.00\)/);
  });

  it("approve mode: waits for the seller, then sends; Skip cancels", async () => {
    await guard.setMode("offer.send", "approve");
    await openerSent();
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "awaiting_approval", price: 11 });
    fakeVinted.requests.length = 0;
    expect(await tick(ladder.approve("n-1"))).toEqual({ ok: true, dryRun: false });
    expect(writes()).toEqual(["POST /transactions/6100100/offers"]);
    expect(await guard.getApprovalQueue()).toEqual([]);
  });

  it("auto only clears floor + 5 points; a lower price waits for the seller", async () => {
    await chrome.storage.sync.set({ favouriteLadder: [{ step: "offer", afterHours: 36, discountPct: 18 }] }); // £9.84 → £10 (83%)
    await openerSent();
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "awaiting_approval", price: 10, reason: "not_auto_eligible" });
  });

  it("the ladder can be turned off", async () => {
    await chrome.storage.sync.set({ favouriteLadder: [] });
    const sent = await openerSent();
    expect(sent.ladder).toBeUndefined();
    expect(chrome._.alarms.get("ladder:n-1:offer")).toBeUndefined();
  });
});

describe("bundling", () => {
  beforeEach(async () => {
    await chrome.storage.sync.set({ bundleWindowHours: 6 });
    wardrobe({ 9000003: { is_reserved: false } });
  });

  it("3 favourites from one buyer in 2 h → 1 bundle lead and 1 message", async () => {
    favourites([["n-1", "9000001", "7000009", 0]]);
    await tick(leads.pollLeads());
    const first = await leads.getLead("n-1");
    expect(chrome._.alarms.get("send:n-1").scheduledTime - first.createdAt).toBeGreaterThanOrEqual(6 * HOUR);

    vi.setSystemTime(START + HOUR);
    favourites([["n-1", "9000001", "7000009", 0], ["n-2", "9000002", "7000009", 60]]);
    await tick(leads.pollLeads());
    vi.setSystemTime(START + 2 * HOUR);
    favourites([["n-1", "9000001", "7000009", 0], ["n-2", "9000002", "7000009", 60], ["n-3", "9000003", "7000009", 120]]);
    await tick(leads.pollLeads());

    expect(await leads.getLead("n-2")).toMatchObject({ state: "skipped", reason: "bundled", bundleId: "n-1" });
    expect(await leads.getLead("n-3")).toMatchObject({ state: "skipped", reason: "bundled", bundleId: "n-1" });
    expect(await leads.getLead("n-1")).toMatchObject({ kind: "bundle", itemIds: ["9000001", "9000002", "9000003"] });
    expect([...chrome._.alarms.keys()].filter((k) => k.startsWith("send:"))).toEqual(["send:n-1"]);

    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: "uuid-200", transaction_id: 6100200 } });
    const a = chrome._.alarms.get("send:n-1");
    vi.setSystemTime(a.scheduledTime);
    await here();
    const lead = await tick(leads.sendLead("n-1"));
    expect(lead).toMatchObject({ state: "sent", kind: "bundle", itemId: "9000002", itemIds: ["9000002", "9000001", "9000003"] });
    expect(writes()).toEqual(["POST /messaging/main/inquiries", "POST /messaging/main/conversations/uuid-200/replies"]);
    expect(fakeVinted.writes()[0].body).toEqual({ item_ids: ["9000002"], receiver_id: "7000009" }); // the dearest item
    const d = drafts();
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ variant: "bundle_opener", item: { id: "9000002" }, seller: { bundle_tiers: [{ min_items: 2, discount_pct: 10 }, { min_items: 3, discount_pct: 15 }] } });
    expect(d[0].items.map((i) => i.id)).toEqual(["9000002", "9000001", "9000003"]);

    // Bundle tiers are on: the discount happens at checkout, so no follow-up offer.
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/conversations/uuid-200", { json: { ...thread(), id: "uuid-200" } });
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "cancelled", reason: "bundle_tier_active" });
  });

  it("a bundle whose items sold down to one sends a normal opener", async () => {
    favourites([["n-1", "9000001", "7000009", 0], ["n-2", "9000002", "7000009", 30]]);
    await tick(leads.pollLeads());
    wardrobe({ 9000002: { is_closed: true } });
    vi.setSystemTime(chrome._.alarms.get("send:n-1").scheduledTime);
    await here();
    const lead = await tick(leads.sendLead("n-1"));
    expect(lead).toMatchObject({ state: "sent", kind: "single", itemId: "9000001" });
    expect(drafts()[0].variant).toBeUndefined();
  });

  it("favourites from different buyers are not bundled", async () => {
    favourites([["n-1", "9000001", "7000001", 0], ["n-2", "9000002", "7000002", 30]]);
    await tick(leads.pollLeads());
    expect((await leads.getLead("n-2")).state).toBe("enriched");
    expect((await leads.getLead("n-1")).kind).toBeUndefined();
  });
});

describe("caps", () => {
  it("a 3rd touch on the same buyer + item is blocked with a reason", async () => {
    await recordTouch({ buyerId: "7000001", itemIds: ["9000001"], kind: "opener", ts: START - 40 * 24 * HOUR });
    await recordTouch({ buyerId: "7000001", itemIds: ["9000001"], kind: "ladder_offer", ts: START - 38 * 24 * HOUR });
    expect(await openerSent()).toMatchObject({ state: "skipped", reason: "cap_pair" });
    expect(fakeVinted.writes()).toEqual([]);
    expect(drafts()).toEqual([]);
  });

  it("at most 3 touches per buyer in 7 days, across items", async () => {
    for (const [i, d] of [["9000002", 1], ["9000003", 2], ["9000004", 3]]) {
      await recordTouch({ buyerId: "7000001", itemIds: [i], kind: "opener", ts: START - d * 24 * HOUR });
    }
    expect(await openerSent()).toMatchObject({ state: "skipped", reason: "cap_buyer_7d" });
    vi.setSystemTime(START + 6 * 24 * HOUR); // the oldest drops out of the 7 days
    expect(await touchCapReason("7000001", ["9000001"])).toBeNull();
  });

  it("the follow-up offer respects the caps too", async () => {
    await openerSent();
    await recordTouch({ buyerId: "7000001", itemIds: ["9000002"], kind: "opener" });
    await recordTouch({ buyerId: "7000001", itemIds: ["9000003"], kind: "opener" });
    expect((await runStep("n-1")).ladder).toMatchObject({ state: "cancelled", reason: "cap_buyer_7d" });
  });
});

describe("cross-sell", () => {
  const it_ = (id, size, extra = {}) => ({ id, title: `Item ${id}`, price: 10, size, brand: "Other", favouriteCount: 0, ...extra });
  const item = it_("1", "M", { brand: "Acme" });

  it("only same-size active items, same brand first, at most 2", () => {
    const out = leads.pickSuggestions(item, [
      item, it_("2", "M"), it_("3", "S"), it_("4", "m ", { brand: "acme" }), it_("5", "M", { isReserved: true }),
      it_("6", "M", { isClosed: true }), it_("7", "M", { favouriteCount: 9 }), it_("8", "M", { isHidden: true }),
    ]);
    expect(out.map((i) => i.id)).toEqual(["4", "7"]);
    expect(leads.pickSuggestions({ ...item, size: null }, [it_("2", "M")])).toEqual([]);
  });

  it("omitted when the setting is off, sent when it's on", async () => {
    wardrobe({ 9000002: { size: "M" }, 9000003: { size: "M", is_reserved: true } });
    await openerSent();
    expect(drafts()[0].suggestions).toBeUndefined();

    await chrome.storage.sync.set({ crossSell: true });
    favourites([["n-1", "9000001", "7000001", 0], ["n-2", "9000001", "7000002", 5]]);
    await openerSent("n-2");
    expect(drafts().at(-1).suggestions.map((i) => i.id)).toEqual(["9000002"]);
  });
});

describe("sidebar", () => {
  const snap = (over = {}) => ({
    settings: { enabled: true, apiKeySet: true, ladderOffer: { afterHours: 36, discountPct: 10 }, bundleWindowHours: 6, crossSell: false },
    guard: { breaker: { open: false }, modes: {}, budgets: {}, quietHours: {} }, defaults: { budgets: {}, quietHours: {} },
    approvals: [], audit: { dryRun: [], executed: [] }, leads: [], facts: { pending: [], labels: {}, common: [], defaults: {} }, inbox: { rows: [] },
    ...over,
  });

  it("a follow-up offer waiting for you can be sent or skipped", async () => {
    vi.useRealTimers();
    const m = mountSidebar(snap({ approvals: [{ id: "ladder:n-1", kind: "ladder", type: "offer.send", title: "Linen Shirt", buyer: "buyer_alpha", price: 12, offerPrice: 11 }] }));
    await m.flush();
    await m.click('[data-action="toggle-popover"]');
    const card = m.$('[data-approval="ladder:n-1"]');
    expect(card.textContent).toMatch(/didn't answer your opener\. Offer £11/);
    expect(card.querySelector('[data-action="edit"]')).toBeNull();
    await m.click('[data-approval="ladder:n-1"] [data-action="approve"]');
    expect(m.sent.find((x) => x.type === "APPROVE")).toMatchObject({ id: "ladder:n-1" });
  });

  it("Settings saves the follow-up offer, bundle window and cross-sell", async () => {
    vi.useRealTimers();
    const m = mountSidebar(snap());
    await m.openTab("settings");
    m.$('[data-fav="discountPct"]').value = "15";
    m.$('[data-fav="crossSell"]').checked = true;
    await m.click('[data-action="save-favourites"]');
    expect(m.sent.find((x) => x.type === "SAVE_SETTINGS")).toEqual({
      type: "SAVE_SETTINGS",
      settings: { ladderOffer: { enabled: true, afterHours: 36, discountPct: 15 }, bundleWindowHours: 6, crossSell: true },
    });
  });
});
