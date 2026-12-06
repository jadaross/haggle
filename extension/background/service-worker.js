/**
 * service-worker.js — wiring only (H0-05): jobs, the message router, debug helpers.
 *
 * Jobs (lib/scheduler.js, chrome.alarms, re-jittered each run):
 *   poll-leads        10 min ± 30%  detect favourites → enrich → schedule send (read-only)
 *   refresh-wardrobe  30 min ± 30%  keep the item cache warm
 *   send:<leadId>     one-shot      re-check → draft → guard.run (lib/leads.js)
 * Every Vinted write goes through lib/guard.js.
 */
import { guard } from "../lib/guard.js";
import * as scheduler from "../lib/scheduler.js";
import * as leads from "../lib/leads.js";
import { vinted } from "../lib/vinted-client.js";
import { getItem, getWardrobe } from "../lib/items.js";
import { getBuyer } from "../lib/buyers.js";
import { findConversation, getConversation } from "../lib/messages.js";
import { debugWrite } from "../lib/debug-write.js";
import { getSettings, saveSettings } from "../lib/storage.js";

const LAST_POLL_KEY = "last_poll_ts";
const POLL_DEBOUNCE_MS = 30_000;
const LEGACY_ALARMS = /^(haggle-poll|haggle-send-)/;

// ── Jobs ─────────────────────────────────────────────────────────────────────

scheduler.register({
  name: "poll-leads",
  periodMin: 10,
  jitterPct: 0.3,
  run: async () => {
    const settings = await getSettings();
    if (!settings.enabled) return;
    await chrome.storage.local.set({ [LAST_POLL_KEY]: Date.now() });
    await leads.pollLeads();
    await broadcast();
  },
});
scheduler.register({ name: "refresh-wardrobe", periodMin: 30, jitterPct: 0.3, run: () => getWardrobe({ maxAgeMs: 25 * 60_000 }) });
scheduler.register({
  name: leads.SEND_JOB,
  run: async (ctx) => {
    await leads.sendLead(ctx.payload?.leadId || ctx.id, ctx);
    await broadcast();
  },
});

async function boot() {
  for (const a of await chrome.alarms.getAll()) if (LEGACY_ALARMS.test(a.name)) await chrome.alarms.clear(a.name);
  await scheduler.start({ runSoon: true });
}
chrome.runtime.onInstalled.addListener(() => boot().catch((e) => console.warn("[Haggle] boot:", e.message)));
chrome.runtime.onStartup.addListener(() => boot().catch((e) => console.warn("[Haggle] boot:", e.message)));
chrome.alarms.onAlarm.addListener((alarm) => scheduler.handleAlarm(alarm));

/** Passive triggers (sidebar mount, popup open) poll at most every 30 s. */
async function maybePoll() {
  const last = (await chrome.storage.local.get(LAST_POLL_KEY))[LAST_POLL_KEY] || 0;
  if (Date.now() - last < POLL_DEBOUNCE_MS) return false;
  await scheduler.runNow("poll-leads");
  return true;
}

// ── State for the sidebar (legacy shape until H0-06) ─────────────────────────

const LIKE_STATUS = { detected: "queued", enriched: "pending", scheduled: "pending", drafted: "pending", awaiting_approval: "pending", sent: "sent", skipped: "skipped", discarded: "skipped" };

async function getSidebarState() {
  const settings = await getSettings();
  const all = leads.sortedLeads(await leads.getLeads());
  const status = await guard.getStatus();
  const pendingQueue = all
    .filter((l) => l.state === "awaiting_approval" || (["enriched", "scheduled"].includes(l.state) && l.sendAt))
    .map((l) => ({
      id: l.id, buyerHandle: l.buyer?.login || l.buyerId, buyerId: l.buyerId, itemTitle: l.item?.title || l.titleHint, itemId: l.itemId,
      itemPrice: l.item?.price || 0, currency: "GBP", proposedMessage: l.draft?.text || "(drafted at send time)", reasoning: l.draft?.reasoning || "",
      isBelowFloor: !!l.isBelowFloor, floorPrice: l.floorPrice || null, mode: l.state === "awaiting_approval" ? "review" : "auto", sendAt: l.sendAt || null, createdAt: l.createdAt,
    }));
  const likesLog = all.map((l) => ({
    id: l.id, likedAt: l.likedAt ? Date.parse(l.likedAt) : l.createdAt, agentStatus: l.dryRun ? "dry_run" : LIKE_STATUS[l.state] || l.state,
    agentReasoning: l.reason ? `${l.state}: ${l.reason}` : l.dryRun ? `would have sent: ${l.sentText}` : l.draft?.reasoning || "",
    buyerHandle: l.buyer?.login || "", itemTitle: l.item?.title || l.titleHint || "", itemId: l.itemId, buyerId: l.buyerId, itemPrice: l.item?.price || 0,
  }));
  return {
    enabled: settings.enabled, mode: settings.mode || "auto", globalFloorPct: settings.globalFloorPct || 75, dailyLimit: settings.daily_limit,
    minDelayMin: settings.minDelayMin || 5, maxDelayMin: settings.maxDelayMin || 30, apiKey: settings.api_key || "",
    pendingQueue, likesLog, sentToday: status.budgetsUsed?.unsolicited?.day || 0, leads: all, guard: status,
  };
}

