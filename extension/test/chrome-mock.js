/**
 * chrome-mock.js — in-memory mock of the chrome.* APIs Haggle uses.
 *
 * The important part is `scripting.executeScript`: like real MV3 it serialises
 * `func` with toString() and re-evaluates it in a fresh scope, so an injected
 * function that references an outer-scope helper throws ReferenceError (bug B1).
 * Inside that scope `fetch` is the fake Vinted and `document` is a per-tab jsdom
 * page (cookies, data-haggle-csrf, <html lang>).
 */
import { JSDOM } from "jsdom";

function clone(v) {
  return v === undefined ? undefined : structuredClone(v);
}

function makeEvent() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    hasListener: (fn) => listeners.has(fn),
    _listeners: listeners,
    async _emit(...args) {
      const results = [];
      for (const fn of [...listeners]) results.push(await fn(...args));
      return results;
    },
  };
}

function makeStorageArea(areaName, onChanged) {
  let data = {};
  const area = {
    async get(keys) {
      if (keys == null) return clone(data);
      if (typeof keys === "string") keys = [keys];
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) if (k in data) out[k] = clone(data[k]);
        return out;
      }
      const out = {};
      for (const [k, def] of Object.entries(keys)) out[k] = k in data ? clone(data[k]) : clone(def);
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: clone(data[k]), newValue: clone(v) };
        data[k] = clone(v);
      }
      await onChanged._emit(changes, areaName);
    },
    async remove(keys) {
      const changes = {};
      for (const k of [].concat(keys)) {
        if (k in data) changes[k] = { oldValue: data[k] };
        delete data[k];
      }
      if (Object.keys(changes).length) await onChanged._emit(changes, areaName);
    },
    async clear() {
      data = {};
    },
    // test helpers
    _dump: () => clone(data),
    _load: (obj) => { data = clone(obj); },
  };
  return area;
}

/**
 * Build a fake page for a tab. `page` options: { csrf, anonId, lang, locale }.
 */
export function makePage({ csrf = null, anonId = "anon-test-0001", lang = "en-GB", locale = null } = {}) {
  const meta = locale ? `<meta name="iso-locale" content="${locale}">` : "";
  const dom = new JSDOM(`<!doctype html><html lang="${lang}"><head>${meta}</head><body></body></html>`, {
    url: "https://www.vinted.co.uk/",
  });
  const doc = dom.window.document;
  if (csrf) doc.documentElement.dataset.haggleCsrf = csrf;
  if (anonId) doc.cookie = `anon_id=${anonId}; path=/`;
  return dom;
}

/**
 * createChromeMock({ fetch }) → chrome-shaped object plus `_` helpers.
 * `fetch` is the function injected scripts see (normally fakeVinted.fetch).
 */
