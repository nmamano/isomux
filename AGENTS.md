# Isomux

Isomux is a meta-harness: it sits one level above Claude Code, Codex, and OpenCode and manages multiple agents, adding inter-agent messaging, a shared task board, human collaboration, a mobile UI, and more. See the README.md for a full feature overview and setup instructions.

## How to develop

The running server is on localhost:4000, managed by systemd as the user-level service `isomux`.

Server-side code changes always require a restart. Restarting the server is mildly disruptive: it stops every agent in the office until the user re-engages them.

For UI changes, run `bun run build:ui`. Outputs to `ui/dist/`, which the server reads per-request. No server restart needed, only a page refresh.

On a fresh checkout or worktree, run `bun run build:ui` before `bun test`. Tests that serve the app shell or PWA assets need the built files.

Create a ready worktree from the main checkout with `scripts/worktree-setup.sh <name>`; it installs the control-plane/web dependencies too, which root tsc needs. Remove one, or a leftover folder git no longer lists, with `scripts/worktree-remove.sh <name> [--force]`.

`bun run ci` is the full CI gate, and the pre-push hook runs it (off Linux, it skips it unless `isomux.ciRemote` is set). `bun run ci:remote [<rev>]` runs it for one commit on another machine when the clone's git config `isomux.ciRemote` names one; see `internal-docs/testing-guide.md`.

The repo is public: never write the maintainers' box names, host names, tailnet name, box configuration or check dates into a tracked file; describe a machine generically (a test box, office-host.example-tailnet.ts.net). `scripts/ci-remote.sh` (CI and `--gate`) runs `scripts/private-names.ts` on the commit, with a gitignored deny list in `internal-docs/private/`; without that file it skips.

If a run reports a test timeout, run the affected file alone before you
attribute later failures in that file. As measured 2026-08-29, Bun 1.3.11,
1.3.14, and 1.4.0 do not stop a timed-out test body. It can continue to change
shared state after teardown and make later tests fail.

A `*.dom.test.tsx` file mounts a React component in happy-dom. Read the render
test rules in `internal-docs/testing-guide.md` before you write or edit one. The
file shape is load-bearing: a static import of UI code evaluates it before the
DOM exists, which can pass and record the wrong state rather than fail.

Proactively remind the user of what steps they need to take to do what they want: e.g., to test a front-end only change, or a server change in main, or a change in a worktree. Offer to do the steps yourself. After completing a feature or batch of fixes, offer to the user to commit.

If an action runs into permission issues because it's a destructive action, let the user know and give them the command they need to run to do it themselves.

Debug agent issues by reading logs at `~/.isomux/logs/<agentId>/<sessionId>.jsonl`.

Look at UI changes instead of assuming them. A box set up by `deploy/install.sh` normally has headless Google Chrome at `/usr/bin/google-chrome` (the installer warns and carries on when it cannot install one). Server Chrome supports `preview-url` cards through `server/preview-capture.ts`; Playwright launched by hand can also use that executable for local fixtures without a browser download. The interactive `browser` affordance uses the manager's paired desktop Chrome and an explicitly offered tab through `server/browser-extension-session.ts`. It does not launch a server browser or read saved server login profiles.

## Engines

Claude Code, Codex and OpenCode agents are all first class. A change to a surface an agent uses (system prompt, skills, environment, office routes, session lifecycle) names in its hand-off the engines it was checked on, and the reviewer checks that line. `bun run test:conformance` runs office work on each engine.

## UI rules

Nil's rules for every UI change. A diff that breaks one does not pass review or sign-off.

