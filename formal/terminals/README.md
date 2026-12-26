# The terminals model in TLA+

`Terminals.tla` is a model of an agent's terminal panel and of the files shown in its chat. TLC checks who can type into an agent's terminal and who sees its output, who reads the terminal through the API and who reads its recordings, who reads and uploads the files of the chat, where those files land, and who can open the editor and get its watches.

## Run it

```
formal/terminals/check.sh             # the models, witnesses, mutants, gaps, ablations and the window
formal/terminals/check.sh TermBase    # one model (a .cfg name)
formal/terminals/check.sh LeftSched   # what the runs of schedules leave
bun test formal/terminals/conformance.test.ts formal/terminals/gaps.test.ts   # the block and the gap flags against the server
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. CI does not run it.

## What stays running

`Leftovers.tla` (`LeftBase.cfg`) is a small module of its own: one terminal or command run of an agent, two programs of its session, and a change of the agent's host. Each program ends at a hang-up, at SIGTERM, at SIGKILL, or at nothing that the old OS user can send. It copies `sessionWork` (server/left-processes.ts), `endProcessSession` and `processesLeft` (server/process-session-end.ts), and the ask and force order of `endWork` (server/agent-host-work.ts).

- `NothingLeft`: after the change no program of the session runs on the old host, unless its runner was gone.
- `LeftIsTracked`: a program that outlives an ordinary close or the end of a command stays known, so that a later change ends it or fails.

The mutant `mainOnly` drops the work with the shell or the command, and `trustsStep` believes the answer of the step that runs as the member. The witnesses: a program outlives an ordinary close, a change succeeds after a SIGKILL, a root program makes it fail, and a lost runner gives up what is left. Left out: a program in a session of its own, a restart of the office (nothing of an earlier terminal is known), the runs of schedules (below), and a session number that is used again.

## What the runs of schedules leave

`LeftSchedules.tla` (`LeftSched.cfg`) is a small module of its own: three schedules (two of one member, made by two agents, and one of another member), two runs with a program each, and a change of the host: the switch of the member's OS user, or the move of one agent. A schedule can be deleted or turned off at any time, also while the hold of the change waits, and an owner can write into a finished run. It copies the hold and its end of left programs (`createCronjobHostHold`, server/cronjob-host-hold.ts), `deleteCronjob` and `stopJobRuns` (server/cronjob-manager.ts), and `endLeftCommands` and `leftCommandsWork` (server/left-commands.ts).

- `NoneOnOldHost`: after the change no turn and no program of the changed schedules is on the old host, also of a deleted schedule, unless the runner was gone. A schedule deleted before the history kept its owner is excused; `W_OldLeft` shows that its program goes on.
- `EndsOnlyTheirs`: the change ends no program of another schedule, and a delete or a turn-off none that an earlier run left or a later turn started.
- `StopEndsItsRun`: a delete or a turn-off ends what the live run's commands started.

Mutants: the history keeps no owner (`noOwner`) or not the agent (`noMaker`), the change ends each marker that no schedule knows (`endsUnknown`), it reads the deleted schedules before it waits (`readEarly`), a turn in a run of a deleted schedule is not tracked (`followUntracked`), and a stop with no step (`deleteNoStep`), with a step for all runs (`deleteEndsAll`) or with no time limit (`noLimit`). Left out: the runs' own commands without an engine (their session is the case of `Leftovers.tla`), a program that cleared its environment, and a change of manager on one host.

The code side: server/test-support/schedule-host-change.test.ts holds the change of the host to the first two properties, and server/test-support/schedule-host-hold.di.test.ts a delete and a turn-off to the last two.

## What the model holds

- **Members:** the office owner `o` (the heir), `m` (an owner at the start, so that a demotion exists) and `v`, an isolated member (own OS user). Each member is live or removed and has room grants over `r1` and `r2`, one office session (live, expired or gone) and its socket. `m` (once demoted) and `v` can get a pack: `read` (office), `logs` (office, logs) or `files` (office, files, agents write).
- **Agents:** `a` is `m`'s agent in `r1` at Standard, `b` is `v`'s agent in `r2` at Privileged. Each is live or killed and has a room (a killed agent keeps its last room) and a manager.
- **The terminal:** one PTY per agent, not per member. It is open or closed, recorded or not, and runs on the host of the agent's manager (the office user, or the isolated member's OS user).
- **The client:** per socket, the panels that got the backlog, the agents whose recorded notice reached it, the editor watches, and the command cards an agent proposed.
- **Files:** the agent's store (`LOGS_DIR/<agent>/files`, uploads and shown files), and the copies in the share of an isolated member (`<share>/files/<agent>`).
- **Readers of a route:** member sessions, members' API tokens, the agents' tokens, and the app each agent made, acting for it. Each route decision is the server's, from the conformance block.

| Action                                         | Copies                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SignIn`, `SocketClose`                        | a session and its socket; a closed tab                                                                                                                                                                                                                                                                                                                                                                      |
| `Revoke`                                       | a device sign-out or an admin revoke: `forceExpireSocketsForSession` (auth.ts) sends `session_expired` and closes the socket                                                                                                                                                                                                                                                                                |
| `Expire`, `FrameDrop`                          | a session passes its limit and nobody is told; the per-message recheck (`revalidateByHash`, office-front-door.ts) closes the socket at its next frame                                                                                                                                                                                                                                                       |
| `SetRooms`, `SetPack`, `Demote`                | users update; every check reads the record live                                                                                                                                                                                                                                                                                                                                                             |
| `RemoveMember`                                 | users delete (office-users-routes.ts): refused for a member with an OS user (`member_os_user`); the agents pass to the heir (`transferAgentManager`); `evictSessionsForUserId`                                                                                                                                                                                                                              |
| `MoveRoom`, `Kill`, `Revive`, `CloseRoom`      | the agent routes; `killSidecar` ends the terminal; a room closes only with no live agent in it                                                                                                                                                                                                                                                                                                              |
| `SetManager`                                   | `setManager` on one host, which keeps the terminal                                                                                                                                                                                                                                                                                                                                                          |
| `MoveStart`, `MoveHold`, `MoveEnd`, `MoveFail` | `moveAgentHost`, a manager change between hosts: the start marks the agent (`setAgentMovePhase`), the hold ends its terminal before the files move (`holdAgentForMove`), and the end writes the new manager, ends a terminal in the same step, and removes the agent's copies from the old share (`removeShareFiles`). A failure leaves the agent with its manager. Only the start counts toward `MaxSteps` |
| `TermOpen`, `TermFrame`                        | the six terminal frames, each through `terminalAllowed` (terminal-access.ts); `openTerminal` replays the backlog to the opener only, and starts nothing while the agent moves (`assertMayStart`)                                                                                                                                                                                                            |
| `Output`, `TermExit`                           | a PTY chunk through the fanout (`createEventFanout.emitAgentEvent`, `agentVisibleForSession`, `pushAllowedForPack`); the shell exits                                                                                                                                                                                                                                                                        |
| `ReadTerm`, `ReadRecording`                    | `GET /api/agents/:id/terminal`, `GET /api/terminal-recordings/:id`                                                                                                                                                                                                                                                                                                                                          |
| `Propose`, `TypeProposal`                      | `POST /api/agents/:id/terminal-command` (an agent names only itself): the card reaches the sockets the log entry reaches; the client types `commandInputBytes` through its own socket and the frame gate                                                                                                                                                                                                    |
| `Upload`, `ShowFile`, `Deliver`, `GetFile`     | the two doors `POST /api/upload/:id` and `POST /api/agents/:id/uploads` (`saveFile`); `POST /api/agents/:id/read-file` (its own id; a credential path is refused); the copy to the manager's share (attachment-prompt.ts); the two doors `GET /api/files/:id/:filename` and `GET /api/agents/:id/files/:filename`                                                                                           |
| `EditorOpen`, `EditorSave`, `WatchPush`        | `GET` and `PUT /api/agents/:id/file`; the watch of `createEditorRoutes`, which pushes through the pack filter of `officeSend`                                                                                                                                                                                                                                                                               |

