/**
 * negotiator.js — the offer executor (H1-05).
 *
 * Runs the Vinted step of a next-action draft (lib/copilot.js calls it through
 * setOfferExecutor, before the reply text):
 *   reply_and_offer → sendOffer                      (offer.send)
 *   counter_offer   → reject request + sendOffer     (offer.respond, one atomic action; "partial" if only the reject landed)
 *                     or sendOffer if there's no buyer request (offer.send)
 *   accept_offer    → accept the request              (offer.respond) or sendOffer at that price (offer.send)
 *   decline_offer   → reject the request              (offer.respond)
 *   reserve         → setReservation(true)            (reservation.set), auto-unreserve after 48 h if unpaid
 * Every seller price is re-clamped against a fresh seller_options read, the
 * floor and the list price (lib/offer-policy.js). Accepting below the floor is refused.
 */
import { guard } from "./guard.js";
import * as scheduler from "./scheduler.js";
import { vinted, vintedWrites } from "./vinted-client.js";
import { getSettings } from "./storage.js";
import { upsertOffers } from "./backend-client.js";
import { clampOffer, offerAutoEligible, offerTypeFor, EPS } from "./offer-policy.js";
import { offerBounds, sellerParams, setOfferExecutor } from "./copilot.js";

const HOUR = 3_600_000;
export const UNRESERVE_JOB = "unreserve";
export const RESERVE_HOLD_MS = 48 * HOUR;
const jitter = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo));

export const offerKey = (d) => `offer:${d.convId}:${d.basedOnMsgId}:${d.action}`;

/**
 * Execute the offer step for a draft. `price` = the seller's chosen price (slider) or the draft's.
 * → { ok, dryRun?, skipped?, price?, status?, error? }
 */
export async function executeOffer({ draft: d, price = null, approved = false }) {
  const open = d.openOffer || null;
  const type = offerTypeFor(d.action, open);
  if (!type) return { ok: true, skipped: true };
  const tid = d.transactionId;
  if (!tid) return { ok: false, error: "no_transaction" };

  const status = await guard.getStatus();
  const mode = status.modes?.[type] || "dry_run";
  if (mode === "off") return { ok: false, error: "mode_off" };

  const settings = await getSettings();
  const seller = sellerParams(settings, d.itemId);
  const listPrice = Number(d.listPrice);
  const request = open?.direction === "buyer" && open.offerRequestId ? open : null;
  const sends = d.action === "reply_and_offer" || d.action === "counter_offer" || (d.action === "accept_offer" && !request);

  let finalPrice = null;
  if (sends) {
    const bounds = await offerBounds(tid); // fresh read, right before the write
    finalPrice = clampOffer(price ?? d.offerPrice, { listPrice, floorPct: seller.floor_pct, bounds, roundTo: seller.round_to });
    if (finalPrice == null) return { ok: false, error: "no_valid_price" };
    if (d.action === "accept_offer" && open?.price != null && finalPrice < open.price - EPS) return { ok: false, error: "below_floor" };
  } else if (d.action === "accept_offer") {
    finalPrice = request.price;
    if (finalPrice < Math.ceil(listPrice * seller.floor_pct - 1e-6) / 100 - EPS) return { ok: false, error: "below_floor" };
  }

  if (!approved) {
    if (mode === "approve") return { ok: false, error: "needs_approval" };
    if (mode === "auto" && !offerAutoEligible({
      action: d.action, price: finalPrice, listPrice, floorPct: seller.floor_pct, autoAcceptPct: seller.auto_accept_pct, confidence: d.confidence,
    })) return { ok: false, error: "not_auto_eligible" };
  }

  const who = d.buyerLogin || "buyer";
  const what = d.item?.title || d.itemId;
  const money = (n) => `£${Number(n).toFixed(2)}`;
  const summary = {
    reply_and_offer: `Offer ${money(finalPrice)} to ${who} on ${what}`,
    counter_offer: request ? `Counter ${who}'s ${money(request.price)} with ${money(finalPrice)} on ${what}` : `Offer ${money(finalPrice)} to ${who} on ${what}`,
    accept_offer: request ? `Accept ${who}'s ${money(request.price)} on ${what}` : `Offer ${money(finalPrice)} to ${who} on ${what}`,
    decline_offer: `Decline ${who}'s ${money(request?.price)} on ${what}`,
    reserve: `Reserve ${what} for ${who}`,
  }[d.action];

  const execute = async () => {
    switch (d.action) {
      case "decline_offer":
        await vintedWrites.rejectOfferRequest({ transactionId: tid, offerRequestId: request.offerRequestId });
        return { declined: request.offerRequestId };
      case "accept_offer":
        if (request) {
          await vintedWrites.acceptOfferRequest({ transactionId: tid, offerRequestId: request.offerRequestId });
          return { accepted: request.offerRequestId, price: finalPrice };
        }
        return { offer: await vintedWrites.sendOffer({ transactionId: tid, price: finalPrice }), price: finalPrice };
      case "counter_offer":
        if (request) {
          await vintedWrites.rejectOfferRequest({ transactionId: tid, offerRequestId: request.offerRequestId });
          try {
            return { declined: request.offerRequestId, offer: await vintedWrites.sendOffer({ transactionId: tid, price: finalPrice }), price: finalPrice };
          } catch (e) {
            // The decline landed but the new offer didn't: the guard records "partial" and alerts the seller.
            throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial: { declined: request.offerRequestId, offerFailed: true } });
          }
        }
        return { offer: await vintedWrites.sendOffer({ transactionId: tid, price: finalPrice }), price: finalPrice };
      case "reserve":
        await vintedWrites.setReservation({ transactionId: tid, reserved: true });
        return { reserved: true };
      default:
        return { offer: await vintedWrites.sendOffer({ transactionId: tid, price: finalPrice }), price: finalPrice };
    }
  };

  const res = await guard.run(
    {
      type, key: offerKey(d), summary,
      payload: { convId: d.convId, transactionId: tid, action: d.action, price: finalPrice, offerRequestId: request?.offerRequestId || null },
      source: { kind: "offer", id: d.convId },
      execute,
    },
    { approved },
  );

  switch (res.status) {
    case "executed":
      await record(d, { price: finalPrice, request });
      if (d.action === "reserve") await scheduleUnreserve(d);
      return { ok: true, price: finalPrice, status: "executed" };
    case "dry_run":
      return { ok: true, dryRun: true, price: finalPrice, status: "dry_run" };
    case "partial":
      await record(d, { price: finalPrice, request, partial: true });
      return { ok: false, error: "partial", status: "partial" };
    case "queued_for_approval":
      return { ok: false, error: "needs_approval", status: res.status };
    default:
      return { ok: false, error: res.reason || res.status, status: res.status, retryAfterMs: res.retryAfterMs };
  }
}

