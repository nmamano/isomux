------------------------------ MODULE PushGate ------------------------------
(***************************************************************************)
(* The continuous loop's push gate (formal/push-gate/README.md): Isomux    *)
(* Main merges tasks into main and reports each merge to the loop app,     *)
(* workers post sign-off items, Nil approves, rejects or undoes, the app   *)
(* asks Main for a revert, and Main pushes the app's push point to         *)
(* origin/main. A release pushes a candidate: a push point plus late       *)
(* fixes made on it, which reach main later in a merge commit.             *)
(*                                                                         *)
(* The app side copies the isomux-loop repository's src/signoff.ts         *)
(* (SignoffStore: put, merged, reverted, approve, recordReject, undo,      *)
(* checkNotPushing, checkNotOnGitHub, pushCheck, pushStart, candidate,     *)
(* pushEnd, recordPushGo, pushed, takeCarried) and src/loop.ts             *)
(* (pushToWake, tick). The Main side copies the isomux-main skill (merge   *)
(* report, Release with main open, Revert on rejection, Push) and          *)
(* scripts/push.sh. Each operator names what it copies.                    *)
(*                                                                         *)
(* A commit is its index in main, or LateBase + its index in late for one  *)
(* on the candidate. A seq is the app's report order.                      *)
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
    MaxLate,     \* commits on the release candidate (0: no release)
    OwnReverts,  \* TRUE: Main may revert a task that Nil did not reject
    MaxDefer,    \* wakes Main lets pass (a restart waits) and failed git pushes
    Bugs,        \* past bugs put back (README "Teeth")
    KnownGaps    \* gaps the model excuses (README "Gaps")

NoItem == [none |-> TRUE]
NoU == [none |-> TRUE]
NoRep == [none |-> TRUE]
NoCand == [none |-> TRUE]
Inf == 1000
LateBase == 50   \* a commit above it is late[commit - LateBase]
LateSeq == 500   \* LATE: after every seq of main, before Inf
PushedSeq == 1   \* the seq of a push point that is on origin/main already
                 \* (0 in the code); reports start after it

VARIABLES
    \* Git.
    main,       \* Seq of [k |-> "merge"|"revert"|"bring", t |-> task,
                \* of |-> commits]; a bring is the merge of the candidate:
                \* of holds the late commits it adds
    origin,     \* the commit of main origin/main is at (0: none)
    late,       \* Seq of [k |-> "merge"|"revert", t, of, anc |-> the late
                \* commits it contains, itself too]: made on candX
    candX,      \* the commit of main the candidate starts at, 0 if none
    originL,    \* the late commits origin/main has from a candidate's push
    \* The loop app (signoff.json and timers.json).
    items,      \* [Tasks -> item or NoItem]; an item's sd field is a ghost
    unpushed,   \* [Tasks -> [c, s, l, first, parts, nomark, signed] or NoU]
                \* l: the commit on the candidate of a late fix, else 0; until
                \* main has it, c is l and s is LateSeq
    shas,       \* SUBSET [c, s]: every sha Main reported since the last push
    seqN,       \* State.seq
    spans,      \* SUBSET [from, to, t, late, of]: t, late (the reverts on the
                \* candidate) and of only for a revert made there; to is
                \* LateSeq until main has it
    landed,     \* [Tasks -> late commits a candidate's push took]
    lastPushGo, \* the commit of the last Push button go, 0 if none
    pushWoken,  \* the push point the tick last woke Main for (wakeOnce only)
    pushing,    \* the seq of Main's push in flight (pushStart), 0 if none
    cand,       \* [as, names, h]: the candidate Main's push unit pushes and
                \* the tasks it names; h: the seq push-start answered (0: the
                \* app has no record of it), or NoCand
    \* The board: the Sign-off changes task.
    editsBoard, \* "unfiled", "open", "done", "obsolete"
    \* Isomux Main.
    rep,        \* a merge or revert Main made and has not reported yet
    refused,    \* SUBSET [t, c]: reports of reverts the app refused
    wake,       \* a push wake waits in Main's queue
    target,     \* the sha Main's push unit pushes, 0 if none
    \* Counters.
    posts, undos, defers,
    \* Ghosts: what Nil decided, by commit.
    cleared,    \* merges Nil approved (an undo takes them back) or "none"
    rejectedG,  \* merges Nil rejected (an undo takes them back)
    holdG,      \* [c, e]: Nil's comments on merge c filed changes task e
    grant       \* [Tasks -> merges]: what the item's standing approval cleared

lateRest == <<late, candX, originL, landed, cand>>
lateVars == <<lateRest, refused>>

vars == <<main, origin, items, unpushed, shas, seqN, spans, lastPushGo,
          pushWoken, pushing, editsBoard, rep, wake, target, posts, undos, defers,
          cleared, rejectedG, holdG, grant, lateVars>>

-----------------------------------------------------------------------------
(* Helpers *)

Max(S) == CHOOSE x \in S : \A y \in S : y <= x
Min(S) == CHOOSE x \in S : \A y \in S : x <= y

MergesOf(t) == {c \in 1..Len(main) : main[c].k = "merge" /\ main[c].t = t}

LateIds == {LateBase + i : i \in 1..Len(late)}
Anc(l) == late[l - LateBase].anc
Entry(x) == IF x > LateBase THEN late[x - LateBase] ELSE main[x]
\* The late commits main has at commit hi.
BroughtBy(hi) == UNION {main[b].of : b \in {x \in 1..hi : main[x].k = "bring"}}

\* A tree is the set of commits it holds: main up to hi, what its bring
\* commits hold, and the late commits L.
Tree(hi, L) == (1..hi) \cup BroughtBy(hi) \cup L
MainT == Tree(Len(main), {})
OriginT == Tree(origin, originL)
\* The candidate with the tip l (0: its start).
CandT(l) == Tree(candX, IF l = 0 THEN {} ELSE Anc(l))

RevertedIn(c, T) == \E x \in T : Entry(x).k = "revert" /\ c \in Entry(x).of
\* A merge whose change is in the tree.
Effective(c, T) == c \in T /\ ~RevertedIn(c, T)
LateOf(t) == {l \in LateIds : Entry(l).k = "merge" /\ Entry(l).t = t}
\* The fixes of t a bring commit of main adds.
FixesOf(t, c) ==
    IF c \in 1..Len(main) /\ main[c].k = "bring" THEN LateOf(t) \cap main[c].of ELSE {}

HasItem(t) == items[t] /= NoItem
HasU(t) == unpushed[t] /= NoU


\* signoffState
State(t) ==
    IF ~HasItem(t) \/ items[t].mc = 0 THEN "unmerged"
    ELSE IF items[t].dec = "none" THEN "waiting"
    ELSE items[t].dec

\* partsOf: every unpushed merge of the task.
Parts(u) == IF u.parts /= {} THEN u.parts ELSE {[c |-> u.c, s |-> u.s, l |-> u.l]}

\* setParts: the record of a task's unpushed merges; its own fields are the
\* last one in push order.
MkU(P, nomark, signed) ==
    LET last == CHOOSE p \in P : \A q \in P :
                    q.s < p.s \/ (q.s = p.s /\ q.l <= p.l)
        many == Cardinality(P) > 1
    IN [c |-> last.c, s |-> last.s, l |-> last.l,
        first |-> IF many THEN Min({p.s : p \in P}) ELSE 0,
        parts |-> IF many THEN P ELSE {},
        nomark |-> nomark, signed |-> signed]

\* A part of a late fix that main does not have.
Unsettled(p) == p.l /= 0 /\ p.s = LateSeq

\* changeOf: the commit that holds a merge's own change.
ChangeOf(c, l) == IF l /= 0 /\ "changeOfOff" \notin Bugs THEN l ELSE c

\* pushedMerge: the item's merge is none of its task's unpushed merges
\* (lastPartOnly: only the last one).
PushedMerge(t) ==
    HasItem(t) /\ items[t].mc /= 0
    /\ ~(HasU(t) /\ IF "lastPartOnly" \in Bugs
                    THEN unpushed[t].c = items[t].mc
                    ELSE \E p \in Parts(unpushed[t]) : p.c = items[t].mc)

\* coveredCommits: the item's covered merges, its task's unpushed parts and
\* its merge (u: the task's unpushed record, mc and ml: the item's merge).
CovOf(cov, u, mc, ml) ==
    cov \cup (IF u /= NoU THEN {ChangeOf(p.c, p.l) : p \in Parts(u)} ELSE {})
        \cup (IF mc /= 0 THEN {ChangeOf(mc, ml)} ELSE {})
CoveredC(t) == CovOf(items[t].cov, unpushed[t], items[t].mc, items[t].ml)

\* holdSeq: the item's merge, or its task's earliest unpushed merge.
HoldSeq(t) ==
    IF HasU(t) /\ unpushed[t].first /= 0
    THEN Min({unpushed[t].first, items[t].m})
    ELSE items[t].m

\* The merges an item covers, as the app holds them: its task's merges not
\* on origin, from the earliest one the item holds back (HoldSeq) up to the
\* item's merge, and its late fixes not on origin. A merge an earlier item
\* took to a push go is not one.
Covered(t) ==
    {c \in MergesOf(t) :
        /\ c <= items[t].mc
        /\ c > origin
        /\ \E x \in shas : x.c = c /\ x.s >= HoldSeq(t)}
    \cup (IF HasU(t)
          THEN (({p.l : p \in Parts(unpushed[t])} \ {0})
                \cup UNION {FixesOf(t, p.c) : p \in {q \in Parts(unpushed[t]) : q.l = 0}})
               \ OriginT
          ELSE {})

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

\* The app has a push of a candidate in its state.pushing (as, carries).
AppCand == cand /= NoCand /\ cand.names /= {} /\ cand.h /= 0

\* The tree of a commit. git merge-tree (undone) answers "yes" for a merge
\* the tree has and reverts, else "no". Its "unknown" (the lines changed
\* again) is not modelled.
TreeOf(x) == IF x > LateBase THEN CandT(x) ELSE Tree(x, {})
Undone(x, o) == RevertedIn(o, TreeOf(x))

\* Rejected merges of t that main has no revert for: the revert is only on
\* the candidate (late), or it left the candidate (late is empty).
OpenSpans(t) == {sp \in spans : sp.t = t /\ sp.to = LateSeq}
\* stillIn: the reported commits of the revert do not undo all it is for.
\* bug: the mutant that drops this check at one call site.
StillIn(sp, bug) ==
    /\ "revertTakesAll" \notin Bugs /\ bug \notin Bugs
    /\ \E o \in sp.of : \A x \in sp.late : ~Undone(x, o)

\* The span of a revert in main. t and of only name late fixes.
MainSpan(t, from, to, of) ==
    LET l == of \cap LateIds
    IN [from |-> from, to |-> to, t |-> IF l = {} THEN "" ELSE t, late |-> {}, of |-> l]

\* closeSpans: a revert on the candidate ends its rejection at the first main
\* commit in sh that has all of it (spanClosesEarly: at any).
CloseSpans(S, sh) ==
    LET has(sp, x) == sp.late \subseteq TreeOf(x.c) \/ "spanClosesEarly" \in Bugs
        new == CHOOSE x \in sh : \A y \in sh : y.s <= x.s
    IN {IF sp.to = LateSeq /\ sp.late /= {} /\ sh /= {} /\ has(sp, new)
              /\ ~StillIn(sp, "partCloses")
        THEN [sp EXCEPT !.to = Min({x.s : x \in {y \in sh : has(sp, y)}})]
        ELSE sp : sp \in S}

\* endPart: an open rejection ends for the merges in hit; the rest stays open
\* from the first main commit in sh that has one of them (placeOf).
Place(o, sh) ==
    LET hits == {x \in sh : o \in TreeOf(x.c)}
    IN IF hits = {} THEN LateSeq ELSE Min({x.s : x \in hits})
EndPart(sp, hit, to, revs, sh) ==
    {[sp EXCEPT !.of = hit, !.to = to, !.late = revs]}
    \cup (IF sp.of = hit THEN {}
          ELSE {[sp EXCEPT !.of = @ \ hit,
                           !.from = Min({Place(o, sh) : o \in sp.of \ hit})]})
\* closeBy: a revert made in main ends the open rejections of t, but only
\* for the merges it undoes.
CloseBy(S, t, c, to, sh) ==
    UNION {LET hit == {o \in sp.of : o \in TreeOf(c) /\ Undone(c, o)}
           IN IF sp.t = t /\ sp.to = LateSeq /\ hit /= {}
              THEN EndPart(sp, hit, to, sp.late, sh) ELSE {sp} : sp \in S}

\* settle: when main's commit c is recorded at the seq s, an item that stands
\* on a merge with no place in main's order (a late fix, or a rejected merge
\* that is on origin/main) moves to c if c has it, and an open rejection of
\* such a merge holds main back from s.
SettleI(I, c, s) ==
    IF I /= NoItem /\ I.mc /= 0 /\ I.m = LateSeq /\ ChangeOf(I.mc, I.ml) \in Tree(c, {})
       /\ "settleKeepsItem" \notin Bugs
    THEN [I EXCEPT !.mc = c, !.m = s, !.ml = ChangeOf(I.mc, I.ml)]
    ELSE I
SettleS(S, c, s) ==
    IF "settleOff" \in Bugs THEN S
    ELSE {IF sp.from = LateSeq /\ sp.of \cap Tree(c, {}) /= {} THEN [sp EXCEPT !.from = s]
          ELSE sp : sp \in S}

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

\* lifted: the spans whose revert a candidate carries.
InSpan(s, lifted) ==
    "noSpans" \notin Bugs /\ \E sp \in spans \ lifted : sp.from <= s /\ s < sp.to

\* bestPoint: the seq of the newest sha Main may push below the limit, or 0.
BestSeq(limit, lifted) ==
    LET can == {x.s : x \in {y \in shas : y.s < limit /\ ~InSpan(y.s, lifted)}}
    IN IF can = {} THEN 0 ELSE Max(can)

\* The edits holds: one round adds every approved item a changes task
\* holds back. A round adds at least one task or none, so as many rounds
\* as tasks reach the end (the code repeats until none is added). cap:
\* holdBacks' cap, the seq just past the sha push-start checks (Inf for the
\* push point). A changes task merged after the point that really goes out
\* holds its item back; that point can be far below the first blocker, before
\* a rejected merge (firstBlocker: compared with the blocker). whole: the
\* tasks whose fix goes out whole with a candidate.
Step(B, cap, whole, lifted) ==
    LET limit == Min({cap, Lowest(B)})
        at == BestSeq(limit, lifted)
    IN B \cup {[t |-> x, s |-> HoldSeq(x)] :
             x \in {y \in Tasks :
                    /\ State(y) = "approved"
                    /\ HasU(y)
                    /\ ~\E b \in B : b.t = y
                    /\ \E e \in Holds(y) \ whole :
                         IF ~HasU(e) THEN ~Closed(e)
                         ELSE IF unpushed[e].s = LateSeq THEN "lateEditsPass" \notin Bugs
                         ELSE IF "firstBlocker" \in Bugs THEN limit <= unpushed[e].s
                         ELSE unpushed[e].s > at}}

RECURSIVE Steps(_, _, _, _, _)
Steps(n, B, cap, whole, lifted) ==
    IF n = 0 THEN B
    ELSE Steps(n - 1, Step(B, cap, whole, lifted), cap, whole, lifted)

\* A late fix is in no push point, so its item holds none back. LateSeq is
\* above every seq, so the filter changes only the list the app shows.
BlockersAt(cap, whole, lifted) ==
    LET B == IF "noEditsHold" \in Bugs THEN Base
             ELSE Steps(Cardinality(Tasks), Base, cap, whole, lifted)
    IN {b \in B : b.s /= LateSeq}

Blockers == BlockersAt(Inf, {}, {})

\* pushable: before every blocker and outside every span.
Pushable(s) == s < Lowest(Blockers) /\ ~InSpan(s, {})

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

\* record(taskId, commit): the task's unpushed merge. An earlier merge not
\* pushed stays held with this one (first), unless it is marked "none" or
\* signed. A late fix stays in any case (noneDropsLate: not).
WithPart(u, part, nomark) ==
    LET held == "noFirst" \notin Bugs /\ u /= NoU /\ ~u.nomark /\ ~u.signed
        kept == IF u = NoU THEN {}
                ELSE {p \in Parts(u) : held \/ (p.l /= 0 /\ "noneDropsLate" \notin Bugs)}
    IN MkU(kept \cup {part}, nomark, FALSE)

\* A merge in main gets a new seq. A late one has no place in main's order
\* and is no push point (lateIsPoint: it is one).
Record(t, c, nomark) ==
    LET s == seqN + 1
        isLate == c > LateBase
    IN /\ IF isLate /\ "lateIsPoint" \notin Bugs THEN UNCHANGED <<seqN, shas>>
          ELSE seqN' = s /\ shas' = shas \cup {[c |-> c, s |-> s]}
       /\ unpushed' = [unpushed EXCEPT ![t] =
             WithPart(@, IF isLate THEN [c |-> c, s |-> LateSeq, l |-> c]
                         ELSE [c |-> c, s |-> s, l |-> 0], nomark)]

\* pushed(commit): every merge and revert reported up to it is pushed, and
\* the approved items it takes leave the list. Of a task merged in parts,
\* the parts it took are pushed; the rest stay held together.
Rest(u, h) == {p \in Parts(u) : p.s > h}
PushedU(h) ==
    [t \in Tasks |->
        IF ~HasU(t) THEN NoU
        ELSE IF unpushed[t].s <= h THEN NoU
        ELSE IF unpushed[t].first /= 0 /\ unpushed[t].first <= h
        THEN MkU(Rest(unpushed[t], h), unpushed[t].nomark, unpushed[t].signed)
        ELSE unpushed[t]]
PushedI(h) ==
    IF "noPushStart" \in Bugs THEN items
    ELSE [t \in Tasks |-> IF State(t) = "approved" /\ items[t].m <= h
                          THEN NoItem ELSE items[t]]

\* keepParts: V, the task's unpushed merges that stay; the item moves to the
\* last of them. A rejected item with none left stands on a merge that is on
\* origin/main and not in main yet.
KeepI(I, V, cov) ==
    IF I = NoItem THEN I
    ELSE IF I.mc = 0 \/ (V /= NoU /\ \E p \in Parts(V) : p.c = I.mc) THEN I
    ELSE IF V /= NoU THEN [I EXCEPT !.mc = V.c, !.m = V.s, !.ml = V.l]
    ELSE IF I.dec = "rejected" /\ cov /= {}
    THEN [I EXCEPT !.mc = Max(cov), !.m = LateSeq, !.ml = Max(cov)]
    ELSE [I EXCEPT !.mc = 0, !.m = 0, !.ml = 0]
KeepU(U, P) == IF P = {} THEN NoU ELSE MkU(P, U.nomark, U.signed)

\* takeCarried: of a task the candidate names, the fixes in it are pushed.
\* U, I: the task's unpushed record and item after pushed's own steps; F:
\* the candidate's tree.
TookOf(U, F) == IF U = NoU THEN {} ELSE {p \in Parts(U) : p.l /= 0 /\ p.l \in F}
CarriedU(U, F) == IF U = NoU THEN U ELSE KeepU(U, Parts(U) \ TookOf(U, F))
CarriedI(U, I, F) ==
    LET V == CarriedU(U, F)
    IN IF U = NoU \/ I = NoItem THEN I
       ELSE IF V /= NoU THEN KeepI(I, V, I.cov)
       ELSE IF I.mc /= 0 /\ I.dec = "approved" THEN NoItem ELSE I

\* A plain push report: the push point's sha.
PushedPoint(c) ==
    LET hits == {x \in shas : x.c = c}
    IN IF hits = {} THEN UNCHANGED <<items, unpushed, shas, spans, landed>>
       ELSE LET h == Max({x.s : x \in hits})
            IN /\ unpushed' = PushedU(h)
               /\ shas' = {x \in shas : x.s > h}
               /\ spans' = {sp \in spans : sp.to > h}
               /\ items' = PushedI(h)
               /\ UNCHANGED landed

\* The report of a candidate's push: also the fixes and reverts of the named
\* tasks leave every list (carriedStays: not, as after LoseCand).
PushedCand(c) ==
    LET h == IF \E x \in shas : x.c = c THEN ShaSeq(c) ELSE cand.h
        F == CandT(cand.as)
        car == IF "carriedStays" \in Bugs THEN {} ELSE cand.names
        gone == {sp \in spans : /\ sp.t \in car /\ sp.late /= {} /\ sp.late \subseteq F
                                /\ ~StillIn(sp, "partTaken")}
        U == PushedU(h)
        I == PushedI(h)
    IN /\ unpushed' = [t \in Tasks |-> IF t \in car THEN CarriedU(U[t], F) ELSE U[t]]
       /\ items' = [t \in Tasks |-> IF t \in car THEN CarriedI(U[t], I[t], F) ELSE I[t]]
       /\ shas' = {x \in shas : x.s > h}
       /\ spans' = {sp \in spans \ gone : sp.to > h}
       /\ landed' = IF "landedForgotten" \in Bugs THEN landed
                    ELSE [t \in Tasks |->
                            IF t \notin car THEN landed[t]
                            ELSE landed[t] \cup {p.l : p \in TookOf(U[t], F)}
                                 \cup UNION {sp.late : sp \in {x \in gone : x.t = t}}]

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
                   rejectedG, holdG, grant,
                   lateVars>>

\* Gap lostReport excused: Main reports each merge and revert before its
\* next step (the isomux-main skill's rule). Left out, a cut turn loses
\* the report.
LoseReport ==
    /\ "lostReport" \notin KnownGaps
    /\ rep /= NoRep
    /\ rep' = NoRep
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

\* POST /api/signoff/:taskId/merged (merged): a new merge. The item, if
\* any, moves to it (rejectedStays: not a rejected one). An approval goes
\* back to waiting: Nil did not approve this merge. The item keeps its
\* changes tasks. A rejection stays and covers the new merge.
\*
\* A late fix is reported the same way (rep.c is a late commit); its task
\* closes when main has it.
ReportMerged ==
    /\ rep /= NoRep /\ rep.k = "merge"
    /\ LET t == rep.t
           c == rep.c
           moves == HasItem(t) /\ ("rejectedStays" \notin Bugs \/ State(t) /= "rejected")
           isLate == c > LateBase
           I == IF isLate THEN items ELSE [x \in Tasks |-> SettleI(items[x], c, seqN + 1)]
       IN /\ Record(t, c, t \in NoneTasks)
          /\ rejectedG' = IF moves /\ State(t) = "rejected" THEN rejectedG \cup {c}
                          ELSE rejectedG
          /\ items' =
               IF moves
               THEN LET i == I[t]
                        reset == i.dec = "approved" /\ "keepDecision" \notin Bugs
                        \* covered before the move keeps the merge it leaves
                        \* (mergedDropsCovered: not taken), then after it.
                        before == IF "mergedDropsCovered" \in Bugs THEN i.cov
                                  ELSE CovOf(i.cov, unpushed'[t], i.mc, i.ml)
                        \* The last in push order: a late fix stays behind a
                        \* merge in main.
                        u == unpushed'[t]
                    IN [I EXCEPT ![t] =
                          [i EXCEPT !.mc = u.c, !.ml = u.l, !.m = u.s,
                                    !.dec = IF reset THEN "none" ELSE i.dec,
                                    !.edits = IF reset THEN "" ELSE i.edits,
                                    !.holds = IF reset THEN Holds(t) ELSE i.holds,
                                    !.cov = CovOf(before, u, u.c, u.l),
                                    !.sd = IF i.dec = "rejected" THEN i.sd \cup {c}
                                           ELSE i.sd]]
               ELSE I
          \* Main marks the task done; the changes task closes with its merge.
          /\ editsBoard' = IF t = EditsTask /\ c < LateBase THEN "done"
                           ELSE editsBoard
          /\ spans' = CloseSpans(IF isLate THEN spans ELSE SettleS(spans, c, seqN + 1), shas')
    /\ rep' = NoRep
    /\ UNCHANGED <<main, origin, lastPushGo, pushWoken, pushing, wake, target,
                   posts, undos, defers, cleared, holdG, grant, lateVars>>

\* merged() again with the same commit: the item came after the report.
ReReport(t) ==
    /\ rep = NoRep
    /\ HasU(t) /\ HasItem(t) /\ items[t].mc = 0
    \* Main reports it again when push.blockers names it "noitem".
    /\ ~unpushed[t].nomark /\ ~unpushed[t].signed
    /\ items' = [items EXCEPT ![t].mc = unpushed[t].c, ![t].m = unpushed[t].s,
                              ![t].ml = unpushed[t].l,
                              ![t].cov = CovOf(items[t].cov, unpushed[t],
                                               unpushed[t].c, unpushed[t].l)]
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

\* What Main has to revert of t in the tree T: every merge a rejected item
\* covers, pushed ones too (revertText, and items[].covered as Main reads it
\* then), and the rejected merges with no revert there: whose revert left the
\* candidate, or is not whole yet. onCand: T is the candidate's tree. In main,
\* a revert begun on the candidate goes on once main has what was made there.
AskedIds(t) ==
    IF ~(HasItem(t) /\ items[t].dec = "rejected" /\ items[t].rev = "sent") THEN {}
    ELSE IF "revertLast" \in Bugs THEN {items[t].mc}
    ELSE IF "revertUnpushedOnly" \in Bugs
    THEN CovOf({}, unpushed[t], items[t].mc, items[t].ml)
    ELSE CoveredC(t)
SpanIds(t, onCand) ==
    {sp.of : sp \in {x \in OpenSpans(t) : onCand \/ x.late \subseteq MainT}}
NotReverted(t, ids, T) ==
    {c \in T \cap (ids \cup UNION {FixesOf(t, c) : c \in ids}) : ~RevertedIn(c, T)}
ToRevert(t, T, onCand) ==
    NotReverted(t, AskedIds(t) \cup UNION SpanIds(t, onCand), T)

\* Revert on rejection, once Main got the request: one revert commit for all
\* rejections of the task, or one for each.
Revert(t) ==
    /\ rep = NoRep
    /\ \E ids \in {AskedIds(t) \cup UNION SpanIds(t, FALSE), AskedIds(t)}
                  \cup SpanIds(t, FALSE) :
         LET of == NotReverted(t, ids, MainT)
         IN /\ of /= {}
            /\ main' = Append(main, [k |-> "revert", t |-> t, of |-> of])
    /\ rep' = [t |-> t, c |-> Len(main) + 1, k |-> "revert"]
    /\ UNCHANGED <<origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, wake, target, posts, undos, defers,
                   cleared, rejectedG, holdG, grant, lateVars>>

\* A revert Nil did not ask for: the task leaves main as a whole. The app
\* refuses the report while the task has a late fix that is not in main.
OwnRevert(t) ==
    LET of == {c \in MergesOf(t) : /\ HasU(t) /\ ~RevertedIn(c, MainT)
                                   /\ \E p \in Parts(unpushed[t]) : p.c = c}
              \cup (IF HasU(t) THEN {p.l : p \in Parts(unpushed[t])} \cap MainT ELSE {})
    IN /\ OwnReverts
       /\ rep = NoRep
       /\ Len(main) < MaxLen
       /\ of /= {} /\ State(t) /= "rejected" /\ OpenSpans(t) = {}
       /\ ~\E p \in Parts(unpushed[t]) : Unsettled(p)
       /\ main' = Append(main, [k |-> "revert", t |-> t, of |-> of])
       /\ rep' = [t |-> t, c |-> Len(main) + 1, k |-> "revert"]
       /\ UNCHANGED <<origin, items, unpushed, shas, seqN, spans, lastPushGo,
                      pushWoken, pushing, editsBoard, wake, target, posts, undos,
                      defers, cleared, rejectedG, holdG, grant, lateVars>>

\* undoes: the merges of the open rejection sp that the revert c undoes. For
\* a commit on the candidate, only those no reported commit there undoes yet.
HitBy(sp, c) ==
    {o \in sp.of : /\ o \in TreeOf(c) /\ Undone(c, o)
                   /\ ~(c > LateBase /\ \E x \in sp.late : Undone(x, o))}
Hits(t, c) == {sp \in OpenSpans(t) : HitBy(sp, c) /= {}}
\* addTo: a revert on the candidate is one more commit of each of them.
AddTo(S, t, c) ==
    UNION {IF sp \notin Hits(t, c) THEN {sp}
           ELSE IF sp.late /= {} THEN {[sp EXCEPT !.late = @ \cup {c}]}
           ELSE EndPart(sp, HitBy(sp, c), LateSeq, {c}, shas) : sp \in S}
\* The rejected item takes the revert c when c undoes one of its merges, or
\* undoes none of an open rejection either (revertItemFirst: always, and an
\* open rejection then gets nothing on the candidate).
TakesItem(t, c) ==
    /\ State(t) = "rejected"
    /\ \/ "revertItemFirst" \in Bugs
       \/ Hits(t, c) = {}
       \/ \E o \in CoveredC(t) : o \in TreeOf(c) /\ Undone(c, o)

\* reverted, for a rejected item (revertItem): the revert c covers only the
\* merges below it, and in main only those it undoes, if it undoes any
\* (revertBelowAll: all below it); while others are left, the item stays
\* rejected for them (revertTakesAll: c counts for all). It gets a span of its
\* own.
RevertItem(t, c) ==
    LET isLate == c > LateBase
        s == seqN + 1
        sh == IF isLate THEN shas ELSE shas \cup {[c |-> c, s |-> s]}
        all == "revertTakesAll" \in Bugs
        below == CoveredC(t) \cap TreeOf(c)
        gone == {o \in below : Undone(c, o)}
        of == IF all THEN CoveredC(t)
              ELSE IF isLate \/ gone = {} \/ "revertBelowAll" \in Bugs THEN below
              ELSE gone
        rest == CoveredC(t) \ of
        I == IF isLate THEN items ELSE [x \in Tasks |-> SettleI(items[x], c, s)]
        mine == IF HasU(t) THEN {p.s : p \in {q \in Parts(unpushed[t]) :
                                              ChangeOf(q.c, q.l) \in of}} ELSE {}
        from == IF rest /= {} THEN Min({LateSeq} \cup mine) ELSE HoldSeq(t)
        V == IF HasU(t) THEN KeepU(unpushed[t], {p \in Parts(unpushed[t]) :
                                                  ChangeOf(p.c, p.l) \notin of})
             ELSE NoU
    IN /\ shas' = sh
       /\ seqN' = IF isLate THEN seqN ELSE s
       /\ spans' = IF isLate
                   THEN (IF "revertItemFirst" \in Bugs THEN spans ELSE AddTo(spans, t, c))
                        \cup {[from |-> from, to |-> LateSeq, t |-> t,
                               late |-> {c}, of |-> of]}
                   ELSE CloseBy(CloseSpans(SettleS(spans, c, s), sh), t, c, s, sh)
                        \cup {MainSpan(t, from, s, of)}
       /\ unpushed' = [unpushed EXCEPT ![t] = IF rest = {} THEN NoU ELSE V]
       \* begun: no undo any more, but the request for the rest still goes out.
       /\ items' = [I EXCEPT ![t] =
                      IF rest = {} THEN NoItem
                      ELSE KeepI([@ EXCEPT !.cov = rest, !.sd = @ \ of,
                                           !.rev = IF @ = "held" THEN "begun" ELSE @],
                                 V, rest)]

\* The code before 7a6d1659 (revertJoins): while a revert of the task was
\* only on the candidate, a second rejection's revert joined its span, and
\* the item stayed.
RevertJoins(t, c) ==
    LET isLate == c > LateBase
        s == seqN + 1
        open == OpenSpans(t)
    IN /\ shas' = IF isLate THEN shas ELSE shas \cup {[c |-> c, s |-> s]}
       /\ seqN' = IF isLate THEN seqN ELSE s
       /\ spans' = (spans \ open) \cup
             {IF isLate THEN [sp EXCEPT !.late = @ \cup {c}] ELSE [sp EXCEPT !.to = s] :
                sp \in open}
       /\ UNCHANGED <<unpushed, items>>

\* The rejections of t that a late commit c joins when it undoes nothing: one
\* whose revert is not whole yet, else any (the code takes the newest).
Joins(t) ==
    LET known == {sp \in spans : sp.t = t /\ sp.late /= {}}
        part == {sp \in known : StillIn(sp, "")}
    IN IF part /= {} THEN part ELSE known

\* The app answers 400 to a report of a revert: it is on no merge Nil
\* rejected, a late fix he rejected is not below it, it is a commit of main
\* that undoes no rejected merge, beside a candidate, it undoes nothing of an
\* open rejection, or the task has a late fix that main does not have.
Refuses(t, c) ==
    LET isLate == c > LateBase
        of == CoveredC(t) \cap TreeOf(c)
        parts == IF HasU(t) THEN Parts(unpushed[t]) ELSE {}
    IN /\ "revertTakesAll" \notin Bugs
       /\ IF TakesItem(t, c)
          THEN \/ of = {}
               \/ isLate /\ \E p \in parts : Unsettled(p) /\ p.l \notin TreeOf(c)
               \/ /\ ~isLate /\ (OpenSpans(t) /= {} \/ \E p \in parts : p.l /= 0)
                  /\ \A o \in of : ~Undone(c, o)
          ELSE IF isLate
          THEN Hits(t, c) = {} /\ ~\E sp \in Joins(t) : sp.of \subseteq TreeOf(c)
          ELSE IF OpenSpans(t) /= {} THEN Hits(t, c) = {}
          ELSE \E p \in parts : Unsettled(p)

\* The code joins c to the newest of Joins and refuses it when that one has a
\* merge that is not below c. The model does not know the newest, so it may
\* refuse when any has one.
MayRefuse(t, c) ==
    /\ c > LateBase /\ ~TakesItem(t, c) /\ Hits(t, c) = {}
    /\ \E sp \in Joins(t) : ~(sp.of \subseteq TreeOf(c))

\* POST /api/signoff/:taskId/reverted (reverted) with a commit of main or of
\* the candidate. A commit of main the app has already gets no new seq.
Reverted(t, c) ==
    LET known == \E x \in shas : x.c = c
        s == IF known THEN ShaSeq(c) ELSE seqN + 1
        sh == shas \cup {[c |-> c, s |-> s]}
    IN IF "revertJoins" \in Bugs /\ OpenSpans(t) /= {}
       THEN RevertJoins(t, c)
       ELSE IF TakesItem(t, c) THEN RevertItem(t, c)
       ELSE IF c > LateBase
       \* A revert on the candidate of merges that have none there now, or one
       \* more commit of a revert.
       THEN /\ IF Hits(t, c) /= {}
               THEN spans' = CloseSpans(AddTo(spans, t, c), shas)
               ELSE \E sp \in Joins(t) :
                      /\ sp.of \subseteq TreeOf(c)
                      /\ spans' = CloseSpans((spans \ {sp}) \cup
                                             {[sp EXCEPT !.late = @ \cup {c}]}, shas)
            /\ UNCHANGED <<seqN, shas, unpushed, items>>
       ELSE IF OpenSpans(t) /= {}
       THEN /\ seqN' = IF known THEN seqN ELSE s
            /\ shas' = sh
            /\ spans' = CloseBy(CloseSpans(IF known THEN spans ELSE SettleS(spans, c, s), sh),
                                t, c, s, sh)
            /\ items' = IF known THEN items
                        ELSE [x \in Tasks |-> SettleI(items[x], c, s)]
            /\ UNCHANGED unpushed
       \* Nil did not ask for it: no push point may take the merge without the
       \* revert (ownRevertNoSpan: one may).
       ELSE LET n == seqN + 1
            IN /\ seqN' = n
               /\ shas' = shas \cup {[c |-> c, s |-> n]}
               /\ spans' = CloseSpans(
                     IF HasU(t) /\ "ownRevertNoSpan" \notin Bugs
                     THEN SettleS(spans, c, n) \cup {MainSpan(t,
                            IF unpushed[t].first /= 0 THEN unpushed[t].first
                            ELSE unpushed[t].s, n, {})}
                     ELSE SettleS(spans, c, n), shas')
               /\ unpushed' = [unpushed EXCEPT ![t] = NoU]
               \* Nothing of it is left to sign off: the item waits for the
               \* task's next merge (ownRevertKeepsItem: not).
               /\ LET I == [x \in Tasks |-> SettleI(items[x], c, n)]
                  IN items' = IF ~HasItem(t) \/ items[t].mc = 0
                                 \/ "ownRevertKeepsItem" \in Bugs THEN I
                              ELSE [I EXCEPT ![t] =
                                   [mc |-> 0, m |-> 0, ml |-> 0, dec |-> "none",
                                    rev |-> "none", edits |-> "", holds |-> Holds(t),
                                    cov |-> {}, sd |-> {}]]

