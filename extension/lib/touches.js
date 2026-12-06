/**
 * touches.js — Haggle-initiated contacts with favouriters (H1-06), for the hard caps:
 * at most 2 touches per (buyer, item) ever (kept 90 days) and 3 per buyer across all
 * items in 7 days. Openers (single or bundle) and ladder offers each count as one
 * touch; replies to a buyer's own message never do. Only real sends are recorded
 * (dry run touches nobody).
 */
const DAY = 24 * 3_600_000;
export const TOUCHES_KEY = "haggleTouches";
export const PAIR_MAX = 2;
export const BUYER_MAX_7D = 3;
const KEEP_MS = 90 * DAY;

async function all() {
  return (await chrome.storage.local.get(TOUCHES_KEY))[TOUCHES_KEY] || [];
}

/** Null if another touch is allowed, else "cap_pair" | "cap_buyer_7d". */
export async function touchCapReason(buyerId, itemIds, now = Date.now()) {
  const b = String(buyerId);
  const ids = (itemIds || []).map(String);
  const list = (await all()).filter((t) => t.buyerId === b);
  if (ids.some((id) => list.filter((t) => t.itemIds.includes(id)).length >= PAIR_MAX)) return "cap_pair";
  if (list.filter((t) => t.ts > now - 7 * DAY).length >= BUYER_MAX_7D) return "cap_buyer_7d";
  return null;
}

export async function recordTouch({ buyerId, itemIds, kind, ts = Date.now() }) {
  const list = (await all()).filter((t) => t.ts > ts - KEEP_MS);
  list.push({ buyerId: String(buyerId), itemIds: (itemIds || []).map(String), kind, ts });
  await chrome.storage.local.set({ [TOUCHES_KEY]: list.slice(-2000) });
}
