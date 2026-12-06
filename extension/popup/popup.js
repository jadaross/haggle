import { getSettings, saveSettings } from "../lib/storage.js";
import { guard } from "../lib/guard.js";

const $ = (id) => document.getElementById(id);

let currentMode = "dry_run";
const MODE_TYPE = "message.unsolicited";
let saveTimer = null;
const EXAMPLE_PRICE = 50; // shown in the floor example line

function discountToFloor(maxDiscountPct) {
  return 100 - maxDiscountPct;
}
function floorToDiscount(floorPct) {
  return 100 - floorPct;
}
function updateFloorExample(maxDiscountPct) {
  const minAccept = (EXAMPLE_PRICE * (100 - maxDiscountPct)) / 100;
  const minStr = Number.isInteger(minAccept) ? `£${minAccept}` : `£${minAccept.toFixed(2)}`;
  $("floor-example").textContent = `On a £${EXAMPLE_PRICE} listing, accept down to ${minStr}`;
}

async function init() {
  // Trigger a passive poll on popup open (debounced in the SW). This refreshes
  // notifications without waiting for the 10-min recurring alarm.
  // Callback form + explicit lastError read swallows Chrome's
  // "Unchecked runtime.lastError" warning when the SW isn't awake yet.
  chrome.runtime.sendMessage({ type: "poll_if_stale" }, () => {
    void chrome.runtime.lastError;
  });

  const settings = await getSettings();
  const { leads = {} } = await chrome.storage.local.get("leads");
  const all = Object.values(leads);

  // Toggle
  $("enabled-toggle").checked = settings.enabled;

  const status = await renderSafety();

  // Mode for openers (the guard's per-type mode; H0-05/H0-06)
  currentMode = status.modes[MODE_TYPE] || "dry_run";
  setActiveMode(currentMode);

  // Discount slider (storage uses globalFloorPct; UI exposes max discount)
  const discount = floorToDiscount(settings.globalFloorPct || 75);
  $("floor-pct").value = discount;
  $("floor-value").textContent = `${discount}% off`;
  updateFloorExample(discount);

  // Pending banner: leads waiting for approval
  const queueLen = all.filter((l) => l.state === "awaiting_approval").length;
  const banner = $("pending-banner");
  if (queueLen > 0) {
    banner.classList.remove("hidden");
    $("pending-banner-text").textContent = `${queueLen} ${queueLen === 1 ? "item needs" : "items need"} review`;
  } else {
    banner.classList.add("hidden");
  }

  // Stats strip: sent today (guard budget) and leads in flight
  $("stat-sent").textContent = String(status.budgetsUsed?.unsolicited?.day ?? 0);
  $("stat-negotiating").textContent = String(all.filter((l) => ["enriched", "scheduled", "drafted"].includes(l.state)).length);
}

function setActiveMode(mode) {
  document.querySelectorAll(".mode-option").forEach((el) => {
    if (el.dataset.mode === mode) {
      el.classList.add("active");
      el.querySelector("input").checked = true;
    } else {
      el.classList.remove("active");
      el.querySelector("input").checked = false;
    }
  });
}

function debouncedSave(patch, immediate = false) {
  if (saveTimer) clearTimeout(saveTimer);
  if (immediate) {
    saveSettings(patch).then(notifyBackground);
    return;
  }
  saveTimer = setTimeout(() => {
    saveSettings(patch).then(notifyBackground);
  }, 200);
}

function notifyBackground() {
  // Trigger sidebar refresh in any open Vinted tabs
  chrome.runtime.sendMessage({ type: "settings_changed" }, () => {
    void chrome.runtime.lastError;
  });
}

// ── Event listeners ──────────────────────────────────────────────────────────

document.querySelectorAll(".mode-option").forEach((el) => {
  el.addEventListener("click", (e) => {
    e.preventDefault();
    const mode = el.dataset.mode;
    currentMode = mode;
    setActiveMode(mode);
    guard.setMode(MODE_TYPE, mode).then(notifyBackground);
  });
});

$("floor-pct").addEventListener("input", (e) => {
  const discount = parseInt(e.target.value, 10);
  $("floor-value").textContent = `${discount}% off`;
  updateFloorExample(discount);
  debouncedSave({ globalFloorPct: discountToFloor(discount) });
});

$("enabled-toggle").addEventListener("change", (e) => {
  debouncedSave({ enabled: e.target.checked }, true);
});

$("pending-link").addEventListener("click", async (e) => {
  e.preventDefault();
  // Try to open the pending tab in the active Vinted tab; if no Vinted tab, open vinted.co.uk
  const tabs = await chrome.tabs.query({ url: "https://www.vinted.co.uk/*" });
  if (tabs.length > 0) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
    chrome.tabs.sendMessage(tabs[0].id, { type: "sidebar_navigate", tab: "pending" }, () => {
      void chrome.runtime.lastError;
    });
  } else {
    chrome.tabs.create({ url: "https://www.vinted.co.uk/" });
  }
  window.close();
});

// ── Kill switch + breaker (H0-01) ────────────────────────────────────────────

export async function renderSafety() {
  const status = await guard.getStatus();
  try { setActiveMode(status.modes[MODE_TYPE] || "dry_run"); } catch { /* mode radios not mounted */ }
  $("kill-toggle").checked = status.killSwitch;
  $("kill-section").classList.toggle("engaged", status.killSwitch);
  $("kill-desc").textContent = status.killSwitch
    ? "On: Haggle is stopped. Nothing is read or sent."
    : "Off: Haggle can act within its limits.";
  const b = status.breaker;
  const banner = $("breaker-banner");
  if (b.open) {
    const until = new Date(b.until).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
    $("breaker-detail").textContent =
      `Vinted pushed back (${b.reason}) at ${new Date(b.trippedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. ` +
      `Haggle stays paused until ${until}. Check your Vinted account for warnings before resetting.`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
  return status;
}

$("kill-toggle").addEventListener("change", async (e) => {
  await guard.setKillSwitch(e.target.checked);
  await renderSafety();
  notifyBackground();
});

$("breaker-reset").addEventListener("click", async () => {
  await guard.resetBreaker();
  await renderSafety();
  notifyBackground();
});

init().catch((e) => console.error("[Haggle popup] init failed:", e));
