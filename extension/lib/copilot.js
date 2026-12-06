/**
 * copilot.js — the reply co-pilot (H1-04).
 *
 * Draft loop: `conversation.awaiting_seller` (H1-01) and `facts.updated` (H1-03)
 * bus events → gather item, buyer, the cached thread, facts, the open offer and
 * (for price talk only) Vinted's seller offer bounds → POST next-action → store
 * a draft per conversation in `replyDrafts`.
 *
 * Sending: every reply is one `message.reply` action through the guard, keyed
 * `reply:${convId}:${basedOnMsgId}`, so at most one reply goes out per buyer
 * message. A draft is sent automatically only when it's auto-eligible (see
 * autoEligibility) and after a human delay (one-shot `reply:<convId>`); typing
 * in that conversation on Vinted cancels it. Everything else waits in the Inbox
 * tab. Right before sending, the thread is re-read: a newer buyer message
 * regenerates the draft, a reply you sent yourself discards it.
 */
import { guard } from "./guard.js";
import * as scheduler from "./scheduler.js";
import { vinted, vintedWrites } from "./vinted-client.js";
import { getItem, getMe } from "./items.js";
import { getBuyer } from "./buyers.js";
import { getConversation, lastHumanMessage, currentOpenOffer } from "./messages.js";
import { getConversations, getThreads, saveThread, patchConversation } from "./conversations.js";
import { nextAction, appendMessages, BackendError } from "./backend-client.js";
import { factsForRequest } from "./facts.js";
import { getSettings, voiceExamples } from "./storage.js";
import { emit, drain } from "./bus.js";
import { offerTypeFor, offerAutoEligible } from "./offer-policy.js";

const MIN = 60_000;
export const DRAFTS_KEY = "replyDrafts";
export const REPLY_JOB = "reply";
export const MAX_DRAFTS_PER_RUN = 5;
export const AUTO_MIN_CONFIDENCE = 0.8;
export const AUTO_INTENTS = new Set(["question", "availability", "logistics", "smalltalk"]);
export const AUTO_ACTIONS = new Set(["reply"]);
export const OFFER_ACTIONS = new Set(["reply_and_offer", "accept_offer", "counter_offer", "decline_offer", "reserve"]);
const OPEN_STATES = new Set(["awaiting_seller", "negotiating"]);
const DONE = new Set(["sent", "dismissed", "discarded"]);
const PRICE_TALK = /£\s?\d|\b\d{1,4}(?:\.\d{1,2})?\s?(?:quid|pounds?|gbp)\b|\b(?:lowest|discount|offer|cheaper|deal|knock|bundle|would you (?:take|do|accept)|could you do|can you do)\b/i;

let chain = Promise.resolve();
const locked = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};
const jitter = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo));

export const replyKey = (convId, basedOnMsgId) => `reply:${convId}:${basedOnMsgId}`;

// ── Auto-eligibility (pure) ──────────────────────────────────────────────────

/**
 * { auto, wouldAuto, reason }. wouldAuto ignores the mode (used in dry run to
 * log what auto would have sent). Auto only when every rule holds:
 * mode auto, no human needed, confidence ≥ 0.8, action `reply`, intent
 * question (with no missing facts) / availability / logistics / smalltalk.
 */
export function autoEligibility(d, mode) {
  let reason = null;
  if (!d || !d.replyText) reason = "no_text";
  else if (d.needsHuman) reason = "needs_human";
  else if (!(Number(d.confidence) >= AUTO_MIN_CONFIDENCE)) reason = "low_confidence";
  else if (!AUTO_ACTIONS.has(d.action)) reason = "action_not_allowed";
  else if (!AUTO_INTENTS.has(d.intent)) reason = "intent_not_allowed";
  else if (d.intent === "question" && (d.missingFacts || []).length) reason = "missing_facts";
  const wouldAuto = reason === null;
  if (wouldAuto && mode !== "auto") reason = `mode_${mode}`;
  return { auto: wouldAuto && mode === "auto", wouldAuto, reason };
}

// ── Store ────────────────────────────────────────────────────────────────────

export async function getDrafts() {
  return (await chrome.storage.local.get(DRAFTS_KEY))[DRAFTS_KEY] || {};
}

