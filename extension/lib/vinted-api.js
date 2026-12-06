/**
 * vinted-api.js — Thin wrapper around Vinted's web API.
 *
 * Auth model (matches what the HAR shows Vinted's frontend doing):
 *   - x-csrf-token: captured from the main-world fetch trap (DOM attr)
 *   - x-anon-id:    read from the JS-readable `anon_id` cookie
 *   - cookies:      browser includes session cookies automatically (credentials:include)
 *
 * Item & user details now come from lib/items.js and lib/buyers.js (H0-03).
 */

import { vinted } from "./vinted-client.js";

// @deprecated — everything in this file is replaced by lib/vinted-client.js.
// fetchItem/fetchUser were removed by H0-03 (lib/items.js, lib/buyers.js);
// the conversation functions go in H0-04.

async function executeInVintedTab(func, args = []) {
  const tabs = await chrome.tabs.query({ url: "https://www.vinted.co.uk/*" });
  if (tabs.length === 0) {
    const err = new Error("No Vinted tab open — open vinted.co.uk to enable Haggle");
    err.code = "no_vinted_tab";
    throw err;
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tabs[0].id },
    func,
    args,
  });
  if (!result || !result.ok) {
    const status = result ? result.status : "unknown";
    const err = new Error(`Vinted API → ${status}${result?.error ? ` (${result.error})` : ""}`);
    err.status = status;
    err.detail = result?.error;
    throw err;
  }
  return result.data;
}

// ── Notifications ────────────────────────────────────────────────────────────

/**
 * @deprecated Use `vinted.allNotifications()` from lib/vinted-client.js.
 * Now a shim over the new client: only api.vinted.co.uk/inbox-notifications
 * is called (fixes B6), and every page is walked (fixes B10).
 */
export async function fetchNotifications(_token) {
  return vinted.allNotifications();
}

// ── Conversations ────────────────────────────────────────────────────────────

/** @deprecated see lib/vinted-client.js */
export async function startConversation(_token, itemId, buyerId) {
  return executeInVintedTab(async (iId, bId) => {
    const csrf = document.documentElement.getAttribute("data-haggle-csrf") || "";
    const anonMatch = document.cookie.match(/(?:^|;\s*)anon_id=([^;]+)/);
    const anonId = anonMatch ? anonMatch[1] : "";
    const headers = {
      "accept": "application/json, text/plain, */*",
      "content-type": "application/json",
      "locale": "en-GB",
      "x-money-object": "true",
    };
    if (csrf) headers["x-csrf-token"] = csrf;
    if (anonId) headers["x-anon-id"] = anonId;

    try {
      const res = await fetch("https://www.vinted.co.uk/api/v2/conversations", {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({
          initiator: "seller_enters_notification",
          item_id: String(iId),
          opposite_user_id: String(bId),
        }),
      });
      if (!res.ok) return { ok: false, status: res.status, error: "startConversation failed" };
      const data = await res.json();
      return { ok: true, data: data.conversation || data };
    } catch (e) {
      return { ok: false, status: 0, error: e.message };
    }
  }, [itemId, buyerId]);
}

/** @deprecated see lib/vinted-client.js */
export async function conversationHasMessages(_token, conversationId) {
  return executeInVintedTab(async (convId) => {
    const csrf = document.documentElement.getAttribute("data-haggle-csrf") || "";
    const anonMatch = document.cookie.match(/(?:^|;\s*)anon_id=([^;]+)/);
    const anonId = anonMatch ? anonMatch[1] : "";
    const headers = { "accept": "application/json", "locale": "en-GB", "x-money-object": "true" };
    if (csrf) headers["x-csrf-token"] = csrf;
    if (anonId) headers["x-anon-id"] = anonId;

    try {
      const res = await fetch(`https://www.vinted.co.uk/api/v2/conversations/${convId}`, {
        credentials: "include",
        headers,
      });
      if (!res.ok) return { ok: false, status: res.status };
      const data = await res.json();
      const messages = data.conversation?.messages || data.messages || [];
      return { ok: true, data: messages.length > 0 };
    } catch (e) {
      return { ok: false, status: 0, error: e.message };
    }
  }, [conversationId]);
}

/** @deprecated see lib/vinted-client.js */
export async function getConversationMessages(_token, conversationId) {
  return executeInVintedTab(async (convId) => {
    const csrf = document.documentElement.getAttribute("data-haggle-csrf") || "";
    const anonMatch = document.cookie.match(/(?:^|;\s*)anon_id=([^;]+)/);
    const anonId = anonMatch ? anonMatch[1] : "";
    const headers = { "accept": "application/json", "locale": "en-GB", "x-money-object": "true" };
    if (csrf) headers["x-csrf-token"] = csrf;
    if (anonId) headers["x-anon-id"] = anonId;

    try {
      const res = await fetch(`https://www.vinted.co.uk/api/v2/conversations/${convId}`, {
        credentials: "include",
        headers,
      });
      if (!res.ok) return { ok: false, status: res.status };
      const data = await res.json();
      const messages = data.conversation?.messages || data.messages || [];
      return { ok: true, data: messages };
    } catch (e) {
      return { ok: false, status: 0, error: e.message };
    }
  }, [conversationId]);
}

/** @deprecated see lib/vinted-client.js */
export async function sendMessage(_token, conversationId, messageText) {
  return executeInVintedTab(async (convId, text) => {
    const csrf = document.documentElement.getAttribute("data-haggle-csrf") || "";
    const anonMatch = document.cookie.match(/(?:^|;\s*)anon_id=([^;]+)/);
    const anonId = anonMatch ? anonMatch[1] : "";
    const headers = {
      "accept": "application/json, text/plain, */*",
      "content-type": "application/json",
      "locale": "en-GB",
      "x-money-object": "true",
    };
    if (csrf) headers["x-csrf-token"] = csrf;
    if (anonId) headers["x-anon-id"] = anonId;

    try {
      const res = await fetch(`https://www.vinted.co.uk/api/v2/conversations/${convId}/replies`, {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({
          reply: { body: text, photo_temp_uuids: null, is_personal_data_sharing_check_skipped: false },
        }),
      });
      if (!res.ok) return { ok: false, status: res.status, error: "sendMessage failed" };
      const data = await res.json();
      return { ok: true, data };
    } catch (e) {
      return { ok: false, status: 0, error: e.message };
    }
  }, [conversationId, messageText]);
}
