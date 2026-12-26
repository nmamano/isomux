----------------------------- MODULE Leftovers -----------------------------
(* What a terminal or a command run of an agent leaves running, and a change
   of the host that the agent runs on (server/left-processes.ts with
   endWork of server/agent-host-work.ts). One terminal or command and the
   programs of its session, on the old host. README "What stays running". *)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Progs,      \* the programs started in it
    Bugs        \* defects put back

Bug(b) == b \in Bugs

\* The least that ends a program: the hang-up, SIGTERM, SIGKILL, or nothing
\* that the old OS user can send (a root program of sudo).
Ends == {"hup", "term", "kill", "root"}

VARIABLES
    main,     \* the shell or the command: "none" | "run" | "over"
    prog,     \* program -> [st, ends]
    tracked,  \* the work is still in the agent's host work
    move,     \* "none" | "ending" | "moved" | "failed"
    asked,    \* the end was asked once; the next one forces
    runner,   \* the old host's runner answers
    steps     \* SIGKILL reached the session in this move

vars == <<main, prog, tracked, move, asked, runner, steps>>

Alive == {p \in Progs : prog[p].st = "alive"}
\* After a signal that ends the kinds in ks.
After(ks) == [p \in Progs |->
  IF prog[p].st = "alive" /\ prog[p].ends \in ks
  THEN [prog[p] EXCEPT !.st = "gone"] ELSE prog[p]]
AliveIn(pr) == {p \in Progs : pr[p].st = "alive"}

Init ==
  /\ main = "none" /\ tracked = FALSE /\ move = "none"
  /\ prog = [p \in Progs |-> [st |-> "none", ends |-> "hup"]]
  /\ asked = FALSE /\ runner = TRUE /\ steps = FALSE

\* No new work starts while the host changes (assertMayStart).
Open ==
  /\ main = "none" /\ move = "none"
  /\ main' = "run" /\ tracked' = TRUE
  /\ UNCHANGED <<prog, move, asked, runner, steps>>

\* A program of the session starts another one as long as one is alive.
Start(p, e) ==
  /\ prog[p].st = "none" /\ (main = "run" \/ Alive # {})
  /\ move \in {"none", "ending"}
  /\ prog' = [prog EXCEPT ![p] = [st |-> "alive", ends |-> e]]
  /\ UNCHANGED <<main, tracked, move, asked, runner, steps>>

ProgEnds(p) ==
  /\ prog[p].st = "alive"
  /\ prog' = [prog EXCEPT ![p].st = "gone"]
  /\ UNCHANGED <<main, tracked, move, asked, runner, steps>>

\* It ends by itself, by a close of the panel, or at the first ask of a move:
\* a hang-up. The work stays while a program is left. Bug "mainOnly": it goes
\* with the shell or the command.
MainOver ==
  /\ main = "run"
  /\ main' = "over"
  /\ prog' = After({"hup"})
  /\ asked' = (move = "ending")
  /\ tracked' = (AliveIn(prog') # {} /\ ~Bug("mainOnly"))
  /\ UNCHANGED <<move, runner, steps>>

MoveStart ==
  /\ move = "none"
  /\ move' = "ending" /\ asked' = FALSE
  /\ UNCHANGED <<main, prog, tracked, runner, steps>>

MayEnd == move = "ending" /\ main = "over" /\ tracked

\* end(FALSE), then end(TRUE) again and again. The office counts what is
\* left. Bug "trustsStep": the answer of the step counts, and a program of
\* the member fakes it.
EndStep ==
  /\ MayEnd /\ runner
  /\ LET force == asked
         after == After(IF force THEN {"hup", "term", "kill"} ELSE {"hup", "term"})
     IN /\ prog' = after
        /\ tracked' = (AliveIn(after) # {} /\ ~Bug("trustsStep"))
        /\ steps' = (steps \/ force)
  /\ asked' = TRUE
  /\ UNCHANGED <<main, move, runner>>

\* The office's count alone finds that nothing is left.
Counted ==
  /\ main = "over" /\ tracked /\ Alive = {}
  /\ tracked' = FALSE
  /\ UNCHANGED <<main, prog, move, asked, runner, steps>>

RunnerDies ==
  /\ runner /\ runner' = FALSE
  /\ UNCHANGED <<main, prog, tracked, move, asked, steps>>

\* Several ends in a row met no runner: what is left is given up.
GiveUp ==
  /\ MayEnd /\ ~runner
  /\ tracked' = FALSE
  /\ UNCHANGED <<main, prog, move, asked, runner, steps>>

MoveEnd ==
  /\ move = "ending" /\ ~tracked /\ main # "run"
  /\ move' = "moved"
  /\ UNCHANGED <<main, prog, tracked, asked, runner, steps>>

\* endWork's limit: something did not end.
MoveFail ==
  /\ move = "ending" /\ tracked
  /\ move' = "failed"
  /\ UNCHANGED <<main, prog, tracked, asked, runner, steps>>

Next ==
  \/ Open \/ MainOver \/ MoveStart \/ EndStep \/ Counted
  \/ RunnerDies \/ GiveUp \/ MoveEnd \/ MoveFail
  \/ \E p \in Progs : ProgEnds(p) \/ \E e \in Ends : Start(p, e)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ main \in {"none", "run", "over"}
  /\ move \in {"none", "ending", "moved", "failed"}
  /\ \A p \in Progs : prog[p].st \in {"none", "alive", "gone"} /\ prog[p].ends \in Ends

\* After the change nothing of the session runs on the old host, unless its
\* runner was gone.
NothingLeft == move = "moved" /\ runner => Alive = {}

\* A program that is left is known, so that a later move can end it.
LeftIsTracked == main = "over" /\ Alive # {} /\ runner => tracked

\* Witnesses: each must be reachable.
W_LeftByClose == ~(main = "over" /\ move = "none" /\ \E p \in Alive : prog[p].ends = "kill")
W_MovedAfterKill == ~(move = "moved" /\ steps)
W_RootFails == ~(move = "failed" /\ \E p \in Alive : prog[p].ends = "root")
W_GivenUp == ~(move = "moved" /\ Alive # {})
=============================================================================
