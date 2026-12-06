/** H1-04: reply co-pilot (lib/copilot.js): draft loop, staleness, auto-eligibility, composing, sending. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import * as buyers from "../lib/buyers.js";
import * as scheduler from "../lib/scheduler.js";
import * as copilot from "../lib/copilot.js";
import { getConversations, pollInbox } from "../lib/conversations.js";
import { emit, peek } from "../lib/bus.js";
import { fixture } from "./fake-vinted.js";

const U1 = "aaaaaaaa-0000-4000-8000-000000000001";
const U3 = "aaaaaaaa-0000-4000-8000-000000000003";
let backend; // { calls, nextAction: (body) => json }

/** Run with a fast-forwarded fake clock (the read-burst limiter sleeps). */
async function tick(promise) {
  let done = false;
  const p = promise.finally(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return p;
}

function threads() {
  const base = fixture("conversation-new.json");
  const buyerLast = { ...base, messages: base.messages.filter((m) => !/offer/.test(m.message_type)) };
  const offer = structuredClone(base);
  offer.id = U3;
  offer.opposite_users[0].data = { ...offer.opposite_users[0].data, id: 7000002, login_name: "buyer_bravo" };
  offer.messages = offer.messages.filter((m) => m.message_type !== "legacy_reply" || m.sender_id === "5000001");
  offer.messages = offer.messages.map((m) => (m.sender_id === "7000001" ? { ...m, sender_id: "7000002", data: { ...m.data, entity: { ...m.data.entity, user_id: 7000002 } } } : m));
  return { [U1]: buyerLast, [U3]: offer };
}
let t;

const NA = (over = {}) => ({
  intent: "availability", sub_intents: [], action: "reply", reply_text: "Yes, still available!", offer_price: null,
  missing_facts: [], needs_human: false, human_reason: null, confidence: 0.92, reasoning: "simple availability",
  prompt_version: "v1_classify+v1_reply", model: "m", draft_id: "11111111-2222-4333-8444-555555555555", ...over,
});
const naCalls = () => backend.calls.filter((c) => c.url.includes("/next-action"));
const sellerOptionReads = () => fakeVinted.requests.filter((r) => r.path.includes("seller_options"));
const replyWrites = () => fakeVinted.writes().filter((r) => r.path.endsWith("/replies"));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(new Date("2026-12-02T10:00:00Z"));
  scheduler._reset();
  scheduler.register({ name: copilot.REPLY_JOB, run: (ctx) => copilot.runScheduledReply(ctx) });
  guard.setNotifier(async () => {});
  items._resetInflight();
  buyers._resetInflight();
  chrome._.addTab();
  await chrome.storage.local.set({ meCache: { fetchedAt: Date.now(), user: { id: "5000001", login: "seller_demo" } }, lastPresenceAt: Date.now() });
  await chrome.storage.sync.set({ api_key: "hgl_test", globalFloorPct: 80, quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  t = threads();
  fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/conversations/*", (req) => ({ json: t[req.path.split("/").pop()] || { messages: [] } }));
  fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { reply: { id: "m-0300" } } });
  backend = { calls: [], nextAction: () => NA() };
  vi.stubGlobal("fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    backend.calls.push({ url: String(url), method: init?.method || "GET", body });
    let json = { upserted: 1, received: 1, appended: 1 };
    if (String(url).includes("/next-action")) json = backend.nextAction(body);
    else if (String(url).includes("/facts")) json = [];
    return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
  });
  await tick(pollInbox({ notify: async () => {} })); // U1 awaiting_seller (text), U3 negotiating (open offer)
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("auto-eligibility", () => {
  const ok = { replyText: "Hi", needsHuman: false, confidence: 0.9, action: "reply", intent: "availability", missingFacts: [] };
  const table = [
    ["eligible", {}, "auto", true, null],
    ["approve mode", {}, "approve", false, "mode_approve"],
    ["dry run (would auto)", {}, "dry_run", false, "mode_dry_run"],
    ["needs a human", { needsHuman: true }, "auto", false, "needs_human"],
    ["confidence 0.79", { confidence: 0.79 }, "auto", false, "low_confidence"],
    ["confidence 0.8", { confidence: 0.8 }, "auto", true, null],
    ["no confidence", { confidence: null }, "auto", false, "low_confidence"],
    ["offer action", { action: "counter_offer" }, "auto", false, "action_not_allowed"],
    ["reserve", { action: "reserve", intent: "ready_to_buy" }, "auto", false, "action_not_allowed"],
    ["haggle reply", { intent: "haggle" }, "auto", false, "intent_not_allowed"],
    ["ready to buy reply", { intent: "ready_to_buy" }, "auto", false, "intent_not_allowed"],
    ["other", { intent: "other" }, "auto", false, "intent_not_allowed"],
    ["question with facts", { intent: "question" }, "auto", true, null],
    ["question missing facts", { intent: "question", missingFacts: ["fit"] }, "auto", false, "missing_facts"],
    ["logistics", { intent: "logistics" }, "auto", true, null],
    ["smalltalk", { intent: "smalltalk" }, "auto", true, null],
    ["empty text", { replyText: "" }, "auto", false, "no_text"],
  ];
  it.each(table)("%s", (_name, over, mode, auto, reason) => {
    const r = copilot.autoEligibility({ ...ok, ...over }, mode);
    expect(r.auto).toBe(auto);
    expect(r.reason).toBe(reason);
    if (mode === "dry_run") expect(r.wouldAuto).toBe(true);
  });
});

describe("draft loop", () => {
  it("event → next-action call → draft stored (no offer bounds read for non-price talk)", async () => {
    await guard.setMode("message.reply", "approve");
    await tick(copilot.processEvents());
    expect(await peek("conversation.awaiting_seller")).toEqual([]);
    const call = naCalls().find((c) => c.url.includes(U1));
    expect(call.body).toMatchObject({
      item: { id: "9000001", title: "Linen Shirt" }, buyer: { id: "7000001" },
      seller: { floor_pct: 80, auto_accept_pct: 95, max_concessions: 3, round_to: 0.5 },
      transaction_id: "6100001", open_offer: null, offer_bounds: null, facts: [],
    });
    expect(call.body.messages.at(-1)).toMatchObject({ id: "m-0104", role: "buyer" });
    const d = await copilot.getDraft(U1);
    expect(d).toMatchObject({ state: "ready", basedOnMsgId: "m-0104", action: "reply", replyText: "Yes, still available!", listPrice: 12, floorPrice: 9.6 });
    expect(replyWrites()).toEqual([]);
  });

  it("price talk: reads Vinted's offer range once and sends the open offer", async () => {
    await guard.setMode("message.reply", "approve");
    await guard.setMode("offer.respond", "approve");
    backend.nextAction = (b) => (b.open_offer ? NA({ intent: "haggle", action: "counter_offer", offer_price: 11, reply_text: "Could do £11?" }) : NA());
    await tick(copilot.processEvents());
    const call = naCalls().find((c) => c.url.includes(U3));
    expect(call.body.open_offer).toEqual({ direction: "buyer", price: 10, offer_request_id: "880001" });
    expect(call.body.offer_bounds).toEqual({ min_price: 7.2, max_price: 12 });
    expect(sellerOptionReads()).toHaveLength(1);
    expect(await copilot.getDraft(U3)).toMatchObject({ state: "ready", action: "counter_offer", offerPrice: 11, minPrice: 9.6, maxPrice: 12 });
  });

  it("an unchanged buyer message isn't redrafted; mode off drafts nothing", async () => {
    await tick(copilot.processEvents());
    const n = naCalls().length;
    await emit("conversation.awaiting_seller", { convId: U1 });
    await tick(copilot.processEvents());
    expect(naCalls()).toHaveLength(n);

    await chrome.storage.local.remove(copilot.DRAFTS_KEY);
    await guard.setMode("message.reply", "off");
    await emit("conversation.awaiting_seller", { convId: U1 });
    await tick(copilot.processEvents());
    expect(naCalls()).toHaveLength(n);
    expect(await copilot.getDraft(U1)).toBeNull();
  });

  it("facts.updated redrafts conversations waiting on that fact", async () => {
    await guard.setMode("message.reply", "approve");
    backend.nextAction = () => NA({ intent: "question", action: "ask_seller", reply_text: "", needs_human: true, human_reason: "missing facts", missing_facts: ["measurements.pit_to_pit_cm"] });
    await tick(copilot.processEvents());
    expect((await copilot.getDraft(U1)).state).toBe("needs_you");
    backend.nextAction = () => NA({ intent: "question", reply_text: "It's 48cm pit to pit" });
    const before = naCalls().length;
    await emit("facts.updated", { itemId: "9000001", key: "fit" }); // a different fact on a waiting item still re-runs ask_seller
    await emit("facts.updated", { itemId: "1234", key: "measurements.pit_to_pit_cm" }); // other item: ignored
    await tick(copilot.processEvents());
    expect(naCalls().length).toBeGreaterThan(before);
    expect(await copilot.getDraft(U1)).toMatchObject({ state: "ready", replyText: "It's 48cm pit to pit" });
  });
});

describe("staleness", () => {
  beforeEach(async () => {
    await guard.setMode("message.reply", "approve");
    await tick(copilot.processEvents());
  });

  it("a newer buyer message before sending discards and regenerates", async () => {
    t[U1].messages.push({ ...t[U1].messages.at(-1), id: "m-0110", data: { ...t[U1].messages.at(-1).data, entity: { id: 110, user_id: 7000001, body: "hello?" } } });
    const r = await tick(copilot.sendDraft(U1, { approved: true }));
    expect(r).toEqual({ ok: false, error: "new_buyer_message" });
    expect(replyWrites()).toEqual([]);
    expect((await copilot.getDraft(U1)).state).toBe("stale");
    expect((await peek("conversation.awaiting_seller")).map((e) => e.data)).toEqual([{ convId: U1, force: true }]);
    await tick(copilot.processEvents());
    expect(await copilot.getDraft(U1)).toMatchObject({ state: "ready", basedOnMsgId: "m-0110" });
  });

  it("a reply you sent yourself on Vinted discards the draft (at send time)", async () => {
    t[U1].messages.push({ ...t[U1].messages[1], id: "m-0111" }); // seller's own reply
    const r = await tick(copilot.sendDraft(U1, { approved: true }));
    expect(r.error).toBe("you_replied");
    expect(replyWrites()).toEqual([]);
    expect(await copilot.getDraft(U1)).toMatchObject({ state: "discarded", reason: "you_replied" });
  });

  it("a reply you sent yourself discards the draft (seen by the inbox watcher)", async () => {
    const inbox = fixture("inbox.json");
    const c = inbox.conversations.find((x) => String(x.id) === U1);
    c.last_message = { ...c.last_message, id: "m-0112", sender_id: "5000001", created_at: "2026-12-02T09:30:00Z" };
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: inbox });
    await tick(pollInbox({ notify: async () => {} }));
    expect((await getConversations())[U1].lastRole).toBe("seller");
    const out = await tick(copilot.processEvents());
    expect(out.discarded).toContain(U1);
    expect((await copilot.getDraft(U1)).state).toBe("discarded");
  });
});

describe("sending", () => {
  it("auto: an eligible draft is scheduled after a human delay; typing on Vinted cancels it", async () => {
    await guard.setMode("message.reply", "auto");
    await tick(copilot.processEvents());
    const d = await copilot.getDraft(U1);
    expect(d.state).toBe("scheduled");
    expect(d.sendAt - Date.now()).toBeGreaterThanOrEqual(60_000);
    expect(d.sendAt - Date.now()).toBeLessThanOrEqual(6 * 60_000);
    expect(chrome._.alarms.has(`reply:${U1}`)).toBe(true);
    expect(await copilot.userComposing(U1)).toEqual({ ok: true, cancelled: true });
    expect(chrome._.alarms.has(`reply:${U1}`)).toBe(false);
    expect(await copilot.getDraft(U1)).toMatchObject({ state: "ready", reason: "composing" });
    expect(replyWrites()).toEqual([]);
  });

  it("auto: a draft that isn't eligible waits for you", async () => {
    await guard.setMode("message.reply", "auto");
    backend.nextAction = () => NA({ confidence: 0.6 });
    await tick(copilot.processEvents());
    expect(await copilot.getDraft(U1)).toMatchObject({ state: "ready", eligibility: { auto: false, reason: "low_confidence" } });
    expect(chrome._.alarms.has(`reply:${U1}`)).toBe(false);
  });

  it("dry run: the scheduled send logs a 'would have replied' entry and writes nothing", async () => {
    await tick(copilot.processEvents()); // default mode dry_run, eligible → scheduled
    expect((await copilot.getDraft(U1)).state).toBe("scheduled");
    await tick(copilot.runScheduledReply({ id: U1, payload: { convId: U1, basedOnMsgId: "m-0104" }, reschedule: async () => {} }));
    expect(fakeVinted.writes()).toEqual([]);
    const [entry] = await guard.getAuditLog({ status: "dry_run" });
    expect(entry).toMatchObject({ type: "message.reply", key: `reply:${U1}:m-0104`, payload: { text: "Yes, still available!" } });
    expect((await copilot.getDraft(U1)).state).toBe("dry_run");
  });

  it("approved send (edited): one write, state awaiting_buyer, backend append with generated_by haggle", async () => {
    await guard.setMode("message.reply", "approve");
    await tick(copilot.processEvents());
    const r = await tick(copilot.sendDraft(U1, { approved: true, text: "Yes! Still available, posting tomorrow" }));
    expect(r).toEqual({ ok: true });
    expect(replyWrites()).toHaveLength(1);
    expect(replyWrites()[0].body).toMatchObject({ content: "Yes! Still available, posting tomorrow" });
    expect(fakeVinted.requests.some((x) => /mark_as_read/.test(x.path))).toBe(false);
    expect(await copilot.getDraft(U1)).toMatchObject({ state: "sent", edited: true, sentMsgId: "m-0300" });
    expect((await getConversations())[U1]).toMatchObject({ state: "awaiting_buyer", lastRole: "seller", lastMsgId: "m-0300" });
    const append = backend.calls.filter((c) => c.url.endsWith("/v2/messages/append")).at(-1);
    expect(append.body).toMatchObject({
      generated_by: "haggle", edited: true, draft_id: "11111111-2222-4333-8444-555555555555",
      messages: [{ id: "m-0300", conversationId: U1, senderId: "5000001", role: "seller", kind: "text", text: "Yes! Still available, posting tomorrow" }],
    });

    // Never a second reply to the same buyer message, even if the draft is forced back to ready.
    expect((await tick(copilot.sendDraft(U1, { approved: true }))).ok).toBe(false);
    const all = await copilot.getDrafts();
    all[U1].state = "ready";
    await chrome.storage.local.set({ [copilot.DRAFTS_KEY]: all });
    const again = await tick(copilot.sendDraft(U1, { approved: true }));
    expect(again).toEqual({ ok: false, error: "already_sent" });
    expect(replyWrites()).toHaveLength(1);
  });

  it("approve mode: an unapproved send is refused (stays a draft)", async () => {
    await guard.setMode("message.reply", "approve");
    await tick(copilot.processEvents());
    expect(await tick(copilot.sendDraft(U1))).toEqual({ ok: false, error: "needs_approval" });
    expect(replyWrites()).toEqual([]);
  });

  it("Send + offer needs the H1-05 executor, and runs it before the text", async () => {
    await guard.setMode("message.reply", "approve");
    await tick(copilot.processEvents());
    expect(await tick(copilot.sendDraft(U1, { approved: true, offerPrice: 11 }))).toEqual({ ok: false, error: "offers_unavailable" });
    const order = [];
    copilot.setOfferExecutor(async ({ price }) => { order.push(["offer", price, replyWrites().length]); return { ok: true }; });
    expect((await tick(copilot.sendDraft(U1, { approved: true, offerPrice: 11 }))).ok).toBe(true);
    expect(order).toEqual([["offer", 11, 0]]);
    copilot.setOfferExecutor(null);
  });

  it("dismiss closes the draft", async () => {
    await tick(copilot.processEvents());
    expect(await copilot.dismiss(U1)).toEqual({ ok: true });
    expect((await copilot.getDraft(U1)).state).toBe("dismissed");
    expect(chrome._.alarms.has(`reply:${U1}`)).toBe(false);
  });
});
