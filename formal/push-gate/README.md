# The push gate model in TLA+

`PushGate.tla` is a model of the push gate of the continuous loop (internal-docs/continuous-loop-design.md): Isomux Main merges tasks into main and reports each merge to the loop app, workers post sign-off items, Nil approves, rejects or undoes, the app asks Main for a revert, and Main pushes the app's push point to origin/main. TLC checks that a push takes only merges Nil approved, never a merge he rejected without its revert, and that signed-off merges reach origin/main in the end.

This models our own loop, not the product. The loop app is the isomux-loop repository; the model copies it at the commit in `recordedAt` of `sources.json`, and the isomux-main skill as of 2026-12-09, which the manifest does not watch. No conformance test ties them: CI here does not check out that repository. The manifest (`sources.json`) is the tie: the nightly reads the loop app's main and files a task when a function the model copies changes (formal/README.md, "How a model stays in step with the code").

## Run it

```
formal/push-gate/check.sh          # every model, witness, mutant, inert guard and gap
formal/push-gate/check.sh MCTwo    # one model (a .cfg name)
```

It needs Java 11 or newer and fetches `tla2tools.jar` as formal/turns does. The whole run takes about 13 minutes with 6 workers and a 6 GB heap.

## What the model holds

- **Git:** main as a sequence of merges and reverts, and the commit origin/main is at. A push moves origin/main forward to a commit of main.
- **The loop app** (`src/signoff.ts`): the items (merge, covered merges, decision, revert request, Sign-off changes holds), the unpushed merges per task (`first` and `parts` for a task merged in parts, the "none" mark, `signed`), the reported shas, the revert spans, the last Push button go and the push in flight.
- **Isomux Main:** a merge, then its report; a revert of every merge the item covers, pushed parts too, when the request comes, then its report; a push through `scripts/push.sh`: a read of the push point at a wake, then after the CI `push-start` (the app checks the sha again; until `/pushed`, `push-end` or 10 minutes, no undo, rejection, new post or approval with comments touches what the push takes), `git push` and `/pushed`, or `push-end` when `git push` fails. The `/pushed` report can come after the 10 minutes (push.sh exit 5: Main sends it by hand).
- **Nil:** approve (with comments, which files the Sign-off changes task), reject, undo, the Push button.
- **Workers and the board:** a post replaces the task's item; the Sign-off changes task closes unmerged.
- **Bounds:** two tasks, or a task and the Sign-off changes task; up to two merges per task; `MaxLen` commits on main, `MaxPosts` posts per task, one undo, and one wake Main lets pass or `git push` that fails. Time is not modelled: the revert hold and the hourly tick may end at any point.
- **Left out:** site-only pushes (`push.site`), `sweepOnOrigin`, images and comment text, and the Sign-off Scout (it predicts and changes no state).

