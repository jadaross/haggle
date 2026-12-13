/**
 * service-worker.js — wiring only (H0-05): jobs, the message router, debug helpers.
 *
 * Jobs (lib/scheduler.js, chrome.alarms, re-jittered each run):
 *   poll-leads        10 min ± 30%  detect favourites → enrich → schedule send (read-only)
 *   refresh-wardrobe  30 min ± 30%  keep the item cache warm
 *   send:<leadId>     one-shot      re-check → draft → guard.run (lib/leads.js)
 *   poll-inbox        4 min ± 30%   inbox watcher (lib/conversations.js), then the co-pilot drafts (lib/copilot.js)
 *   reply:<convId>    one-shot      auto-eligible reply after a human delay (lib/copilot.js)
 *   unreserve:<tid>   one-shot      release a reservation after 48 h if unpaid (lib/negotiator.js)
 *   ladder:<leadId>:offer|note  one-shot  follow-up offer ~36 h after a silent opener, then its note (lib/ladder.js)
 * Every Vinted write goes through lib/guard.js.
 */
import { guard, DEFAULT_BUDGETS, DEFAULT_QUIET_HOURS } from "../lib/guard.js";
import * as scheduler from "../lib/scheduler.js";
import * as leads from "../lib/leads.js";
import { vinted } from "../lib/vinted-client.js";
import { getItem, getWardrobe } from "../lib/items.js";
import { getBuyer } from "../lib/buyers.js";
import { findConversation, getConversation } from "../lib/messages.js";
import { debugWrite } from "../lib/debug-write.js";
import { pollInbox, nextInboxDelayMs, getConversations, getThreads } from "../lib/conversations.js";
import * as copilot from "../lib/copilot.js";
import * as negotiator from "../lib/negotiator.js"; // also plugs the offer step into the co-pilot
import * as ladder from "../lib/ladder.js"; // also hooks into leads (after the opener) and the inbox (cancellation)
import { putSettings } from "../lib/backend-client.js";
import { getSettings, saveSettings, voiceExamples } from "../lib/storage.js";
import * as facts from "../lib/facts.js";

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
scheduler.register({
  name: "poll-inbox",
  periodMin: 4,
  nextDelayMs: nextInboxDelayMs, // 4 min ± 30% while you're active, 15 min away, paused in quiet hours
  run: async () => {
    if (!(await getSettings()).enabled) return;
    await pollInbox();
    await copilot.processEvents();
    await broadcast();
  },
});
scheduler.register({
  name: copilot.REPLY_JOB,
  run: async (ctx) => {
    await copilot.runScheduledReply(ctx);
    await broadcast();
  },
});

scheduler.register({
  name: ladder.LADDER_JOB,
  run: async (ctx) => {
    await ladder.runLadder(ctx);
    await broadcast();
  },
});

scheduler.register({
  name: negotiator.UNRESERVE_JOB,
  run: async (ctx) => {
    await negotiator.runUnreserve(ctx);
    await broadcast();
  },
});

/** Drafts waiting on a fact the seller just answered are redrafted now (backend only, plus cached reads). */
function redraftSoon() {
  copilot.processEvents().then(broadcast).catch((e) => console.warn("[Haggle] co-pilot:", e.message));
}
scheduler.register({
  name: "refresh-wardrobe",
  periodMin: 30,
  jitterPct: 0.3,
  run: async () => {
    await getWardrobe({ maxAgeMs: 25 * 60_000 });
    // H1-03, backend only (no Vinted reads): facts from changed descriptions, pending questions, wardrobe defaults.
    try {
      await facts.extractChanged();
      await facts.refreshPending();
      await facts.getFacts(facts.WILDCARD, { maxAgeMs: 0 });
    } catch (e) {
      console.warn("[Haggle] facts refresh:", e.message);
    }
  },
});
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

// ── State snapshot for the sidebar (H0-06) ──────────────────────────────────

