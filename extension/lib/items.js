/**
 * items.js — your own listings as normalised `Item`s (H0-03).
 *
 * Sources (docs/vinted-api.md §5), both verified and cheap:
 *   1. Wardrobe: GET core…/wardrobe/{me}/items?per_page=96 — price, brand, size,
 *      condition, photos, counts, flags. One call per 15 min, shared by all leads.
 *   2. JSON-LD: the schema.org Product block in /items/{id} HTML — description,
 *      category, colour. One fetch per item per 7 days.
 * Parsing happens here, in the service worker, on the returned text: never in an
 * injected function (bug B1). There is no item JSON API; never probe for one.
 *
 * `getItem` never returns a £0 stub. With no known price it returns
 * `{ ok: false, reason: "item_unavailable" }` and the pipeline skips the lead.
 */
import { vinted } from "./vinted-client.js";

const MIN = 60_000;
export const WARDROBE_MAX_AGE_MS = 15 * MIN;
export const WARDROBE_REFRESH_IF_OLDER_MS = 2 * MIN;
export const DETAIL_MAX_AGE_MS = 7 * 24 * 60 * MIN;
export const ME_MAX_AGE_MS = 24 * 60 * MIN;
const MAX_WARDROBE_PAGES = 20;
const MAX_PHOTOS = 5;
const ITEM_BASE = "https://www.vinted.co.uk/items/";

export const KEYS = { me: "meCache", wardrobe: "wardrobeCache", detail: "itemDetailCache" };

// Errors that mean "stop now" (the guard has already tripped the breaker or refused).
const FATAL_KINDS = new Set(["challenge", "forbidden", "rate_limited", "auth", "no_tab"]);
const isFatal = (err) => err?.name === "GuardBlockedError" || FATAL_KINDS.has(err?.kind);

// Concurrent callers share one in-flight request (one wardrobe fetch per poll).
const inflight = new Map();
function shared(key, fn) {
  if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
  return inflight.get(key);
}

async function getLocal(key) {
  return (await chrome.storage.local.get(key))[key];
}

// ── me ───────────────────────────────────────────────────────────────────────

/** The logged-in seller `{id, login}`, cached for 24 h. */
export async function getMe({ maxAgeMs = ME_MAX_AGE_MS } = {}) {
  const c = await getLocal(KEYS.me);
  if (c && Date.now() - c.fetchedAt < maxAgeMs) return c.user;
  return shared("me", async () => {
    const res = await vinted.me();
    const u = res?.user;
    if (!u?.id) throw new Error("vinted.me() returned no user");
    const user = { id: String(u.id), login: u.login ?? null };
    await chrome.storage.local.set({ [KEYS.me]: { fetchedAt: Date.now(), user } });
    return user;
  });
}

// ── Wardrobe ─────────────────────────────────────────────────────────────────

/** Raw wardrobe items (all pages), cached in `wardrobeCache` for `maxAgeMs`. */
export async function getWardrobe({ maxAgeMs = WARDROBE_MAX_AGE_MS } = {}) {
  const c = await getLocal(KEYS.wardrobe);
  if (c && Date.now() - c.fetchedAt < maxAgeMs) return c.items;
  return shared("wardrobe", async () => {
    const me = await getMe();
    const items = [];
    for (let page = 1; page <= MAX_WARDROBE_PAGES; page++) {
      const res = await vinted.wardrobe(me.id, { page, perPage: 96 });
      const batch = res?.items || [];
      items.push(...batch);
      const totalPages = res?.pagination?.total_pages;
      if (!batch.length || totalPages == null || page >= totalPages) break;
    }
    await chrome.storage.local.set({ [KEYS.wardrobe]: { fetchedAt: Date.now(), items } });
    return items;
  });
}

async function wardrobeAge() {
  const c = await getLocal(KEYS.wardrobe);
  return c ? Date.now() - c.fetchedAt : Infinity;
}

// ── JSON-LD ──────────────────────────────────────────────────────────────────

const LD_RE = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

function findProduct(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 5) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findProduct(n, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const t = node["@type"];
  if (t === "Product" || (Array.isArray(t) && t.includes("Product"))) return node;
  return node["@graph"] ? findProduct(node["@graph"], depth + 1) : null;
}

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Parse the schema.org Product JSON-LD block from item-page HTML. Returns null if absent. */
export function parseProductJsonLd(html) {
  if (typeof html !== "string") return null;
  for (const m of html.matchAll(LD_RE)) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const p = findProduct(data);
    if (!p) continue;
    const offers = Array.isArray(p.offers) ? p.offers[0] : p.offers;
    const images = [].concat(p.image || []).map((i) => (typeof i === "string" ? i : i?.url)).filter(Boolean);
    const price = Number(offers?.price);
    return {
      name: str(p.name),
      description: str(p.description),
      category: str(p.category),
      color: str(p.color),
      brand: str(typeof p.brand === "string" ? p.brand : p.brand?.name),
      images,
      price: Number.isFinite(price) && price > 0 ? price : null,
      currency: str(offers?.priceCurrency),
      url: str(offers?.url),
    };
  }
  return null;
}