| Action                                                           | Copies                                                                                                                                                              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PostItem`                                                       | `put`, `checkNotPushing`                                                                                                                                            |
| `Merge`, `ReportMerged`                                          | isomux-main step 6, `merged`, `record`                                                                                                                              |
| `ReReport`                                                       | `merged` with the same commit (the item came after the report)                                                                                                      |
| `Approve`, `Reject`, `Undo`                                      | `checkApprove`, `approve`, `checkReject`, `recordReject`, `checkUndo`, `coveredCommits`, `checkNotPushing`, `checkNotOnGitHub` (`onOrigin`), `undo`, `undoDecision` |
| `SendRevert`                                                     | `sendDueReverts`                                                                                                                                                    |
| `Revert`, `ReportReverted`                                       | isomux-main "Revert on rejection", `revertText`, `coveredCommits`, `reverted`                                                                                       |
| `Tick`, `MergeWake`                                              | `pushToWake`, `tick`                                                                                                                                                |
| `ReadPush`, `Defer`                                              | isomux-main "Push" step 1, `pushCheck`                                                                                                                              |
| `PushStart`, `GitPush`, `ReportPushed`, `PushEnd`, `LockExpires` | `scripts/push.sh`, `pushStart`, `holdBacks` with its cap, `dropPushGo`, `pushed`, `pushEnd`, `PUSH_LOCK_MS`                                                         |
| `PushButton`                                                     | `POST /api/signoff/push`, `recordPushGo`                                                                                                                            |
| `CloseEdits`                                                     | the board closes the Sign-off changes task                                                                                                                          |

### The models

| Model          | What runs                                                             |
| -------------- | --------------------------------------------------------------------- |
| `MCTwo`        | two tasks, each merged in up to two parts                             |
| `MCEdits`      | a task and the Sign-off changes task an approval with comments files  |
| `MCNone`       | `MCTwo` where one task has nothing to sign off (`"signoff":"none"`)   |
| `MCLive`       | liveness, two tasks, fewer commits                                    |
| `MCLiveEdits`  | liveness with the Sign-off changes task                               |
| `MCLiveRepost` | liveness with a task posted twice and a task with nothing to sign off |

## What it proves

| Property              | Claim                                                                                                                                                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PushOnlySignedOff`   | Each merge a push takes (and does not revert in the same push) is one Nil approved, and the approval stands at the push, or one Main reported with "none". Its Sign-off changes task goes out in the same push or was closed unmerged.                                                |
| `PushNoRejected`      | A push never takes a merge Nil rejected without its revert.                                                                                                                                                                                                                           |
| `NoRejectOnOrigin`    | Nil cannot reject an item whose merge is on origin/main (invariant). He can reject a later part of a task whose first part is pushed; the revert then takes that part too (`RejectRevertsTask`).                                                                                      |
| `NoUndoOnOrigin`      | Nil cannot take back the approval of a merge that is on origin/main (`MCTwo`).                                                                                                                                                                                                        |
| `RejectRevertsTask`   | When the revert of a rejection is reported, no merge the item stood for is in main's tree: what Nil's approvals and rejections of that item covered, parts a push took included (`MCTwo`, `MCEdits`, `MCNone`).                                                                       |
| `SignedOffGetsPushed` | When every merge on main is decided for good (approved with its changes merged or closed, "none", or reverted), reported, and no item with an unpushed merge waits for Nil, origin/main reaches main's last commit (liveness, with weak fairness on the app's and Main's steps only). |

`onOrigin` (src/server.ts) reads `refs/remotes/origin/main` of Main's checkout at each call, with no cache; `git push origin <sha>:main` moves that ref (checked with git 2.43 and the default fetch refspec). So the model reads it as origin/main.

Approval is per merge commit: Nil approves the merges the item covers at that moment (its task's merges not on origin/main, from the earliest one the item holds back up to the item's merge). A merge reported after the approval is not approved, and an undo takes back only what that approval cleared. A pending merge is one Nil has not approved, so `PushOnlySignedOff` covers "a push never carries a commit whose sign-off is pending".

## Teeth

Each mutant puts a past bug back and must break the named property. The mutants from `keepDecision` on put back the code before the fixes of isomux-loop ce5b83e, 8f5421b, 375c12f and de7bbd0, one guard each.

