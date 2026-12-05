# Test fixtures

All fixtures are **synthetic**. Ids, logins and message text are invented; the
shapes follow `docs/vinted-api.md`. Never paste real Vinted responses here.
Live captures go in `live/` only after anonymisation (H0-08).

Id ranges: seller `5000001`, buyers `7000001–7000004`, items `9000001–9000003`,
transactions `61000xx`, conversations `aaaaaaaa-0000-4000-8000-0000000000xx`.

Shapes verified live (read-only, 5 Dec 2026) and mirrored here with fake values:
- `inbox.json`: `last_message` is `message_type: "legacy_last_message"` with
  `data: {content, is_message_content_hidden, is_thread_event}`; `sender_id` is a **string**.
- `conversation-new.json`: message types `legacy_reply/message`, `legacy_offer/offer_message`,
  `legacy_offer_request/offer_request_message` (buyer offer: `offer_request_id`, numeric `status`
  10?/20 Accepted/30 Declined, `current`), `legacy_status/status_message`, `legacy_action/action_message`.
  `sender_id` is a string; `entity.user_id` is a number. `data.transaction_id` is a string.
- `conversation-sold.json`: sold threads have `data: {escrow_order_id, order_id}` and no transaction.
- `item-page.html`: JSON-LD `image` is a string, `offers.price` a number.
- `feedback-summary-empty.json`: `user_feedback_summary` is `null` for buyers with no feedback.
- `seller-options.json`: `min_price`/`max_price` are `{amount, currency_code}`.

Still unconfirmed: pending offer-request status `10` (only 20 and 30 were seen live).
