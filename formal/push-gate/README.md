# The push gate model in TLA+

`PushGate.tla` is a model of the push gate of the continuous loop (internal-docs/continuous-loop-design.md): Isomux Main merges tasks into main and reports each merge to the loop app, workers post sign-off items, Nil approves, rejects or undoes, the app asks Main for a revert, and Main pushes the app's push point to origin/main. TLC checks that a push takes only merges Nil approved, never a merge he rejected without its revert, and that signed-off merges reach origin/main in the end.

This models our own loop, not the product. The loop app is the isomux-loop repository; the model copies it at commit ce5b83e, with the isomux-main skill of that day. No conformance test ties them: CI here does not check out that repository. The manifest (`sources.json`, recorded at ce5b83e) is the tie: the nightly reads the loop app's main and files a task when a function the model copies changes (formal/README.md, "How a model stays in step with the code").

## Run it

```
formal/push-gate/check.sh          # every model, witness, mutant and gap
formal/push-gate/check.sh MCTwo    # one model (a .cfg name)
```

It needs Java 11 or newer and fetches `tla2tools.jar` as formal/turns does. The whole run takes about 7 minutes with 4 workers and a 4 GB heap.

## What the model holds

- **Git:** main as a sequence of merges and reverts, and the commit origin/main is at. A push moves origin/main forward to a commit of main.
- **The loop app** (`src/signoff.ts`): the items (merge, decision, revert request, Sign-off changes holds), the unpushed merges per task (`first` and `parts` for a task merged in parts, the "none" mark, `signed`), the reported shas, the revert spans, the last Push button go and the push in flight.
- **Isomux Main:** a merge, then its report; a revert of every unpushed part of the task when the request comes, then its report; a push through `scripts/push.sh`: a read of the push point at a wake, then after the CI `push-start` (the app checks the sha again and holds undo), `git push` and `/pushed`, or `push-end` when `git push` fails.
- **Nil:** approve (with comments, which files the Sign-off changes task), reject, undo, the Push button.
- **Workers and the board:** a post replaces the task's item; the Sign-off changes task closes unmerged.
- **Bounds:** two tasks, or a task and the Sign-off changes task; up to two merges per task; `MaxLen` commits on main, `MaxPosts` posts per task, one undo, and one wake Main lets pass or `git push` that fails. Time is not modelled: the revert hold and the hourly tick may end at any point.
- **Left out:** site-only pushes (`push.site`), `sweepOnOrigin`, images and comment text, and the Sign-off Scout (it predicts and changes no state).

| Action                                                           | Copies                                                              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| `PostItem`                                                       | `put`                                                               |
| `Merge`, `ReportMerged`                                          | isomux-main step 6, `merged`, `record`                              |
| `ReReport`                                                       | `merged` with the same commit (the item came after the report)      |
| `Approve`, `Reject`, `Undo`                                      | `approve`, `recordReject`, `checkUndo`, `undo`, `undoDecision`      |
| `SendRevert`                                                     | `sendDueReverts`                                                    |
| `Revert`, `ReportReverted`                                       | isomux-main "Revert on rejection", `revertText`, `reverted`         |
| `Tick`, `MergeWake`                                              | `pushToWake`, `tick`                                                |
| `ReadPush`, `Defer`                                              | isomux-main "Push" step 1, `pushCheck`                              |
| `PushStart`, `GitPush`, `ReportPushed`, `PushEnd`, `LockExpires` | `scripts/push.sh`, `pushStart`, `pushed`, `pushEnd`, `PUSH_LOCK_MS` |
| `PushButton`                                                     | `POST /api/signoff/push`, `recordPushGo`                            |
| `CloseEdits`                                                     | the board closes the Sign-off changes task                          |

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
| `NoRejectOnOrigin`    | Nil cannot reject a merge that is on origin/main (invariant).                                                                                                                                                                                                                         |
| `SignedOffGetsPushed` | When every merge on main is decided for good (approved with its changes merged or closed, "none", or reverted), reported, and no item with an unpushed merge waits for Nil, origin/main reaches main's last commit (liveness, with weak fairness on the app's and Main's steps only). |

