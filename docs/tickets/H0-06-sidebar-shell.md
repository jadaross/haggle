# H0-06 · Sidebar shell: tabbed layout, Today view, safety status

**Phase:** 0 · **Effort:** M · **Depends on:** H0-01 (status API); reads H0-05's `leads` when available · **Blocks:** H1-04, H2-06

## Why
`content-script/sidebar.js` is a 1,522-line single view built around the favourites log. Phases 1–2 need room for Inbox, Pricing and more, and the user needs to see at a glance whether Haggle is acting, and what it *would* do in dry-run, to trust it and stay safe.

## Scope
1. **Split** `sidebar.js` into modules. Content scripts can't use ES `import`, so either:
   - list several files in `manifest.json` `content_scripts[].js` that share a `window.Haggle` namespace, **or**
   - inject one bundle produced by a tiny, dependency-free concat script (`scripts/build-sidebar.sh`).

   **Prefer the first option** (no build step).
2. **Tabs:** `Today` · `Leads` · `Inbox` (placeholder until H1-04) · `Pricing` (placeholder until H2-06) · `Settings`. Keep the Linen palette and the existing visual language.
3. **Today view:**
   - **Safety strip** (always visible at the top, from `guard.getStatus()`): kill switch state, breaker state with reason, quiet hours, "you're active/away", and today's budget used per type (e.g. "unsolicited 4/15").
   - **Needs you:** approval-queue items (the existing pending cards, generalised to any guard action type), each with approve, edit and discard.
   - **Would have done (dry-run):** the last 20 dry-run audit entries with "enable auto for this type" shortcuts. These shortcuts open a confirmation that explains the limits.
   - **Recent activity:** the last 20 executed audit entries.
4. **Leads tab:** the existing likes log, re-pointed at `leads` (H0-05). Rows show state, reason (e.g. `skipped: you_spoke_last`), item price and buyer feedback count.
5. **Settings tab:** the existing settings plus:
   - per-action-type mode selectors (`off / dry_run / approve / auto`)
   - quiet hours
   - budget overrides, which **can only be lowered** below the H0-01 defaults in the UI; raising them requires editing storage on purpose
   - floor %
   - persona text
6. **Messaging:** the sidebar talks to the SW only via `chrome.runtime.sendMessage` with typed messages (`{type:"GET_STATE"}` → full state snapshot; `{type:"APPROVE", id, text}`; …). Keep a single `STATE_UPDATED` broadcast.

## Out of scope
- The Inbox (H1-04) and Pricing (H2-06) contents.

## Acceptance criteria
- jsdom tests render each tab from a fixture state snapshot (no Vinted calls).
- The safety strip reflects every guard status field. Breaker open shows a red banner with a reset button that **only** works after a confirm dialog rendered in the sidebar (not `window.confirm`).
- The settings UI cannot raise budgets above the defaults (test).
- No behaviour regressions in approve/skip compared with today (test against H0-05's `leads.approve/discard`).

## Verification (user)
Open any vinted.co.uk page: the sidebar shows the tabs, Today shows the safety strip and dry-run entries from H0-05's soak, and the kill switch in the popup flips the strip immediately.

## Files owned
`extension/content-script/sidebar*.js`, `extension/content-script/sidebar.css` (if split out), `manifest.json` `content_scripts` entry, tests.
