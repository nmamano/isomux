--------------------------- MODULE LeftSchedules ---------------------------
(* What the runs of schedules leave running, the delete of a schedule, and a
   change of the host that its runs use (server/cronjob-host-hold.ts,
   stopJobRuns and deleteCronjob of server/cronjob-manager.ts,
   server/left-commands.ts). README "What the runs of schedules leave". *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Runs,       \* the runs, each of one schedule
    Bugs        \* defects put back

Bug(b) == b \in Bugs

\* Three schedules: two of the member m, made by her agents a and b, and one
\* of the member x.
Scheds == {"ma", "mb", "xc"}
OwnerOf(s) == IF s = "xc" THEN "x" ELSE "m"
MakerOf(s) == CASE s = "ma" -> "a" [] s = "mb" -> "b" [] s = "xc" -> "c"

\* What ends a program: the stop of its command, a signal by its marker, or
\* nothing that the old OS user can send (a root program).
Ends == {"stop", "mark", "root"}
\* m's OS user is switched, or her agent a moves to another manager.
Kinds == {"switch", "move"}

VARIABLES
    sched,    \* schedule -> "live" | "deleted" | "old" (deleted before the
              \* history kept an owner)
    run,      \* run -> [of, st]: its schedule, "none" | "live" | "over"
    prog,     \* run -> [st, ends, late]: a program of its commands: "none" |
              \* "busy" (its command runs) | "left" | "gone"; late: it started
              \* after the last stop of the run
    step,     \* run -> "none" | "wait" | "done": the step by marker of a stop
    change,   \* "none" | "ending" | "moved" | "failed"
    kind,     \* what changes the host
    runner,   \* the old host's runner answers
    wrong,    \* what a step ended that it must leave
    inHold,   \* the schedules that were deleted while the hold waited
    taken     \* the runs whose program the change itself ended

vars == <<sched, run, prog, step, change, kind, runner, wrong, inHold, taken>>

Alive(p) == p.st \in {"busy", "left"}
RunsOf(s) == {r \in Runs : run[r].st # "none" /\ run[r].of = s}

\* Whose host changes.
Mine(s) == OwnerOf(s) = "m" /\ (kind = "switch" \/ MakerOf(s) = "a")

\* The deleted schedules that the office still knows the owner of. Bug
\* "noOwner": the history keeps none.
OwnerKnown(s) == sched[s] = "live" \/ (sched[s] = "deleted" /\ ~Bug("noOwner"))
\* What the hold matches. Bug "noMaker": the history keeps the owner without
\* the agent that made the schedule, so a move matches each of the owner's.
Matches(s) ==
  /\ OwnerKnown(s)
  /\ \/ Mine(s)
     \/ Bug("noMaker") /\ sched[s] = "deleted" /\ OwnerOf(s) = "m"
\* Whose live runs the hold stops and waits for. Bug "followUntracked": not a
\* turn in a run of a deleted schedule.
Tracks(s) == Matches(s) /\ ~(Bug("followUntracked") /\ sched[s] # "live")
Held(s) == change = "ending" /\ Tracks(s)
\* The schedules whose left programs the change ends. Bug "endsUnknown": also
\* each marker of a run that no schedule knows. Bug "readEarly": it reads the
\* deleted schedules before it waits.
EndsLeftOf(s) ==
  \/ Matches(s) /\ ~(Bug("readEarly") /\ s \in inHold)
  \/ Bug("endsUnknown") /\ sched[s] # "live"

\* One state for each program that ended.
Gone == [st |-> "gone", ends |-> "stop", late |-> FALSE]
\* The stop of a run's own command.
AfterStop(p) ==
  IF p.st # "busy" THEN p
  ELSE IF p.ends = "stop" THEN Gone
  ELSE [p EXCEPT !.st = "left"]
\* A step by marker.
AfterMark(p) ==
  IF Alive(p) /\ p.ends # "root" THEN Gone ELSE p

Init ==
  /\ sched = [s \in Scheds |-> "live"]
  /\ run = [r \in Runs |-> [of |-> "ma", st |-> "none"]]
  /\ prog = [r \in Runs |-> [st |-> "none", ends |-> "stop", late |-> FALSE]]
  /\ step = [r \in Runs |-> "none"]
  /\ change = "none" /\ kind \in Kinds
  /\ runner = TRUE /\ wrong = {} /\ inHold = {} /\ taken = {}

Before == change \in {"none", "ending"}

Fire(r, s) ==
  /\ Before /\ run[r].st = "none" /\ sched[s] = "live" /\ ~Held(s)
  /\ run' = [run EXCEPT ![r] = [of |-> s, st |-> "live"]]
  /\ UNCHANGED <<sched, prog, step, change, kind, runner, wrong, inHold, taken>>

\* An owner writes into a finished run, also of a deleted schedule: the same
\* marker.
FollowUp(r) ==
  /\ Before /\ run[r].st = "over"
  /\ ~Held(run[r].of)
  /\ run' = [run EXCEPT ![r].st = "live"]
  /\ UNCHANGED <<sched, prog, step, change, kind, runner, wrong, inHold, taken>>

Start(r, e) ==
  /\ run[r].st = "live" /\ prog[r].st \in {"none", "gone"}
  /\ prog' = [prog EXCEPT ![r] =
       [st |-> "busy", ends |-> e, late |-> step[r] # "none"]]
  /\ UNCHANGED <<sched, run, step, change, kind, runner, wrong, inHold, taken>>

\* The command ends and leaves the program.
CommandEnds(r) ==
  /\ prog[r].st = "busy"
  /\ prog' = [prog EXCEPT ![r].st = "left"]
  /\ UNCHANGED <<sched, run, step, change, kind, runner, wrong, inHold, taken>>

ProgEnds(r) ==
  /\ Alive(prog[r])
  /\ prog' = [prog EXCEPT ![r] = Gone]
  /\ UNCHANGED <<sched, run, step, change, kind, runner, wrong, inHold, taken>>

RunEnds(r) ==
  /\ run[r].st = "live"
  /\ run' = [run EXCEPT ![r].st = "over"]
  /\ prog' = [prog EXCEPT ![r] = AfterStop(prog[r])]
  /\ UNCHANGED <<sched, step, change, kind, runner, wrong, inHold, taken>>

\* A delete or a turn-off: the live runs stop, and a step by marker ends what
\* they left. Bug "deleteNoStep": no step. Bug "deleteEndsAll": the step also
\* takes the runs that finished before.
Stop(s) ==
  LET live == {r \in RunsOf(s) : run[r].st = "live"}
      stepped == IF Bug("deleteEndsAll") THEN RunsOf(s) ELSE live
  IN /\ run' = [r \in Runs |->
          IF r \in live THEN [run[r] EXCEPT !.st = "over"] ELSE run[r]]
     /\ prog' = [r \in Runs |->
          IF r \in live THEN [AfterStop(prog[r]) EXCEPT !.late = FALSE]
          ELSE prog[r]]
     /\ step' = [r \in Runs |->
          IF r \in live /\ Bug("deleteNoStep") THEN "done"
          ELSE IF r \in stepped THEN "wait" ELSE step[r]]
     /\ wrong' = IF \E r \in stepped \ live : Alive(prog[r]) /\ prog[r].ends # "root"
                 THEN wrong \cup {"earlier"} ELSE wrong

Delete(s) ==
  /\ Before /\ sched[s] = "live"
  /\ sched' = [sched EXCEPT ![s] = "deleted"]
  /\ inHold' = IF change = "ending" THEN inHold \cup {s} ELSE inHold
  /\ Stop(s)
  /\ UNCHANGED <<change, kind, runner, taken>>

\* Before the update: the history has no owner.
DeletedBefore(s) ==
  /\ change = "none" /\ sched[s] = "live"
  /\ \A r \in RunsOf(s) : run[r].st = "over" /\ step[r] = "none"
  /\ sched' = [sched EXCEPT ![s] = "old"]
  /\ UNCHANGED <<run, prog, step, change, kind, runner, wrong, inHold, taken>>

TurnOff(s) ==
  /\ Before /\ sched[s] = "live"
  /\ \E r \in RunsOf(s) : run[r].st = "live"
  /\ Stop(s)
  /\ UNCHANGED <<sched, change, kind, runner, inHold, taken>>

\* The step of a stop. What it cannot end keeps it waiting. Bug "noLimit": it
\* also takes what a later follow-up started.
Step(r) ==
  /\ step[r] = "wait"
  /\ LET takes == ~prog[r].late \/ Bug("noLimit")
         after == IF runner /\ takes THEN AfterMark(prog[r]) ELSE prog[r]
     IN /\ prog' = [prog EXCEPT ![r] = after]
        /\ step' = [step EXCEPT ![r] =
             IF runner /\ takes /\ Alive(after) THEN "wait" ELSE "done"]
        /\ wrong' = IF prog[r].late /\ Alive(prog[r]) /\ ~Alive(after)
                    THEN wrong \cup {"followUp"} ELSE wrong
  /\ UNCHANGED <<sched, run, change, kind, runner, inHold, taken>>

