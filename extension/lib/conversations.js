/**
 * conversations.js — inbox watcher and conversation state store (H1-01).
 *
 * Job `poll-inbox` (4 min ± 30% while you're active, 15 min while away, paused
 * in quiet hours): one inbox read per run, then full threads only for
 * conversations with a NEW buyer message, at most 5 per run (most recent first;
 * the rest wait for the next run). Read-only: it never marks anything read.
 *
 * Store: chrome.storage.local `conversations` { [uuid]: Conv }.
 */
import { guard, quietHoursRemainingMs } from "./guard.js";
import { vinted } from "./vinted-client.js";
import { getMe } from "./items.js";
import { normaliseConversation, whoSpokeLast, lastHumanMessage } from "./messages.js";
import { getLeads, updateLead } from "./leads.js";
import { emit } from "./bus.js";
import { upsertConversations, appendMessages } from "./backend-client.js";
import { getSettings } from "./storage.js";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
export const CONVS_KEY = "conversations";
/** Last fetched thread per conversation (normalised, last 40 messages), for the co-pilot (H1-04) without re-reading. */
export const THREADS_KEY = "conversationThreads";
const THREAD_KEEP = 40;
export const MAX_FETCH_PER_RUN = 5;
export const DORMANT_MS = 14 * DAY;
export const ACTIVE_PERIOD_MIN = 4;
export const AWAY_PERIOD_MIN = 15;

// ── State derivation (pure) ──────────────────────────────────────────────────

const BUYER_OFFER_PENDING = new Set([10, null, undefined]);

/** Is there an open (live, undecided) offer in the raw thread? */
export function hasOpenOffer(rawMessages = []) {
  for (let i = rawMessages.length - 1; i >= 0; i--) {
    const m = rawMessages[i];
    const t = m?.data?.entity_type ?? m?.entity_type;
    const e = m?.data?.entity ?? m?.entity ?? {};
    if (t === "offer_request_message" && e.current !== false && BUYER_OFFER_PENDING.has(e.status)) return true;
    if (t === "offer_message" && e.current === true) return true;
    if ((t === "offer_request_message" || t === "offer_message") && e.current === true) return false;
  }
  return false;
}

const isSold = (statuses = [], data = {}) =>
  statuses.some((s) => /sold|order|completed/i.test(String(s?.type || ""))) || data?.escrow_order_id != null || data?.order_id != null;
const isReserved = (statuses = []) => statuses.some((s) => /reserv/i.test(String(s?.type || "")));

/**
 * Conversation state from what we know. Precedence:
 * sold > reserved > negotiating > awaiting_seller > dormant > awaiting_buyer > opened.
 */
export function deriveState({ lastRole = null, openOffer = false, statuses = [], data = {}, lastActivityAt = null, now = Date.now() }) {
  if (isSold(statuses, data)) return "sold";
  if (isReserved(statuses)) return "reserved";
  if (openOffer) return "negotiating";
  const stale = lastActivityAt && now - Date.parse(lastActivityAt) > DORMANT_MS;
  if (lastRole === "buyer" && !stale) return "awaiting_seller";
  if (stale) return "dormant";
  if (lastRole === "seller") return "awaiting_buyer";
  return "opened";
}

// ── Store ────────────────────────────────────────────────────────────────────

export async function getConversations() {
  return (await chrome.storage.local.get(CONVS_KEY))[CONVS_KEY] || {};
}

async function saveConversations(map) {
  await chrome.storage.local.set({ [CONVS_KEY]: map });
}

export async function getThreads() {
  return (await chrome.storage.local.get(THREADS_KEY))[THREADS_KEY] || {};
}

/** Cache a normalised thread (from a fetch here or the co-pilot's pre-send re-check). Drops threads older than 14 days. */
export async function saveThread(conv) {
  const all = await getThreads();
  const cutoff = Date.now() - DORMANT_MS;
  for (const [k, v] of Object.entries(all)) if (v.fetchedAt < cutoff) delete all[k];
  all[conv.id] = {
    id: conv.id, transactionId: conv.transactionId ?? null, buyerId: conv.buyerId ?? null, buyerLogin: conv.buyerLogin ?? null,
    itemIds: conv.itemIds || [], allowReply: conv.allowReply !== false,
    messages: (conv.messages || []).slice(-THREAD_KEEP), fetchedAt: Date.now(),
  };
  await chrome.storage.local.set({ [THREADS_KEY]: all });
}

/** Patch one stored conversation (e.g. after Haggle replied). */
export async function patchConversation(id, patch) {
  const all = await getConversations();
  if (!all[id]) return null;
  all[id] = { ...all[id], ...patch, updatedAt: new Date().toISOString() };
  await saveConversations(all);
  return all[id];
}

// ── Scheduling ───────────────────────────────────────────────────────────────

