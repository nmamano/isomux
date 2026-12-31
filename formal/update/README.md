# The self-hosted update in TLA+

`Update.tla` is a model of the update of a git, system-kind install (a self-hosted VPS): `scripts/update.sh` and the target release's `deploy/install.sh` in its `ISOMUX_DEPS_ONLY` mode, with a failure, a kill, a stop signal or a reboot between any two steps, and the retries after. TLC checks that the office ends on the old release or the new one and never on a mix, that a failed start goes back to the old release, that the firewall and Caddy end as the update found them, that the final status tells what happened, and that a second update after a crash lands.

It found ten gaps (Findings), all fixed now: the spec models each fix as the code, and every property holds.

## Run it

```
formal/update/check.sh              # every check, about 20 minutes with 4 workers
formal/update/check.sh good w-noop-restart   # some checks (a label in check.sh)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS`, `TLC_HEAP` and `TLC_DISK_MB` set the threads, the heap and the cap on TLC's state files; `TLC_KEEP=1` keeps every log. CI does not run it. `conformance.test.ts` runs in the normal test suite: it compares the spec's conformance block (the phases, the recovery arms of `on_error` and `repair_error`, the finalize order, the steps of `deps_only`, the firewall constants, and the trap and unit facts the environment rests on) with the scripts, and checks that each action's `\* code:` line names a function that exists.

## The grain

One step is one command that changes the disk, the service or a record: `git checkout`, `bun install`, the `ui/dist` publish, each `systemctl` call, each record write, each `ufw allow`, the outcome write. `git checkout` and `bun install` can stop half done (the checkout is then dirty to the next `git_validate`, which finishes or rolls it back when the journal is there; `node_modules` is half new). `scripts/publish-ui-dist.ts` renames the entry files last, so `ui/dist` turns new in one step.

- **The disk**: the checkout (old, new, half), its release tag, `node_modules`, `ui/dist`, `$BUN` and the Bun versions kept.
- **The office**: stopped, or running the world it loaded at its start (code, `node_modules`, Bun), and whether it answers `/readyz`. The server loads its code at start; lazy imports are out of the model. `ui/dist` is served live, so a new `ui/dist` under an old server is a mix.
- **The small state copy** (`<state root>-before-update`), when the old release cannot read new state: none, good, or stale (people used the office after it was made), and the mark of a restore that has begun. The restore is two steps (the mark, then the files), so a cut leaves a half old state.
- **The records** in `STATUS_DIR`: `installed-release`, `previous-release`, `deps-synced`, the installed updater copy, and `update-journal` (the old commit and Bun of an update in flight, and the new commit once it is built and about to start). `status.json` and `progress.json` are one value: the claim of the final message, or "running".
- **The installer**: the Caddy snapshot, the mask on a box whose claim it cannot verify (only when the sync runs apt: a package is missing or Caddy is below its pin), apt, the unmask, the restore, the firewall record backfill, one `ufw allow` per missing recorded rule, the unguarded steps after it (the browser, the sandbox, the user manager, the Caddyfile migration) as one step that can fail, and `outcome.json`. Its `converge_bun` is not modeled: `sync_bun` has already switched `$BUN`, so in today's updater it changes nothing.

Between any two steps:

- **A failure** (bounded): the step's ERR path: `report_failure` in the installer, then `on_error` (`fail_deps`, `fail_build`, `fail_ready` (also for the stop phase), or a plain die; `fail_deps` and `fail_build` roll back in full like `fail_ready` unless this run wrote the journal and the office runs) or `repair_error` (the tag goes back, then `on_error`'s deps arm, one more start, or a die). `finalize` runs with the ERR trap off, and every step in it is guarded: a failure of the updater refresh is a warning, and the run goes on to its next step and its final status.
- **A stop signal**: `systemctl stop` of the unit, Ctrl-C, or a clean reboot. The unit is a oneshot with the default control-group kill, so the installer child gets TERM too and runs `report_failure`. `on_signal` runs the recovery a failure in the same phase runs; in a recovery the updater ignores the signal, and in finalize the run goes on. A child of a recovery that a second signal kills is a failure of that step.
- **A kill** (the OOM killer, systemd's kill after its stop timeout), alone or with a power loss. Nothing runs after it; the status stays "running", which the office reads as a failure once the process is gone.
- **A reboot** while no updater runs, after a stop signal. `isomux.service` starts from the disk (`Restart=always`, wanted by `multi-user.target`), and Caddy starts if it is enabled and not masked.

Then the same update runs again, up to three runs in all.

## Assumptions

- The old release reads state the new one wrote (`StateBackCompat`; `release-design.md`), or the new one copies the old state at its first boot and the rollback puts it back (the `old-state` checks, where `StateBackCompat` is FALSE).
- The new release answers `/readyz` on a coherent world when it is good (`NewGood`); on an incoherent world it may or may not.
- The old release does not run on the new Bun (`OldRunsOnNewBun` is FALSE where the new release pins another Bun).

## What the model leaves out

Container and user-kind installs, `--allow-downgrade`, `isomux-rescue rollback`, a second target release (also a run back to the old release by hand after a cut), an old release that answers on the new state with an empty task board, a copy that cannot be removed (`scripts/update-sh-state.test.ts` holds these three), two updaters at once (the flock refuses the second), apt's own package state, the needrestart rule the sync writes before the Caddy snapshot (`configure_needrestart`: a failure only adds a warning to the outcome), the readiness poll's timing (the already-on-target check sees the office as the code does: the unit runs and `/readyz` answers), the release banner, and an older installed updater: every run is today's `update.sh`. An updater from before v2026.10.8 hands over to it in the target's deps mode, before it changes anything (`hand_over_old_updater`), and `deploy/install-hand-over.test.ts` holds that step. The ordering the room knows (an `update.sh` change lands on the second update, an `install.sh` change on the first) shows as the record of the installed updater: `Converges` asks that after a landed update it is the target's.

## Properties

"Quiet" is a state with no updater running. A box is "broken" after a kill or a failed recovery, until a run with no fault, kill or signal in it ends.

| Property                 | Claim                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoHalfState`            | Quiet, on a box that is not broken: the disk holds one release whole, and a running office runs that release.                                                                           |
| `OfficeUp`               | Quiet, on a box that is not broken: the office answers, or the status says it is down.                                                                                                  |
| `StateReadable`          | The running release reads the state root.                                                                                                                                               |
| `StateWhole`             | A run that ends with "updated" or "rolled back" leaves no half restored state and no copy that a later run could put back.                                                              |
| `NoWorkLost`             | A restore never replaces work done on an office that answered, when the run began, on a whole release that the journal names. Other work goes to a folder of its own.                   |
| `FailedStartRestoresOld` | A run in which the new release failed to start ends on the old release, or says the recovery failed.                                                                                    |
| `StatusTruthful`         | The final message's claim holds ("updated", "rolled the code back ... and it is running", "the service is still running", "already on X" ...).                                          |
| `FirewallOnlyRecorded`   | An update opens only rules it recorded and never turns ufw on.                                                                                                                          |
| `CaddyAsFound`           | A run on a box no kill touched leaves Caddy active and enabled as it found it, and not masked.                                                                                          |
| `RecordsCatchUp`         | A clean run that ends with the new release whole on the disk and running leaves `installed-release` and the installed updater naming it.                                                |
| `OutcomeNote`            | When the office runs the new release, `outcome.json` names each firewall rule a sync for it restored.                                                                                   |
| `Converges`              | A run with no fault, kill or signal lands: on the new release with every record, the firewall restored and Caddy as found; or, when the new release is bad, rolled back to the old one. |

## Checks

| Label                        | Model                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Expected              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| `good`, `bad`, `claimed`     | The new release good or bad; the office claimed or not.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Every property holds. |
| `deep`, `deep-bad`           | As above, with four runs, two failures and two kills.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Every property holds. |
| `old-state`, `old-state-bad` | The old release cannot read new state; the new one keeps the copy. `old-state-deep` and `old-state-deep-bad`: the same with four runs, two failures and two kills.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Every property holds. |
| `w-*`                        | Witnesses: an update, a rollback, a build restore, a repair, a second start, a restart of an office the already-on-target check found down, a record that check found lagging and wrote, a landed update whose updater refresh failed, a dependency failure that says the office is down, a restored rule in the note, a masked Caddy, a landing after a signal, a landing and a rollback after a kill, a full rollback when a retry fails in the deps phase or the build, a sync that restores Caddy from an earlier sync's snapshot file, a retry that keeps the note of a restored rule, an old release that runs on its own state again, a retry that finishes a restore a cut stopped, and a retry that takes a running new release as the one to go back to. | TLC reaches each.     |

## Findings

Each finding was a property the code broke. All ten are fixed:

- **F1, a crash after the checkout forgets the old release.** The updater writes `update-journal` (the old commit and Bun) before its first change and removes it when the update lands or rolls back. A run that finds it takes the full path with its rollback, never the already-on-target arm.
- **F2, a stop signal leaves a mix or a down office.** `on_signal` only died: a stop after the Bun switch left the old office with the new `$BUN` for its next start; after the build, the old server served the new UI; between stop and start, the office stayed down. It now runs the phase's recovery, as `on_error` does (`repair_error` in the repair arm), ignores further stop signals while it recovers, and lets finalize finish. The update unit's `TimeoutStopSec` gives the recovery time before systemd's kill.
- **F9, a failed stop leaves the new UI under the old server.** The stop phase had no arm in `on_error`: a plain die after the build. It now runs `fail_ready`.
- **F8, the updater's own half checkout blocks every retry.** With the journal, a dirty checkout is the updater's own: the run removes the lock files a killed `git checkout` leaves, and checks out with `--force` and `git clean`.
- **F4, a stop signal or a crash in the dependency sync leaves Caddy masked.** On a box whose claim it cannot verify, `install_packages` masks Caddy around apt, and the installer trapped only ERR: after a TERM, a kill or a power loss every later sync kept Caddy down. The installer now traps TERM, INT and HUP and runs `report_failure`, and `deps_only` keeps its snapshot in `CADDY_SNAPSHOT_FILE` until the restore works, so the next sync after a kill restores from it. The restore unmasks a mask the snapshot did not find.
- **F7, the note of a restored firewall rule is lost.** `write_update_outcome` ran only at the end of the sync, with that sync's messages: a sync that stopped after a `ufw allow`, or a retry that found the rule in place, left no note. `outcome_note` now writes the note at once, and `outcome.json` keeps it for its target; a condition (`outcome_add`) is checked again by each sync.
- **F3, the records stay behind for good.** `git_finalize` wrote `deps-synced` first. A kill, a stop signal, or a failed updater refresh after it, and every retry said "already on X; nothing to do", so `installed-release`, `previous-release` and the installed updater never caught up; the repair arm never refreshed the updater. Two things now send a retry back to write the records: the journal, removed last, takes it down the full path, and the already-on-target exit writes a record that lags (F6). The repair arm's `repair_finalize` refreshes the updater too (`REPAIR_FINALIZE_ORDER`). `deps-synced` is now the last record (`FINALIZE_ORDER`) as defense in depth: the model holds every property with either order.
- **F5, the repair arm said the office runs when it was down.** After a crash between the repair arm's stop and start, a failed dependency sync on the retry said "the service is still running" without looking. `fail_deps` now says what it sees: the service stopped, running and answering, or running with no answer.
- **F6, the already-on-target exit trusted the tag alone.** The repair arm writes the tag before its restart. After a kill between the stop and the start, the retry said "already on X; nothing to do" while the office was down, and never wrote a lagging record. The exit now checks that the unit runs and `/readyz` answers (else the arm restarts the office), and that `installed-release` and the installed updater name the target (else it writes them, with no restart).
- **F10, a failure in finalize reported a landed update as failed.** The updater refresh's unguarded `mktemp` exited under `set -e` with no final status. Every step of the refresh is guarded now; a failure is a warning in the final status, and the next run of the same update installs the updater.

The `old-state` checks shaped the small state copy before it shipped. A retry first took any answering office on a clean checkout with the right Bun as the release to go back to, and TLC showed a mix that passes: new code on the old packages, after a cut between the checkout and the install. So the journal's built line decides. It is written while the office is stopped, just before the start, and removed before the next run's first change.

## State counts

Distinct states and time with 3 workers on a shared Linux test box; `claimed` and the `deep` checks with 4 workers on a desktop box, which paused the two `old-state-deep` runs for other work.

| Check                | Distinct states | Time       |
| -------------------- | --------------- | ---------- |
| `good`               | 837,537         | 1 min 1 s  |
| `bad`                | 927,918         | 1 min 6 s  |
| `old-state`          | 850,353         | 1 min 7 s  |
| `old-state-bad`      | 1,211,950       | 1 min 26 s |
| `claimed`            | 797,842         | 1 min 15 s |
| `deep`               | 9,495,720       | 1 min 12 s |
| `deep-bad`           | 8,796,228       | 57 s       |
| `old-state-deep`     | 9,156,968       | 6 min 4 s  |
| `old-state-deep-bad` | 14,296,466      | 5 min 41 s |

A witness stops at its first trace, so its count changes with the worker count.
