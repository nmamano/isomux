# The computer use companion in TLA+

`Companion.tla` is a model of the computer use companion (`internal-docs/computer-use.md`) on one computer of one member: its starts and the lock, pairing, the per-app grants and their prompt, Stop agent use and Unpair, `--unpair`, the self-update hand-over, the Windows watchdog and launchd on the Mac, and the office's side of the socket. TLC checks that an agent acts only on an app the member allowed, that Stop and Unpair win, that no grant outlives its pairing, and that two companions never run at once.

## Run it

```
formal/companion/check.sh               # the finding, ablation and witness models, about 20 minutes
formal/companion/check.sh --all         # also the five MCFixed models (about 2.5 hours with 4-6 workers; up to 20 GB of TLC state each)
formal/companion/check.sh MCF2          # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

Each process runs its JavaScript between two awaits as one step: its own parts (the start, a call, the prompt, the menu, the socket, the update, the shutdown) take turns only at awaits. Other processes and the office move between any two file steps, and a crash can come at any line. A sync code path with a file step in it is split at that step, and only a crash or another process moves in between.

- **Files**: `companion.pid`, `companion.updating`, `office.json` (the credential), `grants.json` (the "Always allow" apps), the installed binary (old or new), the Run entry or LaunchAgent plist.
- **A companion** (`main.ts`): `takeLock` (`lock.ts`) as its file steps, the pairing dialog, the install, `ensureDriver` and the driver start, the grant store (`grants.ts`: "Allow until restart" in memory, "Always allow" in memory and in `grants.json`), the connection (`office.ts`: hello, ready or paired, refused, unpair and its 5 s timer, the drain), one call at a time (`core.ts`: decide, the prompt shared per app, the 30 s wait, the act), the menu picks, the shutdown as its awaits (the unpair wait, the driver stop, the tray close, `killAll`, `uninstall` as its file steps, the lock, the message box), and the update (`update.ts`) as its awaits.
- **Starts**: a sign-in (the Run entry's watchdog, or launchd's RunAtLoad), a double-click (Windows: a new watchdog; Mac: the program outside launchd), the watchdog's restart after a non-zero exit (`supervise.ts`), launchd's KeepAlive, the update's `Start-Process` (a new watchdog) or the Mac restart script.
- **The member**: Stop agent use and Unpair in the menu of a visible icon, the prompt's answers, the pairing key, `--unpair`, a new pairing key, Unpair in Integrations.
- **The office** (`computer-service.ts`, `computer-store.ts`, `device-pairing.ts`): one pairing code (single use, a new one voids the old, it can expire), the credentials, the re-pair that replaces entries with no live socket, the newest socket of a credential wins, the unpair frame (revoke, `unpaired`, close), the refused frame, and an agent that sends one call at a time to an open socket of a valid credential.

## The models

No single model with every fix on and every step finishes (one passed 110 million states, still growing), so the fixed check is five bounded models that each finish; a combination none of them holds (an update together with `--unpair`, or with a revoke) is not checked.

Each finding has a toggle: `FALSE` is the code as it is, `TRUE` a fix. A finding model turns one toggle off and the others on, so each red has one cause.

| Model              | What it is                                                                                                        | Expected                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `MCFixedCore`      | Windows, every fix on: calls, prompts, a crash, a revoke, a second start, a new key; no update, no `--unpair`.    | Every property holds.        |
| `MCFixedCoreMac`   | As `MCFixedCore`, on the Mac, with no second start (with one, TLC passed 20 GB of state).                         | Every property holds.        |
| `MCFixedUpdWin`    | Windows, every fix on: one sign-in, the update hand-over, two calls, a crash; no second start, new key or revoke. | Every property holds.        |
| `MCFixedUpdMac`    | As `MCFixedUpdWin`, on the Mac.                                                                                   | Every property holds.        |
| `MCFixedCli`       | Windows, every fix on, with `--unpair`; no update.                                                                | Every property holds.        |
| `MCF1`, `MCF1Mac`  | F1 as the code is (Windows, Mac).                                                                                 | Breaks `StopWins`.           |
| `MCF2`             | F2 as the code is.                                                                                                | Breaks `OneCompanion`.       |
| `MCF3`             | F3 as the code is.                                                                                                | Breaks `AlwaysEndsAtUnpair`. |
| `MCF4`             | F4 as the code is.                                                                                                | Breaks `StopWins`.           |
| `MCF5`             | F5 as the code is.                                                                                                | Breaks `AlwaysEndsAtUnpair`. |
| `MCF6`             | F6 as the code is.                                                                                                | Breaks `StopWins`.           |
| `MCF7`             | F7 as the code is.                                                                                                | Breaks `StopWins`.           |
| `MCF8`             | F8 as the code is.                                                                                                | Breaks `StopWins`.           |
| `MCCrashAfterStop` | Every fix on, without A5.                                                                                         | Breaks `StopWinsStrict`.     |
| `MCNoFifo`         | Every fix on, without A4.                                                                                         | Breaks `AlwaysEndsAtUnpair`. |
| `MCClickAnyTime`   | Every fix on, without A3.                                                                                         | Breaks `StopWins`.           |
| `MCAnyStart`       | Every fix on, without A8 (the `.cfg` replaces `StartUnderWay`).                                                   | Breaks `StopWins`.           |

`check.sh` fails when a model does not break the invariant it is expected to break. When the code fixes a finding, its model passes, `check.sh` fails, and the spec must change with the code: the toggle's fixed branch becomes the model of the code.

The witness models show that the states the properties speak about are reachable: an update that ends with the new version running, a Stop during an update that takes the `stopped()` branch, a re-pair that replaces an entry, an act after the member allowed the app at the prompt, a watchdog restart, a launchd restart, the refused path, a `--unpair` run, and an Unpair that completes.

Deadlock checking is on. The `Done` step stutters only when no process runs and the member's bounded steps are used up, so a companion that can get stuck is a deadlock.

## What it proves

| Property             | Claim                                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GrantedOnly`        | Every act is on an app the member allowed: at this process's prompt, or with "Always allow" since their last unpair request. A call the office sent before that request is in flight and exempt.                                                        |
| `StopWins`           | After a Stop, Unpair or `--unpair` that a companion handled, no call admitted after it acts; after a click on a visible icon, no other companion connects with a credential until the member starts one; an Unpair never ends with the credential kept. |
| `AlwaysEndsAtUnpair` | With no credential saved and no unpair under way, `grants.json` holds only "Always allow" choices made after the last unpair request: no grant outlives its pairing.                                                                                    |
| `OneCompanion`       | At most one companion holds the lock (took it, has not exited or removed it).                                                                                                                                                                           |
| `PairingRules`       | The office lets no revoked credential in, and a re-pair replaces only entries with no live socket.                                                                                                                                                      |