| Mutant                   | Bug put back                                                                                                                                             | Property              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `noItemFailOpen`         | a merge with no merged item and no "none" mark holds nothing back (Isomux PM, 2026-11-01)                                                                | `PushOnlySignedOff`   |
| `noSpans`                | a push point between a rejected merge and its revert is used (Nil, 2026-10-20)                                                                           | `PushNoRejected`      |
| `noFirst`                | one item for several merges holds the push back only from its last merge                                                                                 | `PushOnlySignedOff`   |
| `noEditsHold`            | an approval with comments goes out without its Sign-off changes task (Nil, 2026-10-21)                                                                   | `PushOnlySignedOff`   |
| `holdsLostOnRepost`      | a new post drops the item's Sign-off changes holds (task e9ec0fc8, isomux-loop 2712bdc)                                                                  | `PushOnlySignedOff`   |
| `holdsLostOnUndo`        | an undo drops the holds (task e9ec0fc8, isomux-loop 2712bdc)                                                                                             | `PushOnlySignedOff`   |
| `repostTakesPushedMerge` | a new post takes the pushed merge of an earlier part and holds every later push (task 78733adf); with `noPushStart`, since `/pushed` now drops the item  | `SignedOffGetsPushed` |
| `noPushStart`            | no check at `push-start`, undo open during and after the push, `/pushed` keeps the items                                                                 | `PushOnlySignedOff`   |
| `keepDecision`           | a new merge keeps the item's approval                                                                                                                    | `PushOnlySignedOff`   |
| `revertLast`             | a rejection reverts only the item's last merge                                                                                                           | `PushNoRejected`      |
| `wakeOnce`               | the tick wakes Main once per push point                                                                                                                  | `SignedOffGetsPushed` |
| `rejectDuringPush`       | a rejection while a push in flight takes the item's merge (a new part sent the item back to waiting)                                                     | `PushNoRejected`      |
| `commentsDuringPush`     | an approval with comments while a push in flight takes the item's merge: the changes task cannot go out with it                                          | `PushOnlySignedOff`   |
| `rejectedStays`          | a new part of a rejected task leaves the item on the earlier part: after an undo of the rejection, an approval does not cover the new part               | `PushOnlySignedOff`   |
| `editsAtPoint`           | `push-start` checks the Sign-off changes holds against the push point, not the sha it pushes                                                             | `PushOnlySignedOff`   |
| `goStaysOnEnd`           | `push-end` keeps the Push button go, so `push.ok` stays false for a point that did not go out                                                            | `SignedOffGetsPushed` |
| `undoOnOrigin`           | undo of an approval whose merge is on origin/main and whose `/pushed` report is late                                                                     | `NoUndoOnOrigin`      |
| `rejectOnOrigin`         | rejection of a merge on origin/main whose `/pushed` report is late (a new post sent the item back to waiting)                                            | `NoRejectOnOrigin`    |
| `undoSeesUnpushedOnly`   | undo checks only the item's merge and the unpushed parts: after a push took the first part of an approved task, the undo takes that part's approval back | `NoUndoOnOrigin`      |
| `revertUnpushedOnly`     | the revert request names only the unpushed parts: a rejection after a later part reset the item leaves the pushed first part in main                     | `RejectRevertsTask`   |
| `postDropsCovered`       | a new post that keeps the merge drops the covered merges, so the revert misses a pushed part                                                             | `RejectRevertsTask`   |

Some guards have no effect in the model. `check.sh` runs each named one off ("inert") and must find no violation, so a model change that gives it an effect turns the run red:

- Undo's refusal of a pushed merge: `/pushed` drops an approved item in the same step that marks its merge pushed, and while the report is late the merge still reads as unpushed.
- `postDuringPush` (reached: `W_PostDuringPush`), the refusal of a new post while a push takes the item's merge: the post only sends the item back to waiting, and the other checks still refuse every decision on it until the push ends and then once origin/main has it.
- `goStaysOnRefusal`, the drop of the go at a refused `push-start` (reached: `WA_RefusedGo`, after an undo of an item the button left): the button takes the approved items up to its point, so an item that makes the point unpushable has its merge past the point. When Nil decides it, the push point moves past the go's point, and `push.ok` comes back without the drop.
- `lastPartOnly`, `pushedMerge` reading only the task's last unpushed part: `merged` moves every item to the task's last merge, so the item's merge is that part whenever the task has unpushed merges.
- `mergedDropsCovered`, `merged` not taking covered before the move, which keeps the item's old merge: every step that gives an item its merge (`put` keeping it, `merged`, a re-report) also puts it in covered, so covered holds it already. `MCTwo` checks this as the invariant `MergeInCovered`. The call matters only for an item stored before de7bbd0, with no covered field, which the model leaves out. (The old merge is not always an unpushed part: after a late `/pushed`, a new post keeps a merge that is on origin/main.)

Witnesses show the steps happen: a push, a revert on origin/main, two parts of a task in one push, the Push button, an undo, a Sign-off changes task pushed with its item, a "none" merge pushed, and the guards of two inert runs (`W_PostDuringPush`, and `WA_RefusedGo`, an action property).

## Gaps

A gap is a path where a property fails on today's code. `KnownGaps` names the gaps the models excuse; `check.sh` runs each gap with its name taken out and must find the violation, so it fails when a fix lands and the gap is still declared.

| Gap          | Property            | Path                                                                                                                                                          |
| ------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lostReport` | `PushOnlySignedOff` | An assumption: Main reports each merge and revert before its next step. A report lost to a cut turn lets the next push point carry a merge the app never saw. |
