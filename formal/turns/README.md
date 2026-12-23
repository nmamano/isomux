# The queue and turn model in TLA+

`Turns.tla` is a model of one agent's message queue and turn lifecycle: a message arrives, the queue flushes, a turn starts, runs a tool call and ends, a member stops it, the office releases an idle process, the server restarts and the agent resumes, and a session is replaced. TLC checks that no message is lost or delivered twice, that a release never cuts a turn, that a cut tool call is told to the agent, and that every queued message gets a turn in the end.

## Run it

```
formal/turns/check.sh            # every model, witness, mutant and gap
formal/turns/check.sh MCCrash    # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap. The whole run takes about 20 minutes with 4 workers and a 3 GB heap, most of it in the two liveness models. CI does not run it. There is no conformance test: the model copies functions and the order of their steps, not values (its strings are its own names). The manifest (`sources.json`) lists each function in the table below; CI fails when one is renamed or removed, and the nightly files a task when one changes.

## What the model holds

- **Durable state** (it survives a restart): the queue and the unsaved record (one store write), the session id the next wake resumes, the turns-in-flight record, and what the engine saved per session.
- **In memory:** the desk state (idle, busy, error), the live process, the running flush and its stage, the open turn deferred, a session swap, the notice a cut tool call arms, the failed-turn recovery.
- **The engine:** it takes the input, runs at most one tool call per turn, saves the input to its file at some point after it took it, and ends the turn. It may also fail, stall after a tool result, end its stream with no event, answer that it has no conversation for the resumed session, start a turn of its own when background work ends, and (OpenCode) lose its shared server.
- **Bounds:** two messages (one is an ask answer; three in `MCUnsaved` and `MCNoTell`), three session ids, and per run at most `MaxCrash` restarts, `MaxFail` engine failures (errors, send failures, deaths, stalls, server losses), `MaxMember` member steps (Stop, a settings edit, an access change, new conversation, environment change), `MaxBg` engine turns, `MaxCancel` cancels and `MaxForced` replacements by the forced arm of the watchdog. The bounds stand for the timers the model leaves out: the watchdog's cooldown keeps its replacements finite, for example. The busy arm needs no bound: it acts only on a stalled turn, and stalls count as failures. A new session takes an id never used, or one whose session holds nothing and that nothing points to.

Each action copies one function or branch of the server:

| Action                                  | Copies                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Arrive`                                | `enqueueMessage`                                                                                                                                                                                                                                                                                                                                                           |
| `Cancel`                                | `cancelQueued`                                                                                                                                                                                                                                                                                                                                                             |
| `FlushWait`                             | `requestFlush`, `flushQueue` up to the batch, `resumeIdOrDrop`, `installSession`, `reconcileUnsavedDelivery`                                                                                                                                                                                                                                                               |
| `FlushSend`                             | `runAgentTurn` before the send, `createTurnDeferred`                                                                                                                                                                                                                                                                                                                       |
| `EngineAccept`                          | `runAgentTurn` when `session.send` resolves                                                                                                                                                                                                                                                                                                                                |
| `SendThrow`, `SendLost`                 | the catch of `runAgentTurn`, `ownedTurnFailure`; a cancel after the process died wins too (`cancelSince` from `streamEndToken`)                                                                                                                                                                                                                                            |
| `OfficeDrain`                           | `onSendAccepted` in `flushQueue`, `recordUnsavedDelivery`                                                                                                                                                                                                                                                                                                                  |
| `FlushAwait`                            | the end of `flushQueue`                                                                                                                                                                                                                                                                                                                                                    |
| `TurnComplete`                          | `clearUnsavedDeliveryOnTurnEnd`, `updateState`                                                                                                                                                                                                                                                                                                                             |
| `TurnError`                             | `recoverQueueAfterFailedTurn` (scheduled)                                                                                                                                                                                                                                                                                                                                  |
| `GoneFail`                              | `recoverGoneSession`, `dropUnresumableSession`                                                                                                                                                                                                                                                                                                                             |
| `GoneEnds`, `SendRefused`               | Codex: the stream of a gone session ends during the send (`consume`), then the send refuses (`recoverGoneSession`, `startFreshAfterError`)                                                                                                                                                                                                                                 |
| `StreamEnds`                            | `consume` (the clean end of the stream): an awaited turn fails, a flush before its send is cancelled                                                                                                                                                                                                                                                                       |
| `EngineOwnTurn`, `EngineOwnEnd`         | `engineBusy`, `engineTurnHoldsRelease`                                                                                                                                                                                                                                                                                                                                     |
| `Release`                               | `canDemote`, `demoteToLazy`, `canReleaseForEnv`, `releaseForEnvNow`                                                                                                                                                                                                                                                                                                        |
| `ReplaceStart`, `ReplaceEnd`            | `replaceWith`, `closeAndDrainSession`, `recoverRequeueInError`; the settings edit is `editAgent`, an access change `applyPrivileged` and `applyAccess`; the cut and its notice are `restartCut`, `armSettingsNotice` and `restartWithNotice`. An access move down stops the turn in place first; `abortForSwap` holds that turn's end until the swap, so both are one step |
| `WatchIdle`, `WatchForced`, `WatchBusy` | `sweepStuckFlushes`; `WatchForced` and `WatchBusy` replace through `recoverStalled`                                                                                                                                                                                                                                                                                        |
| `Stop`                                  | `abort`, `removeStoppedSend`                                                                                                                                                                                                                                                                                                                                               |
| `ConvChange`                            | `newConversation`                                                                                                                                                                                                                                                                                                                                                          |
| `Recover`                               | `recoverQueueAfterFailedTurn`, `claimUnsavedRecovery`                                                                                                                                                                                                                                                                                                                      |
| `Restart`                               | `restoreOrReviveAgent`, `requeueUnsavedDelivery`, `planRestartWakes`                                                                                                                                                                                                                                                                                                       |