\* A refused report stays open: Main sends it again when the app takes it.
ReportReverted ==
    /\ \/ /\ rep /= NoRep /\ rep.k = "revert"
          /\ rep' = NoRep
          /\ \/ /\ Refuses(rep.t, rep.c) \/ MayRefuse(rep.t, rep.c)
                /\ refused' = refused \cup {[t |-> rep.t, c |-> rep.c]}
                /\ UNCHANGED <<seqN, shas, spans, unpushed, items>>
             \/ /\ ~Refuses(rep.t, rep.c)
                /\ Reverted(rep.t, rep.c) /\ UNCHANGED refused
          \* Main reopens the task as ready.
          /\ editsBoard' = IF rep.t = EditsTask THEN "open" ELSE editsBoard
       \/ /\ rep = NoRep
          /\ \E x \in refused :
               /\ ~Refuses(x.t, x.c) /\ ~MayRefuse(x.t, x.c)
               /\ Reverted(x.t, x.c)
               /\ refused' = refused \ {x}
          /\ UNCHANGED <<rep, editsBoard>>
    /\ UNCHANGED <<main, origin, lastPushGo, pushWoken, pushing, wake,
                   target, posts, undos, defers, cleared, rejectedG, holdG, grant,
                   lateRest>>

-----------------------------------------------------------------------------
(* Isomux Main: a release with main open (isomux-main skill). One candidate *)
(* per run. It starts at any commit of main, and a late commit is made on   *)
(* any tip, so a commit can leave the candidate.                            *)

