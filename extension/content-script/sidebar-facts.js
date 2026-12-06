/**
 * sidebar-facts.js — item fact sheet UI (H1-03), loaded after sidebar-views.js.
 *
 * - Today: "Buyers asked" cards, one per (item, question) with how many buyers
 *   asked; Save & reply stores the answer (SAVE_FACT) and the co-pilot (H1-04)
 *   redrafts every conversation waiting on it.
 * - Item drawer (from Leads / Inbox rows): every fact for the item, editable,
 *   with a source badge (yours / from the description / all items).
 * - Settings: answers for all items (wardrobe defaults, item id "*").
 *
 * Snapshot: s.facts = { pending: [{itemId, key, label, askCount, firstAskedAt, buyer, item}],
 *                        labels: {key: label}, common: [key], defaults: {key: answer} }
 */
(function (H) {
  "use strict";
  const U = H.util;
  const V = H.views;
  const esc = U.esc;
  const A = (H.extraActions = H.extraActions || {});
  (H.extraCss = H.extraCss || []).push(`
      .fact-card { padding: 14px 0; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px; }
      .fact-card:last-of-type { border-bottom: 0; }
      .fact-q { font-size: 14px; }
      .fact-q b { font-weight: 600; }
      .fact-answer-row { display: flex; gap: 8px; align-items: center; }
      .fact-answer-row .settings-input { flex: 1; min-width: 0; }
      .fact-all { font-size: 13px; color: var(--text-2); display: flex; gap: 6px; align-items: center; }
      .drawer-head { display: flex; gap: 12px; align-items: flex-start; padding-bottom: 12px; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
      .drawer-head .item-main { flex: 1; min-width: 0; }
      .fact-row { display: grid; grid-template-columns: 1fr; gap: 6px; padding: 10px 0; border-bottom: 1px solid var(--border); }
      .fact-row:last-of-type { border-bottom: 0; }
      .fact-label { font-size: 13px; font-weight: 600; display: flex; gap: 8px; align-items: center; }
      .badge { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: var(--bubble); color: var(--accent-hover); }
      .badge.description { background: var(--warn-bg); color: var(--warn-fg); }
      .badge.all { background: var(--border); color: var(--text-2); }
      .badge.missing { background: var(--danger-bg); color: var(--danger-fg); }
  `);

  const labelOf = (s, key) => s.facts?.labels?.[key] || U.words(key.replace(/^measurements\./, "").replace(/_cm$/, ""));
  const fid = (itemId, key) => `${itemId}|${key}`;

  // ── Today: buyers asked ──────────────────────────────────────────────────────

  V.factCards = function (s, ui) {
    const pending = s.facts?.pending || [];
    if (!pending.length) return "";
    const card = (p) => {
      const id = esc(fid(p.itemId, p.key));
      const others = p.askCount > 1 ? ` and ${p.askCount - 1} other${p.askCount > 2 ? "s" : ""}` : "";
      return `<div class="fact-card" data-fact-card="${id}">
        <div class="item-row">${U.thumb(p.item?.photo)}
          <div class="item-main">
            <div class="item-line"><span class="item-title">${esc(p.item?.title || `Item ${p.itemId}`)}</span>${p.item?.price ? `<span class="item-price num">${esc(U.money(p.item.price))}</span>` : ""}</div>
            <div class="fact-q"><b>${esc(p.buyer || "A buyer")}</b>${esc(others)} asked about <b>${esc(labelOf(s, p.key))}</b></div>
          </div>
        </div>
        <div class="fact-answer-row">
          <input class="settings-input" data-fact-input="${id}" maxlength="300" placeholder="Your answer, e.g. ${p.key.startsWith("measurements.") ? "48cm" : "yes, smoke free"}" aria-label="Answer about ${esc(labelOf(s, p.key))}" value="${esc(ui.factDrafts?.[fid(p.itemId, p.key)] || "")}">
          <button class="btn btn-primary" data-action="save-fact" data-item="${esc(p.itemId)}" data-key="${esc(p.key)}">Save &amp; reply</button>
        </div>
        ${p.key.startsWith("measurements.") ? "" : `<label class="fact-all"><input type="checkbox" data-fact-all="${id}"> Use this answer for all my items</label>`}
        ${ui.errors?.[`fact:${fid(p.itemId, p.key)}`] ? `<div class="form-msg error">${esc(ui.errors[`fact:${fid(p.itemId, p.key)}`])}</div>` : ""}
      </div>`;
    };
    return `<h2 class="section-title">Buyers asked <span class="num muted">${pending.length}</span></h2>${pending.map(card).join("")}`;
  };

  // Keep typed answers across re-renders.
  (H.extraInput = H.extraInput || []).push((e, ctx) => {
    const id = e.target?.dataset?.factInput;
    if (id) (ctx.ui.factDrafts = ctx.ui.factDrafts || {})[id] = e.target.value;
  });

  const baseToday = V.today;
  V.today = (s, ui) => V.factCards(s, ui) + baseToday(s, ui);

  A["save-fact"] = async (el, ctx) => {
    const { item, key } = el.dataset;
    const id = fid(item, key);
    const input = ctx.q(`[data-fact-input=${JSON.stringify(id)}]`);
    const answer = input?.value.trim();
    if (!answer) { ctx.ui.errors[`fact:${id}`] = "Type an answer first."; return ctx.render(); }
    const all = ctx.q(`[data-fact-all=${JSON.stringify(id)}]`)?.checked;
    el.disabled = true;
    const res = await ctx.send({ type: "SAVE_FACT", itemId: all ? "*" : item, key, answer });
    if (res?.ok) { delete ctx.ui.errors[`fact:${id}`]; if (ctx.ui.factDrafts) delete ctx.ui.factDrafts[id]; }
    else ctx.ui.errors[`fact:${id}`] = `Not saved: ${res?.error || "no response"}`;
    await ctx.load();
  };

  // ── Item drawer ──────────────────────────────────────────────────────────────

  const SOURCE = { seller: ["", "yours"], description: ["description", "from description"], inferred: ["description", "inferred"] };

  V.itemDrawer = function (s, ui) {
    const d = ui.drawer;
    const f = ui.itemFacts?.[d.itemId] || { loading: true };
    const item = f.item || {};
    const facts = f.facts || [];
    const have = new Set(facts.map((x) => x.question_key));
    const labels = s.facts?.labels || {};
    const row = (x) => {
      const [cls, word] = x.item_id === "*" ? ["all", "all items"] : SOURCE[x.source] || ["", x.source];
      return `<div class="fact-row" data-fact-row="${esc(x.question_key)}">
        <div class="fact-label">${esc(labelOf(s, x.question_key))} <span class="badge ${cls}">${esc(word)}</span></div>
        <div class="fact-answer-row">
          <input class="settings-input" data-drawer-fact="${esc(x.question_key)}" maxlength="300" value="${esc(x.answer)}" aria-label="${esc(labelOf(s, x.question_key))}">
          <button class="btn btn-outline btn-sm" data-action="drawer-save-fact" data-key="${esc(x.question_key)}">Save</button>
          ${x.item_id === "*" ? "" : `<button class="btn btn-text btn-sm" data-action="drawer-delete-fact" data-key="${esc(x.question_key)}">Remove</button>`}
        </div></div>`;
    };
    const missing = (d.missing || []).filter((k) => !have.has(k));
    const options = Object.keys(labels).filter((k) => !have.has(k))
      .map((k) => `<option value="${esc(k)}"${missing[0] === k ? " selected" : ""}>${esc(U.words(labels[k]))}</option>`).join("");
    return `
      <div class="drawer" data-drawer="item">
        <button class="link-btn" data-action="close-drawer">← Back</button>
        <div class="drawer-head">${U.thumb(item.photo)}
          <div class="item-main">
            <div class="item-line"><span class="item-title">${esc(item.title || `Item ${d.itemId}`)}</span>${item.price ? `<span class="item-price num">${esc(U.money(item.price))}</span>` : ""}</div>
            <div class="item-sub">What Haggle may tell buyers about this item</div>
          </div>
        </div>
        ${missing.length ? `<div class="fact-label">Buyers asked about: ${missing.map((k) => `<span class="badge missing">${esc(labelOf(s, k))}</span>`).join(" ")}</div>` : ""}
        ${f.loading ? `<div class="empty">Loading facts…</div>` : f.error ? `<div class="form-msg error">${esc(f.error)}</div>` : facts.length ? facts.map(row).join("") : `<div class="empty">No facts yet. Answers you give buyers are saved here and reused.</div>`}
        ${f.loading ? "" : `<h2 class="section-title">Add a fact</h2>
        <div class="fact-answer-row"><select class="settings-input" data-drawer-new-key aria-label="Fact">${options}</select></div>
        <div class="fact-answer-row"><input class="settings-input" data-drawer-new-answer maxlength="300" placeholder="Answer" aria-label="Answer">
          <button class="btn btn-primary btn-sm" data-action="drawer-add-fact">Add</button></div>`}
        <div class="form-msg" role="status">${esc(ui.flash?.drawer || "")}</div>
      </div>`;
  };

  const baseBody = V.body;
  V.body = (s, ui) => (ui.drawer?.kind === "item" ? V.itemDrawer(s, ui) : baseBody(s, ui));

  async function loadItemFacts(ctx, itemId) {
    ctx.ui.itemFacts = ctx.ui.itemFacts || {};
    const prev = ctx.ui.itemFacts[itemId];
    ctx.ui.itemFacts[itemId] = { ...prev, loading: !prev?.facts };
    ctx.render();
    const res = await ctx.send({ type: "GET_ITEM_FACTS", itemId });
    ctx.ui.itemFacts[itemId] = res?.ok
      ? { facts: res.facts, item: res.item, override: res.override || null, defaults: res.defaults || null }
      : { ...prev, loading: false, error: `Couldn't load facts: ${res?.error || "no response"}` };
    ctx.render();
  }
  H.loadItemFacts = loadItemFacts;

  A["open-item"] = (el, ctx) => {
    ctx.ui.drawer = { kind: "item", itemId: el.dataset.item, missing: (el.dataset.missing || "").split(",").filter(Boolean) };
    return loadItemFacts(ctx, el.dataset.item);
  };
  A["close-drawer"] = (_el, ctx) => { ctx.ui.drawer = null; ctx.render(); };

  async function drawerSave(ctx, key, answer) {
    const itemId = ctx.ui.drawer.itemId;
    if (!answer) return;
    const res = await ctx.send({ type: "SAVE_FACT", itemId, key, answer });
    await loadItemFacts(ctx, itemId);
    ctx.flash("drawer", res?.ok ? "Saved" : `Not saved: ${res?.error || "no response"}`);
  }
  A["drawer-save-fact"] = (el, ctx) =>
    drawerSave(ctx, el.dataset.key, ctx.q(`[data-drawer-fact=${JSON.stringify(el.dataset.key)}]`)?.value.trim());
  A["drawer-add-fact"] = (_el, ctx) =>
    drawerSave(ctx, ctx.q("[data-drawer-new-key]")?.value, ctx.q("[data-drawer-new-answer]")?.value.trim());
  A["drawer-delete-fact"] = async (el, ctx) => {
    const itemId = ctx.ui.drawer.itemId;
    const res = await ctx.send({ type: "DELETE_FACT", itemId, key: el.dataset.key });
    await loadItemFacts(ctx, itemId);
    ctx.flash("drawer", res?.ok ? "Removed" : `Not removed: ${res?.error || "no response"}`);
  };

  // ── Settings: answers for all items ──────────────────────────────────────────

  const baseSettings = V.settings;
  V.settings = function (s, ui) {
    const common = s.facts?.common || [];
    const defaults = s.facts?.defaults || {};
    const section = common.length ? `
      <section class="settings-section" data-section="fact-defaults">
        <h2 class="section-title">Answers for all items</h2>
        <p class="settings-hint">Haggle uses these when a buyer asks and the item has no answer of its own. Links and phone numbers are removed.</p>
        ${common.map((k) => `<label class="settings-label" for="fact-default-${esc(k)}">${esc(U.words(labelOf(s, k)))}</label>
          <input id="fact-default-${esc(k)}" class="settings-input" data-default-fact="${esc(k)}" maxlength="300" value="${esc(defaults[k] || "")}">`).join("")}
        <button class="btn btn-primary" data-action="save-fact-defaults">Save answers</button>
        <div class="form-msg" data-msg="fact-defaults" role="status">${esc(ui.flash?.["fact-defaults"] || "")}</div>
      </section>` : "";
    return baseSettings(s, ui) + section;
  };

  A["save-fact-defaults"] = async (_el, ctx) => {
    const defaults = ctx.state().facts?.defaults || {};
    let failed = null;
    for (const inp of ctx.q("[data-section=fact-defaults]")?.querySelectorAll("[data-default-fact]") || []) {
      const key = inp.dataset.defaultFact;
      const v = inp.value.trim();
      if (!v || v === defaults[key]) continue;
      const res = await ctx.send({ type: "SAVE_FACT", itemId: "*", key, answer: v });
      if (!res?.ok) failed = res?.error || "no response";
    }
    await ctx.load();
    ctx.flash("fact-defaults", failed ? `Not saved: ${failed}` : "Saved");
  };
})(window.Haggle = window.Haggle || {});
