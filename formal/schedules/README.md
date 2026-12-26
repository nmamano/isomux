# The schedules models in TLA+

Two specs of the server's timed work.

- `Messages.tla`: scheduled messages (`server/scheduled-messages.ts`): schedule with `deliverAt`, the quota, cancel, the tick that hands a due entry to the receiver's queue, its drops and retries, and restarts. It also holds the resume after a usage limit (`server/handoff-and-wake.ts`), which sends an agent one message after the limit resets. No other model holds it (the turns model leaves it out).
- `Runs.tla`: the runs of one schedule (`server/cronjob-manager.ts`, `server/cron-agent-fire.ts`): its slots, Run now and webhook runs, the checks at a run start, the usage-limit wait, the failure notices and restarts.

TLC checks that a scheduled message reaches its receiver at most once and never after an ok cancel, that nothing is lost at a restart, that a resume goes out at most once, that a slot gives exactly one row, that a run starts only while its checks allow it, that a usage-limit wait holds and ends with one run, that a job turned back on waits for its next slot, and that a failed run that starts a streak tells someone once, also when a save fails.

## Run it

```
formal/schedules/check.sh            # every model, witness, mutant and gap
formal/schedules/check.sh MsgCrash   # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` (default 20000) stops a run whose state files grow past it. No model writes more than 100 MB of state files. The whole run takes about 5 minutes with 4 workers. CI does not run it. `conformance.test.ts` and `conformance-office.test.ts` run in the normal test suite.

## What the models hold

**Messages.** Agent s schedules entries e1 and e2 to agent r. s's member may have a permission pack, and r fits inside it or not. r is live, stopped, has a full queue, or is gone; s may be killed, and the fit of a killed s reads its member's pack at the fire. An entry is in the list in memory and in `scheduled-messages.json`. The tick handles the due entries in order (deliverAt, then creation), and one step per entry: the enqueue under the entry's key (a 200; a deduped answer when r's queue file keeps the key; or a refusal: 403 the pack, 404 no receiver, 409 stopped, 429 full or the usage cap, 500 the queue could not save), then the removal and its save. A failed save of a removal is saved again at the next tick. A cancel of an entry whose key r's queue file keeps answers 404. A kill of r removes its queue record with the keys. The tick and each request are synchronous, so only a crash comes between two of its steps. The resume: a usage-limit stop of r arms it (`limitResumeAt` in `agents.json`); work, a kill or the office switch drops it; when due, `fireLimitResume` checks the skip (a skip clears it), sends under the resume's key, then clears it. A 500 from the queue keeps it, and a failed save of a clear is saved again (`PersistAll`).

**Runs.** One job with slots every `Period` clock steps (an interval; a daily, weekly or monthly job differs only in the slot math, which `shared/schedule-next-fire.ts` and its tests own), or no slots. The job's `nextFireAt`, `lastFireAt`, `limitWaitUntil`, `officeLimitWaitUntil` and on/off are in memory and in `cronjobs.json`; the run rows are in `runs.json`. The fallback to the office sign-in (`server/provider-fallback.ts`) comes and goes at any step outside a tick: it decides which of the two waits holds the next slot, and the tick moves the slot first (`realignSlot`). The end of a run and a change of the engine or the model, which ends the office's wait, use the same rule (`alignedSlot`). Turning the job on moves it to its first slot after now, so the slots that passed while it was off get no run. Triggers: the tick, Run now and a webhook delivery (no on check, no skip). Each fire writes its row first; a row write that fails throws and starts nothing. A scheduled row carries its slot, and the job moves past the slot only after the row; the boot moves an overdue slot that has its row past it, as the tick did. A run's checks are two flags that a change can flip at any step: the maker agent's limits allow the job (lifecycle owns that relation: live, or killed with its kill-time limits, `formal/lifecycle`), and the owner has no pack (a pack stops a job that runs in a folder). The office host checks and starts in one synchronous step. Three paths check, await, then check again and start in one step: an isolated member's session (`startMemberRun`) and command (`fireCommandJob`), and the send of a job with a target agent (`deliverCronjobToAgent`). When a run ends, its row is saved, then its failure notice is counted and sent. A row or a notice that the disk refuses waits in memory (`server/cronjob-run-ends.ts`): each tick tries both again, and each run end and each fire first saves the ends that wait. One synchronous step sees one state of `runs.json` and one of the files of a notice (the agent's queue, the member's ask): each works or fails for the whole step. A restart loses what waits.

