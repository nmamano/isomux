# The apps model in TLA+

`Apps.tla` is a model of agent-built apps: a registered service that runs as a systemd unit, holds a token that outlives a restart, and answers members on its own hostname. TLC checks that an app call never does more than the app's owner agent may do now, that a member's app session opens only that app and only while the member may open it, that a removed member's sessions end, and that a restart never widens an app's reach.

## Run it

```
formal/apps/check.sh             # the model, witnesses, mutants, gaps and the window
formal/apps/check.sh AppsBase    # one model (a .cfg name)
bun test formal/apps/conformance.test.ts   # the conformance block against the server
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. `AppsBase` has about 17.7 million distinct states and took 3 minutes 2 seconds with 4 workers on a shared desktop; the whole run took 19 minutes. CI does not run it.

## What the model holds

- **Members:** the office owner `o`, the app owner `m` (an owner at the start, so that a demotion exists) and a member `v`. Each is live or removed, has room grants over `r1` and `r2`, and an office session that can end. Only `m` gets a pack (`work`: agents, tasks, apps and pager write; `read`: logs and office read; `msg`: agents and tasks write; the last two have no apps area).
- **Agents:** `a` made the app (manager `m`), `p` is another agent of `m`, `b` is an agent of `v` in `r2` at Chat (a message target). `a` and `p` are live or killed, sit in a room, have a manager and a stop on the access slider.
- **The app:** one name, registered again after a delete. Its row holds the owner, `createdByAgentId`, whether its unit runs, its token, who set its command or folder last, its label generation and its `createdAt`. An older server derives the deleted app's label generation again; `createdAt` is always new.
- **Durable:** the registry row, the token hash, `app-sessions.json`, members and agents. **In memory:** codes, open sockets and the app-owner resolver, which is unset until `Boot`.
- **App calls** are eight abstract operations, each pinned to one real route (`OP_ROUTES`): the app's own three (message its target, open an ask, page) and five that need the owner agent's reach (read an agent's log, write a task, restart an app, a privileged read, message another agent).

| Action                           | Copies                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Register`, `Delete`             | `POST /api/apps` and the delete: stop, retire routes, purge codes and sessions (`invalidateAppRegistration`), revoke the token, then free the name                                                                                                                                                                                            |
| `StartApp`, `StopApp`            | start and stop, and the boot start of an app marked to run with no unit (`startWantedAppsAtBoot`); `appsMayRunFor` (office-apps.ts) refuses a pack with no apps write and an owner with no member record                                                                                                                                      |
| `PatchCreator`, `PatchCommand`   | `PATCH /api/apps/:name` (handlers/apps.ts): a live agent of the app owner, and the privileged guard                                                                                                                                                                                                                                           |
| `PatchCwdGuard`, `PatchCwdWrite` | the same PATCH with a `cwd`: the guard, then `validateCwd` and `folderRefusal` await, then the guard again on the record read again, then the write                                                                                                                                                                                           |
| `SetAccess`                      | `setAccess` (agent-manager.ts): the stop and the privileged flag in one write, a new token; a member's pack caps the stop                                                                                                                                                                                                                     |
| `Kill`, `Revive`, `MoveRoom`     | the agent routes; the app keeps running                                                                                                                                                                                                                                                                                                       |
| `SetManager`                     | `setManager` + `transferAgentManager`: `moveAgentApps`, then `stopAppsThatMayNotRun`; a host move whose new host cannot use the app's folder keeps the app with the old manager (`keepApps`)                                                                                                                                                  |
| `Pack`, `MoveDown`               | a pack saved (`afterMemberPackSaved`: the apps stop without apps write); `moveMemberAgentsDown` runs later, async                                                                                                                                                                                                                             |
| `Demote`, `SetRooms`             | users update and `setAccess`                                                                                                                                                                                                                                                                                                                  |
| `RemoveMember`                   | users delete (office-users-routes.ts): live agents pass to the heir with the apps they made, killed agents pass, an app no live agent made passes stopped and not marked to run (`passMemberAppsToHeir`; a throw leaves it with the member), the record goes, the member's apps left stop (`stopAppsThatMayNotRun`), `evictSessionsForUserId` |
| `SignIn`, `SignOut`, `Expire`    | an office session starts, ends by a sign-out or revoke (`setOnSessionsChanged`), or passes its limit (nobody is told)                                                                                                                                                                                                                         |
| `Mint`, `Redeem`                 | `handleAppMintRequest`, `handleAppAuthRedeem` (app-auth.ts)                                                                                                                                                                                                                                                                                   |
| `Http`, `OpenWs`, `Frame`        | `appHostAuthGate` on each request, `appHostWsAuthGate` at the upgrade, a frame on an open socket                                                                                                                                                                                                                                              |
| `Recheck`                        | `AppWsRelay.recheck` on every open socket                                                                                                                                                                                                                                                                                                     |
| `AppCall`                        | `appIdentityFromToken` (app-tokens.ts), `withMemberPack` (auth-middleware.ts), `authorizeRoute` (executor.ts with route.cedar and guard.cedar)                                                                                                                                                                                                |
| `Restart`, `Boot`                | a server restart (codes, sockets and a PATCH in flight go; tokens, rows and units stay), possibly into an older server and back; `setAppOwnerAgentResolver` in the office's construction                                                                                                                                                      |