### The models

| Model            | What runs                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCQueue`        | everything but a restart                                                                                                                                         |
| `MCDeep`         | `MCQueue` with two member steps and two engine failures                                                                                                          |
| `MCCrash`        | `MCQueue` with one restart                                                                                                                                       |
| `MCOpenCode`     | `MCQueue` on OpenCode                                                                                                                                            |
| `MCUnsaved`      | `MCQueue` with a third message: a resume that meets a never-saved message needs a saved turn, the lost message and a third message whose turn end would clear it |
| `MCLive`         | liveness, with one restart and one engine failure                                                                                                                |
| `MCLiveTriggers` | `MCLive` with the idle and forced arms of the watchdog off: every message reaches a turn through its own triggers, so the watchdog stays a backstop              |
| `MCNoTell`       | `MCUnsaved` with an engine that cannot tell what it saved (`Tells` false: no receipts, or `settleInputs` answers null)                                           |
| `MCLiveNoTell`   | `MCLiveTriggers` with that engine                                                                                                                                |

## What it proves

| Property               | Claim                                                                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoLoss`               | Every accepted message is in the queue, in the unsaved record, or in a conversation the engine saved, or its sender took it back.                                                                          |
| `NoDuplicate`          | No message is saved twice across the agent's conversations.                                                                                                                                                |
| `ReleaseOnlyWhenQuiet` | A release never closes a process that runs a turn or owes a turn end.                                                                                                                                      |
| `CutTold`              | The turn after a cut tool call carries a notice about it.                                                                                                                                                  |
| `NoFalseBlame`         | A notice never says a member stopped a call that a release, a restart or a death cut.                                                                                                                      |
| `AskNeverOrphaned`     | Taking back an ask answer reopens the ask.                                                                                                                                                                 |
| `CancelHonest`         | A message its sender took back does not reach the engine.                                                                                                                                                  |
| `NoIdleStall`          | Messages never wait on an idle agent with no flush running. That is the guard of the watchdog's idle arm, so the arm stays a backstop for bugs the model does not have.                                    |
| `EveryQueuedGetsTurn`  | Every accepted message is saved by the engine in the end, or taken back (liveness, with weak fairness on the office's steps, the engine's save, the turn's end and the engine's answer to a gone session). |

