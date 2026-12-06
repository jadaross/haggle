/**
 * sidebar-inbox.js — the Inbox tab (H1-04), loaded after sidebar-facts.js.
 *
 * List: conversations waiting for you, longest wait first, with the buyer, item,
 * last message, intent and the draft. Drawer: the thread (last 20), item card
 * with price and floor, facts with missing ones highlighted, the editable draft,
 * the proposed offer with a slider bounded to [floor, list] (and Vinted's
 * range), and Send / Send + offer / Regenerate / Open in Vinted / Dismiss.
 * Keys (list or drawer, not while typing): J/K move, Enter opens or sends, E edits.
 * There's no "send all", on purpose.
 *
 * Snapshot: s.inbox = { rows: [{convId, buyer, itemId, state, lastBuyerText, lastBuyerMsgAt, item, draft}] }.
 * Drawer data comes from GET_CONVERSATION (cached thread, no Vinted read).
 */
(function (H) {
  "use strict";
  const U = H.util;
  const V = H.views;
  const esc = U.esc;
  const A = (H.extraActions = H.extraActions || {});
  // H1-05: the Vinted step that goes with each action (offer first, the text 20–60 s later).
  const STEP_LABEL = {
    reply_and_offer: "Send + offer",
    counter_offer: "Counter + send",
    accept_offer: "Accept + send",
    decline_offer: "Decline + send",
    reserve: "Reserve + send",
  };
  /** Does this draft have a Vinted step, and does the seller pick its price (slider)? */
  function stepOf(d) {
    if (!d || !STEP_LABEL[d.action] || d.offerDone) return null;
    const request = d.openOffer?.direction === "buyer" && d.openOffer.offerRequestId;
    if (d.action === "decline_offer" && !request) return null; // a price only written in text: nothing to decline on Vinted
    const priced = d.action === "reply_and_offer" || d.action === "counter_offer" || (d.action === "accept_offer" && !request);
    if (priced && d.offerPrice == null) return null;
    return { label: STEP_LABEL[d.action], priced };
  }
  (H.extraCss = H.extraCss || []).push(`
      .conv-row { display: flex; gap: 12px; align-items: flex-start; padding: 12px 8px; margin: 0 -8px; border-bottom: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
      .conv-row:last-child { border-bottom: 0; }
      .conv-row:hover, .conv-row.focused { background: var(--bubble); }
      .conv-row.focused { outline: 2px solid var(--accent); outline-offset: -2px; }
      .conv-snippet { font-size: 13px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .conv-draft { font-size: 13px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .intent-chip { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: var(--border); color: var(--text-2); white-space: nowrap; }
      .intent-chip.haggle, .intent-chip.ready_to_buy { background: var(--warn-bg); color: var(--warn-fg); }
      .intent-chip.hostile, .intent-chip.spam_or_offplatform { background: var(--danger-bg); color: var(--danger-fg); }
      .thread { display: flex; flex-direction: column; gap: 6px; padding: 8px 0 12px; border-bottom: 1px solid var(--border); max-height: 260px; overflow-y: auto; }
      .msg { max-width: 82%; padding: 7px 11px; border-radius: 14px; font-size: 13px; line-height: 1.35; white-space: pre-wrap; overflow-wrap: anywhere; }
      .msg.buyer { align-self: flex-start; background: var(--border); }
      .msg.seller { align-self: flex-end; background: var(--bubble); }
      .msg.system { align-self: center; background: none; color: var(--text-2); font-size: 12px; }
      .msg-offer { font-weight: 600; }
      .needs-banner { display: flex; gap: 8px; align-items: flex-start; padding: 8px 10px; border-radius: 8px; background: var(--warn-bg); color: var(--warn-fg); font-size: 13px; }
      .offer-row { display: flex; flex-direction: column; gap: 4px; }
      .offer-row .settings-label { display: flex; justify-content: space-between; }
      .drawer-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  `);

  const STATUS = {
    ready: ["teal", "Draft ready"],
    scheduled: ["amber", null],
    needs_you: ["teal", "Needs you"],
    no_action: ["grey", "Nothing to send"],
    dry_run: ["grey", "Dry run, not sent"],
    error: ["grey", "Couldn't draft"],
    stale: ["amber", "Redrafting"],
    sent: ["green", "Sent"],
    dismissed: ["grey", "Dismissed"],
    discarded: ["grey", "You replied"],
  };
  const INTENT_WORDS = { ready_to_buy: "ready to buy", spam_or_offplatform: "off-platform" };

  function status(d, now = Date.now()) {
    if (!d) return ["amber", "Drafting…"];
    const [tone, word] = STATUS[d.state] || ["grey", U.words(d.state)];
    if (d.state === "scheduled") return [tone, d.sendAt > now ? `Sends in ${U.span(d.sendAt - now)}` : "Sending soon"];
    if (d.state === "needs_you" && d.humanReason) return [tone, `Needs you: ${d.humanReason}`];
    if (d.state === "error" && d.error) return [tone, `Couldn't draft: ${U.words(d.error)}`];
    return [tone, word];
  }
  const intentChip = (intent) => (intent ? `<span class="intent-chip ${esc(intent)}">${esc(INTENT_WORDS[intent] || intent)}</span>` : "");

  // ── List ─────────────────────────────────────────────────────────────────────

  V.inbox = function (s, ui) {
    const rows = s.inbox?.rows || [];
    if (!rows.length) return `<div class="placeholder">No buyers waiting. When a buyer writes, a draft reply appears here within a few minutes.</div>`;
    const focus = Math.min(ui.inboxFocus || 0, rows.length - 1);
    return `<h2 class="section-title">Waiting for you <span class="num muted">${rows.length}</span></h2>` + rows.map((r, i) => {
      const [tone, word] = status(r.draft);
      const waited = U.ago(r.lastBuyerMsgAt);
      const preview = r.draft?.replyText ? `<div class="conv-draft">Draft: ${esc(r.draft.replyText)}</div>` : "";
      return `<div class="conv-row${i === focus ? " focused" : ""}" data-conv="${esc(r.convId)}" data-action="open-conv" role="button" tabindex="-1">${U.thumb(r.item?.photo)}
        <div class="item-main">
          <div class="item-line"><span class="item-title">${esc(r.item?.title || (r.itemId ? `Item ${r.itemId}` : "Conversation"))}</span>${r.item?.price ? `<span class="item-price num">${esc(U.money(r.item.price))}</span>` : ""}</div>
          <div class="item-line sub"><span class="item-sub">${esc(r.buyer || "Buyer")}${waited ? ` · ${esc(waited)}` : ""}</span>${intentChip(r.draft?.intent)}</div>
          ${r.lastBuyerText ? `<div class="conv-snippet">“${esc(r.lastBuyerText)}”</div>` : ""}
          ${preview}
          <span class="lead-status ${tone}"><span class="dot"></span>${esc(word)}</span>
        </div>
      </div>`;
    }).join("");
  };

  // ── Drawer ───────────────────────────────────────────────────────────────────

  function msgHtml(m) {
    const body = m.kind === "offer" && m.offer
      ? `<span class="msg-offer">Offer ${esc(U.money(m.offer.price))}</span>${m.text ? ` ${esc(m.text)}` : ""}`
      : esc(m.text || "");
    return body ? `<div class="msg ${esc(m.role)}">${body}</div>` : "";
  }

  V.convDrawer = function (s, ui) {
    const id = ui.drawer.convId;
    const c = ui.convData?.[id] || { loading: true };
    const d = c.draft || null;
    const row = (s.inbox?.rows || []).find((r) => r.convId === id) || {};
    const item = c.item || row.item || {};
    const labels = s.facts?.labels || {};
    const factLabel = (k) => U.words(labels[k] || k.replace(/^measurements\./, "").replace(/_cm$/, ""));
    const missing = d?.missingFacts || [];
    const factRows = (c.facts || []).map((f) => `<div class="fact-label">${esc(factLabel(f.question_key))}: <span class="muted">${esc(f.answer)}</span></div>`).join("");
    const step = stepOf(d);
    const isOffer = !!step?.priced;
    const lo = d ? Math.max(d.floorPrice ?? 0, d.minPrice ?? 0) : 0;
    const hi = d ? Math.min(d.listPrice ?? Infinity, d.maxPrice ?? Infinity) : 0;
    const offerVal = ui.offerPrices?.[id] ?? d?.offerPrice;
    const text = ui.drafts?.[`conv:${id}`] ?? d?.replyText ?? "";
    const [tone, word] = status(d);
    const canSend = d && ["ready", "scheduled", "needs_you", "error", "dry_run"].includes(d.state) && (d.replyText || text);
    return `
      <div class="drawer" data-drawer="conv" data-conv-id="${esc(id)}">
        <button class="link-btn" data-action="close-drawer">← Inbox</button>
        <div class="drawer-head">${U.thumb(item.photo)}
          <div class="item-main">
            <div class="item-line"><span class="item-title">${esc(item.title || "Conversation")}</span>${item.price ? `<span class="item-price num">${esc(U.money(item.price))}</span>` : ""}</div>
            <div class="item-sub">${esc(c.buyer || row.buyer || "Buyer")}${d?.floorPrice ? ` · floor ${esc(U.money(d.floorPrice))}` : ""}</div>
            <div class="item-line sub">${intentChip(d?.intent)}<span class="lead-status ${tone}"><span class="dot"></span>${esc(word)}</span></div>
          </div>
        </div>
        ${c.loading ? `<div class="empty">Loading conversation…</div>` : `<div class="thread" data-thread>${(c.messages || []).map(msgHtml).join("") || `<div class="empty">No messages cached yet.</div>`}</div>`}
        ${factRows || missing.length ? `<h2 class="section-title">Facts</h2>${factRows}
          ${missing.length ? `<div class="fact-label">Missing: ${missing.map((k) => `<span class="badge missing">${esc(factLabel(k))}</span>`).join(" ")}
            <button class="link-btn" data-action="open-item" data-item="${esc(c.itemId || row.itemId || "")}" data-missing="${esc(missing.join(","))}">Answer</button></div>` : ""}` : ""}
        ${d?.needsHuman && d.humanReason ? `<div class="needs-banner">${U.icon("alert", 16)}<span>Haggle wants you to check this one: ${esc(d.humanReason)}.</span></div>` : ""}
        ${d?.reasoning ? `<p class="reasoning">${esc(d.reasoning)}</p>` : ""}
        ${d?.state === "error" ? `<div class="form-msg error">Couldn't draft: ${esc(U.words(d.error || "unknown"))}</div>` : ""}
        <label class="settings-label" for="haggle-reply-text">Reply</label>
        <textarea id="haggle-reply-text" class="message-textarea" data-reply-text aria-label="Reply">${esc(text)}</textarea>
        ${isOffer && hi >= lo ? `<div class="offer-row">
          <label class="settings-label" for="haggle-offer-price"><span>Offer</span><span class="accent num" data-offer-display>${esc(U.money(offerVal))}</span></label>
          <input id="haggle-offer-price" class="settings-range" type="range" data-offer-slider min="${lo}" max="${hi}" step="0.5" value="${Number(offerVal)}" aria-label="Offer price">
          <div class="item-sub">Between your floor ${esc(U.money(lo))} and ${esc(U.money(hi))}</div>
        </div>` : ""}
        ${d?.offerDone ? `<div class="item-sub" data-offer-done>${d.offerResult?.dryRun ? "Offer step logged (dry run)." : "Offer step done on Vinted."} The text is next.</div>` : ""}
        <div class="drawer-actions">
          ${step && c.transactionId ? `<button class="btn btn-primary" data-action="send-reply-offer"${canSend ? "" : " disabled"}>${esc(step.label)}</button>` : ""}
          <button class="btn ${step && c.transactionId ? "btn-outline" : "btn-primary"}" data-action="send-reply"${canSend ? "" : " disabled"}>${step && c.transactionId ? "Send text only" : "Send"}</button>
          <button class="btn btn-outline" data-action="regenerate">Regenerate</button>
          <button class="btn btn-text" data-action="open-in-vinted">Open in Vinted</button>
          <button class="btn btn-text" data-action="dismiss-draft"${d && !["sent", "dismissed"].includes(d.state) ? "" : " disabled"}>Dismiss</button>
        </div>
        <div class="form-msg${ui.errors?.[`conv:${id}`] ? " error" : ""}" role="status">${esc(ui.errors?.[`conv:${id}`] || ui.flash?.conv || "")}</div>
      </div>`;
  };

  const baseBody = V.body;
  V.body = (s, ui) => (ui.drawer?.kind === "conv" ? V.convDrawer(s, ui) : baseBody(s, ui));

  // ── Actions ──────────────────────────────────────────────────────────────────

  async function loadConv(ctx, convId) {
    ctx.ui.convData = ctx.ui.convData || {};
    const prev = ctx.ui.convData[convId];
    ctx.ui.convData[convId] = { ...prev, loading: !prev };
    ctx.render();
    const res = await ctx.send({ type: "GET_CONVERSATION", convId });
    ctx.ui.convData[convId] = res?.ok ? res : { ...prev, loading: false };
    ctx.render();
    const t = ctx.q("[data-thread]");
    if (t) t.scrollTop = t.scrollHeight;
  }

  function openConv(ctx, convId, { edit = false } = {}) {
    ctx.ui.drawer = { kind: "conv", convId };
    return loadConv(ctx, convId).then(() => { if (edit) ctx.q("[data-reply-text]")?.focus(); });
  }

  A["open-conv"] = (el, ctx) => openConv(ctx, el.dataset.conv);

  async function sendReply(ctx, withOffer) {
    const id = ctx.ui.drawer?.convId;
    if (!id) return;
    const text = ctx.q("[data-reply-text]")?.value ?? "";
    const msg = { type: "SEND_REPLY", convId: id, text };
    if (withOffer) {
      msg.withOffer = true;
      const slider = ctx.q("[data-offer-slider]");
      if (slider) msg.offerPrice = Number(slider.value);
    }
    ctx.ui.errors[`conv:${id}`] = "";
    const res = await ctx.send(msg);
    if (res?.ok) {
      delete ctx.ui.drafts[`conv:${id}`];
      ctx.ui.drawer = null;
      await ctx.load();
      ctx.flash("conv", res.dryRun ? "Dry run: logged, not sent" : "Sent");
    } else {
      ctx.ui.errors[`conv:${id}`] = `Not sent: ${U.words(res?.error || "no response")}`;
      await loadConv(ctx, id);
    }
  }
  A["send-reply"] = (_el, ctx) => sendReply(ctx, false);
  A["send-reply-offer"] = (_el, ctx) => sendReply(ctx, true);

  A["regenerate"] = async (_el, ctx) => {
    const id = ctx.ui.drawer?.convId;
    delete ctx.ui.drafts[`conv:${id}`];
    if (ctx.ui.offerPrices) delete ctx.ui.offerPrices[id];
    ctx.flash("conv", "Redrafting…");
    const res = await ctx.send({ type: "REGENERATE_DRAFT", convId: id });
    if (!res?.ok) ctx.ui.errors[`conv:${id}`] = `Couldn't redraft: ${U.words(res?.error || "no response")}`;
    await loadConv(ctx, id);
  };

  A["dismiss-draft"] = async (_el, ctx) => {
    const id = ctx.ui.drawer?.convId;
    await ctx.send({ type: "DISMISS_DRAFT", convId: id });
    ctx.ui.drawer = null;
    await ctx.load();
  };

  // A normal navigation by the user (not an API call).
  A["open-in-vinted"] = (_el, ctx) => {
    const id = ctx.ui.drawer?.convId;
    if (id) window.location.assign(`/inbox/${encodeURIComponent(id)}`);
  };

  (H.extraInput = H.extraInput || []).push((e, ctx) => {
    // Keep the seller's edit across re-renders (only what they typed, never the loading state).
    if (e.target?.matches?.("[data-reply-text]") && ctx.ui.drawer?.convId) ctx.ui.drafts[`conv:${ctx.ui.drawer.convId}`] = e.target.value;
    if (!e.target?.matches?.("[data-offer-slider]")) return;
    const id = ctx.ui.drawer?.convId;
    (ctx.ui.offerPrices = ctx.ui.offerPrices || {})[id] = Number(e.target.value);
    const disp = ctx.q("[data-offer-display]");
    if (disp) disp.textContent = U.money(Number(e.target.value));
  });

  // ── Keys ─────────────────────────────────────────────────────────────────────

  (H.extraKeys = H.extraKeys || []).push((e, ctx) => {
    const ui = ctx.ui;
    if (ui.tab !== "inbox" || e.metaKey || e.ctrlKey || e.altKey || ctx.typing()) return false;
    const rows = ctx.state()?.inbox?.rows || [];
    const k = e.key;
    if (ui.drawer?.kind === "conv") {
      if (k === "Enter") { sendReply(ctx, false); return true; }
      if (k === "e" || k === "E") { ctx.q("[data-reply-text]")?.focus(); return true; }
      return false;
    }
    if (ui.drawer || !rows.length) return false;
    const i = Math.min(ui.inboxFocus || 0, rows.length - 1);
    if (k === "j" || k === "J") { ui.inboxFocus = Math.min(rows.length - 1, i + 1); ctx.render(); return true; }
    if (k === "k" || k === "K") { ui.inboxFocus = Math.max(0, i - 1); ctx.render(); return true; }
    if (k === "Enter") { openConv(ctx, rows[i].convId); return true; }
    if (k === "e" || k === "E") { openConv(ctx, rows[i].convId, { edit: true }); return true; }
    return false;
  });
})(window.Haggle = window.Haggle || {});
