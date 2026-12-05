# Haggle 2.0 tickets: Phases 0–2

Source plan: [`../revamp-plan.md`](../revamp-plan.md). API reference: [`../vinted-api.md`](../vinted-api.md).
Each ticket is self-contained so one agent can pick it up cold. **Read this README and `ground-rules` before starting any ticket.**

---

## Why Phase 0 exists: the current build is broken in specific ways

These were diagnosed on 5 Dec 2026 against the live site and code.

| # | Bug | Effect | Fixed in |
|---|---|---|---|
| B1 | `fetchItem` calls `extractItemFromRSC`, which is defined **outside** the function passed to `chrome.scripting.executeScript`. Only the injected function is serialised, so the call throws `ReferenceError` inside the page every time. | **Every item becomes a stub: price £0, no brand, size or description.** Claude writes generic messages, and the floor maths is meaningless (`floorPrice = 0`). | H0-03 |
| B2 | `fetchItem` first tries four item URLs that no longer exist (404/403), then downloads the 1.6 MB HTML page, for **every favourite**. | Wasted requests and a burst of 4xx errors per lead, which is exactly the pattern bot detection looks for. | H0-02, H0-03 |
| B3 | `lastMessageRole` and the pre-flight in `processNewFavourite` read `m.user_id` / `m.created_at`. Legacy v2 messages keep these in **`m.entity.user_id`** and **`m.created_at_ts`**. | Every message is classed as `"seller"`. Any thread with history is skipped as "you already messaged": follow-ups never send, and the "buyer replied" check never fires. | H0-04 |
| B4 | `processNewFavourite` calls `startConversation` (a **write**: `POST /api/v2/conversations`) at *poll time* for every favourite, even in manual mode and even if the message is never sent. | Creates conversation threads you never use. It's an unnecessary write per lead, a ban-risk signal, and possibly visible to buyers. | H0-04, H0-05 |
| B5 | The CSRF token only exists once Vinted's page has made a request that the main-world trap sniffed. Fresh tabs and background tabs often have none. | Requests go out without `X-CSRF-Token`, so they fail intermittently. | H0-02 (bundle constant `75f6c9fa-dc8e-4e52-a000-e09dd4084b3e` with the trap as override) |
| B6 | `fetchNotifications` tries `www…/api/v2/notifications` (404) first on every poll, plus three other dead URLs. | A 404 every 10 minutes, all day. | H0-02 |
| B7 | `expectedOffer = itemPrice * 0.80` is hard-coded. Combined with B1 (price 0), the "below floor" decision is noise. | "Approve below floor" mode doesn't work as intended. | H0-05 |
| B8 | If the send-time re-check throws, the code says "proceeding anyway" and sends. | Could message someone who already replied, or send twice. | H0-05 |
| B10 | `fetchNotifications` reads only `page=1&per_page=20`. The notifications API filters entries **after** paginating: `total_entries` counts all 47, but each page returns only the displayable favourites, e.g. 3 on page 1, 5 on page 2, 4 on page 3 at `per_page=20`. | Most favourites are never seen by Haggle. | H0-02 (paginate until an empty page) |
| B9 | No tests anywhere: no extension tests and no `backend/tests/`. | Regressions like B1 and B3 go unnoticed. | H0-00 |

---

## Ticket index

Effort: S ≈ ½ day, M ≈ 1–2 days, L ≈ 3–5 days (agent time).

### Phase 0: Foundations, fixes and ban-safety
| ID | Title | Effort | Depends on | Parallel with |
|---|---|---|---|---|
| [H0-00](H0-00-test-harness.md) | Test harness, fixtures and fake Vinted | S | — | everything |
| [H0-01](H0-01-safety-guard.md) | Safety guard: budgets, pacing, circuit breaker, kill switch, dry-run, audit | L | H0-00 | H0-02, H0-07 |
| [H0-02](H0-02-vinted-client.md) | Unified Vinted client (`lib/vinted-client.js`) | M | H0-00 | H0-01, H0-07 |
| [H0-03](H0-03-item-buyer-data.md) | Item and buyer data: wardrobe cache, JSON-LD, buyer trust | M | H0-02 | H0-04 |
| [H0-04](H0-04-messaging-port.md) | Messaging port to `messaging/main/*` + message normaliser | M | H0-02, H0-08 (writes) | H0-03 |
| [H0-05](H0-05-pipeline-scheduler.md) | Job scheduler and lead pipeline rewrite | L | H0-01, H0-03, H0-04 | H0-07 |
| [H0-06](H0-06-sidebar-shell.md) | Sidebar shell: tabbed layout, Today view, safety status | M | H0-01 | H0-03, H0-04 |
| [H0-07](H0-07-backend-v2.md) | Backend v2: data model, contract, prompts, tests | L | H0-00 | H0-01…H0-04 |
| [H0-08](H0-08-spike-live-writes.md) | **Spike (user-assisted):** verify the new write endpoints | S | H0-02 | — |

### Phase 1: Conversations (stop going silent)
| ID | Title | Effort | Depends on |
|---|---|---|---|
| [H1-01](H1-01-inbox-watcher.md) | Inbox watcher and conversation state store | M | H0-04, H0-05 |
| [H1-02](H1-02-next-action-engine.md) | Backend next-action engine (intent, reply, decision) | L | H0-07 |
| [H1-03](H1-03-item-fact-sheet.md) | Item fact sheet (seller knowledge base) | M | H0-03, H0-07 |
| [H1-04](H1-04-reply-copilot-ui.md) | Reply co-pilot: inbox tab, drafts, approve/auto-send | L | H1-01, H1-02, H0-06 |
| [H1-05](H1-05-offers-negotiation.md) | Offers: send, detect and answer buyer offers, negotiation policy, reserve | L | H1-01, H0-08 |
| [H1-06](H1-06-favourite-ladder.md) | Favourite follow-up ladder and multi-favourite bundling | M | H1-05, H0-05, H1-01 |