/** Next poll-inbox delay: paused through quiet hours, 4 min ± 30% if active, else 15 min ± 30%. */
export async function nextInboxDelayMs(rand = Math.random) {
  const status = await guard.getStatus();
  const q = quietHoursRemainingMs(Date.now(), status.quietHours);
  const jit = (min) => Math.round(min * MIN * (1 + (rand() * 2 - 1) * 0.3));
  if (q > 0) return q + jit(ACTIVE_PERIOD_MIN);
  return jit(status.userPresent ? ACTIVE_PERIOD_MIN : AWAY_PERIOD_MIN);
}

// ── poll-inbox ───────────────────────────────────────────────────────────────

// Listeners told about every changed conversation linked to a lead (H1-06: the ladder cancels itself).
const leadListeners = [];
export function onLeadConversation(fn) {
  leadListeners.push(fn);
}
async function tellLeadListeners(store, ids) {
  if (!leadListeners.length) return;
  const leads = await getLeads(); // fresh: this pass may have marked some replied
  for (const id of ids) {
    const conv = store[id];
    const lead = conv && leadFor(leads, conv.itemIds || [], conv.buyerId);
    if (!lead) continue;
    for (const fn of leadListeners) {
      try {
        await fn(lead, conv);
      } catch (e) {
        console.warn("[Haggle] lead listener:", e.message);
      }
    }
  }
}