export async function getDraft(convId) {
  return (await getDrafts())[String(convId)] || null;
}

function putDraft(convId, patch, { replace = false } = {}) {
  return locked(async () => {
    const all = await getDrafts();
    const id = String(convId);
    all[id] = replace ? { ...patch, convId: id, updatedAt: Date.now() } : { ...(all[id] || {}), ...patch, convId: id, updatedAt: Date.now() };
    // Keep the store small: finished drafts older than 14 days go.
    const cutoff = Date.now() - 14 * 24 * 60 * MIN;
    for (const [k, v] of Object.entries(all)) if (DONE.has(v.state) && (v.updatedAt || 0) < cutoff) delete all[k];
    await chrome.storage.local.set({ [DRAFTS_KEY]: all });
    return all[id];
  });
}

async function closeDraft(convId, state, reason) {
  await scheduler.cancel(REPLY_JOB, convId);
  return putDraft(convId, { state, reason, sendAt: null });
}

// ── Inputs ───────────────────────────────────────────────────────────────────

/** Seller settings for next-action (H1-05 adds per-item overrides). */
export function sellerParams(settings, itemId = null) {
  const o = (itemId && settings.itemOverrides?.[itemId]) || {};
  const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
  const seller = {
    floor_pct: clamp(o.floorPct ?? settings.globalFloorPct, 50, 100, 75),
    auto_accept_pct: clamp(o.autoAcceptPct ?? settings.autoAcceptPct, 50, 100, 95),
    persona: (settings.persona || "").trim() || null,
    max_concessions: clamp(settings.maxConcessions, 0, 10, 3),
    round_to: [0, 0.5, 1, 5].includes(Number(settings.roundTo)) ? Number(settings.roundTo) : 0.5,
  };
  if (Array.isArray(settings.bundleTiers) && settings.bundleTiers.length) seller.bundle_tiers = settings.bundleTiers;
  const voice = voiceExamples(settings);
  if (voice) seller.voice_examples = voice;
  return seller;
}

/** Vinted's allowed seller offer range for a transaction, in pounds, or null. */
export async function offerBounds(transactionId) {
  if (!transactionId) return null;
  try {
    const o = (await vinted.sellerOfferOptions(transactionId))?.seller_offer_options;
    const min = Number(o?.min_price?.amount);
    const max = Number(o?.max_price?.amount);
    return Number.isFinite(min) && Number.isFinite(max) && max > 0 ? { min_price: min, max_price: max } : null;
  } catch (e) {
    if (e?.name === "GuardBlockedError") throw e;
    console.warn(`[Haggle] seller offer options for ${transactionId}:`, e.message);
    return null;
  }
}

const wireMsgs = (msgs) => msgs.slice(-60).map(({ id, conversationId, senderId, role, kind, text, createdAt, offer }) =>
  ({ id, conversationId, senderId, role, kind, text: text || "", createdAt, ...(offer ? { offer } : {}) }));

async function threadFor(convId, { fresh = false } = {}) {
  const cached = (await getThreads())[convId];
  if (cached && !fresh) return cached;
  const conv = await getConversation(convId);
  await saveThread(conv);
  return (await getThreads())[convId];
}

// ── Draft ────────────────────────────────────────────────────────────────────

/**
 * Draft (or redraft with force) the reply for one conversation. Returns the
 * draft, or null when there's nothing to answer. Throws on Vinted/guard trouble.
 */
