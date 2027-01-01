------------------------------ MODULE PutBack ------------------------------
(***************************************************************************)
(* The apps of a member with their own OS user, when a switch of that OS   *)
(* user or a move of an agent stops them and the member's runner stops in  *)
(* the middle (server/member-app-move.ts, server/office-apps.ts            *)
(* putBackAppsOf, server/member-hosts.ts onMemberRunnerBack). See          *)
(* formal/apps/README.md, "The put-back".                                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Apps,   \* the member's apps
    Bugs    \* defects put back (README "Mutants")

Bug(b) == b \in Bugs

VARIABLES
    running,    \* app -> its unit runs
    note,       \* app -> AppRecord.ranBeforeMove: "none", "ran", "rested"
    intent,     \* app -> AppRecord.shouldRun: false after a person's Stop
    want,       \* app -> ghost: it ran, and since then no person stopped it,
                \* or asked for that, and it did not end by itself
    runner,     \* "up" or "gone"
    connected,  \* the office connected the runner since its start
    guard,      \* the runner's guard connection, as the office reads it:
                \* "none", "asked" (its answer is on the way), "open"
    closing,    \* the end of that connection is on the way
    lost,       \* the office read the end of a connection and no answer since
    move,       \* "none", "leaving" (appsLeave), "arriving" (appsArrive)
    left,       \* the apps that this move puts back or has put down
    before,     \* app -> its note before this move wrote one
    wrote,      \* app -> the note that this move wrote
    locked,     \* the office is locked
    back,       \* ghost: which pass last started an app
    skipped,    \* ghost: a return was told during this move or the last one
    cut,        \* ghost: the runner died during a pass
    badStart    \* ghost: a pass started an app of a running move, or in a lock

vars == <<running, note, intent, want, runner, connected, guard, closing, lost, move,
          left, before, wrote, locked, back, skipped, cut, badStart>>
appVars == <<running, note, intent, want>>
guardVars == <<connected, guard, closing, lost>>
moveVars == <<move, left, before, wrote>>
ghosts == <<back, skipped, cut, badStart>>

Notes == {"none", "ran", "rested"}
Passes == {"none", "return", "end", "connect"}

TypeOK ==
    /\ running \in [Apps -> BOOLEAN] /\ note \in [Apps -> Notes]
    /\ intent \in [Apps -> BOOLEAN] /\ want \in [Apps -> BOOLEAN]
    /\ runner \in {"up", "gone"} /\ connected \in BOOLEAN
    /\ guard \in {"none", "asked", "open"} /\ closing \in BOOLEAN
    /\ lost \in BOOLEAN
    /\ move \in {"none", "leaving", "arriving"} /\ left \subseteq Apps
    /\ before \in [Apps -> Notes] /\ wrote \in [Apps -> Notes]
    /\ locked \in BOOLEAN /\ back \in Passes /\ skipped \in BOOLEAN
    /\ cut \in BOOLEAN /\ badStart \in BOOLEAN

Init ==
    /\ running \in [Apps -> BOOLEAN] /\ want = running /\ intent = running
    /\ note = [a \in Apps |-> "none"] /\ before = note /\ wrote = note
    /\ runner = "up" /\ connected = TRUE /\ guard = "open"
    /\ closing = FALSE /\ lost = FALSE
    /\ move = "none" /\ left = {} /\ locked = FALSE
    /\ back = "none" /\ skipped = FALSE /\ cut = FALSE /\ badStart = FALSE

\* ---------------------------------------------------------------------------
\* The pass (putBackAppsOf, reconcileMemberApps, putBackMovedApps). It is
\* synchronous. `m` is the move as the pass sees it. With the runner up it
\* settles every app that has a note, or the runner dies on the way after some
\* of them; with the runner gone it settles none.
PassRuns(m) ==
    /\ connected'
    /\ m = "none" \/ Bug("passDuringMove")
    /\ ~locked \/ Bug("passWhileLocked")

Settle(S, name, m) ==
    LET starts == {a \in S : note[a] = "ran"
                              /\ (intent[a] \/ Bug("noIntentCheck"))} IN
    /\ running' = [a \in Apps |->
                     IF a \in S
                     THEN a \in starts \/ (Bug("passKeepsProcess") /\ running[a])
                     ELSE running[a]]
    /\ note' = [a \in Apps |-> IF a \in S THEN "none" ELSE note[a]]
    /\ back' = IF starts = {} THEN back ELSE name
    /\ badStart' = (badStart \/ (starts # {} /\ (m # "none" \/ locked)))

\* Sets the app variables, runner, closing and the ghosts but `skipped`.
\* `ends`: the value of closing with no death in the pass.
Pass(name, m, ends) ==
    LET noted == {a \in Apps : note[a] # "none"} IN
    IF ~PassRuns(m) \/ noted = {}
    THEN UNCHANGED <<running, note, runner, back, cut, badStart>>
         /\ closing' = ends
    ELSE IF runner = "gone"
    THEN /\ IF Bug("failedPassForgets")
            THEN note' = [a \in Apps |-> "none"]
            ELSE UNCHANGED note
         /\ UNCHANGED <<running, runner, back, cut, badStart>>
         /\ closing' = ends
    ELSE \/ /\ Settle(noted, name, m)
            /\ closing' = ends /\ UNCHANGED <<runner, cut>>
         \/ \E S \in SUBSET noted :
            /\ Settle(S, name, m)
            /\ runner' = "gone" /\ closing' = TRUE /\ cut' = TRUE

NoPass(ends) ==
    /\ closing' = ends
    /\ UNCHANGED <<running, note, runner, back, cut, badStart>>

\* ---------------------------------------------------------------------------
\* The runner and its guard connection (agent-runner/client.ts
\* RunnerProcessStops, member-hosts.ts setConnected).
RunnerDies ==
    /\ runner = "up" /\ runner' = "gone"
    /\ closing' = (guard # "none")
    /\ UNCHANGED <<appVars, connected, guard, lost, moveVars, locked, ghosts>>

\* systemd or a person starts it again.
RunnerStarts ==
    /\ runner = "gone" /\ runner' = "up"
    /\ UNCHANGED <<appVars, guardVars, moveVars, locked, ghosts>>

\* The office reads the end of the connection. The runner may be up again.
GuardEnds ==
    /\ connected /\ closing
    /\ guard' = "none" /\ closing' = FALSE /\ lost' = TRUE
    /\ UNCHANGED <<appVars, runner, connected, moveVars, locked, ghosts>>

GuardAsks ==
    /\ connected /\ guard = "none" /\ runner = "up"
    /\ guard' = "asked"
    /\ UNCHANGED <<appVars, runner, connected, closing, lost, moveVars, locked,
                   ghosts>>

\* The office reads the answer: the runner's return (onMemberRunnerBack). It
\* can be late: the runner may have died again since.
GuardAnswers ==
    /\ guard = "asked" /\ guard' = "open" /\ lost' = FALSE
    /\ UNCHANGED <<intent, want, connected, moveVars, locked>>
    /\ skipped' = (skipped \/ move # "none")
    /\ IF lost /\ ~Bug("noReturnPass")
       THEN Pass("return", move, closing)
       ELSE NoPass(closing)

\* A new connect, which replaces the connection. It tells onMemberConnected,
\* but nobody while a move runs.
Connect ==
    /\ runner = "up" /\ (~connected \/ lost \/ closing)
    /\ connected' = TRUE /\ guard' = "open" /\ lost' = FALSE
    /\ UNCHANGED <<intent, want, moveVars, locked, skipped>>
    /\ IF move = "none" THEN Pass("connect", move, FALSE) ELSE NoPass(FALSE)

\* ---------------------------------------------------------------------------
\* The move: a switch of the OS user, or a move of the agent that made the
\* apps. Only what ends on the member's own host is here: a move that worked
\* leaves nothing to put back there.

\* appsLeave writes the notes. The runner answers, but the office may not have
\* read its return yet, and a note of an earlier move can still be there.
MoveStarts ==
    /\ move = "none" /\ ~locked /\ connected /\ runner = "up"
    /\ move' = "leaving" /\ left' = {} /\ skipped' = FALSE
    /\ before' = note
    /\ note' = [a \in Apps |->
                  IF note[a] # "none" /\ ~(Bug("processWins") /\ running[a])
                  THEN note[a]
                  ELSE IF running[a] THEN "ran" ELSE "rested"]
    /\ wrote' = note'
    /\ UNCHANGED <<running, intent, want, runner, guardVars, locked, back, cut,
                   badStart>>

TearDown(a) ==
    /\ move = "leaving" /\ a \notin left /\ runner = "up"
    /\ running' = [running EXCEPT ![a] = FALSE]
    /\ left' = left \cup {a}
    /\ UNCHANGED <<note, intent, want, runner, guardVars, move, before, wrote, locked,
                   ghosts>>

\* The apps that the move did not reach get their earlier note again, but not
\* one whose note a person's Stop took away or changed meanwhile (restoreNotes).
Restored(reached) ==
    [b \in Apps |->
       IF b \in reached
          \/ (note[b] = "none" /\ ~Bug("restoreAll"))
          \/ (note[b] \notin {"none", wrote[b]} /\ ~Bug("restoreChanged"))
       THEN note[b] ELSE before[b]]

\* A teardown fails: the runner is gone, or systemd refused. The app may be
\* down already.
TearDownFails(a) ==
    /\ move = "leaving" /\ a \notin left
    /\ \E r \in {running[a], FALSE} : running' = [running EXCEPT ![a] = r]
    /\ move' = "arriving" /\ left' = left \cup {a}
    /\ note' = Restored(left')
    /\ UNCHANGED <<intent, want, runner, guardVars, before, wrote, locked, ghosts>>

