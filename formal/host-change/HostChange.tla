----------------------------- MODULE HostChange -----------------------------
(***************************************************************************)
(* A change of the host that an agent's work runs on (README.md):         *)
(* - an agent moves to a manager on another host (agent-host-move.ts);    *)
(* - a member's own OS user is switched on or off                         *)
(*   (member-user-admin.ts), so all their agents change their host;       *)
(* - a manager change on one host, which can meet either of them.         *)
(* Each wait of the code is a boundary between two steps here, so         *)
(* everything else can act in it. `Bugs` takes one check out of the code. *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

\* BEGIN CONFORMANCE
\* Checked against the server's functions (conformance.test.ts). The doors, as <<the agent's move, its manager's switch>>.
PHASES == {"none", "moving", "held", "arrived"}
SWITCH_PHASES == {"none", "moving", "held"}
\* assertMayStart: a terminal, a command, a call.
MAY_START == {<<"none", "none">>, <<"arrived", "none">>}
\* sessionMayStart: the engine.
SESSION_MAY_START == {<<"none", "none">>, <<"none", "moving">>, <<"moving", "none">>, <<"moving", "moving">>}
\* Not agentHostChanging: edits, kills and apps.
HOST_STAYS == {<<"none", "none">>}
\* END CONFORMANCE

CONSTANTS
  Members,      \* the office owner and the members who may get an OS user
  CanIsolate,   \* the members who may get their own OS user
  InitIso,      \* those who have one at the start
  Agents,
  InitMgr,      \* [Agents -> Members]
  InitLive,     \* the agents that exist at the start
  Apps,
  InitAppBy,    \* [Apps -> Agents]: the agent that made it
  InitApps,     \* the apps that exist at the start
  Kinds,        \* the kinds of work that may start, of KINDS
  Steps,        \* the optional steps that may happen, of STEPS
  MaxMoves,     \* agent moves between hosts, in one behaviour
  MaxSwitches,  \* switch-ons and switch-offs
  MaxJoins,     \* manager changes on one host
  MaxEdits,     \* edits of a schedule's folder
  Bugs

\* term: the terminal, and each call that asks assertMayStart (a diff, a
\* screenshot, a topic). cmd: the command of an ask. run: a schedule's run.
KINDS == {"term", "cmd", "engine", "run"}
STEPS == {"child", "swap", "spawn", "kill", "followUp", "fail", "deleteJob", "appEdit", "appGive", "appRegister"}

Office == "office"
None == "none"
Hosts == {Office} \cup CanIsolate

VARIABLES
  rec,      \* [CanIsolate -> none | moving | ready]: the record of the OS user
  smark,    \* [CanIsolate -> none | moving | held]: the mark of a switch
  sw,       \* [CanIsolate -> the switch that runs]
  live,     \* [Agents -> live | killed | absent]
  mgr,      \* [Agents -> Members]
  files,    \* [Agents -> the hosts that hold the agent's files]; {}: none yet
  cwd,      \* [Agents -> who owns the agent's folder: Office or a member]
  phase,    \* [Agents -> none | moving | held | arrived]: the mark of a move
  mv,       \* [Agents -> the move that runs]
  jown,     \* [Agents -> the owner of the schedule that the agent made; None: deleted]
  jfo,      \* [Agents -> who owns the schedule's folder]
  old,      \* [Agents -> an ended run of the schedule: its folder and host]
  procs,    \* what runs, and what is about to start
  join,     \* [Agents -> the manager changes on one host that still wait]
  aown,     \* [Apps -> owner, or None: no such app]
  aby,      \* [Apps -> Agents]
  up,       \* [Apps -> BOOLEAN]: the app should run
  unit,     \* [Apps -> the hosts where it runs]
  reg,      \* [Apps -> the owner of a register that waits, or None]
  afo,      \* [Apps -> who owns the app's folder]
  note,     \* [Apps -> BOOLEAN]: it could not start after a change (ranBeforeMove)
  told,     \* a command's report that reached an agent of another host
  n         \* what is left of each budget

vars == <<rec, smark, sw, live, mgr, files, cwd, phase, mv, jown, jfo, old,
          procs, join, aown, aby, up, unit, reg, afo, note, told, n>>
sched == <<jown, jfo, old>>
apps == <<aown, aby, up, unit, reg, afo, note>>

Bug(b) == b \in Bugs

----------------------------------------------------------------------------
\* Hosts, marks and doors

\* hostFor (member-hosts.ts). A record that is not ready gives a host that
\* refuses each start.
HostOf(m) == IF m \in CanIsolate /\ rec[m] # "none" THEN m ELSE Office
Ready(m) == IF m \in CanIsolate THEN rec[m] # "moving" ELSE TRUE
SMark(m) == IF m \in CanIsolate THEN smark[m] ELSE "none"

NoMove == [pc |-> "idle", to |-> None, from |-> None, one |-> FALSE, fit |-> TRUE,
           jfit |-> TRUE, jfo |-> None, theirs |-> FALSE, apps |-> {}]
NoSwitch == [pc |-> "idle", dir |-> None, plan |-> {}, apps |-> {}]
NoRun == [fo |-> None, h |-> None, stale |-> TRUE]
Moving(a) == mv[a].pc # "idle"
Switching(m) == IF m \in CanIsolate THEN sw[m].pc # "idle" ELSE FALSE

\* agent-host-work.ts: assertMayStart, sessionMayStart, agentHostChanging,
\* appMoving.
Marks(a, m) == <<phase[a], SMark(m)>>
MayStart(a) == Marks(a, mgr[a]) \in MAY_START
SessionMayStart(a) == Marks(a, mgr[a]) \in SESSION_MAY_START
HostChanging(a) == Marks(a, mgr[a]) \notin HOST_STAYS
AppMoving(x) == Marks(aby[x], aown[x]) \notin HOST_STAYS

\* The queue hold: a held queue starts no turn, so no engine. It comes after the
\* runs of the schedules ended.
QueueHeld(a) == mv[a].pc \notin {"idle", "judge", "runs"} \/ SMark(mgr[a]) # "none"

\* cronjob-host-hold.ts: the hold of a move covers a schedule of the old manager
\* until the release, also after its owner changed. The hold of a switch covers
\* the member's schedules from its first step, before the mark.
JobHeld(a) == \/ mv[a].pc \notin {"idle", "judge"} /\ (mv[a].theirs \/ jown[a] = mv[a].from)
              \/ Switching(jown[a])

\* member-user-admin.ts: the members that a move claims, and those it touches
\* on the office's host.
Isolated(m) == HostOf(m) # Office
Ends(a) == {mv[a].from, mv[a].to}
Joins(m) == \E a \in Agents: \E j \in join[a]: m \in {j.from, j.to}
Claimed(m) == Switching(m) \/ (Joins(m) /\ ~Bug("joinNoClaim")) \/ \E a \in Agents: Moving(a) /\ m \in Ends(a) /\ mv[a].from # None
                                 /\ (Isolated(m) \/ ~Bug("claimIsolatedOnly"))
GoingOn(m) == Switching(m) \/ \E a \in Agents: Moving(a) /\ m \in Ends(a) /\ Isolated(m)

----------------------------------------------------------------------------
\* The folder rule of the office user (office-folder-rule.ts)

\* officeFolderTaken, for something of member m on the office's host: the folder
\* belongs to the OS user of another member, of now or of before.
Taken(fo, m) == /\ HostOf(m) = Office /\ fo \notin {Office, m}
                /\ (Bug("formerOwnerForgotten") => HostOf(fo) # Office)

\* leavesOfficeFolder: the agent, or what it made and its manager owns, may not
\* keep its folder under the manager `to`.
Leaves(a, to) ==
  /\ ~Bug("joinNoFolderRule")
  /\ \/ Taken(cwd[a], to)
     \/ jown[a] = mgr[a] /\ Taken(jfo[a], to)
     \/ \E x \in Apps: aown[x] = mgr[a] /\ aby[x] = a /\ Taken(afo[x], to)

----------------------------------------------------------------------------
\* What runs

\* k: kind. a: the agent, or the maker of the schedule. h: host. fo: who owns
\* the folder it runs in. by: the manager (owner) at its start. st: on; prep
\* (a run's checks before its process); new (an engine built by a swap, not
\* installed); old (an engine that a swap closed); child (a program that a
\* process started: it outlives that process and ignores the first signal).
\* ask: a hold asked it to end; a child then ends only by force.
Proc(k, a, m, fo, st) == [k |-> k, a |-> a, h |-> HostOf(m), fo |-> fo, by |-> m,
                          st |-> st, ask |-> FALSE]
Start(p) == procs' = procs \cup {p}
IsMain(p) == p.st # "child"
Has(a, k) == \E p \in procs: p.a = a /\ p.k = k /\ IsMain(p)
IsProc(p) == p.st # "prep"
Swapping(a) == \E p \in procs: p.a = a /\ p.st = "new"

\* Whether a child's main process is there: it started the child, on that host.
HasMain(c) == \E p \in procs: p.a = c.a /\ p.k = c.k /\ p.h = c.h /\ IsMain(p) /\ IsProc(p)

\* The work a hold does not know in a mutant.
Tracked(p) == ~ \/ Bug("childUntracked") /\ ~IsMain(p) /\ p.k \in {"term", "engine"}
                \/ Bug("childLeft") /\ ~IsMain(p) /\ ~p.ask /\ ~HasMain(p)
                \/ Bug("cmdUntracked") /\ p.k = "cmd"
                \/ Bug("runUntracked") /\ p.k = "run"
                \/ Bug("prepUntracked") /\ p.st = "prep"
                \/ Bug("swapUntracked") /\ p.st = "new"

\* Of a move: the agent's work, and its schedule's where the old manager owns it
\* now, or did when the run started (endHeld, cronjob-host-hold.ts).
WorkOfMove(a) == {p \in procs: p.a = a /\ Tracked(p) /\ (p.k = "run" => p.by = mv[a].from \/ (jown[a] = mv[a].from /\ ~Bug("runByStart")))}
\* A switch finds a killed agent by the manager of any of its work: that is the
\* manager at the start of the work, and the manager at the kill
\* (leftCommandsWork, which ends after all the rest). Then all of it must end.
KilledOf(a, m) == /\ live[a] = "killed" /\ ~Bug("killedForgotten")
                  /\ \/ mgr[a] = m /\ ~Bug("killedByStart")
                     \/ \E p \in procs: p.a = a /\ p.k # "run" /\ p.by = m
\* Of a switch: the work of the member's agents, of killed agents that worked
\* for them, and of their schedules.
WorkOfSwitch(m) == {p \in procs: Tracked(p) /\
    \/ p.k = "run" /\ (p.by = m \/ jown[p.a] = m)
    \/ p.k # "run" /\ live[p.a] = "live" /\ mgr[p.a] = m
    \/ p.k # "run" /\ KilledOf(p.a, m)}
Asked(ps) == (procs \ ps) \cup {[p EXCEPT !.ask = TRUE]: p \in ps}

OpenTerm(a) ==
  /\ "term" \in Kinds /\ live[a] = "live" /\ ~Has(a, "term") /\ Ready(mgr[a])
  /\ MayStart(a) \/ Bug("termNoDoor")
  /\ Start(Proc("term", a, mgr[a], cwd[a], "on"))
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

RunCommand(a) ==
  /\ "cmd" \in Kinds /\ live[a] = "live" /\ ~Has(a, "cmd") /\ Ready(mgr[a])
  /\ MayStart(a) \/ Bug("cmdNoDoor")
  /\ Start(Proc("cmd", a, mgr[a], cwd[a], "on"))
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* A message starts a turn, and the turn starts the engine. The first engine
\* of a new agent makes its files.
StartEngine(a) ==
  /\ "engine" \in Kinds /\ live[a] = "live" /\ ~Has(a, "engine") /\ Ready(mgr[a])
  /\ ~QueueHeld(a) \/ Bug("engineNoHold")
  /\ SessionMayStart(a) \/ Bug("engineNoDoor")
  /\ Start(Proc("engine", a, mgr[a], cwd[a], "on"))
  /\ files' = [files EXCEPT ![a] = IF @ = {} THEN {HostOf(mgr[a])} ELSE @]
  /\ UNCHANGED <<rec, smark, sw, live, mgr, cwd, phase, mv, sched, join, apps, told, n>>

\* session-manager.ts replaceSession: the replacement is built first, then the
\* old session closes and drains, then the replacement is installed. The stop
\* of a running turn does this too, also in the first part of a hold.
SwapStart(a) ==
  /\ "swap" \in Steps /\ live[a] = "live" /\ Ready(mgr[a]) /\ ~Swapping(a)
  /\ SessionMayStart(a) \/ Bug("engineNoDoor")
  /\ \E p \in procs:
       /\ p.a = a /\ p.k = "engine" /\ p.st = "on"
       /\ procs' = (procs \ {p}) \cup {[p EXCEPT !.st = "old"],
                                       Proc("engine", a, mgr[a], cwd[a], "new")}
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* The end of the drain. mayInstall and builtOnCurrentToken: a replacement
\* that a hold closed, or that was built for another manager, is not installed.
SwapEnd(a) ==
  /\ Swapping(a) /\ ~\E p \in procs: p.a = a /\ p.st = "old"
  /\ \E p \in procs:
       /\ p.a = a /\ p.st = "new"
       /\ LET may == SessionMayStart(a) /\ ~p.ask IN
          procs' = (procs \ {p}) \cup
            (IF live[a] = "live" /\ (may \/ Bug("engineNoDoor"))
               THEN {IF p.by = mgr[a] THEN [p EXCEPT !.st = "on"]
                     ELSE Proc("engine", a, mgr[a], cwd[a], "on")}
               ELSE {})
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* A schedule fires: its checks wait, then its process starts (startMemberRun,
\* fireCommandJob). startRefusal is asked again in the step of the start: it
\* refuses after a change of host, not after a new owner on the same host.
FireRun(a) ==
  /\ "run" \in Kinds /\ live[a] # "absent" /\ jown[a] # None /\ ~Has(a, "run") /\ Ready(jown[a])
  /\ ~JobHeld(a) \/ Bug("runNoDoor")
  /\ Start(Proc("run", a, jown[a], jfo[a], "prep"))
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

StartRun(p) ==
  /\ p.k = "run" /\ p.st = "prep"
  /\ LET may == jown[p.a] # None /\ ~JobHeld(p.a) /\ p.h = HostOf(jown[p.a]) IN
     procs' = (procs \ {p}) \cup
       (IF may \/ Bug("runNoRecheck") THEN {[p EXCEPT !.st = "on"]} ELSE {})
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* A follow-up into an ended run: in the run's folder, on the host of the
\* schedule's owner now (runHostRefusal). The schedule can have left that folder
\* by an edit, so the folder rule is asked for the owner now, unless the schedule
\* works in that folder. A run of a deleted schedule goes on for no member, as the
\* office user.
FollowUp(a) ==
  /\ "followUp" \in Steps /\ old[a].fo # None /\ ~Has(a, "run") /\ Ready(jown[a])
  /\ ~JobHeld(a) /\ (~old[a].stale \/ Bug("followUpOldHost"))
  /\ \/ ~Taken(old[a].fo, jown[a]) \/ Bug("followUpOldHost")
     \/ jown[a] # None /\ (old[a].fo = jfo[a] \/ Bug("followUpNoFolderRule"))
     \/ jown[a] = None /\ Bug("deletedNoFolderRule")
  /\ Start(Proc("run", a, jown[a], old[a].fo, "on"))
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* A process starts a program that can outlive it: `x &` in a shell, a tool of
\* an engine. One for each kind is enough.
StartChild(p) ==
  /\ "child" \in Steps /\ IsMain(p) /\ IsProc(p) /\ p.st # "new"
  /\ ~\E c \in procs: c.a = p.a /\ c.k = p.k /\ ~IsMain(c)
  /\ Start([p EXCEPT !.st = "child", !.ask = FALSE])
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* A process ends: because it was asked to, or by itself. The report of a
\* command goes to its agent in the same step.
Exit(p) ==
  /\ p.st # "prep" /\ p.st # "new"
  /\ p.ask \/ p.st = "old" \/ (IsMain(p) /\ p.k # "engine")
  /\ procs' = procs \ {p}
  /\ told' = (told \/ (p.k = "cmd" /\ IsMain(p) /\ live[p.a] = "live" /\ p.h # HostOf(mgr[p.a])))
  /\ old' = [old EXCEPT ![p.a] = IF p.k = "run" /\ IsMain(p) /\ "followUp" \in Steps
               THEN [fo |-> p.fo, h |-> p.h, stale |-> p.h # HostOf(jown[p.a])] ELSE @]
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, jown, jfo, join, apps, n>>

\* A schedule's folder is edited: no mark refuses it.
EditJob(a) ==
  /\ "run" \in Kinds /\ n.edits > 0 /\ live[a] # "absent" /\ jown[a] # None /\ Ready(jown[a])
  /\ \E fo \in {Office, HostOf(jown[a])}: fo # jfo[a] /\ jfo' = [jfo EXCEPT ![a] = fo]
  /\ n' = [n EXCEPT !.edits = @ - 1]
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, jown, old, procs, join, apps, told>>

\* A schedule is deleted: its live run is asked to end. The history keeps whether
\* its owner had an OS user then.
DeleteJob(a) ==
  /\ "deleteJob" \in Steps /\ live[a] # "absent" /\ jown[a] # None
  /\ jown' = [jown EXCEPT ![a] = None]
  /\ old' = [old EXCEPT ![a].stale = @ \/ HostOf(jown[a]) # Office]
  /\ procs' = Asked({p \in procs: p.a = a /\ p.k = "run"})
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, jfo, join, apps, told, n>>

----------------------------------------------------------------------------
\* Spawn, kill and revive

Spawn(a, m) ==
  /\ "spawn" \in Steps /\ live[a] = "absent" /\ Ready(m)
  /\ live' = [live EXCEPT ![a] = "live"] /\ mgr' = [mgr EXCEPT ![a] = m]
  /\ cwd' = [cwd EXCEPT ![a] = HostOf(m)] /\ files' = [files EXCEPT ![a] = {}]
  /\ jown' = [jown EXCEPT ![a] = m] /\ jfo' = [jfo EXCEPT ![a] = HostOf(m)]
  /\ UNCHANGED <<rec, smark, sw, phase, mv, old, procs, join, apps, told, n>>

\* Refused while the agent's host changes, not while a manager change on one host
\* waits. What ran is asked to end; the session's slot is dead, so a swap installs
\* nothing.
Kill(a) ==
  /\ "kill" \in Steps /\ live[a] = "live" /\ ~HostChanging(a)
  /\ live' = [live EXCEPT ![a] = "killed"]
  /\ procs' = Asked({p \in procs: p.a = a /\ p.k # "run"})
  /\ UNCHANGED <<rec, smark, sw, mgr, files, cwd, phase, mv, sched, join, apps, told, n>>

\* Its folder is judged again: its manager's OS user can be off since the kill.
Revive(a) ==
  /\ "kill" \in Steps /\ live[a] = "killed" /\ Ready(mgr[a])
  /\ SMark(mgr[a]) = "none"
  /\ live' = [live EXCEPT ![a] = "live"]
  /\ cwd' = [cwd EXCEPT ![a] = IF Taken(@, mgr[a]) /\ ~Bug("reviveNoFolderRule") THEN Office ELSE @]
  /\ UNCHANGED <<rec, smark, sw, mgr, files, phase, mv, sched, procs, join, apps, told, n>>

----------------------------------------------------------------------------
\* Apps outside a change of host

NoAppChange == UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, sched, procs, join, told, n>>

\* A start, a restart, or an edit that installs the app again.
AppRun(x) ==
  /\ "appEdit" \in Steps /\ aown[x] # None /\ Ready(aown[x])
  /\ ~AppMoving(x) \/ Bug("appNoDoor")
  /\ up' = [up EXCEPT ![x] = TRUE] /\ unit' = [unit EXCEPT ![x] = @ \cup {HostOf(aown[x])}]
  /\ note' = [note EXCEPT ![x] = FALSE]
  /\ UNCHANGED <<aown, aby, reg, afo>> /\ NoAppChange

\* A stop is not refused during a change of host, and keeps the app off. In the code
\* it fails while the app has no unit: README.md, Limits.
AppStop(x) ==
  /\ "appEdit" \in Steps /\ aown[x] # None /\ up[x] /\ Ready(aown[x])
  /\ up' = [up EXCEPT ![x] = FALSE] /\ unit' = [unit EXCEPT ![x] = @ \ {HostOf(aown[x])}]
  /\ note' = [note EXCEPT ![x] = FALSE]
  /\ UNCHANGED <<aown, aby, reg, afo>> /\ NoAppChange

\* putBackMovedApps: an app that could not start after a change starts at the end
\* of a move (the apps of the old and of the new manager) or of a switch
\* (appsPutBack), when the owner's runner connects or answers again, or at a boot.
AppPutBack(x) ==
  /\ note[x] /\ aown[x] # None /\ Ready(aown[x]) /\ ~AppMoving(x)
  /\ unit' = [unit EXCEPT ![x] = @ \cup {HostOf(aown[x])}]
  /\ note' = [note EXCEPT ![x] = FALSE]
  /\ UNCHANGED <<aown, aby, up, reg, afo>> /\ NoAppChange

\* The app gets another agent of its owner.
AppGive(x, b) ==
  /\ "appGive" \in Steps /\ aown[x] # None /\ aby[x] # b /\ live[b] = "live" /\ mgr[b] = aown[x]
  /\ ~AppMoving(x) /\ (~HostChanging(b) \/ Bug("giveNoDoor"))
  /\ aby' = [aby EXCEPT ![x] = b]
  /\ UNCHANGED <<aown, up, unit, reg, afo, note>> /\ NoAppChange

\* An agent registers an app in its own folder: a wait for the folder check,
\* then the door, and whose agent it is now (authorizeAgain).
RegisterStart(x, a) ==
  /\ "appRegister" \in Steps /\ aown[x] = None /\ reg[x] = None /\ live[a] = "live" /\ Ready(mgr[a])
  /\ Bug("registerDoorEarly") => ~HostChanging(a)
  /\ reg' = [reg EXCEPT ![x] = mgr[a]] /\ aby' = [aby EXCEPT ![x] = a]
  /\ UNCHANGED <<aown, up, unit, afo, note>> /\ NoAppChange

RegisterEnd(x) ==
  /\ reg[x] # None
  /\ LET a == aby[x] m == reg[x]
         may == Marks(a, m) \in HOST_STAYS /\ mgr[a] = m
         ok == (may \/ Bug("registerDoorEarly")) /\ Ready(m) IN
     /\ reg' = [reg EXCEPT ![x] = None]
     /\ aown' = [aown EXCEPT ![x] = IF ok THEN m ELSE @]
     /\ up' = [up EXCEPT ![x] = ok]
     /\ unit' = [unit EXCEPT ![x] = IF ok THEN {HostOf(m)} ELSE @]
     /\ aby' = [aby EXCEPT ![x] = IF ok THEN @ ELSE InitAppBy[x]]
     /\ afo' = [afo EXCEPT ![x] = IF ok THEN cwd[a] ELSE @] /\ UNCHANGED note
  /\ NoAppChange

\* appsLeave and appsArrive (member-app-move.ts), for the apps `xs` of one
\* owner. An app of another owner is not found again, and stays as it is. A
\* start can fail: the app then keeps the note that it ran.
Left(xs, h) == [x \in Apps |-> IF x \in xs THEN unit[x] \ {h} ELSE unit[x]]
Arrive(xs, on, h) ==
  \E bad \in (IF "fail" \in Steps THEN SUBSET {x \in xs: on[x]} ELSE {{}}):
    /\ unit' = [x \in Apps |-> IF x \in xs /\ (on[x] \/ Bug("appStopForgotten")) /\ x \notin bad THEN unit[x] \cup {h} ELSE unit[x]]
    /\ note' = [x \in Apps |-> IF x \in xs THEN x \in bad /\ ~Bug("appNoteForgotten") ELSE note[x]]

\* The apps that go back when the stop of app x failed: x too.
BackAfter(xs, x) == IF Bug("appFailedStaysDown") THEN xs \ {x} ELSE xs

----------------------------------------------------------------------------
\* A move of an agent between hosts (agent-host-move.ts)

\* folderFits, with every folder one that the new host can enter: on the
\* office's host the folder rule decides.
Fits(fo, a) == IF Bug("onlyOldManager") THEN HostOf(mv[a].to) # Office \/ fo # mv[a].from
               ELSE ~Taken(fo, mv[a].to)
MoveSame == UNCHANGED <<rec, smark, sw, live, reg, aby, up, afo, join, told>>
MoveTo(a, pc) == mv' = [mv EXCEPT ![a].pc = pc]

\* A change on the office's host is a move too when a folder may not stay: the
\* same steps, but no file moves and the apps run on. While a manager change on one
\* host waits, no other one of that agent starts (withManagerChange).
FirstDone(a) == join[a] = {} \/ Bug("secondChange")
MoveStart(a, to) ==
  /\ live[a] = "live" /\ ~Moving(a) /\ FirstDone(a) /\ to # mgr[a]
  /\ Ready(to) /\ Ready(mgr[a])
  /\ ~GoingOn(to) /\ ~GoingOn(mgr[a])
  /\ LET one == HostOf(to) = HostOf(mgr[a]) IN
     /\ IF one THEN n.joins > 0 /\ Leaves(a, to) ELSE n.moves > 0
     /\ mv' = [mv EXCEPT ![a] = [NoMove EXCEPT !.pc = "judge", !.to = to, !.from = mgr[a], !.one = one]]
     /\ n' = IF one THEN [n EXCEPT !.joins = @ - 1] ELSE [n EXCEPT !.moves = @ - 1]
  /\ phase' = [phase EXCEPT ![a] = "moving"]
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, sched, procs, join, apps, told>>

\* The folders of the agent, its apps and its schedule are judged; then the
\* schedule is held. An app whose folder does not fit stays with the old manager.
MoveJudge(a) ==
  /\ mv[a].pc = "judge"
  /\ mv' = [mv EXCEPT ![a] = [@ EXCEPT !.pc = "runs", !.fit = Fits(cwd[a], a), !.theirs = (jown[a] = mv[a].from),
              !.jfit = Fits(jfo[a], a), !.jfo = jfo[a],
              !.apps = {x \in Apps: aown[x] = mv[a].from /\ aby[x] = a /\ Fits(afo[x], a)}]]
  /\ UNCHANGED <<mgr, files, cwd, phase, sched, procs, aown, unit, note, n>> /\ MoveSame

\* A hold ends the runs first ("runs"), then the rest ("hold"). It does not look
\* at the runs again.
Part(ps, pc) == {p \in ps: (p.k = "run") = (pc = "runs")}
MoveWaits(a) == IF mv[a].pc \in {"runs", "hold"} THEN Part(WorkOfMove(a), mv[a].pc) ELSE {}
Ended(ps) == ps = {} \/ (Bug("holdDoesNotWait") /\ \A p \in ps: p.ask)

MoveAsk(a) ==
  /\ \E p \in MoveWaits(a): ~p.ask
  /\ procs' = Asked(MoveWaits(a))
  /\ UNCHANGED <<mgr, files, cwd, phase, mv, sched, aown, unit, note, n>> /\ MoveSame

\* The runs have ended; the queue is held.
MoveRunsEnded(a) ==
  /\ mv[a].pc = "runs" /\ Ended(MoveWaits(a))
  /\ MoveTo(a, "hold")
  /\ UNCHANGED <<mgr, files, cwd, phase, sched, procs, aown, unit, note, n>> /\ MoveSame

\* The rest has ended. The mark is held in the same step.
MoveHeld(a) ==
  /\ mv[a].pc = "hold" /\ Ended(MoveWaits(a))
  /\ phase' = [phase EXCEPT ![a] = "held"]
  /\ MoveTo(a, IF mv[a].one THEN "write" ELSE "apps")
  /\ UNCHANGED <<mgr, files, cwd, sched, procs, aown, unit, note, n>> /\ MoveSame

\* The apps have stopped on the old host.
MoveAppsLeave(a) ==
  /\ mv[a].pc = "apps"
  /\ unit' = Left(mv[a].apps, HostOf(mv[a].from))
  /\ MoveTo(a, IF HostOf(mv[a].from) # Office THEN "copyOut" ELSE "copyIn")
  /\ UNCHANGED <<mgr, files, cwd, phase, sched, procs, aown, note, n>> /\ MoveSame

\* The stop of an app fails after others stopped: all of them go back.
MoveAppStuck(a, x) ==
  /\ "fail" \in Steps /\ mv[a].pc = "apps" /\ x \in mv[a].apps
  /\ unit' = Left(mv[a].apps, HostOf(mv[a].from))
  /\ mv' = [mv EXCEPT ![a].pc = "undo", ![a].apps = BackAfter(@, x)]
  /\ UNCHANGED <<mgr, files, cwd, phase, sched, procs, aown, note, n>> /\ MoveSame

\* Each copy goes through the office.
MoveCopyOut(a) ==
  /\ mv[a].pc = "copyOut"
  /\ files' = [files EXCEPT ![a] = IF @ = {} THEN {} ELSE @ \cup {Office}]
  /\ MoveTo(a, IF HostOf(mv[a].to) # Office THEN "copyIn" ELSE "write")
  /\ UNCHANGED <<mgr, cwd, phase, sched, procs, aown, unit, note, n>> /\ MoveSame

MoveCopyIn(a) ==
  /\ mv[a].pc = "copyIn"
  /\ files' = [files EXCEPT ![a] = IF @ = {} THEN {} ELSE @ \cup {HostOf(mv[a].to)}]
  /\ MoveTo(a, "write")
  /\ UNCHANGED <<mgr, cwd, phase, sched, procs, aown, unit, note, n>> /\ MoveSame

\* setManager with a host change: refused while the old host runs something.
\* The terminal ends once more. New work starts on the new host from here.
MoveWrite(a) ==
  /\ mv[a].pc = "write" /\ live[a] = "live"
  /\ {p \in WorkOfMove(a): p.k # "run"} = {} \/ Bug("holdDoesNotWait")
  /\ mgr' = [mgr EXCEPT ![a] = mv[a].to]
  /\ cwd' = [cwd EXCEPT ![a] = IF mv[a].fit THEN @ ELSE HostOf(mv[a].to)]
  /\ procs' = {p \in procs: ~(p.a = a /\ p.k = "term" /\ IsMain(p))}
  /\ phase' = [phase EXCEPT ![a] = "arrived"]
  /\ MoveTo(a, "transfer")
  /\ UNCHANGED <<files, sched, aown, unit, note, n>> /\ MoveSame

\* transferMade, after the wait for the new conversation: the owner of what the
\* agent made, then the apps start on the new host. A schedule keeps its folder
\* only where the move judged that folder and it fits.
MoveTransfer(a) ==
  /\ mv[a].pc = "transfer"
  /\ LET to == mv[a].to
         theirs == jown[a] = mv[a].from
         keeps == Bug("jobNoFolderRule") \/ (mv[a].jfit /\ (mv[a].jfo = jfo[a] \/ Bug("jobNotCompared")))
         own == [x \in Apps |-> IF x \in mv[a].apps /\ aown[x] = mv[a].from /\ aby[x] = a THEN to ELSE aown[x]] IN
     /\ jown' = [jown EXCEPT ![a] = IF theirs THEN to ELSE @]
     /\ jfo' = [jfo EXCEPT ![a] = IF theirs /\ ~keeps THEN cwd[a] ELSE @]
     /\ old' = [old EXCEPT ![a].stale = @ \/ (theirs /\ (~mv[a].one \/ (~keeps /\ cwd[a] # jfo[a])))]
     /\ aown' = own
     /\ IF mv[a].one THEN UNCHANGED <<unit, note>>
        ELSE Arrive({x \in mv[a].apps: own[x] = to}, up, HostOf(to))
  /\ MoveTo(a, "tidy")
  /\ UNCHANGED <<mgr, files, cwd, phase, procs, n>> /\ MoveSame

\* The old copies are removed; then the marks and the holds go.
MoveEnd(a) ==
  /\ mv[a].pc = "tidy"
  /\ files' = [files EXCEPT ![a] = IF @ = {} THEN {} ELSE {HostOf(mv[a].to)}]
  /\ phase' = [phase EXCEPT ![a] = "none"]
  /\ mv' = [mv EXCEPT ![a] = NoMove]
  /\ UNCHANGED <<mgr, cwd, sched, procs, aown, unit, note, n>> /\ MoveSame

\* A runner does not answer, a process or an app does not end in time, a copy
\* fails, or the agent is gone. Before the write, all goes back.
MoveFail(a) ==
  /\ \/ \E p \in MoveWaits(a): p.ask
     \/ mv[a].pc \in {"judge", "apps", "copyOut", "copyIn", "write"}
  /\ "fail" \in Steps \/ (mv[a].pc = "write" /\ live[a] # "live")
  /\ MoveTo(a, "undo")
  /\ UNCHANGED <<mgr, files, cwd, phase, sched, procs, aown, unit, note, n>> /\ MoveSame

MoveUndo(a) ==
  /\ mv[a].pc = "undo"
  /\ files' = [files EXCEPT ![a] = IF @ = {} THEN {} ELSE {HostOf(mv[a].from)}]
  /\ IF mv[a].one THEN UNCHANGED <<unit, note>>
     ELSE Arrive({x \in mv[a].apps: aown[x] = mv[a].from}, up, HostOf(mv[a].from))
  /\ phase' = [phase EXCEPT ![a] = IF Bug("undoKeepsMark") THEN @ ELSE "none"]
  /\ mv' = [mv EXCEPT ![a] = NoMove]
  /\ UNCHANGED <<mgr, cwd, sched, procs, aown, n>> /\ MoveSame

----------------------------------------------------------------------------
\* A manager change on one host where every folder stays (transferOnOneHost):
\* the agent first, then a wait for the new conversation, then the owner of what
\* it made.

SameHost(a, to) == HostOf(to) = HostOf(mgr[a])

JoinStart(a, to) ==
  /\ n.joins > 0 /\ live[a] = "live" /\ to # mgr[a] /\ FirstDone(a) /\ SameHost(a, to)
  /\ ~Leaves(a, to)
  /\ phase[a] = "none" /\ ~Moving(a)
  /\ (SMark(to) = "none" /\ SMark(mgr[a]) = "none") \/ Bug("joinNoDoor")
  /\ ~(GoingOn(to) \/ GoingOn(mgr[a])) \/ Bug("joinNoClaim")
  /\ mgr' = [mgr EXCEPT ![a] = to]
  /\ join' = [join EXCEPT ![a] = @ \cup {[from |-> mgr[a], to |-> to]}]
  /\ n' = [n EXCEPT !.joins = @ - 1]
  /\ UNCHANGED <<rec, smark, sw, live, files, cwd, phase, mv, sched, procs, apps, told>>

\* moveAgentApps, and setCronjobOwner: an owner on another host, or a folder that
\* may not stay, ends the live runs, and the schedule gets the owner's home.
JoinEnd(a, j) ==
  /\ j \in join[a]
  /\ LET to == j.to from == j.from theirs == jown[a] = from
         crosses == HostOf(from) # HostOf(to) \/ (Taken(jfo[a], to) /\ ~Bug("joinNoFolderRule")) IN
     /\ jown' = [jown EXCEPT ![a] = IF theirs THEN to ELSE @]
     /\ jfo' = [jfo EXCEPT ![a] = IF theirs /\ crosses THEN HostOf(to) ELSE @]
     /\ old' = [old EXCEPT ![a].stale = @ \/ (theirs /\ crosses)]
     /\ procs' = IF theirs /\ crosses THEN Asked({p \in procs: p.a = a /\ p.k = "run"}) ELSE procs
     /\ aown' = [x \in Apps |-> IF aown[x] = from /\ aby[x] = a THEN to ELSE aown[x]]
  /\ join' = [join EXCEPT ![a] = @ \ {j}]
  /\ UNCHANGED <<rec, smark, sw, live, mgr, files, cwd, phase, mv, aby, up, unit, reg, afo, note, told, n>>

----------------------------------------------------------------------------
\* The switch of a member's own OS user (member-user-admin.ts: goOn and
\* disableMove)

SwitchSame == UNCHANGED <<live, mgr, phase, mv, jown, join, aown, aby, reg, told>>
SwitchKeeps == UNCHANGED <<cwd, jfo, up, afo>> /\ SwitchSame
SwitchTo(m, pc) == sw' = [sw EXCEPT ![m].pc = pc]
Theirs(m) == {a \in Agents: live[a] # "absent" /\ mgr[a] = m}
AppsOf(m) == {x \in Apps: aown[x] = m}

\* The member is claimed and their schedules are held. The mark comes when the
\* runs have ended: until then the member's agents and apps start work, and an
\* agent is killed or comes back.
SwitchStart(m) ==
  /\ n.switches > 0 /\ rec[m] \in {"none", "ready"} /\ ~Claimed(m)
  /\ sw' = [sw EXCEPT ![m] = [NoSwitch EXCEPT !.pc = "runs", !.dir = IF rec[m] = "none" THEN "on" ELSE "off"]]
  /\ n' = [n EXCEPT !.switches = @ - 1]
  /\ UNCHANGED <<rec, smark, files, old, procs, unit, note>> /\ SwitchKeeps

SwitchWaits(m) == IF sw[m].pc \in {"runs", "hold"} THEN Part(WorkOfSwitch(m), sw[m].pc) ELSE {}

SwitchAsk(m) ==
  /\ \E p \in SwitchWaits(m): ~p.ask
  /\ procs' = Asked(SwitchWaits(m))
  /\ UNCHANGED <<rec, smark, sw, files, old, unit, note, n>> /\ SwitchKeeps

\* The runs have ended. holdMember sets the mark and holds the queues.
SwitchRunsEnded(m) ==
  /\ sw[m].pc = "runs" /\ Ended(SwitchWaits(m))
  /\ smark' = [smark EXCEPT ![m] = IF Bug("noSwitchMark") THEN @ ELSE "moving"]
  /\ SwitchTo(m, "hold")
  /\ UNCHANGED <<rec, files, old, procs, unit, note, n>> /\ SwitchKeeps

SwitchHeld(m) ==
  /\ sw[m].pc = "hold" /\ Ended(SwitchWaits(m))
  /\ smark' = [smark EXCEPT ![m] = IF Bug("noSwitchMark") THEN @ ELSE "held"]
  /\ SwitchTo(m, "apps")
  /\ UNCHANGED <<rec, files, old, procs, unit, note, n>> /\ SwitchKeeps

\* The move of the files is planned and the apps have stopped. A switch-on
\* writes the record, which says that the files move.
SwitchAppsLeave(m) ==
  /\ sw[m].pc = "apps"
  /\ sw' = [sw EXCEPT ![m] = [@ EXCEPT !.pc = IF sw[m].dir = "on" THEN "connect" ELSE "copy",
                                      !.plan = Theirs(m), !.apps = AppsOf(m)]]
  /\ unit' = Left(AppsOf(m), HostOf(m))
  /\ rec' = [rec EXCEPT ![m] = "moving"]
  /\ UNCHANGED <<smark, files, old, procs, note, n>> /\ SwitchKeeps

\* The stop of an app fails after others stopped: all of them go back.
SwitchAppStuck(m, x) ==
  /\ "fail" \in Steps /\ sw[m].pc = "apps" /\ x \in AppsOf(m)
  /\ unit' = Left(AppsOf(m), HostOf(m))
  /\ sw' = [sw EXCEPT ![m].pc = "undo", ![m].apps = BackAfter(AppsOf(m), x)]
  /\ UNCHANGED <<rec, smark, files, old, procs, note, n>> /\ SwitchKeeps

SwitchConnect(m) ==
  /\ sw[m].pc = "connect" /\ SwitchTo(m, "copy")
  /\ UNCHANGED <<rec, smark, files, old, procs, unit, note, n>> /\ SwitchKeeps

SwitchCopy(m) ==
  /\ sw[m].pc = "copy" /\ SwitchTo(m, "record")
  /\ LET h == IF sw[m].dir = "on" THEN m ELSE Office IN
     files' = [a \in Agents |-> IF a \in sw[m].plan /\ files[a] # {} THEN files[a] \cup {h} ELSE files[a]]
  /\ UNCHANGED <<rec, smark, old, procs, unit, note, n>> /\ SwitchKeeps

\* The end, for the host h that the member has now: the old copies go, the
\* apps of `sw` that are still theirs and should run (`on`) start, the marks and
\* the holds go.
Settle(m, h, r, on) ==
  /\ rec' = [rec EXCEPT ![m] = r]
  /\ files' = [a \in Agents |-> IF a \in sw[m].plan /\ files[a] # {} THEN {h} ELSE files[a]]
  /\ Arrive({x \in sw[m].apps: aown[x] = m}, on, h)
  /\ smark' = [smark EXCEPT ![m] = IF Bug("switchKeepsMark") THEN @ ELSE "none"]
  /\ sw' = [sw EXCEPT ![m] = NoSwitch]

\* The record of the new host. At a switch-off, in the same step, what may not
\* keep its folder gets the office user's home (leaveOfficeFolders): the live
\* agents, the apps, which stay off, and the schedules. The marks and the holds
\* wait for the new conversations of those agents ("arrive").
Leaving(fo, m) == rec[m] # "none" /\ fo \notin {Office, m} /\ ~Bug("offNoFolderRule")
SwitchEnd(m) ==
  /\ sw[m].pc = "record"
  /\ IF sw[m].dir = "on" THEN Settle(m, m, "ready", up) /\ UNCHANGED <<cwd, jfo, up, afo, old>>
     ELSE LET off == {x \in AppsOf(m): Leaving(afo[x], m)}
              jobs == {a \in Agents: live[a] # "absent" /\ jown[a] = m /\ Leaving(jfo[a], m)} IN
          /\ cwd' = [a \in Agents |-> IF live[a] = "live" /\ mgr[a] = m /\ Leaving(cwd[a], m) THEN Office ELSE cwd[a]]
          /\ jfo' = [a \in Agents |-> IF a \in jobs THEN Office ELSE jfo[a]]
          /\ old' = [a \in Agents |-> IF a \in jobs THEN [old[a] EXCEPT !.stale = TRUE] ELSE old[a]]
          /\ afo' = [x \in Apps |-> IF x \in off THEN Office ELSE afo[x]]
          /\ up' = [x \in Apps |-> up[x] /\ x \notin off]
          /\ rec' = [rec EXCEPT ![m] = "none"]
          /\ files' = [a \in Agents |-> IF a \in sw[m].plan /\ files[a] # {} THEN {Office} ELSE files[a]]
          /\ SwitchTo(m, "arrive") /\ UNCHANGED <<smark, unit, note>>
  /\ UNCHANGED <<procs, n>> /\ SwitchSame

SwitchArrive(m) ==
  /\ sw[m].pc = "arrive" /\ Settle(m, Office, "none", up)
  /\ UNCHANGED <<old, procs, n>> /\ SwitchKeeps

\* The runner does not answer, a process or an app does not end, or a copy fails.
SwitchFail(m) ==
  /\ "fail" \in Steps
  /\ \/ \E p \in SwitchWaits(m): p.ask
     \/ sw[m].pc \in {"apps", "connect", "copy"}
  /\ SwitchTo(m, "undo")
  /\ UNCHANGED <<rec, smark, files, old, procs, unit, note, n>> /\ SwitchKeeps

SwitchUndo(m) ==
  /\ sw[m].pc = "undo"
  /\ IF sw[m].dir = "on" THEN Settle(m, Office, "none", up) ELSE Settle(m, m, "ready", up)
  /\ UNCHANGED <<old, procs, n>> /\ SwitchKeeps

----------------------------------------------------------------------------
Init ==
  /\ rec = [m \in CanIsolate |-> IF m \in InitIso THEN "ready" ELSE "none"]
  /\ smark = [m \in CanIsolate |-> "none"] /\ sw = [m \in CanIsolate |-> NoSwitch]
  /\ live = [a \in Agents |-> IF a \in InitLive THEN "live" ELSE "absent"]
  /\ mgr = InitMgr
  /\ files = [a \in Agents |-> IF a \in InitLive THEN {HostOf(InitMgr[a])} ELSE {}]
  /\ cwd = [a \in Agents |-> HostOf(InitMgr[a])]
  /\ phase = [a \in Agents |-> "none"] /\ mv = [a \in Agents |-> NoMove]
  /\ jown = InitMgr /\ old = [a \in Agents |-> NoRun]
  /\ jfo = [a \in Agents |-> HostOf(InitMgr[a])]
  /\ procs = {} /\ join = [a \in Agents |-> {}]
  /\ aown = [x \in Apps |-> IF x \in InitApps THEN InitMgr[InitAppBy[x]] ELSE None]
  /\ aby = InitAppBy /\ up = [x \in Apps |-> x \in InitApps]
  /\ unit = [x \in Apps |-> IF x \in InitApps THEN {HostOf(InitMgr[InitAppBy[x]])} ELSE {}]
  /\ reg = [x \in Apps |-> None] /\ note = [x \in Apps |-> FALSE]
  /\ afo = [x \in Apps |-> IF x \in InitApps THEN HostOf(InitMgr[InitAppBy[x]]) ELSE Office]
  /\ told = FALSE
  /\ n = [moves |-> MaxMoves, switches |-> MaxSwitches, joins |-> MaxJoins, edits |-> MaxEdits]

AgentStep(a) ==
  \/ OpenTerm(a) \/ RunCommand(a) \/ StartEngine(a) \/ SwapStart(a) \/ SwapEnd(a)
  \/ FireRun(a) \/ FollowUp(a) \/ EditJob(a) \/ DeleteJob(a) \/ Kill(a) \/ Revive(a)
  \/ \E m \in Members: Spawn(a, m)
AppStep(x) ==
  \/ AppRun(x) \/ AppStop(x) \/ AppPutBack(x) \/ RegisterEnd(x)
  \/ \E a \in Agents: AppGive(x, a) \/ RegisterStart(x, a)
MoveStep(a) ==
  \/ MoveJudge(a) \/ MoveRunsEnded(a) \/ MoveAsk(a) \/ MoveHeld(a) \/ MoveAppsLeave(a) \/ MoveCopyOut(a)
  \/ MoveCopyIn(a) \/ MoveWrite(a) \/ MoveTransfer(a) \/ MoveEnd(a) \/ MoveFail(a) \/ MoveUndo(a)
  \/ \E x \in Apps: MoveAppStuck(a, x)
SwitchStep(m) ==
  \/ SwitchRunsEnded(m) \/ SwitchAsk(m) \/ SwitchHeld(m) \/ SwitchAppsLeave(m) \/ SwitchConnect(m)
  \/ SwitchCopy(m) \/ SwitchEnd(m) \/ SwitchArrive(m) \/ SwitchFail(m) \/ SwitchUndo(m)
  \/ \E x \in Apps: SwitchAppStuck(m, x)

Next ==
  \/ \E a \in Agents: AgentStep(a) \/ MoveStep(a) \/ (\E j \in join[a]: JoinEnd(a, j))
                      \/ \E m \in Members: MoveStart(a, m) \/ JoinStart(a, m)
  \/ \E p \in procs: Exit(p) \/ StartRun(p) \/ StartChild(p)
  \/ \E x \in Apps: AppStep(x)
  \/ \E m \in CanIsolate: SwitchStart(m) \/ SwitchStep(m)

Spec == Init /\ [][Next]_vars

\* Each step of a move, a switch and a manager change comes at last. No process
\* has to end, and new ones may come: the time limit of a hold ends the wait.
FairSpec == Spec
  /\ \A a \in Agents: WF_vars(MoveStep(a)) /\ SF_vars(MoveFail(a)) /\ WF_vars(SwapEnd(a)) /\ WF_vars(\E j \in join[a]: JoinEnd(a, j))
  /\ \A m \in CanIsolate: WF_vars(SwitchStep(m)) /\ SF_vars(SwitchFail(m))

----------------------------------------------------------------------------
\* Rules

TypeOK ==
  /\ rec \in [CanIsolate -> {"none", "moving", "ready"}]
  /\ smark \in [CanIsolate -> SWITCH_PHASES]
  /\ live \in [Agents -> {"live", "killed", "absent"}]
  /\ mgr \in [Agents -> Members] /\ jown \in [Agents -> Members \cup {None}]
  /\ files \in [Agents -> SUBSET Hosts]
  /\ phase \in [Agents -> PHASES]
  /\ afo \in [Apps -> Hosts] /\ note \in [Apps -> BOOLEAN]
  /\ \A p \in procs: p.k \in KINDS /\ p.h \in Hosts

\* Whose work a process is: the schedule's owner, or the agent's manager. A run of
\* a deleted schedule is of the owner it started for.
Boss(p) == IF p.k # "run" THEN mgr[p.a] ELSE IF jown[p.a] = None THEN p.by ELSE jown[p.a]

\* What runs for an agent runs on the host of its manager. A run runs on the
\* host of its schedule's owner.
OnManagerHost == \A p \in procs: IsProc(p) => p.h = HostOf(Boss(p))

\* An app runs on the host of its owner only.
AppOnOwnerHost == \A x \in Apps: aown[x] # None => unit[x] \subseteq {HostOf(aown[x])}

\* While the files of an agent are copied, nothing of it runs. An app that stays
\* with the old manager runs on.
MoveCopies(a) == mv[a].pc \in {"copyOut", "copyIn", "write"} /\ ~mv[a].one
SwitchCopies(m) == sw[m].pc \in {"connect", "copy", "record"}
QuietCopy ==
  /\ \A a \in Agents: MoveCopies(a) =>
       /\ \A p \in procs: p.a = a /\ IsProc(p) => p.k = "run" /\ p.by # mv[a].from /\ jown[a] # mv[a].from
       /\ \A x \in Apps: aby[x] = a /\ aown[x] = mv[a].from /\ Fits(afo[x], a) => unit[x] = {}
  /\ \A m \in CanIsolate: SwitchCopies(m) =>
       /\ \A p \in procs: IsProc(p) => m # Boss(p)
       /\ \A x \in Apps: aown[x] = m => unit[x] = {}

\* No output of a command on another host reaches the agent.
ReportFromOwnHost == ~told

\* The office user runs nothing in a folder of the OS user, of now or of before,
\* of another member than the one it runs for: that OS user can change what is in
\* the folder.
NoForeignFolder ==
  /\ \A p \in procs: IsProc(p) /\ p.h = Office => p.fo \in {Office, p.by}
  /\ \A x \in Apps: aown[x] # None /\ Office \in unit[x] => afo[x] \in {Office, aown[x]}

\* When no move and no switch runs:
Rest(a) == ~Moving(a) /\ join[a] = {} /\ ~Switching(mgr[a]) /\ ~Switching(jown[a])
FilesFollow == \A a \in Agents:
  live[a] # "absent" /\ ~Moving(a) /\ ~Switching(mgr[a]) => files[a] \in {{}, {HostOf(mgr[a])}}
\* An app that could not start has the note that puts it back later. A stopped app
\* stays off.
AppsComeBack == \A x \in Apps:
  aown[x] # None /\ Rest(aby[x]) /\ ~Switching(aown[x])
    => IF up[x] THEN unit[x] = {HostOf(aown[x])} \/ (note[x] /\ unit[x] = {}) ELSE unit[x] = {}
NothingHeld == \A a \in Agents: Rest(a) => phase[a] = "none" /\ SMark(mgr[a]) = "none"

\* A move and a switch always end, so no hold stays.
MovesEnd == \A a \in Agents: Moving(a) ~> ~Moving(a)
SwitchesEnd == \A m \in CanIsolate: Switching(m) ~> ~Switching(m)
=============================================================================
