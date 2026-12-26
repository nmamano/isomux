# The computer use companion in TLA+

`Companion.tla` is a model of the computer use companion (`internal-docs/computer-use.md`) on one computer of one member: its starts and the lock, pairing, the per-app grants and their prompt and its card in the member's Inbox, Stop agent use and Unpair, `--unpair`, the self-update hand-over, the Windows watchdog and launchd on the Mac, and the office's side of the socket. TLC checks that an agent acts only on an app the member allowed, that Stop and Unpair win, that no grant outlives its pairing, and that two companions never run at once.

## Run it

```
formal/companion/check.sh               # the ablation and witness models, a few minutes
formal/companion/check.sh --all         # also the ten MCFixed models (about 1 hour with 6 workers; up to 20 GB of TLC state each)
formal/companion/check.sh MCNoFifo      # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

Each process runs its JavaScript between two awaits as one step: its own parts (the start, a call, the prompt, the menu, the socket, the update, the shutdown) take turns only at awaits. Other processes and the office move between any two file steps, and a crash can come at any line. A sync code path with a file step in it is split at that step, and only a crash or another process moves in between.

- **Files**: `companion.pid`, `companion.updating`, `companion.stopped` (a stop that could not remove `companion.pid`), `office.json` (the credential), `grants.json` (the "Always allow" apps), the installed binary (old or new), the Run entry or LaunchAgent plist.
- **A companion** (`main.ts`, `shutdown.ts`): `takeLock` (`lock.ts`) as its file steps, the pairing dialog, the install, `ensureDriver` and the driver start, the grant store (`grants.ts`: "Allow until restart" in memory, "Always allow" in memory and in `grants.json`), the connection (`office.ts`: hello, ready or paired, refused, unpair and its 5 s timer, the drain), one call at a time (`core.ts`: decide, the prompt shared per app, the 30 s wait, the act), the menu picks (also those the closing icon still delivers), the shutdown as its awaits (the unpair wait, the driver stop, the tray close, `killAll`, `uninstall` as its file steps, the lock, the message box) and a second shutdown that joins it, and the update (`update.ts`) as its awaits.
- **Starts**: a sign-in (the Run entry's watchdog, or launchd's RunAtLoad), a double-click (Windows: a new watchdog; Mac: the program outside launchd), the watchdog's restart after a non-zero exit (`supervise.ts`), Windows' scheduled task (`TaskCheck`: a `--restart` start that goes on only on a paired computer whose `companion.pid` names a dead pid with no fresh hand-over naming it), launchd's KeepAlive, the update's `Start-Process` (a new watchdog) or the Mac restart script.
- **Deaths**: a companion's crash, and on Windows a death of the watchdog with its child (`KillTree`: libuv's kill-on-close job; neither logs), both counted in `MaxCrashes`. `KillTreeOn` turns `KillTree` off in the update models. With the update, a crash and the scheduled task together, TLC passed 79 million states with no end in sight, so `MCFixedUpdWin` keeps the crash and `MCFixedUpdTask` the task.
- **The prompt card** (task 1557fc23): a call that shows a prompt, or joins one whose card expired, opens a card (a new id, `MaxCards` in all) and sends `prompt` on a socket the office let in; the office keeps a card per socket while it is open with a valid credential; the member's tap (`MaxTaps`) goes as `promptAnswer` on that card's socket and the office takes no second one; the companion takes it once, only for the live id of a prompt still shown (`HandleFrame`), and the prompt settles once (`PromptThen`, which sends `promptClosed`); a card expires at any time (`CardExpire`, untimed) and the companion sends open cards again on a let-in socket (`CardResend`). `MaxCards = 0` turns the card off: the models without it are as before.
- **Failed file steps** (task 047761b1): each process may have `MaxFails` removals that fail after every retry, with the file neither removed nor emptied (`removeOrEmpty` in `files.ts`): `office.json` in the shutdown, the refused path and `--unpair`, `companion.pid`, and the Run entry or plist. The stop goes on: `companion.stopped` names the process, so the scheduled task's check takes the dead pid for a stop (`Marked`, `TaskCheckStopped`), and an Unpair whose credential stayed says that the computer is still paired (`SaysPaired`), unless the office forgot it. `MaxFails = 0` turns them off: the models without them are as before.
- **The member**: Stop agent use and Unpair in the menu of a visible icon, the prompt's answers, the card's answers, the pairing key, `--unpair`, a new pairing key, Unpair in Integrations.
- **The office** (`computer-service.ts`, `computer-store.ts`, `device-pairing.ts`, and `computer-prompts.ts` for the cards): one pairing code (single use, a new one voids the old, it can expire), the credentials, the re-pair that replaces entries with no live socket, the newest socket of a credential wins, the unpair frame (revoke, `unpaired`, close), the refused frame, and an agent that sends one call at a time to an open socket of a valid credential.

## The models

No single model with every fix on and every step finishes (one passed 110 million states, still growing), so the fixed check is ten bounded models that each finish; a combination none of them holds (an update together with `--unpair`, or with a revoke, or a failed file step with an update, a crash, a call or a card) is not checked.

Every finding is fixed, and each fix is the model of the code. A new finding gets a toggle (`FALSE` the code as it is, `TRUE` the fix) and a model that turns it off, until the code fixes it.

| Model                | What it is                                                                                                                        | Expected                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `MCFixedCore`        | Windows, every fix on: calls, prompts, a crash, a revoke, a second start, a new key; no update, no `--unpair`.                    | Every property holds.        |
| `MCFixedCoreMac`     | As `MCFixedCore`, on the Mac, with no second start (with one, TLC passed 20 GB of state).                                         | Every property holds.        |
| `MCFixedUpdWin`      | Windows, every fix on: one sign-in, the update hand-over, two calls, a crash; no second start, new key, revoke or scheduled task. | Every property holds.        |
| `MCFixedUpdTask`     | As `MCFixedUpdWin` with the scheduled task and no crash: a check during or after the hand-over.                                   | Every property holds.        |
| `MCFixedUpdMac`      | As `MCFixedUpdWin`, on the Mac.                                                                                                   | Every property holds.        |
| `MCFixedCli`         | Windows, every fix on, with `--unpair`; no update.                                                                                | Every property holds.        |
| `MCFixedCard`        | Windows, every fix on, one app: two calls, two cards, two taps, expiries and re-sends, a revoke; no crash.                        | Every property holds.        |
| `MCFixedCardCrash`   | As `MCFixedCard` with a crash and the watchdog's restart, one card and one tap, and no revoke.                                    | Every property holds.        |
| `MCFixedFail`        | Windows, every fix on, with `--unpair`, the scheduled task and two failed file steps per process; no call, crash or update.       | Every property holds.        |
| `MCFixedFailMac`     | As `MCFixedFail`, on the Mac.                                                                                                     | Every property holds.        |
| `MCFailUncaught`     | A failed file step ends the process with a non-zero exit.                                                                         | Breaks `StopWins`.           |
| `MCFailUncaughtMac`  | As `MCFailUncaught`, on the Mac.                                                                                                  | Breaks `StopWins`.           |
| `MCFailUnmarked`     | Exit 0, but no `companion.stopped`.                                                                                               | Breaks `StopWins`.           |
| `MCFailSaysUnpaired` | The member never reads that the credential stayed.                                                                                | Breaks `UnpairTold`.         |
| `MCFailAskedOnly`    | The member reads it only when the shutdown asked the office.                                                                      | Breaks `UnpairTold`.         |
| `MCFailAnsweredOnly` | The member reads it also after the office refused the credential.                                                                 | Breaks `UnpairTold`.         |
| `MCCardAnyId`        | The card without its id check: the companion takes an answer for any id of the app.                                               | Breaks `CardOwn`.            |
| `MCCardNoExpiry`     | The card without its expiry: the companion takes an answer for an expired card of the prompt.                                     | Breaks `CardShortLife`.      |
| `MCCrashAfterStop`   | Every fix on, without A5.                                                                                                         | Breaks `StopWinsStrict`.     |
| `MCNoFifo`           | Every fix on, without A4.                                                                                                         | Breaks `AlwaysEndsAtUnpair`. |
| `MCClickAnyTime`     | Every fix on, without A3.                                                                                                         | Breaks `StopWins`.           |
| `MCAnyStart`         | Every fix on, without A8 (the `.cfg` replaces `StartUnderWay`).                                                                   | Breaks `StopWins`.           |

`check.sh` fails when a model does not break the invariant it is expected to break, so a change that hides a modeled case fails there until the spec changes with the code.

The witness models show that the states the properties speak about are reachable: an update that ends with the new version running, a Stop during an update that takes the `stopped()` branch, a re-pair that replaces an entry, an act after the member allowed the app at the prompt, an act after the member allowed it on the card (`W_CardAct`), a watchdog restart, a start by the scheduled task, a scheduled check that starts nothing since `companion.stopped` names the dead pid (`W_StopKept`), an Unpair that says the computer is still paired (`W_SaysPaired`), a launchd restart, the refused path, a `--unpair` run, and an Unpair that completes.

Deadlock checking is on. The `Done` step stutters only when no process runs and the member's bounded steps are used up, so a companion that can get stuck is a deadlock.

## What it proves

| Property             | Claim                                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GrantedOnly`        | Every act is on an app the member allowed: at this process's prompt, or with "Always allow" since their last unpair request. A call the office sent before that request is in flight and exempt.                                                                                                 |
| `StopWins`           | After a Stop, Unpair or `--unpair` that a companion handled, no call admitted after it acts; after a click on a visible icon, no other companion connects with a credential until the member starts one; an Unpair is never lost: it ends with the credential kept only when its removal failed. |
| `AlwaysEndsAtUnpair` | With no credential saved and no unpair under way, `grants.json` holds only "Always allow" choices made after the last unpair request: no grant outlives its pairing.                                                                                                                             |
| `OneCompanion`       | At most one companion holds the lock (took it, has not exited or removed it).                                                                                                                                                                                                                    |
| `PairingRules`       | The office lets no revoked credential in, and a re-pair replaces only entries with no live socket.                                                                                                                                                                                               |
| `UnpairTold`         | An Unpair or `--unpair` that leaves a credential the office still accepts tells the member that the computer is still paired, and never says so after the office refused it.                                                                                                                     |
| `CardOwn`            | An allow comes from the member's answer to that very prompt, at the computer or on one of its cards, never from an answer to an earlier prompt of the app.                                                                                                                                       |
| `CardShortLife`      | No answer is taken on a card after it expired.                                                                                                                                                                                                                                                   |

