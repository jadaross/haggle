/**
 * offer-policy.js — pure offer rules (H1-05). No chrome.*, no Vinted calls.
 *
 * - offerRange / clampOffer: every seller offer lies in
 *   [max(floor, Vinted min_price), min(list, Vinted max_price)], rounded to the
 *   seller's step only when the rounded price stays inside. The floor is rounded
 *   UP to the penny, so an offer is never a penny under it.
 * - offerTypeFor: which guard type an offer action needs.
 * - offerAutoEligible: when an offer may go out without the seller.
 */
export const EPS = 0.005;
export const AUTO_MIN_CONFIDENCE = 0.8;
/** Counters and proactive offers may only be automatic this far (percentage points) above the floor. */
export const COUNTER_AUTO_MARGIN_PCT = 5;

const cents = (x) => Math.round(x * 100) / 100;

/** { lo, hi } or null when Vinted's range and the seller's floor don't overlap. */
export function offerRange({ listPrice, floorPct, bounds = null }) {
  const list = Number(listPrice);
  if (!(list > 0)) return null;
  const floor = Math.ceil(list * Number(floorPct) - 1e-6) / 100;
  const lo = Math.max(floor, Number.isFinite(bounds?.min_price) ? bounds.min_price : 0);
  const hi = Math.min(list, Number.isFinite(bounds?.max_price) ? bounds.max_price : Infinity);
  return lo <= hi + EPS ? { lo: cents(lo), hi: cents(hi) } : null;
}

/** The price to offer, or null if no valid price exists. */
export function clampOffer(price, { listPrice, floorPct, bounds = null, roundTo = 0.5 }) {
  const r = offerRange({ listPrice, floorPct, bounds });
  const want = Number(price);
  if (!r || !Number.isFinite(want)) return null;
  let p = Math.min(r.hi, Math.max(r.lo, want));
  const step = Number(roundTo);
  if (step > 0) {
    let q = Math.round(p / step) * step;
    if (q < r.lo - EPS) q = Math.ceil((r.lo - EPS) / step) * step;
    if (q > r.hi + EPS) q = Math.floor((r.hi + EPS) / step) * step;
    if (q >= r.lo - EPS && q <= r.hi + EPS) p = q;
  }
  p = cents(p);
  return Math.min(r.hi, Math.max(r.lo, p));
}

/**
 * The guard type for the Vinted step of a next-action, or null when there's
 * nothing to do on Vinted (e.g. declining a price the buyer only wrote in text).
 */
export function offerTypeFor(action, openOffer = null) {
  const request = openOffer?.direction === "buyer" && openOffer.offerRequestId;
  switch (action) {
    case "reply_and_offer": return "offer.send";
    case "counter_offer": return request ? "offer.respond" : "offer.send";
    case "accept_offer": return request ? "offer.respond" : "offer.send";
    case "decline_offer": return request ? "offer.respond" : null;
    case "reserve": return "reservation.set";
    default: return null;
  }
}

/**
 * May this offer step run without the seller? Needs confidence ≥ 0.8 and:
 * accept → price ≥ auto-accept %; counter / proactive offer → price ≥ floor + 5 points;
 * reserve → always; decline → never (a person declines).
 */
export function offerAutoEligible({ action, price, listPrice, floorPct, autoAcceptPct = 95, confidence }) {
  if (!(Number(confidence) >= AUTO_MIN_CONFIDENCE)) return false;
  const list = Number(listPrice);
  const p = Number(price);
  switch (action) {
    case "accept_offer": return p >= (list * autoAcceptPct) / 100 - EPS;
    case "counter_offer":
    case "reply_and_offer": return p >= (list * (Number(floorPct) + COUNTER_AUTO_MARGIN_PCT)) / 100 - EPS;
    case "reserve": return true;
    default: return false;
  }
}
