# OpenCode OC1 adapter scope

Status: OC1 implementation in progress\
Decision dates: 2026-08-27 to 2026-08-28\
Runtime target: `@opencode/cli` 2.6.7 (since 2026-12-31; 2.6.6 from 2026-12-21, 2.4.4 from 2026-12-03, 2.2.7 from 2026-11-25, 2.2.5 from 2026-11-03, 2.1.4 from 2026-10-25, 1.18.35 before)

This is the master implementation document for OC1. Where it conflicts with
`opencode-backend-scope.md`, this document controls. The feasibility report and
its evidence support the decisions here; they are not separate product plans.

## Turn errors and recovery

OpenCode owns provider retries and its provider timeouts: five minutes to the
first response header (ten for the Gemini and DeepSeek model families) and
fifteen minutes between stream chunks (2.6.6). Isomux shows each retry cause and attempt out of five in chat and does not replay a failed
turn. The final error identifies the cause; reviewed error fields go to the
server log with secret redaction.

Measured on 2026-10-10: both provider timeout types receive five retries
(six requests). At the default five minutes per attempt, a silent provider can
take about 31 minutes to fail, including native backoff. Isomux does not add
an inactivity deadline. Members can use Stop and then send another message.

A `ContextOverflowError` can start automatic compaction. Isomux keeps that turn
open, hides the internal summary, and delivers the replayed prompt's answer.
Peer messages wait for the original turn to finish. Idle without a later
non-summary completion makes the overflow terminal. A later message can use
the same session without `/clear`.

The credential-free controls in
`server/test-support/agent-manager.opencode.errors.live.test.ts` run with
`bun run test:opencode`.

## Turn usage and cost

Turn totals sum all observed billed step parts, including tool steps and
compaction. Repeated updates replace the snapshot for that part ID. Each new
turn starts a fresh total. Failed or stopped turns keep the charges observed
before they end. Steps without usage or cost do not invent a charge.
The context meter still uses the latest non-summary step, not the sum.

OpenCode marks cost as per-turn with `costMode: "turn"`; other backends keep
the existing cumulative-cost contract. Agent and cron accounting add turn
cost and tokens together. A hash of the session ID and sorted billed part IDs
identifies the usage event. Persistence saves only the last accounted hash,
in the same write as the totals, and retains it on resume. A repeat of the
latest event adds nothing. An older event replayed after a newer one adds
again; this is the accepted last-key limit (PM ruling, 2026-10-11).
Turns without reported charges have no usage key. The transport emits once
per send. A turn whose stream drops or goes silent moves to a new stream and
replays what it missed from the session's state; a replayed step end bills
under the same message key. The persisted guard is defensive, not a
turn-replay mechanism.

## Decision

OpenCode gives Isomux one harness with broad model and provider support. OC1 is
the stable way to add it now.

Build the first OpenCode backend against OC1, the stable V1 stack. The gate
proved one shared server running parallel sessions, restart, resume, and event
ordering. Later startup testing proved that several OpenCode processes cannot
safely start against one profile at the same time. The gate also found contract
and security defects that the adapter must contain.

This is a bridge to OpenCode 2, not throwaway work. Isomux's backend adapter,
supervisor, normalized events, persistence, UI, cron support, and tests survive
the move. One version-scoped transport module contains the OC1 HTTP and SSE
contract so V2 does not spread through the product.

## Product outcome

Members can choose OpenCode when they create an agent, use it through the normal
Isomux chat and controls, resume its conversations, run OpenCode cronjobs, and
configure supported models through the existing environment-file system.

OpenCode follows existing Isomux behavior unless its runtime forces a recorded
difference. In particular:

- spawning creates a dormant agent even when the backend is not configured;
- the first message starts the backend;
- an authentication failure is shown in that agent's chat with backend-specific
  instructions and a terminal-command card;
- authentication changes take effect through the existing new-conversation
  flow, subject to the OpenCode recovery gate below;
- office agents, rooms, and logs remain shared. A spawning user's optional
  environment file selects process environment; it is not a private-office or
  private-conversation boundary.

Fork and edit-message are enabled from S4 after the selected boundary, child
history, first child turn, first-message boundary, and parent preservation all
passed against the pinned binary. The move to OpenCode 2 is decided (below,
"V2 migration budget").

## OC1 contract

Use the recorded HTTP and SSE fixtures as the source of truth. Do not use the
V1 SDK in the production transport path. CLI and SDK 1.18.23 disagree: the
server emits `permission.asked` and accepts
`POST /permission/:requestID/reply`, while the SDK describes an older event and
route. A small HTTP client with narrow runtime validators avoids a mixed
contract. Validators accept unknown fields but never log them.

Pin the CLI exactly (2.6.7; 2.6.6 before 2026-12-31, 2.4.4 before 2026-12-21, 2.2.7 before 2026-12-03, 2.2.5 before 2026-11-25, 2.1.4 before 2026-11-03). Any CLI version change requires the gate harness and
event analysis to run again. Keep the historical 1.18.23 recordings as
regression inputs; an upgrade does not require wholesale re-recording.

On 2026-10-10, 1.18.35 passed `bun test server/backends/opencode` and the
live gates in `agent-manager.opencode.live.test.ts`,
`agent-manager.opencode.errors.live.test.ts`, `adapter.test.ts` and
`authority-broker.opencode.test.ts` with `ISOMUX_TEST_OPENCODE=1`. The complete
`bun run test:opencode` gate also ran; its existing Connections-guidance race
(`agent-manager.di.test.ts`, task c610c42b) is outside this lane. Raw event
analysis covered error, retry, summary-message ordering,
compaction and heartbeat events. A 35-second compaction kept the original turn
open and gave the queued peer its own answer; header and chunk timeout controls
with 500 ms test settings each showed five retries and same-session recovery.

Tool state is keyed by `(sessionID, partID)`. `callID` pairs a call with its
result, but it is not globally unique. Abort is also distinct from ordinary
completion: an abort emits `session.idle` without `step-finish`.

## Security boundaries

The security requirements in
[`opencode-backend-scope.md`](opencode-backend-scope.md) apply in full. This
section adds the boundaries the gate forced.

All OpenCode launches go through one supervisor-owned spawn builder. Since
2026-10-15 it loads user and project plugins and config, as Claude agents do
(Nil, 2026-10-11: OpenCode should match Claude). It no longer sets `--pure`,
`OPENCODE_DISABLE_PROJECT_CONFIG=1` or `OPENCODE_DISABLE_CLAUDE_CODE=1`.
Under 2.1.4, Isomux's own config is two layers. `OPENCODE_CONFIG` is Isomux's
per-profile file. `OPENCODE_CONFIG_CONTENT` is the top layer, which OpenCode
loads after user and project config: it holds Isomux's permission rules and
agents, and lists the Isomux safety plugin last. `OPENCODE_CONFIG_DIR`
replaces the global config folder (gate E1): it is the member's
`OPENCODE_CONFIG_DIR` variable when it is an absolute path, else
`$XDG_CONFIG_HOME/opencode` or `~/.config/opencode` of the agents' OS user,
and the start makes it when it does not exist. A folder that the start cannot
make is left out: OpenCode then lists `config/opencode` in the profile, and a
turn below Standard is refused. No layer holds an MCP
server: 2.1.4 takes each server whole from the last layer that names it, so
the transport adds Isomux's servers to each folder at run time
(`PUT /api/experimental/mcp/:name`).