A stall with an open tool call is a long tool call, not a hang (task b9e183d2): the busy arm of the watchdog acts only after a tool result, and the model stalls only there. Do not add a stall with an open call to make the busy arm act.

## Known gaps

A gap is a path where a property fails on today's code. `KnownGaps` in the configs names the gaps a property excuses. `check.sh` also runs each gap with its name taken out, once per property it excuses, and the run must find the violation: when the code or the model changes so that the path is gone and the gap is still declared, the check fails until the name is removed.

Four gaps are by design and have no task:

| Gap              | Property                        | Path                                                                                                                                                                       |
| ---------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `atLeastOnce`    | `NoDuplicate`                   | The server dies after the engine took a batch and before `onSendAccepted` removed it from the queue. The batch is sent again (internal-docs/queue-reliability-design.md).  |
| `cannotTell`     | `NoLoss`, `EveryQueuedGetsTurn` | An engine that cannot tell what it saved: the office does not send the unsaved record again (a duplicate is worse), nothing wakes for it, and the next turn end clears it. |
| `convChangeEnds` | `NoLoss`                        | A conversation change (engine switch, /clear, new conversation) closes a process that took a message and did not save it. The message ends with the old conversation.      |
| `stopEnds`       | `NoLoss`                        | A Stop ends a turn before the engine saved its input, and clears its unsaved record on purpose.                                                                            |

Task de7a5f14 closed `unsavedOnResume`, `stopClearsUnsaved` and `requeueInError`: a flush asks the resumed session which of the unsaved record's messages its conversation holds and sends the others again; the failed-turn recovery counts the record; a Stop removes only its own turn's input; a drop into an errored agent's queue schedules the recovery. The last two matter only when the engine cannot tell, so their mutants run on `MCNoTell` and `MCLiveNoTell`.

When Claude saves: a probe on 2026-12-03 (the pinned Claude binary against an API stub that never answers) showed that it writes the user line when it takes the message off its input queue, before its API request. So on Claude the window of these gaps runs from the send to that dequeue: milliseconds when the process is idle, longer while it starts up or runs a turn of its own, and an error event inside it is rare. The model lets the engine save at any point after it took the input, with weak fairness. Except in `MCOpenCode`, it also saves before the turn's first tool call, as Claude does. Codex and OpenCode are not probed.

## Teeth

Each mutant puts a past bug back (`Bugs`). `check.sh` runs it and the named property must fail.

| Mutant                 | Past bug                                                                                                | Fails                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `wrapWake`             | da065287: a waiter wrapped the turn deferred, and a send failure never settled the wrapper              | `EveryQueuedGetsTurn`                |
| `noPostSwapKick`       | 314ee9fb: a swap cancelled a flush before its send, and nothing flushed again                           | `EveryQueuedGetsTurn`, `NoIdleStall` |
| `noCleanEndSettle`     | da065287: a stream that ended with no event left the turn deferred open                                 | `EveryQueuedGetsTurn`                |
| `noBusyArm`            | aa39c87f: the engine sent nothing after a tool result, and the queue waited 59 min                      | `EveryQueuedGetsTurn`                |
| `noDropEmpty`          | 5d8e6cd4: the office resumed a session the engine never saved, again and again                          | `EveryQueuedGetsTurn`                |
| `goneStaysBusy`        | b4532776: a gone session's stream ended before its send refused, and the agent stayed busy with no turn | `EveryQueuedGetsTurn`                |
| `noFailedTurnRecovery` | 394d8430: a message queued during a turn that then failed waited until a new message arrived            | `EveryQueuedGetsTurn`                |
| `noRequeueUnsaved`     | a drop that does not send the unsaved record again                                                      | `NoLoss`                             |
| `releaseEngineTurn`    | a930bbf4: the idle release cut a turn the engine ran on its own                                         | `ReleaseOnlyWhenQuiet`               |
| `memberCutCause`       | a930bbf4: the resumed agent read a release as a member's stop                                           | `NoFalseBlame`                       |
| `cancelDropsAsk`       | de3b773c: taking back a queued ask answer lost it                                                       | `AskNeverOrphaned`                   |
| `retryAfterEffect`     | an OpenCode retry of a turn the engine already saved                                                    | `NoDuplicate`                        |
| `cancelInFlight`       | b6cdff80: a message taken back while a flush sent it still reached the engine                           | `CancelHonest`                       |
| `noReconcile`          | de7a5f14: a resumed session kept the unsaved record until the next turn end cleared it                  | `NoLoss`                             |
| `stopClearsAll`        | de7a5f14: a Stop cleared the whole unsaved record, also earlier turns' messages                         | `NoLoss`                             |
| `noUnsavedRecovery`    | de7a5f14: the failed-turn recovery looked only at the queue                                             | `EveryQueuedGetsTurn`                |
| `noRequeueRecovery`    | de7a5f14: a drop into an errored agent's queue scheduled nothing                                        | `EveryQueuedGetsTurn`                |