### When the open sockets are checked

A socket is checked on its 30-second timer (`APP_WS_SESSION_RECHECK_MS`) and at once after each step that calls `announceAppAudienceChanges` or `setOnSessionsChanged`. In the model a step that announces sets `recheck`, and only `Recheck` may run next (the same turn).

| Step                                                                             | Announces                                                |
| -------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Kill, revive, move (office-agents-routes.ts)                                     | yes                                                      |
| Set manager (`madeRecordsMove`), PATCH `createdByAgentId`                        | yes                                                      |
| Pack, room grants, role (users update, `setAccess`, users delete)                | yes                                                      |
| Sign-out, revoke, member delete (`setOnSessionsChanged`)                         | yes                                                      |
| Delete                                                                           | the delete retires the sockets (`retireAppRegistration`) |
| Slider move, `moveMemberAgentsDown`, register, start, stop, PATCH command or cwd | no: none of them changes who may open the app            |
| An office session passes its limit                                               | no: the timer finds it                                   |

The last row is the one window: `RelayOnlyWithAccess` excuses a frame on a socket whose office session expired since the socket's last recheck (`ExpiryExcused`, reset by the recheck, which closes the socket). `AppsExpiry` turns the excuse off, and TLC must find the frame. The timer is deliberate (the comment at `APP_WS_SESSION_RECHECK_MS`).

## The decision tables

`AgentLogic` and `AppLogic` decide each app call. The conformance block holds the server's answer over the whole grid (`AGENT_DECISIONS`, `APP_DECISIONS`: stop, pack, whether the owner agent's manager is the app owner, whether the owner agent is live, whether the manager reaches the target's room, and the operation), and an `ASSUME` makes TLC check that the two operators give the same answers. `conformance.test.ts` drives the server on every row: the agent's token identity with its limits, `appIdentityFromToken` with its resolvers, then `withMemberPack` and `authorizeRoute` on the route `OP_ROUTES` names.

Below Standard, `AppLogic` cuts each op the app inherits with the owner agent's token limits, in the area of the agent's own route; the app's own three stay open (`W_SliderCut`). The model has no pack rule for a chosen target (`b` is at Chat, so every sender fits it), no data mark on the app's writes, and no rule that an owner agent below Standard changes only its own tasks. `server/test-support/routes-app-owner-slider.test.ts` covers those three on the server.

## What it proves