/** {title, price, photo} for one of your items, from the caches (no reads). */
async function itemCard(itemId, all = null) {
  const id = String(itemId);
  const w = ((await chrome.storage.local.get("wardrobeCache")).wardrobeCache?.items || []).find((x) => String(x.id) === id);
  if (w) {
    const p = Number(w.price?.amount ?? w.price);
    return { title: w.title || null, price: Number.isFinite(p) && p > 0 ? p : null, photo: w.photos?.[0]?.url || w.photos?.[0]?.full_size_url || null };
  }
  const lead = Object.values(all || (await leads.getLeads())).find((l) => String(l.itemId) === id && l.item);
  return lead ? { title: lead.item.title, price: lead.item.price, photo: lead.item.photo || null } : null;
}

async function factsState(allLeads) {
  const convs = await getConversations();
  const pending = [];
  for (const p of await facts.getPendingCached()) {
    const first = convs[p.conversation_ids?.[0]];
    pending.push({
      itemId: p.item_id, key: p.question_key, label: facts.FACT_LABELS[p.question_key] || p.question_key,
      askCount: p.ask_count, firstAskedAt: p.first_asked_at, buyer: first?.buyerLogin || null,
      conversationIds: p.conversation_ids || [], item: await itemCard(p.item_id, allLeads),
    });
  }
  const cache = (await chrome.storage.local.get(facts.CACHE_KEY))[facts.CACHE_KEY] || {};
  const defaults = Object.fromEntries((cache[facts.WILDCARD]?.facts || []).filter((f) => f.item_id === facts.WILDCARD).map((f) => [f.question_key, f.answer]));
  return { pending, labels: facts.FACT_LABELS, common: facts.COMMON_KEYS, defaults };
}

async function handleGetItemFacts(itemId) {
  const list = await facts.getFacts(itemId, { maxAgeMs: 0 });
  const s = await getSettings();
  return { ok: true, facts: list, item: await itemCard(itemId), override: s.itemOverrides?.[itemId] || null, defaults: { floorPct: s.globalFloorPct, autoAcceptPct: s.autoAcceptPct } };
}

const INBOX_STATES = new Set(["awaiting_seller", "negotiating"]);
const LIVE_DRAFT = new Set(["ready", "scheduled", "needs_you", "error", "dry_run"]);

/** Inbox rows (H1-04): conversations waiting for you, longest wait first, with their drafts. */
async function inboxState(allLeads) {
  const convs = await getConversations();
  const drafts = await copilot.getDrafts();
  const rows = [];
  for (const c of Object.values(convs)) {
    const d = drafts[c.id];
    if (!INBOX_STATES.has(c.state) && !(d && LIVE_DRAFT.has(d.state) && c.lastRole !== "seller")) continue;
    if (d?.state === "sent" && c.lastRole === "seller") continue;
    rows.push({
      convId: c.id, buyer: c.buyerLogin || null, itemId: c.itemIds?.[0] || null, state: c.state,
      lastBuyerText: c.lastBuyerText || null, lastBuyerMsgAt: c.lastBuyerMsgAt || null,
      item: d?.item || (c.itemIds?.[0] ? await itemCard(c.itemIds[0], allLeads) : null),
      draft: d ? {
        state: d.state, action: d.action, intent: d.intent, replyText: d.replyText, offerPrice: d.offerPrice,
        needsHuman: d.needsHuman, humanReason: d.humanReason, sendAt: d.sendAt, reason: d.reason, error: d.error,
        confidence: d.confidence, missingFacts: d.missingFacts || [], wouldAuto: !!d.eligibility?.wouldAuto,
      } : null,
    });
  }
  rows.sort((a, b) => (Date.parse(a.lastBuyerMsgAt || "") || Infinity) - (Date.parse(b.lastBuyerMsgAt || "") || Infinity));
  return { rows };
}

/** The conversation drawer: cached thread (no Vinted read), draft, item, facts. */
async function handleGetConversation(convId) {
  const c = (await getConversations())[convId] || null;
  const t = (await getThreads())[convId] || null;
  const d = await copilot.getDraft(convId);
  const itemId = d?.itemId || t?.itemIds?.[0] || c?.itemIds?.[0] || null;
  const factList = itemId ? await facts.getFacts(itemId).catch(() => []) : [];
  return {
    ok: true, convId, buyer: c?.buyerLogin || t?.buyerLogin || null, transactionId: d?.transactionId || t?.transactionId || c?.transactionId || null,
    messages: (t?.messages || []).filter((m) => m.role !== "system" || m.text).slice(-20),
    draft: d, item: d?.item || (itemId ? await itemCard(itemId) : null), itemId, facts: factList,
  };
}

