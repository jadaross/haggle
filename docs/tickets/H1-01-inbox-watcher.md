# H1-01 · Inbox watcher and conversation state store

**Phase:** 1 · **Effort:** M · **Depends on:** H0-04, H0-05 · **Blocks:** H1-04, H1-05, H1-06

## Why
Today Haggle goes silent the moment a buyer replies. Responding quickly is one of the most-cited sales levers, and replying to someone who wrote to you is the **lowest-risk** kind of message. The first step is knowing, reliably and cheaply, which conversations are waiting on you.

## Scope

### 1. Job `poll-inbox` (registered with the H0-05 scheduler)
- Interval: **4 min ± 30%** while the user is present (H0-01 presence), **15 min** while away, and **paused** in quiet hours.
- Call `vinted.inbox()` (first page only, no `filter`). Compare each conversation's `last_message.id` and `is_unread_by_current_user` with the stored state.
- For conversations whose last message is from the buyer and new since the last run, fetch `vinted.conversation(uuid)` (full thread, normalised with H0-04 `messages.js`).
- **Read budget:** inbox is one read per run, and at most **5 conversation fetches per run** (most recent first, the rest next run).
- **Don't call `mark_as_read`.** The thread should stay unread for the user until Haggle or the user actually responds. (Reading it on Vinted would mark it read anyway.)

### 2. Conversation store (`extension/lib/conversations.js`)
```ts
type Conv = { id: string /* uuid */, itemIds: string[], buyerId: string, buyerLogin: string,
              transactionId: string|null, state: "opened"|"awaiting_seller"|"awaiting_buyer"|"negotiating"|"reserved"|"sold"|"lost"|"dormant",
              lastBuyerMsgAt: string|null, lastSellerMsgAt: string|null, lastMsgId: string|null,
              origin: "haggle_lead"|"buyer_initiated"|"unknown", leadId?: string, updatedAt: string };
```
- State derivation (a pure function, tested):
  - Last human message from the buyer → `awaiting_seller`.
  - Last from the seller → `awaiting_buyer`.
  - Any open offer → `negotiating`.
  - Transaction reserved → `reserved`.
  - Inbox `statuses[]` showing an order → `sold`.
  - No activity for 14 days → `dormant`.
- Link to leads: if `(itemId, buyerId)` matches a lead from H0-05, set `origin: haggle_lead` and `leadId`, and move the lead to `replied`.
- Pick up leads that H0-05 skipped with `buyer_waiting_reply`.
- Sync to the backend: `POST /v2/conversations/upsert` (add this small endpoint to the backend in this ticket, following H0-07 patterns) plus `POST /v2/messages/append` for new messages. **Only** buyer and seller text and offers, no photos.

### 3. Events
Emit `conversation.awaiting_seller(convId)` on an internal event bus (`lib/bus.js`, a simple `chrome.storage`-backed queue) for H1-04 to consume. Also show a desktop notification **only** when Haggle is in `approve` mode for replies: "rubyn99 asked about Elite Eleven sports bra".

### 4. Optional (behind `settings.useSSE`, default off)
When a Vinted tab is open, a content-script helper opens `GET gw /messaging/real-time/subscribe` (`vinted-api.md` §4.5) and posts "conversation changed" hints to the SW, which triggers an immediate `poll-inbox` (still budgeted). Log raw event type names (not payloads) so the format can be documented. Keep it **off** by default until verified.

## Out of scope
- Generating replies (H1-02, H1-04).
- Offers (H1-05).

## Acceptance criteria
Tests with fixtures (inbox with 3 conversations: buyer-last, seller-last, offer-pending) cover:
- Correct states.
- Exactly 1 inbox read + 1 conversation read for one new buyer message.
- Zero writes.
- Presence/away intervals.
- Lead linking.

The backend endpoints are tested, and `CLAUDE.md` request-flow diagram is updated with the inbox loop.

## Verification (user, read-only)
Ask a friend (or use a real buyer thread) to send you a message, then wait less than 5 min. The sidebar Inbox placeholder (or SW log) shows the conversation as `awaiting_seller`, and Vinted still shows it unread.

## Files owned
`extension/lib/conversations.js`, `extension/lib/bus.js`, the `poll-inbox` job registration, `backend/app/routers/v2.py` (conversation and message endpoints only), tests.
