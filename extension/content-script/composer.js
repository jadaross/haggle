/**
 * composer.js — tells the SW when you start typing a reply on Vinted (H1-04).
 *
 * On /inbox/{conversationId}, focus or input in a text box (outside Haggle's own
 * sidebar) posts USER_COMPOSING {convId}; the co-pilot then cancels any
 * scheduled auto-reply for that conversation. Throttled to once per 20 s per
 * conversation. Classic script, loaded before the sidebar.
 */
(function (root) {
  const THROTTLE_MS = 20_000;
  const CONV_PATH = /^\/inbox\/([0-9a-f]{8}-[0-9a-f-]{27}|\d+)(?:[/?#]|$)/i;

  function convIdFrom(pathname) {
    const m = CONV_PATH.exec(pathname || "");
    return m ? m[1] : null;
  }

  function isComposer(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.id === "haggle-sidebar-host" || el.closest?.("#haggle-sidebar-host")) return false;
    const tag = el.tagName;
    return tag === "TEXTAREA" || (tag === "INPUT" && /^(text|search)?$/i.test(el.type || "")) || el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true";
  }

  function install(win, send, { now = () => Date.now() } = {}) {
    const last = new Map();
    const handler = (e) => {
      const convId = convIdFrom(win.location.pathname);
      if (!convId || !isComposer(e.target)) return;
      const t = now();
      if (t - (last.get(convId) ?? -Infinity) < THROTTLE_MS) return;
      last.set(convId, t);
      try { send(convId); } catch (_) { /* extension reloaded */ }
    };
    win.document.addEventListener("focusin", handler, true);
    win.document.addEventListener("input", handler, true);
    return handler;
  }

  root.HaggleComposer = { install, convIdFrom, isComposer, THROTTLE_MS };

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id && root.document && !root.__haggleComposer) {
    root.__haggleComposer = true;
    install(root, (convId) => chrome.runtime.sendMessage({ type: "USER_COMPOSING", convId }, () => void chrome.runtime.lastError));
  }
})(typeof window !== "undefined" ? window : globalThis);