The OpenCode server keeps the profile's HOME and XDG directories, so
credentials and data stay per member. Its TMPDIR is
`isomux-opencode-<hash of the profile path>` in the user's TMPDIR (`/tmp` when
that is unset or not absolute), outside the state root: OpenCode tells each
session to prefer `$TMPDIR/opencode` over `/tmp`, and the safety hook denies
writes under the state root. The start makes it owner-only and refuses a link,
a file or another user's folder there (task 3811ffe2). Shell commands get the agents' OS
user's HOME, XDG directories and TMPDIR (unset when the user has none), as a
Claude agent's shell does, so git, gh, ssh and other tools read the user's
config, and they get no `OPENCODE_DB` (task 956b994b). The session environment
Isomux sets carries the user's values; for a shell that starts from the
server's environment (a subagent's, before its session environment lands),
the safety plugin's `create.before` hook replaces each profile value with the
user's. Isomux sends its full rule list at session create, repeats it
in each of its agent blocks in the top layer, and names the agent on every
session (gate C1). User and project config cannot turn off the safety policy.

The office safety policy does not depend on the asks. The Isomux safety plugin
(`safety-plugin.ts`) runs the policy in the `execute.before` tool hook on every
shell, read, grep, edit, write and patch call and throws on a deny, as Claude's
PreToolUse hook denies; OpenCode then fails that call alone. OpenCode runs
plugin hooks in load order, and the top layer lists this plugin last, so it
checks the arguments after any user or project plugin changed them. The hook
also sees each call that Code Mode's `execute` makes, by the called tool's
name, and the calls of a subagent's session. Config cannot remove it: plugin
lists from all layers are joined, and a duplicate entry keeps its last
position. `start-server.ts` writes the plugin at each server start into a
folder in the profile (2.1.4 skips a plugin entry that names a file), with the
Isomux server's home, state root and admin socket baked in, and each shell
variable's profile and user value (the policy resolves `~` and `$TMPDIR` from
the user's): OpenCode runs with the profile's HOME, and its environment holds
the member's variables. A server
that loaded another build is not adopted. The office builds `start-server.ts`
and the plugin into one file once per office process
(`start-helper-build.ts`; a member's runner bundle holds both), so new code on
disk replaces a server only after the restart. OpenCode loads plugins fail-open,
and a project plugin with the same id displaces this one, so before every
prompt the transport requires that `GET /api/plugin` for the folder lists this
plugin active and alone with its id. A refusal writes its cause to the
service log (`detail`). At setup the plugin deletes the server
password and Isomux's config variables from the server's own environment
(OpenCode reads them once, at start), so a process OpenCode starts later
does not get them: a schedule's shell check, which runs with no hook
(task 25ac1be4), a terminal, a formatter. It also removes them from every
shell it sees, and gives it the user's HOME and folders (the `create.before`
shell hook). Plugins are code with the member's
trust, as Claude hooks are: a plugin that runs a command itself is outside any
policy. Two consequences of that trust are not a boundary Isomux defends. A
project or member plugin can rename a tool for the model (a session request
hook), and `execute.before` then sees the model's name. A plugin that loads
before this one, and a formatter, language server or local MCP command that
starts before its setup, get the server's environment, password included:
they are code from project or member config, not agent tool calls. When this
plugin did not load, nothing deletes the variables: the transport then
refuses prompts, but a stored schedule's check does not go through the
transport, and it runs with them.

A member's server restarts when Isomux stops normally (an unclean stop leaves
it running, and the next boot adopts it), 10 minutes after its last session
lease is released (at once after a model check listing that was its only
lease, task 256e3cee), when the member's environment revision changes, or at the
member's `/reload-plugins`. A new conversation does not restart it, and Isomux
never disposes a folder instance under other agents (Lead, 2026-10-15).
OpenCode also watches the config files and plugin modules it loaded and reloads
its plugins when one changes (`core/src/config/watch.ts`,
`core/src/plugin/module.ts`; read in the source, not measured). Topic labels run in a neutral folder in agent
space, so project config and plugins do not apply to them; user-level plugins
still do, because the server loads them for every folder.

1.18.35 installed its plugin SDK from npm into every config folder before it
loaded a plugin: 50-83 s for a new project `.opencode` folder, measured
2026-10-15. 2.1.4 does not, and it installs npm plugin entries only below the
profile's `$XDG_CACHE_HOME/opencode/npm` (gate P5). At folder open it still
imports the folder's `.opencode/plugins` and starts its local MCP commands. A
turn whose pre-stream request passes the 45 s deadline while the server
answers health keeps waiting up to 3 minutes, with one notice, and the server
is not replaced.

Automatic updates are a separate control. The builder also sets
`OPENCODE_DISABLE_AUTOUPDATE=1` and writes `update: "disable"` in the approved
profile configuration. Create, restart, authentication, and model-discovery
paths cannot spawn OpenCode directly. A repository text-scan test enforces that
no other path launches the binary.

Redaction sits at the raw HTTP and SSE ingress, before provider data can reach
diagnostics, JSONL, normalized events, or the browser. Structured errors use a
default-deny keep list: retain only `name`, `message`, `statusCode`, and
`isRetryable`, and drop every other field. This removes `responseHeaders`,
`responseBody`, `metadata.url`, and unknown future fields. Further fields can
be added only after a security review.

## Supervisor

OpenCode uses shared servers, not one process per agent:

- one server handles all OpenCode agents using the office's default environment;
- when a spawning user has a custom environment file, one additional server
  handles all OpenCode agents using that environment;
- each server has its own OpenCode profile below Isomux `STATE_ROOT`, following
  the existing Codex state and backup convention;
- start a server on first use and stop it 10 minutes after its last client and
  active turn;
- a live cron run counts as a client for its whole run;
- a command that changes the selected environment or profile must replace the
  affected server before a new conversation uses it;
- a retained session verifies the recorded process identity and authenticated
  health at turn entry. A dead process is replaced before the prompt is sent;
- a failed health probe can replace an identity-matching process only when no
  other turn is active. It cannot stop a server that another session is using.
  A probe that times out means busy, not dead: a busy identity-matching server
  is adopted, never replaced (task dc2796a3);
- a turn whose `/api/event` stream sends no frame for 45 s (three missed 2.1.4
  heartbeats) probes the server's
  health. A server that refuses the probe or answers with an error is marked
  for replacement at the next turn entry or acquisition (task 7e474e35).
  Otherwise the turn moves to a new stream, settles from what it missed, or
  fails alone (task 439afbc8). The same bound covers the turn's `/api/event` headers and new-session POST. A
  missed `/api/event` header deadline comes before any prompt, so the turn
  recovers once onto a replacement, unless another turn is on that live
  server; then it fails. A server marked before a prompt is replaced only
  while no other turn is on it, at any later entry or acquisition; a mark
  after a prompt replaces it at the next one regardless. A slow `/provider` catalog only drops the effort
  variant for that turn.