- Every button has a background. A button is never bare text or an outline only. "Buttons without background should not be a thing anywhere in isomux."
- A view does not jump up or down while it loads. What does not depend on the data (headings, page buttons) draws at once; the data part draws its real controls, disabled and dimmed, or placeholders of the same height, until the data arrives. Never an empty box or a panel that grows. A value that fills in on a line that is already there is fine: its place shows the loading dots (`LoadingDots`) until it arrives. Never hold a view back to avoid a shift. Check it with `scripts/loading-check.sh` (`internal-docs/ui-verification.md`).
- The product name is Isomux, capitalized, in every string a person reads. Lowercase only where it is a literal (a command, a path, a package, a unit or domain name: brew upgrade isomux, systemctl --user restart isomux, isomux.com).
- An agent selector groups agents by room.
- A value inside a sentence (a name, an email, a path, a host, a variable name) looks unlike the words around it: the `Data` component (`ui/components/Data.tsx`), through `rich()`.
- Show each fact once in a view: no notice that repeats a card beside it, no raw error under a card that says the same.
- An error a member reads gives the reason in plain words. The raw error, its code and paths go under Details; a card shows the first line.
- Markdown and code render: never raw `**` or backticks. A command or an id a member passes on shows as code, with a copy button.
- One look per kind of control: the buttons of a page look alike, and a setting uses the same control wherever it shows.
- Nothing moves when a row changes state (hover, rename) or for another role: the other columns and items keep their place.
- Check every view at phone width. On a phone and in the browser extension popup, the main actions show without scrolling; hints and secondary items go below them or are cut.
- A control the member cannot use looks disabled (dimmed), not like a normal input.
- A destructive action that cannot be undone (delete, remove, disconnect, reset, revoke, kill, clear) asks "are you sure?" before it runs. An action with an Undo does not. Use the in-page confirm the UI already has (a button that turns into "Confirm?" on the first click, or a confirm dialog), never the browser's `confirm()`. "Destructible and reversible actions should always have an "are you sure?" step."

## Code rules

For new and changed code. A diff that breaks one does not pass review.

- A process that moves through steps keeps one explicit state (one union value), not several flags that only make sense together (`internal-docs/implicit-state-machines.md`).
- On a hot path (request, WebSocket, boot, turn start), independent async calls run in parallel, not one after another.

## Dependencies

Add a dependency only when no Bun built-in does the job and our own code would be long or easy to get wrong. A package that shipped code imports or runs goes in `dependencies`, any other in `devDependencies`. Every version is exact: `scripts/dependency-pins.test.ts` fails on a range.

## Formatting and linting

Run prettier ONLY AFTER final human approval for commit. Do NOT format changes before human review. In particular, only run `prettier --write` after final approval; it changes files in disk which corrupts agent context and triggers file re-reads.

Run ESLint during development. A good time to do it is right before human review.

ESLint warns (`max-lines`) on a file over 3,000 lines. Do not make such a file longer; splitting it is a task of its own. `server/agent-manager.ts` has its own limit, an error: move a part out instead of raising it, and lower it with each part.

## Key decisions (do not revisit)

- Single Bun process. No Node or separate API server. Tasks and the office audit log use one SQLite file through bun:sqlite; all other state stays in plain files.
- Agent = persistent identity. Conversation = resumable session.
- 8 front desks per room, plus a back room of up to 100 seats (internal-docs/back-room-design.md).
- Subscription auth via the provider's own CLI - Isomux never handles API keys.
- Browser auth: invite-link cookie sessions. The first owner claims with the setup key (`server/setup-key.ts`: `ISOMUX_SETUP_KEY`, else a key file the server makes and prints in a setup link; the server binds 127.0.0.1 pre-claim); once an owner exists, only owners can mint further invites. By default agents inherit no special auth privileges; an opt-in per-agent `privileged` flag grants a curated subset of the spawning user's room-scoped operator capabilities (drive other agents' sessions + cron over its own jobs) while keeping agent scope (never impersonates the user, never reaches owner/user administration). See `docs/access-and-invites.md` for the owner flows and `docs/security-audit.md` section 6.2 for privileged agents.
- REST API to give agents extra affordances (like messaging other agents or showing a diff).
- Single Bun process means no caller-controlled CPU-bound work on the main thread. Conversation-log search is the one place that would otherwise break this (caller-supplied regexes plus JSON parsing over every session), so its scan runs in a short-lived child process the parent can SIGKILL - `server/log-search-child.ts`. A Worker was tried first and is NOT sufficient: `terminate()` does not preempt running JavaScript, so a scan with no interruption point cannot be stopped at all. Only a killable process gives a real deadline. The invariant is architectural, not a benchmark: aggregate caller-controlled matching cost is unbounded, belongs off the event loop, and must be stoppable. Measurements live in that module's header and its test, not here.
- Agent-built apps run as systemd **user** units that Isomux generates; `server/app-supervisor.ts` is the only runtime module that manages those units. The registry owns names and ports: both are fixed for an app's whole life, and deleting an app frees both for reuse. A name's hostname is stable across reuse; a separate registration identity binds and retires all server-held sessions, credentials and routes before the name or port becomes free. `server/app-hosts.ts` classifies an incoming Host before URL parsing, authentication, and route dispatch, and diverts an app hostname into its own arm (`app-auth.ts`, `app-proxy.ts`, `app-ws-relay.ts`), which can never reach an office route. `tls-ask.ts` is the certificate-admission route the terminator calls directly; it is an office route that refuses every request that came through a proxy, and the public edge refuses it too. An app is also an identity: `server/app-tokens.ts` mints it a token whose one capability reaches one route - messaging the agent that registered it. The token store keeps only the hash; the raw value lives in the app's 0600 systemd EnvironmentFile, which is what lets the token survive an Isomux restart without bouncing the app.
- Codex integration uses the App Server, not `@openai/codex-sdk`. App Server is OpenAI's first-class integration for UI clients.
- OpenCode integration uses the pinned bundled server. One supervised server and profile are shared by agents with the same environment-source identity.
- React/SVG for rendering. Bun's bundler, no Vite.
- The system prompt is identical on every turn of a session. A value that changes per turn (a handle, a nonce, a timestamp) never goes in it: a changed prompt defeats the provider's prompt cache on every turn.
- The system prompt and the agent reference pages have byte caps, tested in `server/test-support/system-prompt.test.ts` and `server/agent-reference.test.ts`. A new prompt line pays for itself with a cut elsewhere. A page is at most 8 KB as served. The tests warn over 90%, and `scripts/ci-remote.sh --gate`, and `ci:remote` at the merge, fail a diff that makes a prompt or a page over 90% grow: cut first, then move what is left over to a reference page or a sub-page (`internal-docs/system-prompt-pointers.md`). Raising either cap needs Nil.

