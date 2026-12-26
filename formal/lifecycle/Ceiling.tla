------------------------------ MODULE Ceiling ------------------------------
(***************************************************************************)
(* The access changes of one agent, which run one at a time, and the agent *)
(* ceilings that move while a change waits (formal/lifecycle/README.md,    *)
(* "Ceiling"). Each change is judged when it is asked for and lands later. *)
(* Lifecycle.tla takes an access change and a manager change as one step.  *)
(***************************************************************************)
EXTENDS Naturals, Sequences

\* BEGIN CONFORMANCE
\* What is judged when a change lands, not when it was asked for.
\* "ceiling": an access change reads its manager's ceiling at its turn
\* (applyAccess). "stop": a move down leaves an agent alone that is at or
\* below its stop by then (moveAccessDown). "manager": a manager change reads
\* the new manager's ceiling in the step that gives the agent over
\* (transferOnOneHost, moveAgentHost). "undo": a failed host move gives back
\* only what its own move down took (moveAgentHost).
JUDGED_AT_LANDING == {
    "ceiling", "stop", "manager", "undo"
}
\* END CONFORMANCE

CONSTANTS
    Bugs,        \* entries of JUDGED_AT_LANDING taken out (README, "Ceiling")
    MaxSteps     \* bounds the requests, pack saves and manager changes

STOPS == <<"chat", "office", "web", "standard", "privileged">>
Stops == {STOPS[i] : i \in 1..Len(STOPS)}
Members == {"M", "V"}
Ceilings == {"none", "chat", "office", "web"}
\* The stops the agent's engine cannot run: none, all below Standard, or one.
Engines == {{}, {"chat", "office", "web"}, {"office"}}
None == "-"
NoMove == [on |-> FALSE]

Judged(f) == f \in JUDGED_AT_LANDING /\ f \notin Bugs

\* "none" (no pack) ranks above every stop.
Rank(s) == IF \E i \in 1..Len(STOPS) : STOPS[i] = s
           THEN CHOOSE i \in 1..Len(STOPS) : STOPS[i] = s ELSE Len(STOPS) + 1
AtOrBelow(s, t) == Rank(s) <= Rank(t)

VARIABLES
    stop,    \* the agent's stop
    mgr,     \* its manager
    ceil,    \* member -> the ceiling of their pack, "none" for no pack
    cannot,  \* the stops its engine cannot run
    q,       \* the access changes that wait, in order: [kind, to]. "set": a
             \* member asked; "down": after a pack save; "mine": the move down
             \* of the manager change; "back": its undo
    move,    \* the manager change under way, or NoMove
    want,    \* ghost: the stop of the last member's change that landed
    ev,      \* the last step, for the properties
    steps

vars == <<stop, mgr, ceil, cannot, q, move, want, ev, steps>>

\* clampFor (server/member-ceiling.ts), with folder rules that allow. The
\* table CEILING_CLAMP of Lifecycle.tla holds it over every stop.
Clamp(s, c) == IF AtOrBelow(s, c) THEN "keep"
               ELSE IF c \in cannot THEN "cannot" ELSE "move"

Queue(kind, to) == q' = Append(q, [kind |-> kind, to |-> to])
Waits(kind) == \E i \in 1..Len(q) : q[i].kind = kind
Step == steps < MaxSteps /\ steps' = steps + 1

\* ---------------------------------------------------------------------------
\* Steps

\* agents.setAccess: the route checks the ceiling and the engine now, and
\* refuses while the agent moves between hosts (movingRefusal).
Request(s) ==
    /\ Step /\ ~(move.on /\ move.host)
    /\ AtOrBelow(s, ceil[mgr]) /\ s \notin cannot
    /\ Queue("set", s)
    /\ ev' = [kind |-> "request"]
    /\ UNCHANGED <<stop, mgr, ceil, cannot, move, want>>

\* A pack save (users.setAccess): refused while the member's agent cannot
\* move down; then moveMemberAgentsDown judges the agent and queues its move.
Save(m, c) ==
    /\ Step /\ c # ceil[m]
    /\ mgr = m => Clamp(stop, c) # "cannot"
    /\ ceil' = [ceil EXCEPT ![m] = c]
    /\ IF mgr = m /\ Clamp(stop, c) = "move" THEN Queue("down", c) ELSE q' = q
    /\ ev' = [kind |-> "save"]
    /\ UNCHANGED <<stop, mgr, cannot, move, want>>

\* The turn of the first change in the queue (applyAccess): the read of the
\* ceiling and the write are one step. When the engine cannot run at the
\* ceiling, only a step down lands.
Landing(e) ==
    IF e.kind \in {"down", "mine"} /\ Judged("stop") /\ AtOrBelow(stop, e.to)
    THEN stop
    ELSE IF ~Judged("ceiling") THEN e.to
    ELSE CASE Clamp(e.to, ceil[mgr]) = "keep" -> e.to
           [] Clamp(e.to, ceil[mgr]) = "move" -> ceil[mgr]
           [] OTHER -> IF AtOrBelow(e.to, stop) THEN e.to ELSE stop