The liveness mutants except `noDropEmpty` run on `MCLiveTriggers`, with the watchdog's idle and forced arms off: those arms would hide a missed trigger. `memberCutCause` runs together with `releaseEngineTurn`, as in a930bbf4: with today's release guard no release cuts a call, so the wrong notice has nothing to name.

## Witnesses

A property that holds because a step is unreachable proves nothing. Each witness is a step that must be reachable: `check.sh` checks it as a property that TLC must find violated. They cover the releases, a swap that cancels a flush before its send, the engine's own turn holding the queue, the requeue of a dropped session, the recovery of a gone session, after its turn started and when its send refuses, the normalization after a swap, the clean end of a stream, a process that dies in an awaited turn, the busy and forced arms of the watchdog, the failed-turn recovery, a notice that reaches the engine, a take-back of a message that came after the flush took its batch, the at-least-once replay, the restart wake, a drop at boot, the OpenCode retry, the reconcile that sends a never-saved message again, the recovery of an unsaved record alone, and each known gap.

## Left out

- Steers (at tool boundaries and pushed), permission and pick flows, the automatic handoff, the last reply a handoff carries into the fresh chat, usage caps, limit resumes, the provider fallback and kill.
- A hang of a turn the engine runs on its own, and the watchdog's busy arm on it: `Stall` and `WatchBusy` need an owned turn.
- Direct sends (a message to an idle agent, a skill, an edited message): every message of the model arrives through the queue. A direct send that is cut before the engine takes it goes back in the queue, except after a Stop, and from there the model covers it.
- The order of the queue, and a replacement whose build fails.
- A gone session whose stream ends before the send (during the notice assembly or the usage-cap read). The code cancels that flush and wakes the same session id again. With no bound that is a loop. In the code it ends: a usage-cap reading stays fresh for 60 s, so the next pass reaches the send.
- More than one agent, and the chat lines.
- Time: the watchdog's ages, the idle and background hold times, the context-sample wait and the engine-turn grace. A step that waits for a timer may happen whenever its guard holds. The idle release's 6 h cap on an open tool call is not modelled: a busy desk state already holds the release.
- A process that ends before it reports a session id: the model gives each process its id when it starts.
- A second failure in a row: `MCLive` allows one engine failure, because the agent then waits in error for a new message, by design (recoverQueueAfterFailedTurn).
- Adapters: the model assumes `session.send` resolves exactly when the engine took the input.

## Keeping it honest

The table under "What the model holds" maps each action to the code it copies. Plan for trace checking: let the queue tests (`server/test-support/queue.test.ts`) write each step they take as a record (action name and the variables above), and check each trace against `Turns.tla` with TLC's trace mode. A test path that the model cannot take is then a defect in the model or in the code.
