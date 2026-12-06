/**
 * vinted-client.js — the only way Haggle talks to Vinted (H0-02).
 *
 * Every call runs ONE generic, self-contained injected function inside the
 * user's own www.vinted.co.uk tab (cookies + DataDome cookie ride along), with
 * the same headers Vinted's own axios client sends (docs/vinted-api.md §2).
 *
 * - Reads (GET) are budgeted through guard.read().
 * - Writes are exposed only on `vintedWrites` and must be called inside the
 *   `execute` of a guard.run() action (enforced by test/no-unguarded-writes).
 * - Failures throw VintedError with a `kind` the guard uses for breaker trips.
 * - Only endpoints documented in docs/vinted-api.md are called. Never probe.
 */
import { guard } from "./guard.js";

export const HOSTS = {
  core: "https://core.vinted.co.uk/api/v2",
  gw: "https://api.vinted.co.uk",
  edge: "https://api.edge.vinted.co.uk",
  web: "https://www.vinted.co.uk/web/api",
  www: "https://www.vinted.co.uk",
};

/** Bundle constant (vinted-api.md §2). The trap's captured value overrides it. May rotate on Vinted deploys. */
export const CSRF_FALLBACK = "75f6c9fa-dc8e-4e52-a000-e09dd4084b3e";

const GATEWAY_HOSTS = new Set(["gw", "edge", "web"]);
const TAB_URL = "https://www.vinted.co.uk/*";

export class VintedError extends Error {
  constructor(kind, { status = null, code = null, message = null, url = null, body = null } = {}) {
    super(message || `Vinted ${kind}${status ? ` (${status})` : ""}`);
    this.name = "VintedError";
    this.kind = kind; // auth | forbidden | rate_limited | challenge | not_found | envelope | network | no_tab | bad_request | server
    this.status = status;
    this.code = code;
    this.url = url;
    this.body = body;
  }
}

// ── Tab selection ────────────────────────────────────────────────────────────

/** Most recently focused, fully loaded, non-discarded Vinted tab. Never opens or navigates tabs. */
export async function pickVintedTab() {
  const tabs = await chrome.tabs.query({ url: TAB_URL });
  const usable = tabs
    .filter((t) => t.status === "complete" && !t.discarded && !t.frozen)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (!usable.length) {
    throw new VintedError("no_tab", { message: "Open Vinted to let Haggle work" });
  }
  return usable[0];
}

// ── The injected function (the only one in the codebase) ─────────────────────
// MUST be self-contained: it is serialised and re-evaluated in the page, so it
// can only use its arguments and browser globals. No outer helpers.

export async function injectedRequest(spec, csrfFallback) {
  const cookie = (name) => {
    const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : "";
  };
  const meta = document.querySelector('meta[name="iso-locale"]');
  const locale = (meta && meta.content) || document.documentElement.lang || "en-GB";
  const csrf = (document.documentElement.dataset && document.documentElement.dataset.haggleCsrf) || csrfFallback;
  const headers = {
    Accept: "application/json, text/plain, */*",
    "X-CSRF-Token": csrf,
    "X-Anon-Id": cookie("anon_id"),
    Locale: locale,
  };
  if (spec.gateway) {
    headers.Platform = "web";
    headers["X-Next-App"] = "marketplace-web";
  }
  if (spec.body != null) headers["Content-Type"] = "application/json";
  Object.assign(headers, spec.headers || {});
  const init = {
    method: spec.method,
    headers,
    credentials: "include",
    body: spec.body != null ? JSON.stringify(spec.body) : undefined,
  };

  async function once() {
    const res = await fetch(spec.url, init);
    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();
    return { res, contentType, text };
  }

  let r;
  let refreshed = false;
  try {
    r = await once();
    if (r.res.status === 401) {
      refreshed = true;
      await fetch(spec.refreshUrl, { method: "POST", headers, credentials: "include" });
      r = await once();
    }
  } catch (e) {
    return { ok: false, status: 0, networkError: true, message: String((e && e.message) || e) };
  }

  const { res, contentType, text } = r;
  const wantJson = spec.responseType !== "text";
  const isHtml = /text\/html/i.test(contentType);
  const ddChallenge =
    /captcha-delivery\.com/i.test(text) ||
    (res.status === 403 && !!res.headers.get("x-dd-b")) ||
    (wantJson && isHtml && text.length > 0);
  let data = null;
  if (wantJson && !isHtml && text) {
    try { data = JSON.parse(text); } catch (_) { data = null; }
  }
  const out = {
    ok: res.ok,
    status: res.status,
    contentType,
    ddChallenge,
    refreshed,
    data: wantJson ? data : null,
    text: wantJson ? null : text,
  };
  if (data && typeof data === "object") {
    if (data.code != null) out.code = data.code;
    if (data.message != null) out.message = String(data.message);
  }
  if (!res.ok && !data) out.snippet = text.slice(0, 300);
  return out;
}