async function getState() {
  const settings = await getSettings();
  const all = leads.sortedLeads(await leads.getLeads());
  const status = await guard.getStatus();
  const queued = await guard.getApprovalQueue();
  const approvals = all
    .filter((l) => l.state === "awaiting_approval")
    .map((l) => ({
      id: l.id, kind: "lead", type: "message.unsolicited", title: l.item?.title || l.titleHint, buyer: l.buyer?.login || l.buyerId,
      price: l.item?.price ?? null, text: l.draft?.text || "", reasoning: l.draft?.reasoning || "", isBelowFloor: !!l.isBelowFloor,
      floorPrice: l.floorPrice ?? null, reason: l.reason, createdAt: l.updatedAt || l.createdAt,
    }));
  for (const l of all) {
    if (l.ladder?.state !== "awaiting_approval") continue;
    approvals.push({
      id: `ladder:${l.id}`, kind: "ladder", type: "offer.send", title: l.item?.title || l.titleHint, buyer: l.buyer?.login || l.buyerId,
      price: l.ladder.listPrice ?? l.item?.price ?? null, offerPrice: l.ladder.price ?? null, text: "", reason: l.ladder.reason,
      createdAt: l.ladder.updatedAt || l.updatedAt,
    });
  }
  for (const a of queued) {
    if (a.source?.kind === "lead" || a.source?.kind === "ladder") continue;
    approvals.push({ id: `guard:${a.key}`, kind: "guard", type: a.type, title: a.summary, text: a.payload?.text || "", createdAt: a.createdAt });
  }
  const newestFirst = (l) => l.slice().reverse();
  const key = settings.api_key || "";
  return {
    settings: {
      enabled: !!settings.enabled, apiKeySet: !!key, apiKeyTail: key.slice(-4), globalFloorPct: settings.globalFloorPct || 75, persona: settings.persona || "",
      voiceExamples: Array.isArray(settings.voiceExamples) ? settings.voiceExamples : [],
      autoAcceptPct: settings.autoAcceptPct ?? 95, maxConcessions: settings.maxConcessions ?? 3, roundTo: settings.roundTo ?? 0.5, itemOverrides: settings.itemOverrides || {},
      ladderOffer: ladder.offerStep(settings), bundleWindowHours: settings.bundleWindowHours ?? 6, crossSell: !!settings.crossSell,
    },
    guard: status,
    defaults: { budgets: DEFAULT_BUDGETS, quietHours: DEFAULT_QUIET_HOURS },
    approvals,
    audit: {
      dryRun: newestFirst(await guard.getAuditLog({ status: "dry_run", limit: 20 })),
      executed: newestFirst(await guard.getAuditLog({ status: "executed", limit: 20 })),
    },
    leads: all.slice(0, 200),
    inbox: await inboxState(all).catch(() => ({ rows: [] })),
    facts: await factsState(all).catch(() => ({ pending: [], labels: facts.FACT_LABELS, common: facts.COMMON_KEYS, defaults: {} })),
  };
}

async function broadcast() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "https://www.vinted.co.uk/*" }); } catch { return; }
  if (!tabs.length) return;
  const data = await getState();
  for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: "STATE_UPDATED", data }, () => void chrome.runtime.lastError);
}

// Kill switch / modes / breaker changed anywhere (popup, sidebar, guard) → push fresh state.
let broadcastTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" && !("guardState" in changes) && !(leads.LEADS_KEY in changes) && !(facts.PENDING_KEY in changes) && !(copilot.DRAFTS_KEY in changes)) return;
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => broadcast().catch(() => {}), 300);
});

