# The office move in TLA+

`OfficeMove.tla` models the move of an office to another machine: the old office, the new office and the requests between them. A crash can come between any two steps, an answer can be lost or replaced by a proxy's error, a request can arrive late, and a write of the new office can fail. A lock, an unlock and a hand restore can come at any time. TLC checks that the two offices never run at the same time, that the owner always gets one of them running again, and that only a whole copy goes live.

It found faults in the code. The spec models each fix as a rule, and every property holds with all rules in. The rules that the code does not have yet are in Known gaps.

## Run it

```
formal/office-move/check.sh               # every check
formal/office-move/check.sh quick today   # some groups, or labels of check.sh
```

It needs Java 11 or newer and fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla`. The environment variables are at the top of the script. CI does not run it. `conformance.test.ts` runs in the normal test suite: it compares the states, the phases, the answers and the order of the writes in the spec's conformance block with what the code does. `server/office-move-in-faults.test.ts` tests the rules of the new office for failed writes, unclear answers and swap.json on the code.

## Groups

- `quick`: small bounds, a few seconds each, for a first look after a change of the spec.
- `holds`: every rule in. Every property holds.
- `rules`: one rule left out (two, where one hides the other), and the property that needs it.
- `today`: the code as it is, without the rules in Known gaps. Each gap shows; `today-holds` lists what the code keeps.
- `witnesses`: steps that must be reachable.

## Properties

- `OneLive`: the old office, or its apps, and the moved office never run together, unless a person opened the moved one again (the cancel with confirmMoved, or a hand restore on a MOVED machine).
- `WayBack`, `FewSteps`: after `Calm` (no more faults, and the owner takes only steps that the page offers) one office runs with the data, in at most 8 owner steps.
- `FinishLands`: after `Calm`, a ready copy ends in the new office. This also starts from an old office that is MOVED already, and from a swap that waits for a boot, also behind a lock.
- `CopyWhole`: the moved office has the data of the old one at `done`, or the owner accepted a report of what is missing.
- `NoHalfHome`: no normal start on a half-swapped home.
- `SwapWhole`, `CancelHolds`: only a whole copy goes live, and none after its owner cancelled the move.
- `StageAtRest`: while a pull or a cancel changes the stage, the disk says neither staged, incomplete nor finishing, and no swap.json is there.
- `Agree`: when the new office says "not locked", the old one is not locked for that pairing and no lock is on its way. "Locked" means that the lock arrived.
- `RecordWins`: after the cancel record is written, no start is locked for that move.
- `LockHolds`, `NoWorkingCode`, `LockEndsCopy`: a locked machine stays locked. The old one keeps no code or session, the new one no session or key, and no sign-in of a copy that a lock found goes live after it.

## Known gaps

| Rule that the code does not have yet                                                                          | What breaks without it                       | Task     |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------- |
| `gateFirst`, `lockEndsIn`, `stripStage`: a lock of the new office stops a move into it (with `lockKeepsSwap`) | `LockHolds`, `NoWorkingCode`, `LockEndsCopy` | 471fe723 |
| `appsOff`: the apps of the old machine stay off after a reboot                                                | `OneLive`                                    | e10bd17f |

A read-only folder in the old home (task adfa41cf) is not in the model: a test shows it.

A fix, before and after: before, the `today-<property>` check of its rule breaks. After, the spec has the rule as built, the rule leaves `TODAY` in `check.sh` and the table above, and that check holds, or breaks only on another rule still in `TODAY`. Run `holds` and `rules` again when the spec changed.

## The leftover swap.json

A Finish whose last write fails goes back to the ready copy. A swap.json that stays on the disk then installs whatever the stage holds at the next boot. Three rules delete it:

- `backDropsSwap`: the way back. That delete can fail too, and the ready copy lands all the same.
- `cancelSwapFirst`: the cancel, before its first step. Without it a cancelled copy can go live.
- `finishDropsSwap`: the next Finish, before `done`. Without it the next pairing pulls while the old swap.json is there, and a crash swaps in a part of a stage.

The last two refuse when they cannot delete it. For a cancelled move, either one of `backDropsSwap` and `cancelSwapFirst` is enough while the delete works; when it can fail, only `cancelSwapFirst` is.

## Failed writes

A failed write stops the lock, `finishing`, swap.json, `swapping`, the cancel and the new pull. An answer that came, a way back, an end and the boot's recovery land in memory also when their write fails (`Lands`). A failed write during a pull ends as `failed`: `PullFails` covers it. The status request is one step.

## Assumptions

- The owner still has the move code. It is shown once and never stored; without it, only the operator can open a locked old office.
- The stop of the lock ends every process of the office (`stopEnds`). The code only logs a failure there. Nothing else on the old machine writes in the home during the pull: no cron job, SSH shell or editor of the user.
- The writes of the old office succeed. The cancel by code writes its record and then deletes the state: if that delete failed, the page would stay up and still accept a `done`, and the next boot would open the old office.
- After `Calm`, the owner presses Lock, Finish and Retry only when the old office answers: the page says that it did not.
- A lockdown's effects run before its unlock. After `Calm`, an operator unlocks a locked machine.

## Left out

What is in the copy, folders outside the home, members' OS users, agent units, who may mint a code (formal/sign-in), sealing, the live pass, the copy of an office (it never locks), and a state file that cannot be read: the `move-locked` marker matters only then.