// ── Request ──────────────────────────────────────────────────────────────────

function buildUrl(host, path, params) {
  const base = HOSTS[host];
  if (!base) throw new TypeError(`unknown Vinted host "${host}"`);
  const url = new URL(base + path);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      for (const x of [].concat(v)) if (x != null) url.searchParams.append(k, String(x));
    }
  }
  return url.toString();
}

/** Map the injected result to data or a VintedError. Exported for tests. */
export function classify(result, url) {
  if (!result) return new VintedError("network", { url, message: "no result from tab" });
  const base = { status: result.status, code: result.code ?? null, message: result.message ?? null, url };
  if (result.networkError) return new VintedError("network", { ...base, message: result.message });
  if (result.ddChallenge) return new VintedError("challenge", { ...base, message: "DataDome challenge" });
  if (result.status === 401) return new VintedError("auth", base);
  if (result.status === 403) return new VintedError("forbidden", base);
  if (result.status === 429) return new VintedError("rate_limited", base);
  if (result.status === 404) return new VintedError("not_found", base);
  if (result.status === 400 || result.status === 422) return new VintedError("bad_request", { ...base, body: result.data });
  if (!result.ok) return new VintedError("server", { ...base, body: result.data || result.snippet });
  if (result.data && typeof result.data.code === "number" && result.data.code !== 0) {
    return new VintedError("envelope", base);
  }
  return null;
}

async function rawRequest({ host, method = "GET", path, params, body, headers, responseType = "json" }) {
  const url = buildUrl(host, path, params);
  const tab = await pickVintedTab();
  const spec = {
    url,
    method,
    body: body ?? null,
    headers: headers || null,
    responseType,
    gateway: GATEWAY_HOSTS.has(host),
    refreshUrl: HOSTS.web + "/auth/refresh",
  };
  let injection;
  try {
    [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: injectedRequest,
      args: [spec, CSRF_FALLBACK],
    });
  } catch (e) {
    throw new VintedError("no_tab", { url, message: `Could not run in the Vinted tab: ${e.message}` });
  }
  const result = injection && injection.result;
  const err = classify(result, url);
  if (err) throw err;
  return responseType === "text" ? result.text : result.data;
}

/**
 * Low-level request. GETs are budgeted through guard.read(). Anything else is a
 * write: call it only from a vintedWrites wrapper inside guard.run().
 */
export async function request(opts) {
  const method = (opts.method || "GET").toUpperCase();
  if (method === "GET") return guard.read(() => rawRequest({ ...opts, method }), { label: `${opts.host}${opts.path}` });
  return rawRequest({ ...opts, method });
}

// ── Notifications helpers ────────────────────────────────────────────────────

/**
 * Parse a favourite notification. Current link format:
 *   /items/{itemId}/want_it/new?offering_id={buyerId}
 * Legacy: vintedfr://messaging?item_id=X&user_id=Y&portal=fr
 * `subject_id` is the item; the notification's `user_id` is the seller (you), never the buyer.
 */