\* A late commit on the tip par (0: the start x of the candidate).
AddLate(k, t, of, x, par) ==
    LET id == LateBase + Len(late) + 1
    IN /\ late' = Append(late, [k |-> k, t |-> t, of |-> of,
                                anc |-> {id} \cup IF par = 0 THEN {} ELSE Anc(par)])
       /\ candX' = x
       /\ rep' = [t |-> t, c |-> id, k |-> k]

\* Where a candidate can start: once, at a commit of main.
Starts == IF candX /= 0 THEN {candX} ELSE 1..Len(main)

\* A late fix. Main reports it before its next step, as a merge.
LateFix(t) ==
    /\ rep = NoRep
    /\ Len(late) < MaxLate
    /\ t = EditsTask => editsBoard = "open"
    /\ ~(HasItem(t) /\ items[t].dec = "rejected")
    /\ \E x \in Starts, par \in {0} \cup LateIds : AddLate("merge", t, {}, x, par)
    /\ cleared' = IF t \in NoneTasks THEN cleared \cup {LateBase + Len(late) + 1}
                  ELSE cleared
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, wake, target, posts, undos,
                   defers, rejectedG, holdG, grant, originL, landed, cand, refused>>

\* Revert on rejection, made on the candidate, of what the candidate has, in
\* one commit or more: Main reports each.
LateRevert(t) ==
    /\ rep = NoRep
    /\ Len(late) < MaxLate
    /\ \E x \in Starts, par \in {0} \cup LateIds :
         LET F == Tree(x, IF par = 0 THEN {} ELSE Anc(par))
         IN \E of \in SUBSET ToRevert(t, F, TRUE) :
              of /= {} /\ AddLate("revert", t, of, x, par)
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant, originL, landed, cand,
                   refused>>

