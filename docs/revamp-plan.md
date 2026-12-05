# Haggle 2.0: revamp plan

*Drafted 5 December 2026. Builds on [`vinted-api.md`](vinted-api.md), the reverse-engineered API reference. Every endpoint named here is in that doc with its host, headers and evidence level.*

**The goal:** Haggle stops being a "message people who favourite" bot and becomes a **selling co-pilot for your whole wardrobe**. It works leads, answers buyers, negotiates inside your limits, moves prices to keep favouriters engaged, tells you what to fix, and handles the after-sale chores, all from the Chrome extension, using your live Vinted session.

---

## 1. Where Haggle is today

| Area | Today | Limits |
|---|---|---|
| Lead detection | Polls notifications every 10 min, filters `entry_type 20` | Polling only; no lead history or scoring |
| Item data | `/items/{id}` HTML → RSC walk → stub from notification text | Fragile; often a stub, so Claude writes generic messages |
| Buyer data | `users/{id}` | Only `login`, rating, item count are used |
| Messaging | One opener per favourite (or a follow-up if they favourite again), via legacy `POST /api/v2/conversations` + `/replies` | No reply handling. Haggle goes silent the moment a buyer answers. |
| Negotiation | Floor % in settings. Below-floor messages go to the review queue. | Text only; never sends a real offer or handles a buyer's offer |
| Pricing | none | |
| Visibility | none | |
| Analytics | `/stats` endpoint + likes log | No conversion tracking (favourite → reply → sale) |
| Modes | Auto / approve-below-floor / manual | Good foundation; keep it |
| Backend | FastAPI + Postgres on Render; prompts `v1_opening`, `v1_followup` | LangGraph checkpoint tables exist but are unused, ready for multi-turn |

---

## 2. Research: what works on Vinted, and the rules of the game

### What drives sales (from seller guides and Vinted's help centre)
- **Speed of response** to buyer messages is repeatedly cited as a top sales lever.
- **Price drops notify every favouriter.** Vinted's help centre lists "the price of the item you've favourited was reduced" as a notification, and in-app notifications can't be turned off. No threshold is stated officially; a French seller blog claims ≥5%. This is the single most powerful *native* re-engagement tool, because Vinted sends it, not you.
- **Seller offers are private and unlimited:** "There are no limits on the number of seller offers you can make." Offers go to one buyer only, at up to 40% below list price, and aren't binding.
- **Bundles:** listing related items together and running bundle discounts is consistently recommended.
- **Timing:** guides converge on evenings (after 7 pm), weekends and paydays. These are anecdotes, not Vinted data, so Haggle should measure your own.
- **Stale listings:** guides suggest relisting after ~2 weeks with low engagement, using new photos and a different time of day. Bumps (paid, 3 or 7 days) and Wardrobe Spotlight (paid, up to 7 days) are the official visibility tools.
- **Listing quality:** good natural-light photos (up to 20), and titles/descriptions with brand, size, colour, style and condition. Vinted shows similar sold prices at listing time.

### Platform rules that shape the design
Vinted's terms ([new version applicable from 08-10-2026](https://www.vinted.co.uk/terms-and-conditions)):
- §6 prohibits using "any kind of external software tools" (bots, scrapers) to promote items or add favourites unless Vinted authorises it, and prohibits "delete and re-list the same Item multiple times or multiple Items in bulk".
- §12 prohibits "unsolicited or mass messages that are sent to 5 or more Users".
- Third-party automation tools (Dotb, VintHelper, Relisto, Vinkit, Boosted) all exist and openly do favourite-messaging, auto-offers and auto-relisting. Vendors report temporary (~24 h) suspensions after the October 2026 terms.

**The terms apply to the account, whatever the tool.** Being personal-use doesn't exempt Haggle. The practical consequence is risk to *your* account, so every feature below has a safety rating, and §6 adds an account-safety layer. Features built on Vinted's own mechanics (price drops, seller offers, bundle discount settings) are inherently low-risk. Messages Vinted already prompts sellers to send (replying to a favourite) are next. Bulk anything is highest.

---

## 3. Capability map: what we can reach

