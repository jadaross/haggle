# H1-05 · Offers: send, detect and answer buyer offers, negotiation policy, reserve

**Phase:** 1 · **Effort:** L · **Depends on:** H1-01, H0-08 (offer shapes confirmed), H1-02 (`negotiation_policy`) · **Blocks:** H1-06, H2-05

## Why
A one-tap seller offer converts better than text about price. Seller offers are **unlimited**, **private to one buyer**, and allowed down to 40% off (`vinted-api.md` §7, Vinted Help 258). Buyer offers currently sit unanswered while Haggle is running. This ticket makes Haggle a safe, rule-bound negotiator.

## Scope

### 1. Write wrappers (in `vinted-client.js`, used only inside `guard.run`)
| Wrapper | Request | Guard type |
|---|---|---|
| `sendOffer({transactionId, price, currency})` | `POST core /transactions/{tid}/offers` `{offer:{price: "<2dp string>", currency}}` | `offer.send` |
| `acceptOfferRequest({transactionId, offerRequestId})` | `PUT core /transactions/{tid}/offer_requests/{oid}/accept` | `offer.respond` |
| `rejectOfferRequest({transactionId, offerRequestId})` | `PUT …/reject` | `offer.respond` |
| `setReservation({transactionId, reserved})` | `PUT core /transactions/{tid}/reservation` `{reserved}` | `reservation.set` |

Before every `sendOffer` or counter: `vinted.sellerOfferOptions(tid)`, then clamp to `[min_price, max_price]` **and** `[floor, list]`. If the result is empty (the floor is above `max_price`), don't offer; route to approval with the reason.

### 2. Detect offers in threads
- Extend the H0-04 normaliser with offer messages:
  - **Seller offers:** legacy `entity_type: "offer_message"`; new `message_type: "legacy_offer"`.
  - **Buyer offer requests:** the shape is confirmed in H0-08 step 5. Fill in the exact discriminator, and include the `offer_request_id` and status (pending, accepted, rejected, expired).
- `currentOpenOffer(msgs)` → `{direction, price, offerRequestId?, status}` | null.
- **Counter = decline + new seller offer** (that's how Vinted's UI does it): `rejectOfferRequest` then `sendOffer`, in **one** guard action of type `offer.respond` so it's atomic in the audit log, with a single undo-impossible flag.

### 3. Executor (`extension/lib/negotiator.js`)
- Consumes H1-02 next-action results whose action is `reply_and_offer`, `accept_offer`, `counter_offer`, `decline_offer` or `reserve`.
- Order of operations:
  1. Offer action.
  2. Then the reply text (as a separate `message.reply` guard action, 20–60 s later). If the offer action fails or is blocked, **don't send text that references it**; regenerate the text without the offer, or route to approval.
- **Modes:**
  - `offer.send` and `offer.respond` default to `approve`.
  - Auto-eligible only when the price is ≥ the seller's `auto_accept_pct` (accept) or ≥ floor + 5% (counter/send), **and** `confidence ≥ 0.8`.
  - Accepting or countering below the auto threshold always needs approval.
- Persist to the backend `offers` table (`POST /v2/offers/upsert`, a small endpoint added here).

### 4. Settings (in the H0-06 Settings tab)
- Floor % (existing), plus a new **auto-accept %** (default 95), **max concessions per buyer** (default 3), and **round to** (default £0.50).
- **Per-item overrides** for floor and auto-accept, editable in the item drawer (H1-03). Stored in `chrome.storage.sync.itemOverrides` and mirrored to the backend settings.

### 5. Reservation
When next-action returns `reserve` and `reservation.set` is in auto/approve, call `setReservation(true)`, then reply "Reserved for you". **Auto-unreserve** after 48 h if the item isn't purchased (a scheduler one-shot `unreserve:<tid>` that re-checks `transaction` status first). This prevents items from being locked by ghosts.

## Out of scope
- The opener → offer ladder for favourites (H1-06).
- Price changes on listings (H2).

## Acceptance criteria
- Clamp tests: an offer is never < floor, < `min_price`, > `max_price` or > list (property-based with random inputs).
- Counter is atomic: the guard audit shows one `offer.respond` entry containing both calls. If the reject succeeds but the send fails, it's recorded as `partial` with an alert to the user.
- Text-after-offer is skipped or regenerated when the offer is blocked (test).
- Reservation auto-unreserve after 48 h, with a re-check (fake clock test).
- Default modes are `approve` for offers and reservations even when `message.reply` is `auto`.

## Verification (user)
With a friend's account:
1. The friend offers below your auto-accept but above the floor. A counter draft appears; approve it, and the friend sees a counter-offer in the thread.
2. The friend offers above auto-accept. With `offer.respond: auto`, it's accepted within the human delay.
3. The friend writes "I'll take it". The reservation is set and a reply is sent; check it unreserves after 48 h if unpaid.

## Files owned
`extension/lib/negotiator.js`, offer and reservation additions to `vinted-client.js` and `messages.js`, the settings UI additions, `backend/app/routers/v2.py` (offers endpoint only), tests.
