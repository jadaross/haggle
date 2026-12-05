# Test fixtures

All fixtures are **synthetic**. Ids, logins and message text are invented; the
shapes follow `docs/vinted-api.md`. Never paste real Vinted responses here.
Live captures go in `live/` only after anonymisation (H0-08).

Id ranges: seller `5000001`, buyers `7000001–7000004`, items `9000001–9000003`,
transactions `61000xx`, conversations `aaaaaaaa-0000-4000-8000-0000000000xx`.

Unconfirmed shapes (bundle-only or guessed; replace when H0-08 confirms them):
- `inbox.json` third conversation: buyer offer request (`message_type: legacy_offer_request`,
  `entity_type: offer_request_message`). The discriminator is a guess (H0-08 step 5).
- `seller-options.json`: money fields as `{amount, currency_code}`; the code also accepts bare numbers.
- `conversation-*.json` system messages (`status_message`).
