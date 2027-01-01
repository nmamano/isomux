--------------------------------- MODULE MC ---------------------------------
(* Constants for the .cfg files. O: the office owner. A, B: members who may *)
(* get their own OS user.                                                   *)
EXTENDS HostChange
MgrO == [a \in Agents |-> "O"]
MgrA == [a \in Agents |-> "A"]
MgrAO == [a \in Agents |-> IF a = "a1" THEN "A" ELSE "O"]
MgrOA == [a \in Agents |-> IF a = "a1" THEN "O" ELSE "A"]
ByA1 == [x \in Apps |-> "a1"]

\* Witnesses: each says that a state is never reached, and must break.
W_MoveDone == ~\E a \in Agents: n.moves = 0 /\ mv[a].pc = "idle" /\ mgr[a] # InitMgr[a]
W_RunMoved == ~\E p \in procs: p.k = "run" /\ p.st = "on" /\ p.h # HostOf(InitMgr[p.a])
W_SwapInHold == ~\E a \in Agents: mv[a].pc = "hold" /\ \E p \in procs: p.st = "new" /\ p.ask
W_DeletedFollow == ~\E p \in procs: p.k = "run" /\ p.st = "on" /\ p.by = None
W_FollowUp == ~\E p \in procs: p.k = "run" /\ p.st = "on" /\ old[p.a].fo # None /\ n.moves < MaxMoves
W_JobOff == ~\E a \in Agents: mv[a].pc = "tidy" /\ ~mv[a].jfit
W_RunAsksInHold == ~\E a \in Agents: mv[a].pc = "runs" /\ \E p \in procs: p.k = "run" /\ p.st = "prep"
W_ChildAlone == ~\E c \in procs: ~IsMain(c) /\ ~HasMain(c) /\ c.k = "cmd"
\* Work that starts for a member after their switch began and before its mark; an
\* agent that is killed while its manager change waits.
W_StartBeforeMark == ~\E m \in CanIsolate: sw[m].pc = "runs" /\ \E p, q \in procs: p.k = "run" /\ p.ask /\ q.k = "term" /\ mgr[q.a] = m
W_KillInChange == ~\E a \in Agents: live[a] = "killed" /\ join[a] # {}
\* A manager change on the office's host that takes a folder away; a switch-off
\* that took one; a killed agent that a revive takes out of one.
W_OneHostMove == ~\E a \in Agents: mv[a].pc = "tidy" /\ mv[a].one /\ ~mv[a].fit
W_LeftAtOff == ~\E a \in Agents: live[a] = "live" /\ mgr[a] = "B" /\ cwd[a] = Office
W_LeftAtRevive == ~\E a \in Agents: live[a] = "killed" /\ mgr[a] = "B" /\ cwd[a] = "A" /\ rec["B"] = "none"
\* An app that the old manager keeps; one that is off after a switch-off; one
\* that could not start and is back.
W_AppStays == ~\E x \in Apps: aown[x] = "A" /\ ~Moving(aby[x]) /\ mgr[aby[x]] = "O"
W_AppOffAtOff == ~(aown["x1"] = "B" /\ rec["B"] = "none" /\ afo["x1"] = Office)
W_AppPutBack == ~\E x \in Apps: note[x] /\ ~AppMoving(x) /\ Ready(aown[x])
W_SwitchedBack == ~\E m \in CanIsolate: n.switches = 0 /\ sw[m].pc = "idle" /\ rec[m] = "none"
W_JoinThenSwitch == ~\E a \in Agents: n.joins = 0 /\ mgr[a] # InitMgr[a] /\ HostOf(mgr[a]) # Office /\ procs # {}
=============================================================================
