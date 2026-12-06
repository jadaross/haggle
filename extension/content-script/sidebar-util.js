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

  /** Minutes/hours in words for status lines: "12 min", "2 h 5 min", "3 days". */
  U.span = function (ms) {
    const m = Math.max(1, Math.round(ms / 60_000));
    if (m < 60) return `${m} min`;
    if (m < 1440) { const h = Math.floor(m / 60); const r = m % 60; return r ? `${h} h ${r} min` : `${h} h`; }
    const d = Math.floor(m / 1440);
    return `${d} ${d === 1 ? "day" : "days"}`;
  };
  U.ago = function (ts, now = Date.now()) {
    const t = typeof ts === "string" ? Date.parse(ts) : ts;
    if (!t || !Number.isFinite(t)) return "";
    return now - t < 60_000 ? "just now" : `${U.span(now - t)} ago`;
  };

  /** "you_spoke_last" / "draft_rejected:floor_violation" → plain words. */
  U.words = function (s) {
    return String(s == null ? "" : s).replace(/[_:]+/g, " ").replace(/\s+/g, " ").trim();
  };

  /** The Haggle mark: two triangles meeting in the middle. variant: color | reversed | muted. */
  const MARK = {
    color: ['fill="#007782" stroke="#007782"', 'fill="#7FBFC4" stroke="#7FBFC4"'],
    reversed: ['fill="#FFFFFF" stroke="#FFFFFF"', 'fill="#FFFFFF" stroke="#FFFFFF" fill-opacity=".55" stroke-opacity=".55"'],
    muted: ['fill="#9AA9AB" stroke="#9AA9AB"', 'fill="#CBD5D6" stroke="#CBD5D6"'],
  };
  U.mark = function (size = 26, variant = "color") {
    const [a, b] = MARK[variant] || MARK.color;
    return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true" focusable="false">` +
      `<path d="M6 10L21 24L6 38Z" ${a} stroke-width="4" stroke-linejoin="round"/>` +
      `<path d="M42 10L27 24L42 38Z" ${b} stroke-width="4" stroke-linejoin="round"/></svg>`;
  };

  /** Inline stroke icons (24×24, 2px, round caps). Decorative: aria-hidden. */
  const ICONS = {
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    shield: '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    alert: '<path d="M10.3 4.1L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.1a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    stop: '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
    tick: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    garment: '<path d="M9 3l3 2 3-2 5 3-2 4-2-1v12H8V9l-2 1-2-4 5-3z"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/>',
  };
  U.icon = function (name, size = 16, cls = "") {
    return `<svg class="ico${cls ? " " + cls : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] || ""}</svg>`;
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