export async function draftFor(convId, { force = false } = {}) {
  convId = String(convId);
  const status = await guard.getStatus();
  const mode = status.modes?.["message.reply"] || "dry_run";
  if (mode === "off") return null;
  const conv = (await getConversations())[convId];
  if (!conv || !OPEN_STATES.has(conv.state)) return null;

  const thread = await threadFor(convId);
  const msgs = thread?.messages || [];
  const last = lastHumanMessage(msgs);
  const open = currentOpenOffer(msgs);
  if (!last || (last.role !== "buyer" && open?.direction !== "buyer")) return null;
  const lastBuyer = [...msgs].reverse().find((m) => m.role === "buyer");
  const basedOnMsgId = lastBuyer?.id || last.id;

  const existing = await getDraft(convId);
  if (existing && existing.basedOnMsgId === basedOnMsgId && !force && existing.state !== "error") return existing;
  if (existing?.state === "scheduled") await scheduler.cancel(REPLY_JOB, convId);

  const itemId = String(thread.itemIds?.[0] || conv.itemIds?.[0] || "");
  const base = { convId, basedOnMsgId, itemId, buyerId: conv.buyerId, buyerLogin: conv.buyerLogin || thread.buyerLogin || null, createdAt: Date.now() };
  const fail = (error) => putDraft(convId, { ...base, state: "error", error }, { replace: true });
  if (!itemId) return fail("no_item");

  const settings = await getSettings();
  if (!settings.api_key) return fail("no_api_key");
  const r = await getItem(itemId);
  if (!r.ok) return fail(r.reason || "item_unavailable");
  const item = r.item;
  const buyer = await getBuyer(conv.buyerId);
  const seller = sellerParams(settings, itemId);
  const transactionId = thread.transactionId || conv.transactionId || null;
  const body = {
    item, buyer, messages: wireMsgs(msgs), facts: await factsForRequest(itemId), seller,
    open_offer: open ? { direction: open.direction, price: open.price, ...(open.offerRequestId ? { offer_request_id: open.offerRequestId } : {}) } : null,
    transaction_id: transactionId,
  };
  // Vinted's offer range costs a read: only for price talk (open offer, or a price/discount in the text),
  // or after the classifier says haggle/ready_to_buy.
  let bounds = transactionId && (open || PRICE_TALK.test(lastBuyer?.text || "")) ? await offerBounds(transactionId) : null;
  let res;
  try {
    res = await nextAction({ apiKey: settings.api_key, conversationId: convId, body: { ...body, offer_bounds: bounds } });
    if (!bounds && transactionId && ["haggle", "ready_to_buy"].includes(res.intent) && res.offer_price != null) {
      bounds = await offerBounds(transactionId);
      if (bounds) res = await nextAction({ apiKey: settings.api_key, conversationId: convId, body: { ...body, offer_bounds: bounds } });
    }
  } catch (e) {
    if (e instanceof BackendError) return fail(e.status === 401 ? "invalid_api_key" : `backend:${e.code}`);
    throw e;
  }

  const floorPrice = Math.round(item.price * seller.floor_pct) / 100;
  const draft = {
    ...base,
    intent: res.intent, subIntents: res.sub_intents || [], action: res.action,
    replyText: res.reply_text || "", offerPrice: res.offer_price ?? null,
    missingFacts: res.missing_facts || [], needsHuman: !!res.needs_human, humanReason: res.human_reason || null,
    confidence: res.confidence ?? null, reasoning: res.reasoning || "", draftId: res.draft_id || null,
    promptVersion: res.prompt_version || null, transactionId, openOffer: open,
    listPrice: item.price, floorPrice,
    minPrice: Math.max(floorPrice, bounds?.min_price ?? 0), maxPrice: Math.min(item.price, bounds?.max_price ?? Infinity),
    item: { title: item.title, price: item.price, photo: item.photos?.[0] || item.photo || null },
    error: null, reason: null, sendAt: null,
  };
  let elig = autoEligibility(draft, mode);
  let schedMode = mode;
  // H1-05: offer, accept, decline and reserve drafts follow their own guard type's mode and rules.
  const offerType = offerTypeFor(draft.action, open);
  if (offerType) {
    const omode = status.modes?.[offerType] || "dry_run";
    const ok = !draft.needsHuman && omode !== "off" && offerAutoEligible({
      action: draft.action, price: draft.offerPrice ?? open?.price, listPrice: item.price,
      floorPct: seller.floor_pct, autoAcceptPct: seller.auto_accept_pct, confidence: draft.confidence,
    });
    elig = { auto: ok && omode === "auto", wouldAuto: ok, reason: ok ? (omode === "auto" ? null : `mode_${omode}`) : "offer_needs_approval" };
    draft.withOffer = true;
    draft.offerType = offerType;
    schedMode = omode;
  }
  draft.eligibility = elig;
  if (draft.action === "no_action" || !draft.replyText) {
    draft.state = draft.needsHuman ? "needs_you" : "no_action";
    return putDraft(convId, draft, { replace: true });
  }
  if (elig.auto || (schedMode === "dry_run" && elig.wouldAuto)) {
    draft.state = "scheduled";
    draft.sendAt = Date.now() + guard.humanDelay("message.reply");
    const saved = await putDraft(convId, draft, { replace: true });
    await scheduler.at(REPLY_JOB, convId, draft.sendAt, { convId, basedOnMsgId });
    return saved;
  }
  draft.state = "ready";
  return putDraft(convId, draft, { replace: true });
}

