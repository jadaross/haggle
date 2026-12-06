/**
 * ladder.js — the favourite follow-up ladder (H1-06).
 *
 *   opener (leads.js)  ──36 h ± 2 h, buyer silent──▶  private offer (offer.send) ──35–60 s──▶ short note
 *
 * Planned by the leads after-send hook as one-shot `ladder:<leadId>:offer`. The step
 * runs only if, at that moment: the lead is still `sent` (the buyer never replied), the
 * conversation is still awaiting the buyer with no newer message from either side, the
 * item is active, the buyer probably still favourites it (heuristic below), it's the
 * first ladder for this buyer + item, and the touch caps allow it (lib/touches.js).
 *
 * Price = max(floor, list × (1 − discountPct), Vinted min_price), capped at the list
 * price, rounded to the seller's step (lib/offer-policy.js clampOffer, fresh
 * seller_options read). A bundle lead offers on its dearest item, or not at all when
 * the seller has bundle tiers (the discount applies at checkout).
 *
 * Cancelled early by the inbox watcher (lib/conversations.js onLeadConversation):
 * any buyer message, seller message, sale or reservation.
 *
 * Un-favourite heuristic: Vinted has no "who favourited" list. If the item's
 * favourite count is lower than (count when the opener went out + favourites
 * detected since), someone un-favourited it; we assume it may be this buyer and skip.
 */
import { guard } from "./guard.js";
import * as scheduler from "./scheduler.js";
import { vintedWrites } from "./vinted-client.js";
import { getItem } from "./items.js";
import { getBuyer } from "./buyers.js";
import { getConversation } from "./messages.js";
import { getConversations, onLeadConversation } from "./conversations.js";
import { getLead, getLeads, updateLead, onOpenerSent, leadItemIds, bundleTiers } from "./leads.js";
import { draftLead, upsertOffers } from "./backend-client.js";
import { getSettings } from "./storage.js";
import { clampOffer, offerAutoEligible } from "./offer-policy.js";
import { offerBounds, sellerParams } from "./copilot.js";
import { touchCapReason, recordTouch } from "./touches.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const LADDER_JOB = "ladder";
export const DEFAULT_LADDER = [{ step: "offer", afterHours: 36, discountPct: 10 }];
const ACTIVE = new Set(["scheduled", "awaiting_approval"]);
const BUYER_SILENT = new Set(["awaiting_buyer", "opened"]);
const jitter = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo));
const money = (n) => `£${Number(n).toFixed(2)}`;
export const ladderKey = (leadId) => `ladder:${leadId}:offer`;

/** The offer step from settings (null = off). `[]` turns the ladder off. */
export function offerStep(settings) {
  const steps = Array.isArray(settings.favouriteLadder) ? settings.favouriteLadder : DEFAULT_LADDER;
  const s = steps.find((x) => x?.step === "offer");
  if (!s) return null;
  const afterHours = Number(s.afterHours);
  const discountPct = Number(s.discountPct);
  if (!(afterHours >= 1) || !(discountPct > 0 && discountPct < 50)) return null;
  return { afterHours, discountPct };
}

async function patchLadder(leadId, patch) {
  const lead = await getLead(leadId);
  return updateLead(leadId, { ladder: { ...(lead?.ladder || {}), ...patch, updatedAt: Date.now() } });
}

// ── Planning (after the opener) ──────────────────────────────────────────────

export async function scheduleLadder(lead) {
  if (lead.ladder) return lead; // one ladder per lead
  const step = offerStep(await getSettings());
  if (!step) return lead;
  // First offer ladder for this buyer on any of these items.
  const ids = new Set(leadItemIds(lead));
  const earlier = Object.values(await getLeads()).find(
    (l) => l.id !== lead.id && String(l.buyerId) === String(lead.buyerId) && l.ladder && leadItemIds(l).some((i) => ids.has(i)),
  );
  if (earlier) return patchLadder(lead.id, { state: "skipped", reason: "ladder_exists" });
  const at = (lead.sentAt || Date.now()) + step.afterHours * HOUR + jitter(-2 * HOUR, 2 * HOUR);
  await scheduler.at(LADDER_JOB, `${lead.id}:offer`, at, { leadId: lead.id, step: "offer" });
  return patchLadder(lead.id, { state: "scheduled", step: "offer", at, discountPct: step.discountPct, dryRun: !!lead.dryRun });
}

