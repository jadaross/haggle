/** H1-03: fact sheet client (lib/facts.js) and sidebar fact UI. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as facts from "../lib/facts.js";
import { peek } from "../lib/bus.js";
import { closeAll, mountSidebar } from "./sidebar-harness.js";

let calls;
let replies;
beforeEach(async () => {
  calls = [];
  replies = {};
  await chrome.storage.sync.set({ api_key: "k-123" });
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).replace("https://haggle-api.onrender.com", "");
    calls.push({ method: init?.method || "GET", path, body: init?.body ? JSON.parse(init.body) : null, key: init?.headers?.["X-API-Key"] });
    const r = replies[`${init?.method || "GET"} ${path}`] ?? { status: 200, json: {} };
    return { ok: r.status < 400, status: r.status, json: async () => r.json };
  });
});
afterEach(() => { vi.unstubAllGlobals(); closeAll(); });

describe("lib/facts.js", () => {
  it("labels cover exactly the backend vocabulary", () => {
    const schema = JSON.parse(readFileSync(new URL("../../docs/schemas/fact_keys.json", import.meta.url), "utf8"));
    expect(Object.keys(facts.FACT_LABELS).sort()).toEqual([...schema.enum].sort());
    for (const k of facts.COMMON_KEYS) expect(schema.enum).toContain(k);
  });

  it("getFacts caches per item", async () => {
    replies["GET /v2/items/9000001/facts"] = { status: 200, json: [{ item_id: "9000001", question_key: "fit", answer: "True to size", source: "seller" }] };
    expect((await facts.getFacts("9000001"))[0].answer).toBe("True to size");
    await facts.getFacts("9000001");
    expect(calls.filter((c) => c.path === "/v2/items/9000001/facts")).toHaveLength(1);
    expect(calls[0].key).toBe("k-123");
    expect(await facts.factsForRequest("9000001")).toEqual([{ question_key: "fit", answer: "True to size" }]);
  });

  it("answering a pending question PUTs, then emits facts.updated and drops the card", async () => {
    replies["GET /v2/facts/pending"] = { status: 200, json: [
      { item_id: "9000001", question_key: "measurements.pit_to_pit_cm", first_asked_at: "2026-12-06T10:00:00Z", ask_count: 3, conversation_ids: ["a", "b", "c"] },
      { item_id: "9000002", question_key: "fit", first_asked_at: "2026-12-06T10:00:00Z", ask_count: 1, conversation_ids: ["d"] },
    ] };
    await facts.refreshPending();
    expect(await facts.getPendingCached()).toHaveLength(2);
    await facts.getFacts("9000001"); // cached
    await facts.saveFact("9000001", "measurements.pit_to_pit_cm", "48cm");

    const put = calls.find((c) => c.method === "PUT");
    expect(put).toMatchObject({ path: "/v2/items/9000001/facts/measurements.pit_to_pit_cm", body: { answer: "48cm" } });
    const ev = await peek("facts.updated");
    expect(ev.map((e) => e.data)).toEqual([{ itemId: "9000001", key: "measurements.pit_to_pit_cm" }]);
    expect((await facts.getPendingCached()).map((p) => p.item_id)).toEqual(["9000002"]);
    await facts.getFacts("9000001"); // cache was dropped → fetched again
    expect(calls.filter((c) => c.path === "/v2/items/9000001/facts")).toHaveLength(2);
  });

  it("a wardrobe-wide answer clears that question for every item", async () => {
    replies["GET /v2/facts/pending"] = { status: 200, json: [
      { item_id: "1", question_key: "postage", ask_count: 1, conversation_ids: ["a"] },
      { item_id: "2", question_key: "postage", ask_count: 2, conversation_ids: ["b", "c"] },
    ] };
    await facts.refreshPending();
    await facts.saveFact("*", "postage", "Within 2 days");
    expect(calls.at(-1)).toMatchObject({ method: "PUT", path: "/v2/items/*/facts/postage" });
    expect(await facts.getPendingCached()).toEqual([]);
  });

  it("rejects unknown keys before calling the backend", async () => {
    await expect(facts.saveFact("1", "made_up", "x")).rejects.toThrow(/unknown fact key/);
    expect(calls).toEqual([]);
  });

  it("extractChanged only sends changed descriptions, at most 5 per run", async () => {
    const detail = (d) => ({ fetchedAt: Date.now(), detail: { name: "T", description: d } });
    const cache = Object.fromEntries([...Array(7)].map((_, i) => [String(100 + i), detail(`desc ${i}`)]));
    cache["200"] = { fetchedAt: Date.now(), detail: { name: "x", description: null } };
    await chrome.storage.local.set({ itemDetailCache: cache });
    expect((await facts.extractChanged()).extracted).toBe(5);
    expect((await facts.extractChanged()).extracted).toBe(2);
    expect((await facts.extractChanged()).extracted).toBe(0);
    cache["100"] = detail("desc changed");
    await chrome.storage.local.set({ itemDetailCache: cache });
    expect((await facts.extractChanged()).extracted).toBe(1);
    const ex = calls.filter((c) => c.path.endsWith("/facts/extract"));
    expect(ex).toHaveLength(8);
    expect(ex.at(-1)).toMatchObject({ path: "/v2/items/100/facts/extract", body: { title: "T", description: "desc changed" } });
  });
});

