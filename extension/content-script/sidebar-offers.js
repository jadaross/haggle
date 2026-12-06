/**
 * sidebar-offers.js — negotiation settings (H1-05), loaded after sidebar-inbox.js.
 *
 * - Settings: auto-accept %, max concessions per buyer, round offers to.
 * - Item drawer: per-item floor and auto-accept overrides (SET_ITEM_OVERRIDE;
 *   empty fields fall back to the defaults).
 * - Settings (H1-06): the follow-up offer to silent favouriters, the bundle
 *   window and cross-sell suggestions.
 */
(function (H) {
  "use strict";
  const U = H.util;
  const V = H.views;
  const esc = U.esc;
  const A = (H.extraActions = H.extraActions || {});
  (H.extraCss = H.extraCss || []).push(`
      .num-row { display: grid; grid-template-columns: 1fr 96px; gap: 8px; align-items: center; }
      .settings-check { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; line-height: 1.4; }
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
      </section>
      ${followUpSection(st, ui)}`;
  };

  function followUpSection(st, ui) {
    const lo = st.ladderOffer || null;
    return `
      <section class="settings-section" data-section="follow-up">
        <h2 class="section-title">Favourites</h2>
        <label class="settings-check"><input type="checkbox" data-fav="ladderOn"${lo ? " checked" : ""}> Send a private offer if a buyer doesn't answer the opener</label>
        <div class="num-row"><label class="settings-label" for="haggle-ladder-hours">After (hours)</label>
          <input id="haggle-ladder-hours" class="settings-input num" type="number" min="24" max="96" step="1" data-fav="afterHours" value="${esc(lo?.afterHours ?? 36)}"></div>
        <div class="num-row"><label class="settings-label" for="haggle-ladder-pct">Discount (%)</label>
          <input id="haggle-ladder-pct" class="settings-input num" type="number" min="5" max="30" step="1" data-fav="discountPct" value="${esc(lo?.discountPct ?? 10)}"></div>
        <div class="num-row"><label class="settings-label" for="haggle-bundle-window">Wait for more favourites from the same buyer (hours, 0 = don't)</label>
          <input id="haggle-bundle-window" class="settings-input num" type="number" min="0" max="12" step="1" data-fav="bundleWindowHours" value="${esc(st.bundleWindowHours ?? 6)}"></div>
        <label class="settings-check"><input type="checkbox" data-fav="crossSell"${st.crossSell ? " checked" : ""}> Openers may mention another item of yours in the same size</label>
        <p class="settings-hint">Never more than 2 messages per buyer and item, or 3 per buyer a week. The offer never goes below your lowest price, and it follows the "Send offers" mode.</p>
        <button class="btn btn-primary" data-action="save-favourites">Save favourites</button>
        <div class="form-msg" data-msg="favourites" role="status">${esc(ui.flash?.favourites || "")}</div>
      </section>`;
  }

  A["save-favourites"] = async (_el, ctx) => {
    const el = (k) => ctx.q(`[data-fav="${k}"]`);
    const res = await ctx.send({
      type: "SAVE_SETTINGS",
      settings: {
        ladderOffer: { enabled: !!el("ladderOn")?.checked, afterHours: Number(el("afterHours")?.value), discountPct: Number(el("discountPct")?.value) },
        bundleWindowHours: Number(el("bundleWindowHours")?.value),
        crossSell: !!el("crossSell")?.checked,
      },
    });
    await ctx.load();
    ctx.flash("favourites", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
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
