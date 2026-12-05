/**
 * presence.js — content-script heartbeat (classic script, not a module).
 *
 * The guard only lets automated writes through if the user interacted with a
 * Vinted tab in the last 12 h. On pointerdown / keydown / visibilitychange
 * (to visible) we tell the service worker, throttled to once per minute.
 * Loaded before sidebar.js via manifest content_scripts.
 */
(function (root) {
  const INTERVAL_MS = 60_000;

  function createHeartbeat(send, { intervalMs = INTERVAL_MS, now = () => Date.now() } = {}) {
    let last = -Infinity;
    return function beat() {
      const t = now();
      if (t - last < intervalMs) return false;
      last = t;
      try { send(); } catch (_) { /* extension reloaded; ignore */ }
      return true;
    };
  }

  function install(win, send) {
    const beat = createHeartbeat(send);
    const opts = { capture: true, passive: true };
    win.addEventListener("pointerdown", beat, opts);
    win.addEventListener("keydown", beat, opts);
    win.document.addEventListener("visibilitychange", () => {
      if (win.document.visibilityState === "visible") beat();
    }, opts);
    return beat;
  }

  root.HagglePresence = { createHeartbeat, install, INTERVAL_MS };

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id && root.document && !root.__hagglePresence) {
    root.__hagglePresence = true;
    install(root, () => chrome.runtime.sendMessage({ type: "presence.heartbeat" }, () => void chrome.runtime.lastError));
  }
})(typeof window !== "undefined" ? window : globalThis);