export function createChromeMock({ fetch: pageFetch = null } = {}) {
  const storageChanged = makeEvent();
  const alarmsMap = new Map();
  const onAlarm = makeEvent();
  const runtimeOnMessage = makeEvent();
  const tabsList = [];
  const pages = new Map(); // tabId → JSDOM
  const notificationsCreated = [];
  const badge = { text: "", color: null };
  const sentToTabs = [];
  const runtimeSent = [];
  const injections = [];
  let fetchImpl = pageFetch;

  const chrome = {
    storage: {
      sync: makeStorageArea("sync", storageChanged),
      local: makeStorageArea("local", storageChanged),
      session: makeStorageArea("session", storageChanged),
      onChanged: storageChanged,
    },
    alarms: {
      async create(name, info = {}) {
        let when = info.when;
        if (when == null) when = Date.now() + (info.delayInMinutes ?? info.periodInMinutes ?? 0) * 60_000;
        alarmsMap.set(name, { name, scheduledTime: when, periodInMinutes: info.periodInMinutes });
      },
      async get(name) {
        return clone(alarmsMap.get(name));
      },
      async getAll() {
        return [...alarmsMap.values()].map(clone);
      },
      async clear(name) {
        return alarmsMap.delete(name);
      },
      async clearAll() {
        alarmsMap.clear();
        return true;
      },
      onAlarm,
    },
    tabs: {
      async query(q = {}) {
        let out = tabsList.slice();
        if (q.url) {
          const patterns = [].concat(q.url).map((p) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
          out = out.filter((t) => patterns.some((re) => re.test(t.url)));
        }
        if (q.active != null) out = out.filter((t) => !!t.active === q.active);
        return out.map(clone);
      },
      async get(id) {
        return clone(tabsList.find((t) => t.id === id));
      },
      sendMessage(tabId, msg, cb) {
        sentToTabs.push({ tabId, msg: clone(msg) });
        if (cb) cb();
        return Promise.resolve();
      },
      async update(tabId, props) {
        const t = tabsList.find((x) => x.id === tabId);
        if (t) Object.assign(t, props);
        return clone(t);
      },
    },
    scripting: {
      async executeScript({ target, func, args = [], world } = {}) {
        const tab = tabsList.find((t) => t.id === target?.tabId);
        if (!tab) throw new Error(`No tab with id: ${target?.tabId}`);
        if (typeof func !== "function") throw new Error("executeScript mock supports func only");
        const dom = pages.get(tab.id) || makePage();
        pages.set(tab.id, dom);
        const win = dom.window;
        injections.push({ tabId: tab.id, world, args: clone(args) });
        // Re-evaluate from source: only args + browser globals are reachable.
        const src = func.toString();
        const factory = new Function(
          "fetch", "document", "window", "location", "navigator", "URL", "URLSearchParams", "Headers", "FormData", "console",
          `"use strict"; return (${src});`,
        );
        const boundFetch = (...a) => {
          if (!fetchImpl) throw new Error("chrome-mock: no page fetch configured");
          return fetchImpl(...a);
        };
        const fn = factory(boundFetch, win.document, win, win.location, win.navigator, URL, URLSearchParams, Headers, FormData, console);
        const result = await fn(...clone(args));
        return [{ documentId: "doc-" + tab.id, frameId: 0, result: clone(result) }];
      },
    },
    cookies: {
      async get({ url, name }) {
        const tab = tabsList[0];
        const dom = tab ? pages.get(tab.id) : null;
        if (!dom) return null;
        const m = dom.window.document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
        return m ? { name, value: decodeURIComponent(m[1]), domain: new URL(url).hostname } : null;
      },
    },
    runtime: {
      id: "haggle-test",
      lastError: undefined,
      onMessage: runtimeOnMessage,
      onInstalled: makeEvent(),
      onStartup: makeEvent(),
      sendMessage(msg, cb) {
        runtimeSent.push(clone(msg));
        const p = (async () => {
          for (const fn of runtimeOnMessage._listeners) {
            let resolved;
            const done = new Promise((r) => (resolved = r));
            const keep = fn(clone(msg), { id: "haggle-test" }, resolved);
            if (keep === true) return done;
          }
          return undefined;
        })();
        if (cb) p.then(cb);
        return p;
      },
      getURL: (p) => `chrome-extension://haggle-test/${p}`,
    },
    notifications: {
      async create(id, opts) {
        const nid = typeof id === "string" ? id : "n" + notificationsCreated.length;
        notificationsCreated.push({ id: nid, opts: clone(typeof id === "string" ? opts : id) });
        return nid;
      },
      async clear() { return true; },
      onClicked: makeEvent(),
    },
    action: {
      async setBadgeText({ text }) { badge.text = text; },
      async setBadgeBackgroundColor({ color }) { badge.color = color; },
    },
  };

  chrome._ = {
    alarms: alarmsMap,
    notifications: notificationsCreated,
    badge,
    sentToTabs,
    runtimeSent,
    injections,
    setFetch(f) { fetchImpl = f; },
    /** Add a Vinted tab. Returns the tab. */
    addTab(props = {}, page = {}) {
      const id = props.id ?? tabsList.length + 1;
      const tab = {
        id,
        url: "https://www.vinted.co.uk/",
        status: "complete",
        discarded: false,
        frozen: false,
        active: true,
        lastAccessed: Date.now(),
        windowId: 1,
        ...props,
      };
      tabsList.push(tab);
      pages.set(id, makePage(page));
      return tab;
    },
    removeTab(id) {
      const i = tabsList.findIndex((t) => t.id === id);
      if (i >= 0) tabsList.splice(i, 1);
      pages.delete(id);
    },
    page(id) { return pages.get(id); },
    tabs: tabsList,
    /** Fire an alarm by name (removes one-shots like Chrome does). */
    async fireAlarm(name) {
      const a = alarmsMap.get(name);
      if (!a) throw new Error(`No alarm ${name}`);
      if (!a.periodInMinutes) alarmsMap.delete(name);
      else a.scheduledTime = Date.now() + a.periodInMinutes * 60_000;
      await onAlarm._emit(clone(a));
    },
    /** Fire every alarm whose scheduledTime <= now, in time order. */
    async fireDueAlarms(now = Date.now()) {
      const due = [...alarmsMap.values()].filter((a) => a.scheduledTime <= now).sort((a, b) => a.scheduledTime - b.scheduledTime);
      for (const a of due) await chrome._.fireAlarm(a.name);
      return due.map((a) => a.name);
    },
  };

  return chrome;
}

/** Install a fresh mock as globalThis.chrome. Returns it. */
export function installChromeMock(opts) {
  const chrome = createChromeMock(opts);
  globalThis.chrome = chrome;
  return chrome;
}
