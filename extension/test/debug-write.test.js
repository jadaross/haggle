import { beforeEach, describe, expect, it } from "vitest";
import * as guard from "../lib/guard.js";
import { debugWrite } from "../lib/debug-write.js";

beforeEach(() => guard.setNotifier(async () => {}));

describe("debugWrite (H0-08)", () => {
  it("is unreachable while debugWrites is off (the default)", async () => {
    chrome._.addTab();
    const res = await debugWrite("sendReply", { conversationId: "u", text: "hi" });
    expect(res).toMatchObject({ ok: false });
    expect(res.error).toMatch(/debugWrites is off/);
    expect(fakeVinted.writes()).toEqual([]);
  });

  it("runs one write when enabled, even in dry_run, using the main API", async () => {
    chrome._.addTab();
    await chrome.storage.sync.set({ debugWrites: true });
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/conversations/*/replies", { json: { id: "m-1" } });
    const res = await debugWrite("sendReply", { conversationId: "u", text: "hi" });
    expect(res).toMatchObject({ ok: true, result: { status: "sent", id: "m-1" } });
    expect(fakeVinted.writes()).toHaveLength(1);
  });

  it("respects the kill switch and the breaker, and trips the breaker on a 403", async () => {
    chrome._.addTab();
    await chrome.storage.sync.set({ debugWrites: true });
    fakeVinted.on("POST", "core.vinted.co.uk/api/v2/transactions/*/offers", fakeVinted.status(403));
    const res = await debugWrite("sendOffer", { transactionId: "61", price: 9 });
    expect(res.error).toMatchObject({ kind: "forbidden", status: 403 });
    expect(fakeVinted.writes()[0].body).toEqual({ offer: { price: "9.00", currency: "GBP" } });
    expect(await guard.automationPaused()).toBe("circuit_open");
    expect(await debugWrite("markRead", { conversationId: "u" })).toEqual({ ok: false, error: "circuit_open" });
    expect(fakeVinted.writes()).toHaveLength(1);
  });

  it("rejects unknown names", async () => {
    await chrome.storage.sync.set({ debugWrites: true });
    expect((await debugWrite("deleteEverything")).error).toMatch(/unknown write/);
  });
});
