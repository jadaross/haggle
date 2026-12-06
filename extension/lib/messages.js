/**
 * messages.js — conversation reads and the message normaliser (H0-04).
 *
 * Two raw shapes become one `Msg` (docs/schemas/msg.json):
 *   - main:   gw /messaging/main/conversations/{uuid} → messages[] with
 *             sender_id (string), created_at, message_type, data.{entity_type, entity, created_at_ts}
 *   - legacy: core /api/v2/conversations/{id} → conversation.messages[] with
 *             entity_type, entity.user_id (number), created_at_ts
 * Bug B3 was reading m.user_id / m.created_at, which don't exist on either.
 *
 * `findConversation` is read-only: it scans the inbox and never creates a thread
 * (bug B4). Only the send step may open one, inside guard.run.
 */
import { vinted, messagingApi } from "./vinted-client.js";
import { getMe } from "./items.js";

const MAX_TEXT = 4000;
const FIND_PAGES = 3;
export const CONV_MAP_KEY = "conversationMap";

const KIND_BY_ENTITY = {
  message: "text",
  offer_message: "offer",
  offer_request_message: "offer",
  status_message: "system",
  action_message: "system",
};
const KIND_BY_MESSAGE_TYPE = {
  legacy_reply: "text",
  legacy_offer: "offer",
  legacy_offer_request: "offer",
  legacy_status: "system",
  legacy_action: "system",
};

const loggedUnknown = new Set();
function logUnknownOnce(type) {
  if (loggedUnknown.has(type)) return;
  loggedUnknown.add(type);
  console.warn(`[Haggle] unknown message type "${type}": document it in docs/vinted-api.md §4.2`);
}

const idStr = (v) => (v == null || v === "" ? null : String(v));

function money(v) {
  if (v == null) return { amount: null, currency: null };
  if (typeof v === "object") {
    const n = Number(v.amount);
    return { amount: Number.isFinite(n) ? n : null, currency: v.currency_code || null };
  }
  const n = Number(v);
  return { amount: Number.isFinite(n) ? n : null, currency: null };
}

function offerOf(entity) {
  const p = money(entity?.price);
  if (p.amount == null) return null;
  const o = money(entity?.original_price);
  const out = {
    price: p.amount,
    currency: p.currency || entity?.currency || o.currency || "GBP",
    originalPrice: o.amount,
  };
  // H1-05: buyer offer requests carry an id and a status (10 pending, 20 accepted, 30 declined).
  if (entity?.offer_request_id != null) out.offerRequestId = String(entity.offer_request_id);
  if (Number.isInteger(entity?.status)) out.status = entity.status;
  if (typeof entity?.current === "boolean") out.current = entity.current;
  return out;
}

function textOf(kind, entity) {
  const body = typeof entity?.body === "string" ? entity.body.trim() : "";
  if (body) return body.slice(0, MAX_TEXT);
  if (kind === "text" && Array.isArray(entity?.photos) && entity.photos.length) return "[photo]";
  if (kind === "system") return String(entity?.title || entity?.subtitle || "").slice(0, MAX_TEXT);
  return "";
}

/**
 * Normalise one raw message (either shape).
 * @param ctx { conversationId, sellerId, buyerId }
 */
export function normaliseMessage(raw, { conversationId, sellerId, buyerId }) {
  const isMain = raw && (raw.message_type != null || (raw.data && raw.data.entity_type != null));
  const entityType = isMain ? raw.data?.entity_type : raw?.entity_type;
  const entity = (isMain ? raw.data?.entity : raw?.entity) || {};
  let kind = KIND_BY_ENTITY[entityType] || (isMain ? KIND_BY_MESSAGE_TYPE[raw.message_type] : undefined);
  if (!kind) {
    logUnknownOnce(isMain ? `${raw?.message_type}/${entityType}` : String(entityType));
    kind = "other";
  }

  const senderId = isMain ? idStr(raw.sender_id ?? entity.user_id) : idStr(entity.user_id);
  let role = "system";
  if (kind !== "system" && kind !== "other" && senderId) {
    if (sellerId && senderId === String(sellerId)) role = "seller";
    else if (buyerId && senderId === String(buyerId)) role = "buyer";
  }

  const msg = {
    id: idStr(isMain ? raw.id : entity.id),
    conversationId: String(conversationId),
    senderId,
    role,
    kind,
    text: textOf(kind, entity),
    createdAt: String((isMain ? raw.created_at || raw.data?.created_at_ts : raw?.created_at_ts) || ""),
  };
  if (kind === "offer") msg.offer = offerOf(entity);
  return msg;
}

/** Normalise a main-API conversation response. */
export function normaliseConversation(res, { sellerId }) {
  const buyer = res?.opposite_users?.[0]?.data || null;
  const buyerId = idStr(buyer?.id);
  const ctx = { conversationId: String(res.id), sellerId, buyerId };
  const items = res?.data?.items || [];
  return {
    id: String(res.id),
    transactionId: idStr(res?.data?.transaction_id),
    buyerId,
    buyerLogin: buyer?.login_name ?? null,
    itemIds: items.map((i) => String(i.inventory_item_id)),
    allowReply: res?.allow_reply !== false,
    messages: (res?.messages || []).map((m) => normaliseMessage(m, ctx)),
  };
}