Where each property counts from: `StopWins` and `GrantedOnly` count from the request a companion handled (the menu pick it read, the `--unpair` run, the revoke in Integrations); a call admitted before it may finish, as with Stop today. The click part of `StopWins` counts from the click itself, since an update can drop a pick it never read. `AlwaysEndsAtUnpair` counts from the end of the unpair (the process that handles it exits), because `grants.json` holds the grants until the clear; a process that dies first ends it too, which was F5's case.

"Allow until restart" lives in one process's memory, and every start builds an empty one, so no such grant outlives a restart or an update; `GrantedOnly` checks that a session grant came from the same process's prompt.

## Findings

No finding is open. Task 7b0d01f9 fixed F1, F4, F6, F7 and F8 in the code, task f8c94ff3 fixed F2, and task 006ca4f1 fixed F3 and F5; their models are gone and each fix is now the model of the code.

- **F3, an "Always allow" answer came back after Unpair.** `uninstall()` cleared `grants.json` through a new `GrantStore`, so the running companion's store kept its "Always allow" apps in memory, and `allowAlways` writes all of them. A prompt answered as the icon closed wrote them all back after the clear. Now the first `shutdown()` call closes the store before any await, the refused hook's `clear()` closes it too, and a closed store takes no grant; the running companion's `uninstall` clears its own store (`PromptThen`, `SdU2`).
- **F5, a crash in Unpair handed the old grants to the next pairing.** `uninstall()` removed `office.json` and then cleared `grants.json`, and so did the refused path: a crash between the two left an unpaired companion with the old grants. Now both clear the grants first (`forgetPairing` in `shutdown.ts`; `SdTray`, `HandleFrame` and `Cli2`). A start with no credential also clears `grants.json` before it pairs, for a clear that failed and for a computer an older build left that way; the model has failed removals but no failed clear of `grants.json`, so it does not hold that step.
- **F2, two companions at once.** `takeLock` read `companion.pid` and wrote its own pid in a later step, so two starts at the same moment could both run. It now takes an OS file lock on `companion.lock` (flock; `LockFileEx` on Windows) in one step, and the OS frees it when the holder dies, so no lock of a dead process is left to break (`LkX`).
- **F1, a Stop or Unpair during an update's hand-over was lost.** The update now closes the icon after the driver stop and before its `stopped()` check, and `tray.close()` hands every Stop or Unpair the helper printed to the companion before it resolves (`UpdDriverStopped`, `UpdTrayClosed`).
- **F4, Unpair still took calls while it waited for the office.** A call that arrives during the wait is answered `companion_unpairing` and not run (`HandleFrame`).
- **F6, `--unpair` left a running companion running.** It takes the lock first and refuses while a companion runs (`Cli1`).
- **F7, an Unpair after a Stop was lost.** A second shutdown joins the one under way: its unpair is read after the icon closes, so also a pick the closing icon delivers counts (`Shutdown`, `SdDrv`, `SdTray`). The refused path joins the same way.
- **F9, a file that could not be removed undid a Stop or an Unpair** (task 047761b1). An error in a file step of the shutdown ended the process with exit 1, so the watchdog or launchd started the companion again after the member's Stop. With exit 0 but `companion.pid` kept, the scheduled task did the same. An Unpair that could not delete `office.json` said nothing of it, and the companion connected again at its next start. Now each step's error is logged and the next step runs, `companion.stopped` marks the stop, and the member reads that the computer is still paired. `FailBugs` holds the code before the fix, one part each (`MCFail*`).
- **F8, a shutdown during the first driver download left a connection running.** The start checks after each await that no shutdown began (`Ensure`).