The server record also carries a revision of the generated OpenCode config.
The first S6-era acquire treats a pre-S6 record without that revision as stale
and replaces the server.
An operator can therefore see each still-running OpenCode server restart once
after this upgrade. An unchanged config continues to adopt the same process.
The record also keeps a hash of the top config layer
(`OPENCODE_CONFIG_CONTENT`), which also depends on the helper's environment
(the Google key order, and google disabled behind a `GOOGLE_API_KEY` secret):
a server with another top layer, or a record without the hash, is not adopted.

This grouping preserves Isomux's existing environment selection. It does not
make agents or conversations private to the spawning user.

Interactive OpenCode agents keep the normal Isomux office affordances without
putting an agent token in the shared server. Their prompt sends office API calls
through an Isomux-owned Unix socket. The proxy accepts only an explicit set of
Isomux routes, rebuilds requests against the local office origin, supplies the
agent token in memory, caps request and response sizes, and never returns the
token. Each agent has one handle: an HMAC of its agent id under an office key,
the same across sessions and office restarts. The proxy accepts that handle
only while a turn of that agent is active. The proxy also requires
an active lease and verifies the connecting process's full PID, parent-PID, and
start-time chain back to the exact OpenCode server. It logs the resolved agent
and verified chain for each call and limits calls per turn.