\* The move ends before its first teardown: an agent does not stop, or an app
\* is busy with its sandbox. Nothing arrives then.
MoveGivesUp ==
    /\ move = "leaving" /\ left = {} /\ move' = "arriving"
    /\ note' = Restored({})
    /\ UNCHANGED <<running, intent, want, runner, guardVars, left, before, wrote,
                   locked, ghosts>>

\* The files did not move: every app is down and goes back.
MoveFails ==
    /\ move = "leaving" /\ left = Apps /\ move' = "arriving"
    /\ UNCHANGED <<appVars, runner, guardVars, left, before, wrote, locked, ghosts>>

\* appsArrive on the member's host, one app at a time.
Arrive(a) ==
    /\ move = "arriving" /\ a \in left /\ left' = left \ {a}
    /\ IF runner = "up"
       THEN /\ running' = [running EXCEPT ![a] = note[a] = "ran"]
            /\ note' = [note EXCEPT ![a] = "none"]
       ELSE UNCHANGED <<running, note>>
    /\ UNCHANGED <<intent, want, runner, guardVars, move, before, wrote, locked,
                   ghosts>>

\* The end of the command: the marks go, then the pass.
MoveEnds ==
    /\ move = "arriving" /\ left = {} /\ move' = "none"
    /\ before' = [a \in Apps |-> "none"] /\ wrote' = before'
    /\ UNCHANGED <<intent, want, connected, guard, lost, left, locked, skipped>>
    /\ IF Bug("noEndPass") THEN NoPass(closing) ELSE Pass("end", "none", closing)