/** JSON-LD detail for one item, cached per item for 7 days in `itemDetailCache`. */
export async function getItemDetail(itemId, { maxAgeMs = DETAIL_MAX_AGE_MS } = {}) {
  const id = String(itemId);
  const cache = (await getLocal(KEYS.detail)) || {};
  const hit = cache[id];
  if (hit && Date.now() - hit.fetchedAt < maxAgeMs) return hit.detail;
  return shared(`detail:${id}`, async () => {
    const html = await vinted.itemHtml(id);
    const detail = parseProductJsonLd(html);
    const fresh = (await getLocal(KEYS.detail)) || {};
    const cutoff = Date.now() - maxAgeMs;
    for (const [k, v] of Object.entries(fresh)) if (v.fetchedAt < cutoff) delete fresh[k];
    fresh[id] = { fetchedAt: Date.now(), detail };
    await chrome.storage.local.set({ [KEYS.detail]: fresh });
    return detail;
  });
}

// ── Normalisation ────────────────────────────────────────────────────────────

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

function priceOf(w) {
  const raw = w?.price && typeof w.price === "object" ? w.price.amount : w?.price;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function listedAtOf(w) {
  if (typeof w?.created_at_ts === "string") return w.created_at_ts;
  const ts = w?.photos?.[0]?.high_resolution?.timestamp;
  return Number.isFinite(ts) ? new Date(ts * 1000).toISOString() : null;
}

/**
 * Build the normalised Item (docs/schemas/item.json) from a wardrobe entry
 * and/or JSON-LD detail. Returns null if there's no title or no positive price.
 */
export function normaliseItem(id, wardrobeItem, detail) {
  const w = wardrobeItem || null;
  const d = detail || null;
  const price = priceOf(w) ?? d?.price ?? null;
  const title = str(w?.title) ?? d?.name ?? null;
  if (!price || !title) return null;
  const wPhotos = (w?.photos || []).map((p) => p?.url || p?.full_size_url).filter(Boolean);
  return {
    id: String(id),
    title,
    price,
    currency: "GBP",
    brand: str(w?.brand) ?? str(w?.brand_title) ?? d?.brand ?? null,
    size: str(w?.size) ?? str(w?.size_title) ?? null,
    condition: str(w?.status) ?? null,
    description: d?.description ?? null,
    category: d?.category ?? null,
    color: d?.color ?? null,
    photos: (wPhotos.length ? wPhotos : d?.images || []).slice(0, MAX_PHOTOS),
    url: str(w?.url) ?? d?.url ?? ITEM_BASE + id,
    favouriteCount: count(w?.favourite_count),
    viewCount: count(w?.view_count),
    isReserved: !!w?.is_reserved,
    isHidden: !!w?.is_hidden,
    isClosed: !!w?.is_closed,
    listedAt: listedAtOf(w),
  };
}

// ── getItem ──────────────────────────────────────────────────────────────────

/**
 * One of your items, normalised. `{ ok: true, item }` or `{ ok: false, reason: "item_unavailable" }`.
 * Fatal Vinted errors (DataDome, 403, 429, auth, no tab, guard refusals) are rethrown.
 */
export async function getItem(itemId) {
  const id = String(itemId);
  const find = (items) => items.find((w) => String(w.id) === id) || null;

  let w = find(await getWardrobe());
  if (!w && (await wardrobeAge()) > WARDROBE_REFRESH_IF_OLDER_MS) w = find(await getWardrobe({ maxAgeMs: 0 }));

  let detail = null;
  try {
    detail = await getItemDetail(id);
  } catch (err) {
    if (isFatal(err)) throw err;
    console.warn(`[Haggle] item ${id}: no JSON-LD detail (${err.kind || err.message})`);
  }

  const item = normaliseItem(id, w, detail);
  return item ? { ok: true, item } : { ok: false, reason: "item_unavailable" };
}

/**
 * Temporary shim for the legacy pipeline (removed by H0-05): the old field names.
 */
export function toLegacyItem(item) {
  return {
    ...item,
    price_numeric: item.price,
    brand_title: item.brand,
    size_title: item.size,
    status: item.condition,
    photos: item.photos.map((url) => ({ url })),
  };
}

/** Test hook: forget in-flight requests. */
export function _resetInflight() {
  inflight.clear();
}
