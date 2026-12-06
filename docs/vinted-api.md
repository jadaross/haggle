# Vinted web API reference (UK), mapped to Haggle

*Reverse-engineered 5 December 2026 from the `www.vinted.co.uk` Next.js bundles (119 chunks across 6 pages) and a live logged-in session. Vinted can change any of this without notice. Re-run [§11](#11-how-this-was-produced) after a breaking deploy.*

**Evidence key:** ✅ = seen live (the page called it, or I called it read-only) and returned 2xx. 📦 = found in shipped JS only, not exercised. **No write endpoint was called by me.** All POST/PUT/DELETE bodies come from bundle source.

---

## 0. Which pages were analysed and why

Haggle touches Vinted at five points. Each was traced to the page whose code owns it:

| Haggle step (code) | Vinted page analysed | What it gave us |
|---|---|---|
| Poll favourites (`fetchNotifications`) | `/member/notifications` | Same gateway endpoints as the inbox; no favourite-specific API |
| Item details (`fetchItem`) | `/items/{id}` (as seller) + `/items/{id}/edit` | No client-side item fetch: both pages are server-rendered. Found **wardrobe API** + **JSON-LD** as sources (§5) |
| Buyer profile (`fetchUser`) | `/member/{buyerId}` | `users/{id}` still works; `user_feedbacks/summary` (§6) |
| Seller context | `/member/{me}` (wardrobe) | `wardrobe/{me}/items`: structured item data incl. `favourite_count` (§5.1) |
| Start chat + send (`startConversation`, `sendMessage`) | `/inbox/{uuid}` | New `messaging/main/*` API (§4) |
| Follow-up history (`getConversationMessages`) | `/inbox/{uuid}` | `messaging/main/conversations/{uuid}` + legacy v2 (§4) |

Not analysed (not on Haggle's path): catalogue/search, checkout, upload of *new* items, settings, wallet. The edit page did pull in most of the item-upload API anyway (§8).

---

## 1. What this means for Haggle: ranked actions

| # | Finding | Haggle impact | Suggested change |
|---|---|---|---|
| 1 | **Item data for your own items:** `GET core…/api/v2/wardrobe/{myUserId}/items?per_page=96` ✅ returns `title, price{amount,currency_code}, brand, size, status, photos[], favourite_count, view_count, is_reserved, url` | Fixes the "no item API" gap for exactly the items Haggle cares about: the seller's own | Make this `fetchItem`'s **first** source. Cache the wardrobe per poll and look items up by id. |
| 2 | **Item description:** every `/items/{id}` HTML page contains a schema.org `<script type="application/ld+json">` **Product** block ✅ with `name, description, image, brand, offers, category, color` | Wardrobe has no `description`; JSON-LD does, and it's a public SEO contract, so far more stable than walking RSC chunks | Replace `extractItemFromRSC` with a JSON-LD parse; keep RSC as the last resort |
| 3 | **CSRF is a bundle constant** `75f6c9fa-dc8e-4e52-a000-e09dd4084b3e` (§2) | The main-world trap only works once the page has made a request | Use the constant, with the trap value as an override when present |
| 4 | **Messaging moved to `api.vinted.co.uk/messaging/main/*`** (§4) | `POST /api/v2/conversations` + `/replies` with `{reply:{body}}` is the *old* shape. It still works for reads; writes not verified. | Port `startConversation` → `POST /messaging/main/inquiries`, `sendMessage` → `POST /messaging/main/conversations/{uuid}/replies` `{content}` |
| 5 | **Real offers via API:** `POST core…/transactions/{tid}/offers {offer:{price,currency}}` (§7) | Haggle sends *text* about price. It could attach a real one-tap offer the buyer can accept. | Optional feature: after the message, send an offer at the negotiated price (≥ floor) |
| 6 | **Buyer trust signal:** `GET core…/user_feedbacks/summary?user_id=` ✅ | Cleaner than parsing the 70-field `users/{id}` | Add to the buyer payload sent to the backend |
| 7 | **Bundle discounts:** `GET/PUT gw…/messaging/bundles/discounts/settings` ✅ → `{enabled, tiers:[{discount_value, min_items}]}` | Claude could mention the seller's real bundle deal | Include in the prompt context |
| 8 | **SSE push:** `GET gw…/messaging/real-time/subscribe` | Real-time replies instead of 10-min polling | Future: only usable while a tab is open |
| 9 | Remove dead fallbacks in `lib/vinted-api.js` | `www…/api/v2/notifications`, `…/inbox-notifications/v1/inbox-notifications`, `api.vinted.co.uk/api/v2/*`, and `/items/{id}`, `/details`, `/info` aren't in any bundle | Delete them to cut wasted calls (DataDome pays attention to 404 bursts) |

---

## 2. How every call is authenticated

The web app uses one axios wrapper (module `618625`). Interceptors (module `243219`) add these headers on **every** host:

| Header | Value | Source |
|---|---|---|
| `X-CSRF-Token` | `75f6c9fa-dc8e-4e52-a000-e09dd4084b3e` | Literal in bundle (`0r4ipgx9-elzq.js`). Same in all 6 pages. Probably rotates on deploy. |
| `X-Anon-Id` | `anon_id` cookie (JS-readable) | `document.cookie` |
| `Locale` | `<meta name="iso-locale">` or `<html lang>` (e.g. `en-GB`) | DOM |
| `Accept` | `application/json, text/plain, */*, image/webp` | interceptor |
| `Platform` / `X-Next-App` | `web` / `marketplace-web` | gateway clients only |
| `X-Upload-Form` | `true` | `POST /item_upload/items` only |

- **Auth is cookies only.** Use `credentials: "include"`; there's no Bearer token on the web. (`lib/session.js` reads `access_token_web` only to check expiry, which is fine.)
- **Refresh:** on `401`, the SPA calls `POST https://www.vinted.co.uk/web/api/auth/refresh` and retries once.
- **Envelopes:** core responses are `{ code: 0, … }`, and a non-zero `code` is an error even on HTTP 200 (`10` InvalidUser, `102` IpBlocked, `104` Content not found, `115` UserVerificationRequired, `128/129` business conversion, plus 2FA/SCA/phone/email-verification codes that make the SPA redirect). Gateway responses are raw JSON, and errors look like `{code:"INVALID_FEATURE", message}`.
- **Hosts:** `core.vinted.co.uk/api/v2` ✅ (and `www…/api/v2` proxies to it ✅). `api.vinted.co.uk/<svc>` ✅. `api.edge.vinted.co.uk/<svc>` ✅ (VAS eligibility). `api.vinted.co.uk/api/v2/*` does **not** exist. `core…/items/{id}/*` is CORS-blocked from www.
- **Anti-bot:** DataDome (`dd.vinted.lt/js`, rotating `www…/<long-token>` POSTs). Calls must run **inside a real tab** to carry the `datadome` cookie. Haggle's `executeScript` approach is correct.

---

## 3. Calling the API from inside the browser

Paste this into DevTools on any `www.vinted.co.uk` page, or inject it via `chrome.scripting.executeScript`:

```js
const VINTED = (() => {
  const CSRF = document.documentElement.dataset.haggleCsrf || "75f6c9fa-dc8e-4e52-a000-e09dd4084b3e";
  const HOST = {
    core: "https://core.vinted.co.uk/api/v2",
    gw:   "https://api.vinted.co.uk",
    edge: "https://api.edge.vinted.co.uk",
    web:  "https://www.vinted.co.uk/web/api",
  };
  const cookie = (n) => decodeURIComponent((document.cookie.match(new RegExp(`(?:^|; )${n}=([^;]*)`)) || [])[1] || "");
  const locale = () => document.querySelector('meta[name="iso-locale"]')?.content || document.documentElement.lang || "en-GB";

  async function call(host, method, path, { params, body, headers: extra } = {}) {
    const url = new URL(HOST[host] + path);
    if (params) for (const [k, v] of Object.entries(params))
      [].concat(v).forEach((x) => x != null && url.searchParams.append(k, x));
    const headers = {
      "X-CSRF-Token": CSRF, "X-Anon-Id": cookie("anon_id"), "Locale": locale(),
      "Accept": "application/json, text/plain, */*",
      ...(host !== "core" ? { Platform: "web", "X-Next-App": "marketplace-web" } : {}),
      ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...extra,
    };
    const init = { method, headers, credentials: "include",
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined };
    let res = await fetch(url, init);
    if (res.status === 401) {                       // mirror SPA refresh-and-retry
      await fetch(HOST.web + "/auth/refresh", { method: "POST", headers, credentials: "include" });
      res = await fetch(url, init);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || (json && typeof json.code === "number" && json.code !== 0))
      throw Object.assign(new Error(json?.message || res.statusText), { status: res.status, json });
    return json;
  }
  const api = {};
  for (const h of Object.keys(HOST)) api[h] = (m, p, o) => call(h, m, p, o);
  return api;
})();

// Haggle's whole read path in four calls:
const me    = (await VINTED.core("GET", "/users/current")).user;
const favs  = (await VINTED.gw("GET", "/inbox-notifications/v1/notifications", { params: { page: 1, per_page: 20 } }))
                .notifications.filter((n) => n.entry_type === 20);
const items = (await VINTED.core("GET", `/wardrobe/${me.id}/items`, { params: { per_page: 96 } })).items;
const buyer = (await VINTED.core("GET", `/users/${/* user_id from fav link */ 0}`)).user;
```

---

## 4. Messaging (gateway `api.vinted.co.uk`)

### 4.1 `GET /messaging/main/inbox` ✅
Params: `next_cursor`, `next_cursor_temp` (both from the previous page's `pagination`/`pagination_temp`), `filter` (omit = all, or `orders_todo`), `conversation_ids` (repeatable; refreshes specific rows), `per_page` ✅. Optional header `Force-Feature-Flag: fetch_inbox_from_search_v2`. After a send, the SPA puts the reply's `read_after_write_token` into the `Read-After-Write-Token` header on the next inbox fetch.

```
{ conversations: [{ id, conversation_type, created_at, is_deletable, is_unread_by_current_user, labels[],
    data:{inventory_items}, last_message:{id,conversation_id,created_at,message_type,sender_id,data},
    opposite_users:[{type:"member",data}], statuses:[{type,status_text,style,exposures}],
    nudges:[{type,nudge_text,exposures}] }],
  available_filters:[{type,label}], current_filters, current_sort:"recency",
  pagination:{has_next,has_prev,next_cursor}, pagination_temp:{…} }
```

**Verified 5 Dec 2026 (H0-02, read-only):** `last_message` in the inbox is **not** the full message. It is `{id, conversation_id, created_at, message_type: "legacy_last_message", sender_id, data:{content, is_message_content_hidden, is_thread_event}}`, where `content` is display text (e.g. an offer shows as text). `sender_id` is a **string**. `data.inventory_items[]` is `{id, title, photos}`. `opposite_users[].data` is `{id, login_name, photo, last_logged_in_at, is_on_holiday, is_hated}`. Sold threads carry `statuses:[{type:"status_sold"}]`. A top-level `is_served_from_search` flag also appears. Default page size was 20.

### 4.2 `GET /messaging/main/conversations/{uuid}` ✅
```
{ id, conversation_type, core_id_deprecated, created_at, allow_reply, is_deletable, is_seen,
  is_peeking, peeking_as_side, is_unread_by_current_user, localization,
  data:{ id, transaction_id, current_user_side, is_seller_business, can_buyer_add_more_items,
         items:[{inquiry_item_id, inventory_item_id, is_deleted, title, photos}],
         inquiry_value, service_fee, total_price, seller_bundle_discounts{enabled,discounts[]},
         show_suggested_messages_for_seller },
  opposite_users:[{type:"member", data:{id, login_name, photo, location_description,
                                         last_logged_in_at, is_on_holiday, is_hated}}],
  messages:[{id, conversation_id, created_at, sender_id,
             message_type:"legacy_reply"|"legacy_offer"|…, data:{entity_type, entity, created_at_ts}}],
  pagination:{has_next, has_prev} }
```
`data.transaction_id` → offers (§7). For Haggle's "did the seller speak last" check, compare `messages[-1].sender_id` with the buyer id.

**Verified 5 Dec 2026 (H0-02, read-only, 6 threads):**
- Messages are oldest first. `id` and `sender_id` are **strings**, `entity.user_id` is a **number**, and they agree. `data.created_at_ts` is an ISO string.
- `data.transaction_id` is a **string**. Threads for completed orders have `data: {escrow_order_id, order_id}` instead, with no transaction.
- `message_type` / `data.entity_type` pairs seen:

| `message_type` | `entity_type` | `entity` keys | Meaning |
|---|---|---|---|
| `legacy_reply` | `message` | `body, id, is_hidden, photos, safety_flag, sent_via_mobile, user_id` | text (photos-only has empty `body`) |
| `legacy_offer` | `offer_message` | `price{amount,currency_code}, original_price, currency, current, price_fixed, price_label, original_price_label, user_id` | seller offer (`current` = the live one) |
| `legacy_offer_request` | `offer_request_message` | `offer_request_id, transaction_id, price{amount,currency_code}, original_price, status, status_title, current, price_fixed, title, body, user_id` | **buyer offer**. `status` is numeric: `20` Accepted, `30` Declined (pending assumed `10`, not yet seen) |
| `legacy_status` | `status_message` | `title, template, interpolation_values` | system event (`data.event_type` e.g. `success`) |
| `legacy_action` | `action_message` | `actions, title, subtitle, template, …` | system prompt (e.g. shipping label) |

`pagination` was `{has_next:false, has_prev:false}` on every thread seen; message paging params are still unknown.

### 4.3 `POST /messaging/main/inquiries` 📦: open a conversation
`{ "item_ids": ["<itemId>"], "receiver_id": "<buyerId>" }` (both **strings**: the SPA passes the URL params through unchanged; numbers get `400 INVALID_INPUT`, seen live 6 Dec) → `{ conversation_id, transaction_id }`

### 4.4 `POST /messaging/main/conversations/{uuid}/replies` 📦: send
`{ "content": "…", "photo_temp_uuids": [], "is_personal_data_sharing_check_skipped": false }` → `{ id, …, read_after_write_token? }`. If the server flags personal-data sharing, it errors, and the SPA asks the user and resends with `true`. Photos: `POST gw…/images/v1/images` (multipart `stream`, `photo_type`) first.

### 4.5 Other messaging
| | Method | Path | Body / notes |
|---|---|---|---|
| 📦 | `POST` | `/messaging/main/conversations/{uuid}/mark_as_read` | none |
| 📦 | `POST` | `/messaging/main/conversations/{uuid}/typing` | none; throttled to once per 2 s |
| 📦 | `PUT` | `/messaging/main/conversations/{uuid}/translation` | `{translate: bool}` |
| 📦 | `DELETE` | `/messaging/main/conversations/{uuid}` | |
| 📦 | `DELETE` | `/messaging/main/conversations/{uuid}/replies/{msgId}` | unsend |
| ✅ | `GET` | `/messaging/main/users/unread_count` | `{unread_count}` |
| 📦 | `POST` | `/messaging/bundles/items` | `{user_id:"…", page, per_page:20, item_ids?}` |
| ✅ | `GET` | `/messaging/bundles/discounts/settings` | `{enabled, tiers:[{discount_value, min_items}]}` |
| 📦 | `PUT` | `/messaging/bundles/discounts/settings` | same shape |
| 📦 | `GET` | `/messaging/real-time/subscribe` | **SSE**. Headers `Platform`, `X-Next-App`, `X-Anon-Id`, `Locale`. 12 s heartbeat. |

**Legacy (what Haggle uses today):** `GET core…/api/v2/conversations/{uuid|numeric}` ✅ → `{conversation:{messages[] (entity_type "message"|"offer_message"), transaction{id,status,offer_price,item_id,item_ids,available_actions,…}, opposite_user, …}}`. It still works and accepts the new UUIDs.

---

## 5. Items: closing Haggle's biggest gap

No client-side endpoint returns a single item. The item page and the edit page are both fully server-rendered: the only item-page XHR is `info_banners/item`. The `item-details/plugins/{id}/{feature}` and `items/{id}/more` calls exist, but they only *refresh* server-rendered plugins and need internal `feature` / `content_source` values (`400 INVALID_FEATURE` / `104 Content not found` with the obvious values). Two good sources instead:

### 5.1 `GET core…/api/v2/wardrobe/{userId}/items` ✅ (your own items, structured)
Params from source: `page` (1-based), `per_page`, `order` (omit = relevance), `cond`, `catalog_ids` (comma list), `selected_item_id`.
```
{ items:[{ id, title, user_id, price:{amount:"4.0", currency_code:"GBP"}, currency,
           brand:"Elite Eleven", size:"S", status:"Good", photos[], url, path,
           favourite_count, view_count, is_reserved, is_closed, is_hidden, is_draft,
           can_edit, can_push_up, promoted, push_up, service_fee, total_item_price, item_box, … }],
  pagination:{current_page, total_pages, total_entries, per_page} }
```
One call with `per_page=96` covered all 35 items. **Re-verified 5 Dec 2026 (H0-02):** `price.amount` is a string, `brand` and `size` are plain strings, `status` is the condition text ("New with tags", "Very good", "Good", "Satisfactory", …), and photos carry `url` and `full_size_url`. Pagination includes `time`. **Not included: `description`, category, colour.** Works for other users' wardrobes too (it's the profile closet).

### 5.2 JSON-LD in the item HTML ✅ (any item, includes description)
```js
const html = await (await fetch(`/items/${id}`, { credentials: "include" })).text();
const ld = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
  .map((m) => JSON.parse(m[1])).find((j) => j["@type"] === "Product");
// ld: { name, description, image, brand, offers{price, priceCurrency, …}, category, color }
```
**Re-verified 5 Dec 2026:** `image` is a single string (not an array), `brand` is `{@type, name}`, `offers` is `{@type, url, priceCurrency, price (number), availability, itemCondition}`, and `category` and `color` are strings. The page is ~1.6 MB. Fetch it only when a description is actually needed. `fetch('/items/{id}', {headers:{RSC:'1'}})` returns the raw RSC flight stream (`text/x-component`, ~1.4 MB, includes `"description"`), but there's no size win.

### 5.3 Seller-side item writes 📦 (from the edit page bundle)
| Method | Path | Body |
|---|---|---|
| `PUT` | `core…/item_upload/items/{id}` | `{ item:{…full item form object…}, push_up:bool, parcel, upload_session_id }`. This is how a **price drop** is done, and it triggers Vinted's own "price drop on a favourited item" notification (`entry_type 50`) to every favouriter. |
| `PUT` | `core…/items/{id}/is_hidden` | `{ is_hidden: bool }` |
| `POST` | `core…/items/{id}/delete` | none |
| `PUT` | `core…/transactions/{tid}/reservation` | `{ reserved: bool }` |
| (XHR) | `gw…/upload-form-suggestions/item_price_suggestions` ✅ | price guidance on the edit form (method and params not captured; not in a parsed chunk) |
| (XHR) | `gw…/upload-form-suggestions/item_upload/items/similar_sold_items` ✅ | comparable sold items, a possible pricing signal for the floor |

---

## 6. Users / buyers (core)

| | Method | Path | Notes |
|---|---|---|---|
| ✅ | `GET` | `/users/current` | `{user}`, your own id etc. |
| ✅ | `GET` | `/users/{id}` | ~70 fields incl. `login, feedback_reputation, feedback_count, positive_feedback_count, item_count, city, last_loged_on_ts` (sic) |
| ✅ | `GET` | `/user_feedbacks/summary?user_id={id}` | `{user_feedback_summary:{feedback_rating, feedback_count, user_feedback_count, user_feedback_rating, system_feedback_count, system_feedback_rating, feedback_reputation}}`. **`user_feedback_summary` is `null`** for buyers with no feedback (verified 5 Dec 2026). |
| ✅ | `GET` | `/user_feedbacks?user_id=&page=&per_page=20&by=` | feedback list |
| 📦 | `POST` | `/followed_users/toggle` | follow/unfollow |
| 📦 | `POST`/`DELETE` | `/users/{me}/user_hates` | `{hated_user_id}`: block / unblock |
| ✅ | `GET` | `gw…/seller_insights/api/v1/seller_badges[/achieved]` | seller badges |

---

## 7. Offers and transactions (core `/api/v2`)

| | Method | Path | Body |
|---|---|---|---|
| ✅ | `GET` | `/transactions/{tid}` | `{transaction}`: `available_actions, buyer, buyer_id, id, item_id, item_title, items_count, offer{id, price, currency, buyer_id, seller_id, is_system, …}, offer_id, order, seller, seller_id, shipment, status (number), status_title, user_side, user_msg_thread_id, …`. No reservation field (verified 5 Dec 2026). |
| ✅ | `GET` | `/transactions/{tid}/offers/seller_options` | seller price suggestions and fee thresholds |
| 📦 | `POST` | `/transactions/{tid}/offers` | `{ "offer": { "price": "4.00", "currency": "GBP" } }`: **seller sends offer** |
| 📦 | `POST` | `/transactions/{tid}/offer_requests` | `{ "offer_request": { "price", "currency" } }`: buyer side |
| 📦 | `PUT` | `/transactions/{tid}/offer_requests/{oid}/accept` · `/reject` | |
| 📦 | `POST` | `/offers/request_options` | `{price:{amount,currency_code}, item_ids, seller_id}` |
| ✅ | `GET` | `/transactions/{tid}/pre_reservation` | |
| 📦 | `PUT` | `/transactions/{tid}/reservation` | `{reserved}` |
| 📦 | `PUT` | `/transactions/{tid}/shipment/mark_as_shipped` · `/complete` | |

Getting a `tid` for a favouriter: `POST /messaging/main/inquiries` returns `transaction_id` directly; otherwise read `data.transaction_id` from the conversation.

---

## 8. Notifications (gateway) ✅

`GET /inbox-notifications/v1/notifications?page=&per_page=` → `{code, notifications:[{id, entry_type, subject_id, user_id, body, link, photo, photo_type, small_photo_url, is_read, updated_at}], pagination}`. Favourites are `entry_type 20`. See the quirks below for the `link` format. Re-verified 5 Dec 2026 (H0-02): with `per_page=50` all 13 current favourites came back on page 1 (`total_pages: 1`), every link used the new `/items/{id}/want_it/new?offering_id=` format, `subject_id` matched the link's item id, and `user_id` was always the seller. `GET …/notifications/unread_count` → `{count}`.

No "who favourited this item" or "offer all favouriters" endpoint exists in any analysed bundle (122 chunks searched; `/member/items/favourite_list` is *your own* favourites). Notifications are the only source of favouriter identities. The wardrobe's `favourite_count` gives the total per item (counts only).

**Notification quirks (verified 5 Dec 2026):**
- **Filtered after pagination.** `pagination.total_entries` (e.g. 47) counts every entry, but each page only returns displayable ones. `per_page=20` gave 3 + 5 + 4 across pages 1–3, while `per_page=50` gave all 12 at once. Always page until an empty page comes back.
- **Retention is short.** Vinted keeps notifications for about 7 days (Help 433). On 5 Dec only favourites from 29 Nov onwards were present, while the wardrobe showed ~190 total favourites across 15 items. Older favouriters can't be recovered through any web endpoint.
- **New link format:** `link = "/items/{itemId}/want_it/new?offering_id={buyerId}"`, where `offering_id` is the **favouriter's user id**. `subject_id` is the item id, and `user_id` is **you** (the seller). The path is a mobile-app route and 404s on the web. The older `vintedfr://messaging?item_id=&user_id=` format may still appear for some entries.

---

## 8b. Orders, bumps and offer bounds (added in the revamp research pass)

| | Method | Path | Notes |
|---|---|---|---|
| ✅ | `GET` | `gw /escrow-orders/api/v2/current-user/escrow-orders?page=&per_page=&type=sold\|purchased&status=` | `{my_orders:[{conversation_id, date, escrow_order_id, escrow_order_uuid, kind, photo_url, price{amount,currency_code}, status, title, transaction_id (number), transaction_user_status}], pagination, order_details_enabled}`. `status` is human-readable text, e.g. "Shipping label sent to seller." The `/my_orders?order_type=sold` page is server-rendered; this is its pagination call. |
| ✅ | `GET` | `gw /vas/bumps/bumpable_items?page=&per_page=` | `{items:[{id, item_box, photo, price}], page_info:{has_more}}` |
| ✅ | `GET` | `gw /vas/promoted_closets/pricing` | `{promoted_closet_pricing}` |
| ✅ | `GET` | `core /transactions/{tid}/offers/seller_options` | `{code, seller_offer_options:{min_price{amount,currency_code}, max_price{amount,currency_code}, fees_reduction_threshold (null)}}`: the allowed range for a seller offer (verified 5 Dec 2026) |

## 9. Other endpoints seen live (not Haggle-critical)

`gw /ledger/wallet/balance` (not on core) · `gw /shipping-estimation/external/shipping_address` · `gw /content-detection-tools/api/v1/phishing/educations/*/status` · `gw /checkout/purchases/check_availability` · `gw /vas/bumps/minimum_price`, `/vas/bumps/bump_again_suggestion`, `/vas/entry_points` · `edge /vas/eligibility/{criteria,listing-form}` · `core /closet/seller_filters`, `/banners`, `/info_banners/{item,edit_item,user_profile,current_user_profile,message_reply}` · `core /item_upload/{catalogs,brands,colors,attributes,banners,suggestions/*}` · `gw /seller-listing-tools/photo_visibility` · `gw /tracking-events/batch`, `gw /j3r4zw/v1/{config,consume}` (obfuscated config/flags).

Telemetry and anti-bot (ignore): `metrics-ingress-web.svc.vinted.com`, `dd.vinted.lt`, `k7v3q2.vinted.com`, `fdde0be2.svc.vinted.com`, `www…/<long-token>`.

---

## 10. Full endpoint catalogue (304 method+path pairs)

Taken from every `client.get|post|put|patch|delete("<path>")` call site across the 119 chunks. The host comes from the client instance each call uses (Turbopack module ids: `786830` = core, `237011`/`108576` = gateway, `{type: Edge}` = edge, `317073` = auth). `{id}` replaces template variables. ✅ = seen live.

### Gateway: `https://api.vinted.co.uk`

<details><summary><b>checkout</b> (4)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/checkout/purchases/build` |
| ✅ | `POST` | `/checkout/purchases/check_availability` |
|  | `PUT` | `/checkout/purchases/{id}/checkout` |
|  | `POST` | `/checkout/purchases/{id}/payment` |

</details>

<details><summary><b>content-detection-tools</b> (4)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/content-detection-tools/api/v1/phishing/educations/first-time-lister/disable` |
| ✅ | `GET` | `/content-detection-tools/api/v1/phishing/educations/first-time-lister/status` |
|  | `POST` | `/content-detection-tools/api/v1/phishing/educations/safety-passive-reminder/{id}/disable` |
| ✅ | `GET` | `/content-detection-tools/api/v1/phishing/educations/safety-passive-reminder/{id}/status` |

</details>

<details><summary><b>crm-event-processor</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/crm-event-processor/v1/braze_jwt` |
|  | `PUT` | `/crm-event-processor/v1/consent_preferences` |
|  | `GET` | `/crm-event-processor/v1/event_payload` |

</details>

<details><summary><b>escrow-order-fulfilment</b> (18)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/actions` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/delayed_refund_request` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/rts_refund_request` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/shipment` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/shipment/carrier_disruptions` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/shipment/instructions` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/shipment/order` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/escrow_orders/{id}/shipment_journey` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/shipments/{id}/cancellation_reasons` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/shipments/{id}/carrier_change_request` |
|  | `PATCH` | `/escrow-order-fulfilment/app/v1/shipments/{id}/carrier_change_request` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/shipments/{id}/carrier_change_request` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/shipments/{id}/carrier_change_request/available_rates?exclude_current_rate=true` |
|  | `GET` | `/escrow-order-fulfilment/app/v1/shipments/{id}/packaging_proofs` |
|  | `PUT` | `/escrow-order-fulfilment/app/v1/shipments/{id}/packaging_proofs` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/shipments/{id}/shipment_cancellation` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/shipments/{id}/shipment_cancellation/accept` |
|  | `POST` | `/escrow-order-fulfilment/app/v1/shipments/{id}/shipment_cancellation/decline` |

</details>

<details><summary><b>escrow-order-resolution</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/escrow-order-resolution/escrow-orders/{id}/accept` |
|  | `GET` | `/escrow-order-resolution/escrow-orders/{id}/auto-completion-deadline` |

</details>

<details><summary><b>escrow-orders</b> (4)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/escrow-orders/api/v2/escrow-orders/{id}` |
|  | `GET` | `/escrow-orders/api/v2/escrow-orders/{id}/educations` |
|  | `GET` | `/escrow-orders/api/v2/escrow-orders/{id}/release` |
|  | `POST` | `/escrow-orders/api/v2/read-educations` |

</details>

<details><summary><b>help</b> (6)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/help/machine-help/support-chats/{id}/closure` |
|  | `POST` | `/help/machine-help/support-chats/{id}/escalation` |
|  | `POST` | `/help/machine-help/support-chats/{id}/feedback-confirmation` |
|  | `POST` | `/help/machine-help/support-chats/{id}/reopening` |
|  | `GET` | `/help/self-help/faq_entries` |
|  | `GET` | `/help/self-help/faq_entries/{id}` |

</details>

<details><summary><b>images</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/images/public/api/v2/images` |
|  | `POST` | `/images/v1/images` |

</details>

<details><summary><b>inbox-notifications</b> (2)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/inbox-notifications/v1/notifications` |
| ✅ | `GET` | `/inbox-notifications/v1/notifications/unread_count` |

</details>

<details><summary><b>item-details</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/item-details/more-items/{id}` |
|  | `GET` | `/item-details/plugins/{id}/{id}` |

</details>

<details><summary><b>ledger</b> (1)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/ledger/wallet/balance` |

</details>

<details><summary><b>messaging</b> (14)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/messaging/bundles/discounts/settings` |
|  | `PUT` | `/messaging/bundles/discounts/settings` |
|  | `POST` | `/messaging/bundles/items` |
|  | `DELETE` | `/messaging/main/conversations/{id}` |
| ✅ | `GET` | `/messaging/main/conversations/{id}` |
|  | `POST` | `/messaging/main/conversations/{id}/mark_as_read` |
|  | `DELETE` | `/messaging/main/conversations/{id}/messages/{id}/photos/{id}` |
|  | `POST` | `/messaging/main/conversations/{id}/replies` |
|  | `DELETE` | `/messaging/main/conversations/{id}/replies/{id}` |
|  | `PUT` | `/messaging/main/conversations/{id}/translation` |
|  | `POST` | `/messaging/main/conversations/{id}/typing` |
| ✅ | `GET` | `/messaging/main/inbox` |
|  | `POST` | `/messaging/main/inquiries` |
| ✅ | `GET` | `/messaging/main/users/unread_count` |

</details>

<details><summary><b>payments</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/payments/public/api/identity/education` |

</details>

<details><summary><b>search-bar</b> (8)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/search-bar/query-image` |
|  | `GET` | `/search-bar/v2/suggestions` |
|  | `GET` | `/search-bar/v2/users/{id}/previous_searches` |
|  | `POST` | `/search-bar/v2/users/{id}/previous_searches` |
|  | `GET` | `/search-bar/v2/users/{id}/previous_searches/{id}` |
|  | `PUT` | `/search-bar/v2/users/{id}/previous_searches/{id}` |
|  | `PUT` | `/search-bar/v2/users/{id}/previous_searches/{id}/save` |
|  | `PUT` | `/search-bar/v2/users/{id}/previous_searches/{id}/unsave` |

</details>

<details><summary><b>seller-listing-tools</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/seller-listing-tools/listing_text_generation/eligibility` |
|  | `POST` | `/seller-listing-tools/listing_text_generation/generate` |
|  | `POST` | `/seller-listing-tools/photo_visibility` |

</details>

<details><summary><b>seller_insights</b> (2)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/seller_insights/api/v1/seller_badges` |
| ✅ | `GET` | `/seller_insights/api/v1/seller_badges/achieved` |

</details>

<details><summary><b>shipping-estimation</b> (16)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/shipping-estimation/external/bundles/package_sizes` |
| ✅ | `GET` | `/shipping-estimation/external/catalogs/{id}/package_sizes` |
| ✅ | `POST` | `/shipping-estimation/external/package_sizes/suggestion` |
|  | `GET` | `/shipping-estimation/external/package_sizes/{id}/shipping_rates` |
|  | `POST` | `/shipping-estimation/external/parcels/details` |
|  | `POST` | `/shipping-estimation/external/postal_code` |
| ✅ | `GET` | `/shipping-estimation/external/shipping_address` |
| ✅ | `POST` | `/shipping-estimation/external/shipping_address` |
|  | `POST` | `/shipping-estimation/external/shipping_address/resolve` |
|  | `GET` | `/shipping-estimation/external/shipping_orders/{id}/nearby_pickup_points` |
|  | `GET` | `/shipping-estimation/external/shipping_orders/{id}/nearby_pickup_points?latitude={id}&longitude={id}&rate_root_uuid={id}&country_code={id}` |
|  | `GET` | `/shipping-estimation/external/shipping_orders/{id}/shipping_profile` |
|  | `DELETE` | `/shipping-estimation/external/shipping_phone_number` |
|  | `PUT` | `/shipping-estimation/external/shipping_phone_number` |
|  | `PUT` | `/shipping-estimation/external/shipping_preferences` |
|  | `GET` | `/shipping-estimation/external/shipping_rates/largest_available` |

</details>

<details><summary><b>slots</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/slots/leads` |
|  | `GET` | `/slots/offers` |
|  | `GET` | `/slots/rokt` |

</details>

<details><summary><b>taxpayers</b> (4)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/taxpayers/public/special_verification/deadline` |
|  | `GET` | `/taxpayers/public/special_verification/form` |
|  | `PUT` | `/taxpayers/public/special_verification/form` |
|  | `POST` | `/taxpayers/public/special_verification/form/validate` |

</details>

<details><summary><b>upload-form</b> (5)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/upload-form/banners` |
|  | `GET` | `/upload-form/categories/search` |
|  | `GET` | `/upload-form/feedbacks` |
|  | `PUT` | `/upload-form/feedbacks` |
|  | `GET` | `/upload-form/feedbacks/visibility` |

</details>

<details><summary><b>van</b> (4)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/van/api/v1/campaigns/impression` |
|  | `GET` | `/van/api/v2/multi-offer/{id}` |
|  | `GET` | `/van/multi-offer/{id}` |
|  | `GET` | `/van/native/{id}` |

</details>


### Edge gateway client (`{type: Edge}`): `https://api.edge.vinted.co.uk`, though some `vas/*` calls were seen live on `api.vinted.co.uk`

<details><summary><b>pricing</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/pricing/public/api/v1/items/{id}/services` |
|  | `POST` | `/pricing/public/api/v1/order/services` |

</details>

<details><summary><b>vas-search</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/vas-search/promoted_closets` |

</details>

<details><summary><b>vas</b> (12)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/vas/bumps/bump_again_suggestion` |
|  | `GET` | `/vas/bumps/bumpable_items` |
| ✅ | `GET` | `/vas/bumps/minimum_price` |
|  | `GET` | `/vas/bumps/options` |
|  | `POST` | `/vas/bumps/orders` |
| ✅ | `GET` | `/vas/eligibility/criteria` |
| ✅ | `POST` | `/vas/eligibility/listing-form` |
| ✅ | `GET` | `/vas/entry_points` |
|  | `GET` | `/vas/items/{id}/bumps/stats` |
|  | `POST` | `/vas/promoted_closets/orders` |
|  | `GET` | `/vas/promoted_closets/pricing` |
|  | `GET` | `/vas/users/{id}/promoted_closets/stats` |

</details>


### Core (legacy Rails): `https://core.vinted.co.uk/api/v2`

<details><summary><b>authorization</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/authorization/check/email_verification` |
|  | `GET` | `/authorization/check/phone_verification` |

</details>

<details><summary><b>banners</b> (3)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/banners` |
|  | `POST` | `/banners/{id}/dismissed` |
|  | `PUT` | `/banners/{id}/seen` |

</details>

<details><summary><b>brands</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/brands/toggle_follow` |

</details>

<details><summary><b>business_accounts</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `DELETE` | `/business_accounts/{id}` |
|  | `GET` | `/business_accounts/{id}/terms` |
|  | `POST` | `/business_accounts/{id}/terms` |

</details>

<details><summary><b>business_accounts_dsa</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/business_accounts_dsa` |
|  | `POST` | `/business_accounts_dsa/validate` |

</details>

<details><summary><b>closet</b> (1)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/closet/seller_filters` |

</details>

<details><summary><b>complaints</b> (11)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/complaints` |
|  | `GET` | `/complaints/snad` |
|  | `GET` | `/complaints/{id}` |
|  | `POST` | `/complaints/{id}/contest` |
|  | `POST` | `/complaints/{id}/escalate` |
|  | `POST` | `/complaints/{id}/escalate_for_seller` |
|  | `GET` | `/complaints/{id}/escalation_details` |
|  | `GET` | `/complaints/{id}/estimated_refund_values` |
|  | `GET` | `/complaints/{id}/refund_offer_creation_details` |
|  | `GET` | `/complaints/{id}/refund_offer_id` |
|  | `POST` | `/complaints/{id}/resolve` |

</details>

<details><summary><b>countries</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/countries` |
|  | `GET` | `/countries/{id}/bounds` |
|  | `GET` | `/countries/{id}/languages` |

</details>

<details><summary><b>escrow_orders</b> (6)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/escrow_orders/{id}/canceled-by` |
|  | `GET` | `/escrow_orders/{id}/complaint_info` |
|  | `GET` | `/escrow_orders/{id}/complaint_refund_estimate` |
|  | `GET` | `/escrow_orders/{id}/issue_entry_view` |
|  | `GET` | `/escrow_orders/{id}/seller_compensations` |
|  | `GET` | `/escrow_orders/{id}/shipment` |

</details>

<details><summary><b>faq_entries</b> (4)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/faq_entries/faq_infobox` |
|  | `GET` | `/faq_entries/{id}/complaint_view` |
|  | `GET` | `/faq_entries/{id}/feedback` |
|  | `PATCH` | `/faq_entries/{id}/feedback` |

</details>

<details><summary><b>followed_users</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/followed_users/toggle` |

</details>

<details><summary><b>help_center</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/help_center/recent_transactions` |

</details>

<details><summary><b>info_banners</b> (1)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/info_banners/{id}` |

</details>

<details><summary><b>item_upload</b> (19)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `POST` | `/item_upload/attributes` |
|  | `POST` | `/item_upload/attributes/search` |
| ✅ | `GET` | `/item_upload/banners` |
| ✅ | `GET` | `/item_upload/brands` |
| ✅ | `GET` | `/item_upload/catalogs` |
|  | `GET` | `/item_upload/catalogs/search` |
| ✅ | `GET` | `/item_upload/colors` |
|  | `POST` | `/item_upload/drafts` |
|  | `DELETE` | `/item_upload/drafts/{id}` |
|  | `PUT` | `/item_upload/drafts/{id}` |
|  | `POST` | `/item_upload/drafts/{id}/completion` |
|  | `GET` | `/item_upload/isbn_records` |
|  | `POST` | `/item_upload/items` |
|  | `PUT` | `/item_upload/items/{id}` |
|  | `GET` | `/item_upload/models` |
|  | `GET` | `/item_upload/models_search` |
| ✅ | `POST` | `/item_upload/suggestions/attributes` |
| ✅ | `POST` | `/item_upload/suggestions/categories` |
|  | `GET` | `/item_upload/upload_another_item_tip` |

</details>

<details><summary><b>items</b> (10)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/items/authenticity_modals` |
|  | `GET` | `/items/public_photos` |
|  | `GET` | `/items/show_upload_feedback` |
|  | `GET` | `/items/upload_feedback` |
|  | `PUT` | `/items/upload_feedback` |
|  | `POST` | `/items/{id}/delete` |
|  | `PUT` | `/items/{id}/is_hidden` |
|  | `GET` | `/items/{id}/more` |
|  | `GET` | `/items/{id}/plugins/{id}` |
|  | `DELETE` | `/items/{id}/reservation` |

</details>

<details><summary><b>languages</b> (1)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/languages` |

</details>

<details><summary><b>nationalities</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/nationalities` |

</details>

<details><summary><b>notices</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/notices/feedbacks` |

</details>

<details><summary><b>offers</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/offers/request_options` |

</details>

<details><summary><b>offline_verification</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/offline_verification/criteria/{id}` |
|  | `POST` | `/offline_verification/eligibility` |

</details>

<details><summary><b>packaging_tips</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/packaging_tips/mark_as_shown` |

</details>

<details><summary><b>payments</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/payments/identity/education` |
|  | `GET` | `/payments/identity/educations/bank_statement` |
|  | `GET` | `/payments/identity/educations/photo_tips` |

</details>

<details><summary><b>phone_number</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/phone_number/prefixes` |

</details>

<details><summary><b>photo_tips</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/photo_tips` |

</details>

<details><summary><b>photos</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/photos` |

</details>

<details><summary><b>postal_codes</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/postal_codes/{id}` |

</details>

<details><summary><b>purchases</b> (3)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/purchases/checkout/build` |
|  | `PUT` | `/purchases/{id}/checkout` |
|  | `POST` | `/purchases/{id}/checkout/payment` |

</details>

<details><summary><b>refund_offers</b> (5)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/refund_offers` |
|  | `POST` | `/refund_offers/{id}/accept` |
|  | `POST` | `/refund_offers/{id}/cancel` |
|  | `GET` | `/refund_offers/{id}/estimate` |
|  | `POST` | `/refund_offers/{id}/reject` |

</details>

<details><summary><b>return_label</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/return_label/orders/prepare` |

</details>

<details><summary><b>safety_education</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/safety_education` |
|  | `POST` | `/safety_education` |

</details>

<details><summary><b>secondary_users</b> (5)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/secondary_users/assertions` |
|  | `POST` | `/secondary_users/invitation` |
|  | `POST` | `/secondary_users/invitation/accept` |
|  | `GET` | `/secondary_users/staff` |
|  | `DELETE` | `/secondary_users/staff/{id}` |

</details>

<details><summary><b>shipments</b> (6)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/shipments/{id}/collection_dates` |
|  | `GET` | `/shipments/{id}/label_options` |
|  | `GET` | `/shipments/{id}/label_url` |
|  | `PUT` | `/shipments/{id}/mark_as_delivered` |
|  | `GET` | `/shipments/{id}/nearby_drop_off_points` |
|  | `GET` | `/shipments/{id}/packaging_tips/visibility` |

</details>

<details><summary><b>tracker_attributes</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/tracker_attributes` |

</details>

<details><summary><b>transactions</b> (24)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/transactions/{id}` |
|  | `GET` | `/transactions/{id}/business_account_invoice_instructions` |
|  | `PUT` | `/transactions/{id}/complete` |
|  | `POST` | `/transactions/{id}/offer_requests` |
|  | `PUT` | `/transactions/{id}/offer_requests/{id}/accept` |
|  | `PUT` | `/transactions/{id}/offer_requests/{id}/reject` |
|  | `POST` | `/transactions/{id}/offers` |
| ✅ | `GET` | `/transactions/{id}/offers/seller_options` |
|  | `PUT` | `/transactions/{id}/package_size` |
| ✅ | `GET` | `/transactions/{id}/pre_reservation` |
|  | `GET` | `/transactions/{id}/refund` |
|  | `PUT` | `/transactions/{id}/reservation` |
|  | `POST` | `/transactions/{id}/reupload` |
|  | `GET` | `/transactions/{id}/services` |
|  | `GET` | `/transactions/{id}/shipment/digital_label` |
|  | `GET` | `/transactions/{id}/shipment/journey_summary` |
|  | `PUT` | `/transactions/{id}/shipment/mark_as_return_to_sender_completed` |
|  | `PUT` | `/transactions/{id}/shipment/mark_as_shipped` |
|  | `GET` | `/transactions/{id}/shipment/parcel_collection_code` |
|  | `GET` | `/transactions/{id}/shipment/parcel_collection_code_pdf` |
|  | `GET` | `/transactions/{id}/shipment/pdf_label` |
|  | `GET` | `/transactions/{id}/shipment/request_return_details` |
|  | `POST` | `/transactions/{id}/shipment/return_shipment` |
|  | `GET` | `/transactions/{id}/shipment/return_shipping_options` |

</details>

<details><summary><b>user_addresses</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/user_addresses` |
|  | `GET` | `/user_addresses/default_billing_address` |

</details>

<details><summary><b>user_favourites</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/user_favourites/toggle` |

</details>

<details><summary><b>user_feedbacks</b> (6)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/user_feedbacks` |
| ✅ | `GET` | `/user_feedbacks/summary?user_id={id}` |
|  | `DELETE` | `/user_feedbacks/{id}` |
|  | `GET` | `/user_feedbacks/{id}` |
|  | `DELETE` | `/user_feedbacks/{id}/comment` |
|  | `PUT` | `/user_feedbacks/{id}/comment` |

</details>

<details><summary><b>user_login_2fa</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/user_login_2fa/{id}/resend` |

</details>

<details><summary><b>user_msg_photos</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `DELETE` | `/user_msg_photos/{id}/suspicion` |

</details>

<details><summary><b>user_verifier</b> (2)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/user_verifier/{id}/details` |
|  | `POST` | `/user_verifier/{id}/resend` |

</details>

<details><summary><b>users</b> (32)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/users/last_login?device_id={id}` |
| ✅ | `GET` | `/users/{id}` |
|  | `PUT` | `/users/{id}/change_email` |
|  | `DELETE` | `/users/{id}/holiday` |
|  | `PUT` | `/users/{id}/language_settings/?{id}` |
|  | `GET` | `/users/{id}/msg_threads/{id}/feedback_ratings` |
|  | `PUT` | `/users/{id}/msg_threads/{id}/feedback_ratings` |
|  | `GET` | `/users/{id}/msg_threads/{id}/problem_options` |
|  | `POST` | `/users/{id}/msg_threads/{id}/problem_options` |
|  | `GET` | `/users/{id}/payments_account` |
|  | `POST` | `/users/{id}/payments_account` |
|  | `PUT` | `/users/{id}/payments_account/start_onboarding` |
|  | `PUT` | `/users/{id}/phone_number/verify` |
|  | `POST` | `/users/{id}/security/pin_code` |
|  | `POST` | `/users/{id}/security/pin_code/change` |
|  | `POST` | `/users/{id}/security/pin_code/initiate_change` |
|  | `POST` | `/users/{id}/security/pin_code/initiate_recovery` |
|  | `POST` | `/users/{id}/security/pin_code/recovery` |
|  | `POST` | `/users/{id}/security/pin_code/validate` |
|  | `PUT` | `/users/{id}/security/voluntary_2fa` |
|  | `POST` | `/users/{id}/user_2fa` |
|  | `POST` | `/users/{id}/user_2fa/cancel` |
|  | `PUT` | `/users/{id}/user_2fa/{id}` |
|  | `POST` | `/users/{id}/user_2fa/{id}/resend` |
|  | `DELETE` | `/users/{id}/user_hates` |
|  | `POST` | `/users/{id}/user_hates` |
|  | `POST` | `/users/{id}/verifications/email_code` |
|  | `PUT` | `/users/{id}/verifications/email_code` |
|  | `POST` | `/users/{id}/verifications/inbound_sms` |
|  | `POST` | `/users/{id}/verifications/inbound_sms/status` |
|  | `GET` | `/users/{id}/verifications/prompt` |
|  | `GET` | `/users/{id}/verifications/state` |

</details>

<details><summary><b>wardrobe</b> (1)</summary>

| | Method | Path |
|---|---|---|
| ✅ | `GET` | `/wardrobe/{id}/items` |

</details>

<details><summary><b>warranties</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `GET` | `/warranties/{id}/order_details` |

</details>


### Web auth: `https://www.vinted.co.uk/web/api/auth`

<details><summary><b>logout</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/logout` |

</details>

<details><summary><b>oauth</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/oauth` |

</details>

<details><summary><b>refresh</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/refresh` |

</details>


### Web images: `https://www.vinted.co.uk/web/api/images`

<details><summary><b>images</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/images` |

</details>


### Same-origin Next.js routes: `https://www.vinted.co.uk`

<details><summary><b>web</b> (1)</summary>

| | Method | Path |
|---|---|---|
|  | `POST` | `/web/api/conversations/similar-items/query-image` |

</details>


---

## 11. How this was produced

1. **Page walk (Claude-in-Chrome, logged-in session):** `/inbox/{uuid}`, `/member/notifications`, `/items/{id}` and `/items/{id}/edit` for one of your listings, `/member/{you}`, `/member/{a favouriter}`. On each page, `performance.getEntriesByType("resource")` was harvested for JS chunks and XHR/fetch URLs (query strings stripped).
2. **Bundle export:** the 119 unique `/_next/static/chunks/*.js` were downloaded from the public CDN `marketplace-web-assets.vinted.com`.
3. **REA static analysis:** `analyze_javascript_application` on the chunk set. 118/119 parsed (`23w595kdi_r1a.js` exceeds the analyser heap even at 3 GB). Evidence `ev_3629b3c7…` (all pages), `ev_545dca78…` (inbox only). REA's request extractor covers raw `fetch` only, and Vinted wraps axios, so endpoints were taken from wrapper call sites. Each call's host was resolved from the Turbopack module id of its client instance (`docs/tools/classify_vinted_endpoints.py <chunk-dir>`).
4. **Interceptor reading:** headers, the CSRF constant, the refresh flow and error codes come from modules `243219`, `618625`, `415087`, `237011`.
5. **Live verification:** read-only GETs from the tab for every ✅ that the page didn't already make itself.

To extend: visit another route, harvest its chunks the same way, add them to the folder and re-run `python3 docs/tools/classify_vinted_endpoints.py <chunk-dir>`.

### Unknowns
- Whether the CSRF constant rotates per deploy. Check it when the chunk hashes change.
- `feature` / `content_source` values for `item-details/plugins` and `items/{id}/more`. They're likely embedded in the server-rendered plugin data.
- Message pagination params for `GET /messaging/main/conversations/{uuid}`.
- Exact required fields of the `item` object for `PUT /item_upload/items/{id}`. Capture it from the edit form's submit before automating price drops.
- Whether the new `inquiries` / `replies` writes behave differently from the legacy v2 ones Haggle uses (e.g. anti-spam limits). Untested: no writes were made.
