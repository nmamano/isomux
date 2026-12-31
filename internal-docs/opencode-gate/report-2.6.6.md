# OpenCode 2.6.6 re-run of the gate

Date: 2026-12-21\
Task: `d4f350f0`\
Result: **the pin moves to `@opencode/cli` 2.6.6 with the Isomux changes F1-F6
below.**

The items of [`report-2.4.4.md`](report-2.4.4.md) ran again on 2.6.6. New
probes cover what 2.4.5 to 2.6.6 changed: nested subagents, the session tools
of Code Mode, a restart with a stored wake, and the smaller context windows.
The upstream source, tag v2.4.4 against tag v2.6.6, was read where Isomux
depends on it.

## Tested versions and host

- `@opencode/cli` 2.6.6 (released 2026-12-20), from the worktree install.
- `@opencode/cli` 2.4.4 as the baseline.
- Host: a shared Linux test box under load. Timings compare the two versions
  in the same run, not with the numbers of earlier reports.

The probes are the scripts of the earlier harness folders, run as they are,
with `GATE_V1_BIN` = 2.4.4 and `GATE_V2_BIN` = 2.6.6.
[`harness-2.6.6/`](harness-2.6.6/) holds the new probes. The evidence is in
[`evidence/2.6.6/`](evidence/2.6.6/).

## Verdicts

| # | Check | 2.6.6 | Evidence |
|---|---|---|---|
| Reload | A tool call while an earlier plugin reloads | PASS: read and shell wait for the reload and are denied. | `reload-window.json` |
| P3 | Safety plugin, load check, order | PASS. Active in 20 of 20 new folders; a prompt sent with no plugin check was denied 8 of 8. `GET /api/agent` as the first request to a new folder can answer an empty list; Isomux does not read it. | `sp-p3-plugin-order.json`, `sp-p3-failclosed-race.json` |
| S9 | Secrets | PASS, as 2.4.4. | `sp-s9-secrets.json` |
| P6 | Process identity and footprint | PASS, as 2.4.4. | `sp-p6-ancestry.json`, `sp-p6-census-v2.json`, `sp-p6-pty-sigkill.json` |
| P1 | Permission keys | PASS: every cell gives the same result. The built-in `general` agent no longer denies `subagent` (F3). | `pm-p1-observed.json` |
| P2 | "Always" scope | PASS, as 2.4.4. | `pm-p2-always-scope.json` |
| P4 | Config layers and environment | PASS, as 2.4.4. | `pm-p4-layers.json` |
| P8 | Migration and rollback | PASS. A 2.4.4 profile on 2.6.6, back on 2.4.4, and on 2.6.6 again: each step lists every session and continues one with its history. | `mg-p8-migration-rollback.json` |
| Flags | Tools that a feature flag turns on, and `machines` | As 2.4.4. `OPENCODE_FLAGS=-machines` still holds. | `flags.json`, `machines-*.json` |
| Skills, `/goal`, credential migration | | As 2.4.4. | `skill-folders.json`, `goal-prompt.json`, `migration-200742.json` |
| Model list | Before the folder's plugins load | As 2.4.4: short at first, final when the plugins are active. | `catalog-timing.json` |
| #87 | Frozen input, 406 MB WAL, heavy turn | As 2.4.4: the input stays a pending row, and no request goes silent. | `probe-a-frozen-input.json`, `wal-open.json`, `heavy-turn-10x2mb-1500.json` |
| Compaction | The point where 2.6.6 compacts by itself, per window | As the source: 367,200, 425,000 and 231,200 tokens for the three capped windows; none 1,000 tokens lower. | `compaction-point.json` |
| Live | The live test suite (`bun run test:opencode`) | PASS with F1-F6. | |
| Restart | A server killed with a queued or a running turn | PASS: its replacement starts no execution in 20 s, on both versions. | `restart-resume.json` |

## What 2.6.6 changes, and the Isomux changes

- **F1: session and automation tools.** Code Mode offers
  `opencode.session.create`, `.prompt` and `.interrupt` with no flag, and the
  new `automation.update`. Measured: an agent prompted the session of another
  agent on the shared server and started a session of its own, and both ran
  (`cross-session.json`). Isomux shows neither turn. Every Isomux agent's rules
  now deny `opencode_session_create`, `opencode_session_prompt`,
  `opencode_session_interrupt` and `automation_update`, which takes them out
  of the catalog. The rules are also the top-level ones, so a subagent has them.
