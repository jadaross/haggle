/** H1-01: inbox watcher, conversation store, lead linking, bus. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import { deriveState, getConversations, hasOpenOffer, nextInboxDelayMs, pollInbox } from "../lib/conversations.js";
import { peek } from "../lib/bus.js";
import { fixture } from "./fake-vinted.js";

const MIN = 60_000;
const U1 = "aaaaaaaa-0000-4000-8000-000000000001";
const U2 = "aaaaaaaa-0000-4000-8000-000000000002";
const U3 = "aaaaaaaa-0000-4000-8000-000000000003";
let backendCalls;

/** pollInbox under a fast-forwarded fake clock (the read-burst limiter sleeps). */
async function poll(opts = { notify: async () => {} }) {
  let done = false;
  const p = pollInbox(opts).finally(() => { done = true; });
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

const reads = () => fakeVinted.requests.filter((r) => r.method === "GET");
const convReads = () => reads().filter((r) => r.path.startsWith("/messaging/main/conversations/"));
const inboxReads = () => reads().filter((r) => r.path === "/messaging/main/inbox");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  guard.setNotifier(async () => {});
  items._resetInflight();
  chrome._.addTab();
  await chrome.storage.local.set({ meCache: { fetchedAt: Date.now(), user: { id: "5000001", login: "seller_demo" } }, lastPresenceAt: Date.now() });
  await chrome.storage.sync.set({ api_key: "hgl_test", quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  const t = threads();
  fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/conversations/*", (req) => ({ json: t[req.path.split("/").pop()] || { messages: [] } }));
  backendCalls = [];
  vi.stubGlobal("fetch", async (url, init) => {
    backendCalls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ upserted: 1, received: 1, appended: 1 }), { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("poll-inbox", () => {
  it("derives buyer-last / seller-last / offer-pending states with zero writes", async () => {
    const out = await poll();
    const s = await getConversations();
    expect(s[U1]).toMatchObject({ state: "awaiting_seller", buyerId: "7000001", itemIds: ["9000001"], transactionId: "6100001", lastBuyerMsgAt: "2026-12-02T09:01:00Z", lastSellerMsgAt: "2026-12-01T10:05:00Z", origin: "unknown" });
    expect(s[U2]).toMatchObject({ state: "awaiting_buyer", lastMsgId: "m-0201" });
    expect(s[U3]).toMatchObject({ state: "negotiating", openOffer: true });
    expect(out.fetched).toEqual([U1, U3]);
    expect(inboxReads()).toHaveLength(1);
    expect(convReads()).toHaveLength(2);
    expect(fakeVinted.writes()).toEqual([]);
    expect(fakeVinted.requests.some((r) => /mark_as_read/.test(r.path))).toBe(false);
    expect((await peek("conversation.awaiting_seller")).map((e) => e.data.convId)).toEqual([U1, U3]);
  });

  it("one new buyer message → exactly 1 inbox read + 1 conversation read", async () => {
    await poll();
    fakeVinted.reset();
    const inbox = fixture("inbox.json");
    inbox.conversations[0].last_message = { ...inbox.conversations[0].last_message, id: "m-0200", created_at: "2026-12-02T10:00:00Z" };
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: inbox });
    await poll();
    expect(inboxReads()).toHaveLength(1);
    expect(convReads().map((r) => r.path.split("/").pop())).toEqual([U1]);
    expect(fakeVinted.writes()).toEqual([]);
    fakeVinted.reset();
    await poll(); // nothing new
    expect(reads()).toHaveLength(1);
  });

  it("fetches at most 5 threads per run; the rest wait for the next run", async () => {
    const inbox = fixture("inbox.json");
    const one = inbox.conversations[0];
    inbox.conversations = Array.from({ length: 7 }, (_, i) => ({
      ...one, id: `conv-${i}`,
      opposite_users: [{ type: "member", data: { id: 7100000 + i, login_name: `b${i}` } }],
      last_message: { ...one.last_message, id: `last-${i}`, sender_id: String(7100000 + i) },
    }));
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: inbox });
    const a = await poll();
    expect(a.fetched).toEqual(["conv-0", "conv-1", "conv-2", "conv-3", "conv-4"]);
    expect(a.deferred).toBe(2);
    const b = await poll();
    expect(b.fetched).toEqual(["conv-5", "conv-6"]);
  });

  it("links leads: a sent opener becomes replied; a buyer_waiting_reply lead is picked up", async () => {
    await chrome.storage.local.set({
      leads: {
        "n-1001": { id: "n-1001", itemId: "9000001", buyerId: "7000001", state: "sent", dryRun: false, sentAt: Date.parse("2026-12-01T10:04:00Z"), createdAt: 1, history: [] },
        "n-1009": { id: "n-1009", itemId: "9000001", buyerId: "7000002", state: "skipped", reason: "buyer_waiting_reply", createdAt: 2, history: [] },
      },
    });
    await poll();
    const { leads } = await chrome.storage.local.get("leads");
    expect(leads["n-1001"]).toMatchObject({ state: "replied", conversationId: U1 });
    expect(leads["n-1009"]).toMatchObject({ state: "skipped", handoff: "inbox_picked_up", conversationId: U3 });
    const s = await getConversations();
    expect(s[U1]).toMatchObject({ origin: "haggle_lead", leadId: "n-1001" });
    expect(s[U3]).toMatchObject({ origin: "buyer_initiated", leadId: "n-1009" });
  });

  it("syncs conversations and buyer/seller messages (no system messages) to the backend", async () => {
    await poll();
    const up = backendCalls.find((c) => c.url.endsWith("/v2/conversations/upsert"));
    expect(up.body.conversations.map((c) => c.id).sort()).toEqual([U1, U2, U3]);
    expect(up.body.conversations.find((c) => c.id === U1)).toEqual({
      id: U1, itemIds: ["9000001"], buyerId: "7000001", transactionId: "6100001", state: "awaiting_seller",
      lastBuyerMsgAt: "2026-12-02T09:01:00Z", lastSellerMsgAt: "2026-12-01T10:05:00Z", lastMsgId: "m-0104", origin: "unknown", leadId: null,
    });
    const app = backendCalls.find((c) => c.url.endsWith("/v2/messages/append"));
    expect(app.body.messages.every((m) => m.role !== "system")).toBe(true);
    expect(app.body.messages.map((m) => m.id)).toContain("m-0105");
  });

  it("notifies only when replies are in approve mode", async () => {
    const notify = vi.fn(async () => {});
    await poll({ notify });
    expect(notify).not.toHaveBeenCalled();
    await guard.setMode("message.reply", "approve");
    await chrome.storage.local.remove("conversations");
    await poll({ notify });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("does nothing in quiet hours", async () => {
    await chrome.storage.sync.set({ quietHours: { enabled: true, start: "00:00", end: "23:59" } });
    expect(await poll()).toMatchObject({ skipped: "quiet_hours" });
    expect(fakeVinted.requests).toEqual([]);
  });
});

describe("intervals", () => {
  it("4 min ± 30% while active, 15 min ± 30% while away, paused through quiet hours", async () => {
    for (const r of [0, 0.5, 0.999]) {
      const ms = await nextInboxDelayMs(() => r);
      expect(ms).toBeGreaterThanOrEqual(2.8 * MIN);
      expect(ms).toBeLessThanOrEqual(5.2 * MIN);
    }
    await chrome.storage.local.set({ lastPresenceAt: Date.now() - 13 * 3600_000 });
    for (const r of [0, 0.999]) {
      const ms = await nextInboxDelayMs(() => r);
      expect(ms).toBeGreaterThanOrEqual(10.5 * MIN);
      expect(ms).toBeLessThanOrEqual(19.5 * MIN);
    }
    await chrome.storage.sync.set({ quietHours: { enabled: true, start: "00:00", end: "23:59" } });
    expect(await nextInboxDelayMs(() => 0.5)).toBeGreaterThan(20 * MIN);
  });
});

describe("deriveState", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  it("covers every state", () => {
    expect(deriveState({ lastRole: "buyer", lastActivityAt: "2026-12-06T10:00:00Z", now })).toBe("awaiting_seller");
    expect(deriveState({ lastRole: "seller", lastActivityAt: "2026-12-06T10:00:00Z", now })).toBe("awaiting_buyer");
    expect(deriveState({ lastRole: "buyer", openOffer: true, now })).toBe("negotiating");
    expect(deriveState({ statuses: [{ type: "status_reserved" }], now })).toBe("reserved");
    expect(deriveState({ statuses: [{ type: "status_sold" }], openOffer: true, now })).toBe("sold");
    expect(deriveState({ data: { escrow_order_id: 1 }, now })).toBe("sold");
    expect(deriveState({ lastRole: "seller", lastActivityAt: "2026-11-01T10:00:00Z", now })).toBe("dormant");
    expect(deriveState({ now })).toBe("opened");
  });

  it("an accepted or declined buyer offer isn't open", () => {
    const req = (status, current = true) => ({ data: { entity_type: "offer_request_message", entity: { status, current } } });
    expect(hasOpenOffer([req(10)])).toBe(true);
    expect(hasOpenOffer([req(20)])).toBe(false);
    expect(hasOpenOffer([req(30)])).toBe(false);
    expect(hasOpenOffer([req(10, false)])).toBe(false);
  });
});
