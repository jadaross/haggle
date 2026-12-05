// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const code = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../lib/presence.js"), "utf8");

function load() {
  // Evaluate as a classic script in the jsdom window, like a content script.
  new Function("window", "chrome", code)(window, chrome);
  return window.HagglePresence;
}

describe("presence heartbeat", () => {
  it("throttles to one beat per minute", () => {
    let t = 0;
    const sent = [];
    const beat = load().createHeartbeat(() => sent.push(t), { now: () => t });
    beat(); t = 30_000; beat(); t = 61_000; beat();
    expect(sent).toEqual([0, 61_000]);
  });

  it("installs listeners that message the service worker", async () => {
    window.__hagglePresence = false;
    load();
    window.dispatchEvent(new window.Event("pointerdown"));
    window.dispatchEvent(new window.Event("keydown"));
    expect(chrome._.runtimeSent.filter((m) => m.type === "presence.heartbeat")).toHaveLength(1);
  });
});
