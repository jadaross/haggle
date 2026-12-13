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

  function runState(s) {
    const g = s.guard || {};
    if (g.breaker?.open) return ["danger", "Paused"];
    if (g.killSwitch) return ["danger", "Stopped"];
    return s.settings?.enabled ? ["on", "Running"] : ["off", "Off"];
  }

  V.header = function (s) {
    const [tone, label] = runState(s);
    return `
      <header class="sidebar-header">
        <div class="header-left">${U.mark(26, tone === "on" ? "color" : "muted")}<span class="wordmark">Haggle</span>
          <span class="run-pill ${tone}">${label}</span></div>
        <button class="icon-btn" data-action="toggle-popover" aria-label="Close Haggle">${U.icon("x", 20)}</button>
      </header>`;
  };

  V.tabs = function (s, ui) {
    const n = (s.approvals || []).length;
    return `<nav class="tabs-bar" aria-label="Haggle sections">${V.TABS.map(([id, label]) => `
      <button class="tab-btn${ui.tab === id ? " active" : ""}" data-tab="${id}"${ui.tab === id ? ' aria-current="page"' : ""}>${label}${id === "today" && n ? `<span class="count">${n}</span>` : ""}</button>`).join("")}
    </nav>`;
  };

  V.fab = function (s, ui) {
    const n = (s.approvals || []).length;
    const alarm = s.guard?.breaker?.open || s.guard?.killSwitch;
    const badge = alarm ? `<span class="fab-badge alarm">!</span>` : n ? `<span class="fab-badge">${n > 99 ? "99+" : n}</span>` : "";
    return `<button class="fab${ui.open ? " fab-open" : ""}" data-action="toggle-popover" aria-label="${ui.open ? "Close" : "Open"} Haggle">${U.mark(26, "reversed")}${badge}</button>`;
  };

  // ── Safety strip (every guard status field) ────────────────────────────────

  V.safetyStrip = function (g) {
    if (!g) return `<section class="safety"><div class="safety-row"><span class="muted">Loading safety status…</span></div></section>`;
    const q = g.quietHours || {};
    const used = g.budgetsUsed || {};
    const op = used.unsolicited;
    const opener = op ? `<span class="safety-count num">${op.day}/${op.perDay} sent</span>` : "";
    const rows = [];
    if (g.breaker?.open) {
      rows.push(`<div class="safety-row banner danger" data-field="breaker">${U.icon("alert", 18)}
        <span class="safety-text"><b>Paused.</b> Vinted pushed back (${esc(g.breaker.reason)}). Nothing runs until ${esc(U.clock(g.breaker.until))} ${esc(U.until(g.breaker.until))}.</span>
        <button class="btn btn-sm btn-dark" data-action="ask-reset-breaker">Reset</button></div>`);
    }
    if (g.killSwitch) {
      rows.push(`<div class="safety-row banner danger" data-field="killSwitch">${U.icon("stop", 18)}
        <span class="safety-text"><b>Kill switch on.</b> Haggle won't read or write anything.</span>
        <button class="btn btn-sm btn-dark" data-action="kill-switch" data-on="false">Turn off</button></div>`);
    }
    for (const [type, b] of Object.entries(g.typeBreakers || {})) {
      rows.push(`<div class="safety-row banner warn" data-field="typeBreakers">${U.icon("alert", 18)}
        <span class="safety-text">${esc(U.typeLabel(type))} paused (${esc(b.reason)}) ${esc(U.until(b.until))}.</span></div>`);
    }
    if (!rows.length) {
      if (g.quietHoursActive && q.enabled !== false) {
        rows.push(`<div class="safety-row banner warn">${U.icon("clock", 18)}
          <span class="safety-text"><b>Quiet hours.</b> Nothing goes out until ${esc(q.end)}.</span>${opener}</div>`);
      } else if (!g.userPresent) {
        rows.push(`<div class="safety-row banner warn">${U.icon("clock", 18)}
          <span class="safety-text"><b>You're away.</b> No automated writes until you use Vinted again.</span>${opener}</div>`);
      } else {
        rows.push(`<div class="safety-row ok">${U.icon("shield", 18, "ico-ok")}
          <span class="safety-text"><b>All clear.</b> ${q.enabled === false ? "Quiet hours are off." : `Quiet from ${esc(q.start)} to ${esc(q.end)}.`}</span>${opener}</div>`);
      }
    }
    const state = [
      g.killSwitch ? `<span data-field="killSwitch">Kill switch on</span>` : `<button class="link-btn" data-field="killSwitch" data-action="kill-switch" data-on="true" title="Stop everything">Kill switch off</button>`,
      `<span data-field="breaker">${g.breaker?.open ? "breaker open" : "breaker closed"}</span>`,
      q.enabled === false
        ? `<span data-field="quietHours">quiet hours off</span>`
        : `<span data-field="quietHours">quiet ${esc(q.start)}–${esc(q.end)}${g.quietHoursActive ? " · now" : ""}</span>`,
      g.userPresent ? `<span data-field="userPresent">you're active</span>` : `<span data-field="userPresent">you're away: no automated writes</span>`,
    ];
    const budgets = U.BUCKETS.filter((b) => used[b]).map((b) => {
      const u = used[b];
      const full = u.day >= u.perDay || u.hour >= u.perHour;
      return `<span class="num${full ? " full" : ""}" data-bucket="${b}">${b} ${u.day}/${u.perDay}</span>`;
    });
    const auto = Object.entries(g.modes || {}).filter(([, m]) => m === "auto").map(([t]) => U.typeLabel(t));
    return `<section class="safety">${rows.join("")}
      <div class="safety-detail">${state.join(", ")}.</div>
      <div class="safety-detail" data-field="budgetsUsed">Today: ${budgets.join(" · ")}</div>
      <div class="safety-detail" data-field="modes">Auto: ${auto.length ? esc(auto.join(", ")) : "nothing (dry run and approve only)"}</div>
    </section>`;
  };

  // ── Shared row pieces ──────────────────────────────────────────────────────

  const thumb = (U.thumb = function (photo) {
    return photo
      ? `<span class="thumb"><img src="${esc(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>`
      : `<span class="thumb">${U.icon("garment", 22)}</span>`;
  });

  const leadById = (s, id) => (s.leads || []).find((l) => l.id === id);

  // ── Today ──────────────────────────────────────────────────────────────────

  function approvalCard(a, s, ui) {
    const ladder = a.kind === "ladder";
    const lead = a.kind === "lead" ? leadById(s, a.id) : ladder ? leadById(s, String(a.id).slice(7)) : null;
    const editing = !!ui.editing[a.id];
    const text = ui.drafts?.[a.id] ?? a.text ?? "";
    const pct = lead?.draft?.intendedDiscountPct;
    const offer = a.price && Number.isFinite(Number(pct)) && Number(pct) > 0 ? Math.round(a.price * (100 - pct)) / 100 : null;
    const banner = a.isBelowFloor
      ? `<div class="below-floor-banner">${U.icon("alert", 16)}<span>${offer != null && a.floorPrice
          ? `This offers ${esc(U.money(offer))}, under your ${esc(U.money(a.floorPrice))} floor for this item.`
          : `This draft implies a price below your floor${a.floorPrice ? ` (${esc(U.money(a.floorPrice))})` : ""}.`}</span></div>`
      : "";
    const msg = editing
      ? `<textarea class="message-textarea" data-id="${esc(a.id)}" aria-label="Edit message">${esc(text)}</textarea>`
      : `<div class="message-text" data-action="edit" data-id="${esc(a.id)}">${esc(text)}</div>`;
    const canApprove = a.kind === "lead" || a.kind === "ladder";
    const liked = U.ago(lead?.likedAt || lead?.createdAt);
    const sub = a.kind === "lead"
      ? `${a.buyer ? esc(a.buyer) : "A buyer"} favourited this${liked ? ` ${esc(liked)}` : ""}`
      : ladder
        ? `Follow-up: ${a.buyer ? esc(a.buyer) : "the buyer"} didn't answer your opener. Offer <span class="num">${esc(U.money(a.offerPrice))}</span>?`
        : esc(U.typeLabel(a.type));
    const id = esc(a.id);
    const send = `<button class="btn ${a.isBelowFloor ? "btn-outline" : "btn-primary"}" data-action="approve" data-id="${id}">${ladder ? "Send offer" : a.isBelowFloor ? "Send anyway" : editing ? "Send edited" : "Send"}</button>`;
    const edit = `<button class="btn ${a.isBelowFloor ? "btn-primary" : "btn-outline"}" data-action="edit" data-id="${id}">Edit</button>`;
    return `
      <div class="queue-card${a.isBelowFloor ? " below-floor" : ""}" data-approval="${id}">
        <div class="item-row">${thumb(lead?.item?.photo)}
          <div class="item-main">
            <div class="item-line"><span class="item-title">${esc(a.title || U.typeLabel(a.type))}</span>${a.price ? `<span class="item-price num">${esc(U.money(a.price))}</span>` : ""}</div>
            <div class="item-sub">${sub}</div>
          </div>
        </div>
        ${a.reasoning ? `<p class="reasoning">${esc(a.reasoning)}</p>` : ""}
        ${banner}
        ${ladder ? "" : `<div class="bubble-wrap">${msg}</div>`}
        <div class="card-actions">
          ${ladder ? send : canApprove ? (a.isBelowFloor ? edit + send : send + edit) : ""}
          <button class="btn btn-text" data-action="discard" data-id="${id}">Skip</button>
        </div>
        ${ui.errors?.[a.id] ? `<div class="form-msg error">${esc(ui.errors[a.id])}</div>` : ""}
      </div>`;
  }

  function auditEntry(e, { shortcut = false, modes = {} } = {}) {
    const mt = U.modeType(e.type);
    const text = e.payload && typeof e.payload.text === "string" ? e.payload.text : "";
    const canEnable = shortcut && modes[mt] && modes[mt] !== "auto";
    return `<div class="entry" data-audit="${esc(e.id)}">
      <div class="entry-top">${U.icon("tick", 16, e.status === "executed" ? "ico-ok" : "ico-muted")}<span class="entry-summary">${esc(e.summary || U.typeLabel(e.type))}</span><span class="entry-time">${esc(U.ago(e.ts))}</span></div>
      ${text ? `<div class="entry-text">“${esc(text)}”</div>` : ""}
      ${canEnable ? `<div class="entry-sub"><button class="link-btn" data-action="ask-enable-auto" data-type="${esc(mt)}">Turn on auto for ${esc(U.typeLabel(mt).toLowerCase())}</button></div>` : ""}
    </div>`;
  }

  V.today = function (s, ui) {
    const approvals = s.approvals || [];
    const dry = (s.audit?.dryRun || []).slice(0, 20);
    const done = (s.audit?.executed || []).slice(0, 20);
    return `
      <h2 class="section-title">Waiting for you${approvals.length ? ` <span class="num muted">${approvals.length}</span>` : ""}</h2>
      ${approvals.length ? approvals.map((a) => approvalCard(a, s, ui)).join("") : `<div class="empty">Nothing waiting. Openers that need your OK will appear here.</div>`}
      <h2 class="section-title">Would have sent (dry run)</h2>
      ${dry.length ? dry.map((e) => auditEntry(e, { shortcut: true, modes: s.guard?.modes })).join("") : `<div class="empty">Nothing yet. In dry run, what Haggle would have sent appears here.</div>`}
      <h2 class="section-title">Recent activity</h2>
      ${done.length ? done.map((e) => auditEntry(e)).join("") : `<div class="empty">Haggle hasn't sent anything yet. Sent messages will appear here.</div>`}`;
  };

  // ── Leads ──────────────────────────────────────────────────────────────────

  const LEAD_FILTERS = [
    ["all", "All", () => true],
    ["waiting", "Waiting", (l) => l.state === "awaiting_approval"],
    ["scheduled", "Scheduled", (l) => ["detected", "enriched", "scheduled", "drafted"].includes(l.state)],
    ["sent", "Sent", (l) => l.state === "sent" || l.state === "replied"],
    ["skipped", "Skipped", (l) => l.state === "skipped" || l.state === "discarded"],
  ];
  const STATE_WORDS = { detected: "New", enriched: "Getting ready", scheduled: "Scheduled", drafted: "Drafted" };
  const SENDABLE = ["enriched", "scheduled"];
  const WAIT_WORDS = {
    offline: "you're offline, sends when you're back",
    no_vinted_tab: "no Vinted tab open, sends when you open one",
    user_absent: "you've been away, sends when you're back",
    quiet_hours: "quiet hours",
    vinted_auth: "logged out of Vinted, sends when you log back in",
  };

  function leadStatus(l, now = Date.now()) {
    if (l.state === "awaiting_approval") return ["teal", "Waiting for you"];
    if (l.state === "sent" && l.dryRun) return ["grey", "Dry run, not sent"];
    if (l.state === "sent") return ["green", l.sentAt ? `Sent ${U.ago(l.sentAt, now)}` : "Sent"];
    if (l.state === "replied") return ["green", "Buyer replied"];
    if (l.state === "skipped") return ["grey", l.reason ? `Skipped, ${U.words(l.reason)}` : "Skipped"];
    if (l.state === "discarded") return ["grey", "Discarded"];
    if (l.sendAt) return ["amber", l.sendAt > now ? `Sends in ${U.span(l.sendAt - now)}` : "Sending soon"];
    return ["amber", STATE_WORDS[l.state] || U.words(l.state)];
  }

  V.leads = function (s, ui = {}) {
    const leads = s.leads || [];
    if (!leads.length) return `<div class="placeholder">No leads yet. New favourites appear here after the next check.</div>`;
    const cur = LEAD_FILTERS.find(([id]) => id === ui.leadFilter) || LEAD_FILTERS[0];
    const chips = `<div class="filter-chips" role="group" aria-label="Filter leads">${LEAD_FILTERS.map(([id, label]) =>
      `<button class="chip${cur[0] === id ? " active" : ""}" data-action="lead-filter" data-filter="${id}" aria-pressed="${cur[0] === id}">${label}</button>`).join("")}</div>`;
    const shown = leads.filter(cur[2]);
    const rows = shown.map((l) => {
      const [tone, status] = leadStatus(l);
      const fb = l.buyer?.feedbackCount;
      const who = [esc(l.buyer?.login || l.buyerId), fb == null ? "" : fb === 0 ? "no reviews" : `${fb} ${fb === 1 ? "review" : "reviews"}`].filter(Boolean).join(" · ");
      const wait = l.waitReason && !["sent", "skipped", "discarded", "awaiting_approval"].includes(l.state) ? `<div class="item-sub">Waiting: ${esc(WAIT_WORDS[l.waitReason] || U.words(l.waitReason))}</div>` : "";
      const sendNow = SENDABLE.includes(l.state) ? `<button class="btn btn-small" data-action="send-now" data-lead-id="${esc(l.id)}">Send now</button>` : "";
      return `<div class="lead-row" data-lead="${esc(l.id)}" data-state="${esc(l.state)}" data-action="open-item" data-item="${esc(l.itemId)}" role="button" tabindex="0">${thumb(l.item?.photo)}
        <div class="item-main">
          <div class="item-line"><span class="item-title">${esc(l.item?.title || l.titleHint || `Item ${l.itemId}`)}</span>${l.item?.price ? `<span class="item-price num">${esc(U.money(l.item.price))}</span>` : ""}</div>
          <div class="item-line sub"><span class="item-sub">${who}</span><span class="lead-status ${tone}"><span class="dot"></span>${esc(status)}</span></div>
          ${wait}
        </div>
        ${sendNow}
      </div>`;
    }).join("");
    const queued = leads.filter((l) => SENDABLE.includes(l.state)).length;
    const sendAll = queued
      ? `<div class="send-all row"><span class="muted">${queued} queued. Sent one by one, about 4 to 6 min apart.</span><button class="btn btn-primary btn-small" data-action="send-all-now">Send all now</button></div>`
      : "";
    return chips + sendAll + (rows || `<div class="empty">No leads in this list.</div>`);
  };

  V.inbox = () => `<div class="placeholder">Inbox is coming next. Buyer replies, drafts and offers will appear here in one place.</div>`;
  V.pricing = () => `<div class="placeholder">Pricing is coming in Phase 2. Price-drop plans and comparable listings will appear here.</div>`;

  // ── Settings ───────────────────────────────────────────────────────────────

  const MODES = [["off", "Off"], ["dry_run", "Dry run"], ["approve", "Approve"], ["auto", "Auto"]];
  const sw = (attrs, checked, label) =>
    `<label class="switch-row"><span>${label}</span><span class="switch"><input type="checkbox" ${attrs}${checked ? " checked" : ""}><span class="switch-track"><span class="switch-thumb"></span></span></span></label>`;

  V.settings = function (s, ui) {
    const st = s.settings || {};
    const g = s.guard || {};
    const defaults = s.defaults?.budgets || {};
    const budgets = g.budgets || defaults;
    const modes = g.modes || {};
    const q = g.quietHours || s.defaults?.quietHours || { enabled: true, start: "23:00", end: "08:00" };
    const discount = 100 - (st.globalFloorPct || 75);
    const modeRow = ([t, label]) => {
      const cur = modes[t] || "dry_run";
      const id = `mode-${t.replace(/\W/g, "-")}`;
      return `<div class="mode-row"><label class="settings-label" for="${id}">${esc(label)}</label>
        <div class="segmented seg-4">
          <select id="${id}" class="visually-hidden" data-mode-type="${t}">${MODES.map(([m, l]) => `<option value="${m}"${cur === m ? " selected" : ""}>${l}</option>`).join("")}</select>
          ${MODES.map(([m, l]) => `<button type="button" class="seg${cur === m ? " active" : ""}" data-action="set-mode" data-type="${t}" data-mode="${m}" tabindex="-1" aria-hidden="true">${l}</button>`).join("")}
        </div></div>`;
    };
    return `
      <section class="settings-section">
        <h2 class="section-title">Haggle</h2>
        ${sw('data-setting="enabled"', st.enabled, "On: check for new favourites")}
        <label class="settings-label" for="haggle-api-key">API key <span class="muted">${st.apiKeySet ? `(set, ends …${esc(st.apiKeyTail || "")})` : "(not set)"}</span></label>
        <input id="haggle-api-key" class="settings-input" type="password" data-setting="apiKey" placeholder="Paste a new key to replace it" autocomplete="off">
        <label class="settings-label row" for="haggle-max-discount"><span>Max discount</span><span class="accent num"><span data-floor-display>${discount}% off</span></span></label>
        <input id="haggle-max-discount" class="settings-range" type="range" min="0" max="50" step="1" value="${discount}" data-setting="maxDiscount">
        <label class="settings-label" for="haggle-persona">Persona (how you write)</label>
        <textarea id="haggle-persona" class="settings-textarea" data-setting="persona" maxlength="500" placeholder="e.g. friendly, short, uses first names">${esc(st.persona || "")}</textarea>
        <label class="settings-label" for="haggle-voice">My voice <span class="muted">(up to 10 messages you've sent, one per line)</span></label>
        <textarea id="haggle-voice" class="settings-textarea" data-setting="voiceExamples" rows="5" placeholder="hiya yeah still got it x&#10;can do £10 if you want&#10;no worries x">${esc((st.voiceExamples || []).join("\n"))}</textarea>
        <button class="btn btn-primary" data-action="save-settings">Save</button>
        <div class="form-msg" data-msg="settings" role="status">${esc(ui.flash?.settings || "")}</div>
      </section>
      <section class="settings-section">
        <h2 class="section-title">What Haggle may do</h2>
        ${U.TYPES.map(modeRow).join("")}
        <p class="settings-hint">Dry run logs what it would do. Approve asks you first. Auto acts within the limits below.</p>
      </section>
      <section class="settings-section">
        <h2 class="section-title">Quiet hours</h2>
        ${sw('data-quiet="enabled"', q.enabled !== false, "Nothing goes out during quiet hours")}
        <div class="time-row"><input class="settings-input" type="time" data-quiet="start" value="${esc(q.start)}" aria-label="Quiet hours start"><span class="muted">to</span><input class="settings-input" type="time" data-quiet="end" value="${esc(q.end)}" aria-label="Quiet hours end"></div>
        <button class="btn btn-primary" data-action="save-quiet">Save quiet hours</button>
        <div class="form-msg" data-msg="quiet" role="status">${esc(ui.flash?.quiet || "")}</div>
      </section>
      <section class="settings-section">
        <h2 class="section-title">Limits</h2>
        <p class="settings-hint">You can only lower these.</p>
        <div class="budget-row head"><span></span><span>Per hour</span><span>Per day</span></div>
        ${U.BUCKETS.filter((b) => defaults[b]).map((b) => `
          <div class="budget-row"><span>${b[0].toUpperCase() + b.slice(1)}</span>
            <input class="settings-input num" type="number" min="0" max="${defaults[b].perHour}" value="${budgets[b]?.perHour ?? defaults[b].perHour}" data-budget="${b}" data-field="perHour" aria-label="${b} per hour">
            <input class="settings-input num" type="number" min="0" max="${defaults[b].perDay}" value="${budgets[b]?.perDay ?? defaults[b].perDay}" data-budget="${b}" data-field="perDay" aria-label="${b} per day"></div>`).join("")}
        <button class="btn btn-primary" data-action="save-budgets">Save limits</button>
        <div class="form-msg" data-msg="budgets" role="status">${esc(ui.flash?.budgets || "")}</div>
      </section>`;
  };

  // ── Confirm dialog (rendered in the sidebar, never window.confirm) ─────────

  V.confirm = function (s, ui) {
    const c = ui.confirm;
    if (!c) return "";
    let body = "";
    if (c.kind === "reset-breaker") {
      body = `<h3 id="haggle-confirm-title">Reset the circuit breaker?</h3>
        <p>Vinted pushed back (${esc(s.guard?.breaker?.reason || "unknown")}). Before resuming, open Vinted and check your account: no warning banners, and you can still message and list.</p>`;
    } else if (c.kind === "enable-auto") {
      const b = (s.guard?.budgets || {})[{ "message.unsolicited": "unsolicited", "conversation.open": "unsolicited", "message.reply": "reply", "offer.send": "offer", "offer.respond": "offer", "price.change": "price" }[c.actionType] || "housekeeping"];
      body = `<h3 id="haggle-confirm-title">Let Haggle handle ${esc(U.typeLabel(c.actionType).toLowerCase())} automatically?</h3>
        <p>It will act without asking, within these limits:</p>
        <ul>${b ? `<li>at most ${b.perHour}/hour and ${b.perDay}/day, ${Math.round((b.minGapMs || 0) / 60000)} min apart</li>` : ""}
          <li>never during quiet hours</li><li>only if you've used Vinted in the last 12 hours</li>
          <li>everything stops if Vinted pushes back</li></ul>`;
    }
    return `<div class="confirm-backdrop"><div class="confirm" role="dialog" aria-modal="true" aria-labelledby="haggle-confirm-title">${body}
      <div class="confirm-actions"><button class="btn btn-outline" data-action="confirm-no">Cancel</button><button class="btn btn-primary" data-action="confirm-yes">${c.kind === "reset-breaker" ? "Reset" : "Turn on auto"}</button></div>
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
