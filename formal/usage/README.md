# Usage accounting in TLA+

`Usage.tla` is a model of how Isomux counts the tokens and the cost of each turn in the usage report (`/isomux-usage`, `GET /api/usage`, the usage page). TLC checks that each turn is counted once, across resumes, process restarts, kills, forks, clears and handoffs, on each engine. A schedule run keeps its usage in the same kind of ledger with the same code, so the model covers it too.

## Run it

```
formal/usage/check.sh            # the trace check, every model and every witness, about 5 minutes
formal/usage/check.sh Trace      # the trace check only
formal/usage/check.sh MCClaude   # one model (a .cfg name)
```

It needs Java 11 or newer, and bun for the trace check. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **The ledgers** (`Ledger.tla`): the `sessions.json` entry of each session (`server/persistence.ts`), or of each schedule run session (`server/cronjob-persistence.ts`). It has the current run's usage, the usage of earlier runs, the resume cost base, the last usage id and the usage split's starter sum (`server/usage-split-ledger.ts`). One token field stands for the four token fields, because the code treats them the same, and one starter stands for the five. The split's counters and estimates ride the same write and are not modelled. Costs are integers. The operators are the server's functions: `accumulateSessionUsage`, `rollSessionUsageOnResume` with `setResumeCostBase`, `setRestoredResumeCost`, `persistSessionFork`, and the lifetime of `readAgentUsage` and `readCronjobLifetimeUsage`.
- **Two sessions**: the first one, and a second one that is a fork of it or a fresh session (a clear or a handoff). A fork is a new entry that counts from zero (task 84d3ef54).
- **One process at a time.** A process starts for a session, runs turns and ends cleanly or is killed. A start for a session that ran before is a resume, and the ledger rolls first. A start can stop after its roll. Each turn uses 0 or 1 tokens and 0 or 1 cost, and sends one report. The report reaches the ledger or is lost. A report that is still in flight when its process ends is lost: `SessionManager.consume` (an agent) drops the events of a session that is no longer bound, and `consumeUntilTurnCompleted` (a schedule run, `if (!owns(active)) return;`) stops reading a run that was replaced. So a late report of an old process never reaches the ledger of a new one.
- **The engines** (`Engine`):
  - **Claude**: the cost is cumulative for the process. The CLI writes a cost-state row (its counter) at any step and at a clean end, never at a kill. A resumed process counts on from the last cost-state. The roll records the last report, and the agent's host then reads the last cost-state from the transcript and lowers the base to it (A5). A host that cannot read the transcript (`Unreadable`: a missing or unreadable file) stops the start: the CLI cannot read it either.
  - **Codex**: no cost. The thread total counts tokens from the thread start, and the adapter sends deltas. On a resumed thread, the adapter can get a replay of old usage (a delta of zero), and the first report of its own turn sets the baseline to the total minus the last turn.
  - **OpenCode**: the cost of each turn, with a usage id. A completion can come again (`Redeliver`).
- **Faults**: a lost report, a kill, a failed `sessions.json` save (`WriteFail`: on the report, the roll and the fork; `RefineFail`: on the refine), and a failed read (`ReadFail`). A write whose read or save fails saves nothing. A roll or a refine whose read fails, or whose save fails, stops the start. `OfficeNull`: the office's read of the restored cost gives null while the CLI reads the row (A5).

## What it proves