\* POST /api/signoff/:taskId/left (left): the late commit x is not in the
\* candidate any more (made again, or left out). Only x goes; an approved item
\* waits for Nil again for what is left. Main reports it for no commit that
\* origin/main has; the app refuses it for a commit that main has (leftInMain:
\* not), and while a candidate that names the task is in flight.
\* leaveDropsTask, leaveClosesSpan: the report before 7a6d1659 (/reverted with
\* main's last commit), which dropped the task's merges in main too, or read
\* "main has the revert now".
Left(x) ==
    LET t == Entry(x).t
        rspans == {sp \in OpenSpans(t) : x \in sp.late}
        fspans == {sp \in OpenSpans(t) : x \in sp.of}
        isPart == HasU(t) /\ \E p \in Parts(unpushed[t]) : Unsettled(p) /\ p.l = x
        V == IF isPart /\ "leaveDropsTask" \notin Bugs
             THEN KeepU(unpushed[t], {p \in Parts(unpushed[t]) : p.l /= x}) ELSE NoU
        I == items[t]
        approved == I /= NoItem /\ I.dec = "approved"
        back == approved /\ "leaveKeepsApproval" \notin Bugs
        J == KeepI([I EXCEPT !.cov = @ \ {x}, !.sd = @ \ {x},
                             !.dec = IF back THEN "none" ELSE @,
                             !.edits = IF back THEN "" ELSE @,
                             !.holds = IF back THEN Holds(t) ELSE @], V, I.cov \ {x})
    IN /\ rep = NoRep
       /\ x \notin originL
       /\ x \notin MainT \/ "leftInMain" \in Bugs
       /\ ~(pushing /= 0 /\ AppCand /\ t \in cand.names)
       /\ IF "leaveClosesSpan" \in Bugs /\ OpenSpans(t) /= {}
          THEN /\ \E y \in shas : y.c = Len(main)
               /\ spans' = {IF sp \in OpenSpans(t) THEN [sp EXCEPT !.to = ShaSeq(Len(main))]
                            ELSE sp : sp \in spans}
               /\ UNCHANGED <<unpushed, items>>
          ELSE IF rspans /= {}
          \* Main can have the rest of that revert already.
          THEN /\ spans' = LET S == {IF sp \in rspans THEN [sp EXCEPT !.late = @ \ {x}]
                                     ELSE sp : sp \in spans}
                           IN IF "leftNoClose" \in Bugs THEN S ELSE CloseSpans(S, shas)
               /\ UNCHANGED <<unpushed, items>>
          ELSE IF fspans /= {}
          THEN /\ spans' = (spans \ fspans) \cup
                             {[sp EXCEPT !.of = @ \ {x}] :
                                sp \in {y \in fspans : y.of /= {x}}}
               /\ UNCHANGED <<unpushed, items>>
          ELSE /\ isPart
               /\ unpushed' = [unpushed EXCEPT ![t] = V]
               /\ items' = IF I = NoItem THEN items
                           ELSE [items EXCEPT ![t] =
                                   IF J.dec = "rejected" /\ J.mc = 0 THEN NoItem ELSE J]
               /\ UNCHANGED spans
       /\ LET undo == approved /\ unpushed' /= unpushed
              \* What is out, or in a push in flight, Nil approved, and no
              \* report changes that.
              out == OriginT \cup
                     UNION {TreeOf(z.c) :
                              z \in {y \in shas : pushing /= 0 /\ y.s <= pushing}}
          IN /\ cleared' = IF undo THEN cleared \ (grant[t] \ out) ELSE cleared
             /\ grant' = IF undo THEN [grant EXCEPT ![t] = {}] ELSE grant
       /\ UNCHANGED <<main, origin, shas, seqN, lastPushGo, pushWoken, pushing,
                      editsBoard, rep, wake, target, posts, undos, defers,
                      rejectedG, holdG, lateVars>>

