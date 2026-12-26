# The tab grant model in TLA+

`BrowserGrants.tla` is a model of the Chrome extension's control protocol: pairing credentials, connections and their generations, tab offers, tabs that agents open, agent clients and their commands, release, resume after a connection loss, popups, Chrome's debugger detach and the debugger recovery, and two offices paired in one Chrome profile. TLC checks who may drive which tab, that a released grant runs nothing more, that no code of one grant or connection touches another grant's debugger attachment, and that popups never end the root grant. `AccessSetting.tla` is a second, small model: how a change of the member's Agents setting takes force when its save can fail.

## Run it

```
formal/browser-grants/check.sh               # every model, witness and finding
formal/browser-grants/check.sh MCAuth        # one model or finding (a .cfg name)
formal/browser-grants/check.sh MCPopups3 MCFull   # the desktop-only models
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_JOBS` runs that many TLC processes at once, each with `TLC_WORKERS` threads and `TLC_HEAP`. `TLC_NOSYM=1` runs without the symmetry of assignment ids. The logs of failed runs, and all logs of a run that is stopped (Ctrl-C, or TERM from `timeout`), stay in `~/.cache/isomux-tla/logs`. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## How the model copies the code

Both sides are single-threaded JavaScript, so one action is one run of a handler up to its next await, and each await is a point where any other action can run. Each action has a `copies:` line that names the function it copies and says which await ends it. A connection instance `k` is one WebSocket: the office's `ExtensionConnection` and the extension's `Connection`. Its number stands for its generation. Messages on a socket arrive in order; a close drops what is still in flight.

The conformance block at the top of the spec copies constants of the code: the grant phase moves (every `enter()` call in the bridge), the scope kinds, the extension's tab phases, the release causes, which release causes close a tab an agent opened, and the access modes. `conformance.test.ts` compares each with the code.

## What the model holds

- **World:** members, agents and their managers, which member reaches which agent (rooms), agents that exist, paired credentials per browser, and the member's Agents setting in the popup (My agents, members they pick, All agents; Open their own tabs). The Apply of an ask changes the same setting from the office (`requestAccess`, `setAccessFromOffice`), only while it is the one the card showed: the same step, `SetAccess`. `SetAccess` is one change of the setting in force; how a change and its save become one or two such steps is `AccessSetting.tla`.
- **Chrome:** tabs and popups, per tab the grant whose attach holds its debugger, and `onDetach` events (a closed page, or a page whose target swapped: a PDF, an external protocol).
- **Office:** per connection, its grants (`creating`, `offered`, `attached`, `recovering`, `released`), the last setting the extension sent, and pending commands. Agent clients attach (`assign`), send commands (`dispatch`), and close, retire or lose their agent's access (`cutActor`). A dispatch can wait on one command and then send another (`command()`).
- **Extension:** per connection, its tabs (`offering`, `on`, `revoking`) with an attach in flight, their popups (set up, then `on`) and leaf, a debugger recovery, its resume list, and the detaches that a close leaves running. `holder()` keeps a tab to one office.
- **Steps:** pair, unpair one browser or all, room and agent changes, the setting, connect and reconnect, loss on either side, Disconnect, offers and resumed offers, an agent's open, attach, offered, commands and their answers, the office's detach, the member's Off and Close tab, release, revalidation, expiry and a resume past its deadline, popups opened from the leaf, page close and target swap, `recoverDebugger` on both sides with both `BROWSER_REATTACH_MS` timers.

### Chrome assumptions