ChangeStart ==
  /\ change = "none"
  /\ change' = "ending"
  /\ UNCHANGED <<sched, run, prog, step, kind, runner, wrong, inHold, taken>>

\* The hold ends the live runs that it knows.
HoldEnds(r) ==
  /\ change = "ending" /\ run[r].st = "live" /\ Tracks(run[r].of)
  /\ run' = [run EXCEPT ![r].st = "over"]
  /\ prog' = [prog EXCEPT ![r] = AfterStop(prog[r])]
  /\ UNCHANGED <<sched, step, change, kind, runner, wrong, inHold, taken>>

\* Nothing that the hold tracks is live, so it ends what the runs left. The
\* change goes on when nothing is left, or when the runner is gone.
EndLeft ==
  /\ change = "ending"
  /\ \A r \in Runs : run[r].st # "none" /\ Tracks(run[r].of) =>
       run[r].st = "over" /\ step[r] # "wait"
  /\ LET theirs == {r \in Runs : run[r].st # "none" /\ EndsLeftOf(run[r].of)}
         after == [r \in Runs |->
           IF runner /\ r \in theirs THEN AfterMark(prog[r]) ELSE prog[r]]
     IN /\ prog' = after
        /\ change' = IF runner /\ \E r \in theirs : Alive(after[r])
                     THEN "failed" ELSE "moved"
        /\ wrong' = IF \E r \in theirs : ~Mine(run[r].of) /\ Alive(prog[r]) /\ ~Alive(after[r])
                    THEN wrong \cup {"others"} ELSE wrong
        /\ taken' = {r \in theirs : Alive(prog[r]) /\ ~Alive(after[r])}
  /\ UNCHANGED <<sched, run, step, kind, runner, inHold>>

\* A step that waits too long.
ChangeFails ==
  /\ change = "ending"
  /\ \E r \in Runs : step[r] = "wait" /\ Matches(run[r].of)
  /\ change' = "failed"
  /\ UNCHANGED <<sched, run, prog, step, kind, runner, wrong, inHold, taken>>

RunnerDies ==
  /\ runner /\ runner' = FALSE
  /\ UNCHANGED <<sched, run, prog, step, change, kind, wrong, inHold, taken>>

Next ==
  \/ ChangeStart \/ EndLeft \/ ChangeFails \/ RunnerDies
  \/ \E s \in Scheds : Delete(s) \/ DeletedBefore(s) \/ TurnOff(s)
  \/ \E r \in Runs :
       \/ FollowUp(r) \/ CommandEnds(r) \/ ProgEnds(r) \/ RunEnds(r)
       \/ Step(r) \/ HoldEnds(r)
       \/ \E s \in Scheds : Fire(r, s)
       \/ \E e \in Ends : Start(r, e)

Spec == Init /\ [][Next]_vars
Symmetry == Permutations(Runs)

TypeOK ==
  /\ \A s \in Scheds : sched[s] \in {"live", "deleted", "old"}
  /\ \A r \in Runs :
       /\ run[r].of \in Scheds /\ run[r].st \in {"none", "live", "over"}
       /\ prog[r].st \in {"none", "busy", "left", "gone"} /\ prog[r].ends \in Ends
       /\ step[r] \in {"none", "wait", "done"}
  /\ change \in {"none", "ending", "moved", "failed"} /\ kind \in Kinds
  /\ wrong \subseteq {"earlier", "followUp", "others"}
  /\ inHold \subseteq Scheds /\ taken \subseteq Runs

\* After the change no turn and no program of these schedules is on the old
\* host, also of a deleted one, unless the runner was gone. Known limit: a
\* schedule that was deleted before the history kept its owner.
NoneOnOldHost ==
  change = "moved" /\ runner =>
    \A r \in Runs :
      run[r].st # "none" /\ Mine(run[r].of) /\ sched[run[r].of] # "old" =>
        run[r].st # "live" /\ ~Alive(prog[r])

\* The change ends nothing of another schedule, and a delete nothing that an
\* earlier run left or a later follow-up started.
EndsOnlyTheirs == wrong = {}

\* After a delete or a turn-off, what the live run started has ended.
StopEndsItsRun ==
  \A r \in Runs :
    step[r] = "done" /\ runner /\ ~prog[r].late => ~Alive(prog[r]) \/ run[r].st = "live"

\* Witnesses: each must be reachable.
W_DeletedEnded == ~(\E r \in taken : sched[run[r].of] = "deleted" /\ run[r].of \notin inHold)
W_DeletedInHold == ~(\E r \in taken : run[r].of \in inHold)
W_DeleteKeeps == ~(\E r \in Runs :
  run[r].st = "over" /\ sched[run[r].of] = "deleted" /\ step[r] = "none"
  /\ prog[r].st = "left")
W_OtherAgentKept == ~(change = "moved" /\ kind = "move" /\ \E r \in Runs :
  run[r].st = "over" /\ run[r].of = "mb" /\ sched["mb"] = "deleted" /\ prog[r].st = "left")
W_OldLeft == ~(change = "moved" /\ runner /\ \E r \in Runs :
  run[r].st = "over" /\ sched[run[r].of] = "old" /\ Mine(run[r].of) /\ Alive(prog[r]))
W_FollowUpSpared == ~(\E r \in Runs :
  step[r] = "done" /\ runner /\ prog[r].late /\ Alive(prog[r]))
W_RootFails == ~(change = "failed" /\ \E r \in Runs :
  sched[run[r].of] = "deleted" /\ prog[r].ends = "root" /\ Alive(prog[r]))
=============================================================================
