/**
 * sidebar-util.js — small pure helpers for the sidebar (H0-06).
 * Content scripts can't use ES modules: files share window.Haggle and are
 * listed in order in manifest.json.
 */
(function (H) {
  "use strict";
  const U = (H.util = {});

  U.esc = function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  };

  U.timeAgo = function (ts, now = Date.now()) {
    if (!ts) return "";
    const diff = now - ts;
    if (diff < 60_000) return "just now";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    return `${Math.floor(diff / 86_400_000)}d ago`;
  };

  U.until = function (ts, now = Date.now()) {
    if (!ts) return "";
    const ms = ts - now;
    if (ms <= 0) return "now";
    if (ms < 3_600_000) return `in ${Math.ceil(ms / 60_000)}m`;
    if (ms < 86_400_000) return `in ${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`;
    return `in ${Math.floor(ms / 86_400_000)}d`;
  };

  U.clock = function (ts) {
    if (!ts) return "";
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  U.money = function (n) {
    if (n == null || !Number.isFinite(Number(n))) return "";
    const v = Number(n);
    return `£${Number.isInteger(v) ? v : v.toFixed(2)}`;
  };

  U.hIcon = function (size) {
    const r = (size * 0.26).toFixed(2);
    const fs = Math.round(size * 0.54);
    const barH = Math.max(2, Math.round(size * 0.08));
    return `<div class="h-icon" style="width:${size}px;height:${size}px;border-radius:${r}px;"><span class="h-char" style="font-size:${fs}px;margin-bottom:${barH}px;">h</span><div class="h-bar" style="height:${barH}px;"></div></div>`;
  };

  const PILL = {
    blue: { color: "#1e40af", bg: "rgba(30,64,175,0.10)" },
    amber: { color: "#b45309", bg: "rgba(180,83,9,0.10)" },
    accent: { color: "#e85d2c", bg: "rgba(232,93,44,0.11)" },
    grey: { color: "#a89180", bg: "rgba(168,145,128,0.20)" },
    red: { color: "#991b1b", bg: "rgba(153,27,27,0.10)" },
  };
  U.pill = function (text, tone = "blue") {
    const t = PILL[tone] || PILL.blue;
    return `<span class="status-pill" style="color:${t.color};background:${t.bg};">${U.esc(text)}</span>`;
  };

  /** Guard action types, in display order, with plain-English labels. */
  U.TYPES = [
    ["message.unsolicited", "Openers to favouriters"],
    ["message.reply", "Replies to buyers"],
    ["conversation.open", "Opening conversations"],
    ["offer.send", "Sending offers"],
    ["offer.respond", "Answering offers"],
    ["price.change", "Price changes"],
    ["reservation.set", "Reservations"],
    ["conversation.mark_read", "Marking read"],
  ];
  U.typeLabel = function (t) {
    const hit = U.TYPES.find(([k]) => k === t || (t === "conversation.open+message" && k === "message.unsolicited"));
    return hit ? hit[1] : t;
  };
  /** Mode type for an audit/action type (composites map to their mode type). */
  U.modeType = function (t) {
    return t === "conversation.open+message" ? "message.unsolicited" : t;
  };
  U.BUCKETS = ["unsolicited", "reply", "offer", "price", "housekeeping", "global"];
})(window.Haggle = window.Haggle || {});