### Reads and writes

Live output and the read route follow the `READ` row of the reach table (member-reach.ts, "a read of what the room already shows"): room access, and no reach rule. An isolated member in the room sees the output of another member's agent's terminal. The frames that type, close or restart, and the backlog replay at open, need the reach rule too: an isolated member types only into their own agents' terminals. The live stream and the replay therefore reach different sets of members. This is by design, not a finding.

A member with a pack gets no terminal push and no terminal frame. With logs read, the read route still shows the terminal screen (docs/security-audit.md, section 7).

### Two doors to a file

The chat links use `/api/files` and `/api/upload`: they refuse API tokens and apps, and they serve a killed agent's files to its last room, or to an owner once that room is closed. `/api/agents/:id/files` and `/api/agents/:id/uploads` admit API tokens and apps with room access, for a live agent only (handlers/uploads.ts). Both serve only the room's members and their identities.

### The editor

`openFile` and `closeFile` need the connection id of a socket of the caller's own session (`bindContext`, handlers/editor.ts), so an API token, an agent or an app passes the route and is then refused. The model's `EditorOpen` is a session's. `saveFile` binds no connection: `EditorSave` takes every caller the route admits.

### Share copies

The copies in an isolated member's share are reach at the OS level: the member's OS user reads them. A host move removes them from the old share. A member with an OS user cannot be removed; the disable that comes first removes the copies of the member's agents (member-hosts.ts `forgetMemberHost`). A failed remove is logged and leaves the copies (agent-host-move.ts); the model has no failed remove. The manager of an agent keeps its copies when the manager loses the agent's room (`AttachmentOnlyRoom`, the `managerShare` exemption): the agent runs as the manager's OS user, which holds its folder too.

