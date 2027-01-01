# A change of host in TLA+

An agent's work runs on the host of its manager: the office's own OS user, or the manager's own OS user. `HostChange.tla` models the two ways that this host changes, step by step, with what can happen between two steps ("What the model holds"):

- **A move**: an agent gets a manager on another host (`server/agent-host-move.ts`).
- **A switch**: a member's own OS user is switched on or off, so all their agents change their host (`server/member-user-admin.ts`, `goOn` and `disableMove`).
- **A manager change on one host**, which can meet either of them (`transferAgentManager` in `server/isomux-office.ts`). When a folder may not stay, it takes the steps of a move, with no files.

It covers the step that `formal/os-users` takes as given (its A2): after a member gets their own OS user, no code of theirs runs as the office user.

## Run it

```
formal/host-change/check.sh          # every .cfg of this folder
formal/host-change/check.sh Move     # one of them
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `configs.py` writes the `.cfg` files: change a model there. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **Work.** The terminal (it stands also for each call that asks `assertMayStart`: a diff, a screenshot, a topic), the command of an ask, the engine, the run of a schedule, and apps. Each process has its host, the owner of its folder, and the manager at its start.
- **The program that outlives its process.** Each process can start one (`x &` in a shell, a tool of an engine). It ignores the first signal, goes on when its process ends, and ends only by force. It stays in the agent's work until then (`server/left-processes.ts`, `server/left-commands.ts`).
- **The engine that is replaced.** The replacement is built first, then the old session drains, then the replacement is installed (`replaceSession`). This can start in the first part of a hold.
- **The run of a schedule.** Its checks wait, then its process starts, then a follow-up can go into the ended run, also when the schedule is deleted.
- **A hold** ends the runs of the schedules first, then all other work. A move has its mark from its start. A switch gets its mark when the runs have ended: until then the member's agents and apps still start work.
- **A move**: the folders are judged, hold, the apps leave, copy out, copy in, the new manager is written, a wait for the new conversation, the apps and the schedule follow, the old copies go, release. Each part before the new manager can fail, and then all goes back.
- **A switch**: hold, the apps leave, the record, connect (on), copy, the new record, a wait for the new conversations (off), release. Each part before the new record can fail.
- **The folder rule of the office user** (`server/office-folder-rule.ts`): nothing that runs as the office user keeps a folder that another member's OS user, of now or of before, owns. A move, a manager change on the office's host, a switch-off, a revive and a follow-up into an ended run ask it. An agent or a schedule gets another folder. In a manager change the app stays with the old manager; at a switch-off it gets the office user's home and stays off.
- **An app that does not stop or start.** When one does not stop, all go back, that one too. One that does not start after a change keeps a note in its record, and starts at a later pass (`putBackMovedApps`). A stop that succeeds during a change keeps the app off.
- **A manager change on one host**: the agent is written first; what it made follows after a wait. It claims both managers until then, so no switch of theirs starts (`withNoMemberSwitch`), and the agent, so no other manager change of it starts (`withManagerChange`).
- **Meanwhile**: spawn, kill (also while a manager change on one host waits), revive, a start or a stop of an app, an app that gets another agent, a register with the wait of its folder check, an edit of a schedule's folder, and its delete.

The doors (`MAY_START`, `SESSION_MAY_START`, `HOST_STAYS`) are the conformance block: the test asks the server's own functions for each pair of phases.

## Rules

| Rule                      | Meaning                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `OnManagerHost`           | A process runs on the host of its agent's manager. A run runs on the host of its schedule's owner.                                |
| `AppOnOwnerHost`          | An app runs only on the host of its owner.                                                                                        |
| `QuietCopy`               | While the files of an agent are copied, nothing of it runs.                                                                       |
| `ReportFromOwnHost`       | No output of a command on another host reaches the agent.                                                                         |
| `NoForeignFolder`         | The office user runs nothing in a folder that the OS user of another member, of now or of before, owns.                           |
| `FilesFollow`             | After a change, the files are where the agent runs, and nowhere else.                                                             |
| `AppsComeBack`            | After a change, each app that should run runs on its owner's host, or has the note that starts it later. A stopped app stays off. |
| `NothingHeld`             | After a change, no mark and no hold is left.                                                                                      |
| `MovesEnd`, `SwitchesEnd` | Each change ends, also when a process does not end and new ones come.                                                             |

## The models

| Model                                 | What changes                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `Move`, `MoveApps`                    | One agent moves twice between the office and two members with their own OS users.                            |
| `Switch`, `SwitchSpawn`, `SwitchApps` | A member's OS user is switched on and off; an agent joins or leaves them.                                    |
| `MoveChild`, `SwitchChild`            | A move and a switch, with programs that outlive their process.                                               |
| `SwitchBack`                          | The same from a member who has an OS user: off, then on.                                                     |
| `Cross`, `CrossApps`                  | Moves and a switch-on at the same time.                                                                      |
| `CrossOff`, `CrossOffApps`            | A move between two members with their own OS users, a switch-off, and a manager change on the office's host. |
| `EndMove`, `EndSwitch`                | Each change ends.                                                                                            |
| `W_...`                               | A state that must be reached.                                                                                |
| `bug-...`                             | One check of the code taken out: the named rule must break.                                                  |

## Limits

- A kill gives up after 60 seconds. A process that goes on after that is found only by the manager at its start, so a later switch does not wait for it when the agent had changed its manager.
- A program of a terminal or a command that made its own session, and a program of an engine that cleared its environment, are not found, so the change does not end them. They had their rights before.
- Every folder of the model is one that the new host can enter.
- A folder that a person or an agent chooses by hand is not judged (`internal-docs/member-os-user-design.md`, 3.2), so the model chooses only the office's folders and those of the owner's own OS user. An edit of an app's or an agent's folder is not in the model, nor the resume of an old conversation, where the code asks the folder rule. An edit of a schedule's folder, also during a change, chooses between the same folders.
- Between an app's stop on the old host and its start on the new one, the code has no unit to stop: a person's stop fails, and the app comes back. The model lets that stop succeed.
- Not modelled: a switch-on whose last write of the record fails (the files moved, and the record still says that they move), `disable --keep-files`, a member who came with an office move or with a copy of an office, two members on one OS user, a server restart in the middle of a change, a run that goes on after a restart, the shared OpenCode servers, public apps and their sandbox, webhooks, and the removal of a member.