\* ---------------------------------------------------------------------------
\* People, the apps, the lock and a restart of the office.
PersonStops(a) ==
    /\ runner = "up"
    /\ running' = [running EXCEPT ![a] = FALSE]
    /\ want' = [want EXCEPT ![a] = FALSE]
    /\ intent' = [intent EXCEPT ![a] = FALSE]
    /\ note' = IF Bug("stopKeepsNote") THEN note ELSE [note EXCEPT ![a] = "none"]
    /\ UNCHANGED <<runner, guardVars, moveVars, locked, ghosts>>

\* The app's host does not take the Stop: the person gets an error. With a note
\* in the record, that note now says that the app did not run (keepOffAfterMove,
\* routes/handlers/apps.ts). Its process can still be there. Without a note
\* nothing changes.
PersonStopFails(a) ==
    /\ note[a] # "none"
    /\ want' = [want EXCEPT ![a] = FALSE]
    /\ IF Bug("failedStopForgotten")
       THEN UNCHANGED <<intent, note>>
       ELSE /\ intent' = [intent EXCEPT ![a] = FALSE]
            /\ note' = [note EXCEPT ![a] = "rested"]
    /\ UNCHANGED <<running, runner, guardVars, moveVars, locked, ghosts>>

PersonStarts(a) ==
    /\ runner = "up" /\ connected /\ move = "none" /\ ~locked
    /\ running' = [running EXCEPT ![a] = TRUE]
    /\ want' = [want EXCEPT ![a] = TRUE]
    /\ intent' = [intent EXCEPT ![a] = TRUE]
    /\ note' = [note EXCEPT ![a] = "none"]
    /\ UNCHANGED <<runner, guardVars, moveVars, locked, ghosts>>

