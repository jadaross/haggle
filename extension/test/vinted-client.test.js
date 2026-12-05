import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import {
  CSRF_FALLBACK, VintedError, allNotifications, injectedRequest, parseFavourite, pickVintedTab, request, vinted,
} from "../lib/vinted-client.js";
import { fixture } from "./fake-vinted.js";

const noJitter = async () => {};
beforeEach(() => guard.setNotifier(async () => {}));
afterEach(() => vi.useRealTimers());

describe("headers", () => {
  it("core: CSRF fallback, anon id, locale, no gateway headers", async () => {
    chrome._.addTab({}, { anonId: "anon-123" });
    await vinted.me();
    const [req] = fakeVinted.requests;
    expect(req.url).toBe("https://core.vinted.co.uk/api/v2/users/current");
    expect(req.headers).toMatchObject({
      "x-csrf-token": CSRF_FALLBACK,
      "x-anon-id": "anon-123",
      locale: "en-GB",
      accept: "application/json, text/plain, */*",
    });
    expect(req.headers.platform).toBeUndefined();
    expect(req.headers["x-next-app"]).toBeUndefined();
    expect(req.headers["content-type"]).toBeUndefined();
    expect(req.credentials).toBe("include");
  });

  it("gateway: Platform + X-Next-App; trap CSRF overrides the constant; iso-locale meta wins", async () => {
    chrome._.addTab({}, { csrf: "trap-value", locale: "en-GB", lang: "fr" });
    await vinted.notifications();
    const [req] = fakeVinted.requests;
    expect(req.host).toBe("api.vinted.co.uk");
    expect(req.headers).toMatchObject({ "x-csrf-token": "trap-value", platform: "web", "x-next-app": "marketplace-web", locale: "en-GB" });
  });

  it("falls back to <html lang> for Locale", async () => {
    chrome._.addTab({}, { lang: "en-IE" });
    await vinted.me();
    expect(fakeVinted.requests[0].headers.locale).toBe("en-IE");
  });

  it("adds Content-Type and JSON body for writes", async () => {
    chrome._.addTab();
    fakeVinted.on("POST", "api.vinted.co.uk/messaging/main/inquiries", { json: { conversation_id: "c", transaction_id: 1 } });
    await request({ host: "gw", method: "POST", path: "/messaging/main/inquiries", body: { item_ids: [1], receiver_id: 2 } });
    const req = fakeVinted.requests.at(-1);
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toEqual({ item_ids: [1], receiver_id: 2 });
  });
});

describe("401 → refresh → retry", () => {
  it("refreshes once and retries", async () => {
    chrome._.addTab();
    fakeVinted.once("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.status(401));
    fakeVinted.on("POST", "www.vinted.co.uk/web/api/auth/refresh", { json: {} });
    const me = await vinted.me();
    expect(me.user.id).toBe(5000001);
    expect(fakeVinted.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v2/users/current",
      "POST /web/api/auth/refresh",
      "GET /api/v2/users/current",
    ]);
  });

  it("throws auth if still 401 after refresh", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.status(401));
    fakeVinted.on("POST", "www.vinted.co.uk/web/api/auth/refresh", { json: {} });
    await expect(vinted.me()).rejects.toMatchObject({ kind: "auth", status: 401 });
    expect(fakeVinted.requests).toHaveLength(3);
  });
});