| Assumption                                                                                                                                                                                                         | Source                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chrome.debugger.attach` to a tab this extension already attached fails.                                                                                                                                           | Chrome docs (`debugger.attach`); the code reads the "already attached" error (`attachFailure`).                                                                                                                                                                                                            |
| `detach({tabId})` and `sendCommand({tabId})` act on whatever attachment the extension holds on that tab now, whichever office or connection made it, and Chrome fires no `onDetach` for an extension's own detach. | Checked live on Chrome 151.0.7922.137 (2026-12-03, task 72ec1c07) with a scratch extension: after a detach and a new attach, a stale `sendCommand({tabId})` ran on the new attachment, a stale `detach({tabId})` ended it with no `onDetach`, and the next command failed with "Debugger is not attached". |
| `onDetach` gives `target_closed` for a closed tab and for a page target swap (a PDF, an external protocol).                                                                                                        | Chrome docs; the PDF case is internal-docs/browser-extension.md (task 2d5e9bc6).                                                                                                                                                                                                                           |

A finding that rests on an unchecked row gets a live repro before it is filed.

### Bounds

A run is finite without a depth bound: assignment ids are used once, connections and pairings are bounded, command ids are recycled, and each socket carries at most `MaxQueue` messages (`QueueBound`). `Budget` bounds the world changes and client churn in a run (unpair, room and setting changes, loss, Off, client close and retire); the protocol's own steps are free. Assignment ids are symmetric.

## Properties

- `DriveAuthorized`: the office sends an agent's command only while the world lets that agent drive the grant: the credential is still paired, the agent exists and the member reaches it, and the setting admits it (for a tab an agent opened: that agent, with Open their own tabs on). The setting is read as the office last received it: a command names no agent, so the extension cannot check one, and a change in flight takes effect when the office reads it.
- `NoForeignAttachment`: no command, detach or late cleanup of one grant meets another grant's debugger attachment.
- `NoSendAfterRelease`: a command in flight names a grant that was live when the office sent it; the office sends the detach after it. A command that the office sent before its release, and that the extension runs before it reads the release, is allowed: the extension runs a command only while its tab is `on`.
- `NoStaleGeneration`: the extension runs commands only on its current connection of the browser.
- `NoBlockWhilePaired`: the extension stops until a new pairing only when its credential is no longer paired.
- `PopupCloseKeepsRoot`: in a run where only popups open, close or swap (a `popupsOnly` model), every grant that turned ON stays ON at the extension and live at the office.

The `popupsOnly` runs (`MCPopups` and `MCPopups3`) hold popups that open, close and swap, the timers, and agent clients with their commands. They leave out Off and Close tab, the agent's close, a close or swap of the root tab, the setting, room reach and agent deletion, unpair and pair, loss and Disconnect, expiry, and tabs that agents open. A client's close and retire stay in: neither ends a grant. Revalidation stays in too, but nothing in these runs changes who may drive.

## The setting and its save

`AccessSetting.tla` holds one browser and one office: the setting in the worker's memory, on disk (`chrome.storage.local`), in `chrome.storage.session` and as the office has it, and a tab that an agent opened. A change can narrow one part (whose agents, or Open their own tabs) and widen the other. Saves end in the order they were issued, and each one works or fails. Changes overlap, the connection drops, Chrome restarts the worker in the middle of a save (which then still lands or fails), and Chrome itself restarts, which clears session storage. An extension reload or update is the same step.

- `OfficeAgrees`: a connected office has the setting in force at every step, and no opened tab outlives Open their own tabs. `OfficeAgreesAtRest` asks it only when no save runs.
- `NarrowHolds`: within one Chrome session, the setting in force never allows more than the last one asked for, whether or not its save works.
- `NoUnsavedWide`: neither the setting in force nor the one the office has allows a part that the disk does not have.
- `SavedHolds`: after a change that worked, that setting is saved and in force, also after a restart.
- `NoFalseOk`: an ask's Apply gets an ok only for a setting that is saved and in force.

It assumes that a write to session storage works (it is in memory; the code ignores its failure). A saved wide setting comes back after a Chrome restart when the save of a narrower one failed; the popup says so.

### Mutants of AccessSetting

`check.sh` puts each defect back with `Bugs`, and TLC must break the property.

| Defect             | What it does                                                          | Breaks                               |
| ------------------ | --------------------------------------------------------------------- | ------------------------------------ |
| `applyAfterSave`   | The office and the tabs hear of a change only after a save that works | `OfficeAgreesAtRest`, `OfficeAgrees` |
| `noSession`        | No copy in session storage                                            | `NarrowHolds`                        |
| `sessionOnFailure` | The session copy is written only after a failed save                  | `NarrowHolds`                        |
| `noOvertaken`      | A save applies its setting although a later change started            | `NarrowHolds`                        |
| `wideFirst`        | A wider part applies before its save                                  | `NoUnsavedWide`                      |
| `sessionStays`     | The session copy stays after a save that works                        | `SavedHolds`                         |
| `okOnFailure`      | A failed save answers ok                                              | `NoFalseOk`                          |
| `overtakenOk`      | A change that a later one overtook answers ok                         | `NoFalseOk`                          |

## The models

Every model runs with every fix on (see Findings). Each model has witnesses: steps that TLC must reach, so that no part of the model is dead. All `MC*` models have `MaxSeq = 2`, `MaxQueue = 3`, `MaxCred = 2`.

| Model        | Steps                                                 | Bounds                                  | Budget | States                     | Without symmetry |
| ------------ | ----------------------------------------------------- | --------------------------------------- | ------ | -------------------------- | ---------------- |
| `MCAuth`     | the setting, agent clients, the agent's close, expiry | 1 browser, 1 connection, 1 id           | 3      | 69,542                     | 69,542           |
| `MCReach`    | room reach, agent deletion, agent clients             | 1 browser, 1 connection, 1 id           | 3      | 10,858                     | 10,858           |
| `MCOpen`     | tabs agents open, the setting, Off and Close tab      | 1 browser, 1 connection, 2 ids          | 2      | 399,868                    | 799,570          |
| `MCGen`      | loss, reconnect, resume, Disconnect, expiry           | 1 browser, 3 connections, 2 ids         | 3      | 1,368,215                  | 2,734,350        |
| `MCRevoke`   | unpair one or all, pair again, loss                   | 2 browsers of one member, 3 connections | 2      | 451,862                    | 451,862          |
| `MCPopups`   | popups only: open, close, PDF swap, timers            | 2 popups                                | 3      | 119,746                    | 119,746          |
| `MCRecovery` | root and popup recovery, closes, timers, Off          | 1 popup                                 | 3      | 160,815                    | 160,815          |
| `MCOffices`  | one Chrome profile in two offices, loss, Off          | 2 offices, 3 connections, 2 ids         | 2      | 250,487                    | 496,599          |
| `SetSave`    | the setting and its save (`AccessSetting.tla`)        | 3 changes, 2 restarts, 1 loss           | -      | 711,015                    | 711,015          |
| `MCPopups3`  | as `MCPopups`, a popup set up while another recovers  | 3 popups                                | 4      | 2,146,102                  | desktop only     |
| `MCFull`     | every step family at once                             | 2 connections, 2 ids, 1 popup           | 4      | did not finish (see below) | desktop only     |

The default run (every model, witness and finding) took 561 s on an 8-CPU test box with `TLC_JOBS=2 TLC_WORKERS=2`, next to other TLC runs (load about 20). Without symmetry (`TLC_NOSYM=1`) every model gives the same verdict and reaches the same witnesses; the states are in the last column.

`MCFull` did not finish in 4 hours on the desktop (6 workers): it found more than 344 million distinct states, to depth 25, with 94 million still in the queue, and broke no invariant. The other models check each step family to the end.

## Findings

Each finding has a `MCFinding*.cfg` with its fix off; `check.sh` passes when TLC breaks exactly the invariant it names. A fix flag in `Fixes` models the proposed code fix; the task that fixes the code makes the fix unconditional and deletes the finding's .cfg.

No finding is open.

## Not in the model

CDP payloads, the office gate and office pages, the refusal of Chrome Web Store pages, dialogs, frames, draw leases (screencasts), share, mute, files and reload, the scans for password fields, the metadata check of the extension, the Playwright session's queue and fences (a fence only holds commands back), legacy scopes (`agent`, `all`, `office` from extensions before 0.6.0), and timing values. Expiry is one step with no clock: a grant's deadline can pass at any time. A popup chain is at most 3 popups deep (the code allows 8).