async function broadcast() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "https://www.vinted.co.uk/*" }); } catch { return; }
  if (!tabs.length) return;
  const data = await getSidebarState();
  for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: "sidebar_state_update", data }, () => void chrome.runtime.lastError);
}

const SETTINGS_MAP = { apiKey: "api_key", globalFloorPct: "globalFloorPct", dailyLimit: "daily_limit", minDelayMin: "minDelayMin", maxDelayMin: "maxDelayMin", mode: "mode", enabled: "enabled", persona: "persona" };
async function handleSaveSettings(s) {
  const patch = {};
  for (const [k, v] of Object.entries(SETTINGS_MAP)) if (s[k] !== undefined) patch[v] = s[k];
  await saveSettings(patch);
  await broadcast();
  return { ok: true };
}

// ── Message router ───────────────────────────────────────────────────────────

const ROUTES = {
  "presence.heartbeat": () => guard.recordPresence().then(() => ({ ok: true })),
  "guard.status": () => guard.getStatus(),
  poll_now: () => scheduler.runNow("poll-leads").then(() => ({ ok: true })),
  poll_if_stale: () => maybePoll().then((ran) => ({ ok: true, ran })),
  get_sidebar_state: () => {
    maybePoll().then((ran) => ran && broadcast()).catch(() => {});
    return getSidebarState();
  },
  approve_pending: (m) => leads.approve(m.id, m.message).finally(broadcast),
  skip_pending: (m) => leads.discard(m.id).finally(broadcast),
  cancel_pending: (m) => leads.discard(m.id).finally(broadcast),
  save_settings: (m) => handleSaveSettings(m.settings || {}),
  settings_changed: () => broadcast().then(() => ({ ok: true })),
  debug_force_send: () => leads.debugForce({ queue: false }).finally(broadcast),
  debug_force_queue: () => leads.debugForce({ queue: true }).finally(broadcast),
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const route = message && ROUTES[message.type];
  if (!route) return false;
  Promise.resolve()
    .then(() => route(message))
    .then(sendResponse, (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;
});

// ── Debug helpers (SW console; see CLAUDE.md) ────────────────────────────────

self.guard = guard;
self.debugForceQueue = () => leads.debugForce({ queue: true }).finally(broadcast);
self.debugForceSend = () => leads.debugForce({ queue: false }).finally(broadcast);
self.debugLeads = async () => leads.sortedLeads(await leads.getLeads());
self.debugRunJob = (name) => scheduler.runNow(name);
self.debugTripBreaker = async (reason = "debug") => {
  await guard.tripBreaker(reason);
  await broadcast();
  return guard.getStatus();
};
self.debugVinted = async (name, ...args) => {
  if (typeof vinted[name] !== "function") return { ok: false, error: `unknown read: ${name}`, reads: Object.keys(vinted) };
  return vinted[name](...args);
};
self.debugItem = (id) => getItem(id);
self.debugBuyer = (id) => getBuyer(id, { maxAgeMs: 0 });
self.debugConversation = (id, api) => getConversation(id, { api });
self.debugFindConversation = (itemId, buyerId) => findConversation({ itemId, buyerId });
self.debugWrite = (name, args) => debugWrite(name, args);
self.debugClear = async () => {
  await chrome.storage.local.remove([leads.LEADS_KEY, leads.LAST_SEND_AT_KEY, "seen_events", scheduler.PAYLOADS_KEY, scheduler.LOCKS_KEY, LAST_POLL_KEY, "likes_log", "pending_queue", "daily_count", "last_send_ts"]);
  for (const a of await chrome.alarms.getAll()) if (a.name.startsWith(`${leads.SEND_JOB}:`) || LEGACY_ALARMS.test(a.name)) await chrome.alarms.clear(a.name);
  await broadcast();
  return { ok: true };
};