describe("error taxonomy", () => {
  const cases = [
    ["forbidden", fakeVintedSpec => fakeVintedSpec.status(403)],
    ["rate_limited", (f) => f.status(429)],
    ["not_found", (f) => f.status(404)],
    ["bad_request", (f) => ({ status: 400, json: { code: 99, message: "bad" } })],
    ["server", (f) => f.status(502)],
    ["challenge", (f) => f.datadome()],
    ["challenge", (f) => f.datadomeHtml200()],
    ["envelope", (f) => f.envelope(104, "Content not found")],
    ["network", () => ({ networkError: true })],
  ];
  it.each(cases)("%s", async (kind, make) => {
    chrome._.addTab();
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/users/*", make(fakeVinted));
    const err = await vinted.user(1).catch((e) => e);
    expect(err).toBeInstanceOf(VintedError);
    expect(err.kind).toBe(kind);
  });

  it("keeps envelope code and message", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/users/*", fakeVinted.envelope(102, "IpBlocked"));
    await expect(vinted.user(1)).rejects.toMatchObject({ kind: "envelope", code: 102, message: "IpBlocked" });
  });

  it("DataDome on a read trips the breaker; nothing else goes out afterwards", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.datadome());
    await expect(vinted.me()).rejects.toMatchObject({ kind: "challenge" });
    expect((await guard.getStatus()).breaker).toMatchObject({ open: true, reason: "datadome_challenge" });
    fakeVinted.reset();
    await expect(vinted.notifications()).rejects.toMatchObject({ reason: "circuit_open" });
    expect(fakeVinted.requests).toHaveLength(0);
  });

  it("404 does not trip the breaker", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/users/*", fakeVinted.status(404));
    await vinted.user(1).catch(() => {});
    expect((await guard.getStatus()).breaker.open).toBe(false);
  });
});

describe("tab selection", () => {
  it("no tab → no_tab, and no request", async () => {
    await expect(vinted.me()).rejects.toMatchObject({ kind: "no_tab" });
    expect(fakeVinted.requests).toHaveLength(0);
  });

  it("skips discarded, frozen and loading tabs", async () => {
    chrome._.addTab({ id: 1, discarded: true });
    chrome._.addTab({ id: 2, status: "loading" });
    chrome._.addTab({ id: 3, frozen: true });
    await expect(pickVintedTab()).rejects.toMatchObject({ kind: "no_tab" });
  });

  it("prefers the most recently focused tab and ignores non-Vinted tabs", async () => {
    chrome._.addTab({ id: 1, lastAccessed: 100 });
    chrome._.addTab({ id: 2, lastAccessed: 300 });
    chrome._.addTab({ id: 3, lastAccessed: 999, url: "https://example.com/" });
    expect((await pickVintedTab()).id).toBe(2);
    await vinted.me();
    expect(chrome._.injections.at(-1).tabId).toBe(2);
  });
});

describe("budgeting", () => {
  it("every read goes through guard.read (one read-log slot per request)", async () => {
    chrome._.addTab();
    await vinted.me();
    await vinted.user(7000001);
    const log = (await chrome.storage.local.get("readLog")).readLog;
    expect(log).toHaveLength(2);
    expect(fakeVinted.requests).toHaveLength(2);
  });

  it("refuses reads past the 10-minute budget", async () => {
    chrome._.addTab();
    const now = Date.now();
    await chrome.storage.local.set({ readLog: Array.from({ length: 30 }, (_, i) => now - i) });
    await expect(vinted.me()).rejects.toMatchObject({ reason: "read_budget" });
    expect(fakeVinted.requests).toHaveLength(0);
  });
});

describe("injected function", () => {
  it("is self-contained (passes the no-outer-references mock)", async () => {
    const tab = chrome._.addTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: injectedRequest,
      args: [{ url: "https://core.vinted.co.uk/api/v2/users/current", method: "GET", gateway: false, refreshUrl: "x", responseType: "json" }, CSRF_FALLBACK],
    });
    expect(result).toMatchObject({ ok: true, status: 200, ddChallenge: false });
    expect(result.data.user.id).toBe(5000001);
  });

  it("returns HTML as text for itemHtml", async () => {
    chrome._.addTab();
    const html = await vinted.itemHtml("9000001");
    expect(html).toContain('"@type":"Product"');
  });
});

describe("notifications (B6, B10)", () => {
  it("only ever calls the inbox-notifications endpoint", async () => {
    chrome._.addTab();
    await allNotifications({ jitter: noJitter });
    const hosts = new Set(fakeVinted.requests.map((r) => r.host + r.path));
    expect([...hosts]).toEqual(["api.vinted.co.uk/inbox-notifications/v1/notifications"]);
  });

  it("pages until an empty page, even when pages are uneven", async () => {
    chrome._.addTab();
    const n = fixture("notifications.json").notifications;
    const pages = { 1: n.slice(0, 2), 2: n.slice(2, 3), 3: n.slice(3), 4: [] };
    fakeVinted.on("GET", "api.vinted.co.uk/inbox-notifications/v1/notifications", (req) => ({
      json: { code: 0, notifications: pages[req.query.page] || [], pagination: { total_pages: 9, total_entries: 47 } },
    }));
    const all = await allNotifications({ jitter: noJitter });
    expect(all).toHaveLength(n.length);
    expect(fakeVinted.requests.map((r) => r.query.page)).toEqual(["1", "2", "3", "4"]);
    expect(fakeVinted.requests.every((r) => r.query.per_page === "50")).toBe(true);
  });

  it("stops at total_pages and hard-stops at 10", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "api.vinted.co.uk/inbox-notifications/v1/notifications", () => ({
      json: { notifications: [{ id: 1 }], pagination: { total_pages: 2 } },
    }));
    await allNotifications({ jitter: noJitter });
    expect(fakeVinted.requests).toHaveLength(2);
    fakeVinted.reset();
    await chrome.storage.local.remove("readLog");
    fakeVinted.on("GET", "api.vinted.co.uk/inbox-notifications/v1/notifications", () => ({
      json: { notifications: [{ id: 1 }], pagination: {} },
    }));
    vi.useFakeTimers({ toFake: ["Date"] });
    const sleep = async (lo) => vi.advanceTimersByTime(10_000); // keep the burst limiter happy
    await allNotifications({ jitter: sleep });
    expect(fakeVinted.requests).toHaveLength(10);
  });

  it("parses both link formats; the notification user_id is the seller", () => {
    const [a, , c] = fixture("notifications.json").notifications;
    expect(parseFavourite(a)).toMatchObject({ notificationId: "n-1001", itemId: "9000001", buyerId: "7000001", titleHint: "Linen Shirt" });
    expect(parseFavourite(c)).toMatchObject({ itemId: "9000002", buyerId: "7000003", titleHint: "Denim Jacket" });
    expect(parseFavourite({ id: 1, subject_id: 5, user_id: 5000001, link: "" })).toMatchObject({ itemId: "5", buyerId: null });
  });
});
