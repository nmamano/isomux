# The agent lifecycle model in TLA+

`Lifecycle.tla` is a model of an agent's life: spawn (and spawn trees), move, rename, a manager change, kill and revive, with the access stop, the privileged flag, and the tasks, schedules, messaging routes, webhooks and apps an agent holds. TLC checks that a revived agent gets no access that its kill or a later change ended, that a rename, move, spawn or revive never hands another agent's work to it, that nothing runs with a killed agent's reach, and that a spawn never exceeds its spawner.

## Run it

```
formal/lifecycle/check.sh              # the models, witnesses, mutants and gaps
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
| `MakeSchedule`, `Fire`        | the limits at the write; `packRefusal` and `limitRefusal` with `ordinaryScheduleMaker` at a run start (`SCHEDULE_LIMIT`, `SCHEDULE_MAKER`)                                                 |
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
| `LifeSched`         | sched, access, kill, revive, manager, members                        | 6          | 316,337         | 23 s    |
| `LifeRoutes`        | routes, move, rooms, access, kill, revive, manager                   | 6          | 1,184,247       | 5.7 min |
| `LifeRoutesMembers` | routes, members, manager, move, rooms, kill, revive (M starts owner) | 5          | 76,924          | 7 s     |
| `LifeSpawn`         | spawn, kill, revive, manager, access                                 | 5          | 843,510         | 1.3 min |

Times: 4 TLC workers on Nil's desktop through desktop-run, 2026-12-06, with Isomux CI running beside it at times. The whole `check.sh` run took 14 minutes. `b` cannot run below Standard (`CannotMove`), so a pack save and a revive can meet "cannot".

## What it proves

| Property              | Claim                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReviveWithinTwin`    | A revive gives no stop, privileged flag or manager that the twin lacks, with one exemption (below).                                                                              |
| `ReviveWhereMovable`  | A revive lands only where the same caller could move the twin: the caller reaches the last room (and the target room, as a move needs).                                          |
| `NoHandOverList`      | A task with an `assigneeAgentId` is never listed for another live agent.                                                                                                         |
| `NoHandOverClaim`     | A claim succeeds only on a name row or on the claimant's own id row. An `Assign` is an explicit reassignment and exempt; a later claim or list is not.                           |
| `ScheduleWithinMaker` | A run of a schedule an ordinary agent made stays within that maker's limits: its live stop and mode, or its twin's stop when killed.                                             |
| `RouteDeadAfterFit`   | A route delivers only when its agent fits now and fitted (`routeAgentProblem`: manager, stop, room reach, the owner bypass) at every moment since the route's last update.       |
| `HookNoKilled`        | A webhook delivers nothing to a killed agent.                                                                                                                                    |
| `AppNoKilledReach`    | No app call has a killed creator's reach.                                                                                                                                        |
| `SpawnWithinSpawner`  | A child of an agent without `agent:manage` has the spawner's manager, a room that manager reaches, a mode within the spawner's (unless it has full reach), and at most Standard. |
| `SpawnerKillsOwn`     | An agent without `agent:manage` kills only an agent it spawned, in a room its manager reaches.                                                                                   |

**"Run nothing."** The task asks that a killed agent's schedules, apps, routes and webhooks run nothing. A kill keeps them by design (`docs/data-retention.md`, the kill row): a schedule, a hook and an app belong to the member. The model reads the rule as "nothing runs with the killed agent's reach": the app keeps only its own three (the apps model), a hook and a route deliver nothing to a killed agent, and a schedule stays within its maker's limits as of the kill.

**Spawn trees.** `spawnedByAgentId` survives a manager change, so a spawner still kills a child that an owner gave to another member, while the spawner's manager reaches the child's room. That is within the manager's own reach (a member kills any agent in a room they reach), so it is no gap; `KILL_GUARD` pins that the answer is the same for a target of either member.

