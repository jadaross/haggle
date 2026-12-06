/** H1-04: Inbox tab (list, drawer, edit-and-send, slider bounds, keys) and composer detection. */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { closeAll, mountSidebar } from "./sidebar-harness.js";

const C1 = "aaaaaaaa-0000-4000-8000-000000000001";
const C2 = "aaaaaaaa-0000-4000-8000-000000000002";
afterEach(closeAll);

const draft = (over = {}) => ({
  state: "ready", action: "reply", intent: "availability", replyText: "Yes, still available!", offerPrice: null,
  needsHuman: false, humanReason: null, missingFacts: [], confidence: 0.9, ...over,
});

function snap() {
  return {
    settings: { enabled: true, apiKeySet: true },
    guard: { breaker: { open: false }, modes: {}, budgets: {}, quietHours: {} },
    defaults: { budgets: {}, quietHours: {} },
    approvals: [], audit: { dryRun: [], executed: [] }, leads: [],
    facts: { pending: [], labels: { fit: "how it fits" }, common: [], defaults: {} },
    inbox: { rows: [
      { convId: C1, buyer: "anna", itemId: "9000001", state: "awaiting_seller", lastBuyerText: "Still available?", lastBuyerMsgAt: "2026-12-02T08:00:00Z", item: { title: "Linen Shirt", price: 12 }, draft: draft() },
      { convId: C2, buyer: "ben", itemId: "9000002", state: "negotiating", lastBuyerText: "Would you do 8?", lastBuyerMsgAt: "2026-12-02T09:00:00Z", item: { title: "Wool Scarf", price: 20 },
        draft: draft({ state: "scheduled", sendAt: Date.now() + 3 * 60_000, intent: "haggle", action: "counter_offer", replyText: "Could do £18?", offerPrice: 18 }) },
    ] },
  };
}

function conv(id) {
  const two = id === C2;
  return {
    ok: true, convId: id, buyer: two ? "ben" : "anna", transactionId: two ? "6100002" : null, itemId: two ? "9000002" : "9000001",
    item: two ? { title: "Wool Scarf", price: 20 } : { title: "Linen Shirt", price: 12 },
    facts: [{ question_key: "fit", answer: "True to size", source: "seller", item_id: "9000001" }],
    messages: [
      { id: "m1", role: "seller", kind: "text", text: "Hi! Still available if you're interested" },
      { id: "m2", role: "buyer", kind: "text", text: two ? "Would you do 8?" : "Still available?" },
      ...(two ? [{ id: "m3", role: "buyer", kind: "offer", text: "", offer: { price: 8 } }] : []),
    ],
    draft: two
      ? { ...draft({ intent: "haggle", action: "counter_offer", replyText: "Could do £18?", offerPrice: 18, missingFacts: ["measurements.length_cm"] }), floorPrice: 16, listPrice: 20, minPrice: 16.5, maxPrice: 20 }
      : { ...draft(), floorPrice: 9.6, listPrice: 12, minPrice: 9.6, maxPrice: 12 },
  };
}

const respond = (msg) => (msg.type === "GET_CONVERSATION" ? conv(msg.convId) : { ok: true });

