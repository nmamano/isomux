# OpenCode 2.4.4 re-run of the gate

Date: 2026-12-03\
Task: `be6635ff` (filed from task `824be3df`, GitHub #87)\
Result: **the pin moves to `@opencode/cli` 2.4.4 with five Isomux changes
(F1-F5 below).**

The items of [`report-2.2.7.md`](report-2.2.7.md) ran again on 2.4.4: the
reload window, P3, S9, P6, P1, P2, P4, P8, skill folders, `/goal`, flag-gated
tools and the edited credential migration. New probes covered what 2.3.0 to
2.4.4 changed: the model list before plugins load, the `machines` flag,
background subagents, the frozen input of GitHub #87 and its WAL hypothesis.
An audit of the upstream source, tag v2.2.7 to tag v2.4.4, checked each
behavior that Isomux code names.

## Tested versions and host

- `@opencode/cli` 2.4.4 (released 2026-12-03), from the worktree install.
- `@opencode/cli` 2.2.7 as the baseline, from the main checkout; 2.2.5 for
  the forward migration of P8.
- Host: a Linux test box. Model calls went to the gate mock. Each server ran under
  its own HOME, XDG and TMPDIR directories below `GATE_ROOT`.

The probes are the scripts of [`harness-2.1.4/`](harness-2.1.4/),
[`harness-2.2.5/`](harness-2.2.5/) and [`harness-2.2.7/`](harness-2.2.7/), run
as they are, with `GATE_V1_BIN` = 2.2.7 and `GATE_V2_BIN` = 2.4.4. The labels
inside the scripts name the role, not the version; each evidence file records
the version from `GET /api/info`. [`harness-2.4.4/`](harness-2.4.4/) holds the
new probes. The evidence is in [`evidence/2.4.4/`](evidence/2.4.4/).

## Verdicts

| # | Check | 2.4.4 | Evidence |
|---|---|---|---|
| Reload | A tool call while an earlier plugin reloads | PASS, as 2.2.7: read 3/3 and shell 3/3 wait for the reload and are denied. | `reload-window.json` |
| P3 | Safety plugin, load check, order | PASS, as 2.2.7. Active in 20 of 20 new folders, median 620 ms, max 3548 ms (2.2.7: 540 ms, 4456 ms). A prompt sent with no plugin check was denied 8 of 8. `GET /api/model` as the first request to a new folder now answers before the folder's plugins are active (20 of 20); see F1. | `sp-p3-plugin-order.json`, `sp-p3-failclosed-race.json` |
| S9 | Secrets | PASS, as 2.2.7. | `sp-s9-secrets.json` |
| P6 | Process identity and footprint | PASS, as 2.2.7. The census adds one check, a probe of a local model server on 127.0.0.1:8000 (no listener there). | `sp-p6-ancestry.json`, `sp-p6-census-v2.json`, `sp-p6-pty-sigkill.json` |
| P1 | Permission keys | PASS: the 45 cells give the same results. Agent and model lists read before the folder's plugins load are shorter (F1). | `pm-p1-observed.json` |
| P2 | "Always" scope | PASS, as 2.2.7. | `pm-p2-always-scope.json` |
| P4 | Config layers and environment | PASS, as 2.2.7. | `pm-p4-layers.json` |
| P8 | Migration and rollback | PASS. A 2.2.7 profile on 2.4.4, back on 2.2.7, and on 2.4.4 again; and a 2.2.5 profile forward to 2.4.4. Each step lists every session with the same messages and continues one with its history. | `mg-p8-migration-rollback.json` |
| Migration 20260805200742 | The legacy credential import | As 2.2.7. | `migration-200742.json` |
| Flags | Tools that a feature flag turns on | As 2.2.7, plus `machines` (F4). | `flags.json`, `machines-*.json` |
| Skills | Skill folders | PASS: the same four folders. | `skill-folders.json` |
| `/goal` | Prompt text with a slash command | PASS, as 2.2.7. | `goal-prompt.json` |
| #87 | Frozen input, WAL, heavy turn | See "GitHub #87". Not reproduced. | `probe-a-frozen-input.json`, `wal-open.json`, `heavy-turn-*.json` |
| Live | `bun run test:opencode`, with `OPENCODE_API_KEY` set | 206 of 206 pass on the 2.4.4 binary (9c28026b), with the live cases for F2, F4 and F5 (a background subagent's wake as a turn of its own, and a stop during the owned turn). | - |

## What 2.4.4 breaks, and the changes

- **F1: the model list before plugins load** (upstream #63814). 2.4.4
  answers `GET /api/model` at once: first no model, then the models of the
  plugins that loaded first, and the full list only when the folder's
  activation ends. Measured (`catalog-timing.json`, 3 runs per version): 2.4.4
  gave 0 models for 0.5-4.2 s, then 10 (no model of the folder's config
  provider), and all 11 at 4.1-4.7 s; 2.2.7 gave all 11 at its first answer
  (5.5-5.7 s, it waited for the plugins). Without a change, the kept catalog
  would keep a short list, and a turn's effort would fall back to the model's
  default. `catalog.ts` now polls `GET /api/plugin` until it lists the
  folder's rows and none is `loading`, then reads the list. The list is final
  then (`core/src/plugin.ts` publishes the inventory in one batch), so an
  empty one still fails at once. The plugin wait shares the catalog's cap and
  has its own error.
- **F2: automations** replace schedules. The `automation` tool namespace is
  on by default (`automations` config key, `?? true`; no flag), and a run
  starts a prompt or a shell command on the OpenCode server, not through the
  transport. Every Isomux agent's rules now deny `automation_create` and
  `automation_resume` (tool id `<namespace>_<name>`), as they denied
  `opencode_schedule_create` and `opencode_schedule_resume` on 2.2.7.
  `automation_list`, `_pause` and `_delete` stay. Live case in
  `opencode-access.live.test.ts`.
- **F3: media tools.** `experimental_image_generate` became `generate_image`
  and reads each of `images`; the new `generate_video` reads `start`, `end`
  and each of `references`. Both read a value that is not an http(s) URL as a
  path and write to `path` (`tool/plugin/image-generate.ts`,
  `video-generate.ts`). The safety plugin checks each such value as a read
  and `path` as a write (`MEDIA_TOOL_SOURCES`, own keys only).
- **F4: the `machines` flag.** With `experimental.machines: true` in a
  project or member config, `read` of `"local:/abs/path"` reads outside the
  folder, and Isomux's policy saw the name as a path in the folder
  (`machines-local-read.json`: the canary reached the events). A flag is read
  first from `OPENCODE_FLAGS`, then from the `experimental` block of the
  highest config layer that has one (`core/src/flag/resolve.ts`). So an
  `experimental` object in Isomux's top layer would replace the member's whole
  block: measured, a member's `todo: true` lost `todowrite`
  (`machines-experimental-merge.json`). `openCodeServerEnvironment` now sets
  `OPENCODE_FLAGS=-machines`: the local read fails and `todowrite` stays,
  also with a member `OPENCODE_FLAGS` of `all` or `todo` (dropped there in
  any case). With the flag off, upstream reads the literal name, which the
  policy checks.
- **F5: background work wakes the agent** (upstream #63382, 2.3.0, no
  flag). The `subagent` tool always returns at once with the child's session
  id, and the parent's execution ends about 0.6 s later. When the child goes
  idle, OpenCode enqueues a synthetic `<background-result>` item into the
  parent and runs a second parent execution by itself
  (`subagent-background.json`; on 2.2.7 the parent waited for the child in
  one execution). The end of other background work (a shell moved to the
  background, a media or Code Mode job) wakes the parent in the same way,
  and background shells did so on 2.2.7 already. Before this change the
  transport stopped reading at the owned turn's end: the woken reply did not
  show, and a child's later permission ask hung. Nil's decision: such an
  execution shows as a turn of the engine's own, as Claude's background work
  does. The OpenCode backend declares `engineTurns`. While background work
  runs, or for 30 s after it ends, the transport reads the stream between
  turns. An execution of the agent's session that Isomux did not send opens
  a turn (`turn_started` first, so the desk is busy before the first part
  ends), and its `turn_completed` ends it. The desk lists the work from
  `experimental.job.updated`, the subagent sessions and background shells
  (`background_tasks`); each stream between turns reads the running jobs
  again, so an end sent while no stream was open is not lost. A live
  child's permission ask reaches the member between turns, and an owned
  turn's end leaves it open. While a subagent runs on after its turn, that
  turn's hold on the server and its office-call authority stay until the
  last one ends, as on 2.2.7, where the child ran inside the turn. A stop cancels
  each live subagent's job. A cancelled child still reports to the parent,
  and the report wakes it (`subagent-cancel.json`, job cancel and child
  interrupt alike), so the stop interrupts that execution at its start and
  shows no turn. Background shells stay running on a stop, as on 2.2.7.

## Other changes

- **Gemini** turns post to `/v1beta/interactions` with the model in the body
  (2.2.7: `models/<id>:streamGenerateContent`). The key still goes in
  `x-goog-api-key`; `supervisor.test.ts` matches the turn by path or body.
- **Events.** `session.step.first-token` is new; the transport ignores it.
  `s1b-text-contract.json` lists it. The event types the transport reads
  have the same schemas.
- **Provider timeouts.** Five minutes to the first response header, ten for
  the Gemini and DeepSeek families (new), and fifteen minutes between stream
  chunks; `timeout` has no default. `opencode-oc1-scope.md` now says so.
- **#64532** removes a passive WAL checkpoint at database open. It prints
  nothing.
- **Lock file.** 13 of 13 package hashes match the registry, the same 12
  platform packages, and postinstall stays blocked.

## GitHub #87

Not reproduced on either version; the WAL hypothesis is not confirmed.

- Frozen input (`probe-a-frozen-input.json`, 4 runs per version): a server
  frozen right after the answer keeps the input as a pending inbox row, and
  its replacement promotes it with the next prompt unless it is cancelled.
  The same on 2.2.7 and 2.4.4, so the retry of task `824be3df` fits 2.4.4.
- A 406 MB WAL at open (`wal-open.json`, 3 runs per version): the health
  check answered in 0.9-1.1 s on 2.4.4 (2.2.7: 2.2-2.9 s), the session list in
  1.3-1.4 s (2.2.7: 0.07-0.24 s), and no request went silent.
- Heavy turns (`heavy-turn-*.json`, 10-12 steps of 2 MB tool output): the
  same outcome per configuration on both versions; the health check never
  stayed silent past one 2 s poll.

## Residual risks

- Migration `20261116043204_automation` carries a live 2.2.7 schedule over
  as an automation when it is a plain prompt with no check and no run limit,
  and drops the others (from the source). So a schedule made before the
  2.2.7 deny (task `7c765af8`) can still fire on 2.4.4;
  `automation_pause` and `_delete` stop it.
- What a run of an automation checks, by action (from the source, not
  measured):
  - A prompt action runs as an ordinary turn in its target session, or in a
    new child of the creating session with the parent's permissions, so the
    agent's rules and the safety plugin's `execute.before` apply
    (`core/src/automation.ts:403-436`, `core/src/tool.ts:167,242`).
  - A code action runs under an unattended allow for the tools approved at
    creation, and a deny added later still wins
    (`core/src/automation/code.ts:193,217`).
  - A shell action is approved once at creation. Each run skips the
    permission check and `execute.before`, so the office policy never checks
    its command (`core/src/automation/shell.ts:66`). Only the shell
    `create.before` hook runs, where the safety plugin scrubs the environment
    (`core/src/shell.ts:860`). Same shape as the 2.2.7 schedule risk; task
    `25ac1be4` holds that probe.
- A member's own config or a project config at Standard can still turn on
  other flags (`todo`, `artifacts`), as on 2.2.7.
- Background work that outlives the Isomux server: a resumed session starts
  with an empty list, so a wake while no transport reads it runs unseen, as
  before this change.
- A wake whose start falls between two streams (a reconnect, a turn's
  end, the start of an owned turn) runs unseen: the reply is in the
  history but shows no turn.
- A subagent that runs on holds the shared server as a turn does, so a
  saved setting's server replacement waits for it, as on 2.2.7.
- A stop's cancelled child still costs one model request: the woken
  execution starts before the interrupt reaches it.
- `catalog-timing.json` is the evidence for the short list; a slower folder
  waits up to the catalog cap, then the turn runs with the effort notice.

## Reproduction

Run each probe with Bun, with `GATE_ROOT`, `GATE_V2_BIN` (the 2.4.4 binary in
the Isomux `node_modules`) and `GATE_V1_BIN` (a 2.2.7 binary).
`harness-2.4.4/` scripts import `harness-2.1.4/` by relative path, and
`policy-local.ts` imports the Isomux policy from the repository.
