/**
 * sidebar-views.js — pure render functions: (state snapshot, ui) → HTML (H0-06).
 * No chrome.* calls and no Vinted calls, so jsdom tests render every tab from
 * a fixture snapshot. The snapshot comes from the SW's GET_STATE.
 */
(function (H) {
  "use strict";
  const U = H.util;
  const V = (H.views = {});
  const esc = U.esc;

  V.TABS = [
    ["today", "Today"],
    ["leads", "Leads"],
    ["inbox", "Inbox"],
    ["pricing", "Pricing"],
    ["settings", "Settings"],
  ];

  // ── Header, tabs, FAB ──────────────────────────────────────────────────────

  V.header = function (s) {
    const on = !!s.settings?.enabled;
    const color = on ? "#e85d2c" : "#a89180";
    return `
      <header class="sidebar-header">
        <div class="header-left">${U.hIcon(26)}<span class="wordmark">haggle</span></div>
        <div class="agent-active-pill" style="color:${color};border-color:${color}44;">
          <span class="active-dot" style="background:${color};"></span>${on ? "agent on" : "agent off"}
        </div>
      </header>`;
  };

  V.tabs = function (s, ui) {
    const n = (s.approvals || []).length;
    return `<nav class="tabs-bar">${V.TABS.map(([id, label]) => `
      <button class="tab-btn${ui.tab === id ? " active" : ""}" data-tab="${id}">${label}${id === "today" && n ? `<span class="count">${n}</span>` : ""}</button>`).join("")}
    </nav>`;
  };

  V.fab = function (s, ui) {
    const n = (s.approvals || []).length;
    const alarm = s.guard?.breaker?.open || s.guard?.killSwitch;
    const badge = alarm ? `<span class="fab-badge">!</span>` : n ? `<span class="fab-badge">${n > 99 ? "99+" : n}</span>` : "";
    return `<button class="fab${ui.open ? " fab-open" : ""}" data-action="toggle-popover" aria-label="${ui.open ? "Close" : "Open"} Haggle">${U.hIcon(28)}${badge}</button>`;
  };

  // ── Safety strip (every guard status field) ────────────────────────────────

  V.safetyStrip = function (g) {
    if (!g) return `<section class="safety"><div class="muted">Loading safety status…</div></section>`;
    const parts = [];
    if (g.breaker?.open) {
      parts.push(`<div class="banner danger" data-field="breaker">
        <span><b>Paused:</b> Vinted pushed back (${esc(g.breaker.reason)}). Nothing runs until ${esc(U.clock(g.breaker.until))} ${esc(U.until(g.breaker.until))}.</span>
        <button data-action="ask-reset-breaker">Reset…</button></div>`);
    }
    if (g.killSwitch) {
      parts.push(`<div class="banner warn" data-field="killSwitch"><span><b>Kill switch on.</b> Haggle won't read or write anything.</span><button data-action="kill-switch" data-on="false">Turn off</button></div>`);
    }
    for (const [type, b] of Object.entries(g.typeBreakers || {})) {
      parts.push(`<div class="banner warn" data-field="typeBreakers"><span>${esc(U.typeLabel(type))} paused (${esc(b.reason)}) ${esc(U.until(b.until))}.</span></div>`);
    }
    const q = g.quietHours || {};
    const chips = [
      g.killSwitch ? `<span class="chip bad" data-field="killSwitch">kill switch on</span>` : `<button class="chip ok" data-field="killSwitch" data-action="kill-switch" data-on="true" title="Stop everything">kill switch off</button>`,
      g.breaker?.open ? `<span class="chip bad" data-field="breaker">breaker open</span>` : `<span class="chip ok" data-field="breaker">breaker closed</span>`,
      q.enabled === false
        ? `<span class="chip" data-field="quietHours">quiet hours off</span>`
        : `<span class="chip${g.quietHoursActive ? " warn" : ""}" data-field="quietHours">quiet ${esc(q.start)}–${esc(q.end)}${g.quietHoursActive ? " · now" : ""}</span>`,
      g.userPresent ? `<span class="chip ok" data-field="userPresent">you're active</span>` : `<span class="chip warn" data-field="userPresent">you're away: no automated writes</span>`,
    ];
    const used = g.budgetsUsed || {};
    const budgets = U.BUCKETS.filter((b) => used[b]).map((b) => {
      const u = used[b];
      const full = u.day >= u.perDay || u.hour >= u.perHour;
      return `<span class="${full ? "full" : ""}" data-bucket="${b}"><b>${b}</b> ${u.day}/${u.perDay}</span>`;
    });
    const auto = Object.entries(g.modes || {}).filter(([, m]) => m === "auto").map(([t]) => U.typeLabel(t));
    return `<section class="safety">${parts.join("")}
      <div class="chips">${chips.join("")}</div>
      <div class="budgets" data-field="budgetsUsed">today: ${budgets.join(" · ")}</div>
      <div class="budgets" data-field="modes">auto: ${auto.length ? esc(auto.join(", ")) : "nothing (dry-run/approve only)"}</div>
    </section>`;
  };

  // ── Today ──────────────────────────────────────────────────────────────────

  function approvalCard(a, ui) {
    const editing = !!ui.editing[a.id];
    const text = ui.drafts?.[a.id] ?? a.text ?? "";
    const banner = a.isBelowFloor
      ? `<div class="below-floor-banner"><span>⚠</span><span>implies a price below your floor${a.floorPrice ? ` (${esc(U.money(a.floorPrice))})` : ""}</span></div>`
      : "";
    const msg = editing
      ? `<textarea class="message-textarea" data-id="${esc(a.id)}">${esc(text)}</textarea>`
      : `<div class="message-text" data-action="edit" data-id="${esc(a.id)}">${esc(text)}</div>`;
    const canApprove = a.kind === "lead";
    return `
      <div class="queue-card${a.isBelowFloor ? " below-floor" : ""}" data-approval="${esc(a.id)}">${banner}
        <div class="card-body">
          <div class="card-top">
            <span class="item-title">${esc(a.title || U.typeLabel(a.type))}</span>
            <span class="card-meta">${a.buyer ? `@${esc(a.buyer)}` : ""}${a.price ? ` · ${esc(U.money(a.price))}` : ""}</span>
          </div>
          ${a.reasoning ? `<div class="reasoning-chip"><span class="reasoning-prefix">agent: </span>${esc(a.reasoning)}</div>` : ""}
          <div class="proposed-label">${esc(U.typeLabel(a.type)).toUpperCase()}</div>
          ${msg}
          <div class="card-actions">
            ${canApprove ? `<button class="btn-send" data-action="approve" data-id="${esc(a.id)}">${editing ? "✓ send edited" : "✓ approve"}</button>` : ""}
            ${canApprove ? `<button class="btn-edit" data-action="edit" data-id="${esc(a.id)}">edit</button>` : ""}
            <button class="btn-skip" data-action="discard" data-id="${esc(a.id)}">discard</button>
          </div>
          ${ui.errors?.[a.id] ? `<div class="form-msg" style="color:var(--red)">${esc(ui.errors[a.id])}</div>` : ""}
        </div>
      </div>`;
  }

  function auditEntry(e, { shortcut = false, modes = {} } = {}) {
    const mt = U.modeType(e.type);
    const text = e.payload && typeof e.payload.text === "string" ? e.payload.text : "";
    const canEnable = shortcut && modes[mt] && modes[mt] !== "auto";
    return `<div class="entry" data-audit="${esc(e.id)}">
      <div class="entry-top"><span class="entry-summary">${esc(e.summary || U.typeLabel(e.type))}</span><span class="entry-time">${esc(U.timeAgo(e.ts))}</span></div>
      ${text ? `<div class="entry-text">“${esc(text)}”</div>` : ""}
      ${canEnable ? `<div class="entry-sub"><button class="link-btn" data-action="ask-enable-auto" data-type="${esc(mt)}">enable auto for ${esc(U.typeLabel(mt).toLowerCase())}</button></div>` : ""}
    </div>`;
  }

  V.today = function (s, ui) {
    const approvals = s.approvals || [];
    const dry = (s.audit?.dryRun || []).slice(0, 20);
    const done = (s.audit?.executed || []).slice(0, 20);
    return `
      <div class="section-title">Needs you${approvals.length ? ` (${approvals.length})` : ""}</div>
      ${approvals.length ? approvals.map((a) => approvalCard(a, ui)).join("") : `<div class="muted">Nothing to approve.</div>`}
      <div class="section-title">Would have done (dry-run)</div>
      ${dry.length ? dry.map((e) => auditEntry(e, { shortcut: true, modes: s.guard?.modes })).join("") : `<div class="muted">No dry-run actions yet.</div>`}
      <div class="section-title">Recent activity</div>
      ${done.length ? done.map((e) => auditEntry(e)).join("") : `<div class="muted">Haggle hasn't sent anything yet.</div>`}`;
  };

  // ── Leads ──────────────────────────────────────────────────────────────────

  const STATE_TONE = { sent: "blue", replied: "accent", awaiting_approval: "accent", skipped: "grey", discarded: "grey", enriched: "amber", scheduled: "amber", drafted: "amber", detected: "amber" };

  V.leads = function (s) {
    const leads = s.leads || [];
    if (!leads.length) return `<div class="placeholder">No leads yet. New favourites show up here after the next poll.</div>`;
    return leads.map((l) => {
      const label = l.state === "sent" && l.dryRun ? "dry-run" : l.state.replace(/_/g, " ");
      const reason = l.reason ? `${l.state === "skipped" ? "skipped" : l.state}: ${l.reason}` : l.waitReason && l.sendAt ? `waiting (${l.waitReason}) · sends ${U.until(l.sendAt)}` : l.sendAt && !["sent", "skipped", "discarded"].includes(l.state) ? `sends ${U.until(l.sendAt)}` : "";
      const fb = l.buyer?.feedbackCount;
      return `<div class="lead-row" data-lead="${esc(l.id)}" data-state="${esc(l.state)}">
        <span class="lead-title">${esc(l.item?.title || l.titleHint || `item ${l.itemId}`)}</span>${U.pill(label, l.dryRun ? "grey" : STATE_TONE[l.state])}
        <span class="lead-meta">${l.item?.price ? esc(U.money(l.item.price)) : "£?"} · @${esc(l.buyer?.login || l.buyerId)} · ${fb == null ? "no feedback data" : `${fb} feedback`}</span>
        <span class="lead-meta">${esc(U.timeAgo(l.createdAt))}</span>
        ${reason ? `<span class="lead-reason">${esc(reason)}</span>` : ""}
      </div>`;
    }).join("");
  };

  V.inbox = () => `<div class="placeholder">Inbox is coming next (H1-04): buyer replies, drafts and offers in one place.</div>`;
  V.pricing = () => `<div class="placeholder">Pricing is coming in Phase 2: price-drop plans and comparables.</div>`;

  // ── Settings ───────────────────────────────────────────────────────────────

  V.settings = function (s, ui) {
    const st = s.settings || {};
    const g = s.guard || {};
    const defaults = s.defaults?.budgets || {};
    const budgets = g.budgets || defaults;
    const modes = g.modes || {};
    const q = g.quietHours || s.defaults?.quietHours || { enabled: true, start: "23:00", end: "08:00" };
    const discount = 100 - (st.globalFloorPct || 75);
    const modeOpts = (cur) => ["off", "dry_run", "approve", "auto"].map((m) => `<option value="${m}"${cur === m ? " selected" : ""}>${m.replace("_", "-")}</option>`).join("");
    return `
      <div class="settings-section">
        <div class="section-title">Haggle</div>
        <label class="quiet-row"><input type="checkbox" data-setting="enabled"${st.enabled ? " checked" : ""}> Agent on (poll for new favourites)</label>
        <div class="settings-label">API key ${st.apiKeySet ? `<span class="muted">(set, ends …${esc(st.apiKeyTail || "")})</span>` : `<span class="muted">(not set)</span>`}</div>
        <input class="settings-input" type="password" data-setting="apiKey" placeholder="paste a new key to replace it" autocomplete="off">
        <div class="settings-label">Max discount: <span data-floor-display>${discount}% off</span> (floor ${100 - discount}%)</div>
        <input class="settings-range" type="range" min="0" max="50" step="1" value="${discount}" data-setting="maxDiscount">
        <div class="settings-label">Persona (how you write)</div>
        <textarea class="settings-textarea" data-setting="persona" maxlength="500" placeholder="e.g. friendly, short, uses first names">${esc(st.persona || "")}</textarea>
        <button class="save-settings-btn" data-action="save-settings">Save</button>
        <div class="form-msg" data-msg="settings">${esc(ui.flash?.settings || "")}</div>
      </div>
      <div class="settings-section">
        <div class="section-title">What Haggle may do</div>
        ${U.TYPES.map(([t, label]) => `<div class="mode-row"><span>${esc(label)}</span><select data-mode-type="${t}">${modeOpts(modes[t])}</select></div>`).join("")}
        <div class="settings-hint">dry-run logs what it would do · approve asks you first · auto acts within the limits below.</div>
      </div>
      <div class="settings-section">
        <div class="section-title">Quiet hours</div>
        <div class="quiet-row"><label><input type="checkbox" data-quiet="enabled"${q.enabled !== false ? " checked" : ""}> on</label>
          <input type="time" data-quiet="start" value="${esc(q.start)}"> to <input type="time" data-quiet="end" value="${esc(q.end)}"></div>
        <button class="save-settings-btn" data-action="save-quiet">Save quiet hours</button>
        <div class="form-msg" data-msg="quiet">${esc(ui.flash?.quiet || "")}</div>
      </div>
      <div class="settings-section">
        <div class="section-title">Limits (can only be lowered)</div>
        <div class="budget-row"><span></span><span class="muted">per hour</span><span class="muted">per day</span></div>
        ${U.BUCKETS.filter((b) => defaults[b]).map((b) => `
          <div class="budget-row"><span>${b}</span>
            <input type="number" min="0" max="${defaults[b].perHour}" value="${budgets[b]?.perHour ?? defaults[b].perHour}" data-budget="${b}" data-field="perHour">
            <input type="number" min="0" max="${defaults[b].perDay}" value="${budgets[b]?.perDay ?? defaults[b].perDay}" data-budget="${b}" data-field="perDay"></div>`).join("")}
        <button class="save-settings-btn" data-action="save-budgets">Save limits</button>
        <div class="form-msg" data-msg="budgets">${esc(ui.flash?.budgets || "")}</div>
      </div>`;
  };

  // ── Confirm dialog (rendered in the sidebar, never window.confirm) ─────────

  V.confirm = function (s, ui) {
    const c = ui.confirm;
    if (!c) return "";
    let body = "";
    if (c.kind === "reset-breaker") {
      body = `<h3>Reset the circuit breaker?</h3>
        <p>Vinted pushed back (${esc(s.guard?.breaker?.reason || "unknown")}). Before resuming, open Vinted and check your account: no warning banners, you can still message and list.</p>`;
    } else if (c.kind === "enable-auto") {
      const b = (s.guard?.budgets || {})[{ "message.unsolicited": "unsolicited", "conversation.open": "unsolicited", "message.reply": "reply", "offer.send": "offer", "offer.respond": "offer", "price.change": "price" }[c.actionType] || "housekeeping"];
      body = `<h3>Let Haggle ${esc(U.typeLabel(c.actionType).toLowerCase())} automatically?</h3>
        <p>It will act without asking, within these limits:</p>
        <ul>${b ? `<li>at most ${b.perHour}/hour and ${b.perDay}/day, ${Math.round((b.minGapMs || 0) / 60000)} min apart</li>` : ""}
          <li>never during quiet hours</li><li>only if you've used Vinted in the last 12 hours</li>
          <li>everything stops if Vinted pushes back</li></ul>`;
    }
    return `<div class="confirm-backdrop"><div class="confirm" role="dialog">${body}
      <div class="confirm-actions"><button class="btn-skip" data-action="confirm-no">Cancel</button><button class="btn-send" data-action="confirm-yes">${c.kind === "reset-breaker" ? "Reset" : "Enable auto"}</button></div>
    </div></div>`;
  };

  // ── Whole popover ──────────────────────────────────────────────────────────

  V.body = function (s, ui) {
    switch (ui.tab) {
      case "leads": return V.leads(s, ui);
      case "inbox": return V.inbox(s, ui);
      case "pricing": return V.pricing(s, ui);
      case "settings": return V.settings(s, ui);
      default: return V.today(s, ui);
    }
  };

  V.app = function (s, ui) {
    const pop = ui.open
      ? `<div class="popover">${V.header(s)}${V.safetyStrip(s.guard)}${V.tabs(s, ui)}<div class="tab-content">${V.body(s, ui)}</div>${V.confirm(s, ui)}</div>`
      : "";
    return pop + V.fab(s, ui);
  };
})(window.Haggle = window.Haggle || {});