\* The merge of the candidate with the tip l into main. Gap lateLeftBack
\* excused: the app has every commit in it, or origin/main has: Main brings
\* none that it reported with /left.
Known(x) ==
    LET t == Entry(x).t
    IN \/ x \in landed[t] \cup originL
       \/ \E sp \in spans : sp.t = t /\ x \in sp.late \cup sp.of
       \/ HasU(t) /\ \E p \in Parts(unpushed[t]) : p.l = x
BringCand(l) ==
    LET new == Anc(l) \ BroughtBy(Len(main))
    IN /\ rep = NoRep
       /\ Len(main) < MaxLen
       /\ new /= {}
       /\ "lateLeftBack" \in KnownGaps => \A x \in new : Known(x)
       /\ main' = Append(main, [k |-> "bring", t |-> "", of |-> new])
       /\ rep' = [t |-> "", c |-> Len(main) + 1, k |-> "bring"]
       /\ UNCHANGED <<origin, items, unpushed, shas, seqN, spans, lastPushGo,
                      pushWoken, pushing, editsBoard, wake, target, posts, undos,
                      defers, cleared, rejectedG, holdG, grant, lateVars>>

\* Main reports the bring commit for each fix (/merged) and revert
\* (/reverted) in it. The first report records the commit and settles all
\* (settle: the late fixes and reverts it contains take its place in main's
\* order, and an approval stays), and the others change nothing more: so one
\* step. fresh: a fix the app does not know as late would be a new merge
\* (freshReverted: one that a revert undoes too).
ReportBring ==
    /\ rep /= NoRep /\ rep.k = "bring"
    /\ LET c == rep.c
           s == seqN + 1
           sh == shas \cup {[c |-> c, s |-> s]}
           in == BroughtBy(c)
           told == {f \in main[c].of : Entry(f).k = "merge"}
           \* A revert the app does not know: its own report follows.
           odd == {t \in Tasks :
                     /\ \E x \in main[c].of : Entry(x).k = "revert" /\ Entry(x).t = t
                     /\ landed[t] \cap main[c].of = {}
                     /\ ~\E sp \in spans : sp.t = t /\ sp.late \cap main[c].of /= {}}
           moves(p) == Unsettled(p) /\ p.l \in in /\ "settleOff" \notin Bugs
           moved(t) == HasU(t) /\ \E p \in Parts(unpushed[t]) : moves(p)
           fresh == {t \in Tasks : ~moved(t) /\ \E f \in told :
                        Entry(f).t = t /\ f \notin landed[t]
                        /\ ("freshReverted" \in Bugs
                            \/ ~\E sp \in spans : sp.t = t /\ f \in sp.of)
                        /\ ~\E x \in landed[t] : x \in main[c].of
                        /\ ~(HasU(t) /\ \E p \in Parts(unpushed[t]) : p.l = f)}
           U == [t \in Tasks |->
                    IF moved(t)
                    THEN MkU({IF moves(p) THEN [c |-> c, s |-> s, l |-> p.l] ELSE p :
                                  p \in Parts(unpushed[t])},
                             unpushed[t].nomark, unpushed[t].signed)
                    ELSE IF t \in fresh
                    THEN WithPart(unpushed[t], [c |-> c, s |-> s, l |-> 0], t \in NoneTasks)
                    ELSE unpushed[t]]
           back(t) == "settleResets" \in Bugs /\ items[t].dec = "approved"
           \* settle: the item that stands on a late fix moves with it.
           settled(t) ==
               LET i == items[t]
                   j == SettleI(i, c, s)
               IN IF j /= i
                  THEN [j EXCEPT !.dec = IF back(t) THEN "none" ELSE @,
                                 !.edits = IF back(t) THEN "" ELSE @,
                                 !.holds = IF back(t) THEN Holds(t) ELSE @]
                  ELSE i
           \* /merged for a fix of t: the item takes the task's last merge.
           again(t) == moved(t) /\ \E f \in told : Entry(f).t = t
           final(t) ==
               LET i == settled(t)
               IN IF i = NoItem \/ ~(again(t) \/ t \in fresh) THEN i
                  ELSE IF again(t) /\ i.dec = "rejected" THEN i
                  ELSE LET reset == t \in fresh /\ i.dec = "approved"
                       IN [i EXCEPT !.mc = U[t].c, !.m = U[t].s, !.ml = U[t].l,
                                    !.dec = IF reset THEN "none" ELSE @,
                                    !.edits = IF reset THEN "" ELSE @,
                                    !.holds = IF reset THEN Holds(t) ELSE @,
                                    !.cov = CovOf(CovOf(@, U[t], i.mc, i.ml),
                                                  U[t], U[t].c, U[t].l)]
       IN /\ seqN' = s
          /\ shas' = sh
          /\ unpushed' = U
          /\ items' = [t \in Tasks |-> final(t)]
          \* A rejected late fix holds main back from here.
          /\ spans' = IF "settleOff" \in Bugs THEN spans
                      ELSE CloseSpans(SettleS(spans, c, s), sh)
          /\ editsBoard' = IF \E f \in told : Entry(f).t = EditsTask /\ ~RevertedIn(f, in)
                           THEN "done"
                           ELSE editsBoard
          /\ refused' = refused \cup {[t |-> t, c |-> c] : t \in odd}
    /\ rep' = NoRep
    /\ UNCHANGED <<main, origin, lastPushGo, pushWoken, pushing, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant, lateRest>>

\* push.sh <X> <F> <task>...: any tip and any names, so what the app does
\* not accept, the app must refuse. Gap lateUnnamed excused: Main names a
\* task (without a name, the app checks X only).
PickCand ==
    /\ target = 0 /\ pushing = 0
    /\ \E l \in LateIds, names \in SUBSET Tasks :
         /\ "lateUnnamed" \in KnownGaps => names /= {}
         /\ ~(candX <= origin /\ Anc(l) \subseteq originL)
         /\ cand' = [as |-> l, names |-> names, h |-> 0]
    /\ target' = candX
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, posts, undos, defers,
                   cleared, rejectedG, holdG, grant, late, candX, originL, landed, refused>>

