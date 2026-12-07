# The schedules models in TLA+

Two specs of the server's timed work.

- `Messages.tla`: scheduled messages (`server/scheduled-messages.ts`): schedule with `deliverAt`, the quota, cancel, the tick that hands a due entry to the receiver's queue, its drops and retries, and restarts. It also holds the resume after a usage limit (`server/handoff-and-wake.ts`), which sends an agent one message after the limit resets. No other model holds it (the turns model leaves it out).
- `Runs.tla`: the runs of one schedule (`server/cronjob-manager.ts`, `server/cron-agent-fire.ts`): its slots, Run now and webhook runs, the checks at a run start, the usage-limit wait, the failure notices and restarts.

TLC checks that a scheduled message reaches its receiver at most once and never after an ok cancel, that nothing is lost at a restart, that a slot gives at most one run, that a run starts only while its checks allow it, and that a usage-limit wait holds and ends with one run.

## Run it

```
formal/schedules/check.sh            # every model, witness, mutant and gap
formal/schedules/check.sh MsgCrash   # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` (default 20000) stops a run whose state files grow past it. No model writes more than 100 MB of state files. The whole run takes about 4 minutes with 4 workers. CI does not run it. `conformance.test.ts` and `conformance-office.test.ts` run in the normal test suite.

## What the models hold

**Messages.** Agent s schedules entries e1 and e2 to agent r. s's member may have a permission pack, and r fits inside it or not. r is live, stopped, has a full queue, or is gone; s may be killed. An entry is in the list in memory and in `scheduled-messages.json`. The tick handles the due entries in order (deliverAt, then creation), and one step per entry: the enqueue (a 200, or a refusal: 403 the pack, 404 no receiver, 409 stopped, 429 full or the usage cap, 500 the queue could not save), then the removal and its best-effort save. The tick and each request are synchronous, so only a crash comes between two of its steps. The resume: a usage-limit stop of r arms it (`limitResumeAt` in `agents.json`); work, a kill or the office switch drops it; when due, `fireLimitResume` clears it and then sends.

**Runs.** One job with slots every `Period` clock steps (an interval; a daily, weekly or monthly job differs only in the slot math, which `shared/schedule-next-fire.ts` and its tests own), or no slots. The job's `nextFireAt`, `lastFireAt`, `limitWaitUntil` and on/off are in memory and in `cronjobs.json`; the run rows are in `runs.json`. Triggers: the tick, Run now and a webhook delivery (no on check, no skip). A run's checks are two flags that a change can flip at any step: the maker agent's limits allow the job (lifecycle owns that relation: live, or killed with its kill-time limits, `formal/lifecycle`), and the owner has no pack (a pack stops a job that runs in a folder). The office host checks and starts in one synchronous step. Three paths check, await, then check again and start in one step: an isolated member's session (`startMemberRun`) and command (`fireCommandJob`), and the send of a job with a target agent (`deliverCronjobToAgent`).

**Faults.** `Limits` turns them on: `crash` (a restart at any step) and `saveFail` (a save that the code catches and logs, or that throws and is rolled back). Without `crash`, a restart comes only between requests and ticks. Each gap names its fault.

| Model              | Spec     | What changes                                       | Faults   | Distinct states | Time |
| ------------------ | -------- | -------------------------------------------------- | -------- | --------------- | ---- |
| `MsgCrash`         | Messages | r's state                                          | crash    | 142,068         | 1 s  |
| `MsgSave`          | Messages | r's state                                          | saveFail | 203,144         | 1 s  |
| `MsgFit`           | Messages | the pack, r's fit, a kill of s, r's state          | none     | 114,712         | 1 s  |
| `MsgQuota`         | Messages | r's state; quota 1                                 | none     | 20,580          | 0 s  |
| `MsgResume`        | Messages | the resume, r's state                              | crash    | 1,297,466       | 5 s  |
| `MsgResumeSave`    | Messages | the resume                                         | saveFail | 4,981,578       | 19 s |
| `RunTriggers`      | Runs     | Run now, webhooks, edits                           | none     | 125,685         | 1 s  |
| `RunCrash`         | Runs     | none                                               | crash    | 675             | 0 s  |
| `RunSave`          | Runs     | none                                               | saveFail | 7,923           | 0 s  |
| `RunWait`          | Runs     | usage-limit stops, edits                           | none     | 2,716           | 0 s  |
| `RunNotice`        | Runs     | Run now, webhooks, the maker's limits              | none     | 137,777         | 1 s  |
| `RunOffice`        | Runs     | the maker's limits, the pack, triggers (a command) | none     | 39,495          | 0 s  |
| `RunMemberSession` | Runs     | the maker's limits, the pack, triggers             | none     | 132,435         | 1 s  |
| `RunMemberCommand` | Runs     | the maker's limits, the pack, triggers             | none     | 183,011         | 1 s  |
| `RunTarget`        | Runs     | the maker's limits, triggers                       | none     | 83,268          | 1 s  |
| `RunNone`          | Runs     | Run now, webhooks, usage-limit stops (no slots)    | none     | 7,122           | 0 s  |