/** Normalise a legacy core /api/v2/conversations/{id} response. */
export function normaliseLegacyConversation(res, { sellerId }) {
  const c = res?.conversation || res || {};
  const buyerId = idStr(c.opposite_user?.id);
  const ctx = { conversationId: String(c.id), sellerId, buyerId };
  const t = c.transaction || null;
  return {
    id: String(c.id),
    transactionId: idStr(t?.id),
    buyerId,
    buyerLogin: c.opposite_user?.login ?? null,
    itemIds: (t?.item_ids || (t?.item_id != null ? [t.item_id] : [])).map(String),
    allowReply: true,
    messages: (c.messages || []).map((m) => normaliseMessage(m, ctx)),
  };
}

const human = (m) => m.role === "buyer" || m.role === "seller";

/** The last message from the buyer or the seller (skips system/other). */
export function lastHumanMessage(msgs) {
  for (let i = (msgs || []).length - 1; i >= 0; i--) if (human(msgs[i])) return msgs[i];
  return null;
}

/**
 * The live, undecided offer in a thread (H1-05), or null:
 * { direction: "buyer"|"seller", price, offerRequestId?, messageId }.
 * The newest offer message marked current wins; a decided buyer offer (status ≠ 10) is not open.
 */
export function currentOpenOffer(msgs) {
  for (let i = (msgs || []).length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.kind !== "offer" || !m.offer || m.offer.current === false) continue;
    if (m.role === "buyer") {
      if (m.offer.status != null && m.offer.status !== 10) return null;
      return { direction: "buyer", price: m.offer.price, offerRequestId: m.offer.offerRequestId || null, messageId: m.id };
    }
    if (m.role === "seller") return { direction: "seller", price: m.offer.price, messageId: m.id };
  }
  return null;
}

/** "buyer" | "seller" | null: who sent the last human message. */
export function whoSpokeLast(msgs) {
  return lastHumanMessage(msgs)?.role ?? null;
}

/**
 * Fetch and normalise a conversation. UUIDs use the main API unless the
 * messaging flag is "legacy"; numeric ids always use the legacy endpoint
 * (which also accepts UUIDs).
 */
export async function getConversation(id, { api } = {}) {
  const me = await getMe();
  const useMain = !/^\d+$/.test(String(id)) && (api || (await messagingApi())) === "main";
  if (useMain) return normaliseConversation(await vinted.conversation(id), { sellerId: me.id });
  return normaliseLegacyConversation(await vinted.conversationV2(id), { sellerId: me.id });
}

/**
 * Read-only: the existing conversation with `buyerId` about `itemId`, or null.
 * Scans up to 3 inbox pages; caches hits in `conversationMap`.
 */
export async function findConversation({ itemId, buyerId }) {
  const key = `${itemId}:${buyerId}`;
  const map = (await chrome.storage.local.get(CONV_MAP_KEY))[CONV_MAP_KEY] || {};
  if (map[key]) return map[key].conversationId;

  let cursor;
  for (let page = 0; page < FIND_PAGES; page++) {
    const res = await vinted.inbox({ nextCursor: cursor });
    for (const c of res?.conversations || []) {
      const opp = c.opposite_users?.[0]?.data?.id;
      const items = c.data?.inventory_items || [];
      if (String(opp) === String(buyerId) && items.some((i) => String(i.id) === String(itemId))) {
        const fresh = (await chrome.storage.local.get(CONV_MAP_KEY))[CONV_MAP_KEY] || {};
        fresh[key] = { conversationId: String(c.id), ts: Date.now() };
        await chrome.storage.local.set({ [CONV_MAP_KEY]: fresh });
        return String(c.id);
      }
    }
    cursor = res?.pagination?.next_cursor;
    if (!cursor || res?.pagination?.has_next === false) break;
  }
  return null;
}

/** Remember a conversation created by a guarded openInquiry. */
export async function rememberConversation({ itemId, buyerId }, conversationId) {
  const map = (await chrome.storage.local.get(CONV_MAP_KEY))[CONV_MAP_KEY] || {};
  map[`${itemId}:${buyerId}`] = { conversationId: String(conversationId), ts: Date.now() };
  await chrome.storage.local.set({ [CONV_MAP_KEY]: map });
}

/** Messages in the v1 backend's `previous_messages` shape (until H0-05). */
export function toPreviousMessages(msgs) {
  return (msgs || []).filter(human).filter((m) => m.text).map((m) => ({ role: m.role, text: m.text, sent_at: m.createdAt || null }));
}

/** Test hook. */
export function _resetUnknownLog() {
  loggedUnknown.clear();
}