**Faults.** `Limits` turns them on: `crash` (a restart at any step) and `saveFail` (a save that the code catches and logs, or that throws and is rolled back). Without `crash`, a restart comes only between requests and ticks. Each gap names its fault.

| Model              | Spec     | What changes                                       | Faults   | Distinct states | Time |
| ------------------ | -------- | -------------------------------------------------- | -------- | --------------- | ---- |
| `MsgCrash`         | Messages | r's state                                          | crash    | 123,888         | 1 s  |
| `MsgSave`          | Messages | r's state                                          | saveFail | 162,254         | 1 s  |
| `MsgFit`           | Messages | the pack, r's fit, a kill of s, r's state          | none     | 110,528         | 1 s  |
| `MsgQuota`         | Messages | r's state; quota 1                                 | none     | 20,580          | 0 s  |
| `MsgResume`        | Messages | the resume, r's state                              | crash    | 1,277,448       | 5 s  |
| `MsgResumeSave`    | Messages | the resume                                         | saveFail | 3,450,150       | 14 s |
| `RunTriggers`      | Runs     | Run now, webhooks, edits                           | none     | 1,154,470       | 4 s  |
| `RunCrash`         | Runs     | none                                               | crash    | 574             | 0 s  |
| `RunSave`          | Runs     | none                                               | saveFail | 2,745           | 0 s  |
| `RunSaveNotice`    | Runs     | Run now, webhooks, the maker's limits (no slots)   | saveFail | 52,275          | 0 s  |
| `RunWait`          | Runs     | usage-limit stops, edits                           | none     | 4,700           | 0 s  |
| `RunCover`         | Runs     | usage-limit stops, the office fallback, the model  | none     | 5,140           | 0 s  |
| `RunNotice`        | Runs     | Run now, webhooks, the maker's limits              | none     | 935,030         | 3 s  |
| `RunOffice`        | Runs     | the maker's limits, the pack, triggers (a command) | none     | 296,679         | 1 s  |
| `RunMemberSession` | Runs     | the maker's limits, the pack, triggers             | none     | 1,050,989       | 4 s  |
| `RunMemberCommand` | Runs     | the maker's limits, the pack, triggers             | none     | 1,190,263       | 31 s |
| `RunTarget`        | Runs     | the maker's limits, triggers                       | none     | 561,640         | 2 s  |
| `RunNone`          | Runs     | Run now, webhooks, usage-limit stops (no slots)    | none     | 137,232         | 1 s  |

Times: 4 TLC workers on a desktop box, 2026-12-07 (task bffcd461); `RunSave`, `RunSaveNotice` and `RunMemberCommand` (this one with 1 worker) 2026-12-25 (task 1a0756f5); `RunCover` 2026-12-26 (task a65eea34). Bounds: 5 clock steps for messages (a deliverAt at most 2 ahead, the deadline 1 step), 6 for runs (a period of 2, at most 3 runs); at most 3 changes and 2 restarts.

## What it proves

