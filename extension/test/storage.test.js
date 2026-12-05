import { describe, expect, it } from "vitest";
import * as storage from "../lib/storage.js";

describe("storage (smoke)", () => {
  it("returns defaults and migrates floor_pct", async () => {
    await chrome.storage.sync.set({ floor_pct: 70 });
    const s = await storage.getSettings();
    expect(s.globalFloorPct).toBe(70);
    expect(s.enabled).toBe(false);
  });

  it("tracks seen events and the daily counter", async () => {
    await storage.markEventSeen("n1", "sent");
    expect(await storage.isEventSeen("n1")).toBe(true);
    expect(await storage.getDailyCount()).toBe(0);
    await storage.incrementDailyCount();
    expect(await storage.getDailyCount()).toBe(1);
  });

  it("upserts likes and caps the pending queue on id", async () => {
    await storage.upsertLikeEvent("a", { agentStatus: "queued" });
    await storage.updateLikeEventStatus("a", "sent", "why");
    expect(await storage.getLikesLog()).toEqual([{ id: "a", agentStatus: "sent", agentReasoning: "why" }]);
    await storage.addToPendingQueue({ id: "p" });
    await storage.addToPendingQueue({ id: "p" });
    expect(await storage.getPendingQueue()).toHaveLength(1);
  });
});