Times: 4 TLC workers on Nil's desktop through desktop-run, 2026-12-07. Bounds: 5 clock steps for messages (a deliverAt at most 2 ahead, the deadline 1 step), 6 for runs (a period of 2, at most 3 runs); at most 3 changes and 2 restarts.

## What it proves

| Property                | Spec     | Claim                                                                                                                                 |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `AtMostOnce`            | Messages | An entry reaches the receiver's queue at most once.                                                                                   |
| `NoDeliveryAfterCancel` | Messages | No copy goes out after a cancel that answered ok.                                                                                     |
| `CancelHonest`          | Messages | A cancel that answered ok was for an entry that never went out.                                                                       |
| `NoLoss`                | Messages | An accepted entry that went out to nobody, was not cancelled and was not dropped with a notice is still in the list (memory or disk). |
| `FitAtFire`             | Messages | A copy reaches the receiver only while it fits inside the sender's pack, the sender live or killed.                                   |
| `NoLeapfrog`            | Messages | A due entry never overtakes an earlier due entry for the same receiver that waits.                                                    |
| `QuotaHolds`            | Messages | The sender's pending entries stay within the quota, past-due ones included.                                                           |
| `ResumeOnce`            | Messages | One usage-limit stop sends at most one resume.                                                                                        |
| `NoResumeAfterDrop`     | Messages | No resume goes out after work, a kill or the switch dropped it.                                                                       |
| `OneRunPerSlot`         | Runs     | A slot gets at most one scheduled row (a run, a refused run or a skip), across restarts.                                              |
| `Spaced`                | Runs     | Two scheduled fires are at least a period apart: a reset of a wait or a restart never gives a burst.                                  |
| `NoSlotLost`            | Runs     | Each slot that the tick moved the job past has a row.                                                                                 |
| `MakerLimitsAtStart`    | Runs     | A session, a command or the send to the target starts only while the maker's limits and the owner's pack allow it at that step.       |
| `WaitHolds`             | Runs     | No scheduled run starts before `limitWaitUntil`, unless a change of the schedule or turning the job on ended the wait.                |
| `NoticeRule`            | Runs     | A failed unattended run that starts a streak gets one notice; a run at another point of the streak gets none; no run gets two.        |
| `NoOverlap`             | Runs     | At most one scheduled session or command of the job is in flight.                                                                     |

Slots missed while the server is down collapse into one catch-up run at the boot, by design (`startCronjobScheduler`): `NoSlotLost` holds the slot that the job's record names. A run that a restart cuts is ended failed and does not run again; it counts in no failure streak (`cronjob-failure-notice.ts`), so nobody is told about it.

Witnesses (each must be reachable): a delivery, an ok cancel, each drop (fit, gone, deadline), a delivery after a restart, a due entry that waits behind an earlier one, a delivery from a killed sender, a quota refusal, a resume sent, sent after a restart and dropped; a run, a skip, a webhook run, a catch-up after a restart, a cut run, a wait and the run that ends it, a notice, a refused run (session and command), a start after an await and a refusal by the check after the await (each of the three paths), a pack save that ends a run, a webhook run of a job with no slots.

Mutants (each must break its property):

| Mutant               | Defect put back                                                            | Model                                               | Breaks                  |
| -------------------- | -------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------- |
| `removeThenEnqueue`  | the tick saves the removal before the enqueue                              | `MsgCrash`                                          | `NoLoss`                |
| `cancelNotSaved`     | a cancel takes the entry out of memory only                                | `MsgCrash`                                          | `NoDeliveryAfterCancel` |
| `quotaOnlyFuture`    | the quota does not count past-due entries                                  | `MsgQuota`                                          | `QuotaHolds`            |
| `noFitCheck`         | the enqueue does not check the pack fit                                    | `MsgFit`                                            | `FitAtFire`             |
| `leapfrog`           | a retryable failure does not hold back the receiver's later entries        | `MsgSave`                                           | `NoLeapfrog`            |
| `dropOn500`          | a 500 drops the entry with no notice (the code retries it)                 | `MsgSave`                                           | `NoLoss`                |
| `sendThenDrop`       | the resume is sent before it is cleared                                    | `MsgResume`                                         | `ResumeOnce`            |
| `dropMemOnly`        | a drop of the resume clears memory only                                    | `MsgResume`                                         | `NoResumeAfterDrop`     |
| `rowThenSave`        | the tick writes the row before it saves the next slot                      | `RunCrash`                                          | `OneRunPerSlot`         |
| `noCatchUp`          | the boot moves an overdue slot to the next one                             | `RunTriggers`                                       | `NoSlotLost`            |
| `noSkip`             | a slot fires while a scheduled run is still in flight                      | `RunTriggers`                                       | `NoOverlap`             |
| `ignoreWait`         | the next slot does not wait for the usage-limit reset                      | `RunWait`                                           | `WaitHolds`             |
| `noRaise`            | a usage-limit stop does not move the next slot                             | `RunWait`                                           | `WaitHolds`             |
| `noticeEveryFailure` | every failure in a row sends a notice                                      | `RunNotice`                                         | `NoticeRule`            |
| `noFirstNotice`      | the first failure in a row sends no notice                                 | `RunNotice`                                         | `NoticeRule`            |
| `noCheck`            | a run on the office host starts whatever the checks say                    | `RunOffice`                                         | `MakerLimitsAtStart`    |
| `noRecheck`          | a run starts after its await with no check again (each of the three paths) | `RunMemberSession`, `RunMemberCommand`, `RunTarget` | `MakerLimitsAtStart`    |

