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
export function draftLead({ apiKey, leadId, item, buyer, messages = null, seller }) {
  return call("/v2/leads/draft", {
    apiKey,
    method: "POST",
    body: { lead_id: leadId, item, buyer, conversation: messages ? { messages } : null, seller },
  });
}

/** POST /v2/conversations/upsert (H1-01) → { upserted }. */
export function upsertConversations({ apiKey, conversations }) {
  return call("/v2/conversations/upsert", { apiKey, method: "POST", body: { conversations } });
}

/** POST /v2/messages/append (H1-01): buyer/seller text and offers only → { received, appended }. */
export function appendMessages({ apiKey, messages }) {
  return call("/v2/messages/append", { apiKey, method: "POST", body: { messages } });
}
