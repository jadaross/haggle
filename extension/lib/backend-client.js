/**
 * backend-client.js — the Haggle backend's v2 API (H0-05). Never talks to Vinted.
 */
export const BACKEND_BASE = "https://haggle-api.onrender.com";

export class BackendError extends Error {
  constructor(status, code, detail) {
    super(detail || code || `backend ${status}`);
    this.name = "BackendError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
  /** Worth retrying later (server/network trouble), as opposed to a refusal. */
  get retryable() {
    return this.status === 0 || this.status >= 500 || this.code === "generation_failed";
  }
}

async function call(path, { apiKey, method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(BACKEND_BASE + path, {
      method,
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey || "" },
      body: body != null ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new BackendError(0, "network", e.message);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data?.detail;
    throw new BackendError(res.status, d?.error || (typeof d === "string" ? d : "unknown_error"), d?.detail || null);
  }
  return data;
}

/**
 * POST /v2/leads/draft → { message_text, intended_discount_pct, reasoning, prompt_version, model }.
 * Idempotent on leadId. Errors: 401 invalid_api_key, 429 rate limit,
 * 422 floor_violation | content_violation, 502 generation_failed.
 */
export function draftLead({ apiKey, leadId, item, buyer, messages = null, seller, variant = null, offerPrice = null, items = null, suggestions = null }) {
  const body = { lead_id: leadId, item, buyer, conversation: messages ? { messages } : null, seller };
  // H1-06 variants: offer_note (needs offer_price), bundle_opener (needs items); suggestions = cross-sell.
  if (variant && variant !== "opener") body.variant = variant;
  if (offerPrice != null) body.offer_price = offerPrice;
  if (items?.length) body.items = items;
  if (suggestions?.length) body.suggestions = suggestions;
  return call("/v2/leads/draft", { apiKey, method: "POST", body });
}

/** POST /v2/conversations/upsert (H1-01) → { upserted }. */
export function upsertConversations({ apiKey, conversations }) {
  return call("/v2/conversations/upsert", { apiKey, method: "POST", body: { conversations } });
}

/** POST /v2/messages/append (H1-01): buyer/seller text and offers only → { received, appended }. */
export function appendMessages({ apiKey, messages, generated_by = undefined, edited = undefined, draft_id = undefined }) {
  // H1-04: a reply Haggle drafted and sent carries generated_by "haggle", edited and the next-action draft_id.
  const extra = generated_by ? { generated_by, edited: !!edited, draft_id: draft_id || null } : {};
  return call("/v2/messages/append", { apiKey, method: "POST", body: { messages, ...extra } });
}

/**
 * POST /v2/conversations/{id}/next-action (H1-02) → { intent, sub_intents, action, reply_text, offer_price,
 * missing_facts, needs_human, human_reason, confidence, reasoning, prompt_version, model, draft_id }.
 */
export function nextAction({ apiKey, conversationId, body }) {
  return call(`/v2/conversations/${encodeURIComponent(conversationId)}/next-action`, { apiKey, method: "POST", body });
}

// ── Item facts (H1-03) ──
const factPath = (itemId, key) => `/v2/items/${encodeURIComponent(itemId)}/facts${key ? `/${encodeURIComponent(key)}` : ""}`;
export const getFacts = ({ apiKey, itemId }) => call(factPath(itemId), { apiKey });
export const putFact = ({ apiKey, itemId, key, answer }) => call(factPath(itemId, key), { apiKey, method: "PUT", body: { answer } });
export const deleteFact = ({ apiKey, itemId, key }) => call(factPath(itemId, key), { apiKey, method: "DELETE" });
export const extractFacts = ({ apiKey, itemId, title, description }) =>
  call(`${factPath(itemId)}/extract`, { apiKey, method: "POST", body: { title: title || "", description } });
export const pendingFacts = ({ apiKey }) => call("/v2/facts/pending", { apiKey });

/** POST /v2/offers/upsert (H1-05) → { upserted }. */
export const upsertOffers = ({ apiKey, offers }) => call("/v2/offers/upsert", { apiKey, method: "POST", body: { offers } });

/** PUT /v2/settings (partial) → SettingsOut. H1-05 mirrors `negotiation` here. */
export const putSettings = ({ apiKey, body }) => call("/v2/settings", { apiKey, method: "PUT", body });
