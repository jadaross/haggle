/**
 * Mount the real sidebar scripts in jsdom with a scripted service worker (H1 UI tests).
 * `respond(msg)` answers each chrome.runtime.sendMessage; GET_STATE returns the snapshot.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const ROOT = new URL("..", import.meta.url).pathname;
export const SIDEBAR_FILES = JSON.parse(readFileSync(ROOT + "manifest.json", "utf8"))
  .content_scripts.flatMap((c) => c.js)
  .filter((f) => f.startsWith("content-script/sidebar"));

const open = [];
export function closeAll() { while (open.length) open.pop().close(); }

export function mountSidebar(snapshot, { respond = () => ({ ok: true }) } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body></body></html>`, { url: "https://www.vinted.co.uk/", runScripts: "outside-only" });
  const w = dom.window;
  const sent = [];
  const listeners = [];
  let current = snapshot;
  w.chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        sent.push(msg);
        const res = msg.type === "GET_STATE" ? current : respond(msg);
        Promise.resolve(res).then((r) => cb && cb(r));
      },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  };
  for (const f of SIDEBAR_FILES) w.eval(readFileSync(ROOT + f, "utf8"));
  open.push(w);
  const shadow = w.document.getElementById("haggle-sidebar-host").shadowRoot;
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
  const $ = (sel) => shadow.querySelector(sel);
  const $$ = (sel) => [...shadow.querySelectorAll(sel)];
  const click = async (sel) => {
    const el = typeof sel === "string" ? $(sel) : sel;
    if (!el) throw new Error(`no element ${sel}`);
    el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await flush();
  };
  const type = (sel, value) => {
    const el = $(sel);
    if (!el) throw new Error(`no element ${sel}`);
    el.value = value;
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const openTab = async (tab) => {
    await flush();
    if (!$(".popover")) await click('[data-action="toggle-popover"]');
    if (tab) await click(`[data-tab="${tab}"]`);
  };
  const keydown = async (key, target = null) => {
    (target || w.document).dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true }));
    await flush();
  };
  return { w, shadow, sent, listeners, $, $$, click, type, flush, openTab, keydown, setState: (s) => (current = s) };
}
