# Agent-built apps

> Status: direction, not a build plan (2026-08-05). Idea: Nil. Written up by
> Isomux Brainstormer.
> Companion reading: `port-proxy-design.md` (the transport and auth layer this
> sits on, and which this changes in two places), `hosted-isomux-design.md`
> (domain shape), `server/identity/tokens.ts` (the token model).

## The idea

Today an agent's useful output is a conversation. Sometimes it builds a web app,
serves it on a port it picked, and tells the member to go look. The app dies when
the session ends, the port is folklore, and nothing outside that chat knows the
app exists.

The direction: an office is not just agents, it is the agents plus the apps they
run for you. An agent builds an app, registers it with isomux under a name, and
isomux runs it as a service from then on. It has a stable URL you can open from
any device, it survives the agent that built it, and it can message that agent
when something happens inside it. The loop closes: the agent builds the app, the
app tells the agent what users did, the agent acts on it.

That is a different product sentence than "chat with several agents at once".

## What has to exist

### 1. An app registry, and isomux owns the ports

An agent does not pick a port. It registers an app - name, start command, working
directory - and isomux allocates the port and passes it in as `$PORT`. The
registry maps name to port; nothing else needs to know the number.

This deletes a live problem rather than adding a feature. The agent system prompt
currently tells agents to "pick an uncommon port and keep it" because several
agents share a box and collide on 3000 and 5173. Allocation from one place ends
that.

**Prior art: portless** (`vercel-labs/portless`, Apache-2.0, a Vercel Labs
experiment). It is this exact mechanism for local development: an HTTPS reverse
proxy holding a hostname-to-port route table, allocating the port itself and
passing it in as `$PORT`, so you open `https://myapp.localhost` and never think
about a number. Worth reading before building this section, and the license lets
us borrow from it with attribution. The detail most worth taking is flag
injection - allocating the port is the easy half, and frameworks that ignore
`$PORT` need a `--port` argument injected per framework, which is knowledge
otherwise rediscovered one framework at a time.

Reference rather than dependency, and the disqualifying reason is topological
rather than a matter of taste: portless binds 443 with its own local CA, and on
an isomux box Caddy owns 443 and terminates TLS for the office. Supporting
reasons: it is CLI-only with no documented library API, it needs Node 24 where
isomux runs Bun, and it is pre-1.0 with a state directory format its README says
may change between releases, which is a poor foundation with self-hosters to keep
working. Its TLS and naming model is also the half we cannot use at all: a
`.localhost` name and a locally trusted CA resolve on the machine running the
browser, and the problem this design exists to solve is a phone reaching a box in
another country. That is what section 4 is for.

### 2. A supervisor, so apps outlive sessions

Apps are systemd user units, generated and owned by isomux. Agents never write
unit files; they call an API and isomux writes, starts, and enables the unit.

Systemd over an isomux-managed child process because it brings restart policy,
journald logs, reboot survival, and cgroup resource limits for free. Resource
limits are not a nicety: on hosted, one customer's runaway app is the failure
mode, and `MemoryMax` plus `CPUQuota` per app is the answer already used for the
daemon itself.

User units are not free on every install, which is the one thing this transport
costs. A tailnet box that runs isomux itself with `systemctl --user` already has
everything. A box built by `deploy/install.sh` does not: isomux runs there as a
system unit under a service account nobody logs into, so logind never starts
that account's user manager and `systemctl --user` has no bus to reach. The
installer therefore enables linger for the account and gives the service
`XDG_RUNTIME_DIR=/run/user/<uid>` through a drop-in, then checks the bus answers
before reporting success; the dependency sync the updater runs from the target
release applies the same to boxes installed before apps existed.

Linger is also where the boundary really sits. "Agents never write unit files"
above is the API, not an enforced rule: agents run as the account the units
belong to and can write `~/.config/systemd/user` themselves, and with linger on
whatever they put there survives logout and reboot exactly like a registered app
does. Enforcing the sentence would take a separate Unix identity for the
supervisor, which the user-unit transport does not have.

Surface: an Apps tab beside Cronjobs - name, state, restart count, a thumbnail
the agent uploads, logs, start, stop, archive and delete. Cronjobs are the precedent for "a thing isomux runs that is not an
agent"; apps are the second one.

