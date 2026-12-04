# The computer use companion in TLA+

`Companion.tla` is a model of the computer use companion (`internal-docs/computer-use.md`) on one computer of one member: its starts and the lock, pairing, the per-app grants and their prompt, Stop agent use and Unpair, `--unpair`, the self-update hand-over, the Windows watchdog and launchd on the Mac, and the office's side of the socket. TLC checks that an agent acts only on an app the member allowed, that Stop and Unpair win, that no grant outlives its pairing, and that two companions never run at once.

## Run it

```
formal/companion/check.sh               # the finding, ablation and witness models, a few minutes
formal/companion/check.sh --all         # also the five MCFixed models (about 1 hour with 6 workers; up to 20 GB of TLC state each)
formal/companion/check.sh MCF2          # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

Each process runs its JavaScript between two awaits as one step: its own parts (the start, a call, the prompt, the menu, the socket, the update, the shutdown) take turns only at awaits. Other processes and the office move between any two file steps, and a crash can come at any line. A sync code path with a file step in it is split at that step, and only a crash or another process moves in between.

- **Files**: `companion.pid`, `companion.updating`, `office.json` (the credential), `grants.json` (the "Always allow" apps), the installed binary (old or new), the Run entry or LaunchAgent plist.
- **A companion** (`main.ts`, `shutdown.ts`): `takeLock` (`lock.ts`) as its file steps, the pairing dialog, the install, `ensureDriver` and the driver start, the grant store (`grants.ts`: "Allow until restart" in memory, "Always allow" in memory and in `grants.json`), the connection (`office.ts`: hello, ready or paired, refused, unpair and its 5 s timer, the drain), one call at a time (`core.ts`: decide, the prompt shared per app, the 30 s wait, the act), the menu picks (also those the closing icon still delivers), the shutdown as its awaits (the unpair wait, the driver stop, the tray close, `killAll`, `uninstall` as its file steps, the lock, the message box) and a second shutdown that joins it, and the update (`update.ts`) as its awaits.
- **Starts**: a sign-in (the Run entry's watchdog, or launchd's RunAtLoad), a double-click (Windows: a new watchdog; Mac: the program outside launchd), the watchdog's restart after a non-zero exit (`supervise.ts`), launchd's KeepAlive, the update's `Start-Process` (a new watchdog) or the Mac restart script.
- **The member**: Stop agent use and Unpair in the menu of a visible icon, the prompt's answers, the pairing key, `--unpair`, a new pairing key, Unpair in Integrations.
- **The office** (`computer-service.ts`, `computer-store.ts`, `device-pairing.ts`): one pairing code (single use, a new one voids the old, it can expire), the credentials, the re-pair that replaces entries with no live socket, the newest socket of a credential wins, the unpair frame (revoke, `unpaired`, close), the refused frame, and an agent that sends one call at a time to an open socket of a valid credential.

## The models

No single model with every fix on and every step finishes (one passed 110 million states, still growing), so the fixed check is five bounded models that each finish; a combination none of them holds (an update together with `--unpair`, or with a revoke) is not checked.

Each open finding has a toggle: `FALSE` is the code as it is, `TRUE` a fix. A finding model turns one toggle off and the others on, so each red has one cause. A fixed finding has no toggle: its fix is the model of the code.

| Model              | What it is                                                                                                        | Expected                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `MCFixedCore`      | Windows, every fix on: calls, prompts, a crash, a revoke, a second start, a new key; no update, no `--unpair`.    | Every property holds.        |
| `MCFixedCoreMac`   | As `MCFixedCore`, on the Mac, with no second start (with one, TLC passed 20 GB of state).                         | Every property holds.        |
| `MCFixedUpdWin`    | Windows, every fix on: one sign-in, the update hand-over, two calls, a crash; no second start, new key or revoke. | Every property holds.        |
| `MCFixedUpdMac`    | As `MCFixedUpdWin`, on the Mac.                                                                                   | Every property holds.        |
| `MCFixedCli`       | Windows, every fix on, with `--unpair`; no update.                                                                | Every property holds.        |
| `MCF2`             | F2 as the code is.                                                                                                | Breaks `OneCompanion`.       |
| `MCF3`             | F3 as the code is.                                                                                                | Breaks `AlwaysEndsAtUnpair`. |
| `MCF5`             | F5 as the code is.                                                                                                | Breaks `AlwaysEndsAtUnpair`. |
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

Every open finding below is a red TLC trace in its model, and each window was read against the real handler order (file:line at the time of writing).

- **F2, two companions at once.** `takeLock` reads `companion.pid` (`lock.ts:79`) and writes its own pid (`lock.ts:82`) as two steps, with no exclusive create. Two starts that both read before either writes both run: a sign-in's start and a double-click at the same moment, or (Windows) the old watchdog's restart after a crash in the hand-over and the new watchdog, which both wait on the same hand-over pid. The two then take the office socket from each other, and Stop on one icon leaves the other one acting. The window is the time between the read and the write in each process, so it is rare. Fix modeled: an atomic lock.
- **F3, an "Always allow" answer comes back after Unpair.** `uninstall()` clears `grants.json` through a new `GrantStore` (`main.ts:175`), so the running companion's store keeps its "Always allow" apps in memory, and `allowAlways` writes all of them (`grants.ts:249`). A prompt answered as the icon closes (the prompt's exit and the tray helper's exit read in the same turn, so `killAll` finds the prompt already ended) writes them all back after the clear. The refused path clears the companion's own store (`main.ts:531`), but an answer read after it, followed by a crash before `uninstall`, does the same. Narrow. Fix modeled: a companion that stops or was refused writes no grant, and `uninstall` clears its own store.
- **F5, a crash in Unpair hands the old grants to the next pairing.** `uninstall()` removes `office.json` (`main.ts:174`) and then clears `grants.json`; the refused path does the same (`main.ts:530`). A crash between the two leaves an unpaired companion with the old grants; the restart asks for a pairing key, and the new pairing reads them. Fix modeled: clear the grants first.

### Fixed

Task 7b0d01f9 fixed these in the code; their models are gone and each fix is now the model of the code.

- **F1, a Stop or Unpair during an update's hand-over was lost.** The update now closes the icon after the driver stop and before its `stopped()` check, and `tray.close()` hands every Stop or Unpair the helper printed to the companion before it resolves (`UpdDriverStopped`, `UpdTrayClosed`).
- **F4, Unpair still took calls while it waited for the office.** A call that arrives during the wait is answered `companion_unpairing` and not run (`HandleFrame`).
- **F6, `--unpair` left a running companion running.** It takes the lock first and refuses while a companion runs (`Cli1`).
- **F7, an Unpair after a Stop was lost.** A second shutdown joins the one under way: its unpair is read after the icon closes, so also a pick the closing icon delivers counts (`Shutdown`, `SdDrv`, `SdTray`). The refused path joins the same way.
- **F8, a shutdown during the first driver download left a connection running.** The start checks after each await that no shutdown began (`Ensure`).

## State counts

Distinct states and wall time on `c371dfc8`'s `Companion.tla` (sha256 `5614238a`), one `check.sh --all` run with 6 workers on Nil's desktop (task 7b0d01f9). A red model and a witness stop at the first trace, so their counts are the states TLC read until then; the fixed models finish, with every state read.

| Model                    | Distinct states | Time      | Note                   |
| ------------------------ | --------------- | --------- | ---------------------- |
| `MCFixedCore`            | 32,263,423      | 08min 40s | full run               |
| `MCFixedCoreMac`         | 107,109,982     | 31min 29s | full run               |
| `MCFixedUpdWin`          | 22,654,814      | 06min 38s | full run               |
| `MCFixedUpdMac`          | 15,009,032      | 03min 57s | full run               |
| `MCFixedCli`             | 28,762,009      | 07min 44s | full run               |
| `MCF2`                   | 1,079           | 00s       | stops at the first red |
| `MCF3`                   | 127,618         | 03s       | stops at the first red |
| `MCF5`                   | 890             | 00s       | stops at the first red |
| `MCCrashAfterStop`       | 4,050           | 01s       | stops at the first red |
| `MCNoFifo`               | 5,546,251       | 01min 02s | stops at the first red |
| `MCClickAnyTime`         | 51,849          | 01s       | stops at the first red |
| `MCAnyStart`             | 152,117         | 03s       | stops at the first red |
| `W_Updated (Win)`        | 271,732         | 04s       | stops when reached     |
| `W_StopInUpdate (Win)`   | 255,199         | 04s       | stops when reached     |
| `W_Replaced (Win)`       | 855,737         | 11s       | stops when reached     |
| `W_PromptAct (Win)`      | 69,316          | 02s       | stops when reached     |
| `W_WdRestart (Win)`      | 256             | 00s       | stops when reached     |
| `W_Refused (Win)`        | 8,024           | 01s       | stops when reached     |
| `W_CliUnpair (Win)`      | 100             | 00s       | stops when reached     |
| `W_UnpairDone (Win)`     | 15,749          | 01s       | stops when reached     |
| `W_Updated (Mac)`        | 154,575         | 03s       | stops when reached     |
| `W_LaunchdRestart (Mac)` | 144             | 00s       | stops when reached     |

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
- **A10.** `tray.close()` handles every pick the helper printed. In the code it waits at most 500 ms for the helper's output after the helper exits (a process the helper started can keep the pipe open), so a pick held back longer is lost.
- **A11.** The update has no failure after it leaves the office. In the code a failed driver stop is logged and the update goes on, and a hand-over file it cannot write starts nothing; either way the companion exits (`update.ts`).
- **A12.** `DriverUp` is one await for `ready.start()` and the Mac permission check. The code checks for a shutdown after each of them (`main.ts` `goOn`). A fatal error that joins a shutdown adds nothing; the model has no fatal path after the start.

## What it leaves out

Window identity and handle reuse (the accepted race), the driver's internals, the scroll check, screenshots, the key rules, the office's agent access rule (`mayUseExtension`), protocol changes (`outdated`), the Mac Terminal hand-over, sign-out, timing values, a second computer, and other members.