/** Cancel the remaining steps (no-op unless one is pending). */
export async function cancelLadder(leadId, reason) {
  const lead = await getLead(leadId);
  if (!lead?.ladder || !ACTIVE.has(lead.ladder.state)) return lead;
  await scheduler.cancel(LADDER_JOB, `${leadId}:offer`);
  await scheduler.cancel(LADDER_JOB, `${leadId}:note`);
  await guard.removeApproval(ladderKey(leadId));
  return patchLadder(leadId, { state: "cancelled", reason, endedAt: Date.now() });
}

// ── The offer step ───────────────────────────────────────────────────────────

/** The alarm handler for `ladder:<leadId>:offer` and `ladder:<leadId>:note`. */
export async function runLadder(ctx) {
  const p = ctx.payload || {};
  const leadId = p.leadId || String(ctx.id).replace(/:(offer|note)$/, "");
  if (p.step === "note" || String(ctx.id).endsWith(":note")) return sendNote(leadId, p);
  return runOffer(leadId, { ctx });
}

async function later(leadId, ctx, ms, reason) {
  const when = Date.now() + ms;
  if (ctx?.reschedule) await ctx.reschedule(when);
  else await scheduler.at(LADDER_JOB, `${leadId}:offer`, when, { leadId, step: "offer" });
  return patchLadder(leadId, { state: "scheduled", at: when, waitReason: reason });
}

/**
 * Run (or re-run, when the seller approves) the offer step.
 * → the updated lead; `lead.ladder.state` ∈ offer_sent | dry_run | awaiting_approval | cancelled | scheduled | failed.
 */