### 3. Ownership: apps belong to the user, not the agent

An app that dies with its author is a demo. The registry entry is owned by the
user; the agent that built it is attribution and a default message target. Kill
the agent, the app keeps running. Retarget or orphan its messages.

**This contradicts `port-proxy-design.md`**, which has shares expire in hours and
die with the agent. That rule is right for its case (a scratch dev server exposed
for a look) and wrong for this one. Both should exist: ephemeral shares keep the
short leash, registered apps do not.

### 4. Naming and access

Reuse the transport already designed. A registered app gets a stable hostname on
the per-customer wildcard the hosted design already provisions
(`*.apps.<name>.isomux.app`), so `hello.apps.nil.isomux.app` needs no new
certificate work. Whether to flatten that to `hello.nil.isomux.app` is cosmetic,
and costs a reserved-name list so an app cannot claim `www` or `api`.

**Shipped flat** (Nil, 2026-08-06): an app answers at `hello.<office host>`,
with no `apps.` tier and the reserved-name list guarding the office namespace.
The parent domain is derived from the office's public origin - there is no
configuration key - so an office published over https has app hostnames the
moment its DNS and terminator carry them.

Hosted readiness now proves that an unguessable, instance-stable child name
resolves only to that office's IPv4 address, with no AAAA answer, before the
office becomes ready. This is the same `verify_https` step that already waits
for the manually created office A record. The operator creates the office A and
wildcard A records together; an earlier negative lookup can otherwise stay
cached while the ticker retries, whose backoff caps at five minutes.

Per-app origin rather than per-user path (`nil.isomux.app/hello`) for the two
reasons already argued in the port-proxy doc: the app sees itself at the root so
frameworks do not break, and one app's compromise does not reach a sibling app's
storage. The office session cookie is host-only and never reaches either.

Access is the existing office login through the same handshake. Logged into
isomux on your phone, apps just work; no per-app password, no tailnet
requirement. That is also the honest limit of the privacy question: apps are
private to the office members who can already see the agent's room, except an app
that an office owner made public ("Public apps" below).

**Second contradiction with `port-proxy-design.md`**: it forbids recycling
hostnames, because origin state can survive deletion. Nil accepted that state as
the smaller harm than permanently losing a wanted URL (2026-08-15). Deleting an
app frees its name and port, and a later registration of that name reuses the
lineage's most recently issued hostname. Existing generated labels do not move;
if a rollback issued `hello-g2`, later versions keep `hello-g2`.

Safety is server-held registration identity, not browser cleanup. Every
registration advances a persisted registration generation. Mint codes, app
sessions, HTTP relays and both WebSocket legs bind the hostname label and that
generation. Delete stays synchronous: stop and remove the unit, close in-flight
routes, purge codes and sessions, revoke the persistent app API token, and only
then remove the registry row so the name and port become reusable. This order
also makes a partial delete safe to retry. The code and session maps are
in-memory and disappear on restart; that fact is required by the legacy-state
identity derivation. Persisting either map later requires revisiting the
derivation.

A pre-auth response sends no `Clear-Site-Data` after reuse: the response must be
the same for a missing label and a live one (PM ruling, 2026-10-03). Surviving
origin state is the accepted tradeoff for never losing a wanted URL. The filesystem has a separate rule: delete moves the data
directory to `apps/data/.retired/<name>-<deletedAt>`, so the replacement starts
with an empty directory.

### 5. Apps message their configured agent

isomux starts the app, so it injects a scoped token the same way agents get
theirs (`ISOMUX_APP_TOKEN`). The app's server side holds it; browser JavaScript
never sees it. Capability: message the agent its owner configured, touch its own storage,
nothing else - not spawning agents, not the task board, not other agents' logs.
Before targets were configurable, an app registered by a person always answered
`409 no_target`. Its owner can now configure an agent.

Since 2026-10-18 (Nil, task c0204eb6) an app token has the reach of its live
owner agent (`createdByAgentId`, with the app owner as manager), read on each
request, and a message may name `targetAgentId`. The identity stays scope
`app`, so writes name the app. Routes that would record a member or act as the
agent stay refused; the list is in the apps agent reference. Without a live
owner agent the app keeps the two capabilities above.

