------------------------------ MODULE Trace ------------------------------
(***************************************************************************)
(* The trace check (README.md, "Keep it honest"). trace.ts asks the       *)
(* server's checks about offices on MC.tla's names and writes each call   *)
(* as one line of TraceLines.tla: the step, the identity, the arguments,  *)
(* the server's answer, and its office (States) as the model's state.     *)
(* Each line is an initial state here, and TraceAgrees checks that the   *)
(* guard of the step gives the server's answer. No step is taken.        *)
(***************************************************************************)
EXTENDS Authority, TraceLines, TLC

VARIABLE line

\* MC.tla's members, as they start; Authority reads InitMember only in a
\* witness, which the trace does not check.
TraceInitMember ==
    [x \in Members |-> [on |-> x # "n", signedIn |-> x # "n",
                        role |-> IF x = "o" THEN "owner" ELSE "member",
                        rooms |-> {}, pack |-> None, hadShell |-> FALSE,
                        os |-> "office"]]

TraceInit ==
    \E k \in 1..Len(Lines) :
        LET l == Lines[k]
            office == States[l.state]
        IN
        /\ line = l
        /\ member = office.member
        /\ agent = office.agent
        /\ token = office.token
        /\ app = office.app
        /\ sched = office.sched
        /\ hook = [h \in Hooks |-> None]
        /\ shared = {}
        /\ wrote = office.wrote
        /\ bad = NoBad
        /\ depth = 0

TraceSpec == TraceInit /\ [][FALSE]_<<vars, line>>

\* The guard each step of Next applies, with the line's arguments. What a
\* step checks beyond it is a bound of the model or a choice that changes
\* nothing (README.md, "Keep it honest").
StepGuard(l) ==
    LET i == l.actor
        a == l.args
    IN CASE l.step = "Spawn"        -> MaySpawn(i, a.room, a.stop)
         [] l.step = "Kill"         -> MayKill(i, a.b)
         [] l.step = "SetAccess"    -> MaySetAccess(i, a.b, a.stop)
         \* The server's call names the agent's own manager.
         [] l.step = "SetManager"   -> MaySetManager(i, a.b, agent[a.b].mgr)
         [] l.step = "Message"      -> MessageGuard(i, a.b)
         [] l.step = "InstrAgent"   -> MayInstrAgent(i, a.b)
         [] l.step = "Revive"       -> MayRevive(i, a.b, a.room)
         [] l.step = "Answer"       -> AnswerGuard(i, a.b)
         [] l.step = "InstrMember"  -> MayInstrMember(i, a.who)
         [] l.step = "InstrOffice"  -> MayInstrOffice(i)
         [] l.step = "InstrRoom"    -> MayInstrRoom(i, a.room)
         [] l.step = "Notes"        ->
              MayNotes(i, CASE a.scope = "all" -> AllScope
                            [] a.scope = "room" -> RoomScope("r1")
                            [] a.scope = "member" -> <<"member", a.who>>)
         [] l.step = "Memory"       ->
              MayMemory(i, CASE a.scope = "all" -> AllScope
                             [] a.scope = "room" -> RoomScope(a.room)
                             [] a.scope = "member" -> <<"member", a.who>>)
         [] l.step = "Task"         ->
              MayTask(i, IF a.scope = "all" THEN AllScope ELSE RoomScope(a.room))
         [] l.step = "Chat"         -> MayChat(i, a.room)
         [] l.step = "Schedule"     -> MaySchedule(i, IF a.target THEN a.b ELSE None)
         \* A hook on the target agent, or on schedule s1.
         [] l.step = "Hook"         -> MayHook(i, IF a.target = "agent" THEN a.b ELSE "s1")
         [] l.step = "RegisterApp"  -> MayApp(i)
         \* The guard reads only whether there is a pack.
         [] l.step = "CreateMember" ->
              CreateMemberGuard(i, a.role, IF a.packed THEN "readOnly" ELSE None)
         [] l.step = "OwnerBrowser" -> MayOwnerBrowser(i, "user:admin")

TraceAgrees == StepGuard(line) = line.allowed
===============================================================================
