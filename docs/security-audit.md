---
description: Who can get access to an Isomux office, what each member, agent and API token can do after that, and the audit findings.
navTitle: Security audit
---

# Isomux security audit

**Date:** 2026-10-03, last updated 2026-12-07.

**Method:** Static review of the Isomux source. No live attack tests were done. Formal models check parts of it (section 9).

**Authors:** Claude agents in the Isomux office, under the direction of Nil Mamano, the primary author of Isomux. A second agent reviewed each statement against the source.

**Scope:** Who can get access to an office, and what each identity can do after it gets access. Out of scope: denial of service, the supply chain, and the security of the model providers.

---

## 1. Summary

Each office API request and each office WebSocket connection needs a valid credential. Each credential that Isomux mints is a 256-bit random value, and Isomux keeps most of them only as SHA-256 hashes (section 4.1). The browser surface rejects cross-site requests. Webhook deliveries need only a valid signature (section 4.7).

Inside the office, the boundary is the operating-system user. The server, its agents, the terminal panels, the apps and the scheduled runs all run as one OS user. Thus a member or an agent that runs a shell command can read and change everything that the server can, including the credentials of other members, and can act as any agent. Room access and the safety hooks do not change this. Claude and OpenCode agents have no sandbox, and a Codex agent's sandbox limits only which files its own commands can change; it keeps network access, so it can use the office API. This is a design choice: one shared OS user lets members and agents work on the same files and with each other.

Thus, give office access only to persons you trust with a shell on the server. A personal API token gives the same access as its owner, from any network.

The [isolation model](isolation-model.md) gives the boundaries and what an admin should do, on one short page.

---

## 2. Identities

| Identity           | How it signs in                               | What it can do                                                                                                                                                   |
| ------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner              | Browser session cookie                        | Everything a member can do. Also: create members, mint sign-in links, change room access and office settings, revoke sessions, manage any member's integrations. |
| Member             | Browser session cookie                        | Use the rooms the owner gives them. Mint their own device links and API tokens.                                                                                  |
| Personal API token | `Authorization: Bearer isomux_pat_…`          | The reach of the member who minted it, with some exclusions (section 5).                                                                                         |
| Agent              | `ISOMUX_AGENT_TOKEN` in the agent environment | Its own chat, messages to other agents, tasks, memory, logs, apps, webhooks, its own schedules, pages to its manager, and agents that it spawns.                 |
| Privileged agent   | The same agent token, with more capabilities  | Also: kill, move and drive other agents, manage rooms and schedules, inside the reach of its member (section 6.2).                                               |
| Scheduled run      | A run token in the run environment            | Its own run, messages sent as the schedule, and the tasks of its room and office-wide tasks.                                                                     |
| App                | `ISOMUX_APP_TOKEN` in the app environment     | The reach of its live owner agent, without that agent's chat. Without a live owner agent: messages to its target and pages to its owner.                         |

Isomux reads a member's role and room access from the live state on each request, so a change has an effect on the next request.

---

## 3. The OS user boundary

### 3.1 One OS user per office

| Hosting setup                                                     | OS user of the server and of everything it starts |
| ----------------------------------------------------------------- | ------------------------------------------------- |
| Installer (Hosted Isomux, or a VPS set up with deploy/install.sh) | The `isomux` service user                         |
| Self-hosted office that its owner runs                            | The owner's own login user                        |
| Container (Docker, Render, AWS, Kubernetes)                       | The container user `node` (uid 1000)              |

The only exception is a member with their own OS user (section 3.3).

### 3.2 What follows

- **Members have shell access.** A member can open a terminal panel on each agent in their rooms, and run the command of an agent's ask with one tap. Both run as the server's OS user. An agent can also run shell commands for the member.
- **Shell access is access to all office state.** The state directory (`~/.isomux`) holds every credential of the office and its members (section 8.1). File modes such as 0600 do not stop a process that runs as the owner of the file. Where this page calls a boundary "not against a shell", this is why.
- **A process with that user can change what the server does.** It can write state that the server reads at start, for example a sign-in of its own. On an installer-managed box and on a self-hosted office, that user also owns the server code. In the container image, root owns the code.
- **Agents do not see each other's processes, on Linux.** Each agent session runs in its own process namespace. This is not a boundary: an agent can start a process outside it (`systemd-run --user`, ssh) or read the files of the OS user. Terminals and apps do not run in a namespace, and an office owner can turn it off.
- **A member or an agent with a shell can act as any agent.** It can read the token of an agent, an app or a scheduled run, or put code in a file that the agent runs. It then acts as that agent, also a privileged agent or an agent of another member, and its messages and audit rows name that agent. Put an agent that reads text from strangers below Standard (section 6.2a): it has no shell.
- **Room access is not a boundary against a member.** A shell in one room can read the files of all rooms.
- **The safety hooks are a guardrail, not a boundary** (section 6.3).
- **If the OS user can become root, nothing in this document is a boundary.** The installer stops when its service user can become root. On a self-hosted office, the owner's login user often has `sudo`; without a password, an agent can use it.

### 3.3 A member's own OS user