/** Mirror to the backend `offers` table (best-effort). */
async function record(d, { price, request, partial = false }) {
  try {
    const settings = await getSettings();
    if (!settings.api_key) return;
    const key = offerKey(d);
    const base = { conversationId: d.convId, transactionId: d.transactionId, action: d.action, currency: "GBP" };
    const rows = [];
    if (request && ["counter_offer", "accept_offer", "decline_offer"].includes(d.action)) {
      const st = { counter_offer: "countered", accept_offer: "accepted", decline_offer: "rejected" }[d.action];
      rows.push({ ...base, key: `${key}:buyer`, direction: "buyer", price: request.price, status: st, offerRequestId: request.offerRequestId });
    }
    if (price != null && !partial && !(d.action === "accept_offer" && request)) {
      rows.push({ ...base, key, direction: "seller", price, status: "sent" });
    }
    if (rows.length) await upsertOffers({ apiKey: settings.api_key, offers: rows });
  } catch (e) {
    console.warn("[Haggle] offers upsert:", e.message);
  }
}

// ── Auto-unreserve ───────────────────────────────────────────────────────────

async function scheduleUnreserve(d) {
  const reservedAt = Date.now();
  await scheduler.at(UNRESERVE_JOB, d.transactionId, reservedAt + RESERVE_HOLD_MS, {
    transactionId: d.transactionId, convId: d.convId, reservedAt, title: d.item?.title || null,
  });
}

/** Paid, shipped, completed or cancelled transactions are left alone. */
export function isPurchased(tx) {
  if (!tx) return false;
  if (tx.order != null && tx.order !== false) return true;
  return /paid|payment|sold|ship|complet|cancel/i.test(String(tx.status_title || ""));
}

/**
 * The `unreserve:<tid>` one-shot: re-check the transaction, then release it.
 * The seller agreed to the 48 h hold when the reservation was made, so this runs
 * as approved (dry run, off, the kill switch, breakers, quiet hours and budgets still apply).
 */
export async function runUnreserve(ctx) {
  const p = ctx.payload || {};
  const tid = p.transactionId || ctx.id;
  let tx;
  try {
    tx = (await vinted.transaction(tid))?.transaction;
  } catch (e) {
    const wait = e?.retryAfterMs != null ? e.retryAfterMs + jitter(60_000, 300_000) : jitter(30 * 60_000, 60 * 60_000);
    await ctx.reschedule?.(Date.now() + wait);
    return { status: "recheck_failed" };
  }
  if (isPurchased(tx)) return { status: "purchased" };
  const res = await guard.run(
    {
      type: "reservation.set",
      key: `unreserve:${tid}:${p.reservedAt || 0}`,
      summary: `Release the 48 h reservation${p.title ? ` on ${p.title}` : ""}`,
      payload: { transactionId: tid, convId: p.convId || null, reserved: false },
      source: { kind: "unreserve", id: tid },
      execute: () => vintedWrites.setReservation({ transactionId: tid, reserved: false }),
    },
    { approved: true },
  );
  if (res.status === "blocked" && res.reason !== "duplicate" && res.reason !== "mode_off") {
    // Quiet hours / budgets say when; you being away (presence) or the kill switch don't: try again in about an hour.
    const wait = res.retryAfterMs != null ? res.retryAfterMs + jitter(60_000, 600_000) : jitter(50 * 60_000, 70 * 60_000);
    await ctx.reschedule?.(Date.now() + wait);
  }
  return { status: res.status, reason: res.reason };
}

setOfferExecutor(executeOffer);
