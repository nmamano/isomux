-------------------------------- MODULE Wake --------------------------------
(***************************************************************************)
(* The continue of a cut turn (formal/turns/README.md): the wake after a   *)
(* server restart, or the resume after a usage limit. It is owed until its *)
(* time comes, then queued, then a turn takes it.                          *)
(*                                                                         *)
(* It copies server/handoff-and-wake.ts (dueRestartWake, fireRestartWake,  *)
(* dueLimitResume, fireLimitResume, recordTurnStart,                       *)
(* restoreRestartWakes), server/restart-wake.ts (planRestartWakes,         *)
(* forgetWoken), the handoff gate of flushQueue and carryQueue             *)
(* (server/agent-manager.ts). Turns.tla holds the queue, the sessions and  *)
(* the engine; here a turn is one step long.                               *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    Limit,        \* TRUE: the run starts with a resume after a usage limit;
                  \* FALSE: with a wake after a restart
    MaxCrash,     \* restarts after a crash or a kill
    MaxStop,      \* restarts after a clean stop
    MaxArm,       \* automatic handoffs armed
    MaxPick,      \* pickers a member opens
    MaxHold,      \* conversation changes tried and file moves
    MaxTurn,      \* turns a member or the engine starts
    Bugs          \* rules taken out or put back (README "Teeth")

VARIABLES
    item,         \* the continue: "owed", "queued", "sent" or "none"
    kind,         \* "wake" or "limit"
    conv,         \* the agent's conversation; a handoff keeps the number,
                  \* since the fresh session goes on with the same work
    home,         \* the conversation whose turn was cut
    phase,        \* ManagedAgent.autoHandoffPhase: "none", "armed", "brief"
    picker,       \* a member's picker is open (inMultiStepFlow)
    hold,         \* a queue hold: "none", "conversation", "move"
    turn,         \* "none", "member", "engine", "brief", "continue"
    mark,         \* the record of that turn carries restartWake
    why,          \* why the continue is gone: "none" (it is not), "served",
                  \* "superseded" (a member's turn), "ended" (its
                  \* conversation), "wokenOnce" (its turn was cut again),
                  \* "skipped" (dropped with the work standing still)
    over,         \* a member's turn ran after the cut one
    leaked,       \* it reached another conversation
    stale,        \* it reached the agent after a member's turn
    cutWoken,     \* crashes in a row that cut a turn a wake started; a clean
                  \* stop, or a cut turn of a member's or the engine's,
                  \* starts the count again
    again,        \* a clean stop cut a turn that a wake started (witnesses)
    crashes, stops, arms, picks, holds, turns

vars == <<item, kind, conv, home, phase, picker, hold, turn, mark, why, over,
          leaked, stale, cutWoken, again, crashes, stops, arms, picks, holds,
          turns>>
counts == <<crashes, stops, arms, picks, holds, turns>>
ghost == <<leaked, stale, cutWoken, again>>

Bug(b) == b \in Bugs
Waits == item \in {"owed", "queued"}
Drop(r) == item' = "none" /\ why' = r

Init ==
    /\ item = "owed" /\ kind = (IF Limit THEN "limit" ELSE "wake")
    /\ conv = 0 /\ home = 0 /\ phase = "none" /\ picker = FALSE
    /\ hold = "none" /\ turn = "none" /\ mark = FALSE /\ why = "none"
    /\ over = FALSE /\ leaked = FALSE /\ stale = FALSE /\ cutWoken = 0
    /\ again = FALSE /\ stops = 0
    /\ crashes = 0 /\ arms = 0 /\ picks = 0 /\ holds = 0 /\ turns = 0

\* The continue is due (fireRestartWake, fireLimitResume). A state that ends
\* by itself keeps it owed, and it is tried again (CONTINUE_RETRY_MS): then
\* this step is not enabled. An armed handoff keeps nothing back.
Fire ==
    /\ item = "owed"
    /\ IF turn = "engine"
       THEN Bug("skipEngineTurn") /\ Drop("skipped")
       ELSE IF turn # "none" THEN Drop("skipped")
       ELSE IF picker
       THEN \/ Bug("skipPicker") /\ Drop("skipped")
            \/ Bug("queuePicker") /\ item' = "queued" /\ UNCHANGED why
       ELSE IF phase # "none" /\ Bug("skipArmed") THEN Drop("skipped")
       ELSE IF hold # "none"
       THEN Bug("skipHold") /\ Drop("skipped")
       ELSE item' = "queued" /\ UNCHANGED why
    /\ UNCHANGED <<kind, conv, home, phase, picker, hold, turn, mark, over,
                   ghost, counts>>

\* flushQueue: an armed handoff runs its brief turn first, and the item
\* waits; otherwise the item's turn starts.
Flush ==
    /\ item = "queued" /\ turn = "none" /\ ~picker /\ hold = "none"
    /\ IF phase = "armed"
       THEN /\ phase' = "brief" /\ turn' = "brief"
            /\ mark' = (kind = "wake" /\ ~Bug("briefNoMark"))
            /\ UNCHANGED <<item, why, leaked, stale>>
       ELSE /\ turn' = "continue" /\ item' = "sent" /\ why' = "served"
            /\ mark' = (kind = "wake")
            /\ leaked' = (leaked \/ conv # home)
            /\ stale' = (stale \/ over)
            /\ UNCHANGED phase
    /\ UNCHANGED <<kind, conv, home, picker, hold, over, cutWoken, again,
                   counts>>

\* The brief turn ended. With a brief, the fresh session goes on with the
\* work, and the queue goes to it. Without one, the queue goes to the old
\* session.
BriefEnd ==
    /\ turn = "brief" /\ turn' = "none" /\ phase' = "none" /\ mark' = FALSE
    /\ UNCHANGED <<item, kind, conv, home, picker, hold, why, over, ghost,
                   counts>>

TurnEnd ==
    /\ turn \in {"member", "engine", "continue"}
    /\ turn' = "none" /\ mark' = FALSE
    /\ UNCHANGED <<item, kind, conv, home, phase, picker, hold, why, over,
                   ghost, counts>>

\* A sample of a completed turn, or a new token value, arms the automatic
\* handoff. A Claude process that resumes a session whose background work a
\* restart cut reports such a turn before it takes any input.
Arm ==
    /\ turn = "none" /\ phase = "none" /\ arms < MaxArm
    /\ arms' = arms + 1 /\ phase' = "armed"
    /\ UNCHANGED <<item, kind, conv, home, picker, hold, turn, mark, why, over,
                   ghost, crashes, stops, picks, holds, turns>>

OpenPicker ==
    /\ turn = "none" /\ hold = "none" /\ ~picker /\ picks < MaxPick
    /\ picks' = picks + 1 /\ picker' = TRUE
    /\ UNCHANGED <<item, kind, conv, home, phase, hold, turn, mark, why, over,
                   ghost, crashes, stops, arms, holds, turns>>

\* The member picks or cancels.
ClosePicker ==
    /\ picker /\ picker' = FALSE
    /\ UNCHANGED <<item, kind, conv, home, phase, hold, turn, mark, why, over,
                   ghost, counts>>

\* A member's message starts a turn of its own: typed over a picker it goes
\* past the queue; without one it goes behind the queue. Either way the agent
\* works again, so the continue goes.
MemberTurn ==
    /\ turn = "none" /\ hold = "none" /\ turns < MaxTurn
    /\ picker \/ (item # "queued" /\ phase = "none")
    /\ turns' = turns + 1 /\ turn' = "member" /\ picker' = FALSE /\ mark' = FALSE
    /\ IF item = "owed" \/ (item = "queued" /\ ~Bug("directKeepsQueued"))
       THEN Drop("superseded") /\ UNCHANGED over
       ELSE UNCHANGED <<item, why>> /\ over' = (over \/ item = "queued")
    /\ UNCHANGED <<kind, conv, home, phase, hold, ghost, crashes, stops, arms,
                   picks, holds>>

\* A turn of the engine's own (a report of background work) does not go on
\* with the cut work. After a boot no such work is left, so none starts
\* before a wake.
EngineTurn ==
    /\ turn = "none" /\ hold = "none" /\ turns < MaxTurn
    /\ ~(kind = "wake" /\ Waits)
    /\ turns' = turns + 1 /\ turn' = "engine" /\ mark' = FALSE
    /\ UNCHANGED <<item, kind, conv, home, phase, picker, hold, why, over,
                   ghost, crashes, stops, arms, picks, holds>>

\* A conversation change (a /resume pick, an edit) or a move of the member's
\* files holds the queue.
HoldStart ==
    /\ turn = "none" /\ hold = "none" /\ holds < MaxHold
    /\ holds' = holds + 1 /\ picker' = FALSE
    /\ hold' \in {"conversation", "move"}
    /\ UNCHANGED <<item, kind, conv, home, phase, turn, mark, why, over, ghost,
                   crashes, stops, arms, picks, turns>>

\* The step of every conversation change that is no handoff: carryQueue drops
\* a queued continue, resetContextUsage an owed one.
Change ==
    /\ conv' = conv + 1 /\ phase' = "none"
    /\ IF \/ item = "queued" /\ ~Bug("carryQueued")
          \/ item = "owed" /\ ~Bug("keepOwed")
       THEN Drop("ended")
       ELSE UNCHANGED <<item, why>>

\* A move ends; a change ends in the new conversation or fails.
HoldEnd ==
    /\ hold # "none" /\ hold' = "none"
    /\ \/ UNCHANGED <<conv, phase, item, why>>
       \/ hold = "conversation" /\ Change
    /\ UNCHANGED <<kind, home, picker, turn, mark, over, ghost, counts>>

\* /clear: no hold, and it ends a running turn.
Clear ==
    /\ hold = "none" /\ holds < MaxHold /\ holds' = holds + 1
    /\ Change
    /\ turn' = "none" /\ mark' = FALSE /\ picker' = FALSE
    /\ UNCHANGED <<kind, home, hold, over, ghost, crashes, stops, arms, picks,
                   turns>>

\* The server restarts. A cut turn that no wake started gets a wake; one that
\* a wake started gets none, and a wake still in the queue goes too.
\* `forgets`: the boot does not count the wakes of the runs before, so a turn
\* that a wake started goes on too. Its wake is owed again, or still queued.
Boot(forgets) ==
    /\ phase' = "none" /\ picker' = FALSE /\ hold' = "none"
    /\ turn' = "none" /\ mark' = FALSE
    /\ IF turn # "none" /\ (~mark \/ (forgets /\ item # "queued"))
       THEN /\ item' = "owed" /\ kind' = "wake" /\ home' = conv
            /\ why' = "none" /\ over' = FALSE
       ELSE IF turn # "none" /\ Waits /\ ~forgets
       THEN Drop("wokenOnce") /\ UNCHANGED <<kind, home, over>>
       ELSE UNCHANGED <<item, why, kind, home, over>>
    /\ UNCHANGED <<conv, leaked, stale, arms, picks, holds, turns>>

\* The server crashed or was killed.
Crash ==
    /\ crashes < MaxCrash /\ crashes' = crashes + 1
    /\ cutWoken' = IF turn \in {"member", "engine"} THEN 0
                   ELSE IF turn # "none" /\ kind = "wake" THEN cutWoken + 1
                   ELSE cutWoken
    /\ Boot(Bug("crashForgives"))
    /\ UNCHANGED <<stops, again>>

\* The server got a stop signal: an update, or a restart on purpose.
CleanStop ==
    /\ stops < MaxStop /\ stops' = stops + 1
    /\ cutWoken' = 0 /\ again' = (again \/ mark)
    /\ Boot(~Bug("guardOnStop"))
    /\ UNCHANGED crashes

Next ==
    \/ Fire \/ Flush \/ BriefEnd \/ TurnEnd \/ Arm \/ OpenPicker \/ ClosePicker
    \/ MemberTurn \/ EngineTurn \/ HoldStart \/ HoldEnd \/ Clear
    \/ Crash \/ CleanStop

\* A picker closes and a hold ends in the end; no member step has to happen.
Spec ==
    /\ Init /\ [][Next]_vars
    /\ WF_vars(Fire) /\ WF_vars(Flush) /\ WF_vars(BriefEnd) /\ WF_vars(TurnEnd)
    /\ WF_vars(ClosePicker) /\ WF_vars(HoldEnd)

-----------------------------------------------------------------------------
TypeOK ==
    /\ item \in {"owed", "queued", "sent", "none"} /\ kind \in {"wake", "limit"}
    /\ phase \in {"none", "armed", "brief"} /\ (phase = "brief" <=> turn = "brief")
    /\ hold \in {"none", "conversation", "move"}
    /\ turn \in {"none", "member", "engine", "brief", "continue"}
    /\ (why = "none" <=> Waits)

\* The work never stands still in silence: a continue goes only when its turn
\* ran, a member's turn took its place, its conversation ended, or a crash cut
\* its own turn.
NeverSkipped == why # "skipped"
\* It never speaks to a conversation it is not of, nor after a later turn.
NeverLeaks == ~leaked
NeverStale == ~stale
\* A turn that crashes the server cannot make a restart loop.
NoRestartLoop == cutWoken <= 1
\* After a clean stop each cut turn goes on.
GoesOnAfterStop == [][(stops' # stops /\ turn # "none") => Waits']_vars
\* Liveness: it does not wait for ever.
Settles == Waits ~> ~Waits

-----------------------------------------------------------------------------
(* Witnesses: each step must be reachable. *)
W_QueuedAtHandoff == ~(turn = "brief" /\ item = "queued")
W_FiredAfterPick == ~(item = "sent" /\ picks = 1)
W_FiredAfterHold == ~(item = "sent" /\ holds = 1 /\ conv = 0)
W_Superseded == why # "superseded"
W_Ended == why # "ended"
W_WokenOnce == why # "wokenOnce"
W_StopCutsWoken == ~again
W_WokenAgain == ~(again /\ turn = "continue" /\ mark /\ crashes = 0 /\ turns = 0)
W_CrashAfterStop == ~(again /\ why = "wokenOnce" /\ crashes = 1 /\ turns = 0)
W_AfterEngineTurn == ~(item = "sent" /\ kind = "limit" /\ turns = 1)
=============================================================================