// ── Event loop ───────────────────────────────────────────────────────────────

/** Discard drafts the seller answered on Vinted themselves (H1-01 saw them speak last). */
export async function reconcile() {
  const convs = await getConversations();
  const out = [];
  for (const d of Object.values(await getDrafts())) {
    if (DONE.has(d.state) || d.state === "dry_run") continue;
    const c = convs[d.convId];
    if (c && c.lastRole === "seller" && c.lastMsgId !== d.sentMsgId) {
      await closeDraft(d.convId, "discarded", "you_replied");
      out.push(d.convId);
    }
  }
  return out;
}

/**
 * Drain the bus and (re)draft. At most MAX_DRAFTS_PER_RUN drafts per run; the
 * rest are re-queued for the next run. Returns { drafted, discarded, deferred }.
 */
export async function processEvents() {
  const discarded = await reconcile();
  const todo = new Map(); // convId → force
  for (const ev of await drain("conversation.awaiting_seller")) if (ev.data?.convId) todo.set(String(ev.data.convId), !!ev.data.force);
  const facts = await drain("facts.updated");
  if (facts.length) {
    for (const d of Object.values(await getDrafts())) {
      if (DONE.has(d.state) || d.state === "dry_run") continue;
      const hit = facts.some((ev) => (ev.data?.itemId === "*" || ev.data?.itemId === d.itemId) && (d.action === "ask_seller" || (d.missingFacts || []).includes(ev.data?.key)));
      if (hit) todo.set(d.convId, true);
    }
  }
  const drafted = [];
  const ids = [...todo.keys()];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (drafted.length >= MAX_DRAFTS_PER_RUN) {
      for (const rest of ids.slice(i)) await emit("conversation.awaiting_seller", { convId: rest, force: todo.get(rest) });
      return { drafted, discarded, deferred: ids.length - i };
    }
    try {
      const d = await draftFor(id, { force: todo.get(id) });
      if (d) drafted.push(id);
    } catch (e) {
      console.warn(`[Haggle] draft for ${id} failed, will retry:`, e.message);
      for (const rest of ids.slice(i)) await emit("conversation.awaiting_seller", { convId: rest, force: todo.get(rest) });
      return { drafted, discarded, deferred: ids.length - i, error: e.message };
    }
  }
  return { drafted, discarded, deferred: 0 };
}

// ── Send ─────────────────────────────────────────────────────────────────────

let offerExecutor = null;
/** H1-05 plugs in the offer step: fn({draft, price, approved}) → {ok, error?}. Runs before the text. */
export function setOfferExecutor(fn) {
  offerExecutor = fn;
}

/**
 * Send a draft. `approved` = the seller pressed Send (skips only the guard's approve step);
 * `text` = the edited text; `offerPrice` = Send + offer (handed to H1-05 first).
 * Returns { ok, dryRun?, error? }.
 */