## State counts

Distinct states and wall time on task d6bc1f48's `Companion.tla` (sha256 `18e3fb50`), one `check.sh` run and the Windows fixed models, with 8 workers on a desktop box. `MCFixedCoreMac` and `MCFixedUpdMac` come from task f8c94ff3's run (6 workers): what tasks 006ca4f1 and d6bc1f48 changed since does not run on the Mac (the F3 and F5 fixes were already on there; `TaskCheck` and `KillTree` are Windows only). The `MCFail*` and `MCFixedFail*` models and the `Fail` witnesses come from task 047761b1's `Companion.tla` (sha256 `6f9d7a01`), with 1 worker each. A red model and a witness stop at the first trace, so their counts are the states TLC read until then and change with the worker count; the fixed models finish, with every state read.

| Model                    | Distinct states | Time      | Note                    |
| ------------------------ | --------------- | --------- | ----------------------- |
| `MCFixedCore`            | 34,310,665      | 05min 59s | full run                |
| `MCFixedCoreMac`         | 107,109,982     | 22min 23s | full run, task f8c94ff3 |
| `MCFixedUpdWin`          | 22,654,814      | 05min 17s | full run                |
| `MCFixedUpdTask`         | 980,556         | 16s       | full run                |
| `MCFixedUpdMac`          | 15,009,032      | 05min 01s | full run, task f8c94ff3 |
| `MCFixedCli`             | 50,775,624      | 13min 25s | full run                |
| `MCFixedCard`            | 6,585,668       | 01min 35s | full run, task 1557fc23 |
| `MCFixedCardCrash`       | 14,491,738      | 02min 57s | full run, task 1557fc23 |
| `MCFixedFail`            | 675,637         | 01min 16s | full run                |
| `MCFixedFailMac`         | 5,808,629       | 09min 10s | full run                |
| `MCCardAnyId`            | 952,224         | 03min 33s | stops at the first red  |
| `MCCardNoExpiry`         | 61,710          | 15s       | stops at the first red  |
| `MCFailUncaught`         | 5,005           | 09s       | stops at the first red  |
| `MCFailUncaughtMac`      | 29,143          | 17s       | stops at the first red  |
| `MCFailUnmarked`         | 52,794          | 28s       | stops at the first red  |
| `MCFailSaysUnpaired`     | 192             | 05s       | stops at the first red  |
| `MCFailAskedOnly`        | 192             | 03s       | stops at the first red  |
| `MCFailAnsweredOnly`     | 36,888          | 16s       | stops at the first red  |
| `W_CardAct (Card)`       | 94,575          | 19s       | stops when reached      |
| `MCCrashAfterStop`       | 7,244           | 01s       | stops at the first red  |
| `MCNoFifo`               | 7,942,683       | 07min 09s | stops at the first red  |
| `MCClickAnyTime`         | 111,317         | 02s       | stops at the first red  |
| `MCAnyStart`             | 256,433         | 03s       | stops at the first red  |
| `W_Updated (Win)`        | 644,456         | 06s       | stops when reached      |
| `W_StopInUpdate (Win)`   | 639,286         | 06s       | stops when reached      |
| `W_Replaced (Win)`       | 1,996,922       | 17s       | stops when reached      |
| `W_PromptAct (Win)`      | 169,786         | 02s       | stops when reached      |
| `W_WdRestart (Win)`      | 415             | 00s       | stops when reached      |
| `W_TaskRestart (Win)`    | 1,355           | 00s       | stops when reached      |
| `W_Refused (Win)`        | 17,626          | 01s       | stops when reached      |
| `W_CliUnpair (Win)`      | 136             | 00s       | stops when reached      |
| `W_UnpairDone (Win)`     | 33,526          | 01s       | stops when reached      |
| `W_Updated (Mac)`        | 178,124         | 02s       | stops when reached      |
| `W_LaunchdRestart (Mac)` | 188             | 00s       | stops when reached      |
| `W_SaysPaired (Fail)`    | 4,532           | 07s       | stops when reached      |
| `W_StopKept (Fail)`      | 2,872           | 05s       | stops when reached      |

