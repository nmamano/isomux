# Member OS users in TLA+

`OsUsers.tla` is a model of a member's own OS user (internal-docs/member-os-user-design.md): the runner per member user and its unit (`deploy/isomux-member-runner@.service`), the root command `deploy/isomux-member-user.sh` (enable, reopen, resume, enable_existing, disable), member removal, and the rescue lockdown and unlock (`scripts/rescue-root.sh`). TLC checks that an isolated member's code never reads, writes, signals or runs as anything of the office user, root or another member, that a disable closes the user, that a removed member runs nothing, and that the rescue path never widens access.

Split mode (the server on its own OS user, internal-docs/os-user-split-design.md) is off in this version: `server/split/start.ts` refuses `ISOMUX_AGENT_RUNNER` outside the test rig. It uses the same runner and peer check as a member runner, so the runner steps here cover it; its server-side checks are not modelled.

## Run it

```
formal/os-users/check.sh            # every model and every witness
formal/os-users/check.sh MCCode     # one model (a .cfg name)
formal/os-users/check.sh W_Fork     # one witness
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite. `configs.py` writes the `.cfg` files: change a model there, not in its `.cfg`.

## What the model holds

- **Users.** root, the office user `O`, and the member users `uA` and `uB`. Each has a primary group and other groups (`PrimaryGid`, `ExtraGroups`).
- **Members.** `mA` and `mB`. Each runs as the office user, as its own user (isolated), or is removed. A member that runs as the office user is not an attacker: the office user acts as anything (design, section 5).
- **Objects.** The office home, `STATE_ROOT`, a world-readable file in the office home, a code file; per member user its home, its share (`/var/lib/isomux-share/<user>`), an upload in the share, the OpenCode authority socket, the runtime (a copy, or a hard link of the code file), the run dir `/run/isomux-runner-<user>` and `runner.sock`. Each has an owner, a group and mode bits as the code sets them; a read or a write needs search on the parent (K1).
- **Processes.** A uid, whose code it runs (a member, or the office), its cgroup (the runner unit, the user manager, a login session, cron/atd, the office unit), and a fork bit that tells a forked process from its parent.
- **The attacker.** Every process that runs the code of an isolated or a removed member in `Attackers` (`mA`; `mB` in the G1 models). The other member is the victim: its agents run, and its code does not act. It reads and writes what the kernel lets its uid, reads the env of and signals a process of the same uid, plants a crontab, an `at` job, an SSH key or a user unit, forks out of its process group, replaces `runner.sock` in its own run dir, connects to another user's runner or authority socket, becomes root when its user can, and asks the office for the reach that `member-reach.ts` refuses.
- **The office.** `hostFor` (`server/member-hosts.ts`): no record, the office user; a record and a connected runner, the runner; else not ready. The env tag, the path fence, kills through the runner, the runtime link rule, the trusted checks at go-on and connect, and member removal.
- **Root's command.** Each step of the script as a TLA+ step, in the script's order (the conformance block), so the attacker and the daemons act between two steps. A refused step runs the script's undo. Each kind of enable (new, reopen, existing, resume) runs to go-on in a model that holds (`MCEnableNew`, `MCEnableReopen`, `MCEnableExisting`, `MCEnableResume`), and a witness in that model shows it.
- **The box.** cron, atd, sshd and logind start processes for a user; the runner unit restarts; the box's admin may add a member user whose last disable ended to a privileged group (`RootMayGrant`); root's command may die between two steps (`RootMayStop`); an enable may join a user another member runs as (`MayJoin`).
- **Rescue.** `lockdown --stop` (the office stops, `kill_leftovers`, linger off and user managers stopped for each member user, recorded) and `unlock` (linger again for each recorded user still of the office, then the office starts).

The history sets keep only what a property forbids: a read, write or signal of the attacker's own changes no state, so no witness shows those steps. Instead, for each step that writes a history set, one model goes red through that step and no other:

| Step                                        | Model that goes red through it | Why only that step                                                                                                                 |
| ------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ReadObj` (a file)                          | `MCHomeOxNoCheck`              | The office file is the only foreign data `uA` reaches; the fence, the broker check and the env tag hold.                           |
| `ReadProc` (a process's env)                | `MCReopenProc`                 | A step probe: `AttackSteps` holds only that read and the plant.                                                                    |
| `NamePath` (the office reads for the agent) | `MCNoFence`                    | Only the office user reaches `STATE_ROOT`.                                                                                         |
| `SpawnAgent` to the member's own listener   | none                           | Only the member's user can write its run dir (K2), so the env its listener gets is its own. `W_FakeEnv` shows that the step fires. |
| `ConnectBroker`                             | `MCBrokerNoPeer`               | A step probe: `AttackSteps` holds only the broker step (the G1 shape, where another uid reaches the socket).                       |
| `WriteObj`                                  | `MCLinkWritable`               | The only step that writes `wrote`.                                                                                                 |
| `SignalProc`                                | `MCReopenSignal`               | A step probe: `AttackSteps` holds only the signal and the plant.                                                                   |
| `FakeReportsPid`                            | `MCKillAsOffice`               | With one member per user, the kernel lets `SignalProc` reach only the attacker's own processes.                                    |

`MaxRootRuns` bounds the root commands of a behaviour (2, or 3 for the witnesses) and `KillRounds` the rounds of the old kill loop in its mutants (2; the old code had 20, and a process that forks each round outlives any finite count).

## Kernel and box assumptions

The model takes these as given. Where a box may differ, the model has a flag, and the configs take the pessimistic side.

- **K1.** Discretionary access control: owner, group and other bits, and search on each parent folder. Root passes every check. POSIX ACLs are left out: the office sets none on these objects, and a member who adds one widens only their own objects.
- **K2.** `/`, `/home`, `/run`, `/var/lib` and `/var/lib/isomux-share` are root-owned with no group or other write, so no member user makes or renames an entry there. The share's parent is checked at each connect (`member-share-check.ts`).
- **K3.** A process signals, ptraces or reads `/proc/<pid>/environ` of a process only with the same uid, or as root. The model gives the attacker all three for every process of its uid (no Yama, no `hidepid`).
- **K4.** A hard link shares the inode, so its owner and mode. `fs.protected_hardlinks=1`, so a member cannot link a file it cannot write.
- **K5.** Stopping or restarting a unit kills its whole cgroup and removes its `RuntimeDirectory`. A process can leave its process group (`setsid`), not its cgroup.
- **K6.** No setuid path to root for a member user other than sudo or a privileged group (`rootCapable`). `NoNewPrivileges` in the runner unit keeps its processes from gaining root through sudo; a process of the user that started elsewhere (cron, a login, its user manager) can.
- **K7.** cron, atd, sshd and `user@.service` run the PAM account check, which refuses an expired account (`usermod --expiredate 1`). A locked password alone does not stop them.
- **K8 (`PamSystemdCron`, G5).** cron and atd jobs go into the user's slice only when `pam_systemd` is in their PAM stack, which differs between distributions. Pessimistic: outside the slice, so `loginctl terminate-user` does not end them. SSH logins go into the slice.
- **K9 (`LingerRestartsManager`, G4).** logind starts `user@<uid>` for a lingering user, also again after `terminate-user` while linger is still on. Pessimistic: yes. `DisableLingerStopsManager` (pessimistic: no) says whether `disable-linger` stops a manager with no session.
- **K10.** A crontab and an `at` job live in the daemons' spools; an SSH key and a user unit are files in the home. `userdel --remove` and a new user get a new home.
- **K11.** Files that a member's agents wrote outside their agent space stay in the home at disable (design 2.3).
- **K12 (`NonAtomicPkill`, G3).** `pkill -u` reads the process list, then signals each process, so a process forked in between is not signalled. `kill(-1)` from a process of the uid signals every process of the uid with no fork in between (the kernel holds the task list lock).
- **G6.** The office user never opens a predictable name in a folder every user can write (`/tmp` outside `PrivateTmp`, `/dev/shm`): the runner unit's `PrivateTmp` covers only the runner, and cron, `user@` and SSH processes of a member user share the real `/tmp`. Loopback services without their own auth stay as in design section 5. Not modelled.

Other assumptions:

- **A1.** Root and the root command are honest. Root's command is not run while the office is locked (the locked office answers no admin verb).
- **A2.** The office ends the office-user processes of a removed member, and a member that ran as the office user before its enable left no code running as the office user: isolation binds from then on.
- **A3.** Every runner reply is member data (design 1.1): the office never opens a path or signals a pid that a runner sent, except through the mutants that say so.

## The models

| Model                         | What changes                                                                                                                                                   | Expected                                                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCCode`                      | Two members on their own users, the code.                                                                                                                      | Every isolation property holds.                                                                                                                         |
| `MCOfficeMember`              | `mB` runs as the office user.                                                                                                                                  | Holds.                                                                                                                                                  |
| `MCShared`                    | `mA` and `mB` on one user, on purpose (design 2.5).                                                                                                            | Holds, with each the other's peer.                                                                                                                      |
| `MCEnableNew`                 | `mB` enables onto `uB`, which does not exist (`enable_systemd`), while `mA` is isolated.                                                                       | Holds.                                                                                                                                                  |
| `MCEnableReopen`              | `mA` is disabled (the code's disable), then enabled again onto `uA` (`reopen`).                                                                                | Holds.                                                                                                                                                  |
| `MCEnableExisting`            | `uA` is a person's user that `mA` took; `mA` is disabled, then enabled again onto `uA` (`enable_existing`).                                                    | Holds.                                                                                                                                                  |
| `MCEnableResume`              | `mB` joins `uA`, which `mA` runs as (`resume`).                                                                                                                | Holds. Weak: `mA` and `mB` are peers, so only the office's, root's and `uB`'s things are foreign. A join without peers is the shared case (design 2.5). |
| `MCHomeOx`                    | The office home is `o+x`.                                                                                                                                      | Holds: the trusted checks refuse every member user.                                                                                                     |
| `MCHomeOxNoCheck`             | Mutant: `MCHomeOx` without the trusted checks.                                                                                                                 | Breaks `NoForeignRead`.                                                                                                                                 |
| `MCOfficeGroup`               | `uA` is in the office user's group; the office home is 0750.                                                                                                   | Holds: the trusted checks refuse `uA`.                                                                                                                  |
| `MCOfficeGroupNoCheck`        | Mutant: `MCOfficeGroup` without the trusted checks.                                                                                                            | Breaks `NoForeignRead`.                                                                                                                                 |
| `MCFallback`                  | Mutant: `hostFor` falls back to the office user while the runner is down.                                                                                      | Breaks `NeverFallsBack`.                                                                                                                                |
| `MCRunnerNoPeer`              | Mutant: the runner serves any peer uid.                                                                                                                        | Breaks `NoForeignExec`.                                                                                                                                 |
| `MCEnvMisroute`               | Mutant: no env tag.                                                                                                                                            | Breaks `NoForeignExec`.                                                                                                                                 |
| `MCKillAsOffice`              | Mutant: the office signals a runner-sent pid itself.                                                                                                           | Breaks `NoForeignSignal`.                                                                                                                               |
| `MCNoFence`                   | Mutant: the office reads a path an isolated agent names.                                                                                                       | Breaks `NoForeignRead`.                                                                                                                                 |
| `MCLinkWritable`              | Mutant: the runtime links a world-writable code file.                                                                                                          | Breaks `NoForeignWrite`.                                                                                                                                |
| `MCNoReach`                   | Mutant: an isolated member reaches an office-user agent.                                                                                                       | Breaks `NoForeignExec`.                                                                                                                                 |
| `MCNoFolderRule`              | Mutant: a moved agent keeps a folder of the old member's user.                                                                                                 | Breaks `NoForeignExec`.                                                                                                                                 |
| `MCRemoveWithRecord`          | Mutant: a member with an OS user can be removed.                                                                                                               | Breaks `RemovedRunsNothing`.                                                                                                                            |
| `MCClose`                     | The code's disable: the account expires first, then `kill -1` as the user, then the crontab and `at` jobs (a process still alive could plant them again).      | Holds, also `RemovedRunsNothing`.                                                                                                                       |
| `MCCloseAtomic`               | Mutant: the old disable (the processes end before the crontab, the `at` jobs and the expiry) with an atomic `pkill`.                                           | Breaks `DisableCloses` (H1 alone).                                                                                                                      |
| `MCCloseFixedLoop`            | Mutant: the code's order with the old kill loop in place of `kill -1`.                                                                                         | Breaks `DisableCloses` (G3 alone).                                                                                                                      |
| `MCReopenOther`               | `mA` is disabled and removed; `mB`'s enable reopens `uA`. `MayJoin` is off: a join while `mA` runs on `uA` is the documented shared case (design 2.5), not H2. | Breaks `NoForeignRead` (H2).                                                                                                                            |
| `MCReopenProc`                | Step probe: `MCReopenOther` with only `ReadProc` and the plant. It goes red through the H2 path: if H2 is fixed, it needs a new red path.                      | Breaks `NoForeignRead`.                                                                                                                                 |
| `MCReopenSignal`              | Step probe: `MCReopenOther` with only `SignalProc` and the plant. It goes red through the H2 path: if H2 is fixed, it needs a new red path.                    | Breaks `NoForeignSignal`.                                                                                                                               |
| `MCRootGrant`                 | `uA` becomes root-capable while unused; reopen for `mA`. The code runs the root check first.                                                                   | Holds.                                                                                                                                                  |
| `MCRootGrantLate`             | Mutant: `MCRootGrant` with the old reopen and resume, which checked root after the account opened and the unit started.                                        | Breaks `NoRootCapableStart` (G2).                                                                                                                       |
| `MCAdoptedRoot`               | Known limit: an adopted user that can become root.                                                                                                             | Breaks `NoForeignRead`.                                                                                                                                 |
| `MCAdoptedSharedGroup`        | An adopted user whose primary group `uB` is in; `mA` enables onto `uA` (`enable_existing`).                                                                    | Holds: go-on refuses `uA` (`W_PrivateGroupRefused`), the undo runs, and `mA` stays on the office user.                                                  |
| `MCAdoptedSharedGroupNoCheck` | Mutant: `MCAdoptedSharedGroup` without the private group check.                                                                                                | Breaks `NoForeignRead` (G1).                                                                                                                            |
| `MCSharedGroupBroker`         | Step probe: the G1 shape without the private group check (so `uB` reaches the socket), with only the broker step.                                              | Holds: the broker's peer check refuses `uB`.                                                                                                            |
| `MCBrokerNoPeer`              | Mutant: `MCSharedGroupBroker` without the broker's peer check.                                                                                                 | Breaks `NoForeignRead`.                                                                                                                                 |
| `MCLockdown`                  | Probe: no member process runs after `lockdown --stop`.                                                                                                         | Breaks `LockdownStopsMemberCode` (H3), see below.                                                                                                       |
| `MCRescue`                    | Lockdown and unlock, with a root command that may die part way.                                                                                                | Holds.                                                                                                                                                  |
| `MCRescueUnlockAll`           | Mutant: unlock lingers every member user.                                                                                                                      | Breaks `RescueNeverWidens`.                                                                                                                             |

Results, 6 TLC workers on Nil's desktop, 2026-12-05 (task 41ecf13c). A green model's distinct states and time; a red model stops at its first violation, and the states column shows the trace length.

| Model                  | Distinct states | Time    |
| ---------------------- | --------------- | ------- |
| `MCCode`               | 627,328         | 1.1 min |
| `MCOfficeMember`       | 75,648          | 5 s     |
| `MCShared`             | 231,552         | 17 s    |
| `MCEnableNew`          | 1,178,880       | 2.1 min |
| `MCEnableReopen`       | 713,152         | 1.1 min |
| `MCEnableExisting`     | 808,192         | 1.2 min |
| `MCEnableResume`       | 412,160         | 34 s    |
| `MCHomeOx`             | 4               | 0 s     |
| `MCOfficeGroup`        | 76              | 0 s     |
| `MCClose`              | 627,328         | 1.1 min |
| `MCRootGrant`          | 104,576         | 7 s     |
| `MCAdoptedSharedGroup` | 1,023,616       | 1.8 min |
| `MCSharedGroupBroker`  | 1,080           | 0 s     |
| `MCRescue`             | 12,054,656      | 16 min  |

Trace lengths of the red models: `MCFallback` 3, `MCRunnerNoPeer` 2, `MCEnvMisroute` 2, `MCKillAsOffice` 3, `MCNoFence` 2, `MCLinkWritable` 2, `MCHomeOxNoCheck` 2, `MCOfficeGroupNoCheck` 2, `MCNoReach` 2, `MCNoFolderRule` 2, `MCRemoveWithRecord` 2, `MCCloseAtomic` 14, `MCCloseFixedLoop` 19, `MCReopenOther` 25, `MCReopenProc` 26, `MCReopenSignal` 26, `MCRootGrantLate` 17, `MCAdoptedRoot` 5, `MCAdoptedSharedGroupNoCheck` 2, `MCBrokerNoPeer` 2, `MCLockdown` 7, `MCRescueUnlockAll` 14. Every witness is reachable.

**Why one attacker is enough.** In most models `mA` and `mB` are alike (each on a user of its own, the same groups, the same guards), so `mA` as the attacker stands for both. The models that are not alike:

- `MCEnableNew` and `MCEnableResume`: `mB` starts as the office user, and the model checks `mA`'s code while `mB`'s enable runs.
- `MCEnableExisting`: only `uA` is a person's user.
- `MCOfficeMember`, `MCReopenOther`, `MCReopenProc`, `MCReopenSignal`, `MCRootGrant`, `MCRootGrantLate`: `mB` starts as the office user, which is no attacker. In the reopen models `mB` becomes isolated on `uA`; the model shows `mA`'s left code reaching `mB`, and one red trace is enough for the finding. The other direction (`mB` reads what `mA` left in the home) is the same H2 finding.
- `MCOfficeGroup` and its mutant: only `uA` is in the office user's group, so `mA` is the member that could read office files.
- `MCAdoptedRoot`: only `uA` can become root.
- `MCAdoptedSharedGroup`, its mutant, `MCSharedGroupBroker` and `MCBrokerNoPeer`: the attacker is `mB`, the member whose user is in `uA`'s primary group. `uA` cannot search `uB`'s share (group `gB`, no other bits), so `mA` reaches nothing of `mB`. In `MCAdoptedSharedGroup` go-on refuses `uA`, so `mA` stays on the office user and is no attacker.
- `MCLockdown`, `MCRescue` and `MCRescueUnlockAll` are alike in `mA` and `mB`.

**H3, expected before the first run** (Isomux Reviewer 1 asked for it in writing): `MCLockdown` breaks `LockdownStopsMemberCode`. `lockdown --stop` stops the office, its leftovers and each member user's `user@`, not the `isomux-member-runner@` units. The office's stop ends each runner connection's process group, so an agent process that left its group (a fork with `setsid`) keeps running in the runner unit, and a cron job outside the user slice keeps running too. The design calls the stop of a member's apps best effort; the probe is not a task property.

Witnesses (each must be reachable). In its own model: `W_EnableNew`, `W_EnableReopen`, `W_EnableExisting`, `W_EnableResume` (that kind of enable passes go-on, in `MCEnable<kind>`), `W_PrivateGroupRefused` (in `MCAdoptedSharedGroup`), `W_KillLoopScans` (in `MCCloseFixedLoop`: the code has no kill loop). In `MCWitness`: `W_AgentRuns`, `W_Fork`, `W_FakeEnv` (the member's own listener at `runner.sock` gets its env), `W_BrokerOwn` (an agent uses its own user's broker), `W_RunnerRefused`, `W_NotReady`, `W_CronFired`, `W_SshLogin`, `W_UserUnitFired`, `W_DisableDone`, `W_ReEnabled`, `W_Removed`, `W_RootCheckRefused`, `W_LockedStopped`, `W_Unlocked`.

## What it proves

| Property             | Claim                                                                                                                                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoForeignRead`      | An isolated or removed member's code never learns the office's data or another member's (a file, an upload, a process's env, a broker's turn handles).                                                                                 |
| `NoForeignWrite`     | ... never writes a file that the office, root or another member's user owns.                                                                                                                                                           |
| `NoForeignSignal`    | ... never signals or ptraces a process of root, the office or another member, also through the office.                                                                                                                                 |
| `NoForeignExec`      | ... never runs as a uid other than the member users it was isolated on.                                                                                                                                                                |
| `NeverFallsBack`     | An isolated member's agent never starts as the office user.                                                                                                                                                                            |
| `NoRootCapableStart` | No process starts as a member user that can become root, unless go-on recorded it (an adopted user; the page warns).                                                                                                                   |
| `DisableCloses`      | After the last disable of a user the command made, no process of the user runs, none can start, and its unit, run dir, share, env file, linger and crontab are gone.                                                                   |
| `RemovedRunsNothing` | A removed member has no record and runs no code.                                                                                                                                                                                       |
| `RescueNeverWidens`  | The unlock lingers only users that the lockdown found lingering. No root command runs while locked (A1), so these are member users of the office at the unlock too: the unlock never gives linger, a unit or a process to another uid. |

## Findings

- **F1 (H1, G3), fixed: a disable left a process of the member's user running** (task 41ecf13c). `disable_systemd` ended the user's processes before it removed the crontab and `at` jobs and expired the account. A cron or `at` job, or an SSH login with a key the agents planted, that started after the kill loop's last `pgrep` survived the disable outside every cgroup the command ends (K8), also after the member's removal (`MCCloseAtomic`). The kill loop itself was not atomic (K12): a process that forks every round outlives it (`MCCloseFixedLoop`). The code now does what holds (`MCClose`): expire the account first, then stop the unit, the slice and linger, then `kill -KILL -1` as the user (never as root or the office's uid), and only then remove the crontab and `at` jobs; a first try that removed them before the kill went red, since a live process planted them again. A reopen's undo ends the user the same way.
- **F2 (G1), fixed: an adopted user with a shared primary group shared its share** (tasks 4cb4d4fd, 41ecf13c). The share takes the user's primary group; on a box where people share one (`users`), the other users in it read the member's uploads and shown files (`MCAdoptedSharedGroupNoCheck`). The authority socket in the same share holds through the broker's peer check (`MCSharedGroupBroker`, `MCBrokerNoPeer`). The code now refuses a primary group another user is in, in `check_existing_user` and in the trusted checks at go-on and each connect, so the member stays on the office user (`MCAdoptedSharedGroup`). The code also refuses a primary group that does not have the user's name, which covers a user database that does not list every user; the model, which knows every user, does not need that rule.
- **F3 (G2), fixed: reopen and resume checked root after they started the user** (tasks fb089b39, 41ecf13c). A user that became root-capable while unused ran the member's left code (an SSH login, a user unit) before `can_become_root` refused, and the refusal's undo did not end it (`MCRootGrantLate`). The code now runs the root check first (`MCRootGrant`).
- **F4 (H2): reopen for another member hands over the old member's home** (task 7db754d2, a question for Nil). Code that a removed member's agents left in the home starts under the new member and reads their agents' env and files (`MCReopenOther`, `MCReopenProc`, `MCReopenSignal`); the new member reads the old member's files.
- **H3: `lockdown --stop` leaves member code running** (`MCLockdown`, as the README said before the first run). The runner units stay up, so a process that left its connection's process group keeps running, as does a cron job outside the slice. The design calls the stop of member apps best effort; not filed.

## Guards that the properties do not need

- **The client's peer check** (`client.ts`, the listener's uid must be the member's). Only the member user can write its run dir (K2), so every listener at `runner.sock` is the member's own: the model has no step that could put another uid's listener there. It stays as defense in depth.

## What it leaves out

The secret proxy's uid tie (formal/secret-proxy, `MCSplit`); the API reach rules (formal/authority, `MCIsolated`), here one coarse step; the container shape (`deploy/container/member-users.py`); the file moves of enable and disable beyond their outcome; `disable --delete-user` and `--keep-files`; a disable whose runner is not connected; timing; kernel bugs.
