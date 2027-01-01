# OpenCode 2.6.7 re-run of the gate

Date: 2026-12-31\
Task: `47c59869`\
Result: **the pin moves to `@opencode/cli` 2.6.7. The adapter needs no change.**

The items of [`report-2.6.6.md`](report-2.6.6.md) ran again on 2.6.7. New
probes cover what the version changes: the effort levels of each listed model,
a turn on the effort "persistent", and the output of a shell command in Code
Mode. The upstream source, tag v2.6.6 against tag v2.6.7, was read where
Isomux depends on it. Most of that range is OpenCode's desktop app.

## Tested versions and host

- `@opencode/cli` 2.6.7 (released 2026-12-22).
- `@opencode/cli` 2.6.6 as the baseline.
- Host: a shared Linux test box under load. Timings compare the two versions
  in the same run, not with the numbers of earlier reports.

The probes are the scripts of the earlier harness folders, run as they are,
with `GATE_V1_BIN` = 2.6.6 and `GATE_V2_BIN` = 2.6.7.
[`harness-2.6.7/`](harness-2.6.7/) holds the new probes. The evidence is in
[`evidence/2.6.7/`](evidence/2.6.7/).

## Verdicts

"As 2.6.6" means that the evidence file, compared field by field with the one
of 2.6.6, differs only in ids, paths, counts of polls and times.

| # | Check | 2.6.7 | Evidence |
|---|---|---|---|
| Reload | A tool call while an earlier plugin reloads | PASS, as 2.6.6. | `reload-window.json` |
| P3 | Safety plugin, load check, order | PASS, as 2.6.6. Active in 20 of 20 new folders; a prompt sent with no plugin check was denied 8 of 8. | `sp-p3-plugin-order.json`, `sp-p3-failclosed-race.json` |
| S9 | Secrets | PASS, as 2.6.6. | `sp-s9-secrets.json` |
| P6 | Process identity and footprint | PASS, as 2.6.6. | `sp-p6-ancestry.json`, `sp-p6-census-v2.json`, `sp-p6-pty-sigkill.json` |
| P1 | Permission keys | PASS: every cell gives the same result. | `pm-p1-observed.json` |
| P2 | "Always" scope | PASS, as 2.6.6. | `pm-p2-always-scope.json` |
| P4 | Config layers and environment | PASS, as 2.6.6. | `pm-p4-layers.json` |
| P8 | Migration and rollback | PASS. A 2.6.6 profile on 2.6.7, back on 2.6.6, and on 2.6.7 again: each step lists every session and continues one with its history. The tables and columns are the same. | `mg-p8-migration-rollback.json` |
| Flags | Tools that a feature flag turns on, and `machines` | As 2.6.6; the flag `env_secrets` is gone. `OPENCODE_FLAGS=-machines` still holds. | `flags.json`, `machines-*.json` |
| Removed flags | A config and `OPENCODE_FLAGS` that still name them | PASS: the server starts, drops the names and keeps the rest of the file. | `removed-flags.json` |
| Session tools, subagents, restart | The items that 2.6.6 added | As 2.6.6. | `cross-session.json`, `nested-subagent.json`, `subagent-*.json`, `restart-resume.json` |
| Skills, `/goal`, credential migration | | As 2.6.6. | `skill-folders.json`, `goal-prompt.json`, `migration-200742.json` |
| Model list | Before the folder's plugins load | As 2.6.6: short at first, final when the plugins are active. | `catalog-timing.json` |
| #87 | Frozen input, 406 MB WAL, heavy turn | As 2.6.6: the input stays a pending row, and no request goes silent. | `probe-a-frozen-input.json`, `wal-open.json`, `heavy-turn-10x2mb-1500.json` |
| Compaction, context caps | | As 2.6.6, to the token. | `compaction-point.json`, `context-caps.json` |
| Effort levels | The levels of each model in the Isomux picker | Two models get "persistent"; see below. No model lists "ultra". | `effort-levels.json` |
| Persistent | Turns through the Isomux backend | PASS: no reminder in the chat or in the history, each turn ends as completed, and no turn of OpenCode's own follows. A Stop ends the turn and its model request. | `persistent-turn-*.json` |
| Shell output | 900 KB in a Code Mode script | The script gets all of it (2.6.6: 51 KB). The events and the stored rows do not grow. | `shell-output.json` |
| Live | The live test suite (`bun run test:opencode`) | PASS: 102 pass, 0 fail, 0 skip. | |

## What 2.6.7 changes

- **The effort "persistent".** It adds an instruction and hidden reminders to
  the session that tell the model to use a 24-hour time budget fully. 2.6.6
  offered it on `openai/gpt-6.3-astra` only. 2.6.7 offers it on each Responses
  model that lists the effort "disabled": also
  `openai/gpt-6.3-astra-healthcare` and `opencode/gpt-6.3-astra`, of 837
  listed models. No other model changes its levels.
  Decision (Nil, 2026-12-31): OpenCode agents keep the level on every model
  that lists it, and its label no longer says "Codex only". On OpenCode Zen an
  agent at this level can work up to 24 hours on one message, and Zen charges
  for each token.
- **Removed:** the `env_secrets` experiment with its tool, routes and event,
  the `wait` tool, and the idle compaction. Each was an opt-in flag. A
  migration empties the table `env_secret`; the table stays, so a backup of an
  older profile can still hold values, and the backup cleaner keeps reading
  it.
- **`identity_status` is always on:** a provider with an OpenID Connect
  identity reports that it needs a sign-in while nobody is signed in.
- **MCP sign-ins.** A refused refresh empties the saved sign-in and marks it
  as rejected. 2.6.6 deleted the row.
- **Tool errors.** The error of a failed tool can start with the note that its
  input was repaired.
- **Retry of a lost turn.** Assumptions A5 to A8 of
  [`formal/opencode-retry`](../../formal/opencode-retry/README.md) hold:
  `inbox.ts`, `session.ts` and the prompt handler did not change, and
  `runner/llm.ts` lost only the call of the idle compaction.

## Residual risks

- The residual risks of [`report-2.6.6.md`](report-2.6.6.md) stay, without the
  flags `env_secrets` and `codemode_wait`. The flag `subagent_join` is still
  not measured.

## Reproduction

Run each probe with Bun from its own folder, with `GATE_ROOT`, `GATE_V1_BIN`
(a 2.6.6 binary) and `GATE_V2_BIN` (a 2.6.7 binary).
`harness-2.6.7/persistent-turn.ts` runs the pinned binary through the Isomux
backend: its first comment gives the command.