| Property             | Claim                                                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoDoubleCount`      | No session counts more tokens or cost than its turns used, and the lifetime counts no more than all turns used.                                                                                                                                                         |
| `CountedOnce`        | The lifetime is what the turns used, less what a fault lost for good and what a later report still brings. A lost report or a failed write loses its turn's tokens and turn cost. A Claude cost is lost only past both the last counted report and the last cost-state. |
| `LifetimeNeverDrops` | The lifetime a member sees never goes down.                                                                                                                                                                                                                             |
| `SplitMatchesTotal`  | The usage split's starters of each session sum to its total, tokens and cost: the split is written in the report's write, after its dedupe, and a resume does not roll it.                                                                                              |

## The models

| Model                                                 | Engine and faults                                           | Expected                                                                                          |
| ----------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `MCClaude`, `MCCodex`, `MCOpenCode`                   | Lost reports and kills (OpenCode: also a second completion) | Every property holds.                                                                             |
| `MCCodexWriteFail`, `MCOpenCodeWriteFail`             | As above, and failed writes                                 | Every property holds.                                                                             |
| `MCClaudeIOFail`                                      | Claude, as above, and failed reads and saves                | Every property holds.                                                                             |
| `MCClaudeFaults`, `MCCodexFaults`, `MCOpenCodeFaults` | Every fault together, but `OfficeNull`                      | Every property holds.                                                                             |
| `MCClaudeUnreadable`                                  | Claude, a resume that cannot read the transcript            | Every property holds.                                                                             |
| `MCClaudeOfficeNull`                                  | Claude, a null answer while the CLI reads the row (A5)      | `NoDoubleCount`, `SplitMatchesTotal` and `LifetimeNeverDrops` hold; `CountedOnce` is not claimed. |

Each mutant model is a wrong version of the code, and must break its property:

| Mutant                                | Wrong version                                                                                                                                            | Breaks                              |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `MutNoBase`                           | No resume cost base: the code before task 64b28e6e (GitHub #98).                                                                                         | `NoDoubleCount`                     |
| `MutNoMin`                            | The refine takes the restored cost, not the lower of it and the last report.                                                                             | `CountedOnce`                       |
| `MutNoRefine`                         | The roll records the last report and nothing reads the restored cost after it: the code before task a68f2849 for a transcript the office could not read. | `CountedOnce`                       |
| `MutLastReportedNoBase`               | `"last-reported"` without the earlier base.                                                                                                              | `NoDoubleCount`                     |
| `MutRollKeepsCur`                     | The roll does not clear the current run.                                                                                                                 | `NoDoubleCount`                     |
| `MutNoDedupe`                         | No usage id check.                                                                                                                                       | `NoDoubleCount`                     |
| `MutCodexNoBaseline`                  | A resumed Codex thread with no baseline.                                                                                                                 | `NoDoubleCount`                     |
| `MutForkBase`                         | The lifetime subtracts a fork's base, as before task 84d3ef54.                                                                                           | `CountedOnce`                       |
| `MutReadWipes`                        | A failed read gives `{}`, and the write saves only its own session.                                                                                      | `LifetimeNeverDrops`                |
| `MutRollGoesOn`, `MutRollGoesOnDrops` | The start goes on after the roll's save fails.                                                                                                           | `CountedOnce`, `LifetimeNeverDrops` |
| `MutRefineGoesOn`                     | The start goes on after the refine's save fails, as before task 99f1d1ec.                                                                                | `CountedOnce`                       |
| `MutSplitNoDedupe`                    | The split is added before the usage id check.                                                                                                            | `SplitMatchesTotal`                 |
| `MutSplitRolled`                      | A resume rolls the split as it rolls usage, and empties it.                                                                                              | `SplitMatchesTotal`                 |

The witnesses (`W_*` in `Usage.tla`) show that each branch of the ledger code runs in a model that holds: each kind of roll and refine, a resume that cannot read the transcript, the re-anchor, the dedupe, the Codex replay and baseline, a lost report, a kill past the last cost-state, a fork that counts, a fresh session, the failed reads and saves of a report, a roll or a refine whose read or save fails, and a null answer.

## Known gaps

None open. Each gap was a model that had to break its property (`check.sh`), so a fix failed there until the spec and `check.sh` changed with it. Tasks a68f2849 (F1), d3401bdb (F2, F3) and 99f1d1ec (F4) fixed them; each fix is now the model of the code, and the old code is a mutant.

## Conformance

- **The trace check** (`check.sh Trace`). `trace.ts` runs random sequences of reports, rolls and forks through the server's real functions (`ledger-ops.ts`) and writes each step as one line of `TraceLines.tla`: the ledgers before and after it, its arguments and the report's lifetime. `Trace.tla` checks that the operators of `Ledger.tla` give the same ledgers and the same lifetime. The run fails when a branch of the code is not reached.
- **Parity** (`conformance.test.ts`). The same sequences through the agent functions and the schedule run functions give the same ledgers and the same lifetime, so one model covers both.
- **The manifest** (`sources.json`) fingerprints the code the model copies, the engine code included (formal/README.md). It leaves out the two `processNormalizedEvent` functions, which change often: the tests cover their accumulate call sites (`fork-usage.test.ts` B2 for an agent, `cronjob-manager-resume.di.test.ts` for a schedule run).

## Assumptions

- **A1.** The Claude CLI writes a cost-state row only with its own counter, and a resumed process counts on from the last row of its session id. A kill writes none. A fork copies no cost-state row (task 84d3ef54).
- **A2.** Codex replays old usage only under a turn id that the new process did not start, and the first report of an own turn has the total before the turn plus the last turn.
- **A3.** An OpenCode completion comes again only while it is the last completion of its session. The transport sends one completion per turn (`turnEmitter`: `if (state.settled()) return;`). An older completion that comes after a newer one is counted again: the dedupe keeps only the latest usage id, an accepted limit (`internal-docs/opencode-oc1-scope.md`, PM ruling 2026-10-11). The model does not show that this cannot happen; it leaves it out.
- **A4.** A `sessions.json` write is atomic: it saves all of the entry or nothing.
- **A5.** The roll and the refine of a Claude resume are one step: no report of the new process comes between them. On an office host, `resumeSession` reads the cost-state and calls `onRestoredCost` synchronously, before the SDK starts the CLI. On a runner host (an isolated member), the runner reads it as the member and sends it in its `spawned` message, before any output of the CLI on the same socket. The refine has its own write; a failed read or save throws and stops the start, as the roll's does. On an office host the throw leaves `resumeSession` before the CLI starts. On a runner host the CLI has started: `RunnerChild` kills it and passes on none of its output, so no report of it reaches the ledger. The CLI runs from its start until the kill and can spend in that window (the SDK may have sent the prompt); that spend is not counted (too little, never twice), and the model leaves it out. A server restart ends a runner's CLI too: the runner stops the process group when the server's connection closes (`server/agent-runner/runner.ts`, `close` and `stopGroup`). A read error that the office has and the CLI does not (for example EIO, or EACCES as the office user) gives null while the CLI restores the row (`OfficeNull`): the base stays the last report, and the run counts too little, never too much (`MCClaudeOfficeNull`).
- **A6.** A write reads the whole map first. A read that fails for a reason other than a missing file throws, and the write saves nothing (`updateSessionsMap`, `updateRunSessionsMap`). One read error is not in the model: when an agent start finds a damaged `sessions.json` (at the roll of a resume, or before a new session), the server builds a new one from the transcripts (`recoverSessionsMap`), and the start goes on with an empty ledger.

## What it leaves out

Float rounding; the session row of the report (only the lifetime); the member and room filters of the report; the subscription allowance (another feature); more than two sessions or one process at a time; the engines' own counting of tokens and cost.
