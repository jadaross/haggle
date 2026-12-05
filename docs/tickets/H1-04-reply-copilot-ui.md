# H1-04 · Reply co-pilot: inbox tab, drafts, approve/auto-send

**Phase:** 1 · **Effort:** L · **Depends on:** H1-01, H1-02, H0-06 (H1-03 for fact cards) · **Blocks:** —

## Why
This ties the watcher (H1-01) and the brain (H1-02) together into something the seller uses every day. A buyer writes, a draft appears within minutes, the seller approves it (or it auto-sends when the action is safe), and the message goes out at a human pace through the guard.

## Scope

### 1. Draft loop (`extension/lib/copilot.js`)
- Listens to `conversation.awaiting_seller` (H1-01) and `facts.updated` (H1-03).
- For each conversation: gather the `Item` (H0-03), `Buyer`, normalised messages, facts, `offer_bounds` (via `vinted.sellerOfferOptions(tid)` **only if** the intent may involve price, i.e. after classification returns `haggle` or `ready_to_buy`; that needs a second call, which is fine), and settings. Then call `POST /v2/conversations/{id}/next-action`.
- Store the draft `{convId, action, replyText, offerPrice, needsHuman, humanReason, createdAt, basedOnMsgId}`.
- **Staleness:** if a newer buyer message arrives before sending, discard and regenerate. If the seller replies manually on Vinted (H1-01 sees the seller as last speaker), discard.

### 2. Auto vs approve (guard modes)
- Guard type `message.reply` for text. Offer actions are handed to H1-05's executor (guard types `offer.*`).
- Auto-eligible **only** when all of these hold:
  - the `message.reply` mode is `auto`
  - `needsHuman === false`
  - `confidence ≥ 0.8`
  - the action is in the allow-list `{reply}` (offers have their own mode, in H1-05)
  - the intent is in `{question (with facts available), availability, logistics, smalltalk}`

  Everything else goes to approval.
- Delay before send: `guard.humanDelay("message.reply")` (1–6 min), and **cancel if the user starts typing in that conversation on Vinted**. The content script detects focus or input in the Vinted message composer and posts `user.composing(convId)`.

### 3. Inbox tab UI (in the H0-06 shell)
- A list of conversations awaiting the seller, sorted by wait time. Each row shows the buyer, item thumbnail, last buyer message snippet, intent chip, and a draft preview.
- **Conversation drawer:**
  - the thread (normalised, last 20 messages)
  - the item card with price and floor
  - facts with "missing" highlights
  - the draft in an editable textarea
  - the proposed offer (if any), with price slider bounds of `[floor, list]`
  - buttons: **Send**, **Send + offer**, **Regenerate**, **Open in Vinted**, **Dismiss**
- "Open in Vinted" navigates the current tab to `/inbox/{uuid}`. This is a normal user navigation and doesn't count as a Vinted API call.
- Keyboard: `J` and `K` to move, `Enter` to send the focused draft, `E` to edit.

### 4. After send
`POST /v2/messages/append` (outgoing, `generated_by: haggle`, `edited: bool`), and update the conversation state to `awaiting_buyer`. **Don't** call `mark_as_read` (Vinted marks the thread read when a reply is sent).

## Out of scope
- Offer execution internals (H1-05).
- Bulk send. There's no "send all" button, on purpose (ToS mass-messaging and ban risk).

## Acceptance criteria
- Tests:
  - Event → next-action call → draft stored.
  - Staleness discard on a new buyer message and on a seller manual reply.
  - The auto-eligibility matrix (table test).
  - Composing cancels a scheduled send.
  - Guard dry-run produces the "would have replied" entry.
  - Sending updates state and appends to the backend.
- jsdom UI tests for the list, drawer, edit-and-send, and slider bounds.
- No code path sends more than one reply per buyer message (idempotency key `reply:${convId}:${basedOnMsgId}`).

## Verification (user)
1. Keep `message.reply` in **approve** for at least a week. Every buyer message gets a draft in the Inbox tab within ~5 min, and you send or edit from the drawer.
2. After a week, look at the audit log's edit rate. If you rarely edit, switch `message.reply` to `auto` (Settings shows the eligibility rules).

## Files owned
`extension/lib/copilot.js`, the Inbox tab UI files under `content-script/`, the composer-detection hunk in the content script, tests.