## Assumptions

- **A1.** Untimed: the 5 s unpair timer, the 30 s prompt wait, the 30 s hand-over wait, `HANDOVER_STALE_MS`, the pairing code's 5 minutes and the 45 s silence are free steps at any time.
- **A2.** One agent sends one call at a time, and the office sends a call only to an open socket of a valid credential.
- **A3.** A menu pick is read only at an await (the helper's line is an I/O event). `MCClickAnyTime` lets a pick run inside a sync code path: one inside the refused hook ends the companion with its credential kept.
- **A4.** The socket keeps the order of frames both ways. `MCNoFifo` drops it: a call read before `paired` writes a grant while the computer has no credential.
- **A5.** A crash after the member's request is excused in `StopWins` (the watchdog, the scheduled task and KeepAlive restart a crashed companion by design). In `GrantedOnly` it excuses only the "Always allow" choices that an Unpair meant to clear when the companion that took it crashed first (the companion comes back still paired with them), until an Unpair completes. `MCCrashAfterStop` checks `StopWinsStrict`, which has no excuse.
- **A6.** A hand-over file reads as fresh or stale at any time (`HANDOVER_STALE_MS` is untimed).
- **A7.** `launchctl kickstart` of a job that runs starts nothing and succeeds (unchecked). The watchdog restarts the binary `process.execPath` names after the update's rename, old or new (unchecked): the model picks either.
- **A8.** The member clicks Stop or Unpair, or runs `--unpair`, when no other start is under way; only the clicked companion's own update races a click. A start the member made before the click (also its watchdog's restart after that start crashed before taking the lock) may still come up after a Stop: that is the member's own start, not a lost Stop. `MCAnyStart` drops A8 and shows that case.
- **A9.** An await in the model may resume later than it does in Bun: a model step stands for any resumption, so traces may be longer than the real window. Each finding's window above is the real one.
- **A10.** `tray.close()` handles every pick the helper printed. In the code it waits at most 500 ms for the helper's output after the helper exits (a process the helper started can keep the pipe open), so a pick held back longer is lost.
- **A11.** The update has no failure after it leaves the office. In the code a failed driver stop is logged and the update goes on, and a hand-over file it cannot write starts nothing; either way the companion exits (`update.ts`).
- **A12.** `DriverUp` is one await for `ready.start()` and the Mac permission check. The code checks for a shutdown after each of them (`main.ts` `goOn`). A fatal error that joins a shutdown adds nothing; the model has no fatal path after the start.
- **A13.** The scheduled task's check reads `companion.pid`, `companion.updating` and `office.json` as one step; in the code they are three reads. A check that reads a lock taken just after starts a watchdog whose child stops at `takeLock`: the same steps as a start by hand while a companion runs. The child of a sign-in or task start stops with no message, a start by hand with "already running": one step in the model (`LkFail`). The task lives and goes with the Run entry.
- **A14.** When `companion.pid` can be neither removed nor emptied, the write of `companion.stopped` succeeds. In the code a failed write is logged, and the scheduled task then starts the companion again.

## What it leaves out

Window identity and handle reuse (the accepted race), the driver's internals, the scroll check, the several inputs of one scroll (each one checks the grant again), the checks of a popup, a moved page and a raise, and the one agent at a time (they only refuse a call), screenshots, the key rules, the office's agent access rule (`mayUseExtension`), protocol changes (`outdated`), the Mac Terminal hand-over, sign-out, timing values, a second computer, and other members. The pause of company sign-in (`formal/company-sign-in`): the office closes the socket, or answers a hello with a plain close, and the code and the credential stay good, so the companion connects again after it.