export async function runOffer(leadId, { ctx = null, approved = false } = {}) {
  let lead = await getLead(leadId);
  const l = lead?.ladder;
  if (!l || !(l.state === "scheduled" || (approved && l.state === "awaiting_approval"))) return lead;
  if (lead.state !== "sent") return cancelLadder(leadId, `lead_${lead.state}`);

  const settings = await getSettings();
  const step = offerStep(settings);
  if (!step) return cancelLadder(leadId, "ladder_off");
  const status = await guard.getStatus();
  const mode = status.modes?.["offer.send"] || "dry_run";
  if (mode === "off") return cancelLadder(leadId, "mode_off");

  // Re-check everything; a failed read never sends.
  let item, tid = lead.transactionId || null;
  try {
    if (lead.kind === "bundle" && (await bundleTiers(settings)).length) return cancelLadder(leadId, "bundle_tier_active");
    const r = await getItem(lead.itemId);
    if (!r.ok) return cancelLadder(leadId, r.reason);
    item = r.item;
    if (item.isClosed) return cancelLadder(leadId, "item_sold");
    if (item.isReserved) return cancelLadder(leadId, "item_reserved");
    if (item.isHidden) return cancelLadder(leadId, "item_hidden");

    const conv = lead.conversationId ? (await getConversations())[lead.conversationId] : null;
    if (conv && !BUYER_SILENT.has(conv.state)) return cancelLadder(leadId, `conversation_${conv.state}`);
    if (lead.conversationId) {
      const thread = await getConversation(lead.conversationId);
      // Anything after the opener (ours is skipped by id; 5 min of slack for clock skew).
      const after = (thread.messages || []).filter(
        (m) => (m.role === "buyer" || m.role === "seller") && String(m.id) !== String(lead.sentMessageId)
          && Date.parse(m.createdAt) > (lead.sentAt || 0) + (m.role === "seller" ? 5 * MIN : 0),
      );
      if (after.some((m) => m.role === "buyer")) return cancelLadder(leadId, "buyer_replied");
      if (after.some((m) => m.role === "seller")) return cancelLadder(leadId, "you_messaged");
      tid = thread.transactionId || tid;
    }

    if (lead.favCountAtSend != null && item.favouriteCount != null) {
      const since = Object.values(await getLeads()).filter(
        (x) => x.id !== lead.id && leadItemIds(x).includes(String(lead.itemId)) && (x.createdAt || 0) > (lead.sentAt || 0),
      ).length;
      if (item.favouriteCount < lead.favCountAtSend + since) return cancelLadder(leadId, "maybe_unfavourited");
    }

    const cap = await touchCapReason(lead.buyerId, [lead.itemId]);
    if (cap) return cancelLadder(leadId, cap);

    const seller = sellerParams(settings, lead.itemId);
    const bounds = tid ? await offerBounds(tid) : null; // fresh, right before the write
    const want = item.price * (1 - step.discountPct / 100);
    const price = clampOffer(want, { listPrice: item.price, floorPct: seller.floor_pct, bounds, roundTo: seller.round_to });
    if (price == null || price >= item.price - 0.005) return cancelLadder(leadId, "no_valid_price");

    // Auto only when it clears the same bar as any proactive offer (floor + 5 points).
    if (!approved && mode === "auto" && !offerAutoEligible({ action: "reply_and_offer", price, listPrice: item.price, floorPct: seller.floor_pct, confidence: 1 })) {
      return patchLadder(leadId, { state: "awaiting_approval", price, listPrice: item.price, reason: "not_auto_eligible" });
    }

    // No real opener (dry run) or no transaction yet: the offer can only be logged.
    const logOnly = !!lead.dryRun || !tid;
    const res = await guard.run(
      {
        type: "offer.send",
        key: ladderKey(leadId),
        summary: `Follow-up offer ${money(price)} (was ${money(item.price)}) to ${lead.buyer?.login || lead.buyerId} on ${item.title}`,
        payload: { leadId, transactionId: tid, itemId: lead.itemId, price },
        source: { kind: "ladder", id: leadId },
        execute: () => vintedWrites.sendOffer({ transactionId: tid, price }),
      },
      { approved, dryRun: logOnly },
    );

    switch (res.status) {
      case "executed": {
        await recordTouch({ buyerId: lead.buyerId, itemIds: [lead.itemId], kind: "ladder_offer" });
        await recordOffer(lead, tid, price);
        const noteAt = Date.now() + jitter(35_000, 60_000);
        await scheduler.at(LADDER_JOB, `${leadId}:note`, noteAt, { leadId, step: "note", price });
        return patchLadder(leadId, { state: "offer_sent", price, listPrice: item.price, offerAt: Date.now(), noteAt });
      }
      case "dry_run":
        return patchLadder(leadId, { state: "dry_run", price, listPrice: item.price, offerAt: Date.now() });
      case "queued_for_approval":
        return patchLadder(leadId, { state: "awaiting_approval", price, listPrice: item.price, reason: "mode_approve" });
      case "blocked":
        if (res.reason === "duplicate") return patchLadder(leadId, { state: "offer_sent", price });
        if (res.reason === "mode_off") return cancelLadder(leadId, "mode_off");
        if (approved) return { ...(await getLead(leadId)), blocked: res.reason };
        return later(leadId, ctx, (res.retryAfterMs ?? HOUR) + jitter(MIN, 15 * MIN), res.reason);
      default:
        return patchLadder(leadId, { state: "failed", reason: res.reason || res.status });
    }
  } catch (err) {
    if (err?.name === "GuardBlockedError" && err.retryAfterMs != null) return later(leadId, ctx, err.retryAfterMs + jitter(MIN, 10 * MIN), err.reason);
    console.warn(`[Haggle] ladder ${leadId}: re-check failed, not sending:`, err?.message);
    const tries = (l.tries || 0) + 1;
    if (tries >= 3) return cancelLadder(leadId, "recheck_failed");
    await patchLadder(leadId, { tries });
    return later(leadId, ctx, 30 * MIN * tries + jitter(0, 10 * MIN), "recheck_failed");
  }
}