\* Not of an app with a note: its state was read when the move started.
EndsByItself(a) ==
    /\ running[a] /\ note[a] = "none"
    /\ running' = [running EXCEPT ![a] = FALSE]
    /\ want' = [want EXCEPT ![a] = FALSE]
    /\ UNCHANGED <<note, intent, runner, guardVars, moveVars, locked, ghosts>>

Lock ==
    /\ ~locked /\ locked' = TRUE
    /\ UNCHANGED <<appVars, runner, guardVars, moveVars, ghosts>>

\* Also the end of a lock. Only the records stay.
Restart ==
    /\ locked' = FALSE /\ connected' = FALSE /\ guard' = "none"
    /\ closing' = FALSE /\ lost' = FALSE /\ move' = "none" /\ left' = {}
    /\ before' = [a \in Apps |-> "none"] /\ wrote' = before'
    /\ UNCHANGED <<appVars, runner, ghosts>>

Next ==
    \/ RunnerDies \/ RunnerStarts \/ GuardEnds \/ GuardAsks \/ GuardAnswers
    \/ Connect \/ MoveStarts \/ MoveGivesUp \/ MoveFails
    \/ MoveEnds \/ Lock \/ Restart
    \/ \E a \in Apps :
        \/ TearDown(a) \/ TearDownFails(a) \/ Arrive(a)
        \/ PersonStops(a) \/ PersonStopFails(a) \/ PersonStarts(a) \/ EndsByItself(a)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Nothing is on the way: the runner answers and the office read it.
AtRest ==
    /\ runner = "up" /\ connected /\ guard = "open" /\ ~closing /\ ~lost
    /\ move = "none" /\ ~locked

\* An app that a move put down is up again once nothing is on the way.
NoAppLeftDown ==
    AtRest => \A a \in Apps : note[a] = "none" /\ (want[a] => running[a])

\* A Stop failed while the process of `a` ran, and the next pass ends it.
StopWaits(a) == note[a] = "rested" /\ ~intent[a]

\* Nothing starts an app that a person stopped or that ended by itself. One whose
\* Stop failed can run on only until the pass that takes its note.
OnlyWhatRan == \A a \in Apps : running[a] => want[a] \/ StopWaits(a)

\* No pass starts an app of a running move, or in a locked office.
NoStartInMoveOrLock == ~badStart

\* Witnesses: TLC must reach each.
W_BackByReturn == ~(AtRest /\ back = "return")
W_BackByEnd == ~(AtRest /\ back = "end" /\ skipped)
W_BackByConnect == ~(AtRest /\ back = "connect")
W_PassCut == ~(AtRest /\ cut /\ back # "none")
W_StopWaits == ~(\E a \in Apps : running[a] /\ StopWaits(a))
=============================================================================