This is authority control, not same-user isolation. OpenCode stores the current
system prompt in its shared profile, so another same-uid agent can read an
agent's handle and use the shared server to act as that agent during any active
turn of that agent. The proxy never accepts the handle outside an active turn
and never exposes the long-lived token. On 2026-09-16, Nil accepted a
session-wide reuse window because changing the system prompt on every turn
defeated prompt caching in the office trust environment. Task 69657339 (GitHub
#113) made the window as long as the agent exists: a handle the agent wrote into
a schedule prompt or its conversation broke after every idle release or restart. A real isolation
boundary requires a uid per agent or user and is a separate architectural
project.

The proxy avoids two rejected integrations measured on 2026-08-28. A second
and third server in one profile added about 237 MiB and 224 MiB of proportional
set size, which projects to about 3.5-3.7 GiB for 16 per-agent servers before
session load. A stock OpenCode 1.18.23 server completed its first instance
request without an external file plugin, but the same stock launch did not
complete with a one-line no-op file plugin. JavaScript output and a bare
absolute plugin path did not change the result. OpenCode 1.18.25 behaved the
same in the stock no-op control. The proxy therefore keeps shared-server memory
without depending on that plugin surface.

All starts for one profile must be serialized. A permanent per-profile startup
lock covers first use and any later CLI migration. The server is usable only
after it reports healthy; another caller waits for that result instead of
starting a competing process.

The first-use startup requirement is measured, not speculative. On 2026-08-28,
the focused probe started several pinned OC1 processes at the same instant
against a fresh shared profile and the same working directory. A later CLI
migration can run the same non-serialized schema mechanism, but that case was
not measured separately.

| Processes | Trials | Trials with at least one failed start | Failed processes |
| ---: | ---: | ---: | ---: |
| 2 | 50 | 20 | 20 |
| 8 | 50 | 28 | 49 |

Failures reported a locked database, a collision while creating the
`workspace` table, or `ServeError`. The append-only records and reproducer are
`opencode-gate/evidence/shared-profile-startup.jsonl` and
`opencode-gate/harness/shared-profile-startup-probe.ts` (the harness was removed on 2026-09-13; see git history before ab0fe75d). This rejects the exact
Codex process topology. It does not reject shared profiles after serialized
startup.

Measurements from 2026-08-27 show why. One idle server costs about 380 MiB.
The increase above idle was 94.1 MiB at one minimal mid-turn session, 96.9 MiB
at eight, and 201.5 MiB at 16. A second concurrent user therefore costs more
memory than adding eight sessions to an existing server. Servers are expensive;
sessions on one server are comparatively cheap. This favors lazy start, shared
servers, and idle shutdown. Cron runs can start servers even when no browser
user is active, so office sizing must use concurrent environment groups, not
signed-in browser users.

These values are floors from a deterministic mock with almost no token flow or
tool output. They are topology evidence, not production capacity limits. Live
certification must measure real provider streams and tool results.

## Authentication

Under 2.1.4, provider sign-ins live in the database's `credential` table
(gate M6). This section records the OpenCode 1 design.

Authentication follows the existing lazy backend flow. Isomux does not add a
setup screen or require login before an agent can be placed at a desk. On the
first message, an unconfigured OpenCode backend reports the failure in the
agent's chat and provides a terminal-command card.

The terminal command must call Isomux's pinned OC1 binary with the exact profile
and environment used by that agent's shared server. A bare global
`opencode auth login` command is incorrect because it can write credentials to
another OpenCode profile.

The manual API-key path was tested on 2026-08-28 with pinned OC1 1.18.23:

1. `opencode auth login --provider openai --method 'Manually enter API Key'`
   ran interactively through Isomux's real `pty-sidecar.cjs` terminal transport.
2. The prompt rendered, accepted masked input, and completed.
3. OpenCode wrote `auth.json` with mode `0600` below the selected
   `XDG_DATA_HOME`.
4. A separate `opencode auth list` process found the saved provider.
5. A newly started OpenCode server using the same profile reported `openai` as
   connected through its provider API.

This proves the terminal and persistence parts for manual API keys. It does not
prove browser OAuth. S2 also runs the complete failure -> terminal card -> login
-> `/clear` -> successful message path through the real pinned binary and a
local deterministic provider before it claims recovery in user copy.

Follow-up probes on 2026-08-28 found two different reload behaviors. A running
OC1 server added a newly authenticated provider to `provider.connected` on the
same PID, but its model registry did not reload. A prompt on that PID still
failed with the same selected-model-not-found error. Provider variables changed
in an environment file also cannot affect a process that already inherited the
old environment. Both routes require server replacement. OpenCode 2 does change
its model list while it runs (`catalog.ts`, below).

The same probes found that pinned `opencode auth login` against a profile with
a live server produced no prompt for more than 40 seconds. The cause was not
measured. The terminal login card is not enabled (`cardEligible` is false), so
no login path replaces the server today. Pending login state expires after ten minutes and is removed when a
supervisor starts, so an abandoned card cannot disable the shared environment.
The
mode-0700 wrapper runs the pinned login against the exact shared profile under
`flock`. It keeps a mode-0600 snapshot in a temporary sibling directory, checks
that the requested provider was written, atomically merges the result with the
other providers, and always removes the snapshot. Login and replacement affect
every agent that uses the shared environment. `/clear` starts the replacement
server with the authenticated profile.

Provider environment variables remain supported through the existing office
and user environment-file merge. They do not use `auth.json`.

## Fork and edit-message

The original gate proved only that the OC1 fork endpoint responds. S4 recorded
the selected boundary, child transcript, child's first new message, empty
first-message boundary, and unchanged parent after the child's write. Those
proofs enable both fork and edit-message for OpenCode.

## Cron requirements

The parallel cron backend seam owns its general shape. OpenCode requires it to
carry backend selection, the same environment/profile selection used by an
interactive agent, the composite provider/model ID, permission mode, lifecycle
controls, and normalized events.

An unattended OC1 session receives standing allow rules at creation, not
`once` answers. The gate showed that `once` does not persist: a later shell
request asks again. The named `isomux-cron` agent allows shell and edit tools,
and denies the question and task tools. Task delegation is disabled because a
delegated subagent can use its own permission rules; S6 does not claim standing
authority across that boundary. If a permission or question event still
arrives, fail the run and record the reason instead of parking it. A run
resolves the same environment and profile without a browser session and can
resume only through that profile. It also keeps the server alive for the whole
run.

OpenCode cron runs do not receive an Isomux run token. Their system prompt omits
the agent list, task board, inter-agent message, read-file, and diff affordances
that need that token. These self-affordances remain unavailable until Isomux can
grant per-session tool authority without putting a run token in the shared
server environment.

The fail-closed event handling applies to every cron backend, not only
OpenCode. If a Claude or Codex cron run unexpectedly requests permission or
interactive input, Isomux now denies when possible, aborts the turn, and fails
the run instead of leaving it parked until the 30-minute hard timeout.

## V2 migration budget

Upstream never ships a "stable" OpenCode 2 pair: `@opencode/cli` 2.x is the
release line since 2026-09-11, and OpenCode 1 gets only security builds. Nil
decided the move on 2026-10-23 and 2026-10-25: an exact pin of `@opencode/cli`
2.1.4 (self-update and plugin update off), one cut-over, no OpenCode 1
fallback, and a copy of the version 1 profile database kept before the first
version 2 start, which a rollback to the previous Isomux release uses. The gate
ran on 2.1.4 on 2026-10-25 and passed with conditions
([`opencode-gate/report-2.1.4.md`](opencode-gate/report-2.1.4.md)). The pin
moved to 2.2.5 on 2026-11-03 after a re-run of the safety, permission,
config and migration items
([`opencode-gate/report-2.2.5.md`](opencode-gate/report-2.2.5.md)), and to
2.2.7 on 2026-11-25 after a re-run of the same items
([`opencode-gate/report-2.2.7.md`](opencode-gate/report-2.2.7.md)), and to
2.4.4 on 2026-12-03
([`opencode-gate/report-2.4.4.md`](opencode-gate/report-2.4.4.md)), and to
2.6.6 on 2026-12-21
([`opencode-gate/report-2.6.6.md`](opencode-gate/report-2.6.6.md)), and to
2.6.7 on 2026-12-31
([`opencode-gate/report-2.6.7.md`](opencode-gate/report-2.6.7.md)).

The move is wider than the transport module. It also rewrites the safety plugin
for the version 2 plugin API, the config layers and permission keys, the
server environment in `start-server.ts`, the binary names in `runtime.ts`, the
credential read-deny paths, and adds the database copy and rollback.

2.1.4 rewrites the database it opens, so it never opens the version 1
`opencode.db`. At the first start of a profile that is not an adoption,
`start-server.ts` copies `opencode.db` once, with `VACUUM INTO` from a
read-only connection, to `opencode-v2.db`, and copies the log to
`log/opencode-v1.log`; `OPENCODE_DB` points 2.1.4 at the copy. A failed copy
fails the start. 2.1.4 imports the version 1 sessions in the background after
it answers health (2.3-3.3 s for 28 sessions on a 241 MB database,
2026-10-25), so the helper records the server with `v1Import: "running"`,
which is never adopted, polls `GET /api/experimental/migration/v1` until it
answers "completed", then writes `opencode-v2.db.ready` and the final record.
An "error" or "required" answer, a failed poll or 10 minutes stop the server
and fail the start. A rollback to the previous Isomux release runs OpenCode 1 on
`opencode.db` as it was at the copy: conversations from before the update
continue, and OpenCode 2 history is not there. A later update continues the
older `opencode-v2.db`, without the version 1 sessions of the rollback period.
Agents may not read either database. Backups take both without their
sign-ins (`backend-credential-paths.ts`, `backup: "clean"`;
`opencode-backup-clean.ts`). The stored-session check
reads `opencode-v2.db` once `opencode-v2.db.ready` exists, else the version 1
tables.

Keep unchanged:

- shared-server supervision and environment/profile selection;
- the `Backend` and `BackendSession` behavior;
- normalized events, persistence, UI, cron behavior, and product-level tests;
- startup and redaction policies.

Re-record and adapt:

- every HTTP route, request, response, and SSE fixture;
- runtime validators and event translation;
- the login snapshot merge and private `data/opencode/auth.json` layout authored
  by Isomux under the pinned OC1 profile;
- fork, compaction, permission, prompt, completion, and abort behavior;
- live-model, memory, isolation, redaction, restart, and update checks.

Discard:

- the OC1 transport module and its 1.18.23 fixtures;
- OC1-only compatibility code and route names.

Budget 2-3 weeks after the gate (estimate of the 2026-10-23 packet). The
cut-over tasks are the transport rewrite, the safety plugin, config layers and
environment, migration and rollback, and the release note; the gate report
lists the conditions each one must meet.

## Approved tracer slices

Each slice keeps one complete user path working. The branch stays in its
worktree until the backend works; partial slices do not merge to main or reach
the running office.

1. **S1a - first reply through a deterministic transport.** Add the OpenCode
   discriminator, spawn choice, dormant agent, minimal adapter events,
   persistence, and one reply in normal chat. Move automatic stored-session
   inspection behind the backend contract, closing task `00cae917`. Missing
   authentication is plain text with no runnable command. Fork, edit, tools,
   one-shot prompts, and topic generation stay capability-disabled.
2. **S1b - the same reply through pinned OC1.** Replace only the deterministic
   transport with CLI 1.18.23, the shared supervisor, serialized startup,
   profile under `STATE_ROOT`, all launch controls, loopback authentication,
   raw-ingress redaction, and the ten-minute idle shutdown. The timeout is a
   named constant with a test-only injected duration.

S1b packages `opencode-ai` 1.18.23 as the root dependency alias
`opencode-v1`. The supervisor resolves the installed platform package's native
binary directly (`opencode-linux-<arch>/bin/opencode`); it does not use PATH,
the postinstall wrapper, or V2. Release/update preservation for this installed
dependency and its profile remains an S7 proof.
3. **S2 - authentication recovery.** Prove missing login -> exact
   profile-scoped terminal card -> manual API-key login -> `/clear` -> a
   successful reply. Browser OAuth remains uncertified until tested.
4. **S3 - controlled work.** Add streaming text and reasoning, shell and edit
   tools, allow-once and deny replies, failed-tool recovery, abort, and exact
   completion ordering.

S3 keeps OpenCode in Ask mode. `validatePermissionMode` accepts only `default`
for OpenCode, so no other posture is representable before the model/UI slice.
Each permission request offers only Allow once and Deny; no persistent rule is
shown or accepted. The retained `patterns` field supplies the reviewed command
patterns displayed with the request. The shared server config asks for shell
and edit, and denies the interactive question tool. A 2026-08-28 pinned probe
confirmed that question denial emits no permission request and settles as an
invalid-tool result.

Completed turns require `session.idle` after a recorded `step-finish`. A local
abort may idle without `step-finish` and is interrupted, not completed. Abort
rejects a pending permission before it calls the session abort route. A turn
that fails after its prompt went out stops its session in the same order,
unless its server stopped or was marked; the next turn's prompt waits for that
stop, up to the stream deadline (task 4817cf7b). OpenCode 2.1.4 can end a
stopped shell tool and leave its command running, so after a stop, a failed
turn's own stop or a close during a turn, Isomux deletes the running shells
that the turn's sessions started in that turn, except those their tools moved
to the background (task 1c6c1b25). Any
non-terminal tool at abort receives one synthesized interrupted result; the
2026-08-28 pinned running-shell probe emitted its own terminal result before
idle, so the synthesis is a future-shape guard. This rule assumes Isomux is the
only actor for the session. A remote abort is not reachable in S3 and would be
reported as a failed unexplained idle.

A dropped SSE stream moves the active turn to a new stream, at most twice per
turn, and the turn catches up from the session's state; a server that stopped,
refuses health or answers it with an error fails the turn at once. A server too
busy to answer health in time still gets the new stream. A drop the transport
cannot recover fails with the lost-stream line, not the socket error. Failed-tool recovery means that OpenCode reports the tool result
to the model and the same server turn continues to final reasoning and text; it
does not mean transport recovery.
5. **S4 - durable conversations.** Prove process loss, isolated Isomux
   restart/resume, simultaneous repositories without crossover, and server
   replacement after environment/profile change. Prove fork at the selected
   message plus child history and first child turn, or keep fork and edit off.
   S5 pins that OpenCode remains observe-only in the busy-turn watchdog; S3 and
   S4 did not change that existing behavior.

S4's 2026-08-28 pinned probes found that `messageID` is an exclusion boundary.
Forking at the second user message retained the complete first turn, removed
the selected and later turns, and left the parent unchanged after both the
fork and the child's first prompt. Forking at the first user message produced
an empty linked child. The child's first reply recalled a canary available only
in its retained parent context. Fork and edit can therefore ship for OC1.

Fork parents are retained in OpenCode's profile. This matches Isomux's existing
branch history and Codex rollout retention, makes `/resume` honest, and means
profile and backup size can grow with edits. S4 does not add automatic parent
deletion.

An OC1 session is fixed to its birth directory. A repo-B client request against
a repo-A session still ran its tool in repo A, so a cwd edit starts a fresh
session for OpenCode as it does for Codex. The profile and other durable
sessions stay in place.

The SSE subscription is per turn. Replacement waits until no turn runs, so no
idle persistent subscription can be stranded on the old endpoint. Retained
leases read the supervisor's current authenticated endpoint before their next
turn. Agent-manager enforces one live backend session per agent; edit closes
the parent handle before it installs and sends through the child, and resume
replaces the old handle. A fork parent and child have distinct session ids. A
cron run can share the profile in S6 but must never receive an interactive
agent's session id. The server-record revision design assumes one Isomux
process owns one `STATE_ROOT`; two Isomux processes with different views of the
same env files are unsupported.

Fork and message inspection use the same lazy binding constructor. A binding
holds cwd, supervisor, and the stored session model, so fork safety does not
depend on the edit path reading messages first.

Environment-file contents have a separate revision from profile identity. The
revision hashes configured office and user env-file values only, never ambient
process values, and is stored only in the mode-0600 server record. A changed
revision replaces the server in the same paths-only profile when its last turn
and its last request outside a turn (a model list, a new session) end; a
pending replacement never holds or fails a turn or a model list, which use the
running server meanwhile (task 8d9561a5). So a new environment reaches
new turns only once the server is idle, which can take long while turns keep
overlapping. Durable session ids remain valid. A saved env variable, secret or
MCP server reaches each existing server at once, with the inputs the next
session start passes (an office save reaches every member's server; a save
starts none). A turn that runs on a server with a pending replacement says it
uses the previous settings (task d4a7031e).
6. **S5 - model and UI completion.** Add provider/model discovery, at most
   three first-release certified models, capability-shaped controls, and every
   killed/resumed-agent surface.

S5 reads the pinned server's `/provider` route through the same shared
environment profile as an agent turn. It accepts only providers in the
server's `connected` set and flattens their models to `provider/model`. The
browser receives only that composite id and a bounded provider/model label.
Provider options, environment names, costs, limits, and unknown catalog fields
are dropped at ingress. Credential-shaped or invalid labels fall back to the
validated id.

Opening spawn or edit on OpenCode can start the shared server for discovery.
Discovery runs once when the selected engine becomes OpenCode, not on renders
or cwd edits. Cancelling the dialog leaves that server under the existing
ten-minute idle shutdown. This can retain the measured approximately 380 MiB
idle server for that bound; S5 does not add a second idle timeout. Discovery
against an already-live session must keep the same pid and cannot request a
drain or replacement.

One helper (`server/agent-skills.ts`) authors the OpenCode launch environment for both
discovery and sessions. It resolves the configured office and user env files
from the same user id used for the environment key and revision. The
`start-server.ts` spawn builder then removes inherited `OPENCODE_*`,
`ISOMUX_OPENCODE_DEBUG`, and the per-agent `ISOMUX_AGENT_TOKEN` before exec.
Discovery and session launch environments were already equal after that token
filter on the pre-S5 tree; the new helper and its source-structure pin are the
control that prevents two authors from drifting later.

The selected composite id is the runtime model. It is stored in each session
binding, emitted in `system_init`, and split into the prompt's `providerID` and
`modelID`; the backend singleton has no production model constant. A stored
model is never silently replaced during resume. A disconnected provider can
produce the reviewed authentication recovery. A connected provider with a
retired model id is a gone model, not an authentication failure: the chat line
says OpenCode no longer lists it and offers the model picker, and settings
shows the stored id as unavailable until the user picks a connected model.

OpenCode can hide the paid models of `opencode` and `opencode-go`: without
`OPENCODE_API_KEY` it lists only free ones (2.6.6), and GitHub PR #136 reports
the same for a key that cannot pay. An unlisted model is then paid or gone, and
OpenCode does not say which. With a key the list can also change while the
server runs: OpenCode reads its Console's config at the start, every 5 to 6
minutes and after a 401 or 403 (`core/src/plugin/provider/opencode.ts`), and
builds its list again. Measured on 2.6.6 with a fake Console that disabled the
paid models: the same process went from 89 models to 9. So a failed turn reads
the current list next to all that this server listed before for the folder. The
model is gone only when one of the two has it as a free model, when the current
list has another paid model of its provider, or when the office seeded the
agent on it as a free model.
Otherwise there is no gone-model mark, and the chat line offers the model
picker and says what the lists show:

- The server has no key: add it.
- The key lists no paid model of the provider: it may have no balance or plan
  left.
- Neither is shown (the current list did not load or has the model again, or a
  server without the key had paid models): only that OpenCode cannot use the
  model.

It sends no `auth_needed`: the agent stays in error, so the Inbox shows it, and
a seeded agent can move to another free model (tasks 462b9891 and 54416fed).

Isomux keeps one list per server process and folder (`catalog.ts`). A turn
reads the kept list for the effort and the context limit and never waits for a
newer one. A listing (the picker, the daily check, a one-shot) asks for the
list of now, and so does a failed turn; that list then replaces the kept one.
The picker gets the kept list when the new one fails or takes over 3 seconds.

A list can also be a part. When a plugin file changes, OpenCode loads its
plugins again, and meanwhile the models from the config are missing, with every
row of `/api/plugin` still active. Measured on 2.6.6: 0.3 s plus the plugin's
own setup time, and the paid models of `opencode` too when its key is in
`opencode.json`. So a missing model counts only after 10 seconds. The exception
is a server with `OPENCODE_API_KEY` in its env whose list lost only models of
`opencode` or `opencode-go` and has no paid model of them left: a plugin reload
does not do that. Known limits:

- A plugin whose setup takes over 10 seconds.
- The first list of a server, which has nothing to compare with.
- A paid model that the config adds to `opencode`, on a server whose env key
  cannot pay.

The next listing repairs each of them.

A listed model the provider refuses with "Model is unavailable" quotes the
provider and offers the picker too; the agent is not flagged as gone.

At boot (after two minutes) and once a day, the server lists each OpenCode
agent's models as the picker does, one manager and folder at a time, and flags
an agent whose provider is listed without its model (`AgentInfo.goneModel`, in
memory only; a model change clears it). A list with no paid model of `opencode`
or `opencode-go` flags only an agent the office seeded on a free model of it.
The check reads that from the list, since the env can be newer than the server.
It takes only the list of now: when that fails, the check says nothing. A model
counts as listed again when every folder of the member's agents and schedules
on it lists it, so one agent in a deleted folder keeps its card open until a
turn on the model works. The check does not undo what a turn found after the
check started. A failed turn on a gone model flags it too. The header shows a mark that opens
the agent settings. A new gone model on the lobby agent, which faces visitors,
pages its manager. Nothing switches the model (task 73951c9f). A server the
check starts stops when its listing ends, so the check does not hold one for 10
minutes after each boot (task 256e3cee).

A gone model, a missing key and a key that cannot pay give the manager one
Inbox card for all agents and schedules they stop, in place of a Failed item
for each (task 454d4d15; "An OpenCode model that is gone" in `asks-design.md`).
The daily check lists the models of schedules for it too.

`opencode/fake` remains only in the deterministic tracer. New production
agents require an explicit discovered model. A legacy tracer record remains
truthful in history, killed-agent, and revive projections, but production
session creation gives one settings repair error and does not start, kill the
agent, or spend watchdog recovery budget. The OpenCode `/model` command points
to agent settings because its connected list is environment-specific.

OpenCode keeps Ask-only permission mode and exposes per-model effort, but no
sandbox or one-shot controls. Slide Mode therefore returns no job instead of calling the
unavailable OpenCode one-shot path with Codex's formatter model. Fresh offices
still seed only the existing Claude and Codex welcome agents; S5 does not add a
third welcome agent.

The shared cron definition and run types already preserve OpenCode plus a
composite model id, and S5 pins that serialization. S6 owns executable OpenCode
cron sessions, unattended permissions, explicit model selection, and all
three environment-key creation sites. It cannot rely on a model fallback.

The real-provider gate ran on 2026-08-28 with three explicit connected free
models. `opencode/hy3-free` and `opencode/mimo-v2.5-free` completed, returned
the canary, and matched the requested model in the adapter's outgoing
`prompt_async` body. `opencode/nemotron-3.5-lightning-free` timed out after the
fixed 120-second wait and is not certified. The gate recorded no provider
response content. The safe result is in
`opencode-gate/evidence/oc1-real-certification-2026-08-28.json`.

The opt-in harness accepts at most three explicit connected models, records
billed tokens, and fails after a response exceeds 200,000 input-plus-output
tokens per model. This is not a pre-spend cap. Its pre-spend bound is one short
prompt with a 120-second response wait per model and a stated $2 per-model
intent. The deterministic local gate provider still proves only the pinned
binary contract and is not a certified real provider.
7. **S6 - unattended run.** Run an OpenCode cronjob with standing allow rules.
   An unexpected permission or question fails visibly instead of parking.

The 2026-08-28 pinned probe used one shared server process for all cases. The
default agent asked for shell permission, `isomux-cron` completed the same shell
tool without a permission event, a denied question returned an ordinary failed
tool result and the model recovered, and an unknown agent failed without
falling back to the default agent. This makes the config revision a correctness
boundary, not only an update optimization. Raw results are in
`opencode-gate/evidence/s6-permission-probe-results.json`.
8. **S7 - release hardening.** Measure real-stream memory, prove update and
   rollback with the pinned binary/profile, scan for secrets, run final
   regression, and update every surface in `documentation.md`.

S7 pins the packaged runtime at three levels: the root alias, the platform
package selected by the resolver, and every Linux package in `bun.lock` all
name version `1.18.23` and the locked packages carry integrity values. A fresh
frozen install completed in a 2 GiB scratch scope on 2026-08-28 and the
resolved Linux binary reported `1.18.23`. The dated result is in
`opencode-gate/evidence/s7-release-hardening-results.json`.

Daily backup archives and updater snapshots contain the managed OpenCode
profile, including provider login state (a backup no longer does since task
f0bebb2b, `opencode-backup-clean.ts`). New partial archives, published
archives, and updater snapshots are mode `0600`. The partial is reserved at
that mode before `tar` opens it, so there is no more-readable window during a
large write. The matching backup verification sidecar was already mode `0600`;
the archive was the missing restrictive path. No off-box backup copier exists
in this repository as of 2026-08-28. Existing archives are not changed by the
code update. Operators should run `chmod 600 ~/isomux-backups/isomux-*.tar.gz`
and can run `chmod 700 ~/isomux-backups` to tighten the directory.

The automatic committed-artifact credential scan receives its synthetic
positive control directly, then scans the OC1 fixtures, the S6 evidence, the
generated login sources, and the server-record sources without an exclusion
list. The runtime-artifact scanner remains opt-in because normalized streams,
agent JSONL, cron JSONL, and browser payloads exist only after a run. A green
automatic scan does not claim that opt-in gate ran.

The real-stream memory gate ran on 2026-08-28 with
`opencode/mimo-v2.5-free`. Each independent level used a fresh server and
scope. For the active levels, every real model turn had a Bash tool running a
`sleep` process before and after the sample. The N=16 calibration measured a
5.084-second first-to-last tool spread. The measured N=16 run widened to 6.992
seconds. The derived holds were 45.3 and 51.0 seconds respectively, so the
60-second floor, not the calibration estimate, kept both barriers safe.

| Active turns | Core anon + kernel | Charged `memory.current` | Scope `memory.peak` | Summed PSS (descriptive) |
|---:|---:|---:|---:|---:|
| 0 | 458.9 MiB | 477.7 MiB | 561.7 MiB | 484.0 MiB |
| 1 | 505.2 MiB | 540.0 MiB | 571.3 MiB | 563.9 MiB |
| 8 | 603.0 MiB | 651.1 MiB | 679.1 MiB | 640.3 MiB |
| 16 | 526.2 MiB | 569.9 MiB | 650.5 MiB | 564.2 MiB |

The table shows one run per level; the N=0 and N=16 repeat ranges follow.

At the barrier, generation had finished and every active session was parked in
a Bash `sleep`. Core, `memory.current`, and PSS therefore describe parked
sessions. Only `memory.peak` covers the generation phase as well.

All four samples had stable cgroup PID sets, zero swap, and no `high`, `max`,
OOM, `pgscan`, or `pgsteal` movement. Two added fresh repeats at N=0 measured
core ranges of 448.3-513.3 MiB; two valid added N=16 repeats produced a combined
526.2-632.2 MiB range across the three valid N=16 runs. Three valid fresh runs
at each of N=0 and N=16 separate completely: every N=16 run exceeded every N=0
run on core, on `memory.current`, and on `memory.peak`, with gaps of 12.9, 33.6,
and 16.1 MiB. The runs interleaved in time rather than being blocked by level,
and host MemAvailable held within 19.9-20.0 GiB at loadavg 1.36-2.72, so drift
does not explain the separation. The direction is therefore established: 16
concurrent sessions cost more than an idle server. The magnitude is not. The
N=0 to N=16 core difference averages 92.0 MiB while the fixed-level ranges are
65.0 MiB at N=0 and 106.0 MiB at N=16, so the uncertainty is comparable to the
effect and no per-session figure or production ceiling follows. Ordering among
the active levels is likewise unresolved: the single N=8 core reading of 603.0
MiB falls inside the N=16 range. With three runs per level, complete separation
is the strongest available result and carries an exact one-sided probability
of 1/20 under exchangeability.

One additional N=16 attempt aborted before its barrier on a provider connection
error; it is retained as evidence and excluded from the ranges.

`memory.current` is the charged total, while the table leads with anon plus
kernel because file cache is reclaimable. The full cgroup counters, host
pressure, process PSS/RSS tables, barrier timestamps, calibration, repeats, and
aborted attempt are in the dated
`opencode-gate/evidence/oc1-real-memory-*` files. The earlier 2026-08-27
deterministic-provider figures remain topology evidence only.

The architecture image has no editable source in this repository. S7 does not
replace the binary image or keep using its two-backend caption as a current
architecture claim. A new source asset remains a documentation blocker.

## Slice gates and rails

Every slice runs focused tests, its deterministic end-to-end path, ESLint on
touched files, and `build:ui` when UI changes. A slice that changes a backend
union or switch also runs `tsc --noEmit`. S1b and later compare HTTP and SSE
shape from the real pinned binary against the recorded contract through the
local deterministic provider. S1b also has a repository scan that refuses any
binary launch outside the supervisor spawn builder.

Every process started from this worktree sets `ISOMUX_HOME` to a scratch path
under `/tmp` before importing a server module. Tests and demos record that path
and prove the live `~/.isomux/agents.json` did not change. Live provider checks
use scratch repositories only. Restart tests use a separate process, port, and
state root; they never restart the live office or repoint `~/isomux-active`.

OpenCode-spawning tests run in a memory-limited user scope and reap every child.
The limit is named per test: two competing startup attempts fit under 2 GiB;
larger concurrency probes use 4 GiB or another measured bound rather than
turning a cgroup kill into a false startup-lock failure.

The profile's `server.lock` is both the cross-process `flock` target and its
0600 pid/port/auth record. On Linux the supervisor runs the start helper under
flock(1); macOS has no flock CLI, so there the helper takes flock(2) on the
record itself before it reads it. Every start and stop takes that file lock, probes the record,
adopts a healthy or busy (health timed out, identity matches) pinned server,
and replaces a stale or unreachable process.
Turn entry probes the cached record in-process. It starts the locked replacement
path only for a dead process, a process marked unresponsive by an event-stream
deadline, or an unreachable process with no other active turn. Two sessions that find the same dead record converge on one replacement.
This applies after an Isomux SIGKILL and across test processes, not only inside
one supervisor object. An ordinary Isomux SIGINT or SIGTERM reaps the shared
server before the signal is re-raised. Each launch picks a free loopback port and passes it: 2.1.4 needs an explicit
port and prints no address to parse (gate T8). The helper checks
authenticated health before it writes the record. It retries when a healthy
child exits before its process identity can be read, and up to 3 times when
another process took the port first.
Two concurrent starts are proved by a `/proc` count of the exact pinned binary,
not by the supervisor registry. `supervisor.lock.test.ts` proves the lock on
both Linux and macOS with a health-only stand-in binary.

The environment identity hashes only the normalized configured office and user
environment-file paths. It does not hash file contents or inherited process
values. Thus, systemd values such as `INVOCATION_ID` cannot move the profile
after an Isomux restart, and a credential rotation can replace the server
without stranding durable sessions in a new profile. Paths, values, and
credentials do not enter profile directory names.
`ISOMUX_AGENT_TOKEN` is excluded from the shared server environment: it is a
per-agent capability and cannot be inherited by a server shared across agents.
The child first removes every inherited `OPENCODE_*` variable and then applies
only the reviewed launch controls. A pinned profile plugin requests the token
for the exact OpenCode session only while Isomux holds that session's active
turn lease. The request uses a Unix socket in a `0700` directory. The broker
checks the kernel's peer pid and uid (`SO_PEERCRED` on Linux, `LOCAL_PEERPID`
and `LOCAL_PEERCRED` on macOS), the process start identity (`/proc/<pid>/stat`
on Linux, `proc_pidinfo` on macOS), the session id,
and the active lease before it returns the token from memory. A missing or
unknown session id returns no token. The plugin is rewritten and hash-checked
immediately before each server spawn.