describe("Inbox tab", () => {
  it("lists waiting conversations with buyer, snippet, intent and draft status", async () => {
    const m = mountSidebar(snap(), { respond });
    await m.openTab("inbox");
    const rows = m.$$(".conv-row");
    expect(rows.map((r) => r.dataset.conv)).toEqual([C1, C2]);
    expect(rows[0].textContent).toContain("Still available?");
    expect(rows[0].textContent).toContain("Draft: Yes, still available!");
    expect(rows[0].textContent).toContain("Draft ready");
    expect(rows[1].querySelector(".intent-chip").textContent).toBe("haggle");
    expect(rows[1].textContent).toMatch(/Sends in \d+ min/);
    expect(m.$(".tab-content").textContent).not.toMatch(/send all/i);
  });

  it("drawer: thread, facts with missing highlighted, edit and send", async () => {
    const m = mountSidebar(snap(), { respond });
    await m.openTab("inbox");
    await m.click(`.conv-row[data-conv="${C1}"]`);
    expect(m.sent.find((x) => x.type === "GET_CONVERSATION")).toEqual({ type: "GET_CONVERSATION", convId: C1 });
    expect(m.$$(".msg").map((x) => x.className)).toEqual(["msg seller", "msg buyer"]);
    expect(m.$("[data-drawer=conv]").textContent).toContain("floor £9.60");
    expect(m.$("[data-offer-slider]")).toBeNull(); // a plain reply has no offer
    expect(m.$('[data-action="send-reply-offer"]')).toBeNull();
    m.type("[data-reply-text]", "Yes! Still here");
    for (const l of m.listeners) l({ type: "STATE_UPDATED", data: snap() }, {}, () => {}); // a background re-render keeps the edit
    await m.flush();
    expect(m.$("[data-reply-text]").value).toBe("Yes! Still here");
    await m.click('[data-action="send-reply"]');
    expect(m.sent.find((x) => x.type === "SEND_REPLY")).toEqual({ type: "SEND_REPLY", convId: C1, text: "Yes! Still here" });
    expect(m.$("[data-drawer=conv]")).toBeNull(); // back to the list after sending
  });

  it("offer drawer: slider bounded to [max(floor, Vinted min), min(list, Vinted max)]; Send + offer passes the price", async () => {
    const m = mountSidebar(snap(), { respond });
    await m.openTab("inbox");
    await m.click(`.conv-row[data-conv="${C2}"]`);
    const slider = m.$("[data-offer-slider]");
    expect([slider.min, slider.max, slider.value]).toEqual(["16.5", "20", "18"]);
    expect(m.$$(".badge.missing").map((b) => b.textContent)).toEqual(["length"]);
    expect(m.$(".msg-offer").textContent).toBe("Offer £8");
    slider.value = "19";
    slider.dispatchEvent(new m.w.Event("input", { bubbles: true }));
    expect(m.$("[data-offer-display]").textContent).toBe("£19");
    expect(m.$('[data-action="send-reply-offer"]').textContent).toBe("Counter + send");
    expect(m.$('[data-action="send-reply"]').textContent).toBe("Send text only");
    await m.click('[data-action="send-reply-offer"]');
    expect(m.sent.find((x) => x.type === "SEND_REPLY")).toEqual({ type: "SEND_REPLY", convId: C2, text: "Could do £18?", withOffer: true, offerPrice: 19 });
  });

  it("offer buttons follow the action: accept a buyer request (no slider), decline, reserve; none once the offer step is done", async () => {
    const make = (over) => (msg) => {
      if (msg.type !== "GET_CONVERSATION") return { ok: true };
      const c = conv(C2);
      c.draft = { ...c.draft, ...over };
      return c;
    };
    const req = { direction: "buyer", price: 19, offerRequestId: "880001" };
    const cases = [
      [{ action: "accept_offer", offerPrice: 19, openOffer: req }, "Accept + send", false],
      [{ action: "decline_offer", offerPrice: null, openOffer: req }, "Decline + send", false],
      [{ action: "reserve", offerPrice: null }, "Reserve + send", false],
      [{ action: "decline_offer", offerPrice: null, openOffer: null }, null, false], // text-only price: nothing to decline
      [{ action: "counter_offer", offerDone: true, offerResult: { status: "executed" } }, null, false],
    ];
    for (const [over, label, slider] of cases) {
      const m = mountSidebar(snap(), { respond: make(over) });
      await m.openTab("inbox");
      await m.click(`.conv-row[data-conv="${C2}"]`);
      expect(m.$('[data-action="send-reply-offer"]')?.textContent ?? null).toBe(label);
      expect(!!m.$("[data-offer-slider]")).toBe(slider);
      if (over.offerDone) expect(m.$("[data-offer-done]").textContent).toContain("Offer step done");
      if (label) {
        await m.click('[data-action="send-reply-offer"]');
        const sent = m.sent.find((x) => x.type === "SEND_REPLY");
        expect(sent.withOffer).toBe(true);
        expect("offerPrice" in sent).toBe(false);
      }
      closeAll();
    }
  });

  it("a refused send stays in the drawer with the reason", async () => {
    const m = mountSidebar(snap(), { respond: (msg) => (msg.type === "SEND_REPLY" ? { ok: false, error: "new_buyer_message" } : respond(msg)) });
    await m.openTab("inbox");
    await m.click(`.conv-row[data-conv="${C1}"]`);
    await m.click('[data-action="send-reply"]');
    expect(m.$("[data-drawer=conv] .form-msg.error").textContent).toContain("Not sent: new buyer message");
  });

  it("Regenerate and Dismiss", async () => {
    const m = mountSidebar(snap(), { respond });
    await m.openTab("inbox");
    await m.click(`.conv-row[data-conv="${C1}"]`);
    await m.click('[data-action="regenerate"]');
    expect(m.sent.some((x) => x.type === "REGENERATE_DRAFT" && x.convId === C1)).toBe(true);
    await m.click('[data-action="dismiss-draft"]');
    expect(m.sent.some((x) => x.type === "DISMISS_DRAFT" && x.convId === C1)).toBe(true);
  });

  it("keys: J/K move the focus, Enter opens, E focuses the reply, Enter in the drawer sends", async () => {
    const m = mountSidebar(snap(), { respond });
    await m.openTab("inbox");
    expect(m.$(".conv-row.focused").dataset.conv).toBe(C1);
    await m.keydown("j");
    expect(m.$(".conv-row.focused").dataset.conv).toBe(C2);
    await m.keydown("j"); // stays on the last row
    expect(m.$(".conv-row.focused").dataset.conv).toBe(C2);
    await m.keydown("k");
    expect(m.$(".conv-row.focused").dataset.conv).toBe(C1);
    await m.keydown("Enter");
    expect(m.$("[data-drawer=conv]").dataset.convId).toBe(C1);
    await m.keydown("Enter");
    expect(m.sent.filter((x) => x.type === "SEND_REPLY")).toHaveLength(1);
    await m.openTab("inbox");
    await m.keydown("e");
    expect(m.shadow.activeElement?.matches("[data-reply-text]")).toBe(true);
    await m.keydown("Enter"); // typing in the textarea: Enter doesn't send
    expect(m.sent.filter((x) => x.type === "SEND_REPLY")).toHaveLength(1);
  });

  it("shows an empty state", async () => {
    const s = snap();
    s.inbox.rows = [];
    const m = mountSidebar(s, { respond });
    await m.openTab("inbox");
    expect(m.$(".placeholder").textContent).toMatch(/No buyers waiting/);
  });
});

