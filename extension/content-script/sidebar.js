/**
 * sidebar.js — mounts the Haggle sidebar on Vinted pages and wires events (H0-06).
 *
 * Load order (manifest.json): lib/presence.js, sidebar-util.js, sidebar-css.js,
 * sidebar-views.js, sidebar-facts.js, sidebar-inbox.js, sidebar.js — all share
 * window.Haggle (no ES modules in content scripts, no build step). Renders in a
 * Shadow DOM. Feature files add views to H.views, CSS to H.extraCss and click
 * handlers to H.extraActions[name](el, ctx); ctx = {send, load, render, ui, q, state, flash}.
 *
 * Talks to the service worker only through typed messages:
 *   GET_STATE → snapshot · APPROVE {id, text} · DISCARD {id} · SET_MODE {actionType, mode}
 *   SET_KILL_SWITCH {on} · RESET_BREAKER · SET_QUIET_HOURS {quietHours}
 *   SET_BUDGETS {overrides} · SAVE_SETTINGS {settings}
 * and listens for the single STATE_UPDATED broadcast.
 */
(function (H) {
  "use strict";
  if (document.getElementById("haggle-sidebar-host")) return;
  const V = H.views;

  let state = {};
  const ui = { open: false, tab: "today", leadFilter: "all", editing: {}, drafts: {}, errors: {}, flash: {}, confirm: null };

  const send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          void chrome.runtime.lastError;
          resolve(res);
        });
      } catch (e) {
        resolve({ ok: false, error: e.message });
      }
    });

  // ── Mount ───────────────────────────────────────────────────────────────────

  if (!document.getElementById("haggle-fonts-link") && document.head) {
    const link = document.createElement("link");
    link.id = "haggle-fonts-link";
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Schibsted+Grotesk:wght@400;500;600;700&display=swap";
    document.head.appendChild(link);
  }
  const host = document.createElement("div");
  host.id = "haggle-sidebar-host";
  Object.assign(host.style, { position: "fixed", inset: "0", width: "100%", height: "100%", zIndex: "2147483647", pointerEvents: "none" });
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = H.css() + (H.extraCss || []).join("\n");
  shadow.appendChild(style);
  const root = document.createElement("div");
  root.id = "sidebar";
  shadow.appendChild(root);

  /** Don't re-render under the user's cursor (settings inputs, edited drafts). */
  function typing() {
    const a = shadow.activeElement;
    return Object.keys(ui.editing).length > 0 || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }

  function render() {
    // Keep in-progress text edits across re-renders.
    shadow.querySelectorAll("textarea.message-textarea").forEach((t) => (ui.drafts[t.dataset.id] = t.value));
    root.innerHTML = V.app(state, ui);
  }

  async function load() {
    const snap = await send({ type: "GET_STATE" });
    if (snap && !snap.error) state = snap;
    render();
  }

  // ── Actions ─────────────────────────────────────────────────────────────────

  const q = (sel) => shadow.querySelector(sel);
  const flash = (key, text) => {
    ui.flash[key] = text;
    render();
    setTimeout(() => { ui.flash[key] = ""; render(); }, 2500);
  };

  const actions = {
    "toggle-popover": () => { ui.open = !ui.open; ui.confirm = null; if (ui.open) load(); else render(); },
    edit: (el) => { ui.editing[el.dataset.id] = true; render(); },
    approve: async (el) => {
      const id = el.dataset.id;
      const ta = q(`textarea.message-textarea[data-id=${JSON.stringify(id)}]`);
      const text = ta ? ta.value : ui.editing[id] ? ui.drafts[id] : undefined;
      const res = await send({ type: "APPROVE", id, text });
      if (res?.ok) { delete ui.editing[id]; delete ui.drafts[id]; delete ui.errors[id]; }
      else ui.errors[id] = `Not sent: ${res?.error || "no response"}`;
      await load();
    },
    discard: async (el) => {
      const id = el.dataset.id;
      await send({ type: "DISCARD", id });
      delete ui.editing[id]; delete ui.drafts[id]; delete ui.errors[id];
      await load();
    },
    "set-mode": (el) => chooseMode(el.dataset.type, el.dataset.mode),
    "lead-filter": (el) => { ui.leadFilter = el.dataset.filter || "all"; render(); },
    "send-now": async (el) => { await send({ type: "SEND_NOW", id: el.dataset.leadId }); await load(); },
    "send-all-now": async () => { await send({ type: "SEND_NOW" }); await load(); },
    "kill-switch": async (el) => { await send({ type: "SET_KILL_SWITCH", on: el.dataset.on === "true" }); await load(); },
    "ask-reset-breaker": () => { ui.confirm = { kind: "reset-breaker" }; render(); },
    "ask-enable-auto": (el) => { ui.confirm = { kind: "enable-auto", actionType: el.dataset.type }; render(); },
    "confirm-no": () => { ui.confirm = null; render(); },
    "confirm-yes": async () => {
      const c = ui.confirm;
      ui.confirm = null;
      if (c?.kind === "reset-breaker") await send({ type: "RESET_BREAKER" });
      if (c?.kind === "enable-auto") await send({ type: "SET_MODE", actionType: c.actionType, mode: "auto" });
      await load();
    },
    "save-settings": async () => {
      const settings = {
        enabled: !!q('[data-setting="enabled"]')?.checked,
        globalFloorPct: 100 - Number(q('[data-setting="maxDiscount"]')?.value || 25),
        persona: q('[data-setting="persona"]')?.value.trim() || "",
        voiceExamples: (q('[data-setting="voiceExamples"]')?.value || "").split("\n").map((l) => l.trim()).filter(Boolean),
      };
      const key = q('[data-setting="apiKey"]')?.value.trim();
      if (key) settings.apiKey = key;
      const res = await send({ type: "SAVE_SETTINGS", settings });
      await load();
      flash("settings", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
    },
    "save-quiet": async () => {
      const quietHours = {
        enabled: !!q('[data-quiet="enabled"]')?.checked,
        start: q('[data-quiet="start"]')?.value || "23:00",
        end: q('[data-quiet="end"]')?.value || "08:00",
      };
      const res = await send({ type: "SET_QUIET_HOURS", quietHours });
      await load();
      flash("quiet", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
    },
    "save-budgets": async () => {
      const overrides = H.collectBudgets(shadow, state.defaults?.budgets || {});
      const res = await send({ type: "SET_BUDGETS", overrides });
      await load();
      flash("budgets", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
    },
  };

  /** Read the limit inputs, clamped to [0, default]: the UI can only lower limits. */
  H.collectBudgets = function (scope, defaults) {
    const out = {};
    scope.querySelectorAll("input[data-budget]").forEach((inp) => {
      const b = inp.dataset.budget;
      const f = inp.dataset.field;
      const def = defaults[b]?.[f];
      if (def == null) return;
      let v = Math.floor(Number(inp.value));
      if (!Number.isFinite(v) || v < 0) v = 0;
      v = Math.min(v, def);
      inp.value = String(v);
      (out[b] = out[b] || {})[f] = v;
    });
    return out;
  };

  const ctx = { send, load, render: () => render(), ui, q, state: () => state, flash: (k, t) => flash(k, t), typing: () => typing(), shadow };

  root.addEventListener("click", (e) => {
    const tabBtn = e.target.closest("[data-tab]");
    if (tabBtn) { ui.tab = tabBtn.dataset.tab; ui.confirm = null; ui.drawer = null; render(); return; }
    const el = e.target.closest("[data-action]");
    const fn = el && (actions[el.dataset.action] || H.extraActions?.[el.dataset.action]);
    if (!fn) return;
    e.stopPropagation();
    fn(el, ctx);
  });
  /** One path for the mode select and its segmented buttons: auto always asks first. */
  function chooseMode(actionType, mode) {
    if (mode === "auto") {
      const sel = q(`select[data-mode-type=${JSON.stringify(actionType)}]`);
      if (sel) sel.value = state.guard?.modes?.[actionType] || "dry_run";
      ui.confirm = { kind: "enable-auto", actionType };
      render();
    } else send({ type: "SET_MODE", actionType, mode }).then(load);
  }

  root.addEventListener("change", (e) => {
    const sel = e.target.closest("select[data-mode-type]");
    if (sel) chooseMode(sel.dataset.modeType, sel.value);
  });
  root.addEventListener("input", (e) => {
    if (e.target.matches?.('[data-setting="maxDiscount"]')) {
      const d = q("[data-floor-display]");
      if (d) d.textContent = `${e.target.value}% off`;
    }
    for (const f of H.extraInput || []) f(e, ctx);
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "STATE_UPDATED" && message.data) {
      state = message.data;
      if (!typing()) render();
    }
    if (message?.type === "sidebar_navigate") {
      ui.open = true;
      ui.tab = message.tab === "pending" ? "today" : message.tab || "today";
      load();
    }
    return false;
  });

  // ── Close on outside click / Esc; survive SPA navigation ────────────────────

  document.addEventListener("click", (e) => {
    if (!ui.open || host.contains(e.target)) return;
    ui.open = false;
    render();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (ui.open && !ui.confirm) for (const f of H.extraKeys || []) if (f(e, ctx)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key !== "Escape" || !ui.open) return;
    if (ui.confirm) ui.confirm = null;
    else if (ui.drawer) ui.drawer = null;
    else ui.open = false;
    render();
  });
  const survival = new MutationObserver(() => {
    if (!document.documentElement.contains(host)) document.documentElement.appendChild(host);
  });
  survival.observe(document.documentElement, { childList: true });
  if (document.body) survival.observe(document.body, { childList: true });
  let lastHref = location.href;
  setInterval(() => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (!document.documentElement.contains(host)) document.documentElement.appendChild(host);
    if (ui.open) { ui.open = false; ui.confirm = null; render(); }
  }, 1000);
  // Countdowns ("sends in 12m") stay fresh while open.
  setInterval(() => { if (ui.open && !ui.confirm && !typing()) render(); }, 30_000);

  H.sidebar = { render, load, ui, getState: () => state, actions, ctx };
  load();
})(window.Haggle = window.Haggle || {});
