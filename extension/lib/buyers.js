/**
 * buyers.js — favouriters as normalised `Buyer`s (H0-03).
 *
 * `getBuyer(id)` reads `core…/users/{id}` and `core…/user_feedbacks/summary`
 * in parallel (two budgeted reads) and caches the result for 24 h. Missing data
 * is null, never made up. `isPastBuyer` is filled in by later tickets.
 */
import { vinted } from "./vinted-client.js";

export const BUYER_MAX_AGE_MS = 24 * 60 * 60_000;
export const KEY = "buyerCache";

const inflight = new Map();

const str = (v, max = 100) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/** Normalised Buyer (docs/schemas/buyer.json) from the two raw responses. */
export function normaliseBuyer(id, userRes, summaryRes) {
  const u = userRes?.user || null;
  const s = summaryRes?.user_feedback_summary || null;
  const rating = Number(s?.feedback_rating);
  return {
    id: String(id),
    login: str(u?.login),
    feedbackCount: count(s?.feedback_count) ?? count(u?.feedback_count),
    feedbackRating: s && Number.isFinite(rating) && rating >= 0 && rating <= 5 ? rating : null,
    itemCount: count(u?.item_count),
    city: str(u?.city),
    lastLoggedInAt: str(u?.last_loged_on_ts ?? u?.last_logged_on_ts, 40),
    isPastBuyer: false,
  };
}

/** One buyer, normalised and cached 24 h. Errors (including guard refusals) propagate. */
export async function getBuyer(userId, { maxAgeMs = BUYER_MAX_AGE_MS } = {}) {
  const id = String(userId);
  const cache = (await chrome.storage.local.get(KEY))[KEY] || {};
  const hit = cache[id];
  if (hit && Date.now() - hit.fetchedAt < maxAgeMs) return hit.buyer;
  if (inflight.has(id)) return inflight.get(id);
  const p = (async () => {
    const [user, summary] = await Promise.all([vinted.user(id), vinted.feedbackSummary(id)]);
    const buyer = normaliseBuyer(id, user, summary);
    const fresh = (await chrome.storage.local.get(KEY))[KEY] || {};
    const cutoff = Date.now() - maxAgeMs;
    for (const [k, v] of Object.entries(fresh)) if (v.fetchedAt < cutoff) delete fresh[k];
    fresh[id] = { fetchedAt: Date.now(), buyer };
    await chrome.storage.local.set({ [KEY]: fresh });
    return buyer;
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/** Temporary shim for the legacy pipeline (removed by H0-05). */
export function toLegacyUser(buyer) {
  return { ...buyer, feedback_reputation: buyer.feedbackRating != null ? buyer.feedbackRating / 5 : null, item_count: buyer.itemCount };
}

/** Test hook. */
export function _resetInflight() {
  inflight.clear();
}
