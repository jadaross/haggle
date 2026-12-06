/**
 * sidebar-offers.js — negotiation settings (H1-05), loaded after sidebar-inbox.js.
 *
 * - Settings: auto-accept %, max concessions per buyer, round offers to.
 * - Item drawer: per-item floor and auto-accept overrides (SET_ITEM_OVERRIDE;
 *   empty fields fall back to the defaults).
 */
(function (H) {
  "use strict";
  const U = H.util;
  const V = H.views;
  const esc = U.esc;
  const A = (H.extraActions = H.extraActions || {});
  (H.extraCss = H.extraCss || []).push(`
      .num-row { display: grid; grid-template-columns: 1fr 96px; gap: 8px; align-items: center; }
      .override-box { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
  `);
  const ROUND = [[0, "Don't round"], [0.5, "50p"], [1, "£1"], [5, "£5"]];

  const baseSettings = V.settings;
  V.settings = function (s, ui) {
    const st = s.settings || {};
    const round = Number(st.roundTo ?? 0.5);
    return baseSettings(s, ui) + `
      <section class="settings-section" data-section="negotiation">
        <h2 class="section-title">Offers</h2>
        <div class="num-row"><label class="settings-label" for="haggle-auto-accept">Accept offers at or above (% of the price)</label>
          <input id="haggle-auto-accept" class="settings-input num" type="number" min="50" max="100" step="1" data-neg="autoAcceptPct" value="${esc(st.autoAcceptPct ?? 95)}"></div>
        <div class="num-row"><label class="settings-label" for="haggle-max-conc">Most price drops per buyer</label>
          <input id="haggle-max-conc" class="settings-input num" type="number" min="0" max="10" step="1" data-neg="maxConcessions" value="${esc(st.maxConcessions ?? 3)}"></div>
        <div class="num-row"><label class="settings-label" for="haggle-round">Round offers to</label>
          <select id="haggle-round" class="settings-input" data-neg="roundTo">${ROUND.map(([v, l]) => `<option value="${v}"${v === round ? " selected" : ""}>${l}</option>`).join("")}</select></div>
        <p class="settings-hint">Offers never go below your max discount, and accepting or countering below the auto-accept line always asks you first. Change one item's limits from its item page (Leads → the item).</p>
        <button class="btn btn-primary" data-action="save-negotiation">Save offers</button>
        <div class="form-msg" data-msg="negotiation" role="status">${esc(ui.flash?.negotiation || "")}</div>
      </section>`;
  };

  A["save-negotiation"] = async (_el, ctx) => {
    const v = (k) => ctx.q(`[data-neg="${k}"]`)?.value;
    const res = await ctx.send({ type: "SAVE_SETTINGS", settings: { autoAcceptPct: Number(v("autoAcceptPct")), maxConcessions: Number(v("maxConcessions")), roundTo: Number(v("roundTo")) } });
    await ctx.load();
    ctx.flash("negotiation", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
  };

  // ── Item drawer: per-item limits ─────────────────────────────────────────────

  const baseDrawer = V.itemDrawer;
  V.itemDrawer = function (s, ui) {
    const html = baseDrawer(s, ui);
    const f = ui.itemFacts?.[ui.drawer.itemId];
    if (!f || f.loading) return html;
    const o = f.override || {};
    const d = f.defaults || {};
    const box = `
      <div class="override-box" data-section="item-override">
        <h2 class="section-title">Limits for this item</h2>
        <div class="num-row"><label class="settings-label" for="haggle-item-floor">Lowest price (% of the price)</label>
          <input id="haggle-item-floor" class="settings-input num" type="number" min="50" max="100" data-override="floorPct" value="${esc(o.floorPct ?? "")}" placeholder="${esc(d.floorPct ?? 75)}"></div>
        <div class="num-row"><label class="settings-label" for="haggle-item-accept">Accept at or above (%)</label>
          <input id="haggle-item-accept" class="settings-input num" type="number" min="50" max="100" data-override="autoAcceptPct" value="${esc(o.autoAcceptPct ?? "")}" placeholder="${esc(d.autoAcceptPct ?? 95)}"></div>
        <p class="settings-hint">Leave empty to use your usual settings.</p>
        <button class="btn btn-outline btn-sm" data-action="save-item-override">Save limits</button>
        <div class="form-msg" role="status">${esc(ui.flash?.override || "")}</div>
      </div>`;
    return html.replace(/<\/div>\s*$/, `${box}</div>`);
  };

  A["save-item-override"] = async (_el, ctx) => {
    const itemId = ctx.ui.drawer?.itemId;
    const v = (k) => ctx.q(`[data-override="${k}"]`)?.value.trim();
    const res = await ctx.send({ type: "SET_ITEM_OVERRIDE", itemId, floorPct: v("floorPct") || null, autoAcceptPct: v("autoAcceptPct") || null });
    if (res?.ok) ctx.ui.itemFacts[itemId] = { ...ctx.ui.itemFacts[itemId], override: res.override };
    ctx.flash("override", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
  };
})(window.Haggle = window.Haggle || {});
