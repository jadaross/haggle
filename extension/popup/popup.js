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
  // The swing tag shows "On a £50 listing / £50.00" and this, the lowest price accepted.
  $("floor-example").textContent = `£${minAccept.toFixed(2)}`;
}

const MODE_DESC = {
  dry_run: "Drafts and logs what it would send. Nothing leaves.",
  approve: "Every opener waits for you in the sidebar.",
  auto: "Sends within your limits; asks before going below your floor.",
};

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
    $("pending-banner-text").textContent = `${queueLen} ${queueLen === 1 ? "opener" : "openers"} waiting for you`;
  } else {
    banner.classList.add("hidden");
  }

  // Today: sent today (guard budget, with its daily cap as a meter) and leads in flight
  const used = status.budgetsUsed?.unsolicited;
  const sent = used?.day ?? 0;
  $("stat-sent").textContent = String(sent);
  const cap = used?.perDay;
  if (cap > 0) {
    const meter = $("sent-meter");
    meter.classList.remove("hidden");
    meter.setAttribute("aria-valuemax", String(cap));
    meter.setAttribute("aria-valuenow", String(Math.min(sent, cap)));
    meter.setAttribute("aria-valuetext", `${sent} of ${cap} openers sent today`);
    $("sent-meter-fill").style.width = `${Math.min(100, (sent / cap) * 100)}%`;
  }
  const queued = all.filter((l) => ["enriched", "scheduled", "drafted"].includes(l.state)).length;
  $("stat-negotiating").textContent = String(queued);
  $("queue-label").textContent = queued === 1 ? "opener in the queue" : "openers in the queue";
}

function setActiveMode(mode) {
  document.querySelectorAll(".mode-option").forEach((el) => {
    if (el.dataset.mode === mode) {
      el.classList.add("active");
      el.querySelector("input").checked = true;
      const desc = $("mode-desc");
      if (desc) desc.textContent = MODE_DESC[mode] || "";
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

function chooseMode(mode) {
  if (mode === currentMode && document.querySelector(`.mode-option[data-mode="${mode}"]`)?.classList.contains("active")) return;
  currentMode = mode;
  setActiveMode(mode);
  guard.setMode(MODE_TYPE, mode).then(notifyBackground);
}

document.querySelectorAll(".mode-option").forEach((el) => {
  el.addEventListener("click", (e) => {
    e.preventDefault();
    chooseMode(el.dataset.mode);
  });
  // Arrow keys move between the (visually hidden) radios without a click.
  el.querySelector("input").addEventListener("change", (e) => {
    if (e.target.checked) chooseMode(el.dataset.mode);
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
  renderSafety().catch(() => {});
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
  $("kill-label").textContent = status.killSwitch ? "Kill switch on: turn off" : "Stop everything";
  const b = status.breaker;
  const banner = $("breaker-banner");
  if (b.open) {
    const until = new Date(b.until).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
    const at = b.trippedAt ? ` at ${new Date(b.trippedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
    $("breaker-detail").textContent = `Vinted returned ${b.reason}${at}. Haggle stays paused until ${until}.`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  // Header: muted mark and a one-line status from what we know.
  const enabled = $("enabled-toggle").checked;
  const tone = b.open ? "paused" : status.killSwitch ? "stopped" : enabled ? "on" : "off";
  $("header").dataset.tone = tone;
  $("status-text").textContent = {
    paused: "Paused",
    stopped: "Stopped. Nothing is read or sent.",
    on: "Watching for new favourites.",
    off: "Off.",
  }[tone];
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