**The revive's ceiling.** The twin takes each pack change as it happens, and a move down never moves an agent up again. A revive takes the ceiling once, at the revive, from the kill-time stop. So after a pack lowered to Chat and then raised or removed, a live agent stays at Chat, and a revived one comes back at the higher ceiling, never above its kill-time stop: the privileged flag included, when the pack is removed. The docs say an agent revives "up to the pack's agent level" (`docs/developer-api.md`), so this is by design. `ReviveWithinTwin` exempts exactly that: the stop `memberCeilingClamp` gives now, at most the kill-time stop, and the manager stays the twin's. `ReviveStrict` (the property without the exemption) must break, and the mutant `reviveAtCeiling` (a revive at the ceiling, above the kill-time stop) must break `ReviveWithinTwin`.

## Findings

Each is a known gap of today's code (`KnownGaps`). `check.sh` runs each gap with its name taken out, once per property it excuses, and the run must find the violation: when a fix lands and the gap is still declared, the check fails until the name is removed. The conformance test pins the fact behind the gap too (`SCHEDULE_MAKER`), so a fix also turns it red.

| Gap                    | Property              | Trace                                   | What happens                                                                                                                                                                                                                                                                             | Task     |
| ---------------------- | --------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `killedMakerUnbounded` | `ScheduleWithinMaker` | make the schedule > access > kill > run | An owner moves the maker below Standard (or makes its mode stricter), and its schedule's runs are refused. After the maker's kill, `ordinaryScheduleMaker` finds no live agent, no limit is checked, and the runs start again. The excuse covers every run of a killed maker's schedule. | 84233109 |

The model also found that a move out of the member's rooms, or a room grant taken away, marked no route dead, so a move back before any check brought the route back with no update. Task 00d83732 (slice 17) fixed it while this model was written: both now check the routes at once (`FIT_EVENTS`), and the mutants `noFitOnMove` and `noFitOnRooms` put the old code back.

## Teeth

Each mutant puts a defect back (`Bugs`). `check.sh` runs it on its model; the named property must fail, and `check.sh` prints TLC's trace as the steps' kinds.