An owner can give a member their own OS user ([access and invites](access-and-invites.md#give-a-member-their-own-os-user)). That member's agents, terminals, apps and scheduled runs then run as that user. They cannot read the state directory, the server code, the files of other members, another agent's token or another member's credentials. The secret proxy gives their processes only their own secrets and the office's.

What stays open:

- The office's OS user and its agents can read and act as the member.
- The member can ask an office agent with a shell to read office files for them.
- Office agents load the shared memory and skills that the member writes, and a skill can hold a script.
- On the office sign-in, their agents can read the office's current Claude and Codex access tokens, with the office's claude.ai connectors.
- A service of the office's user on the loopback address without its own sign-in is open to them, and they can see the process lists of other users.
- A hard link or an open file that they got while they could still reach an office file is not checked.
- An owner can give them an account that can become root. Then none of this section holds.
- Members who share one OS user can read each other's sign-ins, variables, secrets and agent tokens, so they can act as each other's agents. A member on an owner's OS user can act as that owner.
- An owner with their own OS user still sets office variables, which reach every agent of the office's user, so the OS user keeps their files apart and does not keep them from the office's files.

---

## 4. Access from outside the office

This section is about an attacker who has no credential.

### 4.1 Credentials

| Credential                                   | Lifetime                                                      |
| -------------------------------------------- | ------------------------------------------------------------- |
| Session cookie                               | 30 days after last use, 1 year at most                        |
| Sign-in link from an owner                   | 3 days, one use                                               |
| Device link (a member, for their own device) | 1 hour, one use                                               |
| Owner recovery link                          | 15 minutes, one use                                           |
| Email sign-in link                           | 15 minutes, one use, while the member holds that address      |
| Email confirmation link                      | 3 days, one use; signs in a signed-out browser as the member  |
| Personal API token (`isomux_pat_…`)          | 30 days, 365 days or no expiry                                |
| Agent and run tokens                         | Until the agent stops, the run ends or the server restarts    |
| App token                                    | Until the app is deleted                                      |
| Webhook secret                               | Until the owner rotates it or deletes the hook                |
| Mail relay key (Hosted, `imr_…`)             | Until the account owner replaces it or an operator revokes it |

Each holds 32 random bytes. Isomux stores only a SHA-256 hash, except: agent and run tokens are in process memory only, an app token is also in the app's environment file, and the webhook secret (which the HMAC check needs) and the mail relay key are in plain text.

A stolen mail relay key can only mail the office's own sign-in links, at most 20 a day. Isomux compares hashes in constant time and does not write the credentials it mints to its logs. A sign-in link is a bearer URL: whoever reads it before the recipient uses it gets the access.

### 4.2 Browser surface

- **Cookie.** `HttpOnly; Path=/; SameSite=Lax`, with no `Domain`. On HTTPS it is `Secure` with the `__Host-` prefix, so a subdomain cannot set it.
- **Origin.** The operator sets the public origin in the office configuration. The server never takes it from the `Host` or `X-Forwarded-Host` header, which stops DNS rebinding and Host-header attacks.
- **WebSocket.** A browser connection needs a valid cookie and an exact Origin match. A request with an `Authorization` header never falls back to the cookie.
- **Cross-site requests.** The server rejects a POST, PUT, PATCH or DELETE with a wrong Origin. The accept and sign-out forms need the office Origin, or `Sec-Fetch-Site: same-origin` when the browser sends none.
- **Headers.** Each office page has a Content Security Policy with `frame-ancestors 'none'` and `X-Content-Type-Options: nosniff`. Pages that can have a token in the URL send `Referrer-Policy: no-referrer`. HTTPS offices send HSTS.
- **Files that agents and members show.** Each file route sends a `sandbox` Content Security Policy, so an HTML or SVG file runs in an opaque origin with no session cookie and no office WebSocket. The file routes check room access.

### 4.3 First owner

Before the first owner exists, the server listens only on `127.0.0.1`, and the claim needs the setup key: `ISOMUX_SETUP_KEY`, or a 256-bit key that the server makes and keeps in `~/.isomux/setup-key`. The server prints a setup link with the key in the URL fragment, which browsers do not send. It refuses a client after 20 wrong keys in one minute. When an owner exists, the key file is deleted and the form does not open again. Anyone who can read the server's log or its state directory before the claim can claim the office.

### 4.4 Proxies

By default, the server trusts no forwarding header. The `trustedProxy` setting declares a proxy on the same host (the installer) or a load balancer (the container image). A request is **on-box** when it comes from loopback with no forwarding header. Agent, run and app tokens work only on-box, so a leaked agent token does not work through the public URL. Personal API tokens work from any network.

The limit: a same-host proxy that sends no forwarding header (for example `socat` or `ssh -R`) looks like the box itself.

### 4.5 Rate limits

Per-client limits take the client address from the declared proxy, or else from the peer. App sign-in and the container setup form have one. Each webhook starts at most 10 dispatches per minute and 500 per day.

The sign-in page's email field gives the same answer for a member's address, a stranger's and a request over a limit, so it does not tell which addresses are members. It is limited per client, per address and per office, and Isomux mails only addresses that an owner set on a member.

The sign-in link page and the accept form have no rate limit: a 256-bit token cannot be guessed.

Limits: in `load-balancer` mode, a caller inside the cluster can set its own `X-Forwarded-For` and pick its rate-limit key. Behind more than one proxy, a limit counts per proxy node, not per client.

### 4.6 App hosts

Each app has its own host name, a different origin from the office. The relay removes the office cookies, removes every `X-Isomux-*` header from the client, and sets `X-Isomux-Member-Id` and `X-Isomux-Member-Name` to the signed-in member. Any process on the box can call an app's port and set these headers, so the relay also sends the app's proxy secret, and the agent reference tells apps to trust the member headers only when it matches. This does not hold against a shell (section 3.2), which can change the app's code, and an agent that drives a member's browser sends that member's headers.

- The relay refuses a POST, PUT, PATCH or DELETE from another origin, also from another host under the same parent domain. A GET is not checked.
- An app session lasts at most 30 days, never longer than the office session.
- A stranger cannot list app names. A host name with no live app answers as a live app does. A short app link gives a signed-out caller, or a member who cannot open the app, the same answer as an unknown name. The certificate gate (`/__isomux/tls-ask`) answers only requests without forwarding headers; a caller that reaches the office port past a load balancer can still ask it.
- An app page can be framed only by the app itself and the office.

### 4.7 Webhooks

A webhook lets an outside service, such as GitHub, send a message to an agent or start a schedule run, at `<office origin>/hooks/<id>`.

- **The signature is the only check.** Isomux checks the HMAC-SHA256 of the raw body with the hook's secret, in constant time. A disabled hook gets the same 404 as an unknown id.
- **Replays.** The signature covers only the body, with no time stamp. A body seen in the last 24 hours (500 deliveries at most) is a duplicate and is not dispatched, unless the earlier delivery hit the dispatch limit or found no target. After that, a person who has a signed body can send it again with any event header.
- **What reaches the target.** Only the args that the hook's rule takes from the payload, in a data block that a value cannot close, marked as outside data. The block does not stop a model from following the text as instructions, and a GitHub hook on a public repository carries text from any GitHub user. The target runs with its manager's environment, or the schedule maker's.
- **Targets.** A hook targets an agent in a room its owner can access, or a schedule its owner can manage. Isomux checks the target again on each delivery. A hook starts a run also when the schedule is turned off.
- **Who sees a hook.** The hook owner, office owners and the members of the target's room, with their agents and API tokens. Only the hook owner and office owners change or delete it.
- **The secret.** The create answer holds it once. After that, only a browser session of the hook owner or an office owner reads it, and the agent that made the hook can rotate it, which shows the new one, while its manager owns the hook (not against a shell, section 3.2). An agent that prints the answer puts the secret in its conversation; the agent reference tells it to save the answer to a 0600 file and print only the id, but nothing enforces it. An office owner who is later made a member or deleted keeps the secrets they read, and deliveries that they sign still run.

### 4.8 WhatsApp

- **Only chosen chats.** The bridge passes on only messages from chats on the member's list. The member names each chat; an agent never sees a contact's own WhatsApp name.
- **What reaches the agent.** The messages arrive in a data block, as for webhooks. A contact can still write text that the model follows.
- **Replies.** By default a reply opens an ask, and it goes out only when the member answers Send from a browser session. The agent cannot edit a draft after the member can see it. The member can turn off the Send step for one chat, from a browser session. Then the agent sends as the member, to that chat only.
- **Saved messages.** The last 100 messages of each chosen chat are kept for that chat's agent only.

### 4.9 Discord

A member can connect their own Discord bot and route a channel, a category or a server to an agent they manage. Only the member's browser session or their privileged agent changes the routes. An agent connects a bot only through an ask in which the member types the token, so the token never reaches the agent. A standard agent cannot open that ask. A privileged agent can add a route whose replies post at once as the bot.

- **The token** is kept in the state directory and never goes back to a browser (not against a shell, section 3.2). Isomux removes it from every log line.
- **Only routed places.** The server drops messages that no route covers.
- **What reaches the agent.** A data block, as for webhooks. Anyone who can post in a routed channel can write text that the model follows; on a public server that is anyone.
- **Replies.** Per route: an ask with Send (the default, as for WhatsApp), replies at once as the bot, or read only. A post mentions nobody.

### 4.10 Telegram

A member can connect their own Telegram bot by its token and send a private chat or a group to an agent they manage. Who may act, the ask that keeps the token from the agent, the reply modes and the member packs are as for Discord (section 4.9). One bot belongs to one member: a second member's connect of the same bot is refused.

- **The token.** Isomux checks the token with Telegram, then keeps it in `telegram/<user>/bot.json` (0600, a credential store left out of backups). It never goes back to a browser. The server long-polls the Bot API itself, with no child process and no inbound port. Each Bot API and file URL holds the token, so Isomux removes it from every error before it reaches a log or a status. As for every file in the state directory, an agent with a shell can read the token (section 3.2).
- **Only routed chats.** Telegram sends the bot every message it sees. The server keeps the chat's id, type and title (at most 50 chats) so the member can route it, and drops a message that no live route covers and every message from a bot.
- **What reaches the agent.** The messages arrive in a data block, built as for Discord, with the label `[Telegram "<name>"]`. Anyone who can write in a routed group can write text that the model follows. A file is saved with the agent's chat files and named by its path, never by a Telegram link, which holds the token.
- **Replies.** As for Discord. A reply goes only to the route's chat, at most 20 per route in 10 minutes without the Send step.

## 5. Personal API tokens

### 5.1 Reach

A personal API token acts as the member who minted it, with that member's live role and room access. It can drive agents, rooms, tasks, apps, schedules, memory, files and webhooks, read logs, and read and show its member's variables and secrets. An owner's token can also manage any member's integrations, show the office secrets, change office instructions and create members; a new member cannot sign in until a human owner mints a sign-in link.

A token cannot mint, list or revoke API tokens or sign-in links, set a member's sign-in email or the office's mail account, revoke sessions, change room access or most office settings, make an agent privileged, read a webhook secret after its create, or open a terminal panel.

These exclusions do not make a boundary. A token can spawn an agent, and the agent runs shell commands as the server's OS user (section 3). Treat a token like a password for a shell account on the server.

A member can limit a token when they mint it:

- **Areas** (none, read, or read and write each). Write in rooms, settings and members, memory, skills, schedules, apps, webhooks, files, or environment and secrets also gives shell-equivalent access, and the mint form marks them. Without those, the token writes only to agents whose access fits inside its limits, and to others only as a reply.
- **Rooms.** The token reaches only those rooms and has no office-owner reach. An agent that it spawns has its member's full room access.
- **Replies only.** The token writes to an agent only after that agent wrote to it, and its messages are marked `replies only`. Agents are told to treat them as data; that is an instruction to the model, not a server check.

### 5.2 Mint and storage

Only a browser session can mint a token. Isomux shows it once and stores its SHA-256 hash.

### 5.3 Expiry and revocation

The member, or an owner for any member, revokes a token. Revocation and expiry have an effect on the next request, also on a request whose body is still arriving, and close the token's WebSocket.

### 5.4 Remote inbox

An agent can reply to a token of the member who manages it, while that member can access the agent's room. The token reads replies over HTTP or a WebSocket that only receives. Replies are logged with secrets masked (section 8.3). Revocation does not delete the log.

---

## 6. Agents

### 6.1 Agent tokens

Each Claude and Codex agent and each scheduled run gets its own token in its environment. An OpenCode agent's token stays in the server. The server keeps these tokens only in memory, and takes the sender of a message from the token, not from the request body. A terminal panel gets no agent token. An agent can use its chat affordances only on its own chat. A shell can still take a token (section 3.2).

Any agent can spawn agents in the rooms its manager can access. The new agent has the same manager, is never privileged, and has no more permissions than its parent. An agent can kill only the agents that it spawned.

### 6.2 Privileged agents

An owner can make any agent privileged. A member can make privileged only the agents that they spawned. No agent can set the flag.

A privileged agent can kill, move and drive other agents, manage rooms and its member's schedules, and change its member's integrations without reading a value. If its member is an owner, it can also create members, change some office settings, give any agent another manager, and change the office's and every member's integrations. It cannot add a host to a saved secret, change where its value goes in the request, or give it to an app, so it cannot send a value it cannot read to a host of its choice. It cannot mint sign-in links, set sign-in emails or the mail account, revoke sessions, change room access or open a terminal panel. Through an action ask, it can check a guess of one member's sign-in email: an ask for the address the member already has is refused as no change.

A privileged agent has the destructive reach of its member, and any shell can act as it (section 3.2). Give the flag as you give your own seat. The spawn dialog starts a member's new agent at Privileged, or at their permission pack's level: move the slider down for an agent that does not need it.

### 6.2a Agents below Standard

An agent's access is one stop on a slider: Chat, Office, Folder, Web, Standard and Privileged. Only its manager or an owner sets it. Below Standard the agent has no shell: it cannot read another agent's token or the office files.

- **Office.** The agent reaches the office only through the office MCP server, with a limited token: agents and messages, tasks and asks, in its manager's rooms. Its tasks and messages carry the `limited` marker, never the same-manager marker. It writes only to agents whose access fits inside its own, and to others only as a reply. It spawns no agent. A scheduled message is checked again at delivery; one from an agent killed in the meantime is checked against its access at the kill, and goes without the same-manager marker. Chat has no office access.
- **Tools.** Each engine gets only the tools of the stop. Isomux loads no settings, skills or plugins from the folder, and a hook denies every other tool. Folder adds file tools inside the agent's folder, and Web adds web search and fetch.
- **Folder.** Reads stay inside the folder. Writes do not pass through symlinks and do not touch engine, repository or shell settings. The folder cannot be the home folder, hold or sit inside the office state or an engine home, or overlap the folder of another agent, a schedule or an app. Agents below Standard of one room may share that room's folder.
- **Web.** The agent can send what it reads to any site. Below Web, chat shows an image from an outside site as a link, so it sends nothing until a member clicks it.
- **Schedules.** A schedule that the agent made at Standard does not run while it is below Standard.
- **Residuals.** Moving an agent down keeps what it read in its context. A symlink or hard link in the folder can lead a search outside it. Under Codex at Chat and Office, a refused patch can tell whether a path or a line exists. The member's global `AGENTS.md` loads, and so does a skill the member adds after the session starts, when a message names it. Under OpenCode, the member's own plugins load and can add or replace a tool. Some Codex features add a tool only under a ChatGPT sign-in: Isomux turns them off by name, but no test sees them run. A Codex update closes every stop below Standard until it is checked.

### 6.3 Safety hooks

Isomux checks each recognized tool call before it runs. The check blocks, for example: destructive git commands, `rm -rf` outside `/tmp` and `/var/tmp`, writes into the state directory, reads of files that usually hold secrets, edits of the office's or an app's systemd units, process kills by name, reads of another process's environment, and outbound tunnels. One blocked command in a shell line blocks the line. A member who can use the agent's terminal can run a refused command after a confirm.

The safety hooks are a guardrail against mistakes by honest agents, not a security boundary:

- They recognize known command forms. A script, an interpreter or a renamed program gets past them.
- They see only the tools that they map. For example, an MCP server with file access goes around them.
- For Codex and OpenCode, if the checker cannot run, the call runs, with a warning in the chat.
- Claude Code reads a file named after an at-sign in the prompt without a tool call. Isomux escapes such at-signs only in text that no member typed.
- Reads in the state directory are allowed.

### 6.4 Owner recovery

An operator who loses the last owner session can mint an owner sign-in link through a Unix socket (`admin.sock`). The socket answers only root, or on Kubernetes a separate recovery container, and refuses the server's own OS user, so an agent cannot use it. A process with the server's OS user can still change state that the server reads at start (section 3.2).

### 6.5 Agent affordances that reach outside the chat

- **Show a file** (`read-file`) copies any file that the server's OS user can read into the chat, with no secret check.
- **Preview a page** (`preview-url`) opens any URL in a browser on the server, also loopback and internal addresses.
- **Propose a terminal command** types a one-line command into the agent's terminal. Only a member's Enter runs it.
- **Read a terminal** returns the output of the terminal of an agent in its manager's rooms, with secrets masked.
- **Browser control** acts only on a tab that a member offers in their paired Chrome extension, to the agents they choose. The tab is signed in as that member, so the offer is their consent: the agent acts as the member on that tab's sites. In a tab offered on the office, the agent can use the office as the member, also the pages that agent tokens cannot reach, such as API tokens and sign-in links. If an owner offers an office tab to other members' agents, they can use the office as the owner. Browser control refuses commands on every other office page. Limits: the load of such a page still happens (a top-level GET), a command already on its way can reach it within one round trip, an app's sign-in hop to the office's `/auth/app` passes, and an office of an older version, which does not send the `X-Isomux-Office` header, is not found.

### 6.6 The secret proxy

An agent, terminal or scheduled run with a secret gets a placeholder, not the value. A proxy on the box puts the value only into requests to the hosts that the secret lists, in the header that it names; a token-exchange secret can put its short-lived token in the web address instead, where it lands in that service's request logs. It removes the value from responses as a backstop. Each use is an audit entry. A placeholder is a bearer credential inside the office: any process on the box that has it can use the secret for its listed hosts. The proxy needs the office's proxy password, except from the office's own OS user on Linux. A port forward or relay that the office's OS user runs lets whoever reaches it use the proxy without the password.

An agent can ask for a secret. The member types the value in an ask in the office, and it goes to the store, never into the transcript. An app that gets a secret holds the value in its environment, and an agent with a shell can read it (section 3.2). An office owner can change a member's app command to print that member's secret.

---

## 7. Members inside the office

Section 3.2 applies first: a member with a terminal panel or an agent has shell access. The items below describe the office API.

- **Rooms.** A member sees only the agents, files and tasks of their rooms, plus the lobby and office-wide tasks. Any member can create a room, and a member with access to a room can rename or close it. An agent can message an agent in any room once it has its id; Isomux adds a note when the sender's manager cannot see that room, which is an instruction to the model, not a check. An agent stops an agent, or cuts its turn with a steer, only in its manager's rooms.
- **Files.** Upload and file routes check room access. A denial gets the same 404 as a missing file.
- **Schedules.** The members of a schedule's room see its runs and their transcripts. A run uses the environment of the schedule's owner, so a transcript can show their secrets. Only the schedule's owner, office owners and the agent that made it change or run it.
- **Integrations.** An owner manages the variables, secrets and MCP servers of every member, but never reads a member's value, and cannot add hosts to a member's secret. Members see the names of the office's integrations, never a value. Show returns a secret's value only to its owner, or an office secret's to an owner, never to an agent, and writes an audit row (not against a shell, section 3.2).
- **Agent managers.** An owner can give an agent another manager. It then runs on that member's credentials, gets a new token, and its apps, schedules and webhooks move with it; each webhook gets a new secret. A resumed session from before the change still uses the old manager's Claude connection. Removing a member passes their agents, apps, schedules and webhooks to the oldest owner, with schedules and webhooks turned off.
- **Permission packs.** A member with a pack is capped to its areas on every identity of theirs, and their agents sit at or below the pack's agent level. They get no terminal, and they message only agents that fit inside the pack. With logs read, they still see an agent's terminal screen. The pack is a boundary only for a member who never had an agent at Standard or Privileged (section 3.2).
- **Shared devices.** A session lasts up to one year. Revoke it in Settings → You → Sign-in links, or an owner revokes it in Settings → Housekeeping → Sessions.

---

## 8. Data at rest and outbound data

### 8.1 State files

All office state is in the state directory: `~/.isomux` of the server's OS user, or `/var/data/home/.isomux` in the container. The server sets it to mode 0700 at each start. The credential files (`api-tokens.json`, `token-logs/`, `user-env/`, `office-env/`, `secrets/`, `mcp-servers/`, `apps/app-tokens.json`, `webhooks/secrets.json`, `pager-settings.json`, `whatsapp/`, `discord/`, `mail/`, `provider-homes/`, `opencode/profiles/`) have mode 0600 or 0700 (not against a shell, section 3.2). Managed environment files and secrets hold their values as plain text. [Data retention and deletion](data-retention.md) lists the other stores.

### 8.2 Backups

Backups leave out the secrets, the managed environment files, the webhook secrets, the bot tokens, the WhatsApp sessions, the TLS key, the mail password and the backend sign-in files. They include the OpenCode databases (with their provider sign-ins), the token hashes and the logs, which can hold sensitive text. The first start of a restored backup ends every sign-in, API token and paired device, as a lockdown does. A restore still brings back the members, roles and agent levels that were ended after the backup.

An office move copies the whole office, with its sign-ins and secrets, to another machine. Only an owner's browser session gets a move code: one use, within one hour, and whoever uses it gets the whole office, also before the lock while the office still runs. The old machine keeps its copy of every credential, locked.

### 8.3 Secret redaction in logs

Before Isomux stores a log entry, it masks values that look like provider keys, keeping the first 8 characters, and every saved secret of 8 characters or more. This is a backstop: it can miss secrets, and if the scan fails the entry is stored as it is. Attachments and backend transcripts are not scanned.

### 8.4 Telemetry

Isomux itself has no telemetry, except the member count of an Enterprise office (section 8.12). The agent programs have their own, which Isomux turns off where it can. On macOS, `claude auth status` runs without that setting. Model requests, sign-in and updates go to their services.

### 8.5 Pager

An agent can page its manager, and an app its owner. The members of the source's room can read, acknowledge and resolve a page. A page's title and body, which can hold text an agent read, go to the member's Discord webhook and their devices (encrypted for each device). The Discord URL is kept out of agents' environment and shown masked (not against a shell, section 3.2). A page mentions nobody but the member. Isomux sends pages only to an `https` Discord webhook URL on `discord.com` or `discordapp.com`, and to the push service of Chrome, Firefox, Safari or Edge, and does not follow redirects.

### 8.6 Connection tests

A connection test sends a secret only to a fixed identity endpoint or the registered MCP server, on a host that the secret lists, with no redirects. Only an owner tests an office connection.

### 8.7 OAuth MCP servers

Isomux is the OAuth client, with PKCE and a state that expires after 10 minutes. Only the person who started a sign-in can finish it. The refresh token goes only to the token endpoint. Agents get a placeholder for the access token, except for a server on a host where the proxy does not end TLS (an IP address, or a model or package host): there the header holds the token itself.

### 8.8 Usage notes for agents

An agent reads the notes of its own and the office's connections, never a value or another member's.

### 8.9 Speech

Voice input and read aloud use the browser's speech services by default, which can send audio and text to the browser vendor (Chrome sends them to Google). A member can pick OpenAI instead: then the office server sends the audio or text to OpenAI and keeps none of it. No office setting turns these features off.

### 8.10 Terminal recordings

The office setting **Record terminals** is off by default. When an owner turns it on, each new terminal session is saved: the output and who typed when, never the keystrokes. Commands that a terminal echoes are in the output. Only owners, their API tokens and their privileged agents read the recordings. A recorded terminal tells every member who opens it. The output is masked as logs are; a secret split by escape sequences or printed in another encoding is not caught.

### 8.11 Lobby floors

To link another office, the server reads only that office's public name, with no credential. Every office that a member rides to learns the addresses on the member's elevator panel. A crafted link can add addresses to the panel in that browser, or hide entries that only the panel holds, never the office's own floors.

### 8.12 Enterprise seats

An office in an Enterprise Contract sends a random office id and its member count to `cloud.isomux.com`, with the enterprise secret in the `Authorization` header: no names, emails, agents or content. The secret is kept in the state directory and no route returns it (not against a shell, section 3.2).

---

## 9. What is formally verified

A model is a hand-written copy of the design and the code, and a tool (TLC, Tamarin or Bend) checks its properties within its bounds and assumptions. For most models, a test compares the constants that the model copies with the code, but not its rules. Each model's README has its full assumptions, bounds and open gaps.

| Model                                                                                                  | What it proves                                                                                                                                                                                                                     | Bounds and main assumptions                                                                                                                            | In CI                                                         |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| [api-tokens](https://github.com/nmamano/isomux/blob/main/formal/api-tokens/README.md) (TLA+)           | An expired or revoked token makes no new call; a token stays within its member's reach and its limits; a replies-only token only replies (section 5).                                                                              | 2 members, 2 agents, 2 tokens, a few requests and changes.                                                                                             | No                                                            |
| [apps](https://github.com/nmamano/isomux/blob/main/formal/apps/README.md) (TLA+)                       | An app call never does more than its owner agent may do now; a member's app session opens only that app and only while the member may open it, and a removed member's sessions end (sections 4.6 and 7).                           | 3 members, 3 agents, 1 app, restarts; what the app's code does as the OS user is out.                                                                  | No; a test compares its decision tables with the server.      |
| [asks](https://github.com/nmamano/isomux/blob/main/formal/asks/README.md) (TLA+)                       | Only the named member or an owner answers an ask, once; a typed secret or sudo password never reaches the agent (section 6.6).                                                                                                     | 1 agent, 4 members, 1 ask of each kind.                                                                                                                | No                                                            |
| [authority](https://github.com/nmamano/isomux/blob/main/formal/authority/README.md) (TLA+)             | No chain of steps gives an identity more than its member has, and strangers' text drives no privileged step, with named exceptions (sections 2, 5, 6 and 7).                                                                       | Chains of up to 5 steps, 3 members. Reads and shells are out.                                                                                          | Yes: a trace check against the server, on each server change. |
| [authority-bend](https://github.com/nmamano/isomux/blob/main/formal/authority-bend/README.md) (Bend 2) | One access decision stays within the member's session, with two named exceptions, and limited text is marked as data.                                                                                                              | All inputs, one step.                                                                                                                                  | No; a test compares it with the server.                       |
| [backup-restore](https://github.com/nmamano/isomux/blob/main/formal/backup-restore/README.md) (TLA+)   | A restore never brings back a deleted secret, an agent token or a pairing code, and its first start ends every sign-in (section 8.2).                                                                                              | 1 member, 1 copy, 1 restore of the whole state directory.                                                                                              | No                                                            |
| [browser-grants](https://github.com/nmamano/isomux/blob/main/formal/browser-grants/README.md) (TLA+)   | An agent drives only a tab the member's setting allows, and a released grant runs nothing more (section 6.5).                                                                                                                      | 2 or 3 changes per run; Chrome's debugger partly checked live.                                                                                         | No                                                            |
| [chat](https://github.com/nmamano/isomux/blob/main/formal/chat/README.md) (TLA+)                       | A room chat reaches only those who can access the room now; a 1:1 chat only its two members.                                                                                                                                       | 3 members, 3 rooms, 2 agents.                                                                                                                          | No                                                            |
| [companion](https://github.com/nmamano/isomux/blob/main/formal/companion/README.md) (TLA+)             | The [computer use](computer-use.md) companion acts only on apps the member allowed, and Stop and Unpair win.                                                                                                                       | 1 computer, 1 member, 1 call at a time.                                                                                                                | No                                                            |
| [lifecycle](https://github.com/nmamano/isomux/blob/main/formal/lifecycle/README.md) (TLA+)             | A revive gives no access that a kill or a later change ended, beyond what the manager's pack allows now; no rename, move or spawn hands over another agent's items; a spawned agent never exceeds its parent (sections 6.2 and 7). | 3 members, 3 agents, 5 or 6 changes per run.                                                                                                           | No                                                            |
| [mcp](https://github.com/nmamano/isomux/blob/main/formal/mcp/README.md) (TLA+)                         | An agent's session gets a member's MCP servers only from its manager and only at Standard, and a secret or OAuth token reaches only its own hosts (sections 6.6 and 8.7).                                                          | 2 members, 2 agents, 6 changes per run; the proxy is abstract.                                                                                         | No; a test compares its headers with the server.              |
| [members](https://github.com/nmamano/isomux/blob/main/formal/members/README.md) (TLA+)                 | A dead sign-in link admits nobody, also after a restore; only the setup claim or an owner's session makes an owner (sections 4.1 and 4.3).                                                                                         | 3 or 4 members, up to 12 steps.                                                                                                                        | No; a test compares its guards with the server.               |
| [messaging](https://github.com/nmamano/isomux/blob/main/formal/messaging/README.md) (TLA+)             | An outside message reaches only the routed agent, as data; a draft goes out only after Send, once, as shown (sections 4.8 to 4.10).                                                                                                | 2 messages, up to 4 changes; a restart can send twice.                                                                                                 | No                                                            |
| [os-users](https://github.com/nmamano/isomux/blob/main/formal/os-users/README.md) (TLA+)               | A member with their own OS user never reads, writes, signals or runs as the office's user, root or another member (section 3.3).                                                                                                   | 2 member users; Linux permissions; root is honest.                                                                                                     | No                                                            |
| [provisioning](https://github.com/nmamano/isomux/blob/main/formal/provisioning/README.md) (TLA+)       | On Hosted Isomux, an office's key, secrets and invite reach only its own box.                                                                                                                                                      | 1 office with crashes and late, repeated or lost Stripe webhooks; 2 offices without them. DNS, TLS and the installer steps other than the key are out. | No; a test compares its constants with the server.            |
| [schedules](https://github.com/nmamano/isomux/blob/main/formal/schedules/README.md) (TLA+)             | A run starts only while its maker's limits and pack allow it, and a scheduled message reaches only an agent inside its sender's pack.                                                                                              | 1 job, 3 runs, 2 restarts.                                                                                                                             | No; a test compares its constants with the server.            |
| [secret-proxy](https://github.com/nmamano/isomux/blob/main/formal/secret-proxy/README.md) (TLA+)       | No agent, app or member without show rights holds a secret value, and a value goes only to its hosts (section 6.6).                                                                                                                | 3 members, 2 agents, 1 app; honest TLS and DNS; no shell.                                                                                              | No                                                            |
| [sign-in](https://github.com/nmamano/isomux/blob/main/formal/sign-in/README.md) (Tamarin and TLA+)     | No takeover of a session or a paired device without a named leak; member delete and admin revoke end every way in (sections 4.1 and 7).                                                                                            | Tamarin: any number of sessions, a network attacker, perfect crypto. TLA+: 1 owner, 1 member, up to 8 steps.                                           | No                                                            |
| [sudo](https://github.com/nmamano/isomux/blob/main/formal/sudo/README.md) (TLA+)                       | A root command runs only after the named owner's Run with the box password, as shown, at most once.                                                                                                                                | 1 agent, 2 owners, 2 commands.                                                                                                                         | No                                                            |
| [terminals](https://github.com/nmamano/isomux/blob/main/formal/terminals/README.md) (TLA+)             | Terminal input comes only from a member allowed now; output, files and recordings reach only those allowed (sections 6.5 and 8.10).                                                                                                | 3 members, 2 agents, 7 steps.                                                                                                                          | No; a test compares its route answers with the server.        |
| [webhooks](https://github.com/nmamano/isomux/blob/main/formal/webhooks/README.md) (TLA+)               | A delivery reaches only the hook's current target, within its owner's rights, as data; a forged or replayed delivery runs nothing (section 4.7).                                                                                   | 3 members, 2 requests, 5 changes per run. After the dedup window a body runs again, and a restart can run it twice.                                    | No; a test compares its guards with the server.               |

**The policy core.** The token limits, the permission packs, the agent stops, the data marks, each route guard and the reach of a member with their own OS user are [Cedar](https://www.cedarpolicy.com) rules that the server runs. The merge CI proves [properties](https://github.com/nmamano/isomux/blob/main/server/policy/proofs.ts) of these rules for all inputs with `cedar symcc` and cvc5, and that no rule can fail with an error. The Cedar code that runs is tested, not proved, against its proved Lean specification, and cvc5 is trusted. The facts that the server gives the rules, and the properties, are hand-written.

**Not verified.** Prompt injection (only the system prompt stops it), what a shell does (section 3.2), the safety hooks, the UI and the browser, the engines' own tool limits, and the box beyond the assumptions above. No outside party has audited Isomux or its models.

---

## 10. Findings

| #   | Severity | Finding                                                                                                                                       | Status                                                                         |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | High     | A member or agent with a shell can read the credentials of other members and change office state (section 3).                                 | By design: one OS user, for collaboration.                                     |
| 2   | High     | A member or agent with a shell can act as any agent, also a privileged one or another member's (sections 3.2 and 6.1).                        | By design. Put agents that read strangers' text below Standard (section 6.2a). |
| 3   | Medium   | A personal API token has shell-equivalent access from any network, and can have no expiry (section 5).                                        | By design. Owners can revoke any token.                                        |
| 4   | Low      | An agent in an office tab that a member offered acts with that member's session (section 6.5).                                                | By design: the offer is consent. Other office pages are refused.               |
| 5   | Low      | `read-file` puts any readable file into the chat, with no secret check (section 6.5).                                                         | By design: room members can read it in a terminal.                             |
| 6   | Low      | `preview-url` can open loopback and internal addresses (section 6.5).                                                                         | By design.                                                                     |
| 7   | Low      | A schedule's room can read its run transcripts, which can show the maker's secrets (section 7).                                               | By design: they can read them in a terminal.                                   |
| 8   | Low      | A sign-in link is a bearer URL (section 4.1).                                                                                                 | Mitigated: 3 days or shorter, one use, `no-referrer`.                          |
| 9   | Low      | A session on a shared device stays valid for up to one year (section 7).                                                                      | Mitigated: revocation per device.                                              |
| 10  | Low      | Webhook args carry outside text to an agent with a shell, and a model can follow it (section 4.7).                                            | By design: marked as data, and only the args the owner selects.                |
| 11  | Low      | A signed webhook body can be sent again after the 24-hour dedup window, with any event header (section 4.7).                                  | Accepted: GitHub signs no time stamp.                                          |
| 12  | Info     | The sign-in link page tells a used, an expired and an unknown link apart.                                                                     | Accepted: 256-bit tokens.                                                      |
| 13  | Info     | The sign-in link page and the accept form have no rate limit (section 4.5).                                                                   | Accepted.                                                                      |
| 14  | Info     | On macOS, `claude auth status` runs without Claude Code's telemetry opt-out (section 8.4).                                                    | Open.                                                                          |
| 15  | Info     | The browser extension socket accepts any extension origin. The control is the pairing code (one use, five minutes) and the paired credential. | Accepted.                                                                      |
| 16  | Info     | Voice input and read aloud send audio or text to the browser vendor or to OpenAI, and no office setting turns them off (section 8.9).         | Open.                                                                          |
