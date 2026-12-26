------------------------------ MODULE ChatFiles ------------------------------
(***************************************************************************)
(* The files of one chat (server/members-chat.ts) when a read or an append *)
(* fails once: the month files, reads.json with every member's read mark,  *)
(* the folder list, and what the server keeps of them in memory. Chat.tla  *)
(* says who may do what and takes the files as readable; here everyone     *)
(* may, and the files fail. README.md says what the model leaves out.      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
    Users,          \* the members of the chat
    MaxPosts,       \* posts in a run; each names one file of its own
    MaxSteps,       \* steps in a run
    Bugs            \* defects put back (README "Mutants")

\* BEGIN CONFORMANCE
\* What a read gives: <<file, state, answer>>. "month": a month file (fold);
\* "reads": reads.json (readReads); "folder": the list of the months
\* (listMonths); "meta": the meta.json of a 1:1 chat (member-dms.ts metaOf).
\* "missing": it does not exist; "error": any other failure. "fail": the
\* call throws, keeps nothing in memory and writes nothing.
READ_ANSWER == {
    <<"month", "missing", "empty">>,
    <<"month", "error", "fail">>,
    <<"reads", "missing", "empty">>,
    <<"reads", "error", "fail">>,
    <<"folder", "missing", "empty">>,
    <<"folder", "error", "fail">>,
    <<"meta", "missing", "empty">>,
    <<"meta", "error", "fail">>
}
\* The callers outside the routes that go on past a chat they cannot read:
\* "snapshot": full_state (sendProjectedFullState); "accessChange": the hook
\* of a grant, role or pack change (onUserAccessChanged).
CONTAINED == {"snapshot", "accessChange"}
\* append: whether it reads the month again after it wrote the line.
READS_AFTER_APPEND == "F"
\* append: whether a failed write drops what memory holds of the chat. The
\* line can be whole on disk all the same (only its newline lost).
FAILED_APPEND_FORGETS == "T"
\* END CONFORMANCE

Bug(b) == b \in Bugs

\* No step reads a meta.json: this model has one chat and no pair. The row is
\* pinned here; server/member-dms.test.ts tests its behavior.
ASSUME
    /\ <<"meta", "missing", "empty">> \in READ_ANSWER
    /\ <<"meta", "error", "fail">> \in READ_ANSWER
\* One answer per file and state.
ASSUME \A x, y \in READ_ANSWER : (x[1] = y[1] /\ x[2] = y[2]) => x = y

Months == {1, 2}
PostIds == 1..MaxPosts
NoPost == [month |-> 0, del |-> FALSE]
Empty == [ids |-> {}, dels |-> {}]
NotHeld == [held |-> FALSE, ids |-> {}, dels |-> {}]
Holds(c) == [held |-> TRUE, ids |-> c.ids, dels |-> c.dels]

\* The reads of a step that can fail: one per file, and "again", a second
\* read of the month in the same step.
Reads == {"folder", "reads", "m1", "m2", "again"}
MonthRead(m) == IF m = 1 THEN "m1" ELSE "m2"

VARIABLES
    posts,      \* DISK: post id -> its month and whether a delete is on disk
    nPosts,
    marks,      \* DISK: member -> the last read post id in reads.json (0: none)
    cache,      \* MEMORY: month -> the folded month, when held
    index,      \* MEMORY: the file names: live ids and deleted ids, when held
    everFailed, \* the months a read of which failed in the run
    last,       \* the step just taken (the properties read it)
    steps

vars == <<posts, nPosts, marks, cache, index, everFailed, last, steps>>

---------------------------------------------------------------------------
(* Disk and reads *)

OnDisk(m) == [ids |-> {p \in PostIds : posts[p].month = m},
              dels |-> {p \in PostIds : posts[p].month = m /\ posts[p].del}]
MonthExists(m) == OnDisk(m).ids # {}
FolderExists == nPosts > 0
MarksExist == \E u \in Users : marks[u] # 0
Live(c) == c.ids \ c.dels
LiveOnDisk == {p \in PostIds : posts[p].month # 0 /\ ~posts[p].del}

Answer(file, state) ==
    IF state = "error" /\ Bug(file \o "ErrorEmpty") THEN "empty"
    ELSE (CHOOSE row \in READ_ANSWER : row[1] = file /\ row[2] = state)[3]

\* A read's outcome: ok, and the value; F is the set of reads that fail.
Read(file, exists, fails, good, empty) ==
    IF exists /\ ~fails THEN [ok |-> TRUE, v |-> good]
    ELSE [ok |-> Answer(file, IF exists THEN "error" ELSE "missing") = "empty",
          v |-> empty]

FoldR(m, F) ==
    IF cache[m].held THEN [ok |-> TRUE, v |-> [ids |-> cache[m].ids, dels |-> cache[m].dels]]
    ELSE Read("month", MonthExists(m), MonthRead(m) \in F, OnDisk(m), Empty)
MarksR(F) ==
    Read("reads", MarksExist, "reads" \in F, marks, [u \in Users |-> 0])
ListR(F) ==
    Read("folder", FolderExists, "folder" \in F,
         {m \in Months : MonthExists(m)}, {})

\* Every listed month folded: a page (its pins need each month), the
\* summaries, the index of the file names.
AllOk(F) == ListR(F).ok /\ \A m \in ListR(F).v : FoldR(m, F).ok
AllIds(F) == UNION {FoldR(m, F).v.ids : m \in ListR(F).v}
AllDels(F) == UNION {FoldR(m, F).v.dels : m \in ListR(F).v}

\* The folds a step did are kept, but never a failed one.
Cached(ms, F) ==
    [m \in Months |-> IF m \in ms /\ FoldR(m, F).ok
                      THEN Holds(FoldR(m, F).v) ELSE cache[m]]
\* The months whose file a step read, well or not.
ReadOf(ms) == {m \in ms : ~cache[m].held /\ MonthExists(m)}
FailedMonths(ms, F) == {m \in ReadOf(ms) : MonthRead(m) \in F}
GoodMonths(ms, F) == ReadOf(ms) \ FailedMonths(ms, F)

---------------------------------------------------------------------------
(* Steps *)

\* u: the member whose mark the step may move (the other steps do not depend
\* on who calls); ok: the call answered; wrote: the disk changed; wfail: the write itself
\* failed; moved, back: the members whose mark changed, or went back; done:
\* the caller outside the routes went on to its end; seen: a page's posts;
\* good: the months read well.
Blank == [op |-> "", u |-> "", ok |-> TRUE, wrote |-> FALSE, wfail |-> FALSE,
          moved |-> {}, back |-> {}, done |-> TRUE, post |-> 0, seen |-> {},
          good |-> {}, lost |-> FALSE]

Tick == steps < MaxSteps /\ steps' = steps + 1
MarkMoves(new) == {u \in Users : new[u] # marks[u]}
MarkBack(new) == {u \in Users : new[u] < marks[u]}
Older(m) == {p \in PostIds : posts[p].month > m} = {}

\* append(month, line) after a good fold, then what memory holds.
\* w: "ok"; "cut": the write failed and the line is lost; "whole": the write
\* failed with the line whole on disk.
\* Disk: the posts after it. next: the month's fold with the line in it.
AppendLine(op, id, m, F, w, newPosts, next, liveIds, deadIds) ==
    LET onDisk == w # "cut"
        reread == READS_AFTER_APPEND = "T" \/ Bug("readAfterAppend")
        againFails == reread /\ "again" \in F
        forgets == FAILED_APPEND_FORGETS = "T" /\ ~Bug("failedAppendKeeps")
    IN
    /\ posts' = IF onDisk THEN newPosts ELSE posts
    /\ nPosts' = IF onDisk /\ op = "post" THEN id ELSE nPosts
    /\ IF w = "ok"
       THEN /\ cache' = [cache EXCEPT ![m] =
                           IF againFails THEN NotHeld ELSE Holds(next)]
            /\ index' = IF index.held /\ ~againFails
                        THEN [held |-> TRUE, ids |-> liveIds, dels |-> deadIds]
                        ELSE index
       ELSE IF forgets
       THEN cache' = [cache EXCEPT ![m] = NotHeld] /\ index' = NotHeld
       ELSE cache' = [cache EXCEPT ![m] = Holds(FoldR(m, F).v)]
            /\ UNCHANGED index
    /\ everFailed' = everFailed \cup FailedMonths({m}, F)
    /\ last' = [Blank EXCEPT !.op = op, !.post = id,
                 !.ok = (w = "ok" /\ ~againFails), !.wrote = onDisk,
                 !.wfail = (w # "ok"), !.good = GoodMonths({m}, F)]
    /\ UNCHANGED marks

\* A mutation whose fold failed: an error, and nothing written.
Refused(op, id, ms, F) ==
    /\ cache' = Cached(ms, F)
    /\ everFailed' = everFailed \cup FailedMonths(ms, F)
    /\ last' = [Blank EXCEPT !.op = op, !.post = id, !.ok = FALSE,
                 !.good = GoodMonths(ms, F)]
    /\ UNCHANGED <<posts, nPosts, marks, index>>

\* post(): into the month of now, which never goes back.
Post(m, F, w) ==
    /\ nPosts < MaxPosts /\ Older(m)
    /\ LET id == nPosts + 1
           f == FoldR(m, F)
           next == [ids |-> f.v.ids \cup {id}, dels |-> f.v.dels]
       IN IF ~f.ok THEN Refused("post", 0, {m}, F)
          ELSE AppendLine("post", id, m, F, w,
                      [posts EXCEPT ![id] = [month |-> m, del |-> FALSE]],
                      next, index.ids \cup {id}, index.dels)

\* delete(): the post must be live in the fold.
Delete(p, F, w) ==
    /\ posts[p].month # 0
    /\ LET m == posts[p].month
           f == FoldR(m, F)
           next == [ids |-> f.v.ids, dels |-> f.v.dels \cup {p}]
       IN IF ~f.ok THEN Refused("delete", p, {m}, F)
          ELSE /\ p \in Live(f.v)
               /\ AppendLine("delete", p, m, F, w,
                         [posts EXCEPT ![p].del = TRUE],
                         next, index.ids \ {p}, index.dels \cup {p})

\* setReadPointer(u, p): the fold of p's month, reads.json, the fold of the
\* current mark's month, then reads.json written whole. ms: months folded.
MarkTo(u, p, F) ==
    LET pm == posts[p].month
        mk == MarksR(F)
        cur == mk.v[u]
        cm == IF cur = 0 THEN {} ELSE {posts[cur].month}
    IN IF ~FoldR(pm, F).ok
       THEN [ok |-> FALSE, new |-> marks, ms |-> {pm}]
       ELSE IF ~mk.ok THEN [ok |-> FALSE, new |-> marks, ms |-> {pm}]
       ELSE IF \E m \in cm : ~FoldR(m, F).ok
       THEN [ok |-> FALSE, new |-> marks, ms |-> {pm} \cup cm]
       ELSE IF p \notin FoldR(pm, F).v.ids
               \/ (cur # 0 /\ cur \in FoldR(posts[cur].month, F).v.ids /\ p <= cur)
       THEN [ok |-> TRUE, new |-> marks, ms |-> {pm} \cup cm]
       ELSE [ok |-> TRUE, new |-> [mk.v EXCEPT ![u] = p], ms |-> {pm} \cup cm]

MarkRead(u, p, F) ==
    /\ posts[p].month # 0
    /\ LET r == MarkTo(u, p, F) IN
       /\ marks' = r.new
       /\ cache' = Cached(r.ms, F)
       /\ everFailed' = everFailed \cup FailedMonths(r.ms, F)
       /\ last' = [Blank EXCEPT !.op = "mark", !.u = u, !.post = p, !.ok = r.ok,
                    !.wrote = (r.new # marks), !.moved = MarkMoves(r.new),
                    !.back = MarkBack(r.new), !.good = GoodMonths(r.ms, F)]
    /\ UNCHANGED <<posts, nPosts, index>>

\* GET .../chat: the posts, the pins, the caller's mark and unread count.
Page(F) ==
    LET ok == AllOk(F) /\ MarksR(F).ok IN
    /\ cache' = Cached(ListR(F).v, F)
    /\ everFailed' = everFailed \cup FailedMonths(ListR(F).v, F)
    /\ last' = [Blank EXCEPT !.op = "page", !.ok = ok,
                 !.seen = IF ok THEN AllIds(F) \ AllDels(F) ELSE {},
                 !.good = GoodMonths(ListR(F).v, F)]
    /\ UNCHANGED <<posts, nPosts, marks, index>>

\* GET .../chat/files/:filename (attachmentPath). The file of a deleted post
\* stays on disk; the index says that it is dead. The index scan keeps no
\* fold that was not held before.
GetFile(p, F) ==
    /\ posts[p].month # 0
    /\ LET ok == index.held \/ AllOk(F)
           ix == IF index.held THEN index
                 ELSE [held |-> TRUE, ids |-> AllIds(F) \ AllDels(F),
                       dels |-> AllDels(F)]
           ms == IF index.held THEN {} ELSE ListR(F).v
       IN /\ index' = IF ok THEN ix ELSE index
          /\ everFailed' = everFailed \cup FailedMonths(ms, F)
          /\ last' = [Blank EXCEPT !.op = "file", !.post = p,
                       !.ok = (ok /\ ~(p \in ix.dels /\ p \notin ix.ids)),
                       !.good = GoodMonths(ms, F)]
    /\ UNCHANGED <<posts, nPosts, marks, cache>>

\* A connect: full_state with this chat's summary and pin count.
Connect(F) ==
    LET ok == AllOk(F) /\ MarksR(F).ok IN
    /\ cache' = Cached(ListR(F).v, F)
    /\ everFailed' = everFailed \cup FailedMonths(ListR(F).v, F)
    /\ last' = [Blank EXCEPT !.op = "connect", !.lost = ~ok,
                 !.done = (ok \/ ("snapshot" \in CONTAINED
                                  /\ ~Bug("snapshotStops"))),
                 !.good = GoodMonths(ListR(F).v, F)]
    /\ UNCHANGED <<posts, nPosts, marks, index>>

\* A grant that opens the chat to u: markRoomChatsRead moves u's mark to the
\* newest live post (newestId reads from the newest month back to the first
\* live post), then the hook sends u's sockets their new rooms.
AccessChange(u, F) ==
    LET list == ListR(F)
        needed == {m \in list.v : \A n \in list.v :
                     n > m => FoldR(n, F).ok /\ Live(FoldR(n, F).v) = {}}
        readable == list.ok /\ \A m \in needed : FoldR(m, F).ok
        live == UNION {Live(FoldR(m, F).v) : m \in needed}
        newest == CHOOSE p \in live : \A q \in live : q <= p
        r == IF ~readable THEN [ok |-> FALSE, new |-> marks, ms |-> {}]
             ELSE IF live = {} THEN [ok |-> TRUE, new |-> marks, ms |-> {}]
             ELSE MarkTo(u, newest, F)
        ms == needed \cup r.ms
    IN
    /\ marks' = r.new
    /\ cache' = Cached(ms, F)
    /\ everFailed' = everFailed \cup FailedMonths(ms, F)
    /\ last' = [Blank EXCEPT !.op = "access", !.u = u, !.lost = ~r.ok,
                 !.wrote = (r.new # marks),
                 !.moved = MarkMoves(r.new), !.back = MarkBack(r.new),
                 !.done = (r.ok \/ ("accessChange" \in CONTAINED
                                    /\ ~Bug("hookStops"))),
                 !.good = GoodMonths(ms, F)]
    /\ UNCHANGED <<posts, nPosts, index>>

\* A server restart: memory goes, the disk stays.
Restart ==
    /\ cache' = [m \in Months |-> NotHeld] /\ index' = NotHeld
    /\ last' = [Blank EXCEPT !.op = "restart"]
    /\ UNCHANGED <<posts, nPosts, marks, everFailed>>

---------------------------------------------------------------------------

Init ==
    /\ posts = [p \in PostIds |-> NoPost]
    /\ nPosts = 0
    /\ marks = [u \in Users |-> 0]
    /\ cache = [m \in Months |-> NotHeld]
    /\ index = NotHeld
    /\ everFailed = {}
    /\ last = Blank
    /\ steps = 0

Next ==
    /\ Tick
    /\ \/ Restart
       \/ \E F \in SUBSET (Reads \ {"again"}) :
            \/ Page(F) \/ Connect(F)
            \/ \E u \in Users :
                 AccessChange(u, F) \/ \E p \in PostIds : MarkRead(u, p, F)
       \/ \E F \in SUBSET {"folder", "m1", "m2"}, p \in PostIds : GetFile(p, F)
       \/ \E w \in {"ok", "cut", "whole"}, m \in Months :
            \E F \in SUBSET {MonthRead(m), "again"} :
                 \/ Post(m, F, w)
                 \/ \E p \in PostIds : posts[p].month = m /\ Delete(p, F, w)

Spec == Init /\ [][Next]_vars

---------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ posts \in [PostIds -> [month : {0} \cup Months, del : BOOLEAN]]
    /\ nPosts \in 0..MaxPosts
    /\ marks \in [Users -> 0..MaxPosts]
    /\ \A m \in Months : cache[m].ids \subseteq PostIds
    /\ index.ids \subseteq PostIds /\ everFailed \subseteq Months

\* A step moves no mark but its own member's, by a mark read or by the grant
\* that opens the chat to them, and none goes back.
MarkMovesOnlyOwn ==
    /\ last.moved # {} => last.op \in {"mark", "access"}
    /\ last.moved \subseteq {last.u}
    /\ last.back = {}

\* No answer serves the file of a post whose delete is on disk.
DeletedFileGone ==
    (last.op = "file" /\ last.ok) => ~posts[last.post].del

\* A page that answers shows every live post, and only live ones.
PageWhole ==
    (last.op = "page" /\ last.ok) => last.seen = LiveOnDisk

\* A change that answers an error after a failed READ wrote nothing, so the
\* member can send it again. (After a failed write the line can be on disk.)
FailedWritesNothing ==
    (last.op \in {"post", "delete", "mark"} /\ ~last.ok /\ ~last.wfail)
        => ~last.wrote

\* A connect gives the member the office, and an access change reaches the
\* member's sockets, also when this chat cannot be read.
SnapshotSent == last.op = "connect" => last.done
AccessChangeCompletes == last.op = "access" => last.done

\* What memory holds is what the disk has.
MemoryTrue ==
    /\ \A m \in Months : cache[m].held => cache[m] = Holds(OnDisk(m))
    /\ index.held =>
        /\ index.ids = LiveOnDisk
        /\ index.dels = {p \in PostIds : posts[p].del}

---------------------------------------------------------------------------
(* Witnesses: each must be violated (README "Witnesses") *)

W_FilesFailedThenGood == last.good \cap everFailed = {}
W_FilesSnapshotUnreadable == ~(last.op = "connect" /\ last.lost /\ last.done)
W_FilesAccessUnreadable == ~(last.op = "access" /\ last.lost /\ last.done)
W_FilesAccessMarks == ~(last.op = "access" /\ last.moved # {})
W_FilesMarkRefused == ~(last.op = "mark" /\ ~last.ok
                        /\ \E u \in Users : marks[u] # 0)
W_FilesPostRefused == ~(last.op = "post" /\ ~last.ok /\ ~last.wfail)
W_FilesFailedWriteOnDisk == ~(last.op = "delete" /\ last.wfail /\ last.wrote)
W_FilesFileServed == ~(last.op = "file" /\ last.ok
                       /\ \E p \in PostIds : posts[p].del)
W_FilesPageTwoMonths == ~(last.op = "page" /\ last.ok
                          /\ \A m \in Months : \E p \in last.seen :
                               posts[p].month = m)
===============================================================================