- **F2: Console config.** The document of the OpenCode Console can also hold
  `model`, `default_agent`, `compaction`, `tool_output`, `media`, `warming`
  and `agents` (`core/src/config/integration.ts`). The settings check below
  Standard now accepts these keys. That is safe because of the order: the
  document loads before Isomux's, whose rules start with `deny *`.
- **F3: nested subagents.** The default depth is 2 (it was 1), so a subagent
  can start its own. A stopped subagent reports to its parent and wakes it. With
  one more level, the wake climbs: the child runs, ends, and wakes the agent
  after the stop (`nested-subagent.json`). `?quiet=true` on the job cancel
  (new) does not prevent it, and interrupting a child that runs with no job
  wakes the agent too. The stop now follows the reports up the chain and
  interrupts each execution they start, until a prompt or other work's end
  reaches that session. A prompt waits until `GET /api/session/active` lists
  none of the stopped subagents, which is when every report is in, and
  interrupts the agent's session once before it goes out. The interrupt closes
  a part that streams with `session.text.ended`; the turn of the prompt shows
  nothing of an execution that the stop cut. Between turns, a subagent whose own subagent ended
  counts as running until its own end, so it stays on the desk, keeps its
  office calls, and a Stop reaches it.
- **F4: the compaction point.** Automatic handoff must act before OpenCode
  compacts. Its rule was the one of OpenCode 1. OpenCode 2 keeps 15% of the
  input window free, and at least 16,000 tokens when the window is 32,000 or
  more (`core/src/session/compaction.ts`, `calculateCeiling`; the same on
  2.4.4).
- **F5: the event stream.** `GET /api/event` is compressed for a client that
  accepts gzip, as Bun's `fetch` does. Frames still arrive at once. Isomux asks
  for no compression: the stream is on loopback.
- **F6: a member's Deny.** It ends the execution as `interrupted` with the
  reason `user` (2.4.4: `shutdown`; `session/runner/step.ts`). Isomux maps both
  to a completed turn, as before.

## Smaller context windows

2.6.0 caps the windows in its model list: Claude models at 432,000 tokens (they
had 1M), GPT-6.1 and later Sol and Terra on an OpenAI key at 500,000 input
tokens, and other metered GPT models at their first price step, 272,000 input
tokens for the models read here (they had 922,000). Isomux keeps this default. OpenCode compacts
at 367,200, 425,000 and 231,200 tokens. Automatic handoff at its default of
250,000 tokens is unchanged for the first two and comes at 191,200 for the
third.

A member turns the caps off in their own OpenCode config, with
`"plugins": ["-opencode.provider.claude-context-caps",
"-opencode.provider.openai-context-caps"]`, or sets `limit` on a model. Both
work under Isomux's config layer (`context-caps.json`).

## Other changes

- **Shell commands** run with `TERM=dumb`, `NO_COLOR=1`, `cat` as pager and
  no Git editor or prompt. A foreground command moves to the background after
  10 minutes at most.
- **Events.** `session.tool.durable` is new; the transport ignores it. The
  event types the transport reads have the same schemas.
- **Stored wakes.** `session_v2.doorbell` keeps a pending wake over a restart.
  Only OpenCode's own managed service acts on it at boot, not `serve`.
- **Retry of a lost turn.** Assumptions A5 to A8 of
  [`formal/opencode-retry`](../../formal/opencode-retry/README.md) hold in the
  2.6.6 source.

## Residual risks

- The residual risks of [`report-2.4.4.md`](report-2.4.4.md) stay, with one
  more level of subagents.
- Opt-in flags add tools: `env_secrets` (`request_secret`), `codemode_wait`
  (`wait`) and `subagent_join`. A member's or a project's config at Standard can
  turn them on. Not measured.
- A stop waits at most 5 s for the chain of wakes. A wake that comes later
  shows as a turn of the agent's own.
- After the agent's turn, a subagent that waits only for its own background
  shell does not count as running, as on 2.4.4. When the shell's end wakes it
  and no other subagent runs, it works without its office calls.

## Reproduction

Run each probe with Bun from its own folder, with `GATE_ROOT`, `GATE_V1_BIN`
(a 2.4.4 binary) and `GATE_V2_BIN` (the 2.6.6 binary in the Isomux
`node_modules`). The scripts of `harness-2.6.6/` run their cases side by side
and take less than a minute each.