function leadFor(leads, itemIds, buyerId) {
  return Object.values(leads)
    .filter((l) => String(l.buyerId) === String(buyerId) && itemIds.includes(String(l.itemId)))
    // A live lead beats one that was skipped (e.g. folded into a bundle on the same item).
    .sort((a, b) => (a.state === "skipped") - (b.state === "skipped") || (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
}

const toWireConv = (c) => ({
  id: c.id, itemIds: c.itemIds, buyerId: c.buyerId, transactionId: c.transactionId, state: c.state,
  lastBuyerMsgAt: c.lastBuyerMsgAt, lastSellerMsgAt: c.lastSellerMsgAt, lastMsgId: c.lastMsgId,
  origin: c.origin, leadId: c.leadId || null,
});

/**
 * One inbox pass. Returns { fetched: [uuid], awaiting: [uuid], deferred: n }.
 * Skips entirely during quiet hours.
 */
export async function pollInbox({ notify = defaultNotify } = {}) {
  const status = await guard.getStatus();
  if (quietHoursRemainingMs(Date.now(), status.quietHours) > 0) return { fetched: [], awaiting: [], deferred: 0, skipped: "quiet_hours" };

  const me = await getMe();
  const res = await vinted.inbox();
  const store = await getConversations();
  const leads = await getLeads();
  const changed = new Set();
  const candidates = [];

  for (const c of res?.conversations || []) {
    const id = String(c.id);
    const buyer = c.opposite_users?.[0]?.data || {};
    const buyerId = buyer.id != null ? String(buyer.id) : null;
    const itemIds = (c.data?.inventory_items || []).map((i) => String(i.id));
    const last = c.last_message || null;
    const lastRole = last ? (String(last.sender_id) === String(me.id) ? "seller" : String(last.sender_id) === buyerId ? "buyer" : null) : null;
    const prev = store[id];
    // Novelty is judged on the inbox's own last_message id (the thread's ids can differ for summaries).
    const inboxLastId = last?.id != null ? String(last.id) : null;
    const isNewBuyerMsg = lastRole === "buyer" && inboxLastId && prev?.inboxLastMsgId !== inboxLastId;
    const base = {
      id, itemIds, buyerId, buyerLogin: buyer.login_name ?? prev?.buyerLogin ?? null,
      transactionId: prev?.transactionId ?? null,
      origin: prev?.origin ?? "unknown", leadId: prev?.leadId ?? null,
      lastBuyerMsgAt: prev?.lastBuyerMsgAt ?? null, lastSellerMsgAt: prev?.lastSellerMsgAt ?? null,
      lastMsgId: prev?.lastMsgId ?? null,
      unread: !!c.is_unread_by_current_user,
      openOffer: prev?.openOffer ?? false,
    };
    if (isNewBuyerMsg) {
      candidates.push({ id, base, statuses: c.statuses || [], inboxLastId });
      if (!prev) store[id] = { ...base, state: prev?.state || "opened", updatedAt: new Date().toISOString() };
      continue;
    }
    // Inbox-only update (no thread fetch): seller spoke last, or nothing new.
    if (inboxLastId && prev?.inboxLastMsgId !== inboxLastId) {
      if (lastRole === "seller") base.lastSellerMsgAt = last.created_at || base.lastSellerMsgAt;
      base.lastMsgId = inboxLastId;
    }
    base.inboxLastMsgId = inboxLastId;
    const lastActivityAt = last?.created_at || prev?.lastBuyerMsgAt || null;
    const state = deriveState({ lastRole: lastRole || prev?.lastRole, openOffer: base.openOffer, statuses: c.statuses || [], lastActivityAt });
    const next = { ...base, lastRole: lastRole || prev?.lastRole || null, state };
    if (!prev || prev.state !== state || prev.inboxLastMsgId !== next.inboxLastMsgId || prev.unread !== next.unread) {
      store[id] = { ...next, updatedAt: new Date().toISOString() };
      changed.add(id);
    }
  }

  // Full threads for new buyer messages, most recent first, capped per run.
  const toFetch = candidates.slice(0, MAX_FETCH_PER_RUN);
  const awaiting = [];
  const newMessages = [];
  for (const cand of toFetch) {
    const raw = await vinted.conversation(cand.id);
    const conv = normaliseConversation(raw, { sellerId: me.id });
    await saveThread(conv);
    const msgs = conv.messages;
    const lastHuman = lastHumanMessage(msgs);
    const lastBuyer = [...msgs].reverse().find((m) => m.role === "buyer");
    const lastSeller = [...msgs].reverse().find((m) => m.role === "seller");
    const openOffer = hasOpenOffer(raw?.messages || []);
    const state = deriveState({ lastRole: whoSpokeLast(msgs), openOffer, statuses: cand.statuses, data: raw?.data, lastActivityAt: lastHuman?.createdAt });
    const firstHuman = msgs.find((m) => m.role === "buyer" || m.role === "seller");

    let { origin, leadId } = cand.base;
    const lead = leadFor(leads, conv.itemIds.length ? conv.itemIds : cand.base.itemIds, cand.base.buyerId);
    if (lead) {
      leadId = lead.id;
      if (lead.state === "sent" && !lead.dryRun) {
        origin = "haggle_lead";
        const repliedAfter = lastBuyer && (!lead.sentAt || Date.parse(lastBuyer.createdAt) >= lead.sentAt - 60_000);
        if (repliedAfter) await updateLead(lead.id, { state: "replied", conversationId: cand.id, repliedAt: lastBuyer.createdAt });
      } else if (lead.state === "skipped" && lead.reason === "buyer_waiting_reply") {
        origin = "buyer_initiated";
        await updateLead(lead.id, { handoff: "inbox_picked_up", conversationId: cand.id });
      }
    }
    if (origin === "unknown" && firstHuman) origin = firstHuman.role === "buyer" ? "buyer_initiated" : "unknown";

    store[cand.id] = {
      ...cand.base,
      itemIds: conv.itemIds.length ? conv.itemIds : cand.base.itemIds,
      buyerLogin: conv.buyerLogin ?? cand.base.buyerLogin,
      transactionId: conv.transactionId ?? cand.base.transactionId,
      lastBuyerMsgAt: lastBuyer?.createdAt ?? cand.base.lastBuyerMsgAt,
      lastSellerMsgAt: lastSeller?.createdAt ?? cand.base.lastSellerMsgAt,
      lastMsgId: msgs.length ? msgs[msgs.length - 1].id : cand.base.lastMsgId,
      inboxLastMsgId: cand.inboxLastId,
      lastRole: whoSpokeLast(msgs),
      openOffer,
      origin,
      leadId,
      state,
      lastBuyerText: lastBuyer?.text?.slice(0, 280) ?? null,
      updatedAt: new Date().toISOString(),
    };
    changed.add(cand.id);
    newMessages.push(...msgs.filter((m) => (m.role === "buyer" || m.role === "seller") && (m.kind === "text" || m.kind === "offer")));
    if (state === "awaiting_seller" || state === "negotiating") {
      awaiting.push(cand.id);
      await emit("conversation.awaiting_seller", { convId: cand.id });
      if (status.modes?.["message.reply"] === "approve") {
        await notify(store[cand.id], conv);
      }
    }
  }
  await saveConversations(store);
  await tellLeadListeners(store, [...changed]);
  await syncToBackend(store, [...changed], newMessages);
  return { fetched: toFetch.map((c) => c.id), awaiting, deferred: candidates.length - toFetch.length };
}

async function defaultNotify(conv) {
  try {
    await chrome.notifications.create(`haggle-conv-${conv.id}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL ? chrome.runtime.getURL("icons/icon-128.png") : "icons/icon-128.png",
      title: "Haggle: a buyer is waiting",
      message: `${conv.buyerLogin || "A buyer"} wrote: ${conv.lastBuyerText || "new message"}`.slice(0, 200),
    });
  } catch (_) { /* notifications are best-effort */ }
}

/** Best-effort sync; a backend outage never fails the inbox job. */
async function syncToBackend(store, changedIds, messages) {
  if (!changedIds.length && !messages.length) return;
  const settings = await getSettings();
  if (!settings.api_key) return;
  try {
    if (changedIds.length) {
      await upsertConversations({ apiKey: settings.api_key, conversations: changedIds.map((id) => toWireConv(store[id])) });
    }
    if (messages.length) {
      await appendMessages({ apiKey: settings.api_key, messages });
    }
  } catch (e) {
    console.warn("[Haggle] inbox sync to backend failed:", e.message);
  }
}
