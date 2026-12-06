/**
 * facts.js — the item fact sheet client (H1-03). Talks only to the Haggle backend.
 *
 * - getFacts(itemId): item facts merged with wardrobe defaults ("*"), cached 10 min.
 * - saveFact(itemId, key, answer): PUT, then emits `facts.updated {itemId, key}` on
 *   the bus (the H1-04 co-pilot regenerates drafts waiting on that fact).
 * - Pending questions (asked by buyers, unanswered) are cached in `factsPending`
 *   and shown as "Needs you" cards.
 * - extractChanged(): after a wardrobe refresh, asks the backend to extract facts
 *   from descriptions that changed (from the JSON-LD cache: no extra Vinted reads).
 */
import { getFacts as apiGet, putFact, deleteFact as apiDelete, extractFacts, pendingFacts } from "./backend-client.js";
import { getSettings } from "./storage.js";
import { emit } from "./bus.js";

const MIN = 60_000;
export const CACHE_KEY = "factsCache";
export const PENDING_KEY = "factsPending";
export const EXTRACT_KEY = "factExtractHashes";
export const FACTS_MAX_AGE_MS = 10 * MIN;
export const EXTRACT_PER_RUN = 5;
export const WILDCARD = "*";

/** The fixed vocabulary (backend app/prompts/fact_keys.py, docs/schemas/fact_keys.json) as buyer questions. */
export const FACT_LABELS = {
  "measurements.pit_to_pit_cm": "the pit to pit",
  "measurements.length_cm": "the length",
  "measurements.waist_cm": "the waist measurement",
  "measurements.inseam_cm": "the inside leg",
  "measurements.rise_cm": "the rise",
  "measurements.shoulder_cm": "the shoulder width",
  "measurements.sleeve_cm": "the sleeve length",
  "measurements.insole_cm": "the insole length",
  fit: "how it fits",
  flaws: "any flaws or marks",
  authenticity: "whether it's genuine",
  material: "the material",
  postage: "postage",
  bundle: "bundle discounts",
  colour_accuracy: "whether the colour is accurate",
  smoke_pet_free: "smoke or pet free home",
  tags_attached: "tags or packaging",
  care: "care instructions",
  age: "how old it is",
  worn_count: "how often it's been worn",
  more_photos: "more photos",
};
/** Wardrobe-wide defaults offered in Settings ("quick-fill"). */
export const COMMON_KEYS = ["postage", "smoke_pet_free", "bundle", "care"];

const local = async (k, d) => (await chrome.storage.local.get(k))[k] ?? d;

async function apiKey() {
  const s = await getSettings();
  if (!s.api_key) throw Object.assign(new Error("no API key"), { code: "no_api_key" });
  return s.api_key;
}

export async function getFacts(itemId, { maxAgeMs = FACTS_MAX_AGE_MS } = {}) {
  const id = String(itemId);
  const cache = await local(CACHE_KEY, {});
  const hit = cache[id];
  if (hit && Date.now() - hit.fetchedAt < maxAgeMs) return hit.facts;
  const facts = await apiGet({ apiKey: await apiKey(), itemId: id });
  const fresh = await local(CACHE_KEY, {});
  fresh[id] = { fetchedAt: Date.now(), facts };
  await chrome.storage.local.set({ [CACHE_KEY]: fresh });
  return facts;
}

/** Facts as the next-action request wants them: [{question_key, answer}]. */
export async function factsForRequest(itemId) {
  try {
    return (await getFacts(itemId)).map((f) => ({ question_key: f.question_key, answer: f.answer }));
  } catch {
    return []; // the backend merges stored facts itself anyway
  }
}

async function forget(itemId) {
  const cache = await local(CACHE_KEY, {});
  if (itemId === WILDCARD) await chrome.storage.local.set({ [CACHE_KEY]: {} });
  else { delete cache[String(itemId)]; await chrome.storage.local.set({ [CACHE_KEY]: cache }); }
}

export async function saveFact(itemId, key, answer) {
  if (!FACT_LABELS[key]) throw new TypeError(`unknown fact key ${key}`);
  const fact = await putFact({ apiKey: await apiKey(), itemId: String(itemId), key, answer });
  await forget(itemId);
  const pend = await local(PENDING_KEY, null);
  if (pend) {
    pend.items = pend.items.filter((p) => !(p.question_key === key && (itemId === WILDCARD || p.item_id === String(itemId))));
    await chrome.storage.local.set({ [PENDING_KEY]: pend });
  }
  await emit("facts.updated", { itemId: String(itemId), key });
  return fact;
}

export async function deleteFact(itemId, key) {
  await apiDelete({ apiKey: await apiKey(), itemId: String(itemId), key });
  await forget(itemId);
  await emit("facts.updated", { itemId: String(itemId), key });
}

export async function refreshPending() {
  const items = await pendingFacts({ apiKey: await apiKey() });
  const out = { fetchedAt: Date.now(), items };
  await chrome.storage.local.set({ [PENDING_KEY]: out });
  return items;
}

export async function getPendingCached() {
  return (await local(PENDING_KEY, null))?.items || [];
}

/** Cheap, stable string hash (descriptions only need change detection). */
export function hashText(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + ":" + s.length;
}

/** Extract facts for up to EXTRACT_PER_RUN items whose cached description changed. */
export async function extractChanged({ max = EXTRACT_PER_RUN } = {}) {
  const key = await apiKey().catch(() => null);
  if (!key) return { extracted: 0 };
  const details = await local("itemDetailCache", {});
  const hashes = await local(EXTRACT_KEY, {});
  let n = 0;
  for (const [itemId, entry] of Object.entries(details)) {
    const d = entry?.detail;
    if (!d?.description) continue;
    const h = hashText(d.description);
    if (hashes[itemId] === h) continue;
    if (n >= max) break;
    try {
      await extractFacts({ apiKey: key, itemId, title: d.name || "", description: d.description });
      hashes[itemId] = h;
      n++;
      await forget(itemId);
    } catch (e) {
      console.warn(`[Haggle] fact extraction for ${itemId} failed:`, e.message);
      break; // backend trouble: try the rest next run
    }
  }
  await chrome.storage.local.set({ [EXTRACT_KEY]: hashes });
  return { extracted: n };
}