/** The note that follows a sent offer. Best-effort: the offer already stands on its own. */
async function sendNote(leadId, p) {
  const lead = await getLead(leadId);
  if (!lead?.ladder || lead.ladder.state !== "offer_sent" || lead.ladder.noteSent || !lead.conversationId) return lead;
  const settings = await getSettings();
  if (!settings.api_key) return lead;
  const price = Number(p.price ?? lead.ladder.price);
  let text;
  try {
    const [r, buyer] = await Promise.all([getItem(lead.itemId), getBuyer(lead.buyerId)]);
    if (!r.ok) return lead;
    const seller = sellerParams(settings, lead.itemId);
    const d = await draftLead({
      apiKey: settings.api_key, leadId: `${leadId}:offer_note`, item: r.item, buyer,
      seller: { floor_pct: seller.floor_pct, persona: seller.persona, ...(seller.voice_examples ? { voice_examples: seller.voice_examples } : {}) },
      variant: "offer_note", offerPrice: price,
    });
    text = d.message_text;
  } catch (e) {
    if (e?.name === "GuardBlockedError") throw e;
    console.warn(`[Haggle] ladder ${leadId}: no note (${e.message})`);
    return patchLadder(leadId, { noteSent: false, noteError: e.code || e.message });
  }
  const conversationId = lead.conversationId;
  const res = await guard.run(
    {
      type: "message.unsolicited",
      key: `ladder:${leadId}:note`,
      summary: `Note with the ${money(price)} offer to ${lead.buyer?.login || lead.buyerId}`,
      payload: { leadId, conversationId, text },
      source: { kind: "ladder", id: leadId },
      execute: () => vintedWrites.sendReply({ conversationId, text }),
    },
    { approved: true }, // part of the offer the seller (or auto mode) already let through
  );
  return patchLadder(leadId, { noteSent: res.status === "executed", noteStatus: res.status, noteText: text });
}

async function recordOffer(lead, tid, price) {
  try {
    const s = await getSettings();
    if (!s.api_key) return;
    await upsertOffers({
      apiKey: s.api_key,
      offers: [{ key: ladderKey(lead.id), conversationId: lead.conversationId || null, transactionId: tid, direction: "seller", action: "ladder_offer", price, currency: "GBP", status: "sent" }],
    });
  } catch (e) {
    console.warn("[Haggle] offers upsert:", e.message);
  }
}

// ── Seller actions (sidebar) ─────────────────────────────────────────────────

export async function approve(leadId) {
  const out = await runOffer(leadId, { approved: true });
  if (out?.blocked) return { ok: false, error: `blocked:${out.blocked}` };
  const st = out?.ladder?.state;
  if (st === "offer_sent" || st === "dry_run") {
    await guard.removeApproval(ladderKey(leadId));
    return { ok: true, dryRun: st === "dry_run" };
  }
  return { ok: false, error: out?.ladder?.reason || st || "not_found" };
}

export const discard = (leadId) => cancelLadder(leadId, "user").then(() => ({ ok: true }));

// ── Wiring ───────────────────────────────────────────────────────────────────

onOpenerSent(scheduleLadder);

/** Inbox watcher: any change other than "still waiting for the buyer" ends the ladder. */
onLeadConversation(async (lead, conv) => {
  if (!lead?.ladder || !ACTIVE.has(lead.ladder.state)) return;
  if (!BUYER_SILENT.has(conv.state)) return cancelLadder(lead.id, `conversation_${conv.state}`);
  const sellerAt = Date.parse(conv.lastSellerMsgAt || "");
  if (Number.isFinite(sellerAt) && sellerAt > (lead.sentAt || 0) + 5 * MIN) return cancelLadder(lead.id, "you_messaged");
});