While the owner agent is below Standard, the app also has that agent's token
limits and stop (`Identity.ownerAgent`): they cut every route it inherits, a
chosen `targetAgentId` (agents write, and the pack rule's fit), the data mark
on its tasks, and which tasks it may change (only the agent's own). The app's
own routes (auth guard `appScope`) stay open, as for an app without a live
owner agent.

Three things this needs that agent tokens do not:

- **Persistence.** Agent tokens are in-memory only, justified by the fact that a
  server restart kills every subprocess that holds one. Apps are the first
  consumer that outlives isomux, so app tokens are the first that must survive a
  restart, hashed at rest per the existing secrecy rule. Isomux does not restart
  healthy apps after boot. If reconciliation must re-mint a running app's token,
  it restarts that app because the old process token no longer authorizes its
  app-message route. Stopped apps remain stopped. Restarting every app merely
  to re-inject unchanged tokens would throw
  away the reason to use systemd.
- **Rate limiting, because messages cost money.** A message wakes an agent and
  burns model tokens. An app in a loop is a bill. Per-app rate limit, and a
  visible daily cap.
- **Labelling.** App-origin messages are not member authority and not agent
  authority. (Since 2026-10-14 the system prompt trusts a message from an agent
  with the same manager; an app message gets no such label.)

The other direction needs nothing: an agent can already curl its app's local
port.

### 6. Data, and being in the backup set

Each app gets a data directory isomux creates and hands over. It exists so app
state is somewhere known rather than scattered wherever the agent felt like
writing, and so it lands in the existing backup set instead of being discovered
missing after a restore.

The backup leaves out each app's launcher and token (`apps/units`). Boot
writes a missing launcher again from the record before the token pass can
restart an app onto it, and starts the apps that failed with no launcher after
the token, URL and secrets passes (`server/app-launcher-reconcile.ts`).

### 7. The convention in the system prompt

None of the above happens unless agents reach for it by default. The system
prompt's current advice - pick an uncommon port, expect the server to die with
your session, hand the member an SSH tunnel - gets replaced by: register the app,
isomux runs it, give the member the URL. Per `documentation.md` this is guidance
for every isomux deployment, so it belongs in `server/system-prompt.ts` rather
than office memory.

## Rulings (Nil, 2026-08-06)

1. **Shelf.** Apps are private to one office. There is no ecosystem phase - no
   template registry, no cross-office installs, and nothing here should be
   built ahead of time on that assumption.
2. **No approval click.** Registering an app installs and starts it with no
   human confirm. Principle: anything humans can do, agents can do.
3. **No app cap** beyond a sanity check, same as tasks, cronjobs, and rooms.

## Open questions

1. **What happens on update?** Apps are agent-written code sitting outside the
   isomux release. An isomux update must not break them, and there is no story
   yet for an app whose dependencies rot.

## Rough phasing

1. Registry, port allocation, systemd units, Apps tab. Local and tailnet offices
   get the whole feature here, since ports are already reachable on a tailnet.
2. App tokens plus app-to-agent messages. Closes the loop; still no new
   networking.
3. Stable hostnames on the port-proxy transport. This is what makes it work from
   a phone and on hosted, and it is the piece that waits on the hosted control
   plane provisioning wildcard DNS and certificates.

Order matters: 1 and 2 are useful on their own on the box isomux already runs on,
and 3 is the expensive part that depends on hosted infrastructure that does not
exist yet.

**Phase 3 shipped 2026-08-07** (task f51fe505; commits d1d1fb2, ec5794f,
5abf799, 39a8ba0, 73765ce, cc00e1b, 5bcdcbe, dcf0eac, ca7c29f, b955eaa), and it
did not wait on hosted: one generic design, where a self-hoster adds a wildcard
DNS record and the installer's Caddy block obtains certificates on demand.

## As built

Everything above is the design as argued in August 2026. This section records
what actually shipped, so the concrete values live next to the reasoning that
produced them instead of only in code. Written up 2026-08-30 while drafting the
[Personal Software Suites](https://nilmamano.com/blog/personal-software-suites)
post, which links here rather than repeating any of it.

### Registry constants (`server/app-registry.ts`)

| What | Value | Why that value |
| --- | --- | --- |
| Port range | 21000-21999 | Below 32768, where Linux's ephemeral range starts, so an allocated port is never stolen by an outbound connection. Clear of the defaults agents reach for anyway (3000, 5173, 8000, 8080, 9000) and of isomux's own 4000. |
| App cap | 100 | A sanity ceiling, not a product limit (ruling 3). A plain constant; nothing about it differs per deployment. |
| Name length | 63 | The name becomes a DNS label, so the ceiling is RFC 1035's, not a taste call. |
| Name charset | `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$` | One hostname label: lowercase alphanumerics and inner hyphens. |
| Command length | 4096 | |
| Description length | 200 | |

Reserved names, which an app may not claim because the office answers to them or
will: `www`, `api`, `apps`, `office`, `isomux`, `admin`, `mail`, `smtp`, `ns1`,
`ns2`, `localhost`, `auth`, `login`, `static`, `assets`, `files`, `health`,
`status`, `ws`, `docs`, `cdn`. Cheap to extend now and impossible later, since
every addition is a name somebody might already be using.

**The registry fails loud, never empty.** Every public operation, reads
included, starts from a validated snapshot, so a malformed `apps.json` raises
`registry_corrupt` and nothing proceeds. The load-time catch-and-return-`[]` used
for cronjobs and tasks is actively unsafe here: an empty worldview would
duplicate a live registration, hand a second app a port that is already serving,
and then persist the truncated view over the file that still held the truth.
Validation is per-record and cross-record, because a set of individually
well-formed records can still be an impossible one. Persistence failures
propagate for the same reason: a silent catch would report a registration that
was never written.

### Supervisor settings (`server/app-supervisor.ts`)

Each app is a systemd user unit isomux writes, starts and enables, with
`Restart=on-failure`, a start limit so a permanently broken app gives up instead
of spinning and filling the journal, and the `MemoryMax` and `CPUQuota` that its
agent stated (`server/app-resources.ts`). There is no default: a hidden cap made
apps slow and nothing said why. An app from before that has no `CPUQuota`, and a
`MemoryMax` of half the server, never below 512 MB. The boot pass in
`server/app-secrets.ts` brings its unit in line, and the daemon-reload gives the
running app the new limits with no restart.

An app runs only while its owner may run apps (`server/app-may-run.ts`). Every
start goes through `server/app-supervisor-router.ts`, which asks that rule: an
app that may not run gets its files and an enabled unit, and stays stopped. The
first app step of a boot stops the ones that run. One start is outside the rule:
systemd starts an enabled unit at a reboot of the server, before the office can
check it.

The app work before the port opens has one limit of 20 seconds, because an
updater waits 90 seconds for `GET /readyz` and then rolls back
(`server/app-call-limit.ts`). A boot pass only queues its stops and restarts: an
app that ignores SIGTERM takes 10 seconds to end, and systemd, or the container's
supervisor, does that wait. A later stop or delete takes the place of a queued
restart, and until the old process has ended the app reads "starting". The port
waits for the end of an app that may not run, for 12 seconds at most; the log
names one that is still up. When the limit ends, no other pass starts. The same
passes run again after the port is open, once systemd has answered an async
question (`server/app-boot-later.ts`). While it does not answer, every other call
to it is refused at once, so none blocks the server.

Stop and archive also disable the unit, so a reboot does not start the app, and
start and restart enable it again (`keepAppOff` and `prepareAppStart` in
`server/office-apps.ts`). A stop that Isomux makes itself, for a lock, a move or
an isolation switch, is not a person's stop: an app that ran comes back. A lock
or a move of the office disables the units, and the next normal start of the
office enables them again, except for an app that a person stopped or archived.

After a reboot of the server, an app that needs the network at its start can
reach the start limit before the network works. So an office that starts within
10 minutes of the machine's boot tries each failed app again after 1, 3 and 10
minutes, unless a member stopped or archived it (`server/app-boot-retry.ts`).

At its limit an app mostly swaps and gets slow, and the kernel kills nothing. So
`memoryLimitHit` has two sources: the unit's stop hook, which notes a kill at the
limit, and the app's cgroup counters, which show the time it waited for memory.

Environment injected into every app: `PORT`, `ISOMUX_APP_NAME`,
`ISOMUX_APP_DATA_DIR`, `ISOMUX_APP_TOKEN`, and, when the office has app
hostnames, `ISOMUX_APP_URL`. `ISOMUX_APP_HOST` carries the bind host so an app
can pass it straight to its listen call.

### Token capability (`server/app-tokens.ts`, `server/app-message-limits.ts`)

| | Agent token | App token |
| --- | --- | --- |
| Message its configured target agent | yes | yes |
| Raise and resolve its own pages (to its manager / owner) | yes | yes |
| Message any agent in the office | yes | no |
| Read and write the task board | yes | no |
| Read other agents' conversations | yes | no |
| Register and manage apps | yes | no |
| Write to its own data directory | - | yes |
| Survives an isomux restart | no (in memory) | yes (persisted, hashed at rest) |

The app column is an app without a live owner agent. While its `createdByAgentId` agent is live and its manager is the app owner, the app token also has that agent's capabilities, minus what the `capability-app-never` forbid in `server/policy/rules/capability.cedar` keeps from an app (`appIdentityFromToken`), and below Standard its limits.

An app has no per-feature permission. An app that must act as its member (task 4dce5b39, which removed the asks-only `inboxAccess` switch of task 4a1e58c9) holds the member's API token, given through an app secret request; the member revokes it in Settings. The registry drops a stale `inboxAccess` key from a v2026.10.29 record on load.

Message limits: 10 per minute as the burst guard, 500 per rolling 24 hours as
the cost guard, 4000 characters per message.

### Isolated apps (`server/app-isolation.ts`, `server/app-sandbox/`)

The container for public apps (task 042646ce). `AppRecord.isolated` is set only by `setAppIsolated`, which only the switch of public apps calls. The app stays the same systemd user unit, but `ExecStart` is the runner (`app-sandbox/run.ts`), which gets its settings as one JSON argument (`spec.ts`).

Why bubblewrap: the installer sets it up already, and it needs no root at a switch. Docker's group is as strong as root, and a user per app needs root for each app.

| Part | What it does | Why |
| --- | --- | --- |
| Start gate | The app's command comes after the word `go` on a pipe | bubblewrap's own `--block-fd` starts the app when the runner dies |
| Runner in `/` | No app folder, no `EnvironmentFile`, fixed tool paths | Bun reads `bunfig.toml` and `.env` where it starts; a secret can be named `LD_PRELOAD` |
| Code read-only, `.git` and agent folders covered | The data folder is the one writable place | A planted git hook or agent settings file would run outside later |
| slirp4netns | The internet and one forwarded port | It has its own root with `/etc` and an empty `/run`, not the user bus |
| nft filter | Refuses private ranges and the server's addresses | An app can bind to the device and skip blackhole routes; those are the second wall |
| Filter before the device | The network has its filter before slirp4netns adds `tap0` | A secret named `LD_PRELOAD` runs code inside before the gate opens |
| Checks each second | New server addresses, free disk space | Both change while the app runs |
| nice 19 for all inside | The runner keeps nice 0 | A busy app would starve the checks |
| Ready file | Holds this run's `INVOCATION_ID` | `isolationActive` proves the running process; the unit on disk can be newer than it |

The network's owner is asked of the kernel (`NS_GET_USERNS`): bubblewrap makes two user namespaces, and by pid it is a race which one shows.

**Fail closed.** Any stored `isolated` value but absent and `false` counts. No supervisor writes a plain unit for an isolated app, or starts one; `reconcileAppIsolation` runs first at boot. The order of a switch is in `setAppIsolated`. The token is revoked, and `appIdentityFromToken` refuses one that is left.

**Refused:** a container office, a missing program, bubblewrap before 0.8, a folder that is not strictly below home or that holds another app's or agent's folder, and a server where the live probe (`run.ts --probe`) gets through.

**An owner with their own OS user** (task b7fb422c). The app is a unit of the owner's own user manager, and the runner is the verb `app-sandbox` of the member bundle (`memberSandboxRunner`), so the sandbox needs no file of the office's home. The office checks the programs, which are system-wide. The probe goes through the owner's runner (`runWithManager`).

- **The folder check asks two hosts at most**, each in one call (`folderResolver`): the app's own, for the folders of everyone who runs as that OS user, and the office's. The check blocks the office thread, and a member controls their runner, so an office app must not wait for the runner of every member. A folder of any other member is judged by its name.
- **Trust.** Who runs as the owner's OS user can change the process that builds the walls, as office agents can for an office app. `osUser` (`own`, `shared`, `root`), and `appOsUser` on an `app-public` ask, tell an office owner what a break-out reaches; nobody else gets the field.

**What an isolated app cannot do:** write to its own folder, message its agent, page or open asks, reach a private network or another app's port, use programs from the home folder (nvm's node) or packages from a parent folder, read `.git`, open a terminal device, or run a browser's own sandbox.

### Public apps (`server/app-public.ts`, `server/stranger-limits.ts`)

Task 505d8d4f. An office owner makes an app public from the Apps page or an `app-public` ask. Two records: `public` opens the door, `isolated` is the sandbox.

- **The door** answers `open`, `down` or `closed` for each request that the app-host gate refused. It reads the record each time and asks systemd at most each 1.5 s (`DOOR_PROOF_MS`). That is safe because only an off takes an app out of its sandbox, and it closes the door first. Only a stored `true` counts as public, the reverse of `isolated`: damage closes.
- **Who may:** the app of a member with their own OS user stays private, unless the member is an office owner (`publicOwnerRefused`, `staysPrivate` on the wire). The rule reads the app's owner, not who presses the switch. It is in the door and in publish, and not in `isolationPrecheck`: that runs at each start, so an app that could not leave its sandbox after a demotion would never start again. A demotion unpublishes; `moveOutPrivateApps` retries at boot and at the runner's connect. On a member's host its stop is only queued, and a start would take the place of that stop: every other pass leaves the app out until then (`isolationStopping`).
- **The proof through a runner** (`prove`, `member-app-proof.ts`) is awaited before the door, one at a time for each app, for at most 1.5 s, and counts from its arrival. A stranger never causes a call that blocks the office thread: so `proveAppRunning` skips strangers, whose door proved the same. After the wait the registry is read again. The request is counted before the wait, so a flood does not hold requests.
- **A move to another OS user** (`appsLeave`) closes every app that moves before the first teardown, and takes each out of its sandbox after its own teardown. It refuses while a publish runs. A failed move leaves the apps private, and each result names them; the app whose teardown failed stays in its sandbox.
- **On:** sandbox first, then everything is read again in one synchronous turn, then `public: true`. The name can belong to a new registration after the wait, so its key is compared.
- **Off:** a mark in memory, strangers cut, `public: false`, then the move out. The mark holds the door shut when the write fails, and then the app stays in its sandbox, because a record that says public must not leave it. An off during an on wins: the on sees the count and moves the app out itself. No check may refuse an off, also on a server that cannot run apps.
- **`stranger` is an explicit flag** in both relays, never "no member": a screenshot capture and the office's own requests have none either. A stranger's request registers with `watchStrangers` in the same turn as the door's yes. A stranger's socket asks the door again at each recheck.
- **The office's frame** (`Sec-Fetch-Dest: iframe`, not same-origin) still gets the sign-in answer, or a member whose app session ended would go on as a stranger.
- **No limit per visitor:** behind an undeclared proxy each visitor has the proxy's address.
- **The mark** (`server/app-mark.ts`, task e48158dc): a page opened directly (`Sec-Fetch-Dest: document`) ends with the "Powered by Isomux" link, for members too. For such a request the relay asks the app for plain bytes and drops `If-None-Match` and `If-Modified-Since`. The mark's style is allowed in the app's CSP by its hash, and nothing else in the policy changes. A policy that Isomux cannot fix means no mark.

### Visibility, as shipped (`server/app-visibility.ts`)

Office owners see every app. A user sees the apps they own. A user also sees apps
built by agents in rooms they can reach, while that agent is live. Anyone who can
see an app can open it and read its state and restart count, but its logs, its
command, its working directory, and its start, stop, restart and delete controls
stay with its owner and office owners.

### Deletion

Delete moves the data directory to `apps/data/.retired/<name>-<deletedAt>` rather
than erasing it, so a later app that reuses the name starts with an empty
directory and the old state is still recoverable by hand.