export async function sendDraft(convId, { text = null, approved = false, offerPrice = null, withOffer = false, ctx = null } = {}) {
  convId = String(convId);
  const d = await getDraft(convId);
  if (!d || DONE.has(d.state)) return { ok: false, error: d ? `already_${d.state}` : "no_draft" };
  const finalText = (typeof text === "string" && text.trim()) || d.replyText;
  if (!finalText) return { ok: false, error: "no_text" };
  const edited = finalText !== d.replyText;
  // The Vinted offer step runs first: on an approved "Send + offer", or on an automatic offer draft.
  const offerStep = !d.offerDone && (approved ? (withOffer || offerPrice != null) : !!d.withOffer);

  const status = await guard.getStatus();
  const mode = status.modes?.["message.reply"] || "dry_run";
  if (!approved && !offerStep && mode === "approve") {
    await putDraft(convId, { state: "ready", sendAt: null, reason: d.offerDone ? "offer_sent" : "mode_approve" });
    return { ok: false, error: "needs_approval" };
  }
  if (!approved && !offerStep && !d.offerDone && mode === "auto" && !autoEligibility(d, mode).auto) {
    await putDraft(convId, { state: "ready", sendAt: null });
    return { ok: false, error: "not_auto_eligible" };
  }

  // Re-check the thread right before sending (one read).
  let conv;
  try {
    conv = await getConversation(convId);
    await saveThread(conv);
  } catch (e) {
    if (ctx) {
      const wait = e?.retryAfterMs != null ? e.retryAfterMs + jitter(MIN, 5 * MIN) : jitter(10 * MIN, 20 * MIN);
      await putDraft(convId, { state: "scheduled", sendAt: Date.now() + wait, reason: e?.reason || "recheck_failed" });
      await ctx.reschedule(Date.now() + wait);
    }
    return { ok: false, error: `recheck_failed:${e?.reason || e?.kind || e?.message}` };
  }
  // After our own offer step, that offer (and Vinted's system lines) aren't "you replied".
  const msgsForCheck = d.offerDone ? conv.messages.filter((m) => !(m.role === "seller" && m.kind === "offer")) : conv.messages;
  const last = lastHumanMessage(msgsForCheck);
  const lastBuyer = [...conv.messages].reverse().find((m) => m.role === "buyer");
  if (last?.role === "seller") {
    await closeDraft(convId, "discarded", "you_replied");
    await patchConversation(convId, { lastRole: "seller", state: "awaiting_buyer" });
    return { ok: false, error: "you_replied" };
  }
  if (lastBuyer && lastBuyer.id !== d.basedOnMsgId) {
    await closeDraft(convId, "stale", "new_buyer_message");
    await emit("conversation.awaiting_seller", { convId, force: true });
    return { ok: false, error: "new_buyer_message" };
  }

  if (offerStep) {
    if (!offerExecutor) return { ok: false, error: "offers_unavailable" };
    const o = await offerExecutor({ draft: d, price: offerPrice != null ? Number(offerPrice) : null, approved });
    if (!o?.ok) {
      // The text talks about the offer: never send it on its own. Back to the seller with the reason.
      if (ctx && o?.retryAfterMs != null) {
        const when = Date.now() + o.retryAfterMs + jitter(MIN, 5 * MIN);
        await putDraft(convId, { state: "scheduled", sendAt: when, reason: o.error });
        await ctx.reschedule(when);
      } else {
        await putDraft(convId, { state: "ready", sendAt: null, reason: o?.error || "offer_failed", error: `Offer not sent: ${o?.error || "failed"}` });
      }
      return { ok: false, error: o?.error || "offer_failed" };
    }
    if (!o.dryRun && !o.skipped) {
      // The text follows 35–60 s later as its own message.reply action (the guard's global gap is 30 s).
      const when = Date.now() + jitter(35_000, 60_000);
      await putDraft(convId, {
        state: "scheduled", sendAt: when, reason: "after_offer", offerDone: true, offerResult: o,
        pendingText: finalText, pendingApproved: approved, error: null,
      });
      await scheduler.at(REPLY_JOB, convId, when, { convId, basedOnMsgId: d.basedOnMsgId });
      return { ok: true, offer: true, dryRun: false, textAt: when };
    }
    await putDraft(convId, { offerDone: true, offerResult: o });
  }

  const who = d.buyerLogin || conv.buyerLogin || "buyer";
  const res = await guard.run(
    {
      type: "message.reply",
      key: replyKey(convId, d.basedOnMsgId),
      summary: `Reply to ${who} about ${d.item?.title || d.itemId}`,
      payload: { convId, text: finalText, draftId: d.draftId, intent: d.intent, action: d.action, edited },
      source: { kind: "reply", id: convId },
      execute: async () => {
        const sent = await vintedWrites.sendReply({ conversationId: convId, text: finalText });
        if (sent.status === "needs_human") {
          throw Object.assign(new Error("Vinted flagged personal data; send this one yourself"), { kind: "needs_human" });
        }
        return { messageId: sent.id };
      },
    },
    // The text after a dry-run offer is only logged too: it talks about an offer that was never made.
    { approved, dryRun: !!(await getDraft(convId))?.offerResult?.dryRun },
  );

  switch (res.status) {
    case "executed": {
      const messageId = res.result?.messageId || null;
      const sentAt = new Date().toISOString();
      await putDraft(convId, { state: "sent", sentAt: Date.now(), sentText: finalText, edited, sentMsgId: messageId, sendAt: null, auditId: res.auditId });
      await patchConversation(convId, { state: "awaiting_buyer", lastRole: "seller", lastSellerMsgAt: sentAt, lastMsgId: messageId });
      await appendSent(d, { messageId, text: finalText, edited, sentAt });
      return { ok: true };
    }
    case "dry_run":
      await putDraft(convId, { state: "dry_run", sendAt: null, dryRunText: finalText, auditId: res.auditId });
      return { ok: true, dryRun: true };
    case "blocked":
      if (res.reason === "duplicate") {
        await putDraft(convId, { state: "sent", sendAt: null, reason: "duplicate" });
        return { ok: false, error: "already_sent" };
      }
      if (ctx && res.retryAfterMs != null) {
        const when = Date.now() + res.retryAfterMs + jitter(MIN, 5 * MIN);
        await putDraft(convId, { state: "scheduled", sendAt: when, reason: res.reason });
        await ctx.reschedule(when);
        return { ok: false, error: `blocked:${res.reason}` };
      }
      await putDraft(convId, { state: "ready", sendAt: null, reason: res.reason });
      return { ok: false, error: `blocked:${res.reason}` };
    case "queued_for_approval":
      await putDraft(convId, { state: "ready", sendAt: null, reason: "mode_approve" });
      return { ok: false, error: "needs_approval" };
    default:
      await putDraft(convId, { state: "ready", sendAt: null, reason: res.reason, error: res.error?.message || res.reason });
      return { ok: false, error: res.reason || "failed" };
  }
}