-----------------------------------------------------------------------------
(* Isomux Main: the push *)

\* What the push unit pushes: a commit of main and late commits.
TMain == IF target > LateBase THEN candX ELSE target
TLate == IF cand /= NoCand THEN Anc(cand.as)
         ELSE IF target > LateBase THEN Anc(target) ELSE {}
\* origin/main has it.
IsOut == origin >= TMain /\ TLate \subseteq originL

\* Push step 1: at a wake, read push.ok and push.sha.
ReadPush ==
    /\ wake /\ target = 0
    /\ wake' = FALSE
    /\ target' = IF PushOK /\ Point > origin THEN Point ELSE 0
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, rep, posts, undos,
                   defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

\* A wake Main lets pass: merged server changes wait for a restart.
Defer ==
    /\ wake /\ target = 0 /\ defers < MaxDefer
    /\ wake' = FALSE
    /\ defers' = defers + 1
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, rep, target, posts,
                   undos, cleared, rejectedG, holdG, grant,
                   lateVars>>

\* pushable for the sha push-start checks: holdBacks with the cap just past
\* it (editsAtPoint: no cap, the push point's holds), then the lowest
\* blocker, without the cap. whole, lifted: what a candidate carries.
PushableAt(h, whole, lifted) ==
    LET B == BlockersAt(IF "editsAtPoint" \in Bugs THEN Inf ELSE h + 1, whole, lifted)
    IN h < Lowest(B) /\ ~InSpan(h, lifted)

\* candidate(): what the push takes on top of the point at seq h. A name
\* alone lifts no hold: the task's fixes past the point are in the candidate
\* and signed off, or its revert is in it, and the candidate has no commit
\* that is not one of them. Only a task with every merge in it ends the wait
\* of an item for its changes task (nameLiftsHold, nameLiftsEdits: any name).
CandFixes(t, h) ==
    IF HasU(t) THEN {p.l : p \in {q \in Parts(unpushed[t]) : q.s > h /\ q.l /= 0}}
    ELSE {}
CandReverts(t) ==
    {sp \in spans : sp.t = t /\ sp.late /= {} /\ sp.late \subseteq CandT(cand.as)}
WholeIn(h) ==
    {t \in cand.names :
        HasU(t) /\ \A p \in Parts(unpushed[t]) :
                      p.s <= h \/ (p.l /= 0 /\ p.l \in CandT(cand.as))}
Lifted ==
    IF "spanCarryAny" \in Bugs THEN {sp \in spans : sp.t \in cand.names}
    ELSE UNION {CandReverts(t) : t \in cand.names}
\* One operator per refusal; each is TRUE when candidate() throws it.
\* A rejected merge outside the candidate waits for its revert in main.
CandRejected ==
    /\ "nameRejected" \notin Bugs
    /\ \E t \in cand.names :
         State(t) = "rejected" /\ CoveredC(t) \cap CandT(cand.as) /= {}
CandPartly ==
    \E t \in cand.names : \E sp \in CandReverts(t) : StillIn(sp, "partInCand")
CandNothing(h) ==
    \E t \in cand.names :
        /\ CandFixes(t, h) = {} /\ CandReverts(t) = {}
        /\ ~("spanCarryAny" \in Bugs /\ \E sp \in spans : sp.t = t)
CandMissing(h) ==
    /\ "nameNotIn" \notin Bugs
    /\ \E t \in cand.names : ~(CandFixes(t, h) \subseteq CandT(cand.as))
CandUnsigned(h) ==
    /\ "nameWaiting" \notin Bugs
    /\ \E t \in cand.names :
         /\ CandFixes(t, h) /= {}
         /\ IF HasItem(t) /\ items[t].mc /= 0
            THEN State(t) /= "approved" /\ ~("nameRejected" \in Bugs /\ State(t) = "rejected")
            ELSE ~unpushed[t].nomark /\ ~unpushed[t].signed
CandEdits(h) ==
    /\ "nameEdits" \notin Bugs
    /\ \E t \in cand.names :
         /\ CandFixes(t, h) /= {}
         /\ \E e \in Holds(t) \ (IF "nameLiftsEdits" \in Bugs THEN cand.names ELSE WholeIn(h)) :
              IF HasU(e) THEN unpushed[e].s > h ELSE ~Closed(e)
CandExtra(h) ==
    /\ "candExtra" \notin Bugs
    /\ ~(Anc(cand.as) \ originL \subseteq
           UNION {CandFixes(t, h) \cup UNION {sp.late \cup sp.of : sp \in CandReverts(t)} :
                    t \in cand.names})
CandOK(h) ==
    /\ ~CandRejected /\ ~CandPartly /\ ~CandNothing(h) /\ ~CandMissing(h)
    /\ ~CandUnsigned(h) /\ ~CandEdits(h) /\ ~CandExtra(h)
    /\ h = PushedSeq \/ PushableAt(h, IF "nameLiftsHold" \in Bugs THEN cand.names
                                    ELSE WholeIn(h), Lifted)

\* dropPushGo: a push go for the sha that did not go out is cleared, so
\* push.ok and the tick's wake come back for it.
DropPushGo(bug) ==
    IF bug \notin Bugs /\ lastPushGo = target THEN 0 ELSE lastPushGo

\* Push step 2, scripts/push.sh after its CI: POST push-start (pushStart).
\* The app refuses a sha no report names, and a sha it would not push now
\* (exit 3: no push; only this refusal drops the go); else no undo,
\* rejection, new post or approval with changes touches what the push takes.
\* A candidate is checked too, and its X may be on origin/main already.
PushStart ==
    /\ target /= 0 /\ pushing = 0 /\ ~IsOut
    /\ LET hits == {x \in shas : x.c = target}
           named == cand /= NoCand /\ cand.names /= {}
           h == IF hits /= {} THEN Max({x.s : x \in hits})
                ELSE IF named /\ target <= origin THEN PushedSeq ELSE 0
       IN IF "noPushStart" \in Bugs
          THEN /\ pushing' = Inf
               /\ UNCHANGED <<target, lastPushGo, cand>>
          ELSE IF h = 0
          THEN /\ target' = 0 /\ cand' = NoCand
               /\ UNCHANGED <<pushing, lastPushGo>>
          ELSE IF IF named THEN CandOK(h) ELSE PushableAt(h, {}, {})
          THEN /\ pushing' = h
               /\ cand' = IF named THEN [cand EXCEPT !.h = h] ELSE cand
               /\ UNCHANGED <<target, lastPushGo>>
          ELSE /\ target' = 0 /\ cand' = NoCand
               /\ lastPushGo' = DropPushGo("goStaysOnRefusal")
               /\ UNCHANGED pushing
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   pushWoken, editsBoard, rep, wake, posts, undos,
                   defers, cleared, rejectedG, holdG, grant, late, candX, originL,
                   landed, refused>>

\* git push --no-verify origin <sha>:main. A push in flight whose git
\* push is done has the commit on origin until its report. A candidate goes
\* out only as a fast-forward. A push point without the late commits origin
\* has goes out merged with origin/main (Push step 5), so they stay.
FastForward == TLate /= {} => origin <= candX /\ originL \subseteq TLate
GitPush ==
    /\ target /= 0 /\ pushing /= 0 /\ ~IsOut /\ FastForward
    /\ origin' = TMain
    /\ originL' = originL \cup TLate
    /\ UNCHANGED <<main, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant, late, candX,
                   landed, cand, refused>>

\* POST /api/signoff/pushed: by push.sh, or by Main from the log when the
\* script's report failed (exit 5). The app refuses it for a candidate that
\* origin/main does not have (pushedNoOrigin: not).
ReportPushed ==
    /\ target /= 0
    /\ IsOut \/ ("pushedNoOrigin" \in Bugs /\ AppCand)
    /\ IF AppCand THEN PushedCand(target) ELSE PushedPoint(target)
    /\ target' = 0
    /\ pushing' = 0
    /\ cand' = NoCand
    /\ UNCHANGED <<main, origin, seqN, lastPushGo, pushWoken, editsBoard, rep,
                   wake, posts, undos, defers, cleared, rejectedG, holdG, grant,
                   late, candX, originL, refused>>

\* The push hold ends after PUSH_LOCK_MS (10 minutes). push.sh gives git
\* push 5 minutes, so the hold ends first only when the report is late
\* (push.sh exit 5: Main sends /pushed by hand at a later tick). The record
\* of a candidate stays for that report (lateLockOnly: not).
LockExpires ==
    /\ target /= 0 /\ pushing /= 0 /\ IsOut
    /\ pushing' = 0
    /\ cand' = IF "lateLockOnly" \in Bugs /\ cand /= NoCand
               THEN [cand EXCEPT !.h = 0] ELSE cand
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, editsBoard, rep, wake, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant, late, candX,
                   originL, landed, refused>>

\* After the hold's end, the push-start of another push takes the place of
\* the candidate's record, and the late /pushed is then a plain one. The
\* other push itself is not modelled.
LoseCand ==
    /\ target /= 0 /\ pushing = 0 /\ IsOut /\ AppCand
    /\ cand' = [cand EXCEPT !.h = 0]
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant, late, candX, originL,
                   landed, refused>>

\* git push failed: POST push-end (pushEnd), Nil's buttons work again and
\* the go for the sha is dropped. It counts with the wakes Main lets pass,
\* but not when GitHub refuses a candidate that is no fast-forward.
PushEnd ==
    /\ target /= 0 /\ pushing /= 0 /\ ~IsOut
    /\ FastForward => defers < MaxDefer
    /\ lastPushGo' = DropPushGo("goStaysOnEnd")
    /\ target' = 0
    /\ pushing' = 0
    /\ cand' = NoCand
    /\ defers' = IF FastForward THEN defers + 1 ELSE defers
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   pushWoken, editsBoard, rep, wake, posts, undos, cleared,
                   rejectedG, holdG, grant, late, candX, originL, landed, refused>>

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
                   defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

\* tick with "tasks wait to merge": Main reads push.ok at every tick.
\* Not fair: it needs a task in merging.
MergeWake ==
    /\ ~wake
    /\ wake' = TRUE
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, editsBoard, rep, target, posts,
                   undos, defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

\* sendDueReverts: the hold ends and Main gets the request.
SendRevert(t) ==
    /\ HasItem(t) /\ items[t].dec = "rejected" /\ items[t].rev \in {"held", "begun"}
    /\ items' = [items EXCEPT ![t].rev = "sent"]
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

-----------------------------------------------------------------------------
(* Workers and the board *)

\* checkNotPushing: the item's merge, not pushed, is in the push in
\* flight, or the candidate in flight names its task (lockNoNames: not). bug: the mutant that drops this check at one call site.
\* noPushStart (52047b9) had no check.
PushHolds(t, bug) ==
    /\ "noPushStart" \notin Bugs /\ bug \notin Bugs
    /\ pushing /= 0 /\ HasItem(t) /\ items[t].mc /= 0 /\ ~PushedMerge(t)
    /\ \/ HoldSeq(t) <= pushing
       \/ AppCand /\ t \in cand.names /\ "lockNoNames" \notin Bugs

\* checkNotOnGitHub: origin/main has the item's merge or an unpushed part
\* of its task. onOrigin reads refs/remotes/origin/main of Main's
\* checkout, which git push moves.
OnGitHub(t) ==
    /\ items[t].mc /= 0
    /\ \/ ChangeOf(items[t].mc, items[t].ml) \in OriginT
       \/ HasU(t) /\ \E p \in Parts(unpushed[t]) : ChangeOf(p.c, p.l) \in OriginT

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
              ml |-> IF keep THEN items[t].ml ELSE 0,
              dec |-> "none", rev |-> "none", edits |-> "",
              holds |-> IF "holdsLostOnRepost" \in Bugs THEN {} ELSE Holds(t),
              cov |-> IF keep /\ "postDropsCovered" \notin Bugs THEN CoveredC(t)
                      ELSE {},
              sd |-> IF keep THEN items[t].sd ELSE {}]]
    /\ posts' = [posts EXCEPT ![t] = posts[t] + 1]
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, editsBoard, rep, wake, target, undos, defers,
                   cleared, rejectedG, holdG, grant,
                   lateVars>>