describe("composer detection", () => {
  const src = readFileSync(new URL("../content-script/composer.js", import.meta.url), "utf8");
  function load(path) {
    const dom = new JSDOM(`<!doctype html><body><textarea id="c"></textarea><div id="haggle-sidebar-host"></div><input id="s" type="checkbox"></body>`, { url: `https://www.vinted.co.uk${path}`, runScripts: "outside-only" });
    dom.window.eval(src);
    const sent = [];
    let now = 0;
    dom.window.HaggleComposer.install(dom.window, (id) => sent.push(id), { now: () => now });
    const fire = (id, type = "input") => dom.window.document.getElementById(id).dispatchEvent(new dom.window.Event(type, { bubbles: true }));
    return { dom, sent, fire, advance: (ms) => (now += ms) };
  }

  it("typing in a conversation's composer posts USER_COMPOSING once per 20 s", () => {
    const p = load(`/inbox/${C1}`);
    p.fire("c", "focusin");
    p.fire("c");
    expect(p.sent).toEqual([C1]);
    p.advance(21_000);
    p.fire("c");
    expect(p.sent).toEqual([C1, C1]);
  });

  it("ignores other pages, Haggle's own sidebar and non-text inputs", () => {
    const a = load("/items/9000001");
    a.fire("c");
    expect(a.sent).toEqual([]);
    const b = load(`/inbox/${C1}`);
    b.fire("haggle-sidebar-host");
    b.fire("s");
    expect(b.sent).toEqual([]);
  });

  it("parses conversation ids from the URL", () => {
    const { HaggleComposer } = load("/").dom.window;
    expect(HaggleComposer.convIdFrom(`/inbox/${C1}`)).toBe(C1);
    expect(HaggleComposer.convIdFrom("/inbox/12345?x=1")).toBe("12345");
    expect(HaggleComposer.convIdFrom("/inbox")).toBeNull();
  });
});