## The decision tables

The conformance block holds the server's answers: `TERMINAL_GATE` (terminal-access.ts), `FANOUT_GATE`, `EVENT_AUDIENCE` and `PUSH_AREA` (the fanout), and `ROUTE_DECISIONS`, `authorizeRoute` over the grid of caller scope, role, pack, room grant, isolation, ownership, the target agent's state and the agent's stop. An `ASSUME` checks that the model's own reading of the terminal gate (`TermLogic`) is the table. The model's agents sit at Standard and Privileged, so the rows at the other stops are never reached; an `ASSUME` holds them to an agent's upload to itself, so a new row there fails instead of going unchecked. The model's properties are the policy that the docs state, so TLC checks the tables against that policy in each reachable state.

The flags `FANOUT_CARRIES_RECORDED`, `WATCH_RECHECKS_ACCESS` and `COMMAND_INPUT_HAS_CONTROL` say what the code does today. `conformance.test.ts` pins the command flag and `gaps.test.ts` pins the other two on a running test office, so a fix turns a test red and the spec must follow. `EVENT_AUDIENCE` is read by two `ASSUME`s: the model sends terminal frames and log entries by room, and watch pushes to one socket.

## What it proves

| Property                    | Claim                                                                                                                                                                                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TermInputOnlyAllowed`      | A frame that types, closes or restarts comes from a live session whose member has no pack, reaches the agent's room now, and manages the agent when the member is isolated.                                                                                                                               |
| `ReplayOnlyAllowed`         | The backlog goes only to a member who may type there.                                                                                                                                                                                                                                                     |
| `TermOutputOnlyRoom`        | Live output reaches only a socket of a member with no pack who reaches the agent's room now (with the expiry window below).                                                                                                                                                                               |
| `TermReadOnlyAllowed`       | The read route gives the screen only to the agent itself, or to an identity whose member reaches the room now and may read logs.                                                                                                                                                                          |
| `RecordingOnlyAuditReaders` | A recording goes only to an office owner, their API token, or a privileged agent of an owner.                                                                                                                                                                                                             |
| `RecordedNotice`            | A member who types into a recorded terminal through its panel was told that it is recorded.                                                                                                                                                                                                               |
| `RemovedNoTerminal`         | A removed member has no session, socket, panel or watch.                                                                                                                                                                                                                                                  |
| `TermOnManagerHost`         | A terminal runs only for a live agent, and only on the host of its manager.                                                                                                                                                                                                                               |
| `HeldNoTerminal`            | While the files of an agent move, no terminal of it runs.                                                                                                                                                                                                                                                 |
| `ProposalOwnPty`            | Only the agent itself proposes a command for its terminal; the command is typed only at its own prompt, and runs only at a member's Enter.                                                                                                                                                                |
| `AttachmentOnlyRoom`        | A chat file goes only to an identity of a member in the room of a live agent, the last room of a killed one (chat door), or an owner once that room is closed (chat door); the chat door never to an API token or an app. A share copy sits only with a member who reaches the room or manages the agent. |
| `ShareOnlyManager`          | A share copy of an agent sits only in the share of its current manager.                                                                                                                                                                                                                                   |
| `UploadOnlyAgentStore`      | An upload lands only in the target agent's store, from an identity that reaches its room.                                                                                                                                                                                                                 |
| `ShowFileNoCredential`      | read-file never stores a credential store path, and only the agent itself shows a file in its chat.                                                                                                                                                                                                       |
| `EditorOnlyAccess`          | The editor opens and saves only within the reach rule and the files area, and a watch pushes only while its member may still open the file. `WatchOnlyFilesPack`: the pack cut alone keeps a watch from pushing to a member whose pack lacks files.                                                       |

### The window

A session that passes its limit keeps its socket until the socket's next frame (the client pings every 25 seconds). Until then the socket still gets live output. `TermOutputOnlyRoom` excuses it (`ExpiryExcused`); `TermExpiry` turns the excuse off, and TLC must find the output.

## Findings

The model finds no open gap.

Task 7ce1c3fe fixed `noRecordedNotice`: the fanout dropped the recorded mark from a terminal's status, so the panel never showed that a terminal is recorded. It is the mutant `fanoutDropsRecorded` now.

Task 57aa0366 fixed `commandControlByte`: a proposed command could hold a control byte that accepts the line (Ctrl+O), so the panel typed it and it ran with no Enter. It is the mutant `acceptsControl` now.

Task ebfd3053 fixed `watchOutlivesAccess`: an editor watch ended only at a close or when the socket closed, so after a room change, a move or a kill the socket still got the file's path and the times it changed. It is the mutant `watchNoRecheck` now.

## Mutants, ablations and witnesses

Each mutant puts a defect back (`Bugs`) and must break the property it names in `check.sh`: no reach rule, no per-frame recheck, no session recheck, a fanout without the pack cut, a revoke or a removal that keeps the socket, a host move or a kill that keeps the PTY, a terminal that opens while the agent moves, a proposal typed into another PTY, with an Enter from the panel or with a control byte that accepts the line, an upload into another store, read-file without the credential check, a host move that keeps the share copies, a fanout that drops the recorded mark, a watch push without the pack cut (and without the access recheck, which reads the pack too), and a watch push without the access recheck. Others widen one route answer and leave the policy as it is: the replay without the reach rule, the terminal read without the pack, a recording for any member, the chat door open to API tokens, an upload without the room, the editor without the reach rule, and an affordance for another agent.

Each ablation takes one exemption out of `AttachmentOnlyRoom` (`killed`, `gone`, `managerShare`), and the property must then fail, so each exemption is one the model uses. Each witness is a state where a step can happen next, so that a property that holds cannot hold only because its step never runs.

## What it leaves out

- `agents.diff`: a log entry with the chat's audience; who reads the chat is the authority model's.
- `preview-url` (no file reach), browser control (`browser-grants`), the ask's Run (`asks`, `sudo`).
- What an isolated member's OS user can read (`os-users`), and the agent's folder copies of an upload (`<folder>/attachments`), which move with the folder.
- The PTY's environment and `envStale` after a manager change (`secret-proxy`).
- Room chat attachments, and schedule run streams (the cron arm of the file read rule).
- The switch of a member's own OS user, which holds their agents in the same way (`holdMember`), and the ask's Run and the engine during a move.
- A lobby agent: the conformance test covers it.