This is an authority-confusion control, not OS isolation. All agents run as the
same uid. An agent can read the shared server password and can ask that server
to run a command in another OpenCode session. The active-lease check reduces
cross-agent token acquisition to racing a genuine in-flight turn for that
session. A real isolation boundary requires a uid per agent or per user, which
is a separate project.

The idle timer starts only when both the lease count and active-turn count are
zero. The injected short-timeout tests prove both edges: an idle server is
reaped, and a turn that exceeds the timeout remains alive and completes.

Live scripts refuse to run without `ISOMUX_TEST_LIVE=1`. The stated budget is
$2 or 200,000 billed input-plus-output tokens for an ordinary slice, and $2 per
model for at most three certification models. The certification script records
tokens and fails after a response exceeds the limit; it cannot prevent that
spend. Its actual pre-spend bound is one short prompt with a 120-second response
wait per model. The dollar figure is intent because providers do not report
billed cost during the run. When no credential exists, a slice can commit in
the worktree after cheap gates, but its acceptance says the real-provider
tracer is unproved and parks the exact live command for Nil.

Stop immediately for a launch-control bypass, provider data reaching logs or
the browser, competing processes for one profile, cross-session event/file
mixing, a server reaped during an active turn, or real-binary contract drift.
Re-cut a slice after two failed focused
repairs of one invariant, one focused day without its tracer, or three focused
days in that slice. There is no separate whole-project deadline.

