/**
 * fake-vinted.js — a `fetch` stand-in for Vinted, keyed on "METHOD host/path".
 *
 *   const fv = createFakeVinted();
 *   fv.on("GET", "core.vinted.co.uk/api/v2/users/current", { json: { code: 0, user: {...} } });
 *   fv.on("GET", "core.vinted.co.uk/api/v2/users/*", (req) => ({ json: ... }));
 *   fv.on("POST", "...", fv.status(429));
 *   fv.requests  // every request: { method, url, host, path, query, headers, body }
 *
 * Unknown routes return 404 (and are recorded, so tests can assert "no probing").
 * `*` in a route matches one path segment; `**` matches the rest.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function fixture(name) {
  const raw = readFileSync(join(here, "fixtures", name), "utf8");
  return name.endsWith(".json") ? JSON.parse(raw) : raw;
}

function headersToObject(h) {
  if (!h) return {};
  if (typeof h.forEach === "function" && !Array.isArray(h)) {
    const o = {};
    h.forEach((v, k) => { o[k.toLowerCase()] = v; });
    return o;
  }
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
}

function compile(pattern) {
  const esc = pattern
    .split("/")
    .map((seg) => (seg === "**" ? ".*" : seg === "*" ? "[^/]+" : seg.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp("^" + esc + "$");
}

export function createFakeVinted() {
  const routes = []; // { method, re, pattern, handler, times }
  const requests = [];

  function on(method, pattern, handler, { times = Infinity } = {}) {
    routes.unshift({ method: method.toUpperCase(), re: compile(pattern), pattern, handler, times });
    return api;
  }
  function once(method, pattern, handler) {
    return on(method, pattern, handler, { times: 1 });
  }

  async function fetch(input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = (init.method || "GET").toUpperCase();
    const key = url.host + url.pathname;
    let body = init.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { /* keep string */ }
    }
    const req = {
      method,
      url: url.toString(),
      host: url.host,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: headersToObject(init.headers),
      credentials: init.credentials,
      body,
    };
    requests.push(req);

    const route = routes.find((r) => r.times > 0 && r.method === method && r.re.test(key));
    if (!route) return makeResponse({ status: 404, json: { code: 404, message: "Not found (fake)" } });
    route.times -= 1;
    let spec = typeof route.handler === "function" ? await route.handler(req) : route.handler;
    if (spec instanceof Error) throw spec;
    return makeResponse(spec);
  }

  function makeResponse(spec = {}) {
    if (spec.networkError) throw new TypeError("Failed to fetch");
    const status = spec.status ?? 200;
    const headers = new Headers(spec.headers || {});
    let bodyText;
    if (spec.text != null) {
      bodyText = spec.text;
      if (!headers.has("content-type")) headers.set("content-type", spec.contentType || "text/html; charset=utf-8");
    } else {
      bodyText = JSON.stringify(spec.json ?? {});
      if (!headers.has("content-type")) headers.set("content-type", spec.contentType || "application/json; charset=utf-8");
    }
    const nullBody = status === 204 || status === 304;
    return new Response(nullBody ? null : bodyText, { status, headers });
  }

  const api = {
    on,
    once,
    fetch,
    requests,
    /** Requests that are not GET (i.e. writes). */
    writes: () => requests.filter((r) => r.method !== "GET"),
    reset() { requests.length = 0; },
    clearRoutes() { routes.length = 0; },
    // ── canned responses ──
    json: (json, status = 200) => ({ status, json }),
    status: (status, json = { code: status, message: `HTTP ${status}` }) => ({ status, json }),
    datadome: () => ({
      status: 403,
      text: '<html><head><title>vinted.co.uk</title></head><body><script src="https://geo.captcha-delivery.com/captcha/"></script></body></html>',
      headers: { "x-dd-b": "1" },
    }),
    datadomeHtml200: () => ({
      status: 200,
      text: '<html><body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x"></iframe></body></html>',
    }),
    envelope: (code, message = "error") => ({ status: 200, json: { code, message } }),
    fixture,
  };
  return api;
}

/** A fake Vinted pre-loaded with the standard read fixtures. */
export function createStandardFakeVinted({ me = fixture("me.json") } = {}) {
  const fv = createFakeVinted();
  const sellerId = me.user.id;
  fv.on("GET", "api.vinted.co.uk/inbox-notifications/v1/notifications", (req) => {
    const page = Number(req.query.page || 1);
    const all = fixture("notifications.json");
    if (page > 1) return { json: { ...all, notifications: [] } };
    return { json: all };
  });
  fv.on("GET", `core.vinted.co.uk/api/v2/wardrobe/${sellerId}/items`, { json: fixture("wardrobe.json") });
  fv.on("GET", "core.vinted.co.uk/api/v2/users/*", (req) => {
    const id = req.path.split("/").pop();
    const u = fixture("user.json");
    return { json: { ...u, user: { ...u.user, id: Number(id), login: `buyer_${id}` } } };
  });
  // Registered after users/* so it takes priority (later routes win).
  fv.on("GET", "core.vinted.co.uk/api/v2/users/current", { json: me });
  fv.on("GET", "core.vinted.co.uk/api/v2/user_feedbacks/summary", { json: fixture("feedback-summary.json") });
  fv.on("GET", "www.vinted.co.uk/items/*", (req) => {
    const id = req.path.split("/").pop();
    return { text: fixture("item-page.html").replaceAll("{{ITEM_ID}}", id) };
  });
  fv.on("GET", "api.vinted.co.uk/messaging/main/inbox", { json: fixture("inbox.json") });
  fv.on("GET", "api.vinted.co.uk/messaging/main/conversations/*", { json: fixture("conversation-new.json") });
  fv.on("GET", "core.vinted.co.uk/api/v2/conversations/*", { json: fixture("conversation-v2.json") });
  fv.on("GET", "core.vinted.co.uk/api/v2/transactions/*/offers/seller_options", { json: fixture("seller-options.json") });
  fv.on("GET", "api.vinted.co.uk/escrow-orders/api/v2/current-user/escrow-orders", { json: fixture("escrow-orders.json") });
  fv.on("GET", "api.vinted.co.uk/messaging/bundles/discounts/settings", { json: fixture("bundle-discounts.json") });
  return fv;
}
