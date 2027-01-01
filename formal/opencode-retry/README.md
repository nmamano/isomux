# The OpenCode retry-once rule in TLA+

`RetryOnce.tla` is a model of one OpenCode turn when the shared server is lost under it (GitHub #87). The transport sends the prompt once more, to the replacement, only when the lost attempt did nothing yet. TLC checks that no turn acts twice, and that a turn which did nothing is not left failed. The model copies `send()`, `retry()`, `runAttempt()`, `serverLoss()`, `clearLostInput()` and `abort()` in `server/backends/opencode/transport.ts`, the read of the turn's frames (`TurnFrames.read()` in `transport-turn-frames.ts`, `endTurn()` in `transport-turn-end.ts`) and the loss verdicts of its stream (`TurnStream` in `transport-turn-stream.ts`), and `validateServerForTurn()` in `supervisor.ts`.

## Run it

```
formal/opencode-retry/check.sh               # every model and every witness, about a minute
formal/opencode-retry/check.sh MCClientId    # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **The database**, which outlives every server: the session's pending inbox rows, its history of user and assistant messages, and `acts`, the number of runs that acted on the turn's text (a tool, a reply). The history before the turn ends in a reply, or in a user message that an earlier lost turn left.
- **Two servers**: `s1`, which is lost, and `s2`, its replacement. A server that is up takes steps: it queues a prompt as an inbox row and answers with the row id in the same step (A8), takes every pending row into a run, acts, and ends the run. Each step writes to the database first and queues its frame; the frame leaves later. A server can freeze (it answers nothing) or exit between any two steps, so a write can happen without its frame.
- **The transport**: the steps before the prompt, the prompt, the frames (a frame outside `RUN_START_FRAMES` is an effect), a steer, a member stop, the loss verdict (`stopped` when the process is gone, `unresponsive` when a deadline passed), the retry, where the retry lands, the history check and the cancel of the lost row, and the drop of a late answer or frame of the first attempt.

## The models

| Model             | Input id                                                        | Expected                                  |
| ----------------- | --------------------------------------------------------------- | ----------------------------------------- |
| `MCClientId`      | The transport picks it, as the code does.                       | Every property holds, with `Termination`. |
| `MCAnswerId`      | From the prompt's answer, as the code did before task 864e01b1. | Breaks `NoDoubleAct` (F1).                |
| `MCAnswerIdClean` | As `MCAnswerId`.                                                | Breaks `RetryWhenClean` (F2).             |
| `MCNoKill`        | As `MCClientId`, without A2.                                    | Breaks `NoDoubleAct`.                     |
| `MCNoPersist`     | As `MCClientId`, without A5.                                    | Breaks `NoDoubleAct`.                     |

`check.sh` fails when a model does not break the invariant it is expected to break.

With `SlowVerdict`, a missed deadline can also mark a server that still runs. `MCAnswerIdClean` gives the loss verdict only for a server that froze or exited. Every other model has `SlowVerdict`: `MCAnswerId` breaks `NoDoubleAct` only with it.

`MCAnswerId` and `MCAnswerIdClean` show that the green `MCClientId` run depends on the client id, and `MCNoKill` and `MCNoPersist` that it depends on A2 and A5.

## What it proves

| Property         | Claim                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `NoDoubleAct`    | At most one run acts on the turn's text.                                                                   |
| `NoTextTwice`    | The lost input and the retry's input are never both in the history.                                        |
| `CompletesOnce`  | The transport ends the turn at most once.                                                                  |
| `RetryWhenClean` | A turn whose input no run took, with no steer and no stop, fails only when the retry's server is lost too. |
| `Termination`    | Every turn ends (weak fairness on the transport, on a due loss verdict and on a server that is up).        |

Deadlock checking is on. The `Done` step stutters only after the turn ended, so a turn that can get stuck is a deadlock.

## Findings

Both findings were in the branch of `clearLostInput()` for a lost input with no id: the prompt's answer never reached the transport. The server answers the prompt when it queues the input (A8), so the transport has no id only when the loss verdict came while the prompt request waited.

- **F1, a turn acts twice.** `s1` is slow but still runs. The stream deadline passes while the prompt request waits, the transport marks the server and drops the request. Before the supervisor stops `s1`, it queues the input, takes it into the history, writes its reply and runs a tool. The replacement's history ends in that reply, so the check reads the input as not taken, and the retry runs the text again. The window is short: from the verdict to the server's exit (A2), `s1` must also get a reply from the model. With a verdict only on a server that froze or exited, `MCAnswerId` holds.
- **F2, a clean turn is left failed.** The history before the turn ended in a user message from an earlier lost turn. The lost input never reached the history, but the check reads the last user message as the lost input and fails the turn.

Fixed in task 864e01b1: the transport picks the input id itself (`id` on the prompt route, as `steer()` uses it), a new one for the retry, so the branch is gone and `MCClientId` is the code.

## Assumptions

- **A1.** The database outlives the server: the replacement reads the inbox and the history the lost server wrote.
- **A2.** A server marked after the prompt has exited before its replacement answers a request. The supervisor starts the replacement with `OPENCODE_SERVER_UNRESPONSIVE_PID`, and the start helper stops that server and waits for its exit (`start-server.ts`). The lost server can still write until it exits.
- **A3.** A server promotes pending inbox rows only with a prompt, and then all of them (probe, 2026-12-03: a frozen server keeps an answered input as a pending row, and its replacement promotes it with the next prompt).
- **A4.** Every frame of a run before the input's delivery is in `RUN_START_FRAMES`. `conformance.test.ts` keeps the spec's copy equal to the code's set.
- **A5.** The run's user message is in the history before the run acts. In OpenCode 2.6.7, the runner's `advanceToStep` promotes the inbox (`SessionInbox.promote`, one durable `session.inbox.delivered` event per row) before it loads its context and starts a step. The projection of that event deletes the row and writes the user message in one step (`SessionInbox.projectDelivered`).
- **A6.** A delivered user message keeps the id of its inbox row: the same projection writes the message with the row's id.
- **A7.** OpenCode 2.6.7's `session.prompt` handler passes the request's `id` to the prompt with any delivery. `MCClientId` depends on it.
- **A8.** The prompt's answer leaves when the input is queued. OpenCode 2.6.7's `Session.prompt` admits the row, wakes the runner, which starts the run on a fiber of its own, and returns the row without waiting for the run.
- **A9.** A run writes its reply before or with its first tool. Unchecked. Only F1 uses it: a run that runs a tool before it writes its reply leaves a user message last, and the check then refuses the retry.

## What it leaves out

Other agents' turns on the shared server (only whether one runs), a dropped event stream that the transport opens again on the same server (a drop never marks the server and never sends the prompt again), subagent sessions, the next turn after a failed one and its cancel of the failed input, deadlines and their values, and OpenCode internals beyond A1-A9.

The OpenCode 2.6.7 sources of A5-A8 are in `packages/core/src/session/` (`inbox.ts`, `runner/llm.ts`, `session.ts`) and `packages/server/src/handlers/session.ts`, tag v2.6.7.
