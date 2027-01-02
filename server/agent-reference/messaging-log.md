# Message log

Isomux keeps a line for each message that came in for an agent through WhatsApp, Discord, Telegram or Gmail, and what happened to it. Read it when the member asks why a message got no answer, or which ones reached nobody: `GET /api/messaging/log` (`messaging_log`), newest first.

You see the messages of the routes that are yours now. At Standard access or above, you also see every message of your manager's chats, also those that went to other agents. The log never shows you a message's text, a file's name, who wrote, or an email's subject: read a WhatsApp chat with `messaging_read` (page `messaging-apps`), or ask the member. `chat` is the member's name for the route.

`result` says what happened, and `reason` why:

- `waiting`: not with the agent yet. `gathering` (Isomux waits a few seconds for more, or for a file), `busy`, `signed_out`, `usage_limit` (`until` says when the agent goes on), `on_hold`, `agent_error`.
- `delivered`: the agent got it.
- `context`: it went along with a later message and woke nobody. The reason, when there is one, is that of `skipped`.
- `skipped`: a rule of the route left it out. `no_mention`, `bot` (another bot wrote it), `too_old` (over 24 hours old when it came).
- `unreadable`: the agent got it without its content. `download_failed`, `too_large`, `view_once`, `unsupported` (a location or a poll, for example).
- `refused`: the agent did not get it, or did nothing with it. `queue_full`, `usage_cap`, `stopped`, `agent_gone`, `killed`, `removed` (someone took it out of the queue), `route_gone`, `paused` (the member must sign in with their company again), `turn_failed` (the turn that had it ended in an error with no output), `restart`, `error`.
- `too_old`: Discord messages or emails from while Isomux was away that it did not read. One line stands for all of them. `read_failed`, `age_limit`, `page_limit`.

An email that one agent passed on to another has a line for each of them: `passedBy` names the agent that passed it on. `answer` is there when the agent replied: `draft` (it waits for the member), `approved`, `sent` (with no approval), `unknown` (it may have gone out), `in_gmail` (the member put it in Gmail as a draft), `maybe_in_gmail`. A route that no longer delivers adds no lines: Isomux does not see its messages. Nor does a chat with no agent.

## Route contract

| Method and route         | Request                                                                       | Success                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/messaging/log` | the query `problems=1`, `source`, `before` and `limit` (1 to 200, default 50) | `200 {items:[{id, source, app, chat, routeId, at, messageId?, agentId, agentName, result, reason?, until?, answer?, passedBy?}], nextBefore}`, with `at` in epoch ms |

`problems=1` gives only `refused`, `unreadable` and `too_old`. `source` is `whatsapp`, `discord:<bot id>`, `telegram:<bot id>` or `gmail`. For the next page, give `nextBefore` as `before`; `null` means that there is no more. A bad query returns 422 `invalid_request`.