Expected OC1 implementation: 4-6 engineer-weeks. Fork failure reduces the
shipped capability; a failed security or isolation rail blocks release.

S1a intentionally treats an environment-file read failure during silent
automatic recovery as indeterminate and lets strict resume rebuild the
environment and surface the backend's more precise error. The Codex directory
scan-cap sentinel follows the same assume-durable rule; that impractical cap
branch is knowingly not covered by a focused test.

Residual two-backend assumptions recorded 2026-08-28:

- S5 pins OpenCode's existing observe-only busy-turn watchdog behavior at
  `agent-manager.ts:4251`; this is a regression pin, not a behavior change.
- S4 owns cwd-change classification at `agent-manager.ts:827`.
- S5 closes slide model selection at `agent-manager.ts:2466`, welcome-agent
  naming at `isomux-office.ts:480-484`, LogView engine display at
  `ui/log-view/LogView.tsx:1914`, and template handling at
  `ui/agent-templates.ts:384,415`.
- S6 owns cron permission defaults and UI at `agent-validators.ts:185`,
  `cronjob-manager.ts:352,430`, and `ui/components/CronjobDialog.tsx`.
  S6 passes the stable environment-source key at all three cron session
  creation paths. The OpenCode adapter rejects a missing key, so cron cannot
  silently join the default profile.

