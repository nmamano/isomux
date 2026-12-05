# The self-hosted update in TLA+

`Update.tla` is a model of the update of a git, system-kind install (a self-hosted VPS): `scripts/update.sh` and the target release's `deploy/install.sh` in its `ISOMUX_DEPS_ONLY` mode, with a failure, a kill, a stop signal or a reboot between any two steps, and the retries after. TLC checks that the office ends on the old release or the new one and never on a mix, that a failed start goes back to the old release, that the firewall and Caddy end as the update found them, that the final status tells what happened, and that a second update after a crash lands.

It found ten gaps (Findings). Each open one has a fix flag in the spec: the code as it is today breaks a named property, and the model with every fix on holds every property. A fixed finding has no flag: the spec models its fix as the code.

## Run it

```
formal/update/check.sh              # every check, about 5 minutes with 6 workers
formal/update/check.sh f3 f5        # some checks (a label in check.sh)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS`, `TLC_HEAP` and `TLC_DISK_MB` set the threads, the heap and the cap on TLC's state files; `TLC_KEEP=1` keeps every log. CI does not run it. `conformance.test.ts` runs in the normal test suite: it compares the spec's conformance block (the phases, the recovery arms of `on_error` and `repair_error`, the finalize order, the steps of `deps_only`, the firewall constants, and the trap and unit facts the environment rests on) with the scripts, and checks that each action's `\* code:` line names a function that exists.

## The grain

One step is one command that changes the disk, the service or a record: `git checkout`, `bun install`, the `ui/dist` publish, each `systemctl` call, each record write, each `ufw allow`, the outcome write. `git checkout` and `bun install` can stop half done (the checkout is then dirty to the next `git_validate`, which finishes or rolls it back when the journal is there; `node_modules` is half new). `scripts/publish-ui-dist.ts` renames the entry files last, so `ui/dist` turns new in one step.

- **The disk**: the checkout (old, new, half), its release tag, `node_modules`, `ui/dist`, `$BUN` and the Bun versions kept.
- **The office**: stopped, or running the world it loaded at its start (code, `node_modules`, Bun), and whether it answers `/readyz`. The server loads its code at start; lazy imports are out of the model. `ui/dist` is served live, so a new `ui/dist` under an old server is a mix.
- **The records** in `STATUS_DIR`: `installed-release`, `previous-release`, `deps-synced`, the installed updater copy, and `update-journal` (the old commit and Bun of an update in flight). `status.json` and `progress.json` are one value: the claim of the final message, or "running".
- **The installer**: the Caddy snapshot, the mask on a box whose claim it cannot verify (only when the sync runs apt: a package is missing or Caddy is below its pin), apt, the unmask, the restore, the firewall record backfill, one `ufw allow` per missing recorded rule, the unguarded steps after it (the browser, the sandbox, the user manager, the Caddyfile migration) as one step that can fail, and `outcome.json`. Its `converge_bun` is not modeled: `sync_bun` has already switched `$BUN`, so in today's updater it changes nothing.

Between any two steps:

