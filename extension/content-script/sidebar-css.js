/**
 * sidebar-css.js — the sidebar's styles (Porcelain / Blue Lagoon palette),
 * shared via window.Haggle (H0-06). Everything stays inside the Shadow DOM.
 */
(function (H) {
  "use strict";
  H.css = function () {
    return `
      :host { all: initial; }
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      :host {
        --bg: #FFFFFF;
        --surface-2: #EDF2F2;
        --border: #E1E8E8;
        --border-strong: #C9D6D7;
        --text: #172426;
        --text-2: #5C6E70;
        --accent: #007782;
        --accent-hover: #00565E;
        --bubble: #E0EEEF;
        --success: #356639;
        --warn-bg: #FCF1E3;
        --warn-fg: #6E3C05;
        --warn-icon: #8A4B06;
        --danger-bg: #FBEDEC;
        --danger-fg: #8C1D18;
        --danger: #B3261E;
        --shadow-pop: 0 16px 40px rgba(23, 36, 38, .20);
        --shadow-fab: 0 6px 16px rgba(0, 119, 130, .35);
        --shadow-seg: 0 1px 3px rgba(23, 36, 38, .12);
      }

      /* Outer container fills the (pointer-events:none) host. The FAB and
         popover are absolutely positioned inside it and re-enable pointer
         events on themselves. */
      #sidebar {
        position: absolute;
        inset: 0;
        font-family: 'Schibsted Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 14px;
        line-height: 1.4;
        color: var(--text);
        pointer-events: none;
        -webkit-font-smoothing: antialiased;
      }
      button, input, select, textarea { font: inherit; color: inherit; }
      button { background: none; border: 0; cursor: pointer; }
      :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      .num { font-variant-numeric: tabular-nums; }
      .muted { color: var(--text-2); }
      .accent { color: var(--accent); font-weight: 600; }
      .ico { flex: none; display: block; }
      .ico-ok { color: var(--success); }
      .ico-muted { color: var(--text-2); }
      .visually-hidden {
        position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px;
        overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
      }

      /* ── FAB ─────────────────────────────────────────────────────────────── */
      .fab {
        position: absolute;
        right: 20px;
        bottom: 20px;
        width: 56px;
        height: 56px;
        border-radius: 50%;
        background: var(--accent);
        box-shadow: var(--shadow-fab);
        display: flex;
        align-items: center;
        justify-content: center;
        pointer-events: auto;
        transition: background-color 120ms ease;
      }
      .fab:hover { background: var(--accent-hover); }
      .fab.fab-open { background: var(--accent-hover); }
      .fab-badge {
        position: absolute;
        top: -2px;
        right: -2px;
        min-width: 22px;
        height: 22px;
        padding: 0 6px;
        border-radius: 999px;
        background: var(--text);
        color: #fff;
        box-shadow: 0 0 0 2px #fff;
        font-size: 11px;
        font-weight: 700;
        line-height: 22px;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }
      .fab-badge.alarm { background: var(--danger); }

      /* ── Popover ─────────────────────────────────────────────────────────── */
      .popover {
        position: absolute;
        right: 20px;
        bottom: 88px;
        width: 380px;
        max-height: min(620px, calc(100vh - 120px));
        background: var(--bg);
        border-radius: 16px;
        box-shadow: var(--shadow-pop);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        pointer-events: auto;
        transform-origin: bottom right;
        animation: haggle-popover-in 140ms ease-out;
      }
      @keyframes haggle-popover-in {
        from { opacity: 0; transform: translateY(6px) scale(0.98); }
        to   { opacity: 1; transform: translateY(0)   scale(1); }
      }
      @media (prefers-reduced-motion: reduce) {
        .popover { animation: none; }
        .fab { transition: none; }
      }

      .sidebar-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 8px 6px 16px;
      }
      .header-left { display: flex; align-items: center; gap: 8px; }
      .wordmark { font-size: 17px; font-weight: 700; letter-spacing: -0.02em; }
      .run-pill {
        font-size: 12px;
        font-weight: 600;
        padding: 3px 9px;
        border-radius: 999px;
        background: var(--surface-2);
        color: var(--text-2);
      }
      .run-pill.on { color: var(--accent); }
      .run-pill.danger { background: var(--danger-bg); color: var(--danger-fg); }
      .icon-btn {
        width: 44px;
        height: 44px;
        border-radius: 10px;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--text-2);
      }
      .icon-btn:hover { background: var(--surface-2); color: var(--text); }

      /* ── Safety strip ────────────────────────────────────────────────────── */
      .safety { padding: 4px 16px 10px; display: flex; flex-direction: column; gap: 6px; }
      .safety-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 10px;
        background: var(--surface-2);
        font-size: 13px;
      }
      .safety-text { flex: 1; min-width: 0; }
      .safety-text b { font-weight: 700; }
      .safety-count { color: var(--text-2); white-space: nowrap; }
      .banner.danger { background: var(--danger-bg); color: var(--danger-fg); }
      .banner.danger .ico { color: var(--danger); }
      .banner.warn { background: var(--warn-bg); color: var(--warn-fg); }
      .banner.warn .ico { color: var(--warn-icon); }
      .banner.warn .safety-count { color: var(--warn-fg); }
      .safety-detail { font-size: 12px; color: var(--text-2); padding: 0 2px; }
      .safety-detail .full { color: var(--danger-fg); font-weight: 600; }

      /* ── Tabs ────────────────────────────────────────────────────────────── */
      .tabs-bar {
        display: flex;
        gap: 18px;
        padding: 0 16px;
        border-bottom: 1px solid var(--border);
      }
      .tab-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 40px;
        font-size: 14px;
        font-weight: 500;
        color: var(--text-2);
        border-bottom: 2px solid transparent;
        margin-bottom: -1px;
      }
      .tab-btn:hover { color: var(--text); }
      .tab-btn.active { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }
      .count {
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--accent);
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        line-height: 18px;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }

      .tab-content {
        flex: 1;
        overflow-y: auto;
        padding: 4px 16px 16px;
        scrollbar-width: thin;
        scrollbar-color: var(--border-strong) transparent;
      }

      .section-title {
        font-size: 15px;
        font-weight: 700;
        margin: 16px 0 4px;
        display: flex;
        gap: 6px;
        align-items: baseline;
      }
      .section-title .muted { font-weight: 500; }
      .empty, .placeholder { font-size: 14px; color: var(--text-2); }
      .empty { padding: 12px 0; }
      .placeholder { text-align: center; padding: 40px; }

      /* ── Item rows (approval cards and leads) ───────────────────────────── */
      .queue-card, .lead-row, .entry { border-bottom: 1px solid var(--border); }
      .queue-card:last-of-type, .entry:last-of-type, .lead-row:last-child { border-bottom: 0; }
      .queue-card { padding: 14px 0; display: flex; flex-direction: column; gap: 10px; }
      .item-row, .lead-row { display: flex; gap: 12px; align-items: flex-start; }
      .lead-row { padding: 12px 0; }
      .lead-row .btn-small, .send-all .btn-small { padding: 4px 10px; font-size: 12px; white-space: nowrap; flex: none; }
      .send-all { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 12px; }
      .thumb {
        flex: none;
        width: 48px;
        height: 48px;
        border-radius: 8px;
        background: var(--surface-2);
        color: var(--text-2);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .item-line { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; }
      .item-title { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .item-price { font-size: 14px; font-weight: 600; white-space: nowrap; }
      .item-sub { font-size: 13px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .reasoning { font-size: 13px; color: var(--text-2); }

      .below-floor-banner {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        padding: 10px 12px;
        border-radius: 10px;
        background: var(--warn-bg);
        color: var(--warn-fg);
        font-size: 13px;
      }
      .below-floor-banner .ico { color: var(--warn-icon); margin-top: 1px; }

      .bubble-wrap { display: flex; justify-content: flex-end; }
      .message-text, .message-textarea {
        max-width: 88%;
        padding: 10px 13px;
        border-radius: 16px 16px 4px 16px;
        font-size: 14px;
        line-height: 1.45;
        white-space: pre-wrap;
      }
      .message-text { background: var(--bubble); cursor: text; }
      .message-textarea {
        width: 88%;
        min-height: 96px;
        resize: vertical;
        background: #fff;
        border: 1px solid var(--border-strong);
      }

      .card-actions { display: flex; gap: 8px; align-items: center; }
      .card-actions .btn-text { margin-left: auto; }

      /* ── Buttons ─────────────────────────────────────────────────────────── */
      .btn {
        min-height: 40px;
        padding: 0 16px;
        border-radius: 10px;
        font-size: 14px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        white-space: nowrap;
      }
      .btn-primary { background: var(--accent); color: #fff; }
      .btn-primary:hover { background: var(--accent-hover); }
      .btn-outline { background: #fff; color: var(--text); border: 1px solid var(--border-strong); }
      .btn-outline:hover { border-color: var(--text-2); }
      .btn-text { color: var(--text-2); font-weight: 500; padding: 0 8px; }
      .btn-text:hover { color: var(--text); }
      .btn-dark { background: var(--text); color: #fff; }
      .btn-sm { min-height: 40px; padding: 0 12px; font-size: 13px; }
      .link-btn { color: var(--accent); font-weight: 600; font-size: inherit; min-height: 24px; }
      .link-btn:hover { color: var(--accent-hover); text-decoration: underline; }

      /* ── Audit entries ───────────────────────────────────────────────────── */
      .entry { padding: 12px 0; display: flex; flex-direction: column; gap: 3px; }
      .entry-top { display: flex; gap: 8px; align-items: center; }
      .entry-summary { flex: 1; min-width: 0; font-size: 14px; }
      .entry-time { font-size: 12px; color: var(--text-2); white-space: nowrap; font-variant-numeric: tabular-nums; }
      .entry-text {
        font-size: 13px;
        color: var(--text-2);
        padding-left: 24px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .entry-sub { padding-left: 24px; font-size: 13px; }

      /* ── Leads ───────────────────────────────────────────────────────────── */
      .filter-chips { display: flex; gap: 6px; flex-wrap: wrap; padding: 12px 0 4px; }
      .chip {
        min-height: 32px;
        padding: 0 12px;
        border-radius: 999px;
        border: 1px solid var(--border-strong);
        font-size: 13px;
        font-weight: 500;
        color: var(--text);
      }
      .chip:hover { border-color: var(--text-2); }
      .chip.active { background: var(--text); border-color: var(--text); color: #fff; }
      .item-line.sub { align-items: center; }
      .lead-status { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; white-space: nowrap; }
      .lead-status .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
      .lead-status.teal { color: var(--accent); }
      .lead-status.green { color: var(--success); }
      .lead-status.amber { color: var(--warn-icon); }
      .lead-status.grey { color: var(--text-2); }

      /* ── Settings ────────────────────────────────────────────────────────── */
      .settings-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 4px 0 16px;
        border-bottom: 1px solid var(--border);
      }
      .settings-section:last-child { border-bottom: 0; }
      .settings-section > .btn { align-self: flex-start; margin-top: 4px; }
      .settings-label { font-size: 13px; font-weight: 500; margin-top: 4px; }
      .settings-label.row { display: flex; justify-content: space-between; }
      .settings-hint { font-size: 13px; color: var(--text-2); }
      .settings-input, .settings-textarea {
        width: 100%;
        min-height: 40px;
        padding: 0 12px;
        border: 1px solid var(--border-strong);
        border-radius: 10px;
        background: #fff;
        font-size: 14px;
      }
      .settings-textarea { padding: 10px 12px; min-height: 72px; resize: vertical; }
      .settings-input:focus, .settings-textarea:focus { border-color: var(--accent); }
      .settings-range { width: 100%; accent-color: var(--accent); min-height: 24px; }
      .time-row { display: flex; gap: 8px; align-items: center; }
      .time-row .settings-input { flex: 1; }

      .switch-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; min-height: 40px; font-size: 14px; cursor: pointer; }
      .switch { position: relative; flex: none; width: 46px; height: 28px; }
      .switch input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; }
      .switch-track {
        position: absolute; inset: 0; border-radius: 999px;
        background: var(--border-strong);
        transition: background-color 120ms ease;
        pointer-events: none;
      }
      .switch-thumb {
        position: absolute; top: 3px; left: 3px;
        width: 22px; height: 22px; border-radius: 50%;
        background: #fff;
        box-shadow: var(--shadow-seg);
        transition: transform 120ms ease;
      }
      .switch input:checked + .switch-track { background: var(--accent); }
      .switch input:checked + .switch-track .switch-thumb { transform: translateX(18px); }
      .switch input:focus-visible + .switch-track { outline: 2px solid var(--accent); outline-offset: 2px; }
      @media (prefers-reduced-motion: reduce) { .switch-track, .switch-thumb { transition: none; } }

      .mode-row { display: flex; flex-direction: column; gap: 6px; }
      .segmented {
        position: relative;
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 4px;
        padding: 4px;
        border-radius: 12px;
        background: var(--surface-2);
      }
      .segmented.seg-4 { grid-template-columns: repeat(4, 1fr); }
      .segmented:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
      .seg {
        min-height: 32px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 500;
        color: var(--text-2);
      }
      .seg:hover { color: var(--text); }
      .seg.active { background: #fff; color: var(--accent); font-weight: 600; box-shadow: var(--shadow-seg); }

      .budget-row { display: grid; grid-template-columns: 1fr 84px 84px; gap: 8px; align-items: center; font-size: 13px; }
      .budget-row.head { color: var(--text-2); font-size: 12px; }

      .form-msg { font-size: 13px; color: var(--text-2); min-height: 0; }
      .form-msg:empty { display: none; }
      .form-msg.error { color: var(--danger-fg); }

      /* ── Confirm dialog ──────────────────────────────────────────────────── */
      .confirm-backdrop {
        position: absolute;
        inset: 0;
        background: rgba(23, 36, 38, .4);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .confirm {
        background: #fff;
        border-radius: 16px;
        padding: 24px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        font-size: 14px;
        box-shadow: var(--shadow-pop);
      }
      .confirm h3 { font-size: 18px; font-weight: 700; line-height: 1.3; }
      .confirm ul { padding-left: 18px; color: var(--text-2); display: flex; flex-direction: column; gap: 2px; }
      .confirm-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 6px; }
    `;
  };
})(window.Haggle = window.Haggle || {});
