## What this adds

A Telegram channel, as a sibling of the existing WhatsApp and Discord ones: a
member pastes a bot token from @BotFather in **Integrations → Messaging**, and a
chat they route reaches an agent. Replies go back through the existing
`messaging_reply` dispatcher, which now dispatches by app instead of sending
every non-Discord draft to WhatsApp.

Telegram is the cheapest of the three channels to run: the connection is a
token, the transport is HTTPS long-polling, so there is no child process, no QR
handshake and no public URL.

## What the tests pin

The parts that actually broke while this office ran the same loop in scripts:

- **The offset moves only after the delivery.** Telegram repeats an update until
  the next `getUpdates` names a higher offset. A crash between the delivery and
  the write redelivers; the seen ring drops the duplicate. A refused delivery
  leaves the offset alone, so a message is never lost to a retry.
- **A tap is always answered.** Telegram spins an inline button until the bot
  answers the callback. The office answers first, then records the choice, and a
  card that no longer resolves answers "expired" rather than hanging. (A frozen
  card was the live bug that started this.)
- **A second poller ends the loop.** Two long pollers split one update stream,
  so a 409 stops the loop and the status says `conflict`; it does not retry into
  the split and does not quietly steal updates.
- **A refusal is not a retry.** 401 → `token_refused`, 429 → wait exactly
  `retry_after`, a run of network failures → `crash_loop`, rather than paging
  forever.
- **An unrouted chat reaches nobody.** A stranger who finds the bot is recorded
  under "chats seen" and nothing else.
- **Attachments are named and kept** beside the member's state, not left as a
  dangling Telegram file id.

## Shape

| File | Role |
| --- | --- |
| `shared/telegram.ts` | wire types, chat id and token shape, limits |
| `server/telegram/api.ts` | the five Bot API calls, with an injected `fetch`; every refusal becomes a kind |
| `server/telegram/transport.ts` | the long-poll loop as one explicit state (`idle`/`polling`/`backoff`/`dead`) |
| `server/telegram/inbound.ts` | update → delivery rules (stranger, dedupe, tap, edit, attachment) |
| `server/telegram/store.ts` | per-member state: bot, routes, offset, seen ring, attachments (0600, atomic) |
| `server/telegram/routes.ts` | route rules: one chat, one row; the agent must be the member's |
| `server/telegram/supervisor.ts` | one loop per bot; connect, disconnect, send |
| `server/telegram/replies.ts` | an agent's reply on a Telegram route |
| `server/routes/handlers/telegram.ts` | `GET/POST/DELETE /api/telegram`, `/api/telegram/chats`, `/api/telegram/routes` |
| `docs/telegram.md` | setup, guarantees, state, routes |

The bot token goes into a credential-store directory (`telegram`, excluded from
backups like `discord` and `whatsapp`) and never comes back out of a route.

## Scope, stated honestly

This slice sends an agent's reply directly, the way a WhatsApp route with
`sendDirect` does. The draft-and-Send step that WhatsApp uses (an ask the member
confirms) is a later slice; `POST /api/messaging/routes/:routeId/messages`
answers `telegram_no_draft` until it lands. The Integrations card is the
follow-up too: the routes are complete and tested, but the UI that drives them
is not in this PR, so the feature is not reachable from a browser yet.

## Verification

```
bun test server/telegram/ server/messaging/ server/test-support/routes-table.test.ts \
  server/backup.test.ts server/credential-store-paths.test.ts server/events/registry.test.ts
140 pass, 0 fail

bun run typecheck   # server, ui, shared clean; control-plane/web needs its own install
bunx eslint server/telegram shared/telegram.ts server/routes/handlers/telegram.ts server/messaging/replies.ts
clean
```

The poll loop, the API client and the inbound rules were first written and used
in a live office against a real bot (taps, edits, attachments, rate limits),
then ported here with the failures turned into tests.

Not run here: `bun run ci` (the pre-push hook) fails at `ci:web` in this
worktree because `control-plane/web` dependencies are not installed; the Linux
CI on the pull request runs it.
