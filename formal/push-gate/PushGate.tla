------------------------------ MODULE PushGate ------------------------------
(***************************************************************************)
(* The continuous loop's push gate (formal/push-gate/README.md): Isomux    *)
(* Main merges tasks into main and reports each merge to the loop app,     *)
(* workers post sign-off items, Nil approves, rejects or undoes, the app   *)
(* asks Main for a revert, and Main pushes the app's push point to         *)
(* origin/main.                                                            *)
(*                                                                         *)
(* The app side copies the isomux-loop repository's src/signoff.ts         *)
(* (SignoffStore: put, merged, reverted, approve, recordReject, undo,      *)
(* checkNotPushing, checkNotOnGitHub, pushCheck, pushStart, pushEnd,       *)
(* recordPushGo, pushed) and src/loop.ts                                   *)
(* (pushToWake, tick). The Main side copies the isomux-main skill (merge   *)
(* report, Revert on rejection, Push) and scripts/push.sh. Each operator   *)
(* names what it copies.                                                   *)
(*                                                                         *)
(* A commit is its index in main. A seq is the app's report order.         *)
(* Time is not modelled: the revert hold and the hourly tick may end at    *)
(* any point.                                                              *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Tasks,       \* tasks Main merges (may hold EditsTask)
    EditsTask,   \* the Sign-off changes task an approval with comments files
    NoneTasks,   \* tasks with nothing to sign off: Main reports "signoff":"none"
    MaxParts,    \* merges per task (a task merged in parts)
    MaxLen,      \* commits on main in a run
    MaxPosts,    \* sign-off posts per task
    MaxUndo,     \* Nil's undos in a run
    MaxDefer,    \* wakes Main lets pass (a restart waits) and failed git pushes
    Bugs,        \* past bugs put back (README "Teeth")
    KnownGaps    \* gaps the model excuses (README "Gaps")

NoItem == [none |-> TRUE]
NoU == [none |-> TRUE]
NoRep == [none |-> TRUE]
Inf == 1000

VARIABLES
    \* Git.
    main,       \* Seq of [k |-> "merge"|"revert", t |-> task, of |-> commits]
    origin,     \* the commit origin/main is at (0: none of main's commits)
    \* The loop app (signoff.json and timers.json).
    items,      \* [Tasks -> item or NoItem]; an item's sd field is a ghost
    unpushed,   \* [Tasks -> [c, s, first, parts, nomark, signed] or NoU]
    shas,       \* SUBSET [c, s]: every sha Main reported since the last push
    seqN,       \* State.seq
    spans,      \* SUBSET [from, to]
    lastPushGo, \* the commit of the last Push button go, 0 if none
    pushWoken,  \* the push point the tick last woke Main for (wakeOnce only)
    pushing,    \* the seq of Main's push in flight (pushStart), 0 if none
    \* The board: the Sign-off changes task.
    editsBoard, \* "unfiled", "open", "done", "obsolete"
    \* Isomux Main.
    rep,        \* a merge or revert Main made and has not reported yet
    wake,       \* a push wake waits in Main's queue
    target,     \* the sha Main's push unit pushes, 0 if none
    \* Counters.
    posts, undos, defers,
    \* Ghosts: what Nil decided, by commit.
    cleared,    \* merges Nil approved (an undo takes them back) or "none"
    rejectedG,  \* merges Nil rejected (an undo takes them back)
    holdG,      \* [c, e]: Nil's comments on merge c filed changes task e
    grant       \* [Tasks -> merges]: what the item's standing approval cleared

vars == <<main, origin, items, unpushed, shas, seqN, spans, lastPushGo,
          pushWoken, pushing, editsBoard, rep, wake, target, posts, undos, defers,
          cleared, rejectedG, holdG, grant>>

-----------------------------------------------------------------------------
(* Helpers *)

Max(S) == CHOOSE x \in S : \A y \in S : y <= x
Min(S) == CHOOSE x \in S : \A y \in S : x <= y

MergesOf(t) == {c \in 1..Len(main) : main[c].k = "merge" /\ main[c].t = t}
RevertedBy(c, hi) == \E r \in 1..hi : main[r].k = "revert" /\ c \in main[r].of
\* A merge whose change is in the tree at commit hi.
Effective(c, hi) == c <= hi /\ ~RevertedBy(c, hi)

HasItem(t) == items[t] /= NoItem
HasU(t) == unpushed[t] /= NoU


\* signoffState
State(t) ==
    IF ~HasItem(t) \/ items[t].mc = 0 THEN "unmerged"
    ELSE IF items[t].dec = "none" THEN "waiting"
    ELSE items[t].dec

\* partsOf: every unpushed merge of the task.
Parts(u) == IF u.parts /= {} THEN u.parts ELSE {[c |-> u.c, s |-> u.s]}

\* pushedMerge: the item's merge is none of its task's unpushed merges
\* (lastPartOnly: only the last one).
PushedMerge(t) ==
    HasItem(t) /\ items[t].mc /= 0
    /\ ~(HasU(t) /\ IF "lastPartOnly" \in Bugs
                    THEN unpushed[t].c = items[t].mc
                    ELSE \E p \in Parts(unpushed[t]) : p.c = items[t].mc)

\* coveredCommits: the item's covered merges, its task's unpushed parts and
\* its merge (u: the task's unpushed record, mc: the item's merge).
CovOf(cov, u, mc) ==
    cov \cup (IF u /= NoU THEN {p.c : p \in Parts(u)} ELSE {})
        \cup (IF mc /= 0 THEN {mc} ELSE {})
CoveredC(t) == CovOf(items[t].cov, unpushed[t], items[t].mc)

\* holdSeq: the item's merge, or its task's earliest unpushed merge.
HoldSeq(t) ==
    IF HasU(t) /\ unpushed[t].first /= 0
    THEN Min({unpushed[t].first, items[t].m})
    ELSE items[t].m

\* The merges an item covers, as the app holds them: its task's merges not
\* on origin, from the earliest one the item holds back (HoldSeq) up to the
\* item's merge. A merge an earlier item took to a push go is not one.
Covered(t) ==
    {c \in MergesOf(t) :
        /\ c <= items[t].mc
        /\ c > origin
        /\ \E x \in shas : x.c = c /\ x.s >= HoldSeq(t)}

\* holdsOf: the decision's changes task, then those earlier decisions left.
Holds(t) ==
    IF ~HasItem(t) THEN {}
    ELSE (IF items[t].dec = "approved" /\ items[t].edits /= ""
          THEN {items[t].edits} ELSE {}) \cup items[t].holds

\* The board says done or obsolete (pushCheck's closed()).
Closed(e) == editsBoard \in {"done", "obsolete"}

ShaSeq(c) ==
    IF \E x \in shas : x.c = c THEN Max({x.s : x \in {y \in shas : y.c = c}})
    ELSE 0

-----------------------------------------------------------------------------
(* pushCheck *)

Base ==
    {[t |-> t, s |-> HoldSeq(t)] :
        t \in {u \in Tasks :
                 \/ State(u) = "rejected"
                 \/ /\ State(u) = "waiting"
                    /\ ("repostTakesPushedMerge" \in Bugs \/ ~PushedMerge(u))}}
    \cup
    (IF "noItemFailOpen" \in Bugs THEN {}
     ELSE {[t |-> t, s |-> IF unpushed[t].first /= 0 THEN unpushed[t].first
                           ELSE unpushed[t].s] :
            t \in {u \in Tasks : HasU(u) /\ ~unpushed[u].nomark
                   /\ ~unpushed[u].signed
                   /\ (~HasItem(u) \/ items[u].mc = 0)}})

Lowest(B) == IF B = {} THEN Inf ELSE Min({b.s : b \in B})

\* The edits holds: one round adds every approved item a changes task
\* holds back. A round adds at least one task or none, so as many rounds
\* as tasks reach the end (the code repeats until none is added). cap:
\* holdBacks' cap, the seq just past the sha push-start checks (Inf for the
\* push point); a changes task merged at or after it holds its item back.
Step(B, cap) ==
    B \cup {[t |-> x, s |-> HoldSeq(x)] :
             x \in {y \in Tasks :
                    /\ State(y) = "approved"
                    /\ HasU(y)
                    /\ ~\E b \in B : b.t = y
                    /\ \E e \in Holds(y) :
                         IF HasU(e) THEN Min({cap, Lowest(B)}) <= unpushed[e].s
                         ELSE ~Closed(e)}}

BlockersAt(cap) ==
    IF "noEditsHold" \in Bugs THEN Base
    ELSE Step(Step(Step(Base, cap), cap), cap)

Blockers == BlockersAt(Inf)

InSpan(s) ==
    "noSpans" \notin Bugs /\ \E sp \in spans : sp.from <= s /\ s < sp.to

\* pushable: before every blocker and outside every span.
Pushable(s) == s < Lowest(Blockers) /\ ~InSpan(s)

Candidates == {x \in shas : Pushable(x.s)}

\* The push point (0: none) and its seq.
PointSeq == IF Candidates = {} THEN 0 ELSE Max({x.s : x \in Candidates})
Point == IF PointSeq = 0 THEN 0
         ELSE (CHOOSE x \in Candidates : x.s = PointSeq).c

\* ok: a point, and no Push button go for it or a later one.
PushOK ==
    PointSeq /= 0
    /\ ~(lastPushGo /= 0 /\ ShaSeq(lastPushGo) /= 0
         /\ ShaSeq(lastPushGo) >= PointSeq)

-----------------------------------------------------------------------------
(* App steps that Main's reports and Nil's buttons call *)

\* record(taskId, commit): a new seq, and the task's unpushed merge. An
\* earlier merge not pushed stays held with this one (first).
Record(t, c, nomark) ==
    LET s == seqN + 1
        u == unpushed[t]
        held == "noFirst" \notin Bugs /\ u /= NoU /\ ~u.nomark /\ ~u.signed
    IN /\ seqN' = s
       /\ shas' = shas \cup {[c |-> c, s |-> s]}
       /\ unpushed' = [unpushed EXCEPT ![t] =
                         [c |-> c, s |-> s,
                          first |-> IF held THEN (IF u.first /= 0 THEN u.first
                                                  ELSE u.s) ELSE 0,
                          parts |-> IF held THEN Parts(u) \cup {[c |-> c, s |-> s]}
                                    ELSE {},
                          nomark |-> nomark, signed |-> FALSE]]

\* pushed(commit): every merge and revert reported up to it is pushed, and
\* the approved items it takes leave the list. Of a task merged in parts,
\* the parts it took are pushed; the rest stay held together.
Rest(u, h) == {p \in Parts(u) : p.s > h}
Pushed(c) ==
    LET hits == {x \in shas : x.c = c}
    IN IF hits = {} THEN UNCHANGED <<items, unpushed, shas, spans>>
       ELSE LET h == Max({x.s : x \in hits})
            IN /\ unpushed' = [t \in Tasks |->
                    IF HasU(t) /\ unpushed[t].s <= h THEN NoU
                    ELSE IF HasU(t) /\ unpushed[t].first /= 0
                            /\ unpushed[t].first <= h
                         THEN [unpushed[t] EXCEPT
                                 !.first = IF Cardinality(Rest(unpushed[t], h)) > 1
                                           THEN Min({p.s : p \in Rest(unpushed[t], h)})
                                           ELSE 0,
                                 !.parts = IF Cardinality(Rest(unpushed[t], h)) > 1
                                           THEN Rest(unpushed[t], h) ELSE {}]
                    ELSE unpushed[t]]
               /\ shas' = {x \in shas : x.s > h}
               /\ spans' = {sp \in spans : sp.to > h}
               /\ items' = IF "noPushStart" \in Bugs THEN items
                           ELSE [t \in Tasks |->
                                   IF State(t) = "approved" /\ items[t].m <= h
                                   THEN NoItem ELSE items[t]]

-----------------------------------------------------------------------------
(* Isomux Main *)

\* A merge. Main reports it before its next merge or revert.
Merge(t) ==
    /\ rep = NoRep
    /\ Len(main) < MaxLen
    /\ Cardinality(MergesOf(t)) < MaxParts
    /\ t = EditsTask => editsBoard = "open"
    \* A rejected task is out of the loop until its revert.
    /\ ~(HasItem(t) /\ items[t].dec = "rejected")
    /\ main' = Append(main, [k |-> "merge", t |-> t, of |-> {}])
    /\ rep' = [t |-> t, c |-> Len(main) + 1, k |-> "merge"]
    /\ cleared' = IF t \in NoneTasks THEN cleared \cup {Len(main) + 1}
                  ELSE cleared
    /\ UNCHANGED <<origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, wake, target, posts, undos, defers,
                   rejectedG, holdG, grant>>

\* Gap lostReport excused: Main reports each merge and revert before its
\* next step (the isomux-main skill's rule). Left out, a cut turn loses
\* the report.
LoseReport ==
    /\ "lostReport" \notin KnownGaps
    /\ rep /= NoRep
    /\ rep' = NoRep
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant>>

\* POST /api/signoff/:taskId/merged (merged): a new merge. The item, if
\* any, moves to it (rejectedStays: not a rejected one). An approval goes
\* back to waiting: Nil did not approve this merge. The item keeps its
\* changes tasks. A rejection stays and covers the new merge.
ReportMerged ==
    /\ rep /= NoRep /\ rep.k = "merge"
    /\ LET t == rep.t
           c == rep.c
           moves == HasItem(t) /\ ("rejectedStays" \notin Bugs \/ State(t) /= "rejected")
       IN /\ Record(t, c, t \in NoneTasks)
          /\ rejectedG' = IF moves /\ State(t) = "rejected" THEN rejectedG \cup {c}
                          ELSE rejectedG
          /\ items' =
               IF moves
               THEN LET i == items[t]
                        reset == i.dec = "approved" /\ "keepDecision" \notin Bugs
                        \* covered before the move keeps the merge it leaves
                        \* (mergedDropsCovered: not taken), then after it.
                        before == IF "mergedDropsCovered" \in Bugs THEN i.cov
                                  ELSE CovOf(i.cov, unpushed'[t], i.mc)
                    IN [items EXCEPT ![t] =
                          [i EXCEPT !.mc = c, !.m = seqN + 1,
                                    !.dec = IF reset THEN "none" ELSE i.dec,
                                    !.edits = IF reset THEN "" ELSE i.edits,
                                    !.holds = IF reset THEN Holds(t) ELSE i.holds,
                                    !.cov = CovOf(before, unpushed'[t], c),
                                    !.sd = IF i.dec = "rejected" THEN i.sd \cup {c}
                                           ELSE i.sd]]
               ELSE items
          \* Main marks the task done; the changes task closes with its merge.
          /\ editsBoard' = IF t = EditsTask THEN "done" ELSE editsBoard
    /\ rep' = NoRep
    /\ UNCHANGED <<main, origin, spans, lastPushGo, pushWoken, pushing, wake, target,
                   posts, undos, defers, cleared, holdG, grant>>

\* merged() again with the same commit: the item came after the report.
ReReport(t) ==
    /\ rep = NoRep
    /\ HasU(t) /\ HasItem(t) /\ items[t].mc = 0
    \* Main reports it again when push.blockers names it "noitem".
    /\ ~unpushed[t].nomark /\ ~unpushed[t].signed
    /\ items' = [items EXCEPT ![t].mc = unpushed[t].c, ![t].m = unpushed[t].s,
                              ![t].cov = CovOf(items[t].cov, unpushed[t], unpushed[t].c)]
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant>>

\* Revert on rejection, once Main got the request: git revert of every
\* merge the item covers, pushed ones too (revertText, and items[].covered
\* as Main reads it then), in one revert commit.
Revert(t) ==
    /\ rep = NoRep
    /\ HasItem(t) /\ items[t].dec = "rejected" /\ items[t].rev = "sent"
    /\ ~RevertedBy(items[t].mc, Len(main))
    /\ LET of == IF "revertLast" \in Bugs THEN {items[t].mc}
                 ELSE IF "revertUnpushedOnly" \in Bugs
                 THEN CovOf({}, unpushed[t], items[t].mc)
                 ELSE CoveredC(t)
       IN main' = Append(main, [k |-> "revert", t |-> t, of |-> of])
    /\ rep' = [t |-> t, c |-> Len(main) + 1, k |-> "revert"]
    /\ UNCHANGED <<origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, wake, target, posts, undos, defers,
                   cleared, rejectedG, holdG, grant>>

\* POST /api/signoff/:taskId/reverted (reverted).
ReportReverted ==
    /\ rep /= NoRep /\ rep.k = "revert"
    /\ LET t == rep.t
           c == rep.c
           removed == State(t) = "rejected"
           s == seqN + 1
       IN /\ seqN' = s
          /\ shas' = shas \cup {[c |-> c, s |-> s]}
          /\ spans' = IF removed THEN spans \cup {[from |-> HoldSeq(t), to |-> s]}
                      ELSE spans
          /\ unpushed' = [unpushed EXCEPT ![t] = NoU]
          /\ items' = IF removed THEN [items EXCEPT ![t] = NoItem] ELSE items
          \* Main reopens the task as ready.
          /\ editsBoard' = IF t = EditsTask THEN "open" ELSE editsBoard
    /\ rep' = NoRep
    /\ UNCHANGED <<main, origin, lastPushGo, pushWoken, pushing, wake,
                   target, posts, undos, defers, cleared, rejectedG, holdG, grant>>

\* Push step 1: at a wake, read push.ok and push.sha.
ReadPush ==
    /\ wake /\ target = 0
    /\ wake' = FALSE
    /\ target' = IF PushOK /\ Point > origin THEN Point ELSE 0
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, rep, posts, undos,
                   defers, cleared, rejectedG, holdG, grant>>

\* A wake Main lets pass: merged server changes wait for a restart.
Defer ==
    /\ wake /\ target = 0 /\ defers < MaxDefer
    /\ wake' = FALSE
    /\ defers' = defers + 1
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, rep, target, posts,
                   undos, cleared, rejectedG, holdG, grant>>

\* pushable for the sha push-start checks: holdBacks with the cap just past
\* it (editsAtPoint: no cap, the push point's holds), then the lowest
\* blocker, without the cap.
PushableAt(h) ==
    LET B == BlockersAt(IF "editsAtPoint" \in Bugs THEN Inf ELSE h + 1)
    IN h < Lowest(B) /\ ~InSpan(h)

\* dropPushGo: a push go for the sha that did not go out is cleared, so
\* push.ok and the tick's wake come back for it.
DropPushGo(bug) ==
    IF bug \notin Bugs /\ lastPushGo = target THEN 0 ELSE lastPushGo

\* Push step 2, scripts/push.sh after its CI: POST push-start (pushStart).
\* The app refuses a sha no report names, and a sha it would not push now
\* (exit 3: no push; only this refusal drops the go); else no undo,
\* rejection, new post or approval with changes touches what the push takes.
PushStart ==
    /\ target /= 0 /\ pushing = 0 /\ origin < target
    /\ LET hits == {x \in shas : x.c = target}
           h == IF hits = {} THEN 0 ELSE Max({x.s : x \in hits})
       IN IF "noPushStart" \in Bugs
          THEN /\ pushing' = Inf
               /\ UNCHANGED <<target, lastPushGo>>
          ELSE IF hits = {}
          THEN /\ target' = 0
               /\ UNCHANGED <<pushing, lastPushGo>>
          ELSE IF PushableAt(h)
          THEN /\ pushing' = h
               /\ UNCHANGED <<target, lastPushGo>>
          ELSE /\ target' = 0
               /\ lastPushGo' = DropPushGo("goStaysOnRefusal")
               /\ UNCHANGED pushing
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   pushWoken, editsBoard, rep, wake, posts, undos,
                   defers, cleared, rejectedG, holdG, grant>>

\* git push --no-verify origin <sha>:main. A push in flight whose git
\* push is done has origin >= target until its report.
GitPush ==
    /\ target /= 0 /\ pushing /= 0 /\ origin < target
    /\ origin' = target
    /\ UNCHANGED <<main, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant>>

\* POST /api/signoff/pushed: by push.sh, or by Main from the log when the
\* script's report failed (exit 5).
ReportPushed ==
    /\ target /= 0 /\ origin >= target
    /\ Pushed(target)
    /\ target' = 0
    /\ pushing' = 0
    /\ UNCHANGED <<main, origin, seqN, lastPushGo, pushWoken, editsBoard, rep,
                   wake, posts, undos, defers, cleared, rejectedG, holdG, grant>>

\* The push hold ends after PUSH_LOCK_MS (10 minutes). push.sh gives git
\* push 5 minutes, so the hold ends first only when the report is late
\* (push.sh exit 5: Main sends /pushed by hand at a later tick).
LockExpires ==
    /\ target /= 0 /\ pushing /= 0 /\ origin >= target
    /\ pushing' = 0
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, editsBoard, rep, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant>>

\* git push failed: POST push-end (pushEnd), Nil's buttons work again and
\* the go for the sha is dropped. It counts with the wakes Main lets pass.
PushEnd ==
    /\ target /= 0 /\ pushing /= 0 /\ origin < target
    /\ defers < MaxDefer
    /\ lastPushGo' = DropPushGo("goStaysOnEnd")
    /\ target' = 0
    /\ pushing' = 0
    /\ defers' = defers + 1
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   pushWoken, editsBoard, rep, wake, posts, undos, cleared,
                   rejectedG, holdG, grant>>

-----------------------------------------------------------------------------
(* The loop app on its own *)

\* tick with pushToWake: wake Main at every tick while a push point is not
\* on origin and no push of Main is in flight (before, once per point).
Tick ==
    /\ PushOK /\ Point > origin
    /\ IF "wakeOnce" \in Bugs THEN Point /= pushWoken
       ELSE ~wake /\ pushing = 0
    /\ pushWoken' = IF "wakeOnce" \in Bugs THEN Point ELSE pushWoken
    /\ wake' = TRUE
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushing, editsBoard, rep, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant>>

\* tick with "tasks wait to merge": Main reads push.ok at every tick.
\* Not fair: it needs a task in merging.
MergeWake ==
    /\ ~wake
    /\ wake' = TRUE
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, rep, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant>>

\* sendDueReverts: the hold ends and Main gets the request.
SendRevert(t) ==
    /\ HasItem(t) /\ items[t].dec = "rejected" /\ items[t].rev = "held"
    /\ items' = [items EXCEPT ![t].rev = "sent"]
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant>>

-----------------------------------------------------------------------------
(* Workers and the board *)

\* checkNotPushing: the item's merge, not pushed, is in the push in
\* flight. bug: the mutant that drops this check at one call site.
\* noPushStart (52047b9) had no check.
PushHolds(t, bug) ==
    /\ "noPushStart" \notin Bugs /\ bug \notin Bugs
    /\ pushing /= 0 /\ HasItem(t) /\ items[t].mc /= 0 /\ ~PushedMerge(t)
    /\ HoldSeq(t) <= pushing

\* checkNotOnGitHub: origin/main has the item's merge or an unpushed part
\* of its task. onOrigin reads refs/remotes/origin/main of Main's
\* checkout, which git push moves.
OnGitHub(t) ==
    /\ items[t].mc /= 0
    /\ \/ items[t].mc <= origin
       \/ HasU(t) /\ \E p \in Parts(unpushed[t]) : p.c <= origin

\* POST /api/signoff (put): replaces the item; refused while rejected. It
\* keeps the merge only when that merge is not pushed, then with its
\* covered merges (postDropsCovered: not), and the holds. The ghost sd
\* stays with a kept merge: the item stands for the same sign-off.
PostOK(t) ==
    /\ t \notin NoneTasks
    /\ posts[t] < MaxPosts
    /\ t = EditsTask => editsBoard /= "unfiled"
    /\ ~(HasItem(t) /\ items[t].dec = "rejected")

PostItem(t) ==
    /\ PostOK(t)
    /\ ~(HasItem(t) /\ PushHolds(t, "postDuringPush"))
    /\ LET keep == HasItem(t) /\ items[t].mc /= 0
                    /\ ("repostTakesPushedMerge" \in Bugs \/ ~PushedMerge(t))
       IN items' = [items EXCEPT ![t] =
             [mc |-> IF keep THEN items[t].mc ELSE 0,
              m |-> IF keep THEN items[t].m ELSE 0,
              dec |-> "none", rev |-> "none", edits |-> "",
              holds |-> IF "holdsLostOnRepost" \in Bugs THEN {} ELSE Holds(t),
              cov |-> IF keep /\ "postDropsCovered" \notin Bugs THEN CoveredC(t)
                      ELSE {},
              sd |-> IF keep THEN items[t].sd ELSE {}]]
    /\ posts' = [posts EXCEPT ![t] = posts[t] + 1]
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, undos, defers,
                   cleared, rejectedG, holdG, grant>>

\* The board closes the changes task unmerged.
CloseEdits ==
    /\ editsBoard = "open" /\ MergesOf(EditsTask) = {}
    /\ editsBoard' = "obsolete"
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant>>

-----------------------------------------------------------------------------
(* Nil *)


\* Approve, with comments (files the changes task) or without.
Approve(t, comments) ==
    /\ State(t) = "waiting"
    /\ comments => ~PushHolds(t, "commentsDuringPush")
    /\ comments => (EditsTask \in Tasks /\ t /= EditsTask
                     /\ editsBoard = "unfiled")
    /\ items' = [items EXCEPT ![t].dec = "approved",
                              ![t].edits = IF comments THEN EditsTask ELSE "",
                              ![t].sd = @ \cup Covered(t)]
    /\ editsBoard' = IF comments THEN "open" ELSE editsBoard
    /\ cleared' = cleared \cup Covered(t)
    /\ grant' = [grant EXCEPT ![t] = Covered(t) \ cleared]
    /\ holdG' = IF comments
                THEN holdG \cup {[c |-> c, e |-> EditsTask] : c \in Covered(t)}
                ELSE holdG
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, rep, wake, target, posts, undos, defers,
                   rejectedG>>

\* Reject (checkReject, recordReject): the revert request waits for the
\* hold. Refused while a push takes the merge and once origin/main has it.
Reject(t) ==
    /\ State(t) = "waiting"
    /\ ~PushHolds(t, "rejectDuringPush")
    /\ "rejectOnOrigin" \notin Bugs => ~OnGitHub(t)
    /\ items' = [items EXCEPT ![t].dec = "rejected", ![t].rev = "held",
                              ![t].sd = @ \cup Covered(t)]
    /\ rejectedG' = rejectedG \cup Covered(t)
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts, undos,
                   defers, cleared, holdG, grant>>

\* Undo (checkUndo, undo, undoDecision): an approval whose merge is not
\* pushed, not in a push in flight, and none of whose covered merges is on
\* origin/main (undoSeesUnpushedOnly: only its merge and the unpushed
\* parts, the 375c12f check; undoOnOrigin: no check); a rejection
\* until Main has the revert request. An approval's changes task closes as
\* obsolete when no worker started it.
Undo(t) ==
    /\ undos < MaxUndo
    /\ \/ /\ State(t) = "approved"
          /\ "noPushStart" \notin Bugs => ~PushedMerge(t)
          /\ ~PushHolds(t, "none")
          /\ "undoOnOrigin" \notin Bugs =>
               IF "undoSeesUnpushedOnly" \in Bugs THEN ~OnGitHub(t)
               ELSE ~\E c \in CoveredC(t) : c <= origin
       \/ State(t) = "rejected" /\ items[t].rev = "held"
    /\ items' = [items EXCEPT ![t] = [@ EXCEPT !.dec = "none", !.rev = "none",
                                               !.edits = "",
                                               !.holds = IF "holdsLostOnUndo" \in Bugs
                                                         THEN {} ELSE Holds(t)]]
    /\ \/ /\ items[t].edits /= "" /\ editsBoard = "open"
          /\ MergesOf(EditsTask) = {}
          /\ editsBoard' = "obsolete"
       \/ UNCHANGED editsBoard
    /\ cleared' = IF State(t) = "approved" THEN cleared \ grant[t] ELSE cleared
    /\ grant' = [grant EXCEPT ![t] = {}]
    /\ rejectedG' = rejectedG \ Covered(t)
    /\ undos' = undos + 1
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, rep, wake, target, posts, defers, holdG>>

\* The Push button (POST /api/signoff/push, recordPushGo): Main gets the
\* push go for push.sha and pushes it. Approved items up to it leave.
PushButton ==
    /\ PushOK /\ target = 0 /\ Point > origin
    /\ LET s == ShaSeq(Point)
           gone == {t \in Tasks : State(t) = "approved" /\ items[t].m <= s}
       IN /\ items' = [t \in Tasks |-> IF t \in gone THEN NoItem ELSE items[t]]
          /\ unpushed' = [t \in Tasks |->
                IF t \in gone /\ HasU(t) /\ unpushed[t].c = items[t].mc
                THEN [unpushed[t] EXCEPT !.signed = TRUE]
                ELSE unpushed[t]]
    /\ lastPushGo' = Point
    /\ target' = Point
    /\ UNCHANGED <<main, origin, shas, seqN, spans, pushWoken, pushing, editsBoard,
                   rep, wake, posts, undos, defers, cleared, rejectedG, holdG, grant>>

-----------------------------------------------------------------------------

Init ==
    /\ main = <<>>
    /\ origin = 0
    /\ items = [t \in Tasks |-> NoItem]
    /\ unpushed = [t \in Tasks |-> NoU]
    /\ shas = {}
    /\ seqN = 0
    /\ spans = {}
    /\ lastPushGo = 0
    /\ pushWoken = 0
    /\ pushing = 0
    /\ editsBoard = "unfiled"
    /\ rep = NoRep
    /\ wake = FALSE
    /\ target = 0
    /\ posts = [t \in Tasks |-> 0]
    /\ undos = 0
    /\ defers = 0
    /\ cleared = {}
    /\ rejectedG = {}
    /\ holdG = {}
    /\ grant = [t \in Tasks |-> {}]

\* Steps the loop takes on its own (fair); Nil, workers and the board are
\* not.
Machine ==
    \/ ReportMerged \/ ReportReverted \/ ReadPush \/ PushStart \/ GitPush
    \/ ReportPushed
    \/ Tick
    \/ \E t \in Tasks : ReReport(t) \/ SendRevert(t) \/ Revert(t)

Next ==
    \/ Machine
    \/ Defer \/ MergeWake \/ LoseReport \/ PushEnd \/ LockExpires
    \/ \E t \in Tasks : Merge(t) \/ PostItem(t) \/ Reject(t) \/ Undo(t)
                        \/ \E b \in BOOLEAN : Approve(t, b)
    \/ CloseEdits
    \/ PushButton

Spec == Init /\ [][Next]_vars

LiveSpec ==
    /\ Spec
    /\ WF_vars(ReportMerged) /\ WF_vars(ReportReverted)
    /\ WF_vars(ReadPush) /\ WF_vars(PushStart) /\ WF_vars(GitPush)
    /\ WF_vars(ReportPushed)
    /\ WF_vars(Tick)
    /\ \A t \in Tasks : WF_vars(ReReport(t)) /\ WF_vars(SendRevert(t))
                        /\ WF_vars(Revert(t))

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ origin \in 0..Len(main)
    /\ target \in 0..Len(main)
    /\ editsBoard \in {"unfiled", "open", "done", "obsolete"}
    /\ cleared \subseteq 1..Len(main)

\* The changes task e of a comment is merged at or before hi, or closed
\* unmerged.
EditsIn(e, hi) ==
    (\E c \in MergesOf(e) : Effective(c, hi)) \/ editsBoard = "obsolete"

\* Properties 1 and 3: a push takes a merge only when Nil approved it (or
\* Main said it has nothing to sign off), the approval stands, and its
\* changes tasks go out with it. "Pending" is "not approved", so a push of
\* a pending merge breaks this too.
PushSafe(lo, hi) ==
    \A c \in (lo + 1)..hi :
        (main[c].k = "merge" /\ Effective(c, hi)) =>
            /\ c \in cleared
            /\ \A p \in holdG : p.c = c => EditsIn(p.e, hi)

PushOnlySignedOff == [][origin' > origin => PushSafe(origin, origin')]_vars