const SETTINGS_MAP = {
  apiKey: "api_key", globalFloorPct: "globalFloorPct", enabled: "enabled", persona: "persona", voiceExamples: "voiceExamples",
  autoAcceptPct: "autoAcceptPct", maxConcessions: "maxConcessions", roundTo: "roundTo", // H1-05
  bundleWindowHours: "bundleWindowHours", crossSell: "crossSell", // H1-06
};
const clampInt = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
export const ROUND_STEPS = [0, 0.5, 1, 5];

/** Mirror the negotiation settings to the backend (H1-05). Best-effort: the extension is the source of truth. */
async function mirrorNegotiation() {
  const s = await getSettings();
  if (!s.api_key) return;
  const overrides = {};
  for (const [id, o] of Object.entries(s.itemOverrides || {})) overrides[id] = { floor_pct: o.floorPct ?? null, auto_accept_pct: o.autoAcceptPct ?? null };
  try {
    await putSettings({ apiKey: s.api_key, body: { negotiation: { auto_accept_pct: s.autoAcceptPct, max_concessions: s.maxConcessions, round_to: s.roundTo, item_overrides: overrides } } });
  } catch (e) {
    console.warn("[Haggle] settings mirror:", e.message);
  }
}

async function handleSaveSettings(s) {
  const patch = {};
  for (const [k, v] of Object.entries(SETTINGS_MAP)) if (s[k] !== undefined) patch[v] = s[k];
  if (patch.globalFloorPct !== undefined) patch.globalFloorPct = clampInt(patch.globalFloorPct, 50, 100, 75);
  if (patch.persona !== undefined) patch.persona = String(patch.persona).slice(0, 500);
  if (patch.voiceExamples !== undefined) patch.voiceExamples = voiceExamples({ voiceExamples: patch.voiceExamples }) || [];
  if (patch.autoAcceptPct !== undefined) patch.autoAcceptPct = clampInt(patch.autoAcceptPct, 50, 100, 95);
  if (patch.maxConcessions !== undefined) patch.maxConcessions = clampInt(patch.maxConcessions, 0, 10, 3);
  if (patch.roundTo !== undefined) patch.roundTo = ROUND_STEPS.includes(Number(patch.roundTo)) ? Number(patch.roundTo) : 0.5;
  // H1-06: the follow-up offer (off, or after 24–96 h at 5–30% off), bundle window 0–12 h, cross-sell on/off.
  if (s.ladderOffer !== undefined) {
    const o = s.ladderOffer;
    patch.favouriteLadder = o && o.enabled !== false
      ? [{ step: "offer", afterHours: clampInt(o.afterHours, 24, 96, 36), discountPct: clampInt(o.discountPct, 5, 30, 10) }]
      : [];
  }
  if (patch.bundleWindowHours !== undefined) patch.bundleWindowHours = clampInt(patch.bundleWindowHours, 0, 12, 6);
  if (patch.crossSell !== undefined) patch.crossSell = !!patch.crossSell;
  await saveSettings(patch);
  if (["autoAcceptPct", "maxConcessions", "roundTo"].some((k) => k in patch)) mirrorNegotiation();
  await broadcast();
  return { ok: true };
}

/** Per-item floor / auto-accept (H1-05). Empty values clear the override. */
async function handleItemOverride({ itemId, floorPct, autoAcceptPct }) {
  const id = String(itemId || "");
  if (!/^\d{1,32}$/.test(id)) return { ok: false, error: "bad_item" };
  const s = await getSettings();
  const all = { ...(s.itemOverrides || {}) };
  const o = {};
  const f = clampInt(floorPct, 50, 100, null);
  const a = clampInt(autoAcceptPct, 50, 100, null);
  if (f != null) o.floorPct = f;
  if (a != null) o.autoAcceptPct = a;
  if (Object.keys(o).length) all[id] = o;
  else delete all[id];
  await saveSettings({ itemOverrides: all });
  mirrorNegotiation();
  await broadcast();
  return { ok: true, override: all[id] || null };
}