Land ==
    /\ q # <<>>
    /\ LET e == Head(q)
           s == Landing(e)
       IN /\ stop' = s
          /\ want' = IF e.kind = "set" THEN e.to ELSE want
          /\ move' = IF e.kind = "back" THEN NoMove
                     ELSE IF e.kind = "mine" /\ move.took = None /\ s # stop
                     THEN [move EXCEPT !.took = stop] ELSE move
          /\ ev' = [kind |-> "land", by |-> e.kind, asked |-> e.to,
                    before |-> stop,
                    cannot |-> Clamp(e.to, ceil[mgr]) = "cannot"]
    /\ q' = Tail(q)
    /\ UNCHANGED <<mgr, ceil, cannot, steps>>

\* A manager change to member m, on one host or between two: refused when the
\* agent cannot run at the new ceiling. A move between hosts then waits for
\* the files. On one host no time passes before the first lap; the model
\* allows some, which only adds behaviours.
Begin(m, host) ==
    /\ Step /\ ~move.on /\ m # mgr
    /\ Clamp(stop, ceil[m]) # "cannot"
    /\ move' = [on |-> TRUE, to |-> m, host |-> host, undo |-> FALSE,
                before |-> stop, first |-> Clamp(stop, ceil[m]),
                firstTo |-> ceil[m], laps |-> 0, took |-> None]
    /\ ev' = [kind |-> "begin"]
    /\ UNCHANGED <<stop, mgr, ceil, cannot, q, want>>

\* What the manager change does when its move down has landed. Judged at the
\* landing: another lap while the new ceiling is lower than the agent. Else
\* the clamp of the beginning, once.
Verdict == IF Judged("manager") THEN Clamp(stop, ceil[move.to])
           ELSE IF move.laps = 0 THEN move.first ELSE "keep"

Ready == move.on /\ ~move.undo /\ ~Waits("mine")

\* The move goes back. The code before gave back the stop of the beginning
\* after any move down of its own.
GiveBack ==
    LET to == IF Judged("undo") THEN move.took
              ELSE IF move.laps > 0 THEN move.before ELSE None
    IN IF to = None \/ ~move.host THEN move' = NoMove /\ q' = q
       ELSE move' = [move EXCEPT !.undo = TRUE] /\ Queue("back", to)

Lap ==
    /\ Ready
    /\ CASE Verdict = "keep" ->
              /\ mgr' = move.to /\ move' = NoMove /\ q' = q
              /\ ev' = [kind |-> "manager", laps |-> move.laps]
         [] Verdict = "move" ->
              /\ Queue("mine", IF Judged("manager") THEN ceil[move.to] ELSE move.firstTo)
              /\ move' = [move EXCEPT !.laps = @ + 1]
              /\ mgr' = mgr /\ ev' = [kind |-> "lap"]
         [] OTHER ->
              /\ GiveBack /\ mgr' = mgr
              /\ ev' = [kind |-> "refuse", laps |-> move.laps]
    /\ UNCHANGED <<stop, ceil, cannot, want, steps>>

\* A move between hosts fails before the manager is written.
Fail ==
    /\ Ready /\ move.host
    /\ GiveBack
    /\ ev' = [kind |-> "fail"]
    /\ UNCHANGED <<stop, mgr, ceil, cannot, want, steps>>

\* ---------------------------------------------------------------------------

Init ==
    /\ cannot \in Engines
    /\ stop \in Stops \ cannot /\ want = stop
    /\ mgr = "M"
    /\ ceil = [m \in Members |-> "none"]
    /\ q = <<>> /\ move = NoMove
    /\ ev = [kind |-> "none"] /\ steps = 0

Next ==
    \/ \E s \in Stops : Request(s)
    \/ \E m \in Members, c \in Ceilings : Save(m, c)
    \/ \E m \in Members, h \in BOOLEAN : Begin(m, h)
    \/ Land \/ Lap \/ Fail

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties

TypeOK ==
    /\ stop \in Stops /\ want \in Stops /\ mgr \in Members
    /\ ceil \in [Members -> Ceilings]
    /\ \A i \in 1..Len(q) : q[i].to \in Stops

\* The agent is at or below its manager's ceiling, or the move down of a pack
\* save, to a stop at or below that ceiling, waits.
AtCeiling ==
    \/ AtOrBelow(stop, ceil[mgr])
    \/ \E i \in 1..Len(q) : q[i].kind = "down" /\ AtOrBelow(q[i].to, ceil[mgr])
\* With nothing under way there is no excuse.
AtCeilingAtRest == q = <<>> /\ ~move.on => AtOrBelow(stop, ceil[mgr])
\* No step of the office puts the agent above the member's last choice.
WithinLastChoice == AtOrBelow(stop, want)

\* ---------------------------------------------------------------------------
\* Witnesses: each must be reachable (check.sh expects each violated).

\* A member's change that the ceiling lowered at its turn.
W_Lowered == ~(ev.kind = "land" /\ ev.by = "set" /\ stop # ev.asked /\ ~ev.cannot)
\* A move down that found the agent lower.
W_LeftAlone == ~(ev.kind = "land" /\ ev.by = "down" /\ Rank(ev.before) < Rank(ev.asked))
\* A raise that did not land: the engine cannot run at the ceiling.
W_CannotStays == ~(ev.kind = "land" /\ ev.by = "set" /\ ev.cannot)
W_SecondLap == ~(ev.kind = "manager" /\ ev.laps = 2)
\* A manager change refused after its own move down.
W_LateRefuse == ~(ev.kind = "refuse" /\ ev.laps > 0)
W_Undo == ~(ev.kind = "land" /\ ev.by = "back" /\ stop # ev.before)

=============================================================================