## Project layout

- `site/` - Landing page and demo, served at isomux.com by `site-host/` on our VPS. `bun run build:demo` builds the office and standalone app entries from `ui/demo-entry.tsx`, `ui/demo-app-entry.tsx`, and their HTML templates into `site/demo/`. `site/docs/**` and the generated files under `site/demo/` are build outputs (gitignored, regenerated by `bun run build:docs` and `bun run build:demo`) - editing them directly looks like it works, then vanishes on the next build. Edit `scripts/build-docs.ts`, `ui/demo.html`, and `ui/demo-app.html` instead.
- `api/` - Functions for isomux.com. `site-host/server.ts` serves every file here as a public endpoint unless its name starts with `_` or `.` or ends in `.d.ts`, so helpers and tests take a `_` prefix. `api/_public-files.test.ts` pins the public set.
- `internal-docs/` - Design documents, plans, and reference material. `documentation.md` is the index of every user-facing copy surface to update when features change.
- `deploy/` - Unattended VPS installer (`install.sh`), documented in `docs/self-hosted.md`. Its helper scripts (`harden-ssh.sh`, `oom-protect.sh`, `bwrap-apparmor.sh`, installed on the box as `isomux-harden-ssh` / `isomux-oom-protect` / `isomux-bwrap-apparmor`) are also **embedded verbatim inside `install.sh`**, which is downloaded and run on its own and cannot read repo files. Edit the helper, then run `bun run scripts/embed-deploy-scripts.ts`; `deploy/install-sh.test.ts` fails if the copies drift.
- `control-plane/` - Provisioning for Hosted Isomux: the provider adapter (Contabo) and the SSH driver that turns a provider API call into a live HTTPS office, then removes our own access and proves it is gone. An operator CLI, not part of the server - nothing here runs in an office. Its `README.md` records what the Contabo API actually does, which differs from its documentation in several load-bearing ways. Design: `internal-docs/control-plane-design.md`.
- `wake-server/` - The server that asks Apple to wake an iPhone when an office has something new. Not part of an office. It runs on our VPS, and its `README.md` has the contract with the offices and the app, which may not change.
- `scripts/` - Build and release tooling: `build.sh` (UI bundle), `release.sh` (tag a CalVer release), `update.sh` (customer-box updater; installed as `isomux-update`), `embed-deploy-scripts.ts` (sync the copies above). Release process: `internal-docs/release-design.md`.
- `skills/` - Skills bundled with the project, available to every Isomux agent.
- `shared/` - TypeScript types shared between server and UI.
- `server/` - Bun HTTP + WebSocket server, agent lifecycle, provider backends.
- `ui/` - React frontend.

### Key paths

- `~/.isomux/` - all persisted state: agent configs, conversation logs, cronjobs, tasks, office prompt, user profiles.
- `ui/dist/` - UI build output (gitignored).
- `server/isomux-office.ts` - the server entry point, named so the office's command line is recognizable. `server/index.ts` remains as a shim for systemd units written before the rename - don't delete it. The office's wiring lives in files next to it by concern (`office-move-wiring.ts`, `office-apps.ts`, `office-webhooks.ts`, `office-removed-members.ts`, and other `office-*.ts`): put new wiring there, or in a new one, not in the entry point.