- **A failure** (bounded): the step's ERR path: `report_failure` in the installer, then `on_error` (`fail_deps`, `fail_build`, `fail_ready` (also for the stop phase), or a plain die; `fail_deps` and `fail_build` roll back in full like `fail_ready` unless this run wrote the journal and the office runs) or `repair_error` (the tag goes back, then `on_error`'s deps arm, one more start, or a die). `finalize` runs with the ERR trap off: an unguarded failure there exits with no final status.
- **A stop signal**: `systemctl stop` of the unit, Ctrl-C, or a clean reboot. The unit is a oneshot with the default control-group kill, so the installer child gets TERM too and runs `report_failure`. `on_signal` runs the recovery a failure in the same phase runs; in a recovery the updater ignores the signal, and in finalize the run goes on. A child of a recovery that a second signal kills is a failure of that step.
- **A kill** (the OOM killer, systemd's kill after its stop timeout), alone or with a power loss. Nothing runs after it; the status stays "running", which the office reads as a failure once the process is gone.
- **A reboot** while no updater runs, after a stop signal. `isomux.service` starts from the disk (`Restart=always`, wanted by `multi-user.target`), and Caddy starts if it is enabled and not masked.

Then the same update runs again, up to three runs in all.

## Assumptions

- The old release reads state the new one wrote (`StateBackCompat`; `release-design.md`). The check `assume-back-compat` shows the rollback rests on it.
- The new release answers `/readyz` on a coherent world when it is good (`NewGood`); on an incoherent world it may or may not.
- The old release does not run on the new Bun (`OldRunsOnNewBun` is FALSE where the new release pins another Bun).

## What the model leaves out

Container and user-kind installs, `--allow-downgrade`, `isomux-rescue rollback`, a second target release, two updaters at once (the flock refuses the second), apt's own package state, the readiness poll's timing, the release banner, and an older installed updater: every run is today's `update.sh`. The ordering the room knows (an `update.sh` change lands on the second update, an `install.sh` change on the first) shows as the record of the installed updater: `Converges` asks that after a landed update it is the target's.

## Properties

"Quiet" is a state with no updater running. A box is "broken" after a kill or a failed recovery, until a run with no fault, kill or signal in it ends.

| Property                 | Claim                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoHalfState`            | Quiet, on a box that is not broken: the disk holds one release whole, and a running office runs that release.                                                                           |
| `OfficeUp`               | Quiet, on a box that is not broken: the office answers, or the status says it is down.                                                                                                  |
| `StateReadable`          | The running release reads the state root.                                                                                                                                               |
| `FailedStartRestoresOld` | A run in which the new release failed to start ends on the old release, or says the recovery failed.                                                                                    |
| `StatusTruthful`         | The final message's claim holds ("updated", "rolled the code back ... and it is running", "the service is still running", "already on X" ...).                                          |
| `FirewallOnlyRecorded`   | An update opens only rules it recorded and never turns ufw on.                                                                                                                          |
| `CaddyAsFound`           | A run on a box no kill touched leaves Caddy active and enabled as it found it, and not masked.                                                                                          |
| `RecordsCatchUp`         | A clean run that ends with the new release whole on the disk and running leaves `installed-release` and the installed updater naming it.                                                |
| `OutcomeNote`            | When the office runs the new release, `outcome.json` names each firewall rule a sync for it restored.                                                                                   |
| `Converges`              | A run with no fault, kill or signal lands: on the new release with every record, the firewall restored and Caddy as found; or, when the new release is bad, rolled back to the old one. |

## Checks

| Label                                      | Model                                                                                                                                                                                                                                                                                                                                                                                                                          | Expected                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `fixed-good`, `fixed-bad`, `fixed-claimed` | Every fix on; the new release good or bad; the office claimed or not.                                                                                                                                                                                                                                                                                                                                                          | Every property holds.          |
| `fixed-deep`, `fixed-deep-bad`             | As above, with four runs, two failures and two kills.                                                                                                                                                                                                                                                                                                                                                                          | Every property holds.          |
| `f3` ... `f10`                             | Every fix on but the finding's own.                                                                                                                                                                                                                                                                                                                                                                                            | Breaks the finding's property. |
| `assume-back-compat`                       | Every fix on, the old release cannot read new state.                                                                                                                                                                                                                                                                                                                                                                           | Breaks `StateReadable`.        |
| `w-*`                                      | Witnesses: an update, a rollback, a build restore, a repair, a second start, a restored rule in the note, a masked Caddy, and a landing after a signal, in today's code; a landing and a rollback after a kill, and a full rollback when a retry fails in the deps phase or the build, a sync that restores Caddy from an earlier sync's snapshot file, and a retry that keeps the note of a restored rule, with every fix on. | TLC reaches each.              |

## Findings

Each finding is a property today's code breaks, and the fix flag that makes it hold.

- **F3, the records stay behind for good** (`FixFinalizeOrder`; `f3`). `git_finalize` writes `deps-synced` first. A kill, a stop signal, or the failure of the updater refresh's `mktemp` after it, and every retry says "already on X; nothing to do", so `installed-release`, `previous-release` and the installed updater never catch up. And the repair arm writes `installed-release` but never refreshes the updater. Fix: `deps-synced` last; the repair arm refreshes the updater, which also catches up a refresh that failed. (`f3` keeps F6's fix on, so its retry writes `installed-release` and only the updater stays behind.)
- **F5, the repair arm says the office runs when it is down** (`FixRepairMessage`; `f5`). After a crash between the repair arm's stop and start, a failed dependency sync on the retry says "the service is still running" without looking.
- **F6, the already-on-target exit trusts the tag alone** (`FixNoopCheck`; `f6`). The repair arm writes the tag before the restart, and nothing but `repair_error` puts it back. After a kill between stop and start, the retry says "already on X; nothing to do" while the office is down, and it never writes a lagging record.
- **F10, a failure in finalize reports a landed update as failed** (`FixFinalizeGuard`; `f10`). `finalize` runs with the ERR trap off under `set -e`. The updater refresh's unguarded `mktemp` exits with no final status: the office runs the new release, and the update screen says it did not finish.

Fixed:

- **F1, a crash after the checkout forgets the old release.** The updater writes `update-journal` (the old commit and Bun) before its first change and removes it when the update lands or rolls back. A run that finds it takes the full path with its rollback, never the already-on-target arm.
- **F2, a stop signal leaves a mix or a down office.** `on_signal` only died: a stop after the Bun switch left the old office with the new `$BUN` for its next start; after the build, the old server served the new UI; between stop and start, the office stayed down. It now runs the phase's recovery, as `on_error` does (`repair_error` in the repair arm), ignores further stop signals while it recovers, and lets finalize finish. The update unit's `TimeoutStopSec` gives the recovery time before systemd's kill.
- **F9, a failed stop leaves the new UI under the old server.** The stop phase had no arm in `on_error`: a plain die after the build. It now runs `fail_ready`.
- **F8, the updater's own half checkout blocks every retry.** With the journal, a dirty checkout is the updater's own: the run removes the lock files a killed `git checkout` leaves, and checks out with `--force` and `git clean`.
- **F4, a stop signal or a crash in the dependency sync leaves Caddy masked.** On a box whose claim it cannot verify, `install_packages` masks Caddy around apt, and the installer trapped only ERR: after a TERM, a kill or a power loss every later sync kept Caddy down. The installer now traps TERM, INT and HUP and runs `report_failure`, and `deps_only` keeps its snapshot in `CADDY_SNAPSHOT_FILE` until the restore works, so the next sync after a kill restores from it. The restore unmasks a mask the snapshot did not find.
- **F7, the note of a restored firewall rule is lost.** `write_update_outcome` ran only at the end of the sync, with that sync's messages: a sync that stopped after a `ufw allow`, or a retry that found the rule in place, left no note. `outcome_note` now writes the note at once, and `outcome.json` keeps it for its target; a condition (`outcome_add`) is checked again by each sync.

## State counts

Distinct states and time with 3 workers on auntie-2, one `check.sh` run.

| Check            | Distinct states | Time       |
| ---------------- | --------------- | ---------- |
| `fixed-good`     | 756,555         | 16 s       |
| `fixed-bad`      | 858,470         | 15 s       |
| `fixed-claimed`  | 718,148         | 14 s       |
| `fixed-deep`     | 8,445,683       | 2 min 50 s |
| `fixed-deep-bad` | 8,261,071       | 2 min 48 s |

A finding or a witness stops at its first trace, so its count changes with the worker count.
