/** Leads tab: "Send now" on queued leads and "Send all now". */
import { afterEach, describe, expect, it } from "vitest";
import { closeAll, mountSidebar } from "./sidebar-harness.js";

afterEach(() => closeAll());

const snap = (leads) => ({
  settings: { enabled: true, apiKeySet: true, globalFloorPct: 80, persona: "" },
  guard: { breaker: { open: false }, modes: {}, budgets: {}, quietHours: {} }, defaults: { budgets: {}, quietHours: {} },
  approvals: [], audit: { dryRun: [], executed: [] }, leads, facts: { pending: [], labels: {}, common: [], defaults: {} }, inbox: { rows: [] },
});
const lead = (id, state, extra = {}) => ({ id, state, itemId: "9000001", buyerId: "7000001", item: { title: `Item ${id}`, price: 12 }, buyer: { login: "b" }, createdAt: Date.now(), ...extra });

describe("Leads tab send-now buttons", () => {
  it("queued leads get Send now; sent ones don't; Send all now sends every queued lead", async () => {
    const m = mountSidebar(snap([
      lead("a", "scheduled", { sendAt: Date.now() + 20 * 60_000 }),
      lead("b", "enriched"),
      lead("c", "sent", { sentAt: Date.now() }),
      lead("d", "scheduled", { sendAt: Date.now() + 5 * 60_000, waitReason: "offline" }),
    ]));
    await m.openTab("leads");
    expect(m.$('[data-lead="a"] [data-action="send-now"]')).toBeTruthy();
    expect(m.$('[data-lead="b"] [data-action="send-now"]')).toBeTruthy();
    expect(m.$('[data-lead="c"] [data-action="send-now"]')).toBeNull();
    expect(m.$('[data-lead="d"]').textContent).toMatch(/you're offline, sends when you're back/);
    expect(m.$(".send-all").textContent).toMatch(/3 queued/);
    await m.click('[data-lead="a"] [data-action="send-now"]');
    expect(m.sent.find((x) => x.type === "SEND_NOW")).toEqual({ type: "SEND_NOW", id: "a" });
    await m.click('[data-action="send-all-now"]');
    expect(m.sent.filter((x) => x.type === "SEND_NOW").at(-1)).toEqual({ type: "SEND_NOW" });
  });

  it("no queued leads → no Send all button", async () => {
    const m = mountSidebar(snap([lead("c", "sent", { sentAt: Date.now() })]));
    await m.openTab("leads");
    expect(m.$(".send-all")).toBeNull();
  });
});