## Known gaps

Each is a gap of today's code (`KnownGaps`). `check.sh` runs each gap with its name taken out, once per property it excuses, and the run must find the violation: when a fix lands and the gap is still declared, the check fails until the name is removed. The conformance tests pin the fact behind each gap too, so a fix also turns them red.

| Gap                        | Fault                         | Breaks                            | Trace                                                                                                                                                                                                                                                                                                                               | Task     |
| -------------------------- | ----------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `refireAfterCrash`         | a crash                       | `AtMostOnce`, `CancelHonest`      | The tick hands e1 to r's queue; a crash comes before the removal is saved; the boot loads e1 again and the next tick hands it over again. An ok cancel of the loaded e1 answers for a message that went out. The code chose this order on purpose (at least once over a loss, 2026-07-11), before r's queue kept its items on disk. | bffcd461 |
| `refireAfterFailedSave`    | a failed save, then a restart | `AtMostOnce`, `CancelHonest`      | The same, when the removal's save fails: memory drops e1, the file keeps it, and a restart before any other save loads it again.                                                                                                                                                                                                    | bffcd461 |
| `killedSenderUnfit`        | none                          | `FitAtFire`                       | s's member has a pack and r is outside it. While s lives, the tick drops the entry (403). After s is killed, the fit check finds no live token, gives s no pack, and hands the entry over (`agentSendDoesNotFit`). The code says so on purpose; a killed maker's schedule is held to its kill-time limits since 84233109.           | 9bfc25df |
| `resumeFailedSave`         | a failed save, then a restart | `ResumeOnce`, `NoResumeAfterDrop` | `fireLimitResume` clears the resume in memory, the save of `agents.json` fails, the resume goes out; a restart before any other save of `agents.json` loads it again and sends it again. A failed save of a drop (work, kill) brings back a dropped resume in the same way.                                                         | 8c98e7e9 |
| `lostFireOnCrash`          | a crash                       | `NoSlotLost`                      | The tick saves the next slot, then `fire()` writes the row; a crash between leaves the slot with no run and no row, and nobody is told.                                                                                                                                                                                             | b6909fc8 |
| `refireAfterFailedJobSave` | a failed save, then a restart | `OneRunPerSlot`, `Spaced`         | The tick's save of the next slot fails, the run starts; a restart (which cuts the run) finds the old overdue slot and fires it again.                                                                                                                                                                                               | b6909fc8 |
| `lostRowOnFailedSave`      | a failed save                 | `NoSlotLost`                      | The row's save fails: the run starts, but the slot has no row, and its end updates no row, so no notice and no usage-limit wait follow.                                                                                                                                                                                             | b6909fc8 |

## Conformance

Two tests read the conformance blocks of both specs and check each fact against the code, through the real modules. `conformance.test.ts` drives the managers with fakes: the fire order and its missing dedupe key (a boot after a crash or a failed removal save hands the entry over again), the enqueue statuses the tick drops and retries (every status `enqueueMessage` can answer), the tick order, `NOTICE_EVERY`, the unattended triggers, the member paths that check again after their await, and the two failed saves through the real persistence (`cronjobs.json` at the tick, `runs.json` at Run now). `conformance-office.test.ts` drives a whole office for the killed sender's pack and the target path that checks again after its await, and an agent manager for the resume order and the failed save of `agents.json`. The model scales the quota, the delivery deadline and the resume delays down, so no test pins their values.

## Out

- The slot math (time zones, DST, the monthly clamp): `shared/schedule-next-fire.ts` and its tests.
- The relation between a schedule and its maker's limits, and the kill-time limits: the lifecycle model (`ScheduleWithinMaker`).
- Engines and sessions (the turns model), follow-up messages and edits in a run (the route checks the caller; the authority model), webhook signatures (the webhooks model), the content and the labels of messages (the authority model).
- The failure notices of runs that a pack save ends.
- A failed row save of a refused run: then no notice is sent.
- The `clientMessageId` of a schedule request: it dedupes only against pending entries, so a client that retries after the entry went out makes a second entry. That is a client retry, not a restart.
- More than one sender, receiver or job; self-sends.
