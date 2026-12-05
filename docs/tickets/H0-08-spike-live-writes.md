# H0-08 · Spike (user-assisted): verify the new write endpoints

**Phase:** 0 · **Effort:** S · **Depends on:** H0-02 · **Blocks:** enabling `auto` for any messaging or offer type; informs H0-04 and H1-05

## Why
Every Vinted write endpoint in `vinted-api.md` §4 and §7 comes from **bundle source only**. None has been exercised. Before Haggle automates anything, each write must be done **once, by hand, by the user**, with the request and response captured, so the implementation matches reality and we know the side effects (e.g. whether `inquiries` makes a visible empty thread).

**Agents must not perform these writes.** The agent's job is to prepare the console snippets, then turn the user's captured results into fixtures and doc updates.

## Agent prep
1. Add `self.debugWrite(name, args)` to the SW. It runs a single write through `vinted-client.request` **bypassing** the guard's mode check (but still respecting the breaker and kill switch), and prints the full response with status and headers. It only exists while `settings.debugWrites === true`, which the user sets by hand.
2. Write the exact snippets below into the PR description for the user.

## User steps (≈15 minutes, one real buyer each, ideally a friend's account or a buyer you'd message anyway)

| # | Action | Snippet | Capture |
|---|---|---|---|
| 1 | Open a conversation about one of your items with a favouriter | `await self.debugWrite("openInquiry", {itemId:"…", buyerId:"…"})` | Response JSON. Does the buyer see an empty thread before any message? (Ask the friend, or check the Inbox UI.) |
| 2 | Send one message in it | `await self.debugWrite("sendReply", {conversationId:"<uuid from #1>", text:"Hi! Still available if you're interested"})` | Response JSON, including any `read_after_write_token` |
| 3 | Read the thread back | `await self.debugConversation("<uuid>")` | Confirm the message shows with your sender id |
| 4 | Send a seller offer | `await self.debugWrite("sendOffer", {transactionId:"<tid from #1>", price:"<within seller_options>", currency:"GBP"})` | Response. How does it appear in the thread (`message_type` / `entity_type`)? |
| 5 | Optional, with a friend: friend makes an offer on your item | — (friend uses the Vinted UI) | Run `debugConversation` and record how a buyer offer appears, plus the `offer_request` id field. Needed by H1-05. |
| 6 | Mark read | `await self.debugWrite("markRead", {conversationId:"<uuid>"})` | Status |

After each step, check the Vinted UI looks normal and note any warning banners.

## Agent follow-up (after the user pastes results)
- Turn the responses into **anonymised** fixtures (replace ids, names and text) under `extension/test/fixtures/live/`.
- Update `vinted-api.md` §4 and §7 from 📦 to ✅ with the confirmed request and response shapes.
- Set the `messagingApi` default in H0-04 (`main` if steps 1–3 worked, otherwise `legacy`).
- Record any surprises as follow-up tickets.

## Acceptance criteria
- Each step is marked confirmed, failed or skipped in `vinted-api.md`, with the date.
- Fixtures are committed with no real personal data.
- `debugWrite` is removed, or permanently gated behind `debugWrites` (default false), and covered by a test that it's unreachable when the flag is off.