export function parseFavourite(n) {
  const link = typeof n?.link === "string" ? n.link : "";
  const qs = link.indexOf("?");
  const params = new URLSearchParams(qs >= 0 ? link.slice(qs + 1) : "");
  let itemId = params.get("item_id");
  if (!itemId) {
    const m = link.match(/\/items\/(\d+)/);
    if (m) itemId = m[1];
  }
  if (!itemId && n?.subject_id != null) itemId = String(n.subject_id);
  const buyerId = params.get("offering_id") || params.get("user_id") || null;
  const body = String(n?.body || n?.title || "");
  const t = body.match(/added your\s+(.+?)\s+to (?:their|your) favourites/i);
  return {
    notificationId: n?.id != null ? String(n.id) : null,
    itemId: itemId ? String(itemId) : null,
    buyerId: buyerId ? String(buyerId) : null,
    likedAt: n?.updated_at || null,
    titleHint: t ? t[1].trim() : "",
  };
}

const sleepJitter = (lo, hi) => new Promise((r) => setTimeout(r, lo + Math.floor(Math.random() * (hi - lo))));

/**
 * All notifications (bug B10). The API filters entries *after* paginating, so
 * pages are uneven and total_entries over-counts. Walk pages until one is
 * empty, or past total_pages, hard stop at 10. Each page is a budgeted read.
 */
export async function allNotifications({ perPage = 50, maxPages = 10, jitter = sleepJitter } = {}) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    if (page > 1) await jitter(400, 900);
    const res = await vinted.notifications({ page, perPage });
    const batch = (res && res.notifications) || [];
    if (!batch.length) break;
    out.push(...batch);
    const totalPages = res?.pagination?.total_pages;
    if (totalPages != null && page >= totalPages) break;
  }
  return out;
}

// ── Typed reads ──────────────────────────────────────────────────────────────

export const vinted = {
  me: () => request({ host: "core", path: "/users/current" }),
  notifications: ({ page = 1, perPage = 20 } = {}) =>
    request({ host: "gw", path: "/inbox-notifications/v1/notifications", params: { page, per_page: perPage } }),
  allNotifications: (opts) => allNotifications(opts),
  wardrobe: (userId, { page = 1, perPage = 96 } = {}) =>
    request({ host: "core", path: `/wardrobe/${userId}/items`, params: { page, per_page: perPage } }),
  user: (id) => request({ host: "core", path: `/users/${id}` }),
  feedbackSummary: (id) => request({ host: "core", path: "/user_feedbacks/summary", params: { user_id: id } }),
  itemHtml: (id) => request({ host: "www", path: `/items/${id}`, responseType: "text" }),
  inbox: ({ conversationIds, nextCursor, filter, perPage } = {}) =>
    request({
      host: "gw",
      path: "/messaging/main/inbox",
      params: { conversation_ids: conversationIds, next_cursor: nextCursor, filter, per_page: perPage },
    }),
  conversation: (uuid) => request({ host: "gw", path: `/messaging/main/conversations/${uuid}` }),
  conversationV2: (id) => request({ host: "core", path: `/conversations/${id}` }),
  transaction: (tid) => request({ host: "core", path: `/transactions/${tid}` }),
  sellerOfferOptions: (tid) => request({ host: "core", path: `/transactions/${tid}/offers/seller_options` }),
  soldOrders: ({ page = 1, perPage = 20 } = {}) =>
    request({
      host: "gw",
      path: "/escrow-orders/api/v2/current-user/escrow-orders",
      params: { page, per_page: perPage, type: "sold" },
    }),
  bundleDiscounts: () => request({ host: "gw", path: "/messaging/bundles/discounts/settings" }),
};

// ── Writes (each used ONLY inside guard.run; added by H0-04, H1-05, H2-01) ───

/**
 * Which messaging implementation writes use (H0-04). "main" (gateway
 * /messaging/main/*) since H0-08 verified every write live on 6 Dec 2026:
 * openInquiry, sendReply, sendOffer, markRead. "legacy" (core /api/v2/conversations)
 * stays available via sync `messagingApi: "legacy"`.
 */
export const MESSAGING_API_DEFAULT = "main";
export async function messagingApi() {
  const { messagingApi: v } = await chrome.storage.sync.get({ messagingApi: MESSAGING_API_DEFAULT });
  return v === "main" ? "main" : "legacy";
}

const PERSONAL_DATA = /personal[ _-]?data|personal_data_sharing/i;

