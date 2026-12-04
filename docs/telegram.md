# Telegram

A member connects their own Telegram bot and sends chats to agents. Isomux
talks to Telegram with long polling, so the office needs no public URL, no
certificate and no inbound port: the server asks Telegram for updates.

## Connect a bot

1. In Telegram, talk to [@BotFather](https://t.me/BotFather), send `/newbot`,
   and copy the token (`123456789:AA…`).
2. In Isomux, open **Integrations → Messaging** and paste the token into the
   Telegram card. The office calls `getMe` to check it and stores it under the
   member's state, in a credential-store directory that backups skip.
3. Send any message to the bot. It appears under **Chats seen** even before a
   route exists: an unrouted chat reaches no agent.

## Route a chat to an agent

A route names a chat, a name the member sees in the transcript, and an agent.
A chat has at most one route: two agents in one chat would answer each other.
The route's prefix is optional and is put on every reply.

The first slice sends agent replies directly. The draft-and-Send step that
WhatsApp uses is a later slice; `POST /api/messaging/routes/:routeId/messages`
answers `telegram_no_draft` until it lands.

## What the transport guarantees

- **No lost message.** The update offset moves only after the delivery to the
  agent returned. A crash redelivers; the seen ring drops the duplicate.
- **A tap is always answered.** Telegram spins a button until the bot answers
  the callback. The office answers first, then records the choice, and a card
  that no longer resolves answers "expired" instead of hanging.
- **No stolen updates.** Two long pollers split one update stream, so a 409
  from Telegram ends the loop and the status says `conflict` instead of
  retrying into the same split.
- **A refusal is not a retry.** A 401 marks the bot `token_refused` and stops;
  a 429 waits exactly the `retry_after` Telegram sent; a run of network
  failures ends the loop as `crash_loop` rather than paging forever.

## State

`$ISOMUX_HOME/telegram/<userId>/`:

| File | What it holds |
| --- | --- |
| `bot.json` | the bot id, username and token (0600) |
| `routes.json` | the chats routed to agents |
| `offset.json` | the last update consumed |
| `seen.json` | the last 500 delivered update keys |
| `files/` | downloaded attachments, newest 20 kept |

A member's directory is removed when they disconnect the bot.

## Routes

| Method + path | What it does |
| --- | --- |
| `GET /api/telegram` | the member's bot and its status, never the token |
| `POST /api/telegram` | connect a bot: `{ token }` |
| `DELETE /api/telegram` | disconnect and delete the state |
| `GET /api/telegram/chats` | chats the bot has seen |
| `GET /api/telegram/routes` | the member's routes |
| `POST /api/telegram/routes` | `{ chat, name, agentId, prefix? }` |
| `PATCH /api/telegram/routes/:routeId` | `{ name?, agentId?, prefix? }` |
| `DELETE /api/telegram/routes/:routeId` | remove a route |

Every route is the caller's own (`user:self`): an agent cannot connect a bot,
and one member cannot route another's chats.