| Property                | Spec     | Claim                                                                                                                                                                                                                                                                                            |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AtMostOnce`            | Messages | An entry reaches the receiver's queue at most once.                                                                                                                                                                                                                                              |
| `NoDeliveryAfterCancel` | Messages | No copy goes out after a cancel that answered ok.                                                                                                                                                                                                                                                |
| `CancelHonest`          | Messages | A cancel that answered ok was for an entry that never went out, or that went out to a receiver killed since.                                                                                                                                                                                     |
| `NoLoss`                | Messages | An accepted entry that went out to nobody, was not cancelled and was not dropped with a notice is still in the list (memory or disk).                                                                                                                                                            |
| `FitAtFire`             | Messages | A copy reaches the receiver only while it fits inside the sender's pack, the sender live or killed.                                                                                                                                                                                              |
| `NoLeapfrog`            | Messages | A due entry never overtakes an earlier due entry for the same receiver that waits.                                                                                                                                                                                                               |
| `QuotaHolds`            | Messages | The sender's pending entries stay within the quota, past-due ones included.                                                                                                                                                                                                                      |
| `ResumeOnce`            | Messages | One usage-limit stop sends at most one resume.                                                                                                                                                                                                                                                   |
| `NoResumeAfterDrop`     | Messages | No resume goes out after work, a kill or the switch dropped it.                                                                                                                                                                                                                                  |
| `OneRunPerSlot`         | Runs     | A slot gets at most one scheduled row (a run, a refused run or a skip), across restarts and failed saves.                                                                                                                                                                                        |
| `Spaced`                | Runs     | Two scheduled fires are at least a period apart: a reset of a wait or a restart never gives a burst.                                                                                                                                                                                             |
| `NoSlotLost`            | Runs     | Each slot that the tick moved the job past has a row, and so has a due slot that a run's end moves while nothing holds it.                                                                                                                                                                       |
| `MakerLimitsAtStart`    | Runs     | A session, a command or the send to the target starts only while the maker's limits and the owner's pack allow it at that step.                                                                                                                                                                  |
| `WaitHolds`             | Runs     | No scheduled run starts before the reset that holds it (`limitHold`): `limitWaitUntil` with no fallback, the office's reset on the fallback. A change of the schedule or turning the job on ends each wait.                                                                                      |
| `WaitShown`             | Runs     | After a tick, a job shows its true next slot: at or after the reset that holds it, and no later than the first slot after now when nothing holds it (the fallback lifted the wait, or a change of the model ended it).                                                                           |
| `NoCatchUpAfterOn`      | Runs     | A job turned on runs first at a slot after the turn-on: a slot that passed while it was off gets no row.                                                                                                                                                                                         |
| `NoticeRule`            | Runs     | A failed unattended run that starts a streak gets one notice, also when its row or its notice is saved late; a run at another point of the streak gets none; no run gets two. The streak counts how the runs really ended, not their rows. A tick with a disk that works leaves nothing waiting. |
| `EndKept`               | Runs     | While the server is up, a run that ended and whose row still says running waits for its save.                                                                                                                                                                                                    |
| `NoOverlap`             | Runs     | At most one scheduled session or command of the job is in flight.                                                                                                                                                                                                                                |

Slots missed while the server is down collapse into one catch-up run at the boot, by design (`startCronjobScheduler`): `NoSlotLost` holds the slot that the job's record names. A run that a restart cuts is ended failed and does not run again; it counts in no failure streak (`cronjob-failure-notice.ts`), so nobody is told about it. `NoticeRule` excuses a run in three cases only: a restart came while its end or its notice waited, a later completed run dropped its waiting notice, or a newer notice took the place of its waiting one.

Witnesses (each must be reachable): a delivery, an ok cancel, each drop (fit, gone, deadline), a delivery after a restart, a due entry that waits behind an earlier one, a delivery from a killed sender, a quota refusal, a due entry whose key the queue keeps, a cancel that answers 404 for it, a removal that waits for the next save, a resume sent, sent after a restart, dropped, and due with its key kept; a run, a skip, a webhook run, a catch-up after a restart, a cut run, a boot that finds an overdue slot with its row (after a crash and after a failed save), an end and a notice that a tick saved late, a wait and the run that ends it, a notice, a refused run (session and command), a start after an await and a refusal by the check after the await (each of the three paths), a pack save that ends a run (session and command), a webhook run of a job with no slots, a turn-on after the slot passed and the run at the next slot.

Mutants (each must break its property):

| Mutant                | Defect put back                                                            | Model                                               | Breaks                  |
| --------------------- | -------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------- |
| `removeThenEnqueue`   | the tick saves the removal before the enqueue                              | `MsgCrash`                                          | `NoLoss`                |
| `cancelNotSaved`      | a cancel takes the entry out of memory only                                | `MsgCrash`                                          | `NoDeliveryAfterCancel` |
| `quotaOnlyFuture`     | the quota does not count past-due entries                                  | `MsgQuota`                                          | `QuotaHolds`            |
| `noFitCheck`          | the enqueue does not check the pack fit                                    | `MsgFit`                                            | `FitAtFire`             |
| `noKilledFit`         | the enqueue does not check the pack fit of a killed sender                 | `MsgFit`                                            | `FitAtFire`             |
| `leapfrog`            | a retryable failure does not hold back the receiver's later entries        | `MsgSave`                                           | `NoLeapfrog`            |
| `dropOn500`           | a 500 drops the entry with no notice (the code retries it)                 | `MsgSave`                                           | `NoLoss`                |
| `noDedupeKey`         | the tick's enqueue carries no key                                          | `MsgCrash`, `MsgSave`                               | `AtMostOnce`            |
| `cancelLive`          | a cancel does not read the queue file's keys                               | `MsgCrash`                                          | `CancelHonest`          |
| `noResumeKey`         | the resume's enqueue carries no key                                        | `MsgResume`, `MsgResumeSave`                        | `ResumeOnce`            |
| `dropMemOnly`         | a drop of the resume clears memory only                                    | `MsgResume`                                         | `NoResumeAfterDrop`     |
| `saveThenRow`         | the tick saves the next slot before the row                                | `RunCrash`                                          | `NoSlotLost`            |
| `noSlotCheck`         | the boot fires an overdue slot that has its row                            | `RunCrash`, `RunSave`                               | `OneRunPerSlot`         |
| `oneSlotCheck`        | the boot checks only the first overdue slot, not the ones after it         | `RunSave`                                           | `OneRunPerSlot`         |
| `rowNotThrown`        | a run whose row write failed goes on                                       | `RunSave`                                           | `NoSlotLost`            |
| `noCatchUp`           | the boot moves an overdue slot to the next one                             | `RunTriggers`                                       | `NoSlotLost`            |
| `noSkip`              | a slot fires while a scheduled run is still in flight                      | `RunTriggers`                                       | `NoOverlap`             |
| `ignoreWait`          | the next slot does not wait for the usage-limit reset                      | `RunWait`                                           | `WaitShown`             |
| `noRaise`             | a usage-limit stop does not move the next slot, and no tick does           | `RunWait`                                           | `WaitHolds`             |
| `noRealign`           | the tick does not move a slot when a wait begins without a run             | `RunCover`                                          | `WaitHolds`             |
| `neverLift`           | the tick does not move a slot when the fallback lifts a wait               | `RunCover`                                          | `WaitShown`             |
| `endMovesDue`         | a usage-limit stop moves a due slot that the fallback covers               | `RunCover`                                          | `NoSlotLost`            |
| `modelKeepsSlot`      | a change of the model ends the office's wait and leaves the slot           | `RunCover`                                          | `WaitShown`             |
| `turnOnKeepsSlot`     | turning the job on keeps its old slot when there is no wait                | `RunWait`                                           | `NoCatchUpAfterOn`      |
| `noticeEveryFailure`  | every failure in a row sends a notice                                      | `RunNotice`                                         | `NoticeRule`            |
| `noFirstNotice`       | the first failure in a row sends no notice                                 | `RunNotice`                                         | `NoticeRule`            |
| `endNotRetried`       | a run's end whose row is not saved is forgotten                            | `RunSaveNotice`                                     | `NoticeRule`, `EndKept` |
| `noticeNotKept`       | a notice that is not saved is forgotten                                    | `RunSaveNotice`                                     | `NoticeRule`            |
| `rowBeforeEnds`       | a fire writes its row before the ends that wait                            | `RunSaveNotice`                                     | `NoticeRule`            |
| `noRetryAfterRestart` | the tick tries nothing again after a restart                               | `RunSaveNotice`                                     | `NoticeRule`            |
| `noCheck`             | a run on the office host starts whatever the checks say                    | `RunOffice`                                         | `MakerLimitsAtStart`    |
| `noRecheck`           | a run starts after its await with no check again (each of the three paths) | `RunMemberSession`, `RunMemberCommand`, `RunTarget` | `MakerLimitsAtStart`    |

## Known gaps

Each is a gap of today's code (`KnownGaps`). `check.sh` runs each gap with its name taken out, once per property it excuses, and the run must find the violation: when a fix lands and the gap is still declared, the check fails until the name is removed. The conformance tests pin the fact behind each gap too, so a fix also turns them red.

| Gap                       | Fault                         | Breaks              | Trace                                                                                                                                                                                                                                                                                             | Task     |
| ------------------------- | ----------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `dropBackAfterFailedSave` | a failed save, then a restart | `NoResumeAfterDrop` | Work drops r's resume, the save of `agents.json` fails, and a restart comes before the retry or any other save works: the boot loads the resume, and it goes out once (it never went out, so no key drops it). Kept on purpose: a second store for drops fails the same way when both files fail. | bffcd461 |

## Conformance

Two tests read the conformance blocks of both specs and check each fact against the code, through the real modules. `conformance.test.ts` drives the managers with fakes: the fire order, its dedupe key and the 404 cancel of an entry that went out (a boot after a crash or a failed removal save), the enqueue statuses the tick drops and retries (every status `enqueueMessage` can answer), the tick order, `NOTICE_EVERY`, the unattended triggers, the slot a turn-on takes, the member paths that check again after their await, and, through the real persistence, the row write that throws, the slot save that is retried, the end and the notice that are retried (`END_SAVE`, `NOTICE_SAVE`), and the boot slot check (a row, a corrupt `runs.json`, no row). `conformance-office.test.ts` drives a whole office for the killed sender's pack and the target path that checks again after its await, and an agent manager for the resume order, its key and the queue write that fails. The model scales the quota, the delivery deadline and the resume delays down, so no test pins their values.

## Out

- The slot math (time zones, DST, the monthly clamp): `shared/schedule-next-fire.ts` and its tests.
- The relation between a schedule and its maker's limits, and the kill-time limits: the lifecycle model (`ScheduleWithinMaker`).
- A change of the host a schedule runs on (`server/cronjob-host-hold.ts`): meanwhile its runs end, a due slot waits, and any other start is refused. `server/test-support/schedule-host-hold.di.test.ts` and `schedule-host-change.test.ts` own it.
- The pause of company sign-in (`formal/company-sign-in`). It bends two claims. `NoSlotLost`: only the first slot of a pause gets a row (a skip). `NoLeapfrog`: the due entry of a paused member waits, and holds back no other member's entry to the same receiver. `server/test-support/schedule-pause.di.test.ts` and `scheduled-messages.di.test.ts` own it.
- Engines and sessions (the turns model), follow-up messages and edits in a run (the route checks the caller; the authority model), webhook signatures (the webhooks model), the content and the labels of messages (the authority model).
- A corrupt `runs.json` at the boot (the code counts it as holding a row for every overdue slot).
- The 24 h life of a dedupe key: no model step outlives it.
- The `clientMessageId` of a schedule request: it dedupes only against pending entries, so a client that retries after the entry went out makes a second entry. That is a client retry, not a restart.
- More than one sender, receiver or job; self-sends.
- `NoCatchUpAfterOn` with failed saves: no model has both. If the saves of a turn-off and of the turn-on after it both fail, a restart loads the job on with its old slot, and the boot runs that slot as the catch-up.
