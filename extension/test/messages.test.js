import { beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import {
  currentOpenOffer,
  _resetUnknownLog, findConversation, getConversation, lastHumanMessage, normaliseConversation,
  normaliseLegacyConversation, normaliseMessage, rememberConversation, toPreviousMessages, whoSpokeLast,
} from "../lib/messages.js";
import { MESSAGING_API_DEFAULT, messagingApi, vintedWrites } from "../lib/vinted-client.js";
import { fixture } from "./fake-vinted.js";
import { check, loadSchema } from "./schema-check.js";

const msgSchema = loadSchema("msg");
const SELLER = "5000001";
const UUID = "aaaaaaaa-0000-4000-8000-000000000001";

beforeEach(() => {
  guard.setNotifier(async () => {});
  items._resetInflight();
  _resetUnknownLog();
});

/** Strip $ref (the mini validator doesn't resolve it) by inlining MsgOffer. */
function msgOk(m) {
  const s = structuredClone(msgSchema);
  s.properties.offer = { anyOf: [s.$defs.MsgOffer, { type: "null" }] };
  return check(s, m);
}

describe("normaliser: main shape (messaging/main/conversations)", () => {
  const conv = normaliseConversation(fixture("conversation-new.json"), { sellerId: SELLER });

  it("reads ids, buyer and transaction", () => {
    expect(conv).toMatchObject({ id: UUID, transactionId: "6100001", buyerId: "7000001", buyerLogin: "buyer_alpha", itemIds: ["9000001"] });
  });

  it("classifies every message type and role", () => {
    expect(conv.messages.map((m) => [m.id, m.role, m.kind, m.text])).toEqual([
      ["m-0100", "system", "system", "Conversation started"],
      ["m-0101", "seller", "text", "Hi! Still available if you're interested"],
      ["m-0102", "seller", "offer", ""],
      ["m-0103", "buyer", "text", "Would you do 10?"],
      ["m-0104", "buyer", "text", "[photo]"],
      ["m-0105", "buyer", "offer", ""],
    ]);
    expect(conv.messages[2].offer).toEqual({ price: 11, currency: "GBP", originalPrice: 12, current: false });
    expect(conv.messages[5].offer).toEqual({ price: 10, currency: "GBP", originalPrice: 12, offerRequestId: "880001", status: 10, current: true });
    expect(currentOpenOffer(conv.messages)).toEqual({ direction: "buyer", price: 10, offerRequestId: "880001", messageId: "m-0105" });
    expect(currentOpenOffer(conv.messages.slice(0, 5))).toBeNull(); // the seller's £11 offer is no longer current
    expect(conv.messages[3]).toMatchObject({ senderId: "7000001", conversationId: UUID, createdAt: "2026-12-02T09:00:00Z" });
    for (const m of conv.messages) expect(msgOk(m)).toEqual([]);
  });

  it("whoSpokeLast / lastHumanMessage skip system messages", () => {
    expect(whoSpokeLast(conv.messages)).toBe("buyer");
    const withStatus = [...conv.messages.slice(0, 2), conv.messages[0]];
    expect(whoSpokeLast(withStatus)).toBe("seller");
    expect(lastHumanMessage([conv.messages[0]])).toBeNull();
    expect(whoSpokeLast([])).toBeNull();
  });

  it("unknown types become kind other, logged once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const raw = { id: "x", sender_id: "7000001", created_at: "t", message_type: "shiny_new", data: { entity_type: "shiny", entity: {} } };
    const ctx = { conversationId: UUID, sellerId: SELLER, buyerId: "7000001" };
    expect(normaliseMessage(raw, ctx)).toMatchObject({ kind: "other", role: "system" });
    normaliseMessage(raw, ctx);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("normaliser: legacy v2 shape", () => {
  const conv = normaliseLegacyConversation(fixture("conversation-v2.json"), { sellerId: SELLER });

  it("uses entity.user_id and created_at_ts", () => {
    expect(conv).toMatchObject({ id: "3300002", transactionId: "6100002", buyerId: "7000003", itemIds: ["9000002"] });
    expect(conv.messages.map((m) => [m.role, m.kind, m.text, m.createdAt])).toEqual([
      ["buyer", "text", "Hi, is this still available?", "2026-11-30T10:00:00+00:00"],
      ["seller", "text", "Yes it is!", "2026-11-30T10:10:00+00:00"],
      ["seller", "offer", "", "2026-11-30T10:11:00+00:00"],
      ["system", "system", "Item reserved", "2026-11-30T11:00:00+00:00"],
      ["seller", "text", "Let me know!", "2026-12-01T18:00:00+00:00"],
    ]);
    expect(conv.messages[2].offer).toEqual({ price: 22, currency: "GBP", originalPrice: 25.5 });
    for (const m of conv.messages) expect(msgOk(m)).toEqual([]);
  });

  it("B3: the old role check called every message 'seller'; the normaliser finds the buyer", () => {
    const raw = fixture("conversation-v2.json").conversation.messages;
    // The pre-H0-04 logic, verbatim in effect: m.user_id doesn't exist on these messages.
    const oldRoles = raw.map((m) => (String(m.user_id) === "7000003" ? "buyer" : "seller"));
    expect(oldRoles.every((r) => r === "seller")).toBe(true);
    expect(conv.messages[0].role).toBe("buyer");
    // And "who spoke last" is driven by real senders now.
    expect(whoSpokeLast(conv.messages)).toBe("seller");
    expect(whoSpokeLast(conv.messages.slice(0, 1))).toBe("buyer");
  });

  it("toPreviousMessages keeps human messages in the v1 shape", () => {
    expect(toPreviousMessages(conv.messages)[0]).toEqual({ role: "buyer", text: "Hi, is this still available?", sent_at: "2026-11-30T10:00:00+00:00" });
    expect(toPreviousMessages(conv.messages).some((m) => m.role === "system")).toBe(false);
  });
});

describe("getConversation", () => {
  it("defaults to the gateway (main) for UUIDs; 'legacy' uses core", async () => {
    chrome._.addTab();
    expect(MESSAGING_API_DEFAULT).toBe("main");
    expect(await messagingApi()).toBe("main");
    await chrome.storage.sync.set({ messagingApi: "legacy" });
    await getConversation(UUID);
    expect(fakeVinted.requests.at(-1).host).toBe("core.vinted.co.uk");
    await chrome.storage.sync.set({ messagingApi: "main" });
    const conv = await getConversation(UUID);
    expect(fakeVinted.requests.at(-1).url).toBe(`https://api.vinted.co.uk/messaging/main/conversations/${UUID}`);
    expect(whoSpokeLast(conv.messages)).toBe("buyer");
    await getConversation("3300002"); // numeric ids always go legacy
    expect(fakeVinted.requests.at(-1).path).toBe("/api/v2/conversations/3300002");
  });
});

describe("findConversation (B4: read-only)", () => {
  it("finds a thread by buyer + item in the inbox, caches it, and never writes", async () => {
    chrome._.addTab();
    expect(await findConversation({ itemId: "9000002", buyerId: "7000003" })).toBe("aaaaaaaa-0000-4000-8000-000000000002");
    const before = fakeVinted.requests.length;
    expect(await findConversation({ itemId: "9000002", buyerId: "7000003" })).toBe("aaaaaaaa-0000-4000-8000-000000000002");
    expect(fakeVinted.requests.length).toBe(before); // cached
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("returns null after at most 3 inbox pages", async () => {
    chrome._.addTab();
    let n = 0;
    fakeVinted.on("GET", "api.vinted.co.uk/messaging/main/inbox", () => ({
      json: { conversations: [], pagination: { has_next: true, next_cursor: `c${++n}` } },
    }));
    expect(await findConversation({ itemId: "9000001", buyerId: "7999999" })).toBeNull();
    const reqs = fakeVinted.requests.filter((r) => r.path === "/messaging/main/inbox");
    expect(reqs.map((r) => r.query.next_cursor)).toEqual([undefined, "c1", "c2"]);
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("rememberConversation feeds the cache", async () => {
    await rememberConversation({ itemId: "1", buyerId: "2" }, "conv-x");
    expect(await findConversation({ itemId: "1", buyerId: "2" })).toBe("conv-x");
  });
});

describe("write wrappers: both messagingApi paths", () => {
  it("main: inquiries + replies + mark_as_read on the gateway", async () => {
    chrome._.addTab();
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: "uuid-new", transaction_id: 6200001 } });
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { id: "m-9", read_after_write_token: "raw" } });
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/mark_as_read", { json: {} });
    expect(await vintedWrites.openInquiry({ itemId: "9000001", buyerId: "7000001" }, { api: "main" })).toEqual({ conversationId: "uuid-new", transactionId: "6200001" });
    expect(await vintedWrites.sendReply({ conversationId: "uuid-new", text: "Hi" }, { api: "main" })).toEqual({ status: "sent", id: "m-9", readAfterWriteToken: "raw" });
    expect(await vintedWrites.markRead("uuid-new", { api: "main" })).toEqual({ status: "ok" });
    const [inq, rep, read] = fakeVinted.writes();
    expect(inq.body).toEqual({ item_ids: ["9000001"], receiver_id: "7000001" });
    expect(inq.headers).toMatchObject({ platform: "web", "x-next-app": "marketplace-web", "content-type": "application/json" });
    expect(rep.body).toEqual({ content: "Hi", photo_temp_uuids: [], is_personal_data_sharing_check_skipped: false });
    expect(read.path).toBe("/messaging/main/conversations/uuid-new/mark_as_read");
  });

  it("legacy (opt-in): core conversations + replies", async () => {
    await chrome.storage.sync.set({ messagingApi: "legacy" });
    chrome._.addTab();
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/conversations", { json: { code: 0, conversation: { id: 3300009, transaction: { id: 6100009 } } } });
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/conversations/*/replies", { json: { code: 0, reply: { id: 55 } } });
    expect(await vintedWrites.openInquiry({ itemId: "9000001", buyerId: "7000001" })).toEqual({ conversationId: "3300009", transactionId: "6100009" });
    expect(await vintedWrites.sendReply({ conversationId: "3300009", text: "Hi" })).toMatchObject({ status: "sent", id: "55" });
    expect(await vintedWrites.markRead("3300009")).toEqual({ status: "unsupported" });
    const [open, rep] = fakeVinted.writes();
    expect(open.body).toEqual({ initiator: "seller_enters_notification", item_id: "9000001", opposite_user_id: "7000001" });
    expect(rep.body).toEqual({ reply: { body: "Hi", photo_temp_uuids: null, is_personal_data_sharing_check_skipped: false } });
    expect(fakeVinted.writes()).toHaveLength(2);
  });

  it("personal-data refusal → needs_human, never a retry with the check skipped", async () => {
    chrome._.addTab();
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", {
      status: 422, json: { code: 99, message: "Personal data sharing detected" },
    });
    expect(await vintedWrites.sendReply({ conversationId: "u", text: "call me 07700 900000" }, { api: "main" })).toEqual({ status: "needs_human", reason: "personal_data_sharing" });
    expect(fakeVinted.writes()).toHaveLength(1);
  });

  it("writes run inside guard.run like everything else", async () => {
    chrome._.addTab();
    await chrome.storage.sync.set({ guardModes: { "message.reply": "dry_run" } });
    const res = await guard.run({
      type: "message.reply", key: "t1", summary: "test", payload: {},
      execute: () => vintedWrites.sendReply({ conversationId: "u", text: "x" }, { api: "main" }),
    });
    expect(res.status).toBe("dry_run");
    expect(fakeVinted.writes()).toEqual([]);
  });
});
