# The agent lifecycle model in TLA+

`Lifecycle.tla` is a model of an agent's life: spawn (and spawn trees), move, rename, a manager change, kill and revive, with the access stop, the privileged flag, and the tasks, schedules, messaging routes, webhooks and apps an agent holds. TLC checks that a revived agent gets no access that its kill or a later change ended, that a rename, move, spawn or revive never hands another agent's work to it, that nothing runs with a killed agent's reach, and that a spawn never exceeds its spawner.

`Seats.tla` is a second, small model: two revives at once, with a spawn, a kill, a move, a rename or a closed room between their steps ([Seats](#seats)).

`Removal.tla` is a third one: the removal of a member step by step, with what the member, their agents and the owners write while it waits ([Removal](#removal)).

`Ceiling.tla` is a fourth one: the access changes of one agent, which wait for each other, while a pack save or a manager change moves the ceiling ([Ceiling](#ceiling)).

## Run it

```
formal/lifecycle/check.sh              # the models, witnesses and mutants
formal/lifecycle/check.sh LifeRevive   # one model (a .cfg name)
bun test formal/lifecycle/   # the conformance block against the server
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. CI does not run it.

## What the model holds

- **Members:** the office owner O (the heir of a removed member), M (a member with a grant on r1; an office owner at the start when `MOwner`, so that a demote exists; a pack ceiling of none, chat or office) and V (a member with a grant on r2).
- **Agents:** a and b are M's, in r1, at Standard; a has `bypassPermissions`, b has `default` and was spawned by a. c is a spawn slot. An agent is unborn, live or killed, and has a name, a room, a manager, a stop (chat, office, standard, privileged: the privileged flag is the top stop, as `agentAccessOf` reads it), a permission mode and its spawner. A killed agent keeps its kill-time snapshot (the history entry); `reassignKilledAgents` rewrites its manager at a member delete.
- **The twin:** at a kill, a ghost copy of the agent starts. It takes every later office change through the path a live agent takes: `moveMemberAgentsDown` after a pack save, the transfer at a member delete. It never goes through the revive's clamp.
- **Records:** one task (assignee name and `assigneeAgentId`), one schedule slot that an agent makes, one messaging route of M to a, one webhook of M to a, and one app that a made.

| Action                        | Copies                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Spawn`                       | `agents.spawn`: a human, or an agent with `agent:spawn` (Standard) or `agent:manage` (privileged); the manager's rooms; a live-name check; `spawnRefusal` (`SPAWN_MODE`); `childSpawnTree` |
| `Kill`                        | `agents.kill` with the `agentKill` guard (`KILL_GUARD`); `kill()`: the history entry, `onAgentFitChanged`                                                                                  |
| `Revive`                      | `revive()`: `reviveLastRoomAccess` and the target room, a live-name check, the history manager, `memberCeilingClamp` (`CEILING_CLAMP`; "cannot" refuses)                                   |
| `Rename`                      | `editAgent` (live-name check) and `syncAssigneeName`                                                                                                                                       |
| `Move`                        | `agents.move`: the caller reaches both rooms                                                                                                                                               |
| `SetAccess`, `SetMode`        | `setAccess`/`setPrivileged` by a human (a pack caps the stop), `agents.update` of the permission mode                                                                                      |
| `SetManager`                  | `setManager` + `transferAgentManager`: the clamp at the new manager's ceiling, `madeRecordsMove`; `spawnedByAgentId` stays                                                                 |
| `Pack`, `MoveDown`            | a pack save (refused while a live agent cannot move down; `turnOffSchedulesAbovePack`), then `moveMemberAgentsDown`                                                                        |
| `Demote`, `SetRooms`          | `users.update`: the role (a former owner's routes are checked), the room grants                                                                                                            |
| `RemoveMember`                | `users.delete`: live and killed agents pass to the heir, the schedule passes turned off, the hook and the app pass                                                                         |
| `Assign`, `Claim`             | `updateTask` (`TASK_ASSIGN`, `TASK_ECHO_KEEPS_ID`), `tasks.claim` (`TASK_HELD`); `tasks.list` is `Listed` (`TASK_LIST`)                                                                    |
| `MakeSchedule`, `Fire`        | the limits at the write; `packRefusal` and `limitRefusal` with `scheduleMakerLimits` (`killedAgentScheduleLimits` for a killed maker) at a run start (`SCHEDULE_LIMIT`, `SCHEDULE_MAKER`)  |
| `RouteUpdate`, `RouteDeliver` | a route update clears the dead mark; a delivery on a live row runs `check()` (`ROUTE_FIT`); the dead mark is set at once on `FIT_EVENTS`                                                   |
| `HookDeliver`, `AppReachCall` | the webhook dispatch's target check; `appIdentityFromToken`'s owner reach (the webhooks and apps models hold the rest)                                                                     |

### Where each record names its agent

What the code reads when the record is used. An id is never reused: a spawn makes a new one, and only a revive brings an old one back, to the same agent.

| Record   | Key at use                                                                                     | Where                                                                                               |
| -------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Task     | `assigneeAgentId` when set; else the name. The id is set only when the name names a live agent | `server/routes/handlers/tasks.ts:281` (list), `:465` (claim); `shared/office-state.ts` `updateTask` |
| Schedule | `createdByAgentId` (the maker's limits), `target.agentId` (the agent it messages)              | `server/office-managers.ts:648`, `server/cron-agent-fire.ts:262`                                    |
| Route    | `agentId`                                                                                      | `server/whatsapp/routes.ts:163`, `server/discord/routes.ts:220`                                     |
| Webhook  | `target.agentId`                                                                               | `server/webhooks/ingress.ts:455`                                                                    |
| App      | `createdByAgentId`                                                                             | `server/app-tokens.ts:284`                                                                          |

No step writes these ids, except a route update and the schedule's creation; `IdBoundAction` (a `PROPERTY` of every model) states it, and no mutant can break it. Only the task has a name path. A name row (no id) matches by name by design (`server/agent-reference/tasks.md`): it was assigned to a name no live agent had, so it belongs to whoever has the name.

## Models

Each model turns on some families of steps (`Families`) and bounds the office steps of a behaviour (`MaxSteps`; deliveries, runs, `MoveDown` and app calls do not count). Every model checks every property.

| Model               | Families                                                             | `MaxSteps` | Distinct states | Time    |
| ------------------- | -------------------------------------------------------------------- | ---------- | --------------- | ------- |
| `LifeRevive`        | kill, revive, members, access, move (M starts owner)                 | 6          | 81,385          | 9 s     |
| `LifeTasks`         | tasks, rename, spawn, kill, revive                                   | 6          | 446,132         | 39 s    |
| `LifeSched`         | sched, access, kill, revive, manager, members                        | 6          | 314,944         | 28 s    |
| `LifeRoutes`        | routes, move, rooms, access, kill, revive, manager                   | 6          | 1,184,247       | 5.7 min |
| `LifeRoutesMembers` | routes, members, manager, move, rooms, kill, revive (M starts owner) | 5          | 76,924          | 7 s     |
| `LifeSpawn`         | spawn, kill, revive, manager, access                                 | 5          | 843,510         | 1.3 min |

Times: 4 TLC workers on a desktop box, 2026-12-06, with Isomux CI running beside it at times. The whole `check.sh` run took 14 minutes. `b` cannot run below Standard (`CannotMove`), so a pack save and a revive can meet "cannot".

## What it proves

| Property              | Claim                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReviveWithinTwin`    | A revive gives no stop, privileged flag or manager that the twin lacks, with one exemption (below).                                                                              |
| `ReviveWhereMovable`  | A revive lands only where the same caller could move the twin: the caller reaches the last room (and the target room, as a move needs).                                          |
| `NoHandOverList`      | A task with an `assigneeAgentId` is never listed for another live agent.                                                                                                         |
| `NoHandOverClaim`     | A claim succeeds only on a name row or on the claimant's own id row. An `Assign` is an explicit reassignment and exempt; a later claim or list is not.                           |
| `ScheduleWithinMaker` | A run of a schedule an ordinary agent made stays within that maker's limits: its live stop and mode, or its twin's stop when killed, with one exemption (below).                 |
| `RouteDeadAfterFit`   | A route delivers only when its agent fits now and fitted (`routeAgentProblem`: manager, stop, room reach, the owner bypass) at every moment since the route's last update.       |
| `HookNoKilled`        | A webhook delivers nothing to a killed agent.                                                                                                                                    |
| `AppNoKilledReach`    | No app call has a killed creator's reach.                                                                                                                                        |
| `SpawnWithinSpawner`  | A child of an agent without `agent:manage` has the spawner's manager, a room that manager reaches, a mode within the spawner's (unless it has full reach), and at most Standard. |
| `SpawnerKillsOwn`     | An agent without `agent:manage` kills only an agent it spawned, in a room its manager reaches.                                                                                   |

**"Run nothing."** The task asks that a killed agent's schedules, apps, routes and webhooks run nothing. A kill keeps them by design (`docs/data-retention.md`, the kill row): a schedule, a hook and an app belong to the member. The model reads the rule as "nothing runs with the killed agent's reach": the app keeps only its own three (the apps model), a hook and a route deliver nothing to a killed agent, and a schedule stays within its maker's limits as of the kill.

**Spawn trees.** `spawnedByAgentId` survives a manager change, so a spawner still kills a child that an owner gave to another member, while the spawner's manager reaches the child's room. That is within the manager's own reach (a member kills any agent in a room they reach), so it is no gap; `KILL_GUARD` pins that the answer is the same for a target of either member.

**The revive's ceiling.** The twin takes each pack change as it happens, and a move down never moves an agent up again. A revive takes the ceiling once, at the revive, from the kill-time stop. So after a pack lowered to Chat and then raised or removed, a live agent stays at Chat, and a revived one comes back at the higher ceiling, never above its kill-time stop: the privileged flag included, when the pack is removed. The docs say an agent revives "up to the pack's agent level" (`docs/developer-api.md`), so this is by design. `ReviveWithinTwin` exempts exactly that: the stop `memberCeilingClamp` gives now, at most the kill-time stop, and the manager stays the twin's. `ReviveStrict` (the property without the exemption) must break, and the mutant `reviveAtCeiling` (a revive at the ceiling, above the kill-time stop) must break `ReviveWithinTwin`.

**A killed maker's schedule.** A run start reads a killed maker's limits from its history entry, the stop and mode it had at the kill, as a revive does. So after a pack moved the twin down and was then raised or removed, the schedule runs within the kill-time stop, as the agent would after a revive. `ScheduleWithinMaker` exempts exactly that: a killed maker whose kill-time stop and mode are within the job, never above the kill-time stop. `ScheduleStrict` (the property without the exemption) must break, and the mutant `noKilledMakerCheck` (a run start that skips a killed maker's limits) must break `ScheduleWithinMaker`.

## Seats

When the manager of a killed agent has their own OS user, `revive()` waits for that user's runner to look at the folder. `Lifecycle.tla` takes a revive as one step; `Seats.tla` splits it in two: `Begin` (the checks before the wait) and `End` (the checks after it, and the join, with no wait between them). Two revives run at once, over two killed agents, a spawn slot, two rooms and two desks a room. `JOIN_CHECKS` lists what `revive()` reads again in `End`; `conformance-seats.test.ts` drives the server for each entry.

A kill is two steps as well: `Kill` takes the agent out of the office, and `KillEnd` comes when its old session has ended: the browsers hear of the kill, and the agent's key files go. `JOIN_WAITS` says that `End` comes only when no kill of the agent is under way. The wait is bounded: 15 s for the session, and then 60 s for the key files when the runner of the manager's OS user does not answer.

| Property          | Claim                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `OneSession`      | An agent has at most one engine session, an old one that a kill still waits for included, and no other when it is not live.  |
| `ShownRight`      | The browsers show a live agent as live, and any other agent as not live once no kill of it is under way.                     |
| `KeysStay`        | A live agent has the key files that its start wrote.                                                                         |
| `OneAtADesk`      | Two live agents never have the same desk.                                                                                    |
| `OneName`         | Two live agents never have the same name.                                                                                    |
| `LandsWhereAsked` | A revive lands in the room its caller asked for: the route checked the caller's access to that room only.                    |
| `FolderLookedFor` | The folder looked at is the one in the history entry at the join, with the home of that moment.                              |
| `LastRoomAllowed` | The agent's last room at the join is the one the route checked the caller for (`reviveLastRoomAccess`), and it still exists. |

The history entry is compared whole. The model's entry has the folder, the last room and whether the agent is killed; the server's has more fields (`killedAt` too), so the server refuses in more cases, never in fewer. One of them: a revive that waits while another one brings the agent back and it is killed again finds another `killedAt`, and is refused with or without `JOIN_WAITS`.

`Seats` bounds a behaviour to 8 steps (`MaxSteps`): 3,324,523 distinct states, about 35 s with three workers. Its mutants take entries out of `JOIN_CHECKS` and `JOIN_WAITS`:

| Mutant              | Taken out              | Fails             | Trace                                                       |
| ------------------- | ---------------------- | ----------------- | ----------------------------------------------------------- |
| `noAliveCheck`      | alive, entry and name  | `OneSession`      | begin > begin > join > join                                 |
| `noEntryCheck`      | the history entry      | `FolderLookedFor` | begin > begin > join > edit > kill > end of the kill > join |
| `noEntryCheckRoom`  | the history entry      | `LastRoomAllowed` | begin > begin > join > kill > end of the kill > join        |
| `noHomeCheck`       | the manager's home     | `FolderLookedFor` | begin > new home > join                                     |
| `noLastRoomExists`  | the last room exists   | `LastRoomAllowed` | begin > close the room > join                               |
| `noRoomCheck`       | the target room exists | `LandsWhereAsked` | begin > close the room > join                               |
| `noDeskCheck`       | the desk is free       | `OneAtADesk`      | begin > spawn > join                                        |
| `noNameCheck`       | the name is free       | `OneName`         | begin > spawn > join                                        |
| `noKillWaitSession` | the wait for a kill    | `OneSession`      | spawn > kill > begin > join                                 |
| `noKillWaitShown`   | the wait for a kill    | `ShownRight`      | spawn > kill > begin > join > end of the kill               |
| `noKillWaitKeys`    | the wait for a kill    | `KeysStay`        | spawn > kill > begin > join > end of the kill               |

## Removal

A member's removal waits several times: for the agents that pass to the heir, the WhatsApp logout, the bots and the sign-outs. The member's browser and agents still work then, and a request from before the removal can land after it. `Lifecycle.tla` takes a removal as one step; `Removal.tla` splits it: `Begin` (the member closes, the heir is chosen, the schedules and webhooks turn off), `Pass`, `Clean`, `Delete` or `Refuse`, and `Finish`. Two removals run at once, of M and of the owner who is M's heir, with a restore of M (`GiveBack` is one record that comes back) and a restart.

A write is admitted (`Admit`), waits, and lands (`Land`). The gate of `server/member-removal.ts` is asked at both: by the front door of `executeRoute`, and by each write itself in the step that stores it. `GATED_WRITES` lists the writes that can wait: a new record of the member (an agent, a schedule, a webhook, an app), an owner who gives them an agent, a record that a restore gives back, a late update of a record, a bot token (Telegram, Discord, a WhatsApp link), and another credential (an MCP refresh token, a provider key, a push device). `Plain` is a write with no wait, which only the front door stops. `conformance-removal.test.ts` drives the server for each entry of `GATED_WRITES`.

| Property           | Claim                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `NoOrphan`         | No record is owned by a member who is gone.                                                      |
| `NoLeftCredential` | No bot token, credential or setting of a member who is gone is stored.                           |
| `OpenAgain`        | A live member with no removal of theirs under way is open: after a refusal, and after a restore. |
| `HeirNotOn`        | Nothing that passed to another owner is on because of a late write of the member.                |

At most two writes wait at once (`MaxWaits`): 12,368,362 distinct states, 2.3 min with three workers. Its mutants:

| Mutant                                         | Taken out                                                 | Fails                          |
| ---------------------------------------------- | --------------------------------------------------------- | ------------------------------ |
| `noGateRecord`, `noGateCredential`             | the whole gate: the code before task 8c96f4bc             | `NoOrphan`, `NoLeftCredential` |
| `noGateCreate`, `noGateGive`, `noGateGiveBack` | the check of that write                                   | `NoOrphan`                     |
| `noGateBot`, `noGateCred`                      | the check of that write                                   | `NoLeftCredential`             |
| `noGateUpdate`                                 | the check of a late update while the member still owns it | `HeirNotOn`                    |
| `noAuthorizeAgain`                             | the owner check of a late update after a refused removal  | `HeirNotOn`                    |
| `noDoor`                                       | the front door                                            | `NoLeftCredential`             |
| `heirClosed`                                   | an owner under removal is no heir                         | `NoOrphan`                     |
| `heirRemovable`                                | the heir of a running removal is not removed              | `NoOrphan`                     |
| `noReopen`                                     | a refused removal opens the member                        | `OpenAgain`                    |
| `blindFinally`                                 | the removal's end leaves a restored member alone          | `OpenAgain`                    |
| `restoreOpensFirst`                            | a restore opens the member only with their record         | `NoOrphan`                     |

## Ceiling

The access changes of an agent run one at a time: each one can stop a turn and restart the session, and the next one waits. A change is judged when it is asked for, and lands later. `Lifecycle.tla` takes an access change and a manager change as one step; `Ceiling.tla` gives one agent the queue of its changes: a member's change (`Request`), the move down after a pack save (`Save`), and a manager change to another member (`Begin`, then `Lap` until the agent fits the new ceiling), on one host or between two. A move between hosts can fail and give back the stop it took (`Fail`). `Land` is the turn of the first change in the queue.

`JUDGED_AT_LANDING` lists what is judged at that turn; `conformance-ceiling.test.ts` drives the server for each entry.

| Property           | Claim                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AtCeiling`        | The agent is at or below its manager's ceiling, or the move down of a pack save, to a stop at or below that ceiling, waits.                         |
| `AtCeilingAtRest`  | With no change waiting and no manager change under way, the agent is at or below its manager's ceiling.                                             |
| `WithinLastChoice` | The agent is never above the stop a member last asked for: a move down raises no agent, and the undo of a failed move gives back only what it took. |

The engine runs every stop, none below Standard, or all but Office, so a move down can meet "cannot". `Ceiling` bounds the requests, pack saves and manager changes to 4 (`MaxSteps`): 243,287 distinct states, 10 s with one worker. With a bound of 5 it holds too: 1,829,702 distinct states, 4 min with three workers. Its mutants:

| Mutant                   | Judged when it was asked for                                | Fails              |
| ------------------------ | ----------------------------------------------------------- | ------------------ |
| `noCeilingAtTurn`        | the ceiling of an access change                             | `AtCeilingAtRest`  |
| `noCeilingAtTurnWaiting` | the same                                                    | `AtCeiling`        |
| `noStopAtTurn`           | whether a move down is still down                           | `WithinLastChoice` |
| `noManagerCeiling`       | the new manager's ceiling                                   | `AtCeilingAtRest`  |
| `noUndoCheck`            | what a failed move gives back: the stop at the move's start | `WithinLastChoice` |

## Findings

An access change was judged only when it was asked for (task 0ea00f09). A change to Office and one to Standard waited, a pack with the ceiling Office was saved between them, and the agent landed at Standard, above the ceiling: the office refused its sessions until the next pack save or start. The same order had three more faults: a move down after a pack save raised an agent that its member had set lower in the meantime, a manager change landed an agent above a ceiling that went down during the change, and a failed move between hosts gave an agent more than the member's last choice. `JUDGED_AT_LANDING` is the fix, and each entry taken out puts one fault back.

A removal passed what the member had, then waited, then deleted the record (task 8c96f4bc). What the member or a request of theirs made in that time stayed: a schedule that went on running, a webhook, an agent or an app with no owner, a bot token that each start used again. A late change could turn a schedule on after it passed to the heir, with the member's prompt. The gate is the fix; without it (`noGate`) `NoOrphan` and `NoLeftCredential` break.

A revive did not wait for a kill of the same agent that was still under way (task 24e57d96). The kill then told the browsers that the live agent was gone, and removed the key files that the revive had written. `JOIN_WAITS` is the fix; without it `ShownRight`, `KeysStay` and `OneSession` break.

A revive checked nothing again after its wait (task 669f1537). So two revives of one agent opened two engine sessions, two agents got one desk or one name, and a revive into a room that closed in the wait put the agent in another room, which its caller never asked for. `JOIN_CHECKS` is the fix; the old code is the empty set, and it breaks every property of `Seats`.

The model found that a run start checked no limits for a schedule whose maker was killed: an owner moved the maker below Standard (or made its mode stricter), its runs were refused, and after the kill they started again. Task 84233109 fixed it: a run start now checks a killed maker's kill-time limits (`SCHEDULE_MAKER`), and the mutant `noKilledMakerCheck` puts the old code back. No gap is left (`KnownGaps` is empty in every model).

The model also found that a move out of the member's rooms, or a room grant taken away, marked no route dead, so a move back before any check brought the route back with no update. Task 00d83732 (slice 17) fixed it while this model was written: both now check the routes at once (`FIT_EVENTS`), and the mutants `noFitOnMove` and `noFitOnRooms` put the old code back.

## Teeth

Each mutant puts a defect back (`Bugs`). `check.sh` runs it on its model; the named property must fail, and `check.sh` prints TLC's trace as the steps' kinds.

| Mutant                                                                                                                                                                                                                     | Defect                                                                                  | Model               | Fails                 | Trace                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------- | --------------------- | ------------------------------------------------ |
| `noClamp`                                                                                                                                                                                                                  | a revive keeps the kill-time stop and skips the ceiling                                 | `LifeRevive`        | `ReviveWithinTwin`    | kill > kill > demote > pack > move down > revive |
| `reviveAtCeiling`                                                                                                                                                                                                          | a revive comes back at the ceiling, above its kill-time stop (in the exemption's shape) | `LifeRevive`        | `ReviveWithinTwin`    | access > kill > revive                           |
| `reviveSnapshotManager`                                                                                                                                                                                                    | a revive takes the kill-time manager and ignores `reassignKilledAgents`                 | `LifeRevive`        | `ReviveWithinTwin`    | kill > remove > revive                           |
| `noLastRoomCheck`                                                                                                                                                                                                          | a revive skips `reviveLastRoomAccess`                                                   | `LifeRevive`        | `ReviveWhereMovable`  | kill > revive                                    |
| `noLiveNameCheck`                                                                                                                                                                                                          | a rename (and a revive) skips the live-name check                                       | `LifeTasks`         | `NoHandOverList`      | spawn > rename > assign                          |
| `claimByName`                                                                                                                                                                                                              | a claim matches the holder by name only                                                 | `LifeTasks`         | `NoHandOverClaim`     | spawn > assign > claim                           |
| `noMakerCheck`                                                                                                                                                                                                             | a run start skips the maker's limits                                                    | `LifeSched`         | `ScheduleWithinMaker` | make the schedule > access > run                 |
| `noKilledMakerCheck`                                                                                                                                                                                                       | a run start skips a killed maker's limits                                               | `LifeSched`         | `ScheduleWithinMaker` | make the schedule > access > kill > run          |
| `noDeadMark`                                                                                                                                                                                                               | a kill fires no route check                                                             | `LifeRoutes`        | `RouteDeadAfterFit`   | kill > kill > revive > deliver                   |
| `reviveClearsDead`                                                                                                                                                                                                         | a revive clears the route's dead mark                                                   | `LifeRoutes`        | `RouteDeadAfterFit`   | kill > revive > deliver                          |
| `noFitOnMove`                                                                                                                                                                                                              | a move fires no route check (the code before slice 17)                                  | `LifeRoutes`        | `RouteDeadAfterFit`   | move > move > deliver                            |
| `noFitOnRooms`                                                                                                                                                                                                             | a room grant change checks no route (the code before slice 17)                          | `LifeRoutes`        | `RouteDeadAfterFit`   | rooms > rooms > deliver                          |
| `noFitOnMoveNoRoomCheck`                                                                                                                                                                                                   | `noFitOnMove`, and the delivery skips the room reach                                    | `LifeRoutes`        | `RouteDeadAfterFit`   | move > deliver                                   |
| `noOwnerRoleCheck`                                                                                                                                                                                                         | a demote of an office owner checks none of their routes                                 | `LifeRoutesMembers` | `RouteDeadAfterFit`   | move > demote > move > deliver                   |
| `hookToKilled`                                                                                                                                                                                                             | a webhook delivers to a killed agent                                                    | `LifeRoutes`        | `HookNoKilled`        | kill > deliver                                   |
| `appKilledReach`                                                                                                                                                                                                           | an app keeps its killed creator's reach                                                 | `LifeRoutes`        | `AppNoKilledReach`    | kill > app call                                  |
| `noModeCheck`                                                                                                                                                                                                              | an agent's spawn skips `spawnRefusal`                                                   | `LifeSpawn`         | `SpawnWithinSpawner`  | spawn                                            |
| `spawnOtherRoom`                                                                                                                                                                                                           | an agent spawns into a room its manager does not reach                                  | `LifeSpawn`         | `SpawnWithinSpawner`  | spawn                                            |
| `noSpawnerMatch`                                                                                                                                                                                                           | `agentKill` drops the spawner term                                                      | `LifeSpawn`         | `SpawnerKillsOwn`     | spawn > kill                                     |
| Each exemption has a mutant that still fails: `reviveAtCeiling` (a revive above the twin, in the exemption's shape, that the exemption must not hide) and `noKilledMakerCheck` (a killed maker, in the exemption's shape). |

Three runs must stay green (`holds`). `noAliveCheckAlone` on `Seats`: a live agent's entry has no `killedAt` and its name is taken by itself, so two other checks refuse as well; the alive check gives the right answer, and `noAliveCheck` takes all three out. `noRouteRoomCheck`, a delivery that skips the room reach, on `LifeRoutes` and on `LifeRoutesMembers`: every change that takes the agent out of the member's rooms or reach marks the route dead at once (a move, a room grant, a demote, and a manager change or member delete through `manager`); a revive into a room the member does not reach comes after a kill, which marked the route; and a route update needs a fitting agent. So no delivery meets an unfit agent, the delivery's own check is a second line that cannot fail alone, and no witness can reach a refused delivery. With the move's mark gone as well (`noFitOnMoveNoRoomCheck`), the property fails.

## Witnesses

Each witness is a step that must be reachable; `check.sh` checks it as an invariant TLC must find violated: a revive, a revive that the ceiling moved below its kill-time stop, a revive by a privileged agent, a move down of a killed agent's twin, a killed agent passed to the heir, an id row whose killed holder's name a live agent has, a claim of a name row, a rename that carries the agent's task, a run of a live and of a killed maker's schedule, a run of a killed maker's schedule above its moved-down twin (`ScheduleStrict`), a manager change, a route delivery, a delivery after a demote and one through the owner bypass, a webhook delivery, an app call with the owner reach, a spawn by an agent, and a kill by a spawner without `agent:manage`. For `Seats`: a join, a join of a revive that began during a kill, a join at another free desk than the first check found, and a refusal by each check. For `Ceiling`: a member's change that the ceiling lowered, a move down that found the agent lower, a raise that did not land because the engine cannot run at the ceiling, a manager change with a second lap, one refused after its own move down, and an undo that gave a stop back.

## Left out

- In `Ceiling`: the folder rules' part of the ceiling (`server/member-ceiling.test.ts`), an agent that a restore or a start finds above the ceiling with an engine that cannot run there (it gets no session until an owner acts), and the stop of the running turn (the turns model).
- In `Removal`: how a Discord bot replaces its token while the old connection stops (`server/discord/supervisor.test.ts`), a record whose pass to the heir throws, and which records an agent transfer takes along (`Lifecycle.tla`).
- In `Seats`: a room grant the caller loses during the wait (the route checks the caller once, as for a spawn), a session that has not ended after the 15 s that a kill waits for it (the kill goes on, so the old session can still run beside the new one), and that a revive falls back to the home when the folder is gone.
- Folder rules and the folder and web stops (the tables hold them; the model moves agents between chat, office, standard and privileged), engines and sessions (the turns model), host moves between OS users (same host only), app sessions (the apps model), webhook signatures and secrets (the webhooks model), the content and the Send of messaging routes, backup and restore, scheduled messages (`docs/security-audit.md` states the killed-sender rule), and the spawn rate limit.
