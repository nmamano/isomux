# The sudo request and root copy models in TLA+

`SudoRequests.tla` is a model of a sudo request: an agent asks to run one command as root, the office owner the request names reads the command on the ask card and types the box account's password, and the server runs the command once and tells the agent the result. TLC checks that a root command runs only after that owner's Run with the password, that it is the text the card showed, that one request runs at most once, that a closed request never runs, that a restart never runs a command again, and that the agent hears how its command ended.

`RootCopies.tla` is a model of the root copies of this office: Isomux Main's sudo request that installs main's `isomux-member-user`, `isomux-member-runner@.service` and `isomux-rescue` (the isomux-main skill, "Root copies"). TLC checks that root installs only the bytes whose hash the card shows, that those are main's bytes, and that a stop never leaves a partial copy.

## Run it

```
formal/sudo/check.sh             # every model, witness, mutant and gap
formal/sudo/check.sh SudoBase    # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. The whole run takes about 2 minutes with 4 workers. CI does not run it.

## What the sudo model holds

- **Durable:** the asks store (each request: open or closed, its agent, its member, its command) and `sudo-runs.json`, each row with the boot that wrote it. A Run sends only the request id; the server reads the command from the store.
- **In memory:** the busy set (one run per agent), the refusal count per request, whether `recover` ran since the boot, and the runs in flight with their stage: sudo checks the password (`auth`), the command runs but the server has not read the start marker (`live`), the server read it (`rowed`; with bug `rowAfterStart`, the row is written here), the ask is closed (`run`).
- **The root side:** a command starts when sudo takes the password, before the server knows. A stop kills it with the unit's control group, unless `RootOutlivesStop`.
- **The browsers:** each member's cards, as of their last read of the asks. A card can be stale.
- **Who acts:** one agent, two office owners `o` and `p` (a request names one of them), and a member `x` who is no owner but knows the box password. Two command texts, two request ids, four Run clicks, one stop.

| Action               | Copies                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Open`               | `open` in server/sudo-requests.ts (a fresh id, one office owner)                                                                                                                                   |
| `Withdraw`           | the agent's delete of its ask (handlers/asks.ts): 409 `run_in_progress` while busy or while a row holds the request                                                                                |
| `Edit`               | only with bug `editable`: an edit of a sudo ask answers 409 `sudo_request`                                                                                                                         |
| `RemoveAgent`        | `asks.removeAgent` on agent_removed (office-event-fanout.ts), through `whenAnswered`: once sudo answered the agent's Run, and after a boot once `recover` ran when a row of the agent is left      |
| `Refresh`            | the browser's read of the asks (`askVisibleTo`)                                                                                                                                                    |
| `Run`                | `run` up to the first await: `answerable`, the password, the busy set, no row of the request, `busy.add`, the row                                                                                  |
| `Decline`            | `decline`: 409 while busy or while a row holds the request                                                                                                                                         |
| `Auth`               | `startSudo` (sudo-runner.ts): the command starts, or sudo refuses and the count goes up                                                                                                            |
| `RowAdd`, `AskClose` | `run` after `startSudo` answers `started`: the server reads the start marker, then `asks.remove` (outcome ran)                                                                                     |
| `RootEnd`, `Finish`  | the command's end, then `finish`: the row goes, the agent hears the end                                                                                                                            |
| `Stop`               | a restart: memory lost, the root command killed (KillMode=control-group)                                                                                                                           |
| `Boot`               | the listen: the routes answer before `recover` runs                                                                                                                                                |
| `Recover`            | `recover` (runBackgroundBoot): for each row a stop left (read when `createSudoRequests` is built), the ask closes as ran when still open, the agent hears that the result is unknown, the row goes |
| `OrphanAuth`         | with `RootOutlivesStop`: a sudo that had the password when the server stopped starts the command (or refuses) later, unseen by the server                                                          |

The routes `sudoRequests.run` and `sudoRequests.decline` admit browser sessions only (`user:admin` in server/routes/table.ts), so no agent answers: the model lets an agent answer only with bug `agentAnswers`.

### Configs

