# H0-04 · Messaging port to `messaging/main/*` + message normaliser

**Phase:** 0 · **Effort:** M · **Depends on:** H0-02; write paths need H0-08 results · **Blocks:** H0-05, H1-01, H1-05

## Why
- **B3:** role detection reads fields that don't exist on legacy messages (`m.user_id`, `m.created_at`), so every message looks like it came from the seller.
- **B4:** a conversation is *created* at poll time for every favourite.
- The web app has moved to `api.vinted.co.uk/messaging/main/*` (`vinted-api.md` §4). Staying on the legacy write endpoints risks silent breakage and looks unlike real traffic.

## Scope

### 1. `extension/lib/messages.js`: normaliser (pure functions, heavily tested)
Normalise **both** shapes into one model:
```ts
type Msg = { id: string|null, conversationId: string, senderId: string|null, role: "buyer"|"seller"|"system",
             kind: "text"|"offer"|"system"|"other", text: string, offer?: { price: number, currency: string, originalPrice?: number },
             createdAt: string /* ISO */ };
```
- **New shape** (`messaging/main/conversations/{uuid}` → `messages[]`): `sender_id`, `created_at`, `message_type` (`legacy_reply`, `legacy_offer`, …), `data.entity_type`, `data.entity`. Text is in `data.entity.body`. Offers have `data.entity.price`.
- **Legacy v2 shape** (`/api/v2/conversations/{id}` → `conversation.messages[]`): `entity_type` (`message` | `offer_message` | other), `entity.user_id`, `entity.body`, `created_at_ts`. Offers have `entity.price` / `entity.original_price` / `entity.currency`.
- `role`: `senderId === sellerId` → `"seller"`, `=== buyerId` → `"buyer"`, otherwise `"system"`. `sellerId` comes from `vinted.me()`.
- Unknown `entity_type`/`message_type` → `kind: "other"`. **Log it once** so new types get documented.
- `lastHumanMessage(msgs)` and `whoSpokeLast(msgs)` skip `system`/`other`.
- **Tests:** fixtures for both shapes, including offers, photos-only messages and system messages. One test reproduces B3 (old code = always seller) and asserts the fix.

### 2. Read wrappers (add to `vinted-client.js`'s `vinted` object)
- `conversation(uuid)` (new API, returns `{data.transaction_id, opposite_users, messages, …}`)
- `inbox({ conversationIds, nextCursor, filter })`
- The legacy `conversationV2(id)` stays as a fallback for numeric ids.

### 3. Write wrappers (each used **only** inside `guard.run`)
- `openInquiry({ itemId, buyerId })` → `POST gw /messaging/main/inquiries` `{ item_ids:[Number(itemId)], receiver_id:Number(buyerId) }` → `{ conversationId, transactionId }`. Guard type `conversation.open`.
- `sendReply({ conversationId, text })` → `POST gw /messaging/main/conversations/{uuid}/replies` `{ content:text, photo_temp_uuids:[], is_personal_data_sharing_check_skipped:false }`. Guard type `message.unsolicited` or `message.reply` (the caller decides). If the response says personal-data sharing was detected, **don't** retry with `skipped:true`; return `needs_human`.
- `markRead(conversationId)` → `POST …/mark_as_read`.
- **Fallback flag:** `settings.messagingApi = "main" | "legacy"`. Default it to whatever H0-08 proves works; keep the legacy implementations (fixed shape) behind the flag for one release.

### 4. Find an existing conversation without creating one
`findConversation({ itemId, buyerId })` is **read-only**:
- Scan the first 3 pages of `inbox` (cursor-paged) for a conversation whose `opposite_users[0].data.id == buyerId` and `data.inventory_items` contains `itemId`.
- Cache the mapping `(itemId, buyerId) → conversationId` in storage.
- Returns `null` if none. **Only the send step** may call `openInquiry` (guarded), never the poll.

### 5. Remove legacy
Delete `startConversation`, `conversationHasMessages`, `getConversationMessages` and `sendMessage` from `lib/vinted-api.js` once callers are migrated (H0-05 migrates the pipeline; this ticket supplies a shim so the old pipeline compiles in between). Delete `lib/vinted-api.js` entirely if nothing is left.

## Out of scope
- Inbox polling and state store (H1-01).
- Offers (H1-05).

## Acceptance criteria
- Normaliser tests pass for both shapes, and the B3 regression is fixed.
- `findConversation` makes **zero** write requests (fake-vinted assertion).
- Write wrappers aren't callable outside `guard.run` (the H0-01 static test passes).
- The `messagingApi` flag switches implementations, and both paths are tested.

## Verification
- **Read-only (user):** `await self.debugConversation("<uuid from your inbox URL>")` prints normalised messages with correct buyer/seller roles.
- **Writes:** covered by H0-08 (user-assisted). Don't enable `auto` for any message type until H0-08 has passed.

## Files owned
`extension/lib/messages.js`, message-related additions to `lib/vinted-client.js`, tests, and the legacy removals in `lib/vinted-api.js`.
