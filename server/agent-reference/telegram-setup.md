# Telegram setup

A privileged agent can connect your manager's Telegram bot and route its chats to their agents. A standard agent gets 403. To have a Telegram chat routed to an agent, open an action ask with a `telegram-route` step (page `route-asks`).

Your manager makes the bot in Telegram: they send `/newbot` to @BotFather and copy the token it gives. To connect the bot, open a request with `{"kind":"telegram-bot","reason"}` (page `variable-requests`). It takes no other field but `link`. Your manager types the token in the ask, so you never see it. The ask stays open while Telegram refuses the token, or while another member of the office has the same bot (one bot goes to one member). An Isomux notice names the bot when it connects. Errors: 403 `forbidden` for a standard agent, 409 `no_manager`, 409 `request_open` when your manager has an open request for a bot.

The bot sees a chat only after someone writes to it there: a private chat with the bot, or a group the bot was added to. In a group, Telegram's privacy mode (on by default) gives the bot only commands and replies to its messages. To get every message, your manager turns privacy mode off in @BotFather (`/setprivacy`) and adds the bot to the group again, or makes the bot a group admin. The chats the bot has seen are in `GET /api/telegram/chats`. A chat with no route reaches no agent.

A route has `{chat, name, agentId}`. `chat` is the chat id from the chats list. `agentId` is an agent your manager manages. Optional: `replyMode` (`read`, the default, `ask` or `bot`) and `prefix`, a line put before each reply. You cannot answer on a route on `read`; on `ask`, your manager approves each reply. A route on `bot` sends your replies at once with no Send step: choose it only when your manager asks for it. A route takes every message the bot sees in its chat, except bots' messages.

Safe example: `GET /api/telegram`. The other calls change your manager's Telegram.

## Route contract

| Method and route                       | Request                                  | Success                                                                   |
| -------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------- |
| `GET /api/telegram`                    | none                                     | `200 {id, username, name, addedAt, status}` or `null`, your manager's bot |
| `DELETE /api/telegram`                 | none                                     | `204`; the bot, its routes and its chats go                               |
| `GET /api/telegram/chats`              | none                                     | `200 [{chat, type, title, lastAt}]`, newest first, at most 50             |
| `GET /api/telegram/routes`             | none                                     | `200` your manager's routes                                               |
| `POST /api/telegram/routes`            | a route                                  | `200` the route                                                           |
| `PATCH /api/telegram/routes/:routeId`  | `{name?, agentId?, replyMode?, prefix?}` | `200` the route                                                           |
| `DELETE /api/telegram/routes/:routeId` | none                                     | `204`                                                                     |

`status` is `{state, since?}` with `connecting`, `connected` or `dead`, and `since` when the contact ended; a dead bot has `reason`: `token_refused`, `conflict` (another program reads this bot's messages) or `crash_loop`. On these routes, a route that is not your manager's is 404, a bad field or an agent your manager does not manage is 400, and a chat that has a route is 409.
