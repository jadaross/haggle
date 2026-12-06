/**
 * H0-06: the sidebar renders every tab from a fixture snapshot (no Vinted
 * calls), the safety strip reflects every guard status field, the breaker
 * reset needs an in-sidebar confirm, and the UI can't raise budgets.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BUDGETS, DEFAULT_QUIET_HOURS } from "../lib/guard.js";

const ROOT = new URL("..", import.meta.url).pathname;
const FILES = ["content-script/sidebar-util.js", "content-script/sidebar-css.js", "content-script/sidebar-views.js", "content-script/sidebar.js"];
const NOW = Date.now();
const open = [];

function snapshot(over = {}) {
  const used = Object.fromEntries(Object.entries(DEFAULT_BUDGETS).map(([b, l]) => [b, { hour: 0, day: 0, perHour: l.perHour, perDay: l.perDay }]));
  used.unsolicited = { hour: 1, day: 4, perHour: 3, perDay: 15 };
  return {
    settings: { enabled: true, apiKeySet: true, apiKeyTail: "a1b2", globalFloorPct: 80, persona: "friendly" },
    guard: {
      killSwitch: false,
      breaker: { open: false },
      typeBreakers: {},
      modes: { "message.unsolicited": "dry_run", "message.reply": "approve", "conversation.open": "dry_run", "offer.send": "off", "offer.respond": "dry_run", "price.change": "dry_run", "reservation.set": "dry_run", "conversation.mark_read": "auto" },
      quietHours: DEFAULT_QUIET_HOURS,
      quietHoursActive: false,
      userPresent: true,
      lastPresenceAt: NOW,
      budgets: DEFAULT_BUDGETS,
      budgetsUsed: used,
      budgetsRemaining: {},
      ...over.guard,
    },
    defaults: { budgets: DEFAULT_BUDGETS, quietHours: DEFAULT_QUIET_HOURS },
    approvals: [
      { id: "n-1", kind: "lead", type: "message.unsolicited", title: "Linen Shirt", buyer: "buyer_alpha", price: 12, text: "Hi! Could do £9?", reasoning: "keen buyer", isBelowFloor: true, floorPrice: 9.6 },
    ],
    audit: {
      dryRun: [{ id: "a1", ts: NOW - 60_000, type: "conversation.open+message", summary: "Opener to buyer_bravo about Denim Jacket", payload: { text: "Hey, still available!" }, status: "dry_run" }],
      executed: [{ id: "a2", ts: NOW - 3_600_000, type: "message.unsolicited", summary: "Opener to buyer_c about Scarf", payload: { text: "Hi" }, status: "executed" }],
    },
    leads: [
      { id: "n-1", state: "awaiting_approval", reason: "below_floor", itemId: "9000001", buyerId: "7000001", item: { title: "Linen Shirt", price: 12 }, buyer: { login: "buyer_alpha", feedbackCount: 17 }, createdAt: NOW },
      { id: "n-2", state: "skipped", reason: "you_spoke_last", itemId: "9000002", buyerId: "7000003", item: { title: "Denim Jacket", price: 25.5 }, buyer: { login: "buyer_c", feedbackCount: null }, createdAt: NOW - 1000 },
      { id: "n-3", state: "sent", dryRun: true, itemId: "9000002", buyerId: "7000004", item: { title: "Denim Jacket", price: 25.5 }, buyer: { login: "buyer_d", feedbackCount: 3 }, createdAt: NOW - 2000 },
    ],
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "guard")),
  };
}

function mount(snap = snapshot()) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body></body></html>`, { url: "https://www.vinted.co.uk/", runScripts: "outside-only" });
  const w = dom.window;
  const sent = [];
  const listeners = [];
  let current = snap;
  w.chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        sent.push(msg);
        const res = msg.type === "GET_STATE" ? current : { ok: true };
        Promise.resolve().then(() => cb && cb(res));
      },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  };
  for (const f of FILES) w.eval(readFileSync(ROOT + f, "utf8"));
  open.push(w);
  const shadow = w.document.getElementById("haggle-sidebar-host").shadowRoot;
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const click = async (sel) => {
    const el = shadow.querySelector(sel);
    if (!el) throw new Error(`no element ${sel}`);
    el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await flush(); await flush();
  };
  return { w, shadow, sent, listeners, click, flush, setState: (s) => (current = s) };
}

afterEach(() => { while (open.length) open.pop().close(); });

async function openSidebar(m) {
  await m.flush();
  await m.click('[data-action="toggle-popover"]');
}

describe("sidebar shell", () => {
  it("renders the FAB with the approval count and no Vinted calls", async () => {
    const m = mount();
    await m.flush();
    expect(m.shadow.querySelector(".fab-badge").textContent).toBe("1");
    expect(m.sent.map((x) => x.type)).toEqual(["GET_STATE"]);
  });

  it("renders every tab from a snapshot", async () => {
    const m = mount();
    await openSidebar(m);
    const tabs = [...m.shadow.querySelectorAll("[data-tab]")].map((b) => b.textContent.replace(/\d+/g, "").trim());
    expect(tabs).toEqual(["Today", "Leads", "Inbox", "Pricing", "Settings"]);

    const today = m.shadow.querySelector(".tab-content").textContent;
    expect(today).toContain("Waiting for you");
    expect(today).toContain("Hi! Could do £9?");
    expect(today).toContain("Would have sent (dry run)");
    expect(today).toContain("Hey, still available!");
    expect(today).toContain("Opener to buyer_c about Scarf");
    expect(m.shadow.querySelector(".below-floor-banner").textContent).toContain("£9.60");

    await m.click('[data-tab="leads"]');
    const rows = [...m.shadow.querySelectorAll(".lead-row")];
    expect(rows.map((r) => r.dataset.state)).toEqual(["awaiting_approval", "skipped", "sent"]);
    expect(rows[1].textContent).toContain("Skipped, you spoke last");
    expect(rows[0].textContent).toContain("£12");
    expect(rows[0].textContent).toContain("17 reviews");
    expect(rows[2].textContent).toContain("Dry run");

    await m.click('[data-tab="inbox"]');
    expect(m.shadow.querySelector(".placeholder").textContent).toMatch(/Inbox/);
    await m.click('[data-tab="pricing"]');
    expect(m.shadow.querySelector(".placeholder").textContent).toMatch(/Pricing/);

    await m.click('[data-tab="settings"]');
    const selects = [...m.shadow.querySelectorAll("select[data-mode-type]")];
    expect(selects).toHaveLength(8);
    expect(m.shadow.querySelector('select[data-mode-type="message.reply"]').value).toBe("approve");
    expect(m.shadow.querySelector('[data-quiet="start"]').value).toBe("23:00");
    expect(m.shadow.querySelector('[data-setting="persona"]').value).toBe("friendly");
    expect(m.shadow.querySelector('[data-setting="maxDiscount"]').value).toBe("20");
    expect(m.shadow.querySelectorAll("input[data-budget]")).toHaveLength(12);
  });

  it("the safety strip reflects every guard status field", async () => {
    const m = mount(snapshot({
      guard: {
        killSwitch: true,
        breaker: { open: true, reason: "forbidden_403", until: NOW + 3_600_000, trippedAt: NOW },
        typeBreakers: { "offer.send": { open: true, reason: "rate_limited_429", until: NOW + 600_000 } },
        quietHoursActive: true,
        userPresent: false,
      },
    }));
    await openSidebar(m);
    const strip = m.shadow.querySelector(".safety");
    const field = (f) => [...strip.querySelectorAll(`[data-field="${f}"]`)].map((e) => e.textContent).join(" | ");
    expect(field("killSwitch")).toMatch(/kill switch on/i);
    expect(field("breaker")).toMatch(/forbidden_403/);
    expect(strip.querySelector(".banner.danger")).toBeTruthy();
    expect(field("typeBreakers")).toMatch(/Sending offers paused \(rate_limited_429\)/);
    expect(field("quietHours")).toMatch(/23:00–08:00 · now/);
    expect(field("userPresent")).toMatch(/away/);
    expect(field("budgetsUsed")).toMatch(/unsolicited 4\/15/);
    expect(field("modes")).toMatch(/Marking read/);

    const calm = mount();
    await openSidebar(calm);
    const s2 = calm.shadow.querySelector(".safety").textContent;
    expect(s2).toMatch(/kill switch off/i);
    expect(s2).toMatch(/breaker closed/);
    expect(s2).toMatch(/you're active/);
    expect(calm.shadow.querySelector(".banner")).toBeNull();
  });

  it("breaker reset only goes through after the in-sidebar confirm", async () => {
    const m = mount(snapshot({ guard: { breaker: { open: true, reason: "datadome_challenge", until: NOW + 1e6 } } }));
    let nativeConfirm = 0;
    m.w.confirm = () => { nativeConfirm++; return true; };
    await openSidebar(m);
    await m.click('[data-action="ask-reset-breaker"]');
    expect(m.sent.some((x) => x.type === "RESET_BREAKER")).toBe(false);
    expect(m.shadow.querySelector(".confirm").textContent).toMatch(/datadome_challenge/);
    await m.click('[data-action="confirm-no"]');
    expect(m.shadow.querySelector(".confirm")).toBeNull();
    expect(m.sent.some((x) => x.type === "RESET_BREAKER")).toBe(false);
    await m.click('[data-action="ask-reset-breaker"]');
    await m.click('[data-action="confirm-yes"]');
    expect(m.sent.filter((x) => x.type === "RESET_BREAKER")).toHaveLength(1);
    expect(nativeConfirm).toBe(0);
  });

  it("'enable auto' from a dry-run entry asks first and explains the limits", async () => {
    const m = mount();
    await openSidebar(m);
    await m.click('[data-action="ask-enable-auto"]');
    expect(m.shadow.querySelector(".confirm").textContent).toMatch(/3\/hour and 15\/day/);
    expect(m.sent.some((x) => x.type === "SET_MODE")).toBe(false);
    await m.click('[data-action="confirm-yes"]');
    expect(m.sent.find((x) => x.type === "SET_MODE")).toEqual({ type: "SET_MODE", actionType: "message.unsolicited", mode: "auto" });
  });

  it("the limits UI cannot raise budgets above the defaults", async () => {
    const m = mount();
    await openSidebar(m);
    await m.click('[data-tab="settings"]');
    const inp = m.shadow.querySelector('input[data-budget="unsolicited"][data-field="perDay"]');
    expect(inp.max).toBe("15");
    inp.value = "500";
    m.shadow.querySelector('input[data-budget="unsolicited"][data-field="perHour"]').value = "2";
    await m.click('[data-action="save-budgets"]');
    const msg = m.sent.find((x) => x.type === "SET_BUDGETS");
    expect(msg.overrides.unsolicited).toEqual({ perHour: 2, perDay: 15 });
    for (const [b, lim] of Object.entries(msg.overrides)) {
      expect(lim.perHour).toBeLessThanOrEqual(DEFAULT_BUDGETS[b].perHour);
      expect(lim.perDay).toBeLessThanOrEqual(DEFAULT_BUDGETS[b].perDay);
    }
  });

  it("approve sends the edited text; discard sends DISCARD", async () => {
    const m = mount();
    await openSidebar(m);
    await m.click('[data-action="edit"][data-id="n-1"]');
    m.shadow.querySelector('textarea.message-textarea[data-id="n-1"]').value = "Could do £10?";
    await m.click('[data-action="approve"][data-id="n-1"]');
    expect(m.sent.find((x) => x.type === "APPROVE")).toEqual({ type: "APPROVE", id: "n-1", text: "Could do £10?" });
    await m.click('[data-action="discard"][data-id="n-1"]');
    expect(m.sent.find((x) => x.type === "DISCARD")).toEqual({ type: "DISCARD", id: "n-1" });
  });

  it("re-renders on STATE_UPDATED (e.g. the popup's kill switch)", async () => {
    const m = mount();
    await openSidebar(m);
    expect(m.shadow.querySelector(".safety").textContent).toMatch(/kill switch off/i);
    const s = snapshot({ guard: { killSwitch: true } });
    m.listeners.forEach((fn) => fn({ type: "STATE_UPDATED", data: s }));
    expect(m.shadow.querySelector(".safety").textContent).toMatch(/Kill switch on/);
  });

  it("the segmented mode buttons drive the same path as the select (auto still asks)", async () => {
    const m = mount();
    await openSidebar(m);
    await m.click('[data-tab="settings"]');
    await m.click('.seg[data-type="offer.send"][data-mode="approve"]');
    expect(m.sent.find((x) => x.type === "SET_MODE")).toEqual({ type: "SET_MODE", actionType: "offer.send", mode: "approve" });
    await m.click('.seg[data-type="price.change"][data-mode="auto"]');
    expect(m.shadow.querySelector(".confirm")).toBeTruthy();
    expect(m.sent.filter((x) => x.type === "SET_MODE")).toHaveLength(1);
  });

  it("lead filter chips narrow the list client-side", async () => {
    const m = mount();
    await openSidebar(m);
    await m.click('[data-tab="leads"]');
    await m.click('[data-action="lead-filter"][data-filter="skipped"]');
    expect([...m.shadow.querySelectorAll(".lead-row")].map((r) => r.dataset.state)).toEqual(["skipped"]);
    expect(m.sent.filter((x) => x.type !== "GET_STATE")).toEqual([]);
  });

  it("choosing auto in a mode selector asks for confirmation instead of switching", async () => {
    const m = mount();
    await openSidebar(m);
    await m.click('[data-tab="settings"]');
    const sel = m.shadow.querySelector('select[data-mode-type="message.reply"]');
    sel.value = "auto";
    sel.dispatchEvent(new m.w.Event("change", { bubbles: true }));
    await m.flush();
    expect(m.shadow.querySelector(".confirm")).toBeTruthy();
    expect(m.sent.some((x) => x.type === "SET_MODE")).toBe(false);
  });
});