| Model            | What differs                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `SudoBase`       | the code; a stop may land anywhere (SIGKILL, power loss)                                   |
| `SudoGraceful`   | a stop lands only between awaits (a restart's SIGTERM)                                     |
| `SudoNoPassword` | sudo takes any password (the manager has an own OS user, and the office's sudo needs none) |
| `SudoOutlives`   | the root command outlives a stop (an office not run by systemd)                            |
| `SudoWide`       | no password needed and a root command that outlives a stop                                 |

## What the root copy model holds

Main writes each file into `/tmp/isomux-root-files/` with `git show`, takes a sha256 and opens the request. Root runs, per file, joined with `&&`: `cp` the staged file to a `mktemp` file, `sha256sum -c` that copy against the hash in the command, `install` it, `rm` it. The staging folder is writable by the office's account, so any agent can rewrite a staged file at any time. A hash means nothing to a person, so the member approves any card. A stop kills the command at any step.

GNU `install` writes the destination in place: on auntie-2 (coreutils 9.4, checked 2026-12-05), an `install` killed during the copy left the destination truncated, same inode, mode 0600. The model has `install` as two steps, the truncate and the write.

| Model         | What differs                                                                     |
| ------------- | -------------------------------------------------------------------------------- |
| `CopiesBase`  | the skill as written: the hash of the staged file, `install` in place            |
| `CopiesFixed` | the fix: the hash of `git show`'s output, `install` into a sibling, then `mv -f` |

## What it proves

| Property             | Claim                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `RootOnlyApproved`   | Every root command follows a Run by the member the request names, an office owner, with the box password (where sudo asks for one). |
| `NoAgentRoot`        | Every root command follows a member's Run: no agent starts one.                                                                     |
| `RunsShownText`      | The command that runs is the text on the card the member approved.                                                                  |
| `AtMostOnce`         | A request starts its command at most once.                                                                                          |
| `NoRunAfterClose`    | A request closed by a withdraw, a decline, a lockout or the agent's removal never starts.                                           |
| `LockoutBound`       | sudo refuses at most `SUDO_WRONG_PASSWORD_MAX` wrong passwords per request.                                                         |
| `RestartNoRerun`     | No re-run: every start comes from a member's Run, and one Run starts its command at most once.                                      |
| `StartTold`          | An agent whose command started hears how it ended, or that the result is unknown.                                                   |
| `UnknownOnlyCut`     | The agent hears that a result is unknown only for a run a stop cut, never for a run still in flight.                                |
| `InstalledHashShown` | Root installs only bytes whose hash the approved card shows.                                                                        |
| `InstalledIsMain`    | Root installs only main's bytes, never bytes an agent wrote.                                                                        |
| `NoHalfCopy`         | When the command ends or dies, every root copy is whole.                                                                            |

## Findings

Each is a known gap of today's code (`KnownGaps`). A task on the board covers two of them. `check.sh` runs each gap with its name taken out, once per property it excuses, and the run must find the violation: when a fix lands and the gap is still declared, the check fails until the name is removed.

| Gap          | Property          | Path                                                                                                                                                                    | Task       |
| ------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `halfCopy`   | `NoHalfCopy`      | `install` writes the root copy in place; a stop during the copy leaves it truncated.                                                                                    | `34ca4ed8` |
| `stagedHash` | `InstalledIsMain` | The skill takes the sha256 of the staged file. An agent that rewrites it before Main hashes it gets its bytes installed as root, with a card that looks like any other. | `34ca4ed8` |

Task `5cb34bef` fixed two more. The start window: the command starts when sudo takes the password, and the row and the ask's close came only after the server read the start marker; a stop in between left the ask open after the boot with no row, so the agent heard nothing and the owner could run the same card again. The row is now written before sudo is spawned, holds its request until `recover`, and `recover` closes the ask (mutants `rowAfterStart`, `runWhileRowed`, `declineWhileRowed`, `withdrawWhileRowed`). The agent's removal: it closed the request as agent_removed while the owner's Run waited for sudo, and the command still ran. The removal now waits for sudo's answer, and after a boot for `recover` (mutant `removeNoWait`). `recover` handles only the rows a stop left, read before the listen (mutant `recoverAll`).

One gap has no task: `refusalsReset` (`LockoutBound`). The refusal count lives in memory, so after a restart a request takes `SUDO_WRONG_PASSWORD_MAX` more wrong passwords. PAM's own limits on the box account still apply.

The root side of the copies is sound: it checks its private copy, so a rewrite after Main took the hash fails the check (witness `W_SwapCaught`).

## Teeth

Each mutant puts a defect back (`Bugs`). `check.sh` runs it and the named property must fail.

| Mutant               | Defect                                                                                                    | Fails                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `editable`           | an agent can edit an open sudo request: a card read before the edit runs the new text                     | `RunsShownText`                              |
| `idReuse`            | a request id comes back (a counter that restarts): a stale card runs another command                      | `RunsShownText`                              |
| `anyMember`          | `answerable` lets any member answer, not only the owner the request names                                 | `RootOnlyApproved`                           |
| `otherOwner`         | `askVisibleTo` admits any office owner, not only the one the request names (`askMemberIds(...).includes`) | `RootOnlyApproved`                           |
| `agentAnswers`       | the run route admits an agent's token; where sudo needs no password, it runs alone                        | `NoAgentRoot`                                |
| `noBusy`             | `run` checks the busy set apart from `busy.add` (an await between): two Runs of one card both start       | `AtMostOnce`                                 |
| `withdrawWhileBusy`  | the agent's withdraw does not wait for a run that holds the request                                       | `NoRunAfterClose`                            |
| `declineWhileBusy`   | the owner's decline does not wait for a run that holds the request                                        | `NoRunAfterClose`                            |
| `lockoutOpen`        | the last refused password leaves the request open                                                         | `NoRunAfterClose`                            |
| `recoverReruns`      | `recover` starts each row's command again                                                                 | `RestartNoRerun`                             |
| `rowAfterStart`      | the row only after the server read the start marker, and `recover` closes no ask                          | `AtMostOnce`, `StartTold`, `NoRunAfterClose` |
| `runWhileRowed`      | `run` does not check for a row of the request: a Run between the boot and `recover` runs it again         | `AtMostOnce`                                 |
| `declineWhileRowed`  | `decline` does not check for a row: where sudo outlives a stop, the declined request starts               | `NoRunAfterClose`                            |
| `withdrawWhileRowed` | the agent's withdraw does not check for a row: the same, for a withdrawn request                          | `NoRunAfterClose`                            |
| `removeNoWait`       | the removal of the agent does not wait for sudo's answer or for `recover`                                 | `NoRunAfterClose`                            |
| `recoverAll`         | `recover` handles every row, also a run started after the boot                                            | `UnknownOnlyCut`                             |
| `checkStaged`        | the check and the install read the staged file, not root's private copy                                   | `InstalledHashShown`                         |
| `installStaged`      | the check reads the private copy, the install the staged file                                             | `InstalledHashShown`                         |
| `hashAtRun`          | the command hashes the staged file when it runs, not the hash Main took                                   | `InstalledIsMain`                            |

`noBusy`, `withdrawWhileBusy` and `declineWhileBusy` also take the row check out, since it holds a request too. `check.sh` prints TLC's "Invariant ... is violated" line for each.

## Witnesses

Each witness is a step that must be reachable; `check.sh` checks it as an invariant TLC must find violated: a start, a finish, a lockout, a withdraw, a decline, an agent's removal, a refused password, a run told after a restart, a run after a restart, a restart after a finished run, a stale card on a closed request, a start without a password, a start where root outlives a stop, a start by a sudo that outlived the stop, the copies installed, a rewrite caught by the check, and a stop in the middle of the copies.

## Left out

- What the command does once root runs it. The card shows the working folder as text; root enters it when the command starts, so a folder an agent swaps for a link changes what a relative path means.
- The password's way from the browser to sudo, and the browser's session (the sign-in and secret-proxy models).
- An agent that drives an owner's browser tab the owner offered it, where Chrome could fill a saved password (the browser-grants model). The run routes admit only a member's browser session (`user:admin`, which no API or agent token holds).
- The owner's Run on the Members page and the member OS user action ask: the server builds their command, and a second Run after a failed or cut run is a retry by design. A restart during that run leaves a half-made OS user, a gap Nil ruled out of scope (task 89181947).
- The open-request bound (`SUDO_REQUESTS_OPEN_MAX`, a sanity bound), the reason text, and the probe that refuses a request where sudo is missing or needs no password.
- A mix of old and new root copies after a stop between two files: the copies the request has not reached stay as they were.