Approval is per merge commit: Nil approves the merges the item covers at that moment (its task's merges not on origin/main, from the earliest one the item holds back up to the item's merge). A merge reported after the approval is not approved, and an undo takes back only what that approval cleared. A pending merge is one Nil has not approved, so `PushOnlySignedOff` covers "a push never carries a commit whose sign-off is pending".

## Teeth

Each mutant puts a past bug back and must break the named property. The last four put back the code before ce5b83e.

| Mutant                   | Bug put back                                                                                                                                            | Property              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `noItemFailOpen`         | a merge with no merged item and no "none" mark holds nothing back (Isomux PM, 2026-11-01)                                                               | `PushOnlySignedOff`   |
| `noSpans`                | a push point between a rejected merge and its revert is used (Nil, 2026-10-20)                                                                          | `PushNoRejected`      |
| `noFirst`                | one item for several merges holds the push back only from its last merge                                                                                | `PushOnlySignedOff`   |
| `noEditsHold`            | an approval with comments goes out without its Sign-off changes task (Nil, 2026-10-21)                                                                  | `PushOnlySignedOff`   |
| `holdsLostOnRepost`      | a new post drops the item's Sign-off changes holds (task e9ec0fc8, isomux-loop 2712bdc)                                                                 | `PushOnlySignedOff`   |
| `holdsLostOnUndo`        | an undo drops the holds (task e9ec0fc8, isomux-loop 2712bdc)                                                                                            | `PushOnlySignedOff`   |
| `repostTakesPushedMerge` | a new post takes the pushed merge of an earlier part and holds every later push (task 78733adf); with `noPushStart`, since `/pushed` now drops the item | `SignedOffGetsPushed` |
| `noPushStart`            | no check at `push-start`, undo open during and after the push, `/pushed` keeps the items                                                                | `PushOnlySignedOff`   |
| `keepDecision`           | a new merge keeps the item's approval                                                                                                                   | `PushOnlySignedOff`   |
| `revertLast`             | a rejection reverts only the item's last merge                                                                                                          | `PushNoRejected`      |
| `wakeOnce`               | the tick wakes Main once per push point                                                                                                                 | `SignedOffGetsPushed` |

Undo's refusal of a pushed merge has no effect in the model while reports are on time: `/pushed` drops an approved item in the same step that marks its merge pushed. With `lateReport`, the merge still reads as unpushed, so the refusal does not apply there either.

Witnesses show the steps happen: a push, a revert on origin/main, two parts of a task in one push, the Push button, an undo, a Sign-off changes task pushed with its item, and a "none" merge pushed.

## Gaps

A gap is a path where a property fails on today's code. `KnownGaps` names the gaps the models excuse; `check.sh` runs each gap with its name taken out and must find the violation, so it fails when a fix lands and the gap is still declared. The model found five gaps in ce5b83e (task 284b8482); `lostReport` is an assumption.

| Gap                | Property                              | Path                                                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `decideDuringPush` | `PushNoRejected`, `PushOnlySignedOff` | `push-start` holds only undo. While the push is in flight, a new post or a new part sends the item back to waiting, and Nil can reject it, or approve it with comments, before `/pushed`: the push still takes the merge.                                     |
| `rejectedPart`     | `PushOnlySignedOff`                   | Main reports a later part of a task after Nil rejected it, and Nil undoes the rejection: the item keeps the earlier merge, which then reads as pushed, and nothing holds the parts back.                                                                      |
| `oldPointEdits`    | `PushOnlySignedOff`                   | `push-start` checks the Sign-off changes holds against the push point, not the sha it pushes. A sha older than the point (Main read it before the changes task merged) goes out without the changes.                                                          |
| `lateReport`       | `NoRejectOnOrigin`                    | `git push` succeeds but its `/pushed` report fails (push.sh exit 5), and Main sends it by hand at a later tick. The undo hold ends after 10 minutes while the merge still reads as unpushed, so Nil can undo the approval of a merge on GitHub and reject it. |
| `failedGo`         | `SignedOffGetsPushed`                 | When the push of a Push button go does not happen (`git push` fails, or `push-start` refuses it), the go still marks the point as sent, so `push.ok` stays false and no tick wakes Main for it.                                                               |
| `lostReport`       | `PushOnlySignedOff`                   | An assumption: Main reports each merge and revert before its next step. A report lost to a cut turn lets the next push point carry a merge the app never saw.                                                                                                 |