export const vintedWrites = {
  /**
   * Open a conversation with a favouriter about one item. Guard type
   * `conversation.open` (or `conversation.open+message`). → { conversationId, transactionId }
   */
  async openInquiry({ itemId, buyerId }, { api } = {}) {
    if ((api || (await messagingApi())) === "main") {
      const res = await request({
        host: "gw", method: "POST", path: "/messaging/main/inquiries",
        body: { item_ids: [String(itemId)], receiver_id: String(buyerId) }, // strings: a number → 400 INVALID_INPUT (H0-08, 6 Dec)
      });
      return { conversationId: String(res.conversation_id), transactionId: res.transaction_id != null ? String(res.transaction_id) : null };
    }
    const res = await request({
      host: "core", method: "POST", path: "/conversations",
      body: { initiator: "seller_enters_notification", item_id: String(itemId), opposite_user_id: String(buyerId) },
    });
    const c = res.conversation || res;
    const tid = c.transaction?.id ?? c.transaction_id ?? null;
    return { conversationId: String(c.id), transactionId: tid != null ? String(tid) : null };
  },

  /**
   * Send a text message. Guard type `message.unsolicited` or `message.reply`
   * (the caller decides). If Vinted flags personal-data sharing we never retry
   * with the check skipped: → { status: "needs_human" }. Otherwise { status: "sent", id, readAfterWriteToken }.
   */
  async sendReply({ conversationId, text }, { api } = {}) {
    const main = (api || (await messagingApi())) === "main";
    const spec = main
      ? { host: "gw", method: "POST", path: `/messaging/main/conversations/${conversationId}/replies`,
          body: { content: text, photo_temp_uuids: [], is_personal_data_sharing_check_skipped: false } }
      : { host: "core", method: "POST", path: `/conversations/${conversationId}/replies`,
          body: { reply: { body: text, photo_temp_uuids: null, is_personal_data_sharing_check_skipped: false } } };
    try {
      const res = await request(spec);
      const msg = res?.reply || res?.message || res || {};
      return { status: "sent", id: msg.id != null ? String(msg.id) : null, readAfterWriteToken: res?.read_after_write_token ?? null };
    } catch (err) {
      if (err instanceof VintedError && err.kind === "bad_request" && PERSONAL_DATA.test(JSON.stringify(err.body || "") + (err.message || ""))) {
        return { status: "needs_human", reason: "personal_data_sharing" };
      }
      throw err;
    }
  },

  /**
   * Seller offer on a transaction (H0-08 step 4, H1-05). Guard type `offer.send`.
   * `price` is major units; sent as a 2-dp string like the web app.
   */
  async sendOffer({ transactionId, price, currency = "GBP" }) {
    const res = await request({
      host: "core", method: "POST", path: `/transactions/${transactionId}/offers`,
      body: { offer: { price: Number(price).toFixed(2), currency } },
    });
    return res?.offer || res;
  },

  /** Accept a buyer's offer request (H1-05). Guard type `offer.respond`. */
  async acceptOfferRequest({ transactionId, offerRequestId }) {
    return request({ host: "core", method: "PUT", path: `/transactions/${transactionId}/offer_requests/${offerRequestId}/accept` });
  },

  /** Decline a buyer's offer request (H1-05). Guard type `offer.respond`; a counter is reject + sendOffer in one action. */
  async rejectOfferRequest({ transactionId, offerRequestId }) {
    return request({ host: "core", method: "PUT", path: `/transactions/${transactionId}/offer_requests/${offerRequestId}/reject` });
  },

  /** Reserve (or unreserve) the item for this buyer (H1-05). Guard type `reservation.set`. */
  async setReservation({ transactionId, reserved }) {
    return request({ host: "core", method: "PUT", path: `/transactions/${transactionId}/reservation`, body: { reserved: !!reserved } });
  },

  /** Mark a conversation read. Guard type `conversation.mark_read`. Main API only (no legacy equivalent). */
  async markRead(conversationId, { api } = {}) {
    if ((api || (await messagingApi())) !== "main") return { status: "unsupported" };
    await request({ host: "gw", method: "POST", path: `/messaging/main/conversations/${conversationId}/mark_as_read` });
    return { status: "ok" };
  },
};