\* The board closes the changes task unmerged.
CloseEdits ==
    /\ editsBoard = "open" /\ MergesOf(EditsTask) = {} /\ LateOf(EditsTask) = {}
    /\ editsBoard' = "obsolete"
    /\ UNCHANGED <<main, origin, items, unpushed, shas, seqN, spans,
                   lastPushGo, pushWoken, pushing, rep, wake, target, posts, undos,
                   defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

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
                   rejectedG,
                   lateVars>>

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
                   defers, cleared, holdG, grant,
                   lateVars>>

\* Undo (checkUndo, undo, undoDecision): an approval whose merge is not
\* pushed, not in a push in flight, and none of whose covered merges is on
\* origin/main (undoSeesUnpushedOnly: only its merge and the unpushed
\* parts, the 375c12f check; undoOnOrigin: no check); a rejection
\* until Main has the revert request or has reverted a part. An approval's changes task closes as
\* obsolete when no worker started it.
Undo(t) ==
    /\ undos < MaxUndo
    /\ \/ /\ State(t) = "approved"
          /\ "noPushStart" \notin Bugs => ~PushedMerge(t)
          /\ ~PushHolds(t, "none")
          /\ "undoOnOrigin" \notin Bugs =>
               IF "undoSeesUnpushedOnly" \in Bugs THEN ~OnGitHub(t)
               ELSE CoveredC(t) \cap OriginT = {}
       \/ State(t) = "rejected" /\ items[t].rev = "held"
    /\ items' = [items EXCEPT ![t] = [@ EXCEPT !.dec = "none", !.rev = "none",
                                               !.edits = "",
                                               !.holds = IF "holdsLostOnUndo" \in Bugs
                                                         THEN {} ELSE Holds(t)]]
    /\ \/ /\ items[t].edits /= "" /\ editsBoard = "open"
          /\ MergesOf(EditsTask) = {} /\ LateOf(EditsTask) = {}
          /\ editsBoard' = "obsolete"
       \/ UNCHANGED editsBoard
    /\ cleared' = IF State(t) = "approved" THEN cleared \ grant[t] ELSE cleared
    /\ grant' = [grant EXCEPT ![t] = {}]
    /\ rejectedG' = rejectedG \ Covered(t)
    /\ undos' = undos + 1
    /\ UNCHANGED <<main, origin, unpushed, shas, seqN, spans, lastPushGo,
                   pushWoken, pushing, rep, wake, target, posts, defers, holdG,
                   lateVars>>

\* The Push button (POST /api/signoff/push, recordPushGo): Main gets the
\* push go for push.sha and pushes it. The items stay until the push's report
\* (buttonTakesItems: the approved ones up to the point leave here).
PushButton ==
    /\ PushOK /\ target = 0 /\ Point > origin
    /\ IF "buttonTakesItems" \notin Bugs THEN UNCHANGED <<items, unpushed>> ELSE
       LET s == ShaSeq(Point)
           gone == {t \in Tasks : State(t) = "approved" /\ items[t].m <= s}
       IN /\ items' = [t \in Tasks |-> IF t \in gone THEN NoItem ELSE items[t]]
          /\ unpushed' = [t \in Tasks |->
                IF t \in gone /\ HasU(t) /\ unpushed[t].c = items[t].mc
                THEN [unpushed[t] EXCEPT !.signed = TRUE]
                ELSE unpushed[t]]
    /\ lastPushGo' = Point
    /\ target' = Point
    /\ UNCHANGED <<main, origin, shas, seqN, spans, pushWoken, pushing, editsBoard,
                   rep, wake, posts, undos, defers, cleared, rejectedG, holdG, grant,
                   lateVars>>

-----------------------------------------------------------------------------

Init ==
    /\ main = <<>>
    /\ origin = 0
    /\ items = [t \in Tasks |-> NoItem]
    /\ unpushed = [t \in Tasks |-> NoU]
    /\ shas = {}
    /\ seqN = PushedSeq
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
    /\ late = <<>>
    /\ candX = 0
    /\ originL = {}
    /\ landed = [t \in Tasks |-> {}]
    /\ cand = NoCand
    /\ refused = {}

\* Steps the loop takes on its own (fair); Nil, workers and the board are
\* not.
Machine ==
    \/ ReportMerged \/ ReportReverted \/ ReadPush \/ PushStart \/ GitPush
    \/ ReportPushed \/ ReportBring
    \/ Tick
    \/ \E t \in Tasks : ReReport(t) \/ SendRevert(t) \/ Revert(t)

Next ==
    \/ Machine
    \/ Defer \/ MergeWake \/ LoseReport \/ PushEnd \/ LockExpires
    \/ LoseCand \/ PickCand
    \/ \E l \in LateIds : BringCand(l) \/ Left(l)
    \/ \E t \in Tasks : LateFix(t) \/ LateRevert(t) \/ OwnRevert(t)
    \/ \E t \in Tasks : Merge(t) \/ PostItem(t) \/ Reject(t) \/ Undo(t)
                        \/ \E b \in BOOLEAN : Approve(t, b)
    \/ CloseEdits
    \/ PushButton

Spec == Init /\ [][Next]_vars

LiveSpec ==
    /\ Spec
    /\ WF_vars(ReportMerged) /\ WF_vars(ReportReverted)
    \* Main may ask for a candidate again and again and be refused each time;
    \* the app still wakes it at some tick between, and it reads the push point.
    /\ MaxLate > 0 => SF_vars(ReadPush) /\ SF_vars(Tick)
    /\ WF_vars(ReadPush) /\ WF_vars(PushStart) /\ WF_vars(GitPush)
    /\ WF_vars(ReportPushed)
    /\ WF_vars(ReportBring)
    /\ WF_vars(~FastForward /\ PushEnd)
    /\ WF_vars(Tick)
    /\ \A t \in Tasks : WF_vars(ReReport(t)) /\ WF_vars(SendRevert(t))
                        /\ WF_vars(Revert(t))

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ origin \in 0..Len(main)
    /\ target \in 0..Len(main)
    /\ editsBoard \in {"unfiled", "open", "done", "obsolete"}
    /\ cleared \subseteq (1..Len(main)) \cup LateIds
    /\ originL \subseteq LateIds
    /\ candX \in 0..Len(main)
    /\ seqN < LateSeq /\ MaxLen < LateBase

\* The changes task e of a comment is in the tree, or closed unmerged.
EditsIn(e, T) ==
    (\E c \in MergesOf(e) \cup LateOf(e) : Effective(c, T)) \/ editsBoard = "obsolete"

\* Properties 1 and 3: a push takes a merge only when Nil approved it (or
\* Main said it has nothing to sign off), the approval stands, and its
\* changes tasks go out with it. "Pending" is "not approved", so a push of
\* a pending merge breaks this too. from, to: origin/main's tree before and
\* after the push.
PushSafe(from, to) ==
    \A c \in to \ from :
        (Entry(c).k = "merge" /\ Effective(c, to)) =>
            /\ c \in cleared
            /\ \A p \in holdG : p.c = c => EditsIn(p.e, to)

Pushes == origin' /= origin \/ originL' /= originL
PushOnlySignedOff == [][Pushes => PushSafe(OriginT, Tree(origin', originL'))]_vars

\* The push point the app names passes its own check at push-start. (A wrong
\* point goes out nowhere, since push-start refuses it; but Main is woken for
\* it, and Nil sees it.)
PointPassesStart == PointSeq /= 0 => PushableAt(PointSeq, {}, {})

\* Property 2: a push never takes a merge Nil rejected without its revert.
PushNoRejected ==
    [][Pushes =>
         LET to == Tree(origin', originL')
         IN \A c \in rejectedG \ OriginT : ~Effective(c, to)]_vars

