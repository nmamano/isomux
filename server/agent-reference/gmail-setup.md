# Gmail setup

A privileged agent can route your manager's Gmail to their agents. A standard agent gets 403. Only your manager can connect the mailbox, in Integrations › Messages: Google asks them to sign in.

Isomux reads the mailbox every 5 minutes with read access only. Nobody can answer, change or delete an email through it. An email that no route takes reaches no agent and has no line in the message log: the status counts it in `others`.

A route has `{name, agentId, match}`. `agentId` is an agent your manager manages. Email is text from strangers, and the sender can be forged: choose an agent below Standard. `match` is one of:

- `{"kind":"sender","value"}`: an address, or a domain with its subdomains.
- `{"kind":"label","labelId","name"}`: one of the labels in `GET /api/gmail/labels`.
- `{"kind":"tab","tab"}`: `primary`, `updates`, `promotions`, `social` or `forums`, as Gmail shows it to your manager.

An email goes to one route: the sender's, else a label's, else a tab's. A dead route keeps its emails: they show as `refused` and go to no other agent.

Safe example: `GET /api/gmail`. The other calls change your manager's Gmail routes.

## Route contract

| Method and route                    | Request                     | Success                                                                                                                         |
| ----------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/gmail`                    | none                        | `200 {address?, connectedAt, keyType, status, lastCheckAt?, lastEmailAt?, others, heldBack?}` or `null`, with times in epoch ms |
| `DELETE /api/gmail`                 | none                        | `204`; the key, the routes and the log of the emails go. What is in the agents' chats stays                                     |
| `GET /api/gmail/labels`             | none                        | `200 [{id, name}]`                                                                                                              |
| `GET /api/gmail/routes`             | none                        | `200` your manager's routes                                                                                                     |
| `POST /api/gmail/routes`            | a route                     | `200` the route                                                                                                                 |
| `PATCH /api/gmail/routes/:routeId`  | `{name?, agentId?, match?}` | `200` the route                                                                                                                 |
| `DELETE /api/gmail/routes/:routeId` | none                        | `204`                                                                                                                           |

`status` is `{state}`: `connecting`, `connected`, `no_contact` (`since`, and `until` when the day's limit of Google is used up) or `dead` with `reason`: `signed_out`, `key_deleted` or `admin_policy`. `heldBack` counts emails that Google did not give. A dead route has `dead`, for example `agent_gone` or `label_gone`. A route that is not your manager's is 404, a bad field or an agent your manager does not manage is 400, and no mailbox, or a match that another route has, is 409.
