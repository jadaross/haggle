/**
 * leads.js — the favourite → opener pipeline as a persisted state machine (H0-05).
 *
 *   detected → enriched → (send job) drafted → sent | sent(dryRun) | awaiting_approval
 *        ↘ skipped(reason)                         awaiting_approval → sent | discarded
 *
 * poll-leads never writes to Vinted and never generates text (B4). The send job
 * re-checks the item and conversation first; if the re-check throws it does NOT
 * send (B8) and retries with backoff, max 3 tries. Text is drafted by the
 * backend at send time, and the floor maths happens here, never in the prompt (B7).
 * Every write goes through guard.run. All state is in chrome.storage.local.
 *
 * H1-06: a new favourite is held for `bundleWindowHours` (6) so more favourites
 * from the same buyer join it as ONE `kind: "bundle"` lead (the others end as
 * skipped/bundled). Openers respect the touch caps (lib/touches.js). After an
 * opener goes out (or is dry-run logged) the ladder hook (lib/ladder.js) plans
 * the follow-up offer.
 */
import { guard, quietHoursRemainingMs } from "./guard.js";
import { vinted, vintedWrites, parseFavourite } from "./vinted-client.js";
import { getItem, getWardrobe, normaliseItem } from "./items.js";
import { getBuyer } from "./buyers.js";
import { findConversation, getConversation, rememberConversation, whoSpokeLast } from "./messages.js";
import { draftLead, BackendError } from "./backend-client.js";
import { touchCapReason, recordTouch } from "./touches.js";
import { filterNewFavouriteEvents } from "./deduplicator.js";
import { markEventSeen, getSettings, voiceExamples } from "./storage.js";
import * as scheduler from "./scheduler.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const LEADS_KEY = "leads";
export const LAST_SEND_AT_KEY = "leadsLastSendAt";
export const MAX_AGE_MS = 30 * 24 * HOUR;
export const MAX_TRIES = 3;
export const SEND_JOB = "send";
const HISTORY_MAX = 30;
const TERMINAL = new Set(["sent", "skipped", "discarded"]);
const FATAL_KINDS = new Set(["challenge", "forbidden", "rate_limited", "auth", "no_tab"]);

const isFatal = (err) => err?.name === "GuardBlockedError" || FATAL_KINDS.has(err?.kind);

/** A lead Haggle has held longer than this waits for you instead of sending late. */
export const STALE_MS = 48 * HOUR;
/** "Send all now": openers go out this far apart (the guard's own minimum is 4 min). */
export const SEND_NOW_GAP_MS = [4 * MIN, 6 * MIN];

// Errors that mean "you're away" (laptop asleep, offline, no Vinted tab, logged out, Vinted pausing us),
// not "this lead is bad": the lead waits for you to come back and never uses up a try.
const AWAY_KINDS = new Set(["network", "no_tab", "server", "auth", "challenge", "forbidden", "rate_limited"]);
export function awayReason(err) {
  if (!err) return null;
  if (err.name === "GuardBlockedError") return err.reason || "paused";
  if (err.name === "VintedError" && AWAY_KINDS.has(err.kind)) return err.kind === "no_tab" ? "no_vinted_tab" : err.kind === "network" || err.kind === "server" ? "offline" : `vinted_${err.kind}`;
  if (err.name === "BackendError" && err.status === 0) return "offline";
  if (err instanceof TypeError && /fetch|network/i.test(err.message || "")) return "offline";
  return null;
}
/** How long Haggle has been holding this lead (since it was queued, not since the favourite). */
const queuedForMs = (lead) => Date.now() - (lead.createdAt || Date.now());
const jitter = (loMs, hiMs) => loMs + Math.floor(Math.random() * (hiMs - loMs));
const openerKey = (lead) => `opener:${lead.itemId}:${lead.buyerId}`;

// ── Storage (serialised so overlapping jobs don't lose updates) ─────────────

