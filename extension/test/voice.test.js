/**
 * "My voice": the seller's own example messages travel with every draft request
 * (openers, follow-up notes, replies) so the backend matches their texting style.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { voiceExamples, VOICE_MAX, VOICE_CHARS } from "../lib/storage.js";
import { sellerParams } from "../lib/copilot.js";
import { closeAll, mountSidebar } from "./sidebar-harness.js";

afterEach(() => { vi.useRealTimers(); closeAll(); });

describe("voiceExamples", () => {
  it("trims, drops blanks, caps count and length; null when empty", () => {
    expect(voiceExamples({})).toBeNull();
    expect(voiceExamples({ voiceExamples: ["  ", ""] })).toBeNull();
    expect(voiceExamples({ voiceExamples: ["  hiya x ", "", "no worries"] })).toEqual(["hiya x", "no worries"]);
    const many = voiceExamples({ voiceExamples: Array.from({ length: 20 }, (_, i) => `m${i}`) });
    expect(many).toHaveLength(VOICE_MAX);
    expect(voiceExamples({ voiceExamples: ["a".repeat(1000)] })[0]).toHaveLength(VOICE_CHARS);
  });

  it("sellerParams carries them only when set", () => {
    expect(sellerParams({ globalFloorPct: 80 })).not.toHaveProperty("voice_examples");
    expect(sellerParams({ globalFloorPct: 80, voiceExamples: ["heyy still got it x"] }).voice_examples).toEqual(["heyy still got it x"]);
  });
});

describe("Settings → My voice", () => {
  const snap = (settings = {}) => ({
    settings: { enabled: true, apiKeySet: true, globalFloorPct: 80, persona: "", ...settings },
    guard: { breaker: { open: false }, modes: {}, budgets: {}, quietHours: {} }, defaults: { budgets: {}, quietHours: {} },
    approvals: [], audit: { dryRun: [], executed: [] }, leads: [], facts: { pending: [], labels: {}, common: [], defaults: {} }, inbox: { rows: [] },
  });

  it("shows saved examples one per line and saves the lines", async () => {
    const m = mountSidebar(snap({ voiceExamples: ["hiya yeah still got it x", "no worries"] }));
    await m.openTab("settings");
    const box = m.$('[data-setting="voiceExamples"]');
    expect(box.value).toBe("hiya yeah still got it x\nno worries");
    box.value = "heyy\n\n  can do a lil cheaper  \n";
    await m.click('[data-action="save-settings"]');
    expect(m.sent.find((x) => x.type === "SAVE_SETTINGS").settings.voiceExamples).toEqual(["heyy", "can do a lil cheaper"]);
  });
});