| Property              | Claim                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AppWithinOwner`      | An allowed app call is one of the app's own three, cut by its live owner's pack, or one its owner agent (live, managed by the app owner) may make now with its own token. |
| `PrivReachHumanCode`  | An app call with privileged reach runs a command and folder set by a human, a privileged agent, or the owner agent itself.                                                |
| `SessionOnlyThatApp`  | A relayed request or frame carries an app session, and a code, minted for this registration of the app.                                                                   |
| `RelayOnlyWithAccess` | A relayed request or frame belongs to a member whose office session is live and who may open the app now (with the expiry window above).                                  |
| `SessionRowsLive`     | An app session starts only for a live office session.                                                                                                                     |
| `KilledOrRemovedEnds` | A removed member has no office session and no open socket, and no app of theirs runs.                                                                                     |
| `RemovedOwnsNothing`  | A removed member owns no app: each passed to the heir, unless its pass threw (then `KilledOrRemovedEnds` holds it stopped).                                               |
| `RestartNoWiden`      | Before `Boot` no app call has the owner agent's reach; after it, the reach is read live from the registry, the agents and the members, nothing cached.                    |
| `DeleteEnds`          | A deleted registration has no token, no running unit, no code and no open socket.                                                                                         |

A killed owner agent leaves the app only its own three: `AppWithinOwner` with a killed agent. The app keeps running by design (internal-docs/agent-apps-design.md, section 3).

## Findings

Each is a known gap of today's code (`KnownGaps`). `check.sh` runs each gap with its name taken out, once per property it excuses, and the run must find the violation: when a fix lands and the gap is still declared, the check fails until the name is removed.

One gap is left, and it has no task: `laterPromotion` (`PrivReachHumanCode`). A Standard agent of the same member sets the command of the owner agent's app, and later a human makes that agent Privileged, or points the app at a privileged agent: the app runs the first agent's command with privileged reach. The human makes that call, and on a shared OS user any agent with a shell can change the app's files at any time, so the PATCH guard is a second line, not the boundary.

## Teeth

Each mutant puts a defect back (`Bugs`). `check.sh` runs it on `AppsBase`; the named property must fail, and `check.sh` prints the last step of TLC's trace.

| Mutant            | Defect                                                                                                                  | Fails                 | Last step                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `noMatch`         | `appIdentityFromToken` gives the owner reach without checking that the agent's manager is the app owner                 | `AppWithinOwner`      | `AppCall` (state 4: a host move kept the app with the old manager, and the agent's new manager is not the app owner)                        |
| `cachedReach`     | the owner reach is read at the mint and kept, not read live                                                             | `RestartNoWiden`      | `AppCall` (state 4)                                                                                                                         |
| `noPackApp`       | the app identity skips `withMemberPack`                                                                                 | `AppWithinOwner`      | `AppCall` (state 6: a base op under a pack)                                                                                                 |
| `bootAllows`      | the resolver gives the owner reach before `Boot`                                                                        | `RestartNoWiden`      | `AppCall` (state 3)                                                                                                                         |
| `noPrivGuard`     | the PATCH guard is gone: a Standard agent changes a privileged agent's app                                              | `PrivReachHumanCode`  | `AppCall` (state 4)                                                                                                                         |
| `noCreatedAt`     | `validateAppSession` does not compare the app's `createdAt`; after a rollback a stored session opens the new app        | `SessionOnlyThatApp`  | `Http` (state 8)                                                                                                                            |
| `noGenCheck`      | redeem does not check the label generation, and the delete purges nothing (`noPurge`): an old code opens the new app    | `SessionOnlyThatApp`  | `Http` (state 6)                                                                                                                            |
| `noPurge`         | the delete leaves codes and sockets of the registration                                                                 | `DeleteEnds`          | `Delete` (state 3)                                                                                                                          |
| `noRecheckOnKill` | a kill does not recheck the open sockets                                                                                | `RelayOnlyWithAccess` | `Frame` (state 6)                                                                                                                           |
| `noEvict`         | the member delete keeps the member's office sessions                                                                    | `KilledOrRemovedEnds` | `Recheck` (state 3, after the delete)                                                                                                       |
| `noLiveCheck`     | redeem does not check that the office session is live                                                                   | `SessionRowsLive`     | `Redeem` (state 4)                                                                                                                          |
| `noMoveApps`      | the member delete does not pass the app of a live agent of theirs to the heir                                           | `RemovedOwnsNothing`  | `RemoveMember` (state 2)                                                                                                                    |
| `noPassApps`      | the member delete does not pass an app that no live agent of theirs made to the heir                                    | `RemovedOwnsNothing`  | `RemoveMember` (state 4)                                                                                                                    |
| `noBackstop`      | the member delete does not stop the apps left with the member after the record goes                                     | `KilledOrRemovedEnds` | `Recheck` (state 5: the pass threw)                                                                                                         |
| `unknownMayRun`   | `appsMayRunFor` lets an owner with no member record run apps, so the stop after the delete skips the app                | `KilledOrRemovedEnds` | `Recheck` (state 5: the pass threw)                                                                                                         |
| `noPackBelow`     | the app identity skips the member pack while its owner agent is below Standard                                          | `AppWithinOwner`      | `AppCall` (state 7). It dies on a base op under a pack (`msgTarget`), not on an agent op: the agent-op path takes 8 steps, past `MaxSteps`. |
| `noCwdRecheck`    | a PATCH with a `cwd` writes without the second guard: a human makes the owner agent Privileged during the folder checks | `PrivReachHumanCode`  | `AppCall` (state 5)                                                                                                                         |
| `noSliderLimits`  | the app identity skips the owner agent's limits below Standard                                                          | `AppWithinOwner`      | `AppCall` (state 3)                                                                                                                         |

Two checks of the code cannot fail alone in the model, and the mutants say why: redeem's generation check, and the order of the delete (purge before the name is free). `invalidateAppRegistration` purges every code and row of the label and generation at the delete, so no old code or row is left to replay; `noGenCheck` dies only with `noPurge`. Redeem's live-session check never reaches a relay either, as `validateAppSession` checks the office session on every request; its property is `SessionRowsLive`.

`conformance.test.ts` has its own teeth: with `&& owner.userId === app.userId` taken out of `appIdentityFromToken`, `APP_DECISIONS` fails with 88 extra rows; with `agentTokenLimits` always undefined, both tables fail.

## Witnesses

Each witness is a step that must be reachable; `check.sh` checks it as an invariant TLC must find violated: an app call with the owner reach, one with only the app's own, a call with privileged reach on a human's command, a redeem, a relayed request, a frame, a frame in the expiry window, a recheck that closes a socket, a registration after a rollback, an app passed to the heir, an app passed to the heir stopped, a pass that threw and the stop after it, a host move that keeps the app with the old manager, a call before `Boot`, an agent moved down by a pack, a call the owner agent's limits refuse below Standard, a PATCH `cwd` refused by its second guard, and each excuse of the gaps below.

## Left out and known

- What the app's code does as the OS user. On a shared OS user an app and any agent with a shell read every token (docs/isolation-model.md); the model counts only what the office API lets a token do. The authority model counts an app as a shell.
- `msgAgent` copies today's code: an agent, and an app with its reach, message an agent in any room, with a notice when the room is outside the manager's rooms (task 9d6ea9e9).
- An older server after a rollback: the model has `Restart` go to an older server and back only so that the older server's delete and register can repeat a label generation. It makes no claim for app calls, codes or sessions while the older server runs (its code is not modeled): `Mint`, `Redeem`, `Http`, `OpenWs` and `AppCall` need a current server.
- The memory and CPU limits (`memoryMb`, `cpus`). A PATCH of them changes no command, folder or owner agent, so the privileged guard does not cover it. As a command PATCH does, it restarts a running app, leaves a stopped one stopped and brings up one that was never installed, each only when `appsMayRunFor` allows it.
- Direct-port traffic (no member, by design), screenshot preview grants, message rate limits, the member OS user moves (only their `keepApps` outcome is in `SetManager`) and the locked office.
- Agents at Folder and Web: their token limits are the same as at Office (`grantAt`), so the model moves agents between Chat, Office, Standard and Privileged; the tables cover all six stops.