let chain = Promise.resolve();
function locked(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

export async function getLeads() {
  return (await chrome.storage.local.get(LEADS_KEY))[LEADS_KEY] || {};
}

export async function getLead(id) {
  return (await getLeads())[id] || null;
}

/** Patch a lead. `state` changes are appended to its history. */
export function updateLead(id, patch) {
  return locked(async () => {
    const all = await getLeads();
    const prev = all[id] || { id, history: [], createdAt: Date.now() };
    const next = { ...prev, ...patch, updatedAt: Date.now() };
    if (patch.state && patch.state !== prev.state) {
      next.history = [...(prev.history || []), { ts: Date.now(), state: patch.state, reason: patch.reason ?? null }].slice(-HISTORY_MAX);
    }
    if (patch.state && patch.reason === undefined && patch.state !== prev.state) next.reason = null;
    all[id] = next;
    await chrome.storage.local.set({ [LEADS_KEY]: all });
    return next;
  });
}

export function pruneLeads(now = Date.now()) {
  return locked(async () => {
    const all = await getLeads();
    for (const [id, l] of Object.entries(all)) if (now - (l.createdAt || 0) > MAX_AGE_MS) delete all[id];
    await chrome.storage.local.set({ [LEADS_KEY]: all });
  });
}

const skip = (lead, reason) => updateLead(lead.id, { state: "skipped", reason });

/** Every item of a lead (a bundle has several; the first is the dearest once sent). */
export const leadItemIds = (lead) => (lead.itemIds?.length ? lead.itemIds : [lead.itemId]).map(String);

// After-send hook (lib/ladder.js registers it; avoids an import cycle).
let afterSend = null;
export function onOpenerSent(fn) {
  afterSend = fn;
}
async function runAfterSend(lead) {
  try {
    await afterSend?.(lead);
  } catch (e) {
    console.warn(`[Haggle] lead ${lead.id}: after-send hook:`, e.message);
  }
}

// ── Floor maths (deterministic, B7) ─────────────────────────────────────────

/** Prices a message implies: "£9", "£3 off" (→ list − 3), "10% off" (→ list × 0.9). */
export function impliedPrices(text, listPrice) {
  const out = [];
  for (const m of String(text || "").matchAll(/£\s?(\d+(?:[.,]\d{1,2})?)(\s*off\b)?/gi)) {
    const n = Number(m[1].replace(",", "."));
    out.push(m[2] ? listPrice - n : n);
  }
  for (const m of String(text || "").matchAll(/(\d+(?:\.\d+)?)\s?%\s*off\b/gi)) {
    out.push(listPrice * (1 - Number(m[1]) / 100));
  }
  return out.map((p) => Math.round(p * 100) / 100);
}

/** True if the draft implies a price below floor_pct of the list price. */
export function belowFloor({ text, intendedDiscountPct, price, floorPct }) {
  const floor = (price * floorPct) / 100 - 0.005;
  if (intendedDiscountPct != null && price * (1 - intendedDiscountPct / 100) < floor) return true;
  return impliedPrices(text, price).some((p) => p < floor);
}

function itemProblem(item) {
  if (item.isClosed) return "item_sold";
  if (item.isReserved) return "item_reserved";
  if (item.isHidden) return "item_hidden";
  return null;
}

const itemSummary = (i) => ({ title: i.title, price: i.price, url: i.url, photo: i.photos[0] || null });
const buyerSummary = (b) => ({ login: b.login, feedbackCount: b.feedbackCount, feedbackRating: b.feedbackRating });

// ── Scheduling ───────────────────────────────────────────────────────────────

/**
 * Next send time: after the previous scheduled send (or now) plus a human
 * delay, so a batch of leads is spread out rather than clustered.
 */
async function nextSendAt(notBefore = 0) {
  const r = await chrome.storage.local.get(LAST_SEND_AT_KEY);
  const base = Math.max(Date.now(), r[LAST_SEND_AT_KEY] || 0, notBefore);
  const when = base + guard.humanDelay("message.unsolicited");
  await chrome.storage.local.set({ [LAST_SEND_AT_KEY]: when });
  return when;
}

async function scheduleSend(lead, whenMs, reason = null) {
  await scheduler.at(SEND_JOB, lead.id, whenMs, { leadId: lead.id });
  return updateLead(lead.id, { state: lead.state === "enriched" ? "enriched" : "scheduled", sendAt: whenMs, ...(reason ? { waitReason: reason } : {}) });
}

// ── poll-leads ───────────────────────────────────────────────────────────────

/**
 * Detect new favourites, enrich them and schedule a send. Read-only on Vinted.
 * Returns the ids of leads created this run.
 */
export async function pollLeads() {
  await pruneLeads();
  const notifs = await vinted.allNotifications();
  const favs = notifs.filter((n) => n.entry_type === 20);
  const fresh = await filterNewFavouriteEvents(favs);
  const created = [];
  for (const n of fresh) {
    const f = parseFavourite(n);
    await markEventSeen(String(n.id), "lead");
    if (!f.notificationId || (await getLead(f.notificationId))) continue;
    const lead = await updateLead(f.notificationId, {
      itemId: f.itemId, buyerId: f.buyerId, likedAt: f.likedAt, titleHint: f.titleHint,
      state: "detected", tries: 0, createdAt: Date.now(),
    });
    created.push(lead.id);
    if (!f.itemId || !f.buyerId) { await skip(lead, f.itemId ? "no_buyer_id" : "no_item_id"); continue; }
    await enrich(lead);
  }
  // Retry leads whose enrichment failed on an earlier poll.
  for (const l of Object.values(await getLeads())) {
    if (l.state === "detected" && !created.includes(l.id) && l.itemId && l.buyerId) await enrich(l);
  }
  return created;
}

/** detected → enriched (+ send scheduled) | skipped. Rethrows fatal Vinted errors. */
export async function enrich(lead) {
  const all = await getLeads();
  const dup = Object.values(all).find(
    (l) => l.id !== lead.id && l.itemId === lead.itemId && l.buyerId === lead.buyerId && l.state !== "skipped" && l.state !== "discarded",
  );
  if (dup) return skip(lead, "duplicate_lead");
  try {
    const [r, buyer] = await Promise.all([getItem(lead.itemId), getBuyer(lead.buyerId)]);
    if (!r.ok) return skip(lead, r.reason);
    await updateLead(lead.id, { item: itemSummary(r.item), buyer: buyerSummary(buyer) });
    const problem = itemProblem(r.item);
    if (problem) return skip(lead, problem);

    const conversationId = await findConversation({ itemId: lead.itemId, buyerId: lead.buyerId });
    if (conversationId) {
      const conv = await getConversation(conversationId);
      const who = whoSpokeLast(conv.messages);
      if (who === "buyer") return updateLead(lead.id, { state: "skipped", reason: "buyer_waiting_reply", conversationId, handoff: "inbox" });
      if (who === "seller") return updateLead(lead.id, { state: "skipped", reason: "you_spoke_last", conversationId });
      await updateLead(lead.id, { conversationId, transactionId: conv.transactionId });
    }
  } catch (err) {
    if (isFatal(err)) throw err;
    if (awayReason(err)) return updateLead(lead.id, { lastError: err.message }); // offline: the next poll tries again, no try used
    const tries = (lead.tries || 0) + 1;
    if (tries >= MAX_TRIES) return updateLead(lead.id, { state: "skipped", reason: "enrich_failed", tries, lastError: err.message });
    return updateLead(lead.id, { tries, lastError: err.message });
  }
  const enriched = await updateLead(lead.id, { state: "enriched", tries: 0, lastError: null });

  // H1-06 bundling: join an unsent lead from the same buyer inside the window.
  const windowMs = Math.max(0, Number((await getSettings()).bundleWindowHours ?? 6)) * HOUR;
  if (windowMs > 0) {
    const fresh = await getLeads();
    const host = Object.values(fresh)
      .filter((l) => l.id !== lead.id && String(l.buyerId) === String(lead.buyerId)
        && (l.state === "enriched" || l.state === "scheduled") && Date.now() - (l.createdAt || 0) < windowMs)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
    if (host) {
      const ids = [...new Set([...leadItemIds(host), String(lead.itemId)])];
      const bundleItems = { ...(host.bundleItems || { [host.itemId]: host.item }), [lead.itemId]: enriched.item };
      await updateLead(host.id, { kind: "bundle", itemIds: ids, bundleItems, bundledLeadIds: [...(host.bundledLeadIds || []), lead.id] });
      return updateLead(lead.id, { state: "skipped", reason: "bundled", bundleId: host.id });
    }
  }
  // Held until the window closes, so a second favourite can still join it.
  return scheduleSend(enriched, await nextSendAt((enriched.createdAt || Date.now()) + windowMs));
}

// ── Cross-sell (H1-06) ───────────────────────────────────────────────────────

const norm = (v) => String(v ?? "").trim().toLowerCase();

/** Up to 2 other active items in the same size, same brand first, then most favourited. Pure. */
export function pickSuggestions(item, candidates, max = 2) {
  const size = norm(item.size);
  if (!size) return [];
  return candidates
    .filter((c) => c && String(c.id) !== String(item.id) && norm(c.size) === size && !c.isReserved && !c.isHidden && !c.isClosed && c.price > 0)
    .sort((a, b) => (norm(b.brand) === norm(item.brand) && norm(item.brand) ? 1 : 0) - (norm(a.brand) === norm(item.brand) && norm(item.brand) ? 1 : 0)
      || (b.favouriteCount || 0) - (a.favouriteCount || 0))
    .slice(0, max);
}

async function suggestionsFor(item) {
  try {
    const w = await getWardrobe(); // cached (15 min)
    return pickSuggestions(item, w.map((x) => normaliseItem(x.id, x, null)).filter(Boolean));
  } catch (e) {
    if (isFatal(e)) throw e;
    return [];
  }
}

/** The seller's bundle tiers: settings first, else Vinted's bundle settings (one read). */
export async function bundleTiers(settings) {
  if (Array.isArray(settings.bundleTiers) && settings.bundleTiers.length) return settings.bundleTiers;
  try {
    const b = await vinted.bundleDiscounts();
    if (!b?.enabled) return [];
    return (b.tiers || [])
      .map((t) => ({ min_items: Number(t.min_items), discount_pct: Number(t.discount_value) }))
      .filter((t) => t.min_items >= 2 && t.discount_pct > 0 && t.discount_pct < 100)
      .slice(0, 5);
  } catch (e) {
    if (isFatal(e)) throw e;
    return [];
  }
}

// ── send:<leadId> ────────────────────────────────────────────────────────────

async function retryLater(lead, reason, ctx) {
  const tries = (lead.tries || 0) + 1;
  if (tries >= MAX_TRIES) return updateLead(lead.id, { state: "skipped", reason, tries });
  const when = Date.now() + 15 * MIN * 2 ** (tries - 1) + jitter(0, 5 * MIN);
  await updateLead(lead.id, { tries, waitReason: `retry:${reason}` });
  if (ctx?.reschedule) await ctx.reschedule(when);
  else await scheduler.at(SEND_JOB, lead.id, when, { leadId: lead.id });
  return updateLead(lead.id, { state: "scheduled", sendAt: when });
}

/** Away (offline, asleep, no tab): look again soon, without counting a try. */
function waitForReturn(lead, reason, ctx) {
  const quick = reason === "offline" || reason === "no_vinted_tab";
  const delay = quick ? jitter(5 * MIN, 10 * MIN) : jitter(30 * MIN, 60 * MIN);
  return waitUntil(lead, Date.now() + delay, reason, ctx);
}

async function waitUntil(lead, whenMs, reason, ctx) {
  if (ctx?.reschedule) await ctx.reschedule(whenMs);
  else await scheduler.at(SEND_JOB, lead.id, whenMs, { leadId: lead.id });
  return updateLead(lead.id, { state: "scheduled", sendAt: whenMs, waitReason: reason });
}

/**
 * The send job. `opts.forceApproval` (debug) stops at awaiting_approval.
 * Returns the updated lead.
 */
export async function sendLead(leadId, ctx = null, { forceApproval = false } = {}) {
  let lead = await getLead(leadId);
  if (!lead || !["enriched", "scheduled"].includes(lead.state)) return lead;

  const status = await guard.getStatus();
  const mode = status.modes["message.unsolicited"];
  if (mode === "off" && !forceApproval) return skip(lead, "mode_off");
  // Too old to send on its own (you were away a long time): draft it and let you decide.
  const stale = mode !== "dry_run" && queuedForMs(lead) > STALE_MS;
  if (mode !== "dry_run" && !forceApproval && !stale) {
    const q = quietHoursRemainingMs(Date.now(), status.quietHours);
    if (q > 0) return waitUntil(lead, Date.now() + q + jitter(5 * MIN, 40 * MIN), "quiet_hours", ctx);
  }

  // 1–2. Re-check item(s) and conversation. A failed re-check never sends (B8).
  let item, buyer, conversationId, transactionId = lead.transactionId || null, messages = [];
  let items = [];
  try {
    for (const id of leadItemIds(lead)) {
      const r = await getItem(id);
      if (r.ok && !itemProblem(r.item)) items.push(r.item);
      else if (leadItemIds(lead).length === 1) return skip(lead, r.ok ? itemProblem(r.item) : r.reason);
    }
    if (!items.length) return skip(lead, "items_unavailable");
    items.sort((a, b) => b.price - a.price); // a bundle opens the conversation on its dearest item
    item = items[0];
    if (String(item.id) !== String(lead.itemId)) {
      lead = await updateLead(lead.id, { itemId: String(item.id), conversationId: null, transactionId: null });
      transactionId = null;
    }
    buyer = await getBuyer(lead.buyerId);
    conversationId = await findConversation({ itemId: lead.itemId, buyerId: lead.buyerId });
    if (conversationId) {
      const conv = await getConversation(conversationId);
      const who = whoSpokeLast(conv.messages);
      if (who === "buyer") return updateLead(lead.id, { state: "skipped", reason: "buyer_waiting_reply", conversationId, handoff: "inbox" });
      if (who === "seller") return updateLead(lead.id, { state: "skipped", reason: "you_spoke_last", conversationId });
      messages = conv.messages;
      transactionId = conv.transactionId || transactionId;
    }
  } catch (err) {
    if (err?.name === "GuardBlockedError" && err.retryAfterMs != null) {
      return waitUntil(lead, Date.now() + err.retryAfterMs + jitter(MIN, 10 * MIN), err.reason, ctx);
    }
    // Away (asleep, offline, no tab): wait for you without using a try, until the lead is 48 h old.
    const away = awayReason(err);
    if (away && queuedForMs(lead) <= STALE_MS) return waitForReturn(lead, away, ctx);
    console.warn(`[Haggle] lead ${lead.id}: re-check failed, not sending:`, err?.message);
    return retryLater(lead, "recheck_failed", ctx);
  }
  const isBundle = items.length > 1;
  lead = await updateLead(lead.id, {
    conversationId: conversationId || null, transactionId, item: itemSummary(item), buyer: buyerSummary(buyer),
    kind: isBundle ? "bundle" : lead.kind === "bundle" ? "single" : lead.kind || "single",
    itemIds: items.map((i) => String(i.id)), favCountAtSend: item.favouriteCount ?? null,
  });

  // Hard caps (H1-06): ≤ 2 Haggle touches per (buyer, item) ever, ≤ 3 per buyer in 7 days.
  const cap = await touchCapReason(lead.buyerId, lead.itemIds);
  if (cap) return skip(lead, cap);

  // 3. Draft now, so the text is fresh.
  const settings = await getSettings();
  if (!settings.api_key) return skip(lead, "no_api_key");
  const floorPct = Math.min(100, Math.max(50, Math.round(settings.globalFloorPct || 75)));
  let d;
  try {
    const seller = { floor_pct: floorPct, persona: settings.persona || null };
    const voice = voiceExamples(settings);
    if (voice) seller.voice_examples = voice;
    if (isBundle) {
      seller.bundle_tiers = await bundleTiers(settings);
      d = await draftLead({ apiKey: settings.api_key, leadId: lead.id, item, buyer, seller, variant: "bundle_opener", items });
    } else {
      d = await draftLead({
        apiKey: settings.api_key, leadId: lead.id, item, buyer,
        messages: messages.length ? messages : null,
        seller,
        suggestions: settings.crossSell ? await suggestionsFor(item) : null,
      });
    }
  } catch (err) {
    if (err instanceof BackendError) {
      if (err.status === 401) return skip(lead, "invalid_api_key");
      if (err.status === 422) return skip(lead, `draft_rejected:${err.code}`);
      if (err.status === 429) return waitUntil(lead, Date.now() + 3 * HOUR + jitter(0, 30 * MIN), "server_daily_limit", ctx);
    }
    const away = awayReason(err);
    if (away && queuedForMs(lead) <= STALE_MS) return waitForReturn(lead, away, ctx);
    return retryLater(lead, "generation_failed", ctx);
  }
  const draft = {
    text: d.message_text,
    intendedDiscountPct: d.intended_discount_pct ?? null,
    reasoning: d.reasoning || "",
    promptVersion: d.prompt_version || null,
    model: d.model || null,
    createdAt: Date.now(),
  };
  const isBelowFloor = belowFloor({ text: draft.text, intendedDiscountPct: draft.intendedDiscountPct, price: item.price, floorPct });
  lead = await updateLead(lead.id, { state: "drafted", draft, floorPct, floorPrice: Math.round(item.price * floorPct) / 100, isBelowFloor, tries: 0 });

  if (forceApproval || stale || (isBelowFloor && mode === "auto")) {
    return updateLead(lead.id, { state: "awaiting_approval", reason: forceApproval ? "debug" : stale ? "stale" : "below_floor" });
  }
  return runGuarded(lead, draft.text, { ctx });
}

/** 4–5. One guarded write: openInquiry only if there's no conversation (B4), then sendReply. */
async function runGuarded(lead, text, { approved = false, ctx = null } = {}) {
  let conversationId = lead.conversationId || null;
  let transactionId = lead.transactionId || null;
  const res = await guard.run(
    {
      type: conversationId ? "message.unsolicited" : "conversation.open+message",
      key: openerKey(lead),
      summary: lead.kind === "bundle"
        ? `Bundle opener to ${lead.buyer?.login || lead.buyerId} about ${lead.item?.title || lead.itemId} + ${leadItemIds(lead).length - 1} more`
        : `Opener to ${lead.buyer?.login || lead.buyerId} about ${lead.item?.title || lead.itemId}`,
      payload: { leadId: lead.id, itemId: lead.itemId, buyerId: lead.buyerId, text },
      source: { kind: "lead", id: lead.id },
      execute: async () => {
        if (!conversationId) {
          const c = await vintedWrites.openInquiry({ itemId: lead.itemId, buyerId: lead.buyerId });
          conversationId = c.conversationId;
          transactionId = c.transactionId || transactionId;
          await rememberConversation({ itemId: lead.itemId, buyerId: lead.buyerId }, conversationId);
        }
        const sent = await vintedWrites.sendReply({ conversationId, text });
        if (sent.status === "needs_human") {
          throw Object.assign(new Error("Vinted flagged personal data; send this one yourself"), { kind: "needs_human" });
        }
        return { conversationId, transactionId, messageId: sent.id };
      },
    },
    { approved },
  );

  switch (res.status) {
    case "executed": {
      await recordTouch({ buyerId: lead.buyerId, itemIds: leadItemIds(lead), kind: lead.kind === "bundle" ? "bundle_opener" : "opener" });
      const sent = await updateLead(lead.id, {
        state: "sent", sentText: text, sentAt: Date.now(), dryRun: false, conversationId, transactionId, auditId: res.auditId,
        sentMessageId: res.result?.messageId != null ? String(res.result.messageId) : null,
      });
      await runAfterSend(sent);
      return (await getLead(lead.id)) || sent;
    }
    case "dry_run": {
      const sent = await updateLead(lead.id, { state: "sent", sentText: text, sentAt: Date.now(), dryRun: true, auditId: res.auditId });
      await runAfterSend(sent); // the ladder is planned (and only logged) after a dry run too
      return (await getLead(lead.id)) || sent;
    }
    case "queued_for_approval":
      return updateLead(lead.id, { state: "awaiting_approval", reason: "mode_approve" });
    case "blocked":
      if (approved) return { ...(await getLead(lead.id)), blocked: res.reason };
      if (res.reason === "mode_off") return skip(lead, "mode_off");
      if (res.reason === "duplicate") return skip(lead, "already_sent");
      if (res.retryAfterMs != null) return waitUntil(lead, Date.now() + res.retryAfterMs + jitter(MIN, 10 * MIN), res.reason, ctx);
      return waitUntil(lead, Date.now() + HOUR + jitter(0, 15 * MIN), res.reason, ctx); // user_absent, kill_switch
    default: // failed
      return updateLead(lead.id, { state: "skipped", reason: res.reason === "needs_human" ? "needs_human" : `send_failed:${res.reason}` });
  }
}

// ── Approval actions (sidebar) ───────────────────────────────────────────────

/**
 * Approve an awaiting lead, optionally with edited text. Bypasses only the
 * approval step: kill switch, breaker, quiet hours, presence and budgets apply.
 */
export async function approve(id, editedText) {
  const lead = await getLead(id);
  if (!lead) return { ok: false, error: "not_found" };
  if (lead.state !== "awaiting_approval" || !lead.draft) return { ok: false, error: `not_awaiting_approval (${lead.state})` };
  const text = (editedText && editedText.trim()) || lead.draft.text;
  await scheduler.cancel(SEND_JOB, id);
  const out = await runGuarded(lead, text, { approved: true });
  if (out?.blocked) return { ok: false, error: `blocked:${out.blocked}` };
  if (out.state === "sent") {
    await guard.removeApproval(openerKey(lead)); // the guard only clears it itself on a real send
    return { ok: true, dryRun: !!out.dryRun };
  }
  return { ok: false, error: out.reason || out.state };
}

/** Discard a lead the user doesn't want sent. */
// ── Send now (sidebar) ───────────────────────────────────────────────────────

const SENDABLE = new Set(["enriched", "scheduled"]);
export const isSendable = (l) => !!l && SENDABLE.has(l.state);

/**
 * Bring queued openers forward: the first goes now, the rest SEND_NOW_GAP_MS apart
 * and inside the guard's budgets (3 an hour, 4 min apart by default). Each still
 * runs the normal send job: re-check, draft, guard (mode, quiet hours, caps).
 * `ids` = one lead (Send now) or null for every queued lead (Send all now).
 */
export async function sendNow(ids = null) {
  const all = await getLeads();
  const queue = (ids ? ids.map((id) => all[id]) : Object.values(all))
    .filter(isSendable)
    .sort((a, b) => (a.sendAt || a.createdAt || 0) - (b.sendAt || b.createdAt || 0));
  if (!queue.length) return { ok: false, error: "nothing_queued" };
  // Single "Send now" fits in front of what's already planned; "Send all" re-plans the whole queue.
  const slots = await guard.plannedSlots("message.unsolicited", queue.length, {
    gapMs: () => jitter(SEND_NOW_GAP_MS[0], SEND_NOW_GAP_MS[1]),
  });
  const planned = [];
  for (let i = 0; i < queue.length; i++) {
    const when = Math.max(Date.now(), slots[i]);
    await scheduler.at(SEND_JOB, queue[i].id, when, { leadId: queue[i].id });
    await updateLead(queue[i].id, { state: "scheduled", sendAt: when, waitReason: null, sendNowAt: Date.now() });
    planned.push({ id: queue[i].id, sendAt: when });
  }
  const r = await chrome.storage.local.get(LAST_SEND_AT_KEY);
  const last = planned.at(-1).sendAt;
  if (!ids && last > (r[LAST_SEND_AT_KEY] || 0)) await chrome.storage.local.set({ [LAST_SEND_AT_KEY]: last });
  return { ok: true, planned };
}

export async function discard(id) {
  const lead = await getLead(id);
  if (!lead) return { ok: false, error: "not_found" };
  if (lead.state === "sent") return { ok: false, error: "already_sent" };
  await scheduler.cancel(SEND_JOB, id);
  await guard.removeApproval(openerKey(lead));
  await updateLead(id, { state: "discarded", reason: "user" });
  return { ok: true };
}

// ── Debug ────────────────────────────────────────────────────────────────────

/** Re-run the first favourite notification from scratch (bypasses dedup). */
export async function debugForce({ queue }) {
  const notifs = await vinted.allNotifications();
  const n = notifs.find((x) => x.entry_type === 20);
  if (!n) return { ok: false, error: "no_favourite_notification", count: notifs.length };
  const f = parseFavourite(n);
  await scheduler.cancel(SEND_JOB, f.notificationId);
  await locked(async () => {
    const all = await getLeads();
    delete all[f.notificationId];
    await chrome.storage.local.set({ [LEADS_KEY]: all });
  });
  await markEventSeen(f.notificationId, "lead");
  let lead = await updateLead(f.notificationId, { itemId: f.itemId, buyerId: f.buyerId, likedAt: f.likedAt, titleHint: f.titleHint, state: "detected", tries: 0, createdAt: Date.now() });
  lead = await enrich(lead);
  if (lead.state === "skipped") return { ok: false, lead };
  await scheduler.cancel(SEND_JOB, lead.id);
  return { ok: true, lead: await sendLead(lead.id, null, { forceApproval: queue }) };
}

// ── Views ────────────────────────────────────────────────────────────────────

/** Newest first. */
export function sortedLeads(all) {
  return Object.values(all).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export const isTerminal = (lead) => TERMINAL.has(lead.state);
