# OpenCode feasibility gate

This directory holds the evidence and report of the OpenCode feasibility
gate, the first deliverable of task `6a43cd2f`. It does not contain a
production adapter. The runnable harness, its `package.json` and lockfile
were removed on 2026-09-13 (Nil): its pinned V2 beta carried two Dependabot
advisories that no published version can clear, and the measurement is
complete. Recover the harness from git history (commit ab0fe75d or earlier)
if the gate ever needs re-running.

The gate uses only scratch repositories and profiles under `/tmp`. It drives
model-dependent checks through a deterministic local OpenAI-compatible mock.
It does not use a real provider credential.

Pinned targets on 2026-08-27:

- OpenCode V2 CLI beta: `0.0.0-beta-202608110357`
- OpenCode V2 client beta: `0.0.0-beta-18314`
- OpenCode V1 CLI and SDK stable baseline: `1.18.23`

Those pins were a frozen historical record of the 2026-08-27 measurement.
The V2 beta alias carried two advisories: `opencode-ai` below `1.1.10` has a
critical web UI XSS, and below `1.0.216` a high unauthenticated HTTP server
RCE; every `0.0.0-beta-*` version is below both, so no V2 bump could clear
them, which is why the pins were removed rather than bumped. The office
backend uses OpenCode `1.18.23`, outside both ranges.

## OpenCode 2.1.4 gate (2026-10-25)

The second run of the gate, for the move to `@opencode/cli` 2.1.4 (task
`4840abc5`), is [`report-2.1.4.md`](report-2.1.4.md). Its evidence is in
`evidence/2.1.4/` and its probe scripts in `harness-2.1.4/`. The scripts are a
frozen record of that run and have no package manifest, so no dependency alert
attaches to them; the report gives the install line for the exact pin. They
are outside the root `tsconfig.json` include and the ESLint scope.

[`release-note-2.1.4.md`](release-note-2.1.4.md) is the GitHub Release note of
the release that carries the OpenCode 2 cut-over (tasks `e47be82a`, `4b354a81`,
`6018743c`, `75904a56`, `bd218a3f`). The file holds only the note: cut that
release with `scripts/release.sh --notes-file
internal-docs/opencode-gate/release-note-2.1.4.md`.

## OpenCode 2.2.5 re-run (2026-11-03)

The move to `@opencode/cli` 2.2.5 (task `6dca5910`) re-ran the safety,
permission, config and migration items: [`report-2.2.5.md`](report-2.2.5.md),
evidence in `evidence/2.2.5/`. `harness-2.2.5/` holds the new probes and the
copies of `harness-2.1.4/` scripts that 2.2.5 needed changed; the others run
from `harness-2.1.4/` as they are.

## OpenCode 2.2.7 re-run (2026-11-25)

The move to `@opencode/cli` 2.2.7 (task `3cc9d863`) re-ran the items of the
2.2.5 run and two new probes, flag-gated tools and the edited credential
migration: [`report-2.2.7.md`](report-2.2.7.md), evidence in
`evidence/2.2.7/`. The other probes ran from `harness-2.1.4/` and
`harness-2.2.5/` as they are; `harness-2.2.7/` holds the two new ones.

## OpenCode 2.4.4 re-run (2026-12-03)

The move to `@opencode/cli` 2.4.4 (task `be6635ff`) re-ran the items of the
2.2.7 run and new probes for the model list before plugins load, the
`machines` flag, background subagents and GitHub #87:
[`report-2.4.4.md`](report-2.4.4.md), evidence in `evidence/2.4.4/`. The other
probes ran from the earlier harness folders as they are; `harness-2.4.4/`
holds the new ones.

## OpenCode 2.6.6 re-run (2026-12-21)

The move to `@opencode/cli` 2.6.6 (task `d4f350f0`) re-ran the items of the
2.4.4 run and new probes for nested subagents, the session tools of Code Mode,
a restart with a stored wake and the smaller context windows:
[`report-2.6.6.md`](report-2.6.6.md), evidence in `evidence/2.6.6/`. The other
probes ran from the earlier harness folders as they are; `harness-2.6.6/`
holds the new ones.

## OpenCode 2.6.7 re-run (2026-12-31)

The move to `@opencode/cli` 2.6.7 (task `47c59869`) re-ran the items of the
2.6.6 run and new probes for the effort levels of each model, a turn on the
effort "persistent" and the shell output of Code Mode:
[`report-2.6.7.md`](report-2.6.7.md), evidence in `evidence/2.6.7/`. The other
probes ran from the earlier harness folders as they are; `harness-2.6.7/`
holds the new ones.
