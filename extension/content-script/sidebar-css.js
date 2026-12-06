/**
 * sidebar-css.js — the sidebar's styles (Linen palette), shared via window.Haggle (H0-06).
 */
(function (H) {
  "use strict";
  H.css = function () {
    return `
      :host { all: initial; }
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      :host {
        --bg: #f5efe6;
        --surface: #fbf7f0;
        --surface-2: #ebe2d3;
        --surface-3: #dcd0bc;
        --border: rgba(80, 40, 20, 0.08);
        --border-2: rgba(80, 40, 20, 0.16);
        --text: #231408;
        --text-2: #75594a;
        --text-3: #a89180;
        --accent: #e85d2c;
        --accent-dim: rgba(232, 93, 44, 0.11);
        --accent-border: rgba(232, 93, 44, 0.32);
        --amber: #b45309;
        --amber-dim: rgba(180, 83, 9, 0.10);
        --amber-border: rgba(180, 83, 9, 0.20);
        --blue: #1e40af;
        --red: #991b1b;
      }

      /* Outer container fills the (pointer-events:none) host. The FAB and
         popover are absolutely positioned inside it and re-enable pointer
         events on themselves. */
      #sidebar {
        position: absolute;
        inset: 0;
        font-family: 'IBM Plex Sans', -apple-system, sans-serif;
        font-size: 13px;
        color: var(--text);
        pointer-events: none;
      }

      .fab {
        position: absolute;
        right: 20px;
        bottom: 20px;
        width: 52px;
        height: 52px;
        border-radius: 50%;
        background: var(--bg);
        border: 1px solid var(--border-2);
        box-shadow: 0 6px 20px rgba(60, 30, 10, 0.18), 0 1px 3px rgba(60, 30, 10, 0.10);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        pointer-events: auto;
        transition: transform 120ms ease, box-shadow 120ms ease;
      }
      .fab:hover { transform: translateY(-1px); box-shadow: 0 8px 24px rgba(60, 30, 10, 0.22), 0 1px 3px rgba(60, 30, 10, 0.10); }
      .fab:active { transform: translateY(0); }
      .fab.fab-open { background: var(--surface-2); }

      .fab-badge {
        position: absolute;
        top: -4px;
        right: -4px;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 9px;
        background: var(--accent);
        color: #fff;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        font-weight: 600;
        line-height: 18px;
        text-align: center;
        border: 2px solid var(--bg);
      }

      .popover {
        position: absolute;
        right: 20px;
        bottom: 84px;
        width: 360px;
        max-height: min(620px, calc(100vh - 120px));
        background: var(--bg);
        border: 1px solid var(--border-2);
        border-radius: 14px;
        box-shadow: 0 16px 48px rgba(60, 30, 10, 0.22), 0 2px 8px rgba(60, 30, 10, 0.10);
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

      button, input, textarea, select {
        font-family: inherit;
        font-size: inherit;
      }

      /* Header */
      .sidebar-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 13px 14px;
        border-bottom: 1px solid var(--border);
        flex-shrink: 0;
        background: var(--bg);
      }
      .header-left {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .h-icon {
        position: relative;
        background: var(--surface-2);
        border: 1px solid var(--border-2);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        flex-shrink: 0;
      }
      .h-char {
        font-family: 'IBM Plex Mono', monospace;
        font-weight: 600;
        color: var(--text);
        line-height: 1;
      }
      .h-bar {
        position: absolute;
        bottom: 0;
        left: 0;
        right: 0;
        background: var(--accent);
      }
      .wordmark {
        font-family: 'IBM Plex Mono', monospace;
        font-weight: 600;
        font-size: 14px;
        color: var(--text);
      }
      .mode-badge {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 9px;
        font-weight: 500;
        padding: 2px 6px;
        border-radius: 3px;
        letter-spacing: 0.04em;
      }
      .mode-badge-button {
        border: none;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 3px;
      }
      .mode-badge-button:hover { filter: brightness(1.1); }
      .mode-caret {
        font-size: 8px;
        opacity: 0.7;
      }

      /* Mode picker (anchored under header) */
      .mode-picker-backdrop {
        position: absolute;
        inset: 0;
        background: transparent;
        z-index: 5;
      }
      .mode-picker {
        position: absolute;
        top: 47px;
        left: 14px;
        right: 14px;
        background: var(--surface-2);
        border: 1px solid var(--border-2);
        border-radius: 9px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.12);
        z-index: 10;
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mode-picker-option {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        padding: 8px 10px;
        background: transparent;
        border: 1px solid transparent;
        border-radius: 7px;
        cursor: pointer;
        text-align: left;
      }
      .mode-picker-option:hover { background: var(--surface-3); }
      .mode-picker-option.active {
        background: var(--bg);
        border-color: var(--border-2);
      }
      .agent-active-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border: 1px solid;
        border-radius: 3px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
      }
      .active-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        flex-shrink: 0;
      }

      /* Summary strip */
      .summary-strip {
        display: flex;
        margin: 10px 14px;
        background: var(--surface-2);
        border: 1px solid var(--border);
        border-radius: 8px;
        flex-shrink: 0;
      }
      .summary-col {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 9px 0;
        gap: 4px;
        border-right: 1px solid var(--border);
      }
      .summary-col:last-child { border-right: none; }
      .summary-val {
        font-size: 19px;
        font-weight: 600;
        line-height: 1;
        color: var(--text);
      }
      .summary-lbl {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 9px;
        color: var(--text-3);
        letter-spacing: 0.07em;
      }

      /* Tabs */
      .tabs-bar {
        display: flex;
        border-bottom: 1px solid var(--border);
        padding: 0 14px;
        gap: 6px;
        flex-shrink: 0;
        align-items: center;
      }
      .tabs-bar.settings-bar { gap: 8px; }
      .tab-btn {
        background: none;
        border: none;
        border-bottom: 2px solid transparent;
        padding: 8px 4px 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        color: var(--text-3);
        cursor: pointer;
        margin-bottom: -1px;
      }
      .tab-btn.active {
        color: var(--text);
        border-bottom-color: var(--accent);
      }
      .back-btn {
        background: none;
        border: none;
        padding: 8px 4px 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
        cursor: pointer;
      }
      .back-btn:hover { color: var(--text-2); }
      .settings-title {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        color: var(--text-2);
        padding: 8px 4px 7px;
      }

      /* Tab content */
      .tab-content {
        flex: 1;
        overflow-y: auto;
        padding: 10px 14px;
        scrollbar-width: thin;
        scrollbar-color: var(--surface-3) transparent;
      }
      .tab-content::-webkit-scrollbar { width: 5px; }
      .tab-content::-webkit-scrollbar-track { background: transparent; }
      .tab-content::-webkit-scrollbar-thumb {
        background: var(--surface-3);
        border-radius: 2px;
      }

      /* Empty state */
      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        height: 140px;
        gap: 8px;
      }
      .empty-check {
        font-size: 22px;
        color: var(--text-3);
      }
      .empty-label {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 12px;
        color: var(--text-3);
      }

      /* Queue cards */
      .queue-card {
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 10px;
        margin-bottom: 7px;
        overflow: hidden;
      }
      .queue-card.below-floor { border-color: rgba(180,83,9,0.30); }
      .below-floor-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        background: rgba(180,83,9,0.10);
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: #b45309;
      }
      .followup-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        background: rgba(30,64,175,0.08);
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: #1e40af;
      }
      .card-body {
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .card-top {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .item-title {
        font-size: 13px;
        font-weight: 500;
        color: var(--text);
        line-height: 1.3;
      }
      .card-meta {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
      }
      .reasoning-chip {
        background: var(--surface-2);
        border-left: 2px solid rgba(232,93,44,0.40);
        padding: 6px 9px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        font-style: italic;
        color: var(--text-2);
        border-radius: 0 3px 3px 0;
        line-height: 1.45;
      }
      .reasoning-prefix {
        color: var(--accent);
        font-style: normal;
        font-weight: 500;
      }
      .proposed-label {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 9px;
        color: var(--text-3);
        letter-spacing: 0.08em;
      }
      .message-text {
        background: var(--surface-2);
        border: 1px solid var(--border);
        border-radius: 5px;
        padding: 8px 10px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        line-height: 1.5;
        color: var(--text);
        cursor: text;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .message-text:hover { border-color: var(--border-2); }
      .message-textarea {
        width: 100%;
        background: var(--surface-2);
        border: 1px solid rgba(232,93,44,0.40);
        border-radius: 5px;
        padding: 8px 10px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        line-height: 1.5;
        color: var(--text);
        resize: vertical;
        min-height: 80px;
        outline: none;
      }
      .card-actions {
        display: flex;
        gap: 5px;
      }
      .btn-send {
        flex: 1;
        padding: 8px;
        background: var(--accent);
        color: #ffffff;
        border: none;
        border-radius: 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .btn-send:hover:not(:disabled) { background: #c94a1f; }
      .btn-send:disabled { opacity: 0.6; cursor: default; }
      .btn-edit {
        padding: 8px 12px;
        background: var(--surface-2);
        color: var(--text-2);
        border: 1px solid var(--border);
        border-radius: 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        cursor: pointer;
      }
      .btn-edit:hover { border-color: var(--border-2); }
      .btn-skip {
        padding: 8px 12px;
        background: transparent;
        color: var(--text-3);
        border: 1px solid transparent;
        border-radius: 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        cursor: pointer;
      }
      .btn-skip:hover { color: var(--text-2); }

      /* Auto-mode banner (countdown to scheduled send) */
      .auto-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        background: rgba(232, 93, 44, 0.08);
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--accent);
        letter-spacing: 0.04em;
      }
      .queue-card.auto { border-color: var(--accent-border); }

      /* Status pill */
      .status-pill {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 9px;
        font-weight: 500;
        padding: 2px 6px;
        border-radius: 3px;
        letter-spacing: 0.04em;
        text-transform: lowercase;
      }

      /* Done cards */
      .done-card {
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 10px 12px;
        margin-bottom: 7px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .done-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .done-meta {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
      }
      .done-price {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 12px;
        font-weight: 600;
        color: var(--text);
      }

      /* Footer */
      .sidebar-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        background: var(--bg);
        border-top: 1px solid var(--border);
        flex-shrink: 0;
      }
      .footer-info {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
      }
      .footer-settings-btn {
        background: none;
        border: none;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--accent);
        cursor: pointer;
        padding: 0;
      }

      /* Settings */
      .settings-tabs-bar {
        display: flex;
        gap: 6px;
        border-bottom: 1px solid var(--border);
        margin: -10px -14px 14px;
        padding: 0 14px;
      }
      .settings-tab-btn {
        background: none;
        border: none;
        border-bottom: 2px solid transparent;
        padding: 8px 4px 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        color: var(--text-3);
        cursor: pointer;
        margin-bottom: -1px;
      }
      .settings-tab-btn.active {
        color: var(--text);
        border-bottom-color: var(--accent);
      }
      .settings-section {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .settings-row {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .settings-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--text);
      }
      .settings-label-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .settings-val-display {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 12px;
        font-weight: 600;
        color: var(--accent);
      }
      .floor-display {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 22px;
        font-weight: 600;
        color: var(--accent);
        line-height: 1;
      }
      .floor-example {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
        padding: 7px 10px;
        background: var(--surface-2);
        border-radius: 5px;
        line-height: 1.4;
      }
      .settings-range {
        width: 100%;
        accent-color: var(--accent);
      }
      .range-sub-labels {
        display: flex;
        justify-content: space-between;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 9px;
        color: var(--text-3);
      }
      .settings-input {
        width: 100%;
        padding: 8px 10px;
        background: var(--surface-2);
        border: 1px solid var(--border-2);
        border-radius: 6px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 12px;
        color: var(--text);
        outline: none;
      }
      .settings-input:focus { border-color: rgba(232,93,44,0.50); }
      .settings-hint {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
        line-height: 1.45;
      }

      /* Mode option (full card) */
      .mode-option-card {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px;
        border: 1px solid var(--border);
        border-radius: 9px;
        cursor: pointer;
        transition: background 0.1s, border-color 0.1s;
      }
      .mode-option-card.active {
        background: var(--surface-2);
        border-color: var(--border-2);
      }
      .mode-radio-dot {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        border: 1.5px solid var(--text-3);
        flex-shrink: 0;
        margin-top: 1px;
      }
      .mode-radio-dot.checked {
        border-color: var(--accent);
        background: var(--accent);
      }
      .mode-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mode-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--text);
      }
      .mode-desc {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 10px;
        color: var(--text-3);
        line-height: 1.3;
      }
      .save-settings-btn {
        padding: 9px;
        background: var(--accent);
        color: #ffffff;
        border: none;
        border-radius: 7px;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        width: 100%;
      }
      .save-settings-btn:hover:not(:disabled) { background: #c94a1f; }
      .save-settings-btn:disabled { opacity: 0.7; cursor: default; }
    
      /* ── H0-06: tabs, safety strip, Today, Leads, Settings, confirm ── */
      .tabs-bar { overflow-x: auto; }
      .tab-btn .count { color: var(--accent); margin-left: 3px; }
      .safety { padding: 8px 14px 10px; border-bottom: 1px solid var(--border); background: var(--surface); }
      .banner { display: flex; align-items: center; gap: 8px; justify-content: space-between; padding: 8px 10px; border-radius: 8px; margin-bottom: 8px; font-size: 12px; line-height: 1.35; }
      .banner.danger { background: rgba(153, 27, 27, 0.10); color: var(--red); border: 1px solid rgba(153, 27, 27, 0.28); }
      .banner.warn { background: var(--amber-dim); color: var(--amber); border: 1px solid var(--amber-border); }
      .banner button { font: inherit; font-size: 11px; padding: 4px 8px; border-radius: 6px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; white-space: nowrap; }
      .chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .chip { font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; padding: 3px 7px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); }
      .chip.ok { background: rgba(30, 64, 175, 0.08); color: var(--blue); }
      .chip.warn { background: var(--amber-dim); color: var(--amber); }
      .chip.bad { background: rgba(153, 27, 27, 0.10); color: var(--red); }
      .budgets { margin-top: 6px; font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; color: var(--text-3); line-height: 1.6; }
      .budgets b { color: var(--text-2); font-weight: 500; }
      .budgets .full { color: var(--red); }
      .section-title { font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-3); margin: 12px 0 6px; }
      .section-title:first-child { margin-top: 2px; }
      .entry { padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); margin-bottom: 6px; font-size: 12px; }
      .entry .entry-top { display: flex; justify-content: space-between; gap: 8px; }
      .entry .entry-summary { color: var(--text); }
      .entry .entry-time { color: var(--text-3); font-size: 11px; white-space: nowrap; }
      .entry .entry-text { margin-top: 4px; color: var(--text-2); font-style: italic; }
      .entry .entry-sub { margin-top: 3px; color: var(--text-3); font-size: 11px; }
      .link-btn { font: inherit; font-size: 11px; color: var(--accent); background: none; border: none; padding: 0; cursor: pointer; text-decoration: underline; }
      .muted { color: var(--text-3); font-size: 12px; padding: 6px 0; }
      .lead-row { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 12px; }
      .lead-row .lead-title { color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .lead-row .lead-meta, .lead-row .lead-reason { color: var(--text-3); font-size: 11px; }
      .lead-row .lead-reason { grid-column: 1 / -1; }
      .placeholder { padding: 28px 10px; text-align: center; color: var(--text-3); font-size: 12px; line-height: 1.5; }
      .mode-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 5px 0; font-size: 12px; }
      .mode-row select, .settings-select { font: inherit; font-size: 12px; padding: 3px 6px; border-radius: 6px; border: 1px solid var(--border-2); background: var(--surface); color: var(--text); }
      .budget-row { display: grid; grid-template-columns: 1fr 64px 64px; gap: 6px; align-items: center; font-size: 12px; padding: 3px 0; }
      .budget-row input, .quiet-row input { width: 100%; font: inherit; font-size: 12px; padding: 3px 6px; border-radius: 6px; border: 1px solid var(--border-2); background: var(--surface); }
      .quiet-row { display: flex; gap: 8px; align-items: center; font-size: 12px; padding: 4px 0; }
      .quiet-row input[type="time"] { width: auto; }
      .settings-textarea { width: 100%; min-height: 60px; font: inherit; font-size: 12px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--border-2); background: var(--surface); resize: vertical; }
      .form-msg { font-size: 11px; color: var(--blue); margin-top: 6px; min-height: 14px; }
      .confirm-backdrop { position: absolute; inset: 0; background: rgba(35, 20, 8, 0.32); border-radius: inherit; display: flex; align-items: center; justify-content: center; padding: 18px; z-index: 5; }
      .confirm { background: var(--bg); border: 1px solid var(--border-2); border-radius: 10px; padding: 14px; font-size: 12.5px; line-height: 1.45; box-shadow: 0 10px 30px rgba(60, 30, 10, 0.25); }
      .confirm h3 { font-size: 13px; margin-bottom: 6px; }
      .confirm ul { margin: 6px 0 0 16px; }
      .confirm .confirm-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; }
    `;
  };
})(window.Haggle = window.Haggle || {});