| Capability | Endpoint(s) | Verified |
|---|---|---|
| Who favourited what | `gw /inbox-notifications/v1/notifications` (`entry_type 20`) | ✅ |
| Your whole wardrobe + live stats | `core /wardrobe/{me}/items` → `price, favourite_count, view_count, is_reserved, can_push_up, brand, size, status, photos` | ✅ |
| Full item text | item HTML JSON-LD `Product` → `description, category, color` | ✅ |
| Buyer profile + trust | `core /users/{id}`, `core /user_feedbacks/summary?user_id=` | ✅ |
| Inbox + threads | `gw /messaging/main/inbox`, `…/conversations/{uuid}` | ✅ |
| Open chat / send / read / typing | `gw /messaging/main/inquiries`, `…/replies`, `…/mark_as_read`, `…/typing` | 📦 |
| Real-time push | `gw /messaging/real-time/subscribe` (SSE) | 📦 |
| Seller offer + allowed range | `core /transactions/{tid}/offers` + `/offers/seller_options` → `{min_price, max_price}` | ✅ range / 📦 send |
| Handle buyer offers | `core /transactions/{tid}/offer_requests/{id}/accept|reject` | 📦 |
| Reserve for a buyer | `core /transactions/{tid}/reservation` | 📦 |
| Change price / edit listing | `core PUT /item_upload/items/{id}` (payload to be captured, §8) | 📦 |
| Hide / unhide | `core PUT /items/{id}/is_hidden` | 📦 |
| Pricing intelligence | `gw /upload-form-suggestions/item_price_suggestions`, `…/similar_sold_items` | ✅ (seen) |
| AI listing text (Vinted's own) | `gw /seller-listing-tools/listing_text_generation/{eligibility,generate}` | 📦 |
| Bundle discount config | `gw /messaging/bundles/discounts/settings` (GET/PUT) | ✅ GET |
| Buyer-specific bundle picker | `gw /messaging/bundles/items` | 📦 |
| Bumps / Spotlight (paid) | `gw /vas/bumps/{bumpable_items,options,orders,minimum_price}`, `/vas/promoted_closets/{pricing,orders}` | ✅ reads |
| Sales history + order status | `gw /escrow-orders/api/v2/current-user/escrow-orders?type=sold` → `status, transaction_id, conversation_id, price, date` | ✅ |
| Shipping actions | `core /transactions/{tid}/shipment/{mark_as_shipped,pdf_label,digital_label}`, `/shipments/{id}/label_url` | 📦 |
| Feedback received | `core /user_feedbacks?user_id=`, `PUT /user_feedbacks/{id}/comment` (reply to a review) | ✅ read |

**Not available:** a list of who favourited a given item (only the notification stream), any item-level analytics beyond views and favourites, and leaving feedback for a buyer (endpoint not yet found).

---

## 4. Feature catalogue

Each feature lists what it does, the data and endpoints behind it, and an **account-risk** rating (🟢 native mechanic / 🟡 one-to-one automation / 🔴 bulk or paid).

### A. Lead engine (favourites, rebuilt)

1. **Smart opener** 🟡. The same idea as today, now with real item data: wardrobe plus JSON-LD gives Claude the description, measurements and condition. Opens through `inquiries`, so we get the `transaction_id` immediately.
2. **Private-offer follow-up** 🟡. If there's no reply after N hours, send a *real* seller offer (`POST /transactions/{tid}/offers`), clamped to `seller_options.min_price`/`max_price` and your floor. A one-tap Buy button converts better than text about price. One chat message ("sent you a little discount 🙂") plus the offer.
3. **Lead scoring** 🟢. Score each favouriter on feedback count and rating, `last_loged_on_ts`, whether they've favourited several of your items, whether they're a past buyer, and distance (`city`). Hot leads get messaged first; dormant accounts (no login for 30 days or more) are skipped to save your daily budget.
4. **Multi-favourite bundle pitch** 🟡. When the same buyer favourites two or more of your items within a window, send one message proposing a bundle (using your bundle tiers from `bundles/discounts/settings`) instead of several separate openers.
5. **"Similar in your size" cross-sell** 🟡. Use the size and brand of what they liked to suggest one or two other wardrobe items in the same message. It's still one message to one person.
6. **Repeat-favourite escalation** 🟡. Today's follow-up becomes a ladder: opener, then offer, then a final "last call before I drop it for everyone" tied to the price ladder in C.
7. **Lead CRM** 🟢. A sidebar view per item listing every favouriter, their score, conversation state and the last action, with one-click "message", "offer" or "ignore".

### B. Reply co-pilot (the biggest gap)

8. **Inbox watcher** 🟢. Polls `messaging/main/inbox`, or uses SSE while a tab is open, and detects unread buyer messages on any conversation, not just Haggle-started ones.
9. **Intent classifier** 🟢. A cheap model call labels each message: question (measurements, fit, flaws, postage, authenticity), haggle ("would you take £X"), availability, ready to buy, logistics, chit-chat, or hostile/lowball.
10. **Knowledge-grounded answers** 🟡. Answers come from an **item fact sheet** (the JSON-LD description plus your own notes, e.g. "pit-to-pit 48cm, tiny mark on cuff"), editable in the sidebar. If a fact is missing, Haggle asks *you* once, saves the answer, and reuses it for every future buyer of that item.
11. **Negotiation engine** 🟡. A rule-bound counter-offer policy (anchor, then concessions, then floor), personalised by lead score and item demand (high `favourite_count` means less discount). Executes through real offers: counter a buyer's offer, or accept automatically if it's above a per-item auto-accept price. Never goes below the floor; anything near the floor goes to your approval queue in "approve below floor" mode.
12. **Close the deal** 🟡. When a buyer says "I'll take it", Haggle can reserve the item (`/reservation`) and send a "reserved for you, here's the link" message.
13. **Tone matching and personas** 🟢. A per-seller persona (already in `api_keys.seller_persona`) plus mirroring the buyer's language and formality.
14. **Ghost recovery** 🟡. If a conversation dies after a counter-offer, send one gentle nudge after 48 h, and never a second.

### C. Dynamic pricing (keep favouriters engaged)

15. **Price ladder per item** 🟢. A schedule such as day 7: −5%, day 14: −10%, day 21: −15%, never below the floor. Each step fires Vinted's own "price reduced" notification to *every* favouriter. That's one-to-many re-engagement without Haggle sending a single message.
16. **Demand-aware ladder** 🟢. Compare `view_count` and `favourite_count` with the item's age:
   - High favourites, no sale: price resistance, so step down sooner.
   - High views, few favourites: a listing problem (photos or title), so send it to the Listing doctor (D) instead of dropping the price.
   - Low views: a visibility problem, so suggest a bump or relisting.
17. **Peak-time execution** 🟢. Apply drops just before your measured peak hours (default: Thursday–Sunday evenings, and the 25th–1st for paydays) so the notification lands when people are browsing.
18. **Comparable-price guardrails** 🟢. Pull `similar_sold_items` and `item_price_suggestions` so the floor and ladder are anchored to what actually sells. Flag items priced well above comparables.
19. **Seasonality hints** 🟢. Rules like "coats: hold price in Oct–Dec, drop in Feb", and "swimwear: list in April".
20. **Private-first, public-later** 🟢. Before a public price drop, offer the new price privately to your top favouriters for 24 h, then drop publicly. Your warmest leads get first dibs.

### D. Listing doctor (convert more of the traffic you already get)

21. **Listing audit** 🟢. Claude reviews the title, description and photos (photo URLs come from the wardrobe, and Claude can see images). It checks for missing brand, size or measurements, weak keywords, too few photos, and dark or cluttered photos, and gives a score with concrete fixes.
22. **One-click rewrite** 🟢. Drafts a better title and description, optionally seeded by Vinted's own `listing_text_generation`. You approve it, and it's applied with `PUT /item_upload/items/{id}`.
23. **FAQ-driven improvements** 🟢. If three buyers have asked an item's measurements, add them to the description automatically (after your approval).
24. **Photo order advisor** 🟢. Suggests which photo should be the cover, based on which items get favourited.

### E. Visibility manager

25. **Bump advisor** 🔴 (paid, always needs your confirmation). Ranks `bumpable_items` by expected return (good favourites-to-views ratio but low views), shows `minimum_price`, and you approve every purchase. Haggle never spends money on its own.
26. **Spotlight ROI** 🔴 (paid). Compares `promoted_closets/pricing` against your wardrobe value and sell-through rate. Recommendation only.
27. **Relist assistant** 🔴. For items that are dead after X days, Haggle prepares a relist (new cover photo order, refreshed title, timed for peak) and you do it item by item. The terms specifically bar bulk or repeated relisting, so there's no auto-relist.
28. **Hide during holidays** 🟢. Uses `is_hidden` to pause the wardrobe for a trip, with auto-replies explaining.

### F. After the sale

29. **Order board** 🟢. `escrow-orders?type=sold` shows what needs action: "Shipping label sent, not sent yet" turns into a ship-by countdown with desktop notifications.
30. **Label shortcut** 🟢. Opens `pdf_label` or `digital_label` straight from the sidebar.
31. **Thank-you and review nudge** 🟡. When an order completes, send one message in the *existing* conversation: thanks, plus "I've got more in your size" with one or two picks.
32. **Review responder** 🟢. Drafts public replies to feedback via `PUT /user_feedbacks/{id}/comment`.
33. **Repeat-buyer memory** 🟢. Past buyers are tagged in lead scoring and get warmer openers and loyalty pricing.

### G. Wardrobe intelligence (the "manager" part)

34. **Daily snapshot** 🟢. Store the wardrobe once a day (price, views, favourites) to get trends, days-to-sell and price-change history per item.
35. **Funnel dashboard** 🟢. Views, then favourites, then conversations, then offers, then sales, per item and overall. Shows which opener or offer variants converted (`prompt_version` is already tracked).
36. **Best time to act** 🟢. Learns from your own data when buyers reply and when sales close, and feeds that into scheduling (17).
37. **Daily brief** 🟢. "3 hot leads, 2 buyer questions waiting, 1 item due for a price drop, 1 parcel to ship today." This becomes the sidebar home screen.
38. **Stock health** 🟢. Flags ageing inventory, overpriced items and categories that sell versus sit, and suggests what to list more of.

### H. Account-safety layer (cross-cutting, required)

39. **Human pacing.** Randomised delays (keep today's 5–30 min), a minimum gap between sends, only send when you've recently been active in a tab, and quiet hours at night.
40. **No mass messaging.** Unsolicited messages (to people who haven't messaged you) are capped at a configurable number per hour, default 4, *under* the §12 "5 or more Users" line. Replies to buyers who wrote to you aren't capped.
41. **Circuit breaker.** On 403/429, a DataDome challenge, or Vinted error codes `102`/`10`, stop all automation, notify you, and require a manual restart.
42. **Audit log.** Every automated action (message, offer, price change), with an undo where possible (e.g. restore a price).
43. **Kill switch.** One toggle in the popup.

---

## 5. Architecture changes

### Extension
- **`lib/vinted-client.js`**: a single client modelled on Vinted's own (vinted-api.md §3). It handles the CSRF constant with the trap value as an override, `X-Anon-Id`, `Locale`, the gateway headers, 401→refresh, and the `code≠0` error envelope, and it runs every call in a Vinted tab via `executeScript`. It replaces the six copy-pasted header blocks in `lib/vinted-api.js`.
- **Job scheduler:** generalise today's `chrome.alarms` usage into named jobs: `poll-leads` (10 min), `poll-inbox` (2–5 min), `snapshot-wardrobe` (daily), `price-ladder` (hourly check), `orders` (hourly), plus one-shot `send:*` jobs. Each job goes through the safety layer (H).
- **SSE listener:** when a Vinted tab is open, subscribe to `messaging/real-time/subscribe` from the tab and forward events to the service worker for instant replies.
- **Write-payload capture:** extend `main-world-trap.js` to record (once, locally) the body of `PUT /item_upload/items/{id}` when you save an edit by hand. That gives the exact item schema for price changes and edits.
- **Sidebar redesign** (keep the Linen palette), with these tabs:
  - **Today:** the daily brief and action queue.
  - **Leads:** the CRM.
  - **Inbox:** co-pilot drafts.
  - **Pricing:** ladders and suggestions.
  - **Wardrobe:** the funnel and listing doctor.
  - **Orders**
  - **Settings**

### Backend
- **New tables:** `items` (snapshot history), `item_facts` (your Q&A knowledge base), `buyers` (score, history), `conversations` (state machine: `opened → replied → negotiating → reserved → sold / lost`), `offers`, `price_changes`, `actions_audit`.
- **New endpoints:**
  - `POST /conversations/{id}/next-action`: the reply co-pilot. It takes the thread and item facts and returns a classified intent, a draft and a proposed offer.
  - `POST /items/{id}/price-plan`: the ladder plus comparable prices.
  - `POST /items/{id}/review`: the listing doctor.
  - `GET /brief`: the daily brief.
- **Use the LangGraph checkpoint tables** (already migrated) to run each buyer conversation as a stateful multi-turn graph: classify, then answer or negotiate or escalate, then act.
- **Structured output** for every decision (`{intent, reply_text, offer_price?, needs_human, reason}`) so the extension can execute it safely.
- **Models:** the current Sonnet for replies and negotiation, a Haiku-class model for intent classification and listing scoring (cheap and fast). Bump `prompt_version` for every new prompt.

---

## 6. Roadmap

| Phase | Theme | Features | Why this order |
|---|---|---|---|
| **0. Foundations** (≈1 week) | Make the existing pipeline robust | `vinted-client.js`; wardrobe + JSON-LD item source; port to `messaging/main/*`; safety layer (39–43); remove dead endpoints | Everything else depends on reliable item data and a single safe client |
| **1. Conversations** (≈2 weeks) | Stop going silent | Inbox watcher, intent classifier, item fact sheet, reply drafts (manual then auto), real offers, buyer-offer handling, reservation (8–14, 2) | Biggest conversion gap; replies to buyers who wrote first are the lowest-risk messages |
| **2. Pricing** (≈1–2 weeks) | Keep favouriters engaged | Price ladder, demand-aware rules, peak timing, private-first drops, comparables (15–20); needs the payload capture spike | Uses Vinted's native notification, so lots of reach for little risk |
| **3. Intelligence** (≈2 weeks) | Manage the wardrobe | Snapshots, funnel, daily brief, listing doctor, lead scoring, CRM (3, 7, 21–24, 34–38) | Needs Phase 0–2 data to be meaningful |
| **4. Polish and extras** | | Bundle pitches, cross-sell, order board, thank-you and reviews, bump and spotlight advisors, relist assistant, holiday mode, SSE (4–6, 25–33) | Nice-to-have; several are 🔴 and stay advisory only |

---

## 7. Success metrics

- **Favourite → conversation rate** (did they reply?) and **favourite → sale rate** within 14 days, overall and per prompt version.
- **Median time to first reply** to buyer messages (target: under 15 min while you're online).
- **Days-to-sell** and **sell-through %** per month, before versus after the price ladder.
- **Average discount given** versus floor (is negotiation leaking margin?).
- **Safety:** automation pauses triggered, any account warnings (target: 0).

---

## 8. Spikes and unknowns to resolve first

| Spike | How |
|---|---|
| `PUT /item_upload/items/{id}` payload | Trap-capture one manual edit, diff it against the wardrobe item, then build `changePrice(itemId, newPrice)`. Verify the favouriter notification fires (and whether a ≥5% minimum applies) on one test item. |
| New messaging writes | Send one manual-mode message via `inquiries` and `replies` to a real favouriter. Confirm `transaction_id` and the anti-spam behaviour. |
| Seller offer flow | Send one offer via `POST /transactions/{tid}/offers` inside `seller_options` bounds and confirm it appears in the buyer's thread. |
| Buyer-offer events | Find how a buyer's offer appears in the conversation (`message_type`/`entity_type`) so the co-pilot can detect and answer it. |
| SSE event format | Open the stream in a tab and log event types for new message, offer and favourite. |
| Leaving feedback | Analyse the completed-order page's chunks for the feedback-submit endpoint. |
| CSRF rotation | Re-check the constant after Vinted's next deploy. Fall back to the trap automatically. |

---

## 9. Sources

- [Vinted Terms and Conditions (applicable from 08-10-2026)](https://www.vinted.co.uk/terms-and-conditions)
- [Vinted Help: making an offer / suggesting a price](https://www.vinted.co.uk/help/258-i-want-to-make-an-offer-or-suggest-a-different-price)
- [Vinted Help: how notifications work](https://www.vinted.co.uk/help/433-how-notifications-work)
- [Vinted Help: listing visibility](https://www.vinted.co.uk/help/57)
- [Fripio: price drop notification to favouriters (claims a 5% threshold, unverified)](https://fripio.app/blog/baisse-prix-notification-favoris-vinted-2026)
- [Which?: expert tips for buying and selling on Vinted](https://www.which.co.uk/news/article/expert-tips-for-buying-and-selling-on-vinted-ad7Pi9r6UddI)
- [Simply Business: how to sell on Vinted](https://www.simplybusiness.co.uk/knowledge/retail/how-to-sell-on-vinted/)
- [Post Office: how to sell on Vinted](https://www.postoffice.co.uk/mail/guides/how-to-sell-on-vinted)
- [Parcel2Go: boost your Vinted listings](https://parcel2go.com/content-hub/boost-your-vinted-listings)
- [Crosslist: does Vinted allow resellers](https://crosslist.com/blog/does-vinted-allow-resellers) (vendor claims about enforcement)
- [SellerAider: Vinted terms update](https://selleraider.com/vinted-terms-and-conditions-update/) (vendor view)
- Competitor feature sets: [Dotb](https://chromewebstore.google.com/detail/ancgmmmephcjikpmffmfinnlpamekedn), [VintHelper](https://addons.mozilla.org/firefox/addon/vinthelper/), [Relisto](https://chromewebstore.google.com/detail/akbbhcjcgnmmcnbaipelmjhhlblhkoae), [Vinkit](https://chromewebstore.google.com/detail/ifhgplgolgmppohjogpdidnnocmcpfdp)