/** POST /v2/messages/append for a sent reply (best-effort: never fails the send). */
async function appendSent(d, { messageId, text, edited, sentAt }) {
  if (!messageId) return;
  try {
    const settings = await getSettings();
    if (!settings.api_key) return;
    const me = await getMe();
    await appendMessages({
      apiKey: settings.api_key,
      messages: [{ id: messageId, conversationId: d.convId, senderId: String(me.id), role: "seller", kind: "text", text, createdAt: sentAt }],
      generated_by: "haggle", edited, draft_id: d.draftId || null,
    });
  } catch (e) {
    console.warn("[Haggle] append sent reply:", e.message);
  }
}

// ── User actions ─────────────────────────────────────────────────────────────

export async function dismiss(convId) {
  const d = await getDraft(convId);
  if (!d) return { ok: false, error: "no_draft" };
  await closeDraft(convId, "dismissed", "user");
  return { ok: true };
}

export async function regenerate(convId) {
  const d = await draftFor(convId, { force: true });
  return d ? { ok: true, draft: d } : { ok: false, error: "nothing_to_answer" };
}

/** The seller started typing in this conversation on Vinted: a scheduled auto-send is cancelled. */
export async function userComposing(convId) {
  const d = await getDraft(convId);
  if (!d || d.state !== "scheduled") return { ok: true, cancelled: false };
  // The offer already went out: the text waits for the seller rather than racing them.
  await scheduler.cancel(REPLY_JOB, String(convId));
  await putDraft(convId, { state: "ready", sendAt: null, reason: "composing" });
  return { ok: true, cancelled: true };
}

/** The reply one-shot. */
export async function runScheduledReply(ctx) {
  const convId = ctx.payload?.convId || ctx.id;
  const d = await getDraft(convId);
  if (!d || d.state !== "scheduled" || (ctx.payload?.basedOnMsgId && d.basedOnMsgId !== ctx.payload.basedOnMsgId)) return null;
  if (d.offerDone && d.pendingText) return sendDraft(convId, { ctx, text: d.pendingText, approved: !!d.pendingApproved });
  return sendDraft(convId, { ctx });
}