The S1b drift fixture covers only the real OC1 shapes emitted by the local
deterministic provider for session creation, prompt admission, assistant text,
and idle completion. It does not cover reasoning, tools, permissions, abort,
or provider error bodies; S3 adds those shapes. The fixture recorder refuses a
credential-shaped value before writing, and the final canary scan covers the
fixtures, normalized stream, and agent JSONL.

S1b replaces every real `session.error` body with one fixed safe message. The
adapter cannot classify a real authentication failure from that message. S2
must add and review the safe error keep list (`name`, `message`, `statusCode`,
and `isRetryable`) before it enables the terminal login card. The credential
boundary does not promise that retained free-form messages contain no internal
stack or implementation detail; `SafeOpenCodeError` means credential-safe, not
internal-detail-free. The S6 unknown-agent probe observed such a stack trace.
The credential canary must stay green for the normalized stream and agent
JSONL.

S2 pulls one narrow provider-discovery check forward from S5. When OC1 reports
the observed no-credential `UnknownError` / selected-model-not-found shape, the
transport queries the server's sanitized `connected` provider IDs on that error
path only. A connected provider with a missing model is a gone model, or a
paid one that OpenCode hides from a server with no key or one that cannot pay.
This prevents the current `opencode/fake` tracer model, deprecated models, and
mistyped models from producing false login cards.