### Phase 2: Pricing (keep favouriters engaged)
| ID | Title | Effort | Depends on |
|---|---|---|---|
| [H2-01](H2-01-spike-price-edit.md) | **Spike (user-assisted):** capture the edit payload and build `changePrice` | M | H0-02 |
| [H2-02](H2-02-wardrobe-snapshots.md) | Daily wardrobe snapshots and item metrics | M | H0-03, H0-07 |
| [H2-03](H2-03-price-ladder-engine.md) | Price ladder engine (demand-aware rules) | M | H2-02 |
| [H2-04](H2-04-price-execution.md) | Price change execution job (peak timing, undo) | M | H2-01, H2-03, H0-01 |
| [H2-05](H2-05-private-first-drops.md) | Private-first drops (offer top favouriters before a public drop) | M | H2-04, H1-05, H1-06 |
| [H2-06](H2-06-pricing-ui-comparables.md) | Pricing tab and comparables | M | H2-03, H0-06 |

### Suggested agent waves
1. **Wave 1:** H0-00, then in parallel H0-01, H0-02 and H0-07.
2. **Wave 2:** H0-08 (you plus an agent), H0-03, H0-04, H0-06.
3. **Wave 3:** H0-05, H1-02, H1-03, H2-01 (you plus an agent).
4. **Wave 4:** H1-01, H2-02, then H1-04, H1-05, H2-03.
5. **Wave 5:** H1-06, H2-04, H2-06, then H2-05.

**User-assisted tickets** (H0-08, H2-01) need you at the keyboard with a logged-in Vinted tab. Agents can't log in, and live writes must be done once by hand before being automated.

---

## Ground rules (every ticket inherits these)

### Ban-safety: non-negotiable
1. **Every Vinted write goes through the guard** (`guard.run(action)` from H0-01). That covers messages, offers, price changes, reservations, conversation creation and `mark_as_read`. No direct `fetch` writes anywhere else. Code review rejects any write that bypasses it.
2. **New features ship in dry-run first.** Each automated action type has its own `mode: off | dry_run | approve | auto`, default `dry_run`. In dry-run the action is fully computed and logged to the audit log, and the Today view shows "would have…", but nothing is sent to Vinted.
3. **Default limits (all configurable, conservative):**
   - Unsolicited messages (buyer hasn't written to us): ≤ **3/hour, 15/day**, minimum gap **4 min**, plus random jitter of 5–30 min before each. This stays under the ToS §12 "5 or more Users" mass-messaging line.
   - Replies to buyers who wrote first: ≤ 20/hour, minimum gap 45 s, plus a human-ish delay of 1–6 min.
   - Seller offers: ≤ 10/day. Price changes: ≤ 5/day, minimum gap 30 min.
   - **Quiet hours** 23:00–08:00 local: no writes; reads are allowed at a reduced rate.
   - **Presence:** automated writes only if the user interacted with a Vinted tab in the last 12 h (tracked by the content script).
4. **Reads are budgeted too:** ≤ 30 Vinted API reads per 10 min per extension, poll intervals with jitter, no retry storms (max 1 retry with backoff), and **never probe speculative URLs**. Only endpoints listed in `vinted-api.md` may be called.
5. **Circuit breaker:** any 403, 429, DataDome challenge (HTML response where JSON was expected, a `datadome` redirect, or `x-dd-b` header), or Vinted error code `102`/`10` stops **all** automation for 24 h and notifies the user. Only the user can reset it, from the popup.
6. **No bulk, no relist, no paid actions.** Never delete or relist automatically (ToS §6), never buy bumps or spotlight, never favourite items, never follow users.
7. **Every write runs from the user's real tab** via `chrome.scripting.executeScript`, never from the service worker directly, a server or a hidden window.

### Engineering
- **Injected functions must be self-contained.** Anything passed to `executeScript` can only use its own arguments and browser globals (this is bug B1). The client in H0-02 provides one generic injected `request()` so feature code never writes injected functions.
- Extension: plain ES modules, MV3, no build step (keep it that way), and tests with **Vitest + jsdom**, set up in H0-00.
- Backend: FastAPI, SQLAlchemy async, Alembic migrations, and **pytest** (set up in H0-00).
- **Every prompt change bumps its `VERSION`** (existing convention).
- **Never commit real Vinted data.** Fixtures are synthetic and built from the shapes documented in `vinted-api.md`.
- Keep `CLAUDE.md` accurate. If a ticket changes something it documents, update it in the same PR.
- **Live verification:** agents may only use **read-only GETs** against vinted.co.uk, and only through a user-run browser session. Anything that writes to Vinted is the user's step, using exact instructions in the ticket.

### Definition of done (all tickets)
- Acceptance criteria met and tests pass (`npx vitest run` in `extension/`, `pytest` in `backend/`).
- No new write path bypasses the guard (`grep` check in H0-01's test).
- The ticket's "verification" section has been followed, with results noted in the PR description.
- Docs updated: `vinted-api.md` if new endpoint knowledge was gained, `CLAUDE.md` if the architecture changed.