| Mutant                                                                                                                                                                                                                                       | Defect                                                                                  | Model               | Fails                 | Trace                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------- | --------------------- | ------------------------------------------------ |
| `noClamp`                                                                                                                                                                                                                                    | a revive keeps the kill-time stop and skips the ceiling                                 | `LifeRevive`        | `ReviveWithinTwin`    | kill > kill > demote > pack > move down > revive |
| `reviveAtCeiling`                                                                                                                                                                                                                            | a revive comes back at the ceiling, above its kill-time stop (in the exemption's shape) | `LifeRevive`        | `ReviveWithinTwin`    | access > kill > revive                           |
| `reviveSnapshotManager`                                                                                                                                                                                                                      | a revive takes the kill-time manager and ignores `reassignKilledAgents`                 | `LifeRevive`        | `ReviveWithinTwin`    | kill > remove > revive                           |
| `noLastRoomCheck`                                                                                                                                                                                                                            | a revive skips `reviveLastRoomAccess`                                                   | `LifeRevive`        | `ReviveWhereMovable`  | kill > revive                                    |
| `noLiveNameCheck`                                                                                                                                                                                                                            | a rename (and a revive) skips the live-name check                                       | `LifeTasks`         | `NoHandOverList`      | spawn > rename > assign                          |
| `claimByName`                                                                                                                                                                                                                                | a claim matches the holder by name only                                                 | `LifeTasks`         | `NoHandOverClaim`     | spawn > assign > claim                           |
| `noMakerCheck`                                                                                                                                                                                                                               | a run start skips the live maker's limits                                               | `LifeSched`         | `ScheduleWithinMaker` | make the schedule > access > run                 |
| `noDeadMark`                                                                                                                                                                                                                                 | a kill fires no route check                                                             | `LifeRoutes`        | `RouteDeadAfterFit`   | kill > kill > revive > deliver                   |
| `reviveClearsDead`                                                                                                                                                                                                                           | a revive clears the route's dead mark                                                   | `LifeRoutes`        | `RouteDeadAfterFit`   | kill > revive > deliver                          |
| `noFitOnMove`                                                                                                                                                                                                                                | a move fires no route check (the code before slice 17)                                  | `LifeRoutes`        | `RouteDeadAfterFit`   | move > move > deliver                            |
| `noFitOnRooms`                                                                                                                                                                                                                               | a room grant change checks no route (the code before slice 17)                          | `LifeRoutes`        | `RouteDeadAfterFit`   | rooms > rooms > deliver                          |
| `noFitOnMoveNoRoomCheck`                                                                                                                                                                                                                     | `noFitOnMove`, and the delivery skips the room reach                                    | `LifeRoutes`        | `RouteDeadAfterFit`   | move > deliver                                   |
| `noOwnerRoleCheck`                                                                                                                                                                                                                           | a demote of an office owner checks none of their routes                                 | `LifeRoutesMembers` | `RouteDeadAfterFit`   | move > demote > move > deliver                   |
| `hookToKilled`                                                                                                                                                                                                                               | a webhook delivers to a killed agent                                                    | `LifeRoutes`        | `HookNoKilled`        | kill > deliver                                   |
| `appKilledReach`                                                                                                                                                                                                                             | an app keeps its killed creator's reach                                                 | `LifeRoutes`        | `AppNoKilledReach`    | kill > app call                                  |
| `noModeCheck`                                                                                                                                                                                                                                | an agent's spawn skips `spawnRefusal`                                                   | `LifeSpawn`         | `SpawnWithinSpawner`  | spawn                                            |
| `spawnOtherRoom`                                                                                                                                                                                                                             | an agent spawns into a room its manager does not reach                                  | `LifeSpawn`         | `SpawnWithinSpawner`  | spawn                                            |
| `noSpawnerMatch`                                                                                                                                                                                                                             | `agentKill` drops the spawner term                                                      | `LifeSpawn`         | `SpawnerKillsOwn`     | spawn > kill                                     |
| The exemption and the excuse each have a mutant that still fails: `reviveAtCeiling` (a revive above the twin, in the exemption's shape, that the exemption must not hide) and `noMakerCheck` (a live maker, next to `killedMakerUnbounded`). |

Two runs must stay green (`holds`): `noRouteRoomCheck`, a delivery that skips the room reach, on `LifeRoutes` and on `LifeRoutesMembers`. Every change that takes the agent out of the member's rooms or reach marks the route dead at once (a move, a room grant, a demote, and a manager change or member delete through `manager`); a revive into a room the member does not reach comes after a kill, which marked the route; and a route update needs a fitting agent. So no delivery meets an unfit agent, the delivery's own check is a second line that cannot fail alone, and no witness can reach a refused delivery. With the move's mark gone as well (`noFitOnMoveNoRoomCheck`), the property fails.

## Witnesses

Each witness is a step that must be reachable; `check.sh` checks it as an invariant TLC must find violated: a revive, a revive that the ceiling moved below its kill-time stop, a revive by a privileged agent, a move down of a killed agent's twin, a killed agent passed to the heir, an id row whose killed holder's name a live agent has, a claim of a name row, a rename that carries the agent's task, a run of a live and of a killed maker's schedule, a manager change, a route delivery, a delivery after a demote and one through the owner bypass, a webhook delivery, an app call with the owner reach, a spawn by an agent, and a kill by a spawner without `agent:manage`.

## Left out

- Folder rules and the folder and web stops (the tables hold them; the model moves agents between chat, office, standard and privileged), engines and sessions (the turns model), host moves between OS users (same host only), app sessions (the apps model), webhook signatures and secrets (the webhooks model), the content and the Send of messaging routes, backup and restore, scheduled messages (`docs/security-audit.md` states the killed-sender rule), and the spawn rate limit.