// ── UI ──

function snap(over = {}) {
  return {
    settings: { enabled: true, apiKeySet: true },
    guard: { breaker: { open: false }, modes: {}, budgets: {}, quietHours: {} },
    defaults: { budgets: {}, quietHours: {} },
    approvals: [], audit: { dryRun: [], executed: [] },
    leads: [{ id: "n-1", state: "sent", itemId: "9000001", buyerId: "7", item: { title: "Linen Shirt", price: 12 }, buyer: { login: "b" }, createdAt: Date.now() }],
    facts: {
      pending: [{ itemId: "9000001", key: "measurements.pit_to_pit_cm", label: "the pit to pit", askCount: 3, buyer: "rubyn99", item: { title: "Elite Eleven sports bra", price: 9 } }],
      labels: facts.FACT_LABELS, common: facts.COMMON_KEYS, defaults: { postage: "Within 2 days" },
    },
    ...over,
  };
}

describe("sidebar fact UI", () => {
  it("shows one card per pending question with the ask count, and Save & reply saves the fact", async () => {
    const m = mountSidebar(snap());
    await m.openTab();
    const card = m.$$(".fact-card");
    expect(card).toHaveLength(1);
    expect(card[0].textContent).toMatch(/rubyn99\s*and 2 others asked about\s*the pit to pit/);
    expect(card[0].textContent).toContain("Elite Eleven sports bra");
    m.type("[data-fact-input]", "48cm");
    await m.click('[data-action="save-fact"]');
    expect(m.sent.find((x) => x.type === "SAVE_FACT")).toEqual({ type: "SAVE_FACT", itemId: "9000001", key: "measurements.pit_to_pit_cm", answer: "48cm" });
  });

  it("an empty answer isn't sent", async () => {
    const m = mountSidebar(snap());
    await m.openTab();
    await m.click('[data-action="save-fact"]');
    expect(m.sent.some((x) => x.type === "SAVE_FACT")).toBe(false);
    expect(m.$(".fact-card .form-msg.error").textContent).toMatch(/Type an answer/);
  });

  it("'use for all my items' saves a wardrobe default", async () => {
    const s = snap();
    s.facts.pending[0] = { ...s.facts.pending[0], key: "postage", label: "postage" };
    const m = mountSidebar(s);
    await m.openTab();
    m.type("[data-fact-input]", "Next day");
    m.$("[data-fact-all]").checked = true;
    await m.click('[data-action="save-fact"]');
    expect(m.sent.find((x) => x.type === "SAVE_FACT")).toMatchObject({ itemId: "*", key: "postage" });
  });

  it("a lead row opens the item drawer with facts and source badges; facts can be edited", async () => {
    const m = mountSidebar(snap(), {
      respond: (msg) => msg.type === "GET_ITEM_FACTS"
        ? { ok: true, item: { title: "Linen Shirt", price: 12 }, facts: [
          { item_id: "9000001", question_key: "fit", answer: "True to size", source: "seller" },
          { item_id: "9000001", question_key: "measurements.length_cm", answer: "approx 70cm", source: "description" },
          { item_id: "*", question_key: "postage", answer: "Within 2 days", source: "seller" },
        ] }
        : { ok: true },
    });
    await m.openTab("leads");
    await m.click(".lead-row");
    expect(m.sent.find((x) => x.type === "GET_ITEM_FACTS")).toEqual({ type: "GET_ITEM_FACTS", itemId: "9000001" });
    const rows = m.$$(".fact-row");
    expect(rows.map((r) => r.querySelector(".badge").textContent)).toEqual(["yours", "from description", "all items"]);
    expect(rows[2].querySelector('[data-action="drawer-delete-fact"]')).toBeNull(); // defaults are edited in Settings
    m.$('[data-drawer-fact="fit"]').value = "Runs small";
    await m.click('[data-action="drawer-save-fact"][data-key="fit"]');
    expect(m.sent.find((x) => x.type === "SAVE_FACT")).toEqual({ type: "SAVE_FACT", itemId: "9000001", key: "fit", answer: "Runs small" });
    await m.click('[data-action="drawer-delete-fact"][data-key="measurements.length_cm"]');
    expect(m.sent.find((x) => x.type === "DELETE_FACT")).toEqual({ type: "DELETE_FACT", itemId: "9000001", key: "measurements.length_cm" });
    await m.click('[data-action="close-drawer"]');
    expect(m.$(".lead-row")).not.toBeNull();
  });

  it("settings saves only changed wardrobe defaults", async () => {
    const m = mountSidebar(snap());
    await m.openTab("settings");
    expect(m.$('[data-default-fact="postage"]').value).toBe("Within 2 days");
    m.$('[data-default-fact="smoke_pet_free"]').value = "Smoke and pet free";
    await m.click('[data-action="save-fact-defaults"]');
    const saves = m.sent.filter((x) => x.type === "SAVE_FACT");
    expect(saves).toEqual([{ type: "SAVE_FACT", itemId: "*", key: "smoke_pet_free", answer: "Smoke and pet free" }]);
  });
});