\* Property 2: a push never takes a merge Nil rejected without its revert.
PushNoRejected ==
    [][origin' > origin =>
         \A c \in rejectedG : (origin < c /\ c <= origin') =>
             ~Effective(c, origin')]_vars

\* Property 4: when every merge on main is decided for good (approved
\* with its changes merged or closed, "none", or reverted) and reported,
\* origin/main reaches main's last commit and stays there.
Settled ==
    /\ rep = NoRep
    /\ editsBoard /= "open"
    /\ \A t \in Tasks : ~(State(t) = "waiting" /\ ~PushedMerge(t))
    /\ \A c \in 1..Len(main) :
         main[c].k = "merge" =>
           \/ RevertedBy(c, Len(main))
           \/ /\ c \in cleared
              /\ \A p \in holdG : p.c = c => EditsIn(p.e, Len(main))
SignedOffGetsPushed == <>[]Settled => <>[](origin = Len(main))

\* Witnesses: each must be violated (a step the model must reach).
W_Push == origin = 0
W_RevertOnOrigin ==
    ~\E r \in 1..origin : main[r].k = "revert"
W_EditsWithIt ==
    ~\E p \in holdG : p.c <= origin /\ \E c \in MergesOf(p.e) : c <= origin
W_TwoParts ==
    ~\E t \in Tasks : Cardinality({c \in MergesOf(t) : c <= origin}) >= 2
W_Button == lastPushGo = 0
W_NoneOut ==
    ~\E c \in 1..origin : main[c].k = "merge" /\ main[c].t \in NoneTasks
W_Undo == undos = 0
\* The guard of the inert runs is reached: a post the push in flight
\* refuses (MCTwo), and a push-start that refuses a Push button go (MCLive).
W_PostDuringPush ==
    ~\E t \in Tasks : PostOK(t) /\ HasItem(t) /\ PushHolds(t, "postDuringPush")
WA_RefusedGo ==
    [][~(/\ pushing = 0 /\ target /= 0 /\ origin < target
         /\ lastPushGo = target /\ target' = 0 /\ pushing' = 0)]_vars

\* Nil cannot reject a merge on origin/main: an approval Main pushed leaves
\* the list, and Undo and Reject refuse a merge origin/main has.
NoRejectOnOrigin ==
    ~\E t \in Tasks : State(t) = "rejected" /\ items[t].mc <= origin

\* A rejection takes back every merge the item stood for: what Nil's
\* approvals and rejections of it covered, parts a push took included. At
\* the report of its revert, none is in the tree.
RejectRevertsTask ==
    [][(/\ rep /= NoRep /\ rep.k = "revert" /\ rep' = NoRep
        /\ State(rep.t) = "rejected")
       => \A c \in items[rep.t].sd : ~Effective(c, Len(main))]_vars

\* Why mergedDropsCovered is inert: every step that gives an item its merge
\* (put keeping it, merged, a re-report) also puts it in covered, so at the
\* next merge report covered holds the old merge already (invariant).
MergeInCovered ==
    \A t \in Tasks : (HasItem(t) /\ items[t].mc /= 0) => items[t].mc \in items[t].cov

\* Nil cannot take back an approval of a merge on origin/main.
NoUndoOnOrigin == [][\A c \in cleared : c <= origin => c \in cleared']_vars
=============================================================================