/** Budget overrides can only lower the defaults; anything higher is clamped. */
export function clampBudgets(overrides = {}) {
  const out = {};
  for (const [bucket, lim] of Object.entries(overrides || {})) {
    const def = DEFAULT_BUDGETS[bucket];
    if (!def || typeof lim !== "object") continue;
    for (const f of ["perHour", "perDay"]) {
      const v = Math.floor(Number(lim[f]));
      if (Number.isFinite(v) && v >= 0) (out[bucket] = out[bucket] || {})[f] = Math.min(v, def[f]);
    }
  }
  return out;
}

async function discardApproval(id) {
  if (String(id).startsWith("ladder:")) return ladder.discard(String(id).slice(7));
  if (String(id).startsWith("guard:")) {
    await guard.removeApproval(String(id).slice(6));
    return { ok: true };
  }
  return leads.discard(id);
}

// ── Message router ───────────────────────────────────────────────────────────

const ok = () => ({ ok: true });
const ROUTES = {
  // Sidebar (typed, H0-06)
  GET_STATE: () => {
    maybePoll().catch(() => {});
    return getState();
  },
  APPROVE: (m) => (String(m.id).startsWith("ladder:") ? ladder.approve(String(m.id).slice(7)) : leads.approve(m.id, m.text)).finally(broadcast),
  DISCARD: (m) => discardApproval(m.id).finally(broadcast),
  SEND_NOW: (m) => leads.sendNow(m.id ? [String(m.id)] : null).finally(broadcast), // no id = every queued opener
  SET_MODE: (m) => guard.setMode(m.actionType, m.mode).then(ok),
  SET_KILL_SWITCH: (m) => guard.setKillSwitch(!!m.on).then(ok),
  RESET_BREAKER: () => guard.resetBreaker().then(ok),
  SET_QUIET_HOURS: (m) => guard.setQuietHours(m.quietHours || {}).then(ok),
  SET_BUDGETS: (m) => guard.setBudgetOverrides(clampBudgets(m.overrides)).then(ok),
  SAVE_SETTINGS: (m) => handleSaveSettings(m.settings || {}),
  // Facts (H1-03)
  GET_ITEM_FACTS: (m) => handleGetItemFacts(String(m.itemId)),
  SAVE_FACT: (m) => facts.saveFact(String(m.itemId), m.key, String(m.answer || "")).then((fact) => { redraftSoon(); return { ok: true, fact }; }).finally(broadcast),
  DELETE_FACT: (m) => facts.deleteFact(String(m.itemId), m.key).then(ok).finally(broadcast),
  // Reply co-pilot (H1-04)
  GET_CONVERSATION: (m) => handleGetConversation(String(m.convId)),
  SEND_REPLY: (m) => copilot.sendDraft(String(m.convId), { text: m.text ?? null, approved: true, offerPrice: m.offerPrice ?? null, withOffer: !!m.withOffer }).finally(broadcast),
  SET_ITEM_OVERRIDE: (m) => handleItemOverride(m),
  REGENERATE_DRAFT: (m) => copilot.regenerate(String(m.convId)).then((r) => ({ ok: r.ok, error: r.error })).finally(broadcast),
  DISMISS_DRAFT: (m) => copilot.dismiss(String(m.convId)).finally(broadcast),
  USER_COMPOSING: (m) => copilot.userComposing(String(m.convId)).finally(broadcast),
  // Popup and debug
  "presence.heartbeat": () => guard.recordPresence().then(ok),
  "guard.status": () => guard.getStatus(),
  poll_now: () => scheduler.runNow("poll-leads").then(ok),
  poll_if_stale: () => maybePoll().then((ran) => ({ ok: true, ran })),
  settings_changed: () => broadcast().then(ok),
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
self.debugConversations = async () => Object.values(await getConversations());
self.debugDrafts = async () => Object.values(await copilot.getDrafts());
self.debugDraft = (convId) => copilot.draftFor(String(convId), { force: true }).finally(broadcast);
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
  await chrome.storage.local.remove([copilot.DRAFTS_KEY]);
  for (const a of await chrome.alarms.getAll()) if (a.name.startsWith(`${leads.SEND_JOB}:`) || a.name.startsWith(`${copilot.REPLY_JOB}:`) || LEGACY_ALARMS.test(a.name)) await chrome.alarms.clear(a.name);
  await broadcast();
  return { ok: true };
};
