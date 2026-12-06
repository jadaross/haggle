// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../popup");

async function loadPopup() {
  const html = readFileSync(join(dir, "popup.html"), "utf8");
  document.documentElement.innerHTML = html.replace(/<script[\s\S]*?<\/script>/g, "");
  vi.resetModules();
  const mod = await import("../popup/popup.js");
  await new Promise((r) => setTimeout(r, 0));
  await mod.renderSafety();
  return mod;
}

beforeEach(() => guard.setNotifier(async () => {}));

describe("popup safety controls", () => {
  it("kill switch toggles the guard", async () => {
    await loadPopup();
    const t = document.getElementById("kill-toggle");
    expect(t.checked).toBe(false);
    t.checked = true;
    t.dispatchEvent(new Event("change"));
    await vi.waitFor(async () => expect((await guard.getStatus()).killSwitch).toBe(true));
    await vi.waitFor(() => expect(document.getElementById("kill-section").classList.contains("engaged")).toBe(true));
  });

  it("shows the breaker banner and resets it", async () => {
    await guard.tripBreaker("forbidden_403");
    await loadPopup();
    const banner = document.getElementById("breaker-banner");
    expect(banner.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("breaker-detail").textContent).toContain("forbidden_403");
    document.getElementById("breaker-reset").click();
    await vi.waitFor(async () => expect((await guard.getStatus()).breaker.open).toBe(false));
    await vi.waitFor(() => expect(banner.classList.contains("hidden")).toBe(true));
  });

  it("the mode picker sets the guard mode for openers (default dry-run)", async () => {
    await loadPopup();
    expect(document.querySelector('.mode-option[data-mode="dry_run"]').classList.contains("active")).toBe(true);
    document.querySelector('.mode-option[data-mode="approve"]').dispatchEvent(new Event("click"));
    await vi.waitFor(async () => expect((await guard.getStatus()).modes["message.unsolicited"]).toBe("approve"));
  });
});