A `ProviderAuthError`, a 401, or a model-not-found with the provider not
connected is a sign-in failure only when `OPENCODE_API_KEY` would fix it: the
model is of `opencode` or `opencode-go`, the server process started without
that key, and the server never listed the model as free (task
10a09ec8). Only then does the transport send `auth_needed`. Otherwise the
member reads OpenCode's message as the provider's words, under the "model
unavailable" line for a provider that is not connected; with no message, a
sign-in line that names the model. A 403 is a provider refusal. A refusal which
says that the key has no plan or no balance (`openCodeKeyCannotPay`: a 402, or
OpenCode Go's 403), and a list with no paid model for the key, also start the
fallback to the office key when it is on (`server/provider-fallback.ts`, task
b353f52a). Go's 403 counts only for an `opencode-go` model: the fallback moves
all of the member's agents, and on Zen a 403 can be about one model. Nobody
measured the body of Go's 403 on a turn: the reading follows OpenCode 2.6.6 and
the report in GitHub #133. The gone-model
line, the not-connected line, that sign-in line and a 403 without the
provider's words offer the model picker; the `auth_needed` line does not.

Isomux does not keep a copy of the server's output below `STATE_ROOT`.
OpenCode itself appends the same lines to `data/opencode/log/opencode.log` in
the profile and keeps that file across servers; 1.18.35 never rotated it, and
2.1.4 trims it in place on a timer (`util/src/observability/logging.ts`). The server start makes its folder 0700 and the file 0600, and moves a file
over 10 MB to `opencode.log.1`, replacing the older one. A failed turn's
journal line names the log. Each silent event stream writes one
`event_stream_silent` journal line before its recovery acts: the agent and
session, the last frame and the turn's own last frame with their times, what
the turn waited on (no prompt yet, a permission request, a running tool, a
provider retry, a model request), the health probe, how the recovery ended,
and OpenCode's log. It carries OpenCode type and tool names only, never a
frame body. Each drop of a turn's stream writes one `event_stream_dropped`
line with the same fields, whether it reset or ended, the dropped stream's
chunk count, and how the drop ended: recovered, completed, server stopped,
ended, or failed with the guard that failed it. A turn that fails because its server stopped answering or
stopped, before the run sent any frame beyond its input's queueing and before
any steer, goes once more to the replacement server (GitHub #87): first it
cancels the lost input's pending inbox row, which a frozen server keeps (measured from 2.2.7 to 2.6.6)
and its replacement would promote with the next prompt, and it does not
retry an input the replacement's history already holds. The transport names
each prompt's input (`id` on the prompt route, a new one for the retry), so
both checks find the input by its id even when the prompt got no answer. The chat shows a
notice and the journal a `turn_retried` line with the old server's pid. The
next turn after any failed turn cancels that turn's pending input the same
way. Every start and adoption also makes the profile
folder 0700 and both databases (`opencode.db` and `opencode-v2.db`) with their
`-wal` and `-shm` files 0600: they hold OpenCode's account and credential
tables. A
startup stops after one non-bind error. The member reads one plain line with
the reason, and a `server_start_failed` line in the service log has the full
error (`start-failure.ts`); neither holds any output of the server. For one diagnostic run, an operator can set
`ISOMUX_OPENCODE_DEBUG=1`; this keeps each start's stdout and stderr in an
owner-only folder under `startup-output` in the profile, and each later start
keeps only the four newest. The operator must treat that output as
secret-bearing. Without it, a start removes the folders of earlier starts.

## Open questions

- What memory ceiling is safe under real provider streams and large tool
  results?
- What exact subpaths and packaging layout hold the pinned binary and the
  profiles below `STATE_ROOT`?
- Which provider login methods, beyond a manual API key, are certified in the
  first release?
