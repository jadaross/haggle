/**
 * debug-write.js — H0-08 spike helper. Runs ONE Vinted write by hand from the
 * SW console, so the user can verify each write endpoint once before Haggle
 * automates it.
 *
 * - Refuses unless `debugWrites === true` in chrome.storage.sync (default false;
 *   the user sets it by hand: `await chrome.storage.sync.set({debugWrites:true})`).
 * - Bypasses the guard's per-type mode (so it works in dry_run), but still
 *   respects the kill switch and the circuit breaker, and trips the breaker on a
 *   403/429/DataDome response like any other write.
 * Agents never call this: it is the user's step.
 */
import { guard } from "./guard.js";
import { vintedWrites } from "./vinted-client.js";

const TRIP_KINDS = new Set(["forbidden", "rate_limited", "challenge"]);

export const DEBUG_WRITES = {
  openInquiry: (a) => vintedWrites.openInquiry({ itemId: a.itemId, buyerId: a.buyerId }, { api: a.api || "main" }),
  sendReply: (a) => vintedWrites.sendReply({ conversationId: a.conversationId, text: a.text }, { api: a.api || "main" }),
  markRead: (a) => vintedWrites.markRead(a.conversationId, { api: a.api || "main" }),
  sendOffer: (a) => vintedWrites.sendOffer({ transactionId: a.transactionId, price: a.price, currency: a.currency || "GBP" }),
};

export async function debugWrite(name, args = {}) {
  const { debugWrites } = await chrome.storage.sync.get({ debugWrites: false });
  if (debugWrites !== true) {
    return { ok: false, error: "debugWrites is off. Run: await chrome.storage.sync.set({debugWrites:true})" };
  }
  const fn = DEBUG_WRITES[name];
  if (!fn) return { ok: false, error: `unknown write "${name}"`, writes: Object.keys(DEBUG_WRITES) };
  const paused = await guard.automationPaused();
  if (paused) return { ok: false, error: paused };

  const at = new Date().toISOString();
  try {
    const result = await fn(args);
    console.log(`[Haggle debugWrite] ${name} OK`, result);
    return { ok: true, name, at, result };
  } catch (err) {
    if (TRIP_KINDS.has(err?.kind)) await guard.tripBreaker(`debugWrite ${name}: ${err.kind}`);
    const error = { kind: err?.kind || null, status: err?.status ?? null, code: err?.code ?? null, message: err?.message, url: err?.url ?? null, body: err?.body ?? null };
    console.warn(`[Haggle debugWrite] ${name} FAILED`, error);
    return { ok: false, name, at, error };
  }
}