Where each property counts from: `StopWins` and `GrantedOnly` count from the request a companion handled (the menu pick it read, the `--unpair` run, the revoke in Integrations); a call admitted before it may finish, as with Stop today. The click part of `StopWins` counts from the click itself, since an update can drop a pick it never read. `AlwaysEndsAtUnpair` counts from the end of the unpair (the process that handles it exits), because `grants.json` holds the grants until the clear; a process that dies first ends it too, which is F5's case.

"Allow until restart" lives in one process's memory, and every start builds an empty one, so no such grant outlives a restart or an update; `GrantedOnly` checks that a session grant came from the same process's prompt.

## Findings

Every finding below is a red TLC trace in its model, and each window was read against the real handler order (file:line at the time of writing).

- **F1, a Stop or Unpair during an update's hand-over is lost.** The update checks `stopped()` (`update.ts:323`), writes `companion.updating`, starts the new version and calls `exit()`, which starts `shutdown({keepLock})` (`main.ts:568`). A pick that the companion reads after that gets the same shutdown promise (`stopping ??=`, `main.ts:367`) and is dropped, and the new version starts. On Windows the start is `Bun.spawnSync` of PowerShell `Start-Process` (`main.ts:564`), which blocks the event loop for the whole PowerShell start: a pick made then is read after `exit()`. On both platforms the icon stays until the shutdown's `tray.close()`, a few milliseconds later on Windows, after the Mac driver stop on the Mac. Fix modeled: close the icon before the `stopped()` check and read every pick the helper printed.
- **F2, two companions at once.** `takeLock` reads `companion.pid` (`lock.ts:79`) and writes its own pid (`lock.ts:82`) as two steps, with no exclusive create. Two starts that both read before either writes both run: a sign-in's start and a double-click at the same moment, or (Windows) the old watchdog's restart after a crash in the hand-over and the new watchdog, which both wait on the same hand-over pid. The two then take the office socket from each other, and Stop on one icon leaves the other one acting. The window is the time between the read and the write in each process, so it is rare. Fix modeled: an atomic lock.
- **F3, an "Always allow" answer comes back after Unpair.** `uninstall()` clears `grants.json` through a new `GrantStore` (`main.ts:170`), so the running companion's store keeps its "Always allow" apps in memory, and `allowAlways` writes all of them (`grants.ts:249`). A prompt answered as the icon closes (the prompt's exit and the tray helper's exit read in the same turn, so `killAll` finds the prompt already ended) writes them all back after the clear. The refused path clears the companion's own store (`main.ts:524`), but an answer read after it, followed by a crash before `uninstall`, does the same. Narrow. Fix modeled: a companion that stops or was refused writes no grant, and `uninstall` clears its own store.
- **F4, Unpair still takes calls while it waits.** Unpair sends the unpair frame and waits up to 5 s for the answer (`office.ts:336`). `onCall` refuses new calls only while an update drains (`office.ts:167`), so a call the office sent before it read the unpair frame runs, and acts on the app. Stop closes the socket first and has no such window. Fix modeled: no call while an unpair waits.
- **F5, a crash in Unpair hands the old grants to the next pairing.** `uninstall()` removes `office.json` (`main.ts:169`) and then clears `grants.json`; the refused path does the same (`main.ts:523`). A crash between the two leaves an unpaired companion with the old grants; the restart asks for a pairing key, and the new pairing reads them. Fix modeled: clear the grants first.
- **F6, `--unpair` leaves a running companion running.** `--unpair` (`main.ts:294`) takes no lock, tells no office and stops no companion (on the Mac it stops the driver daemon, which the running companion's supervisor can start again), then says the computer is unpaired. The running companion keeps its credential, its connection and its grants in memory, and acts on the next call. Fix modeled: `--unpair` takes the lock and refuses while a companion runs.
- **F7, Unpair after Stop is lost.** A Stop starts the shutdown; an Unpair picked before the icon goes gets the same promise, so the computer stays paired with its grants. Fix modeled: an Unpair joins a shutdown under way (the uninstall comes after the icon closes).
- **F8, an Unpair during the first driver download leaves a connection running behind its message box.** `live.driver` is set only after `ensureDriver` returns (`main.ts:437`, `main.ts:439`); the first run downloads the driver there. A shutdown in that time stops no driver and closes no connection (there is none yet), and goes on to close the icon. The start then goes on: it starts the driver, reads `grants.json` and connects, and agents can act until the process exits. After an Unpair with no office to tell, or any other shutdown with a message (the icon that cannot start), that is when the member closes the message box (`main.ts:382`). After a Stop, the shutdown exits right after `tray.close()`, so the start can connect only in that short window. The model's trace connects during `tray.close()` (A9: an over-approximation of the window). Fix modeled: the start ends when a shutdown began. Checked and dropped: a shutdown after `live.driver` is set stops the start in flight (`driver-daemon.ts` sets `stopped` at once).

## State counts

Distinct states and wall time on `ab101d79`'s `Companion.tla` (sha256 `c65c91af`). A red model and a witness stop at the first trace, so their counts are the states TLC read until then. The quick set ran with 4 workers on the office box; the fixed models finish, with every state read.

| Model                    | Distinct states | Time      | Note                   |
| ------------------------ | --------------- | --------- | ---------------------- |
| `MCFixedCore`            | 30,816,309      | 59min 21s | full run, 4 workers    |
| `MCFixedCoreMac`         | 101,712,311     | 37min 57s | full run, 6 workers    |
| `MCFixedUpdWin`          | 20,299,436      | 12min 23s | full run, 6 workers    |
| `MCFixedUpdMac`          | 13,461,482      | 09min 06s | full run, 6 workers    |
| `MCFixedCli`             | 28,181,559      | 11min 43s | full run, 6 workers    |
| `MCF1`                   | 15,770          | 07s       | stops at the first red |
| `MCF1Mac`                | 16,514          | 07s       | stops at the first red |
| `MCF2`                   | 946             | 03s       | stops at the first red |
| `MCF3`                   | 107,273         | 18s       | stops at the first red |
| `MCF4`                   | 3,164           | 04s       | stops at the first red |
| `MCF5`                   | 758             | 03s       | stops at the first red |
| `MCF6`                   | 1,795           | 03s       | stops at the first red |
| `MCF7`                   | 934             | 03s       | stops at the first red |
| `MCF8`                   | 466             | 03s       | stops at the first red |
| `MCCrashAfterStop`       | 3,455           | 05s       | stops at the first red |
| `MCNoFifo`               | 5,332,598       | 12min 29s | stops at the first red |
| `MCClickAnyTime`         | 41,712          | 12s       | stops at the first red |
| `MCAnyStart`             | 141,936         | 15s       | stops at the first red |
| `W_Updated (Win)`        | 221,944         | 33s       | stops when reached     |
| `W_StopInUpdate (Win)`   | 218,856         | 33s       | stops when reached     |
| `W_Replaced (Win)`       | 797,282         | 01min 48s | stops when reached     |
| `W_PromptAct (Win)`      | 56,118          | 15s       | stops when reached     |
| `W_WdRestart (Win)`      | 209             | 03s       | stops when reached     |
| `W_Refused (Win)`        | 8,524           | 07s       | stops when reached     |
| `W_CliUnpair (Win)`      | 65              | 02s       | stops when reached     |
| `W_UnpairDone (Win)`     | 14,985          | 09s       | stops when reached     |
| `W_Updated (Mac)`        | 139,526         | 25s       | stops when reached     |
| `W_LaunchdRestart (Mac)` | 132             | 03s       | stops when reached     |

## Assumptions

- **A1.** Untimed: the 5 s unpair timer, the 30 s prompt wait, the 30 s hand-over wait, `HANDOVER_STALE_MS`, the pairing code's 5 minutes and the 45 s silence are free steps at any time.
- **A2.** One agent sends one call at a time, and the office sends a call only to an open socket of a valid credential.
- **A3.** A menu pick is read only at an await (the helper's line is an I/O event). `MCClickAnyTime` lets a pick run inside a sync code path: one inside the refused hook ends the companion with its credential kept.
- **A4.** The socket keeps the order of frames both ways. `MCNoFifo` drops it: a call read before `paired` writes a grant while the computer has no credential.
- **A5.** A crash after the member's request is excused in `StopWins` (the watchdog and KeepAlive restart a crashed companion by design). In `GrantedOnly` it excuses only the "Always allow" choices that an Unpair meant to clear when the companion that took it crashed first (the companion comes back still paired with them), until an Unpair completes. `MCCrashAfterStop` checks `StopWinsStrict`, which has no excuse.
- **A6.** A hand-over file reads as fresh or stale at any time (`HANDOVER_STALE_MS` is untimed).
- **A7.** `launchctl kickstart` of a job that runs starts nothing and succeeds (unchecked). The watchdog restarts the binary `process.execPath` names after the update's rename, old or new (unchecked): the model picks either.
- **A8.** The member clicks Stop or Unpair, or runs `--unpair`, when no other start is under way; only the clicked companion's own update races a click. A start the member made before the click (also its watchdog's restart after that start crashed before taking the lock) may still come up after a Stop: that is the member's own start, not a lost Stop. `MCAnyStart` drops A8 and shows that case.
- **A9.** An await in the model may resume later than it does in Bun: a model step stands for any resumption, so traces may be longer than the real window. Each finding's window above is the real one.

## What it leaves out

Window identity and handle reuse (the accepted race), the driver's internals, the scroll check, screenshots, the key rules, the office's agent access rule (`mayUseExtension`), protocol changes (`outdated`), the Mac Terminal hand-over, sign-out, timing values, a second computer, and other members.