\* Property 4: when every merge on main is decided for good (approved
\* with its changes merged or closed, "none", or reverted) and reported,
\* origin/main reaches main's last commit and stays there. Late fixes that
\* main does not have do not count, but a revert that is only on the
\* candidate holds a merge in main back until its bring commit, and so does a
\* late fix of a changes task: the app waits for the whole task.
Settled ==
    /\ rep = NoRep
    /\ editsBoard /= "open"
    /\ \A t \in Tasks : ~(State(t) = "waiting" /\ ~PushedMerge(t))
    /\ \A sp \in spans : ~(/\ sp.to = LateSeq /\ sp.late /= {} /\ sp.from /= LateSeq
                           /\ ~(sp.late \subseteq MainT))
    /\ \A c \in MainT :
         Entry(c).k = "merge" =>
           \/ RevertedIn(c, MainT)
           \/ /\ c \in cleared
              /\ \A p \in holdG : p.c = c =>
                    /\ EditsIn(p.e, MainT)
                    /\ ~(HasU(p.e) /\ \E q \in Parts(unpushed[p.e]) : Unsettled(q))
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
         /\ lastPushGo = target /\ target' = 0 /\ pushing' = 0
         /\ cand = NoCand)]_vars

\* Witnesses of a release. CandH: the seq push-start checks a candidate at.
\* Why: the reasons of candidate() to refuse it; each must be reached alone
\* (a rejected item is not signed off either), and so must the refusal of a
\* candidate that is fine on a point that is not.
CandH == IF \E x \in shas : x.c = target THEN ShaSeq(target)
         ELSE IF target <= origin THEN PushedSeq ELSE 0
CandAsked == /\ pushing = 0 /\ target /= 0 /\ ~IsOut
             /\ cand /= NoCand /\ cand.names /= {} /\ CandH /= 0
Why == (IF CandRejected THEN {"rejected"} ELSE {})
       \cup (IF CandPartly THEN {"partly"} ELSE {})
       \cup (IF CandNothing(CandH) THEN {"nothing"} ELSE {})
       \cup (IF CandMissing(CandH) THEN {"missing"} ELSE {})
       \cup (IF CandUnsigned(CandH) THEN {"unsigned"} ELSE {})
       \cup (IF CandEdits(CandH) THEN {"edits"} ELSE {})
       \cup (IF CandExtra(CandH) THEN {"extra"} ELSE {})
W_RefusedRejected ==
    ~(CandAsked /\ CandRejected /\ Why \subseteq {"rejected", "unsigned"})
W_RefusedPartly == ~(CandAsked /\ Why = {"partly"})
W_RefusedNothing == ~(CandAsked /\ Why = {"nothing"})
W_RefusedMissing == ~(CandAsked /\ Why = {"missing"})
W_RefusedUnsigned == ~(CandAsked /\ Why = {"unsigned"})
W_RefusedEdits == ~(CandAsked /\ Why = {"edits"})
W_RefusedExtra == ~(CandAsked /\ Why = {"extra"})
W_RefusedPoint == ~(CandAsked /\ Why = {} /\ ~CandOK(CandH))
\* The push of a candidate on a point origin/main has already, of a revert,
\* and of an item whose changes task goes out only with the candidate.
WA_CandOnPushedX == [][~(originL' /= originL /\ candX <= origin)]_vars
W_LateRevertOut == ~\E l \in originL : Entry(l).k = "revert"
W_EditsByCand ==
    ~\E p \in holdG : /\ p.c \in OriginT /\ MergesOf(p.e) = {}
                      /\ LateOf(p.e) \cap originL /= {}
\* The merge of the candidate into main: before its push, with an approval
\* that stays; after it (landed); and late commits that go out only with it.
WA_BringKeeps ==
    [][~(/\ rep /= NoRep /\ rep.k = "bring" /\ rep' = NoRep
         /\ \E t \in Tasks : /\ State(t) = "approved" /\ items[t].m = LateSeq
                             /\ State(t)' = "approved" /\ items'[t].m /= LateSeq)]_vars
WA_BringAfterPush ==
    [][~(/\ rep /= NoRep /\ rep.k = "bring" /\ rep' = NoRep
         /\ \E t \in Tasks : landed[t] \cap main[rep.c].of /= {})]_vars
W_OutByMain == BroughtBy(origin) \subseteq originL
\* A push point of main goes out after the candidate and before its merge.
W_PointAfterCand ==
    ~(originL /= {} /\ origin > candX /\ ~(originL \subseteq BroughtBy(Len(main))))
\* A leave of a revert, a revert in two commits, a report the app refused and
\* takes later, a candidate that is no fast-forward, and an item only the name
\* of its task holds during a push.
WA_LeaveRevert ==
    [][~(/\ rep = NoRep /\ rep' = NoRep /\ UNCHANGED <<shas, landed, refused, target>>
         /\ \E sp \in spans' : sp.to = LateSeq /\ sp.late = {} /\ sp \notin spans)]_vars
W_RevertInParts == ~\E sp \in spans : Cardinality(sp.late) >= 2 /\ ~StillIn(sp, "")
WA_RefusedThenTaken ==
    [][~(refused /= {} /\ refused' /= refused /\ refused' \subseteq refused)]_vars
W_NotFastForward == ~(pushing /= 0 /\ ~IsOut /\ ~FastForward)
W_NameHolds ==
    ~\E t \in Tasks : /\ PushHolds(t, "") /\ AppCand /\ t \in cand.names
                      /\ HoldSeq(t) > pushing
\* A task done again in main while the revert of its rejection is only on the
\* candidate, and two open rejections of one task.
W_RedoInMain ==
    ~\E t \in Tasks : \E sp \in OpenSpans(t) :
        /\ sp.late /= {} /\ HasU(t)
        /\ \E p \in Parts(unpushed[t]) : p.l = 0 /\ p.c \notin sp.of
W_TwoOpen == ~\E t \in Tasks : Cardinality(OpenSpans(t)) >= 2
\* A push of one candidate with two late commits of a task that has nothing to
\* sign off (noneDropsLate: never, the app forgets the first).
WA_NoneTwoLate ==
    [][~(\E t \in NoneTasks : Cardinality(LateOf(t) \cap (originL' \ originL)) >= 2)]_vars
\* A revert that Nil did not ask for goes out (MCOwn).
W_OwnRevertOut ==
    ~\E r \in 1..origin : main[r].k = "revert" /\ main[r].of \cap rejectedG = {}

\* Nil cannot reject a merge on origin/main: an approval Main pushed leaves
\* the list, and Undo and Reject refuse a merge origin/main has.
NoRejectOnOrigin ==
    [][\A t \in Tasks : (State(t) /= "rejected" /\ State(t)' = "rejected") =>
         (IF items[t].ml /= 0 THEN items[t].ml ELSE items[t].mc) \notin OriginT]_vars

\* With no release, a rejected item never stands on a merge origin/main has.
RejectedNotOut ==
    ~\E t \in Tasks : State(t) = "rejected" /\ items[t].mc \in OriginT

\* A rejection takes back every merge the item stood for: what Nil's
\* approvals and rejections of it covered, parts a push took included. After
\* the report of a revert, each of them is out of the tree the revert is on,
\* or the item stays rejected for it (Main cannot revert it there, or the app
\* refused the report), or, on the candidate, its rejection stays open for the
\* next commit of the revert.
RejectRevertsTask ==
    [][(/\ rep /= NoRep /\ rep.k = "revert" /\ rep' = NoRep
        /\ State(rep.t) = "rejected")
       => \A c \in items[rep.t].sd :
            \/ c \in TreeOf(rep.c) /\ ~Effective(c, TreeOf(rep.c))
            \/ /\ items'[rep.t] /= NoItem
               /\ items'[rep.t].dec = "rejected" /\ c \in items'[rep.t].cov
            \/ /\ rep.c > LateBase /\ c \in TreeOf(rep.c)
               /\ \E sp \in spans' : sp.t = rep.t /\ sp.to = LateSeq /\ c \in sp.of]_vars

\* A revert the app takes counts for each rejected merge it undoes: an open
\* rejection of that merge knows a revert of it, and a rejected item with
\* nothing left to revert is gone. Else a rejection waits for a revert that
\* Main has made and does not make again. It sees only the first send of a
\* report that the app takes: a refusal that never ends shows in
\* SignedOffGetsPushed.
RevertCounts ==
    [][(/\ rep /= NoRep /\ rep.k = "revert" /\ rep' = NoRep /\ refused' = refused)
       => LET done(o) == o \in TreeOf(rep.c) /\ Undone(rep.c, o)
          IN /\ \A sp \in spans' : (sp.t = rep.t /\ sp.to = LateSeq) =>
                  \A o \in sp.of : done(o) => \E x \in sp.late : Undone(x, o)
             /\ (State(rep.t) = "rejected" /\ \A o \in CoveredC(rep.t) : done(o))
                  => items'[rep.t] = NoItem]_vars

\* The report of the merge of a candidate takes no approval back: it is the
\* change Nil approved. Not for a fix he did not approve (one that left). And
\* it makes a new merge to sign off only of such a fix, or of one he rejected
\* later, and only when main has it with no revert.
BringKeepsApproval ==
    [][(rep /= NoRep /\ rep.k = "bring" /\ rep' = NoRep) =>
         \A t \in Tasks :
           LET open == {f \in main[rep.c].of :
                          Entry(f).k = "merge" /\ Entry(f).t = t /\ f \notin cleared}
           IN /\ (State(t) = "approved" /\ open = {}) => State(t)' = "approved"
              /\ (HasU(t)' /\ ~HasU(t)) =>
                    \E f \in open \cup (main[rep.c].of \cap LateOf(t) \cap rejectedG) :
                       Effective(f, TreeOf(rep.c))]_vars

\* Why mergedDropsCovered is inert: every step that gives an item its merge
\* (put keeping it, merged, a re-report) also puts it in covered, so at the
\* next merge report covered holds the old merge already (invariant).
MergeInCovered ==
    \A t \in Tasks : (HasItem(t) /\ items[t].mc /= 0) =>
                        ChangeOf(items[t].mc, items[t].ml) \in items[t].cov

\* Nil cannot take back an approval of a merge on origin/main.
NoUndoOnOrigin == [][cleared \cap OriginT \subseteq cleared']_vars
=============================================================================
