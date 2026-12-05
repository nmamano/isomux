---------------------------- MODULE SudoRequests ----------------------------
(***************************************************************************)
(* Sudo requests (formal/sudo/README.md): an agent asks to run one command *)
(* as root, the office owner the request names reads the command on the    *)
(* ask card and types the box account's password, and the server runs the *)
(* command once with sudo and tells the agent the result.                  *)
(*                                                                         *)
(* The office side copies server/sudo-requests.ts (open, run, decline,     *)
(* finish, recover, runInProgress), server/sudo-runner.ts (startSudo: the  *)
(* command starts when sudo takes the password, and the server sees that   *)
(* when it reads the start marker), server/sudo-run-store.ts, the route    *)
(* rows of server/routes/table.ts (sudoRequests.run admits browser         *)
(* sessions only) and the withdraw and edit refusals of                    *)
(* server/routes/handlers/asks.ts. Each action names what it copies.       *)
(*                                                                         *)
(* Durable: the asks store and sudo-runs.json. In memory: the busy set,    *)
(* the refusal counts and the runs in flight. A stop loses the memory and, *)
(* under systemd (KillMode=control-group), kills the root command too.     *)
(* Time is not modelled.                                                   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Agents,           \* agents that open requests
    Members,          \* members with a browser
    Owners,           \* office owners (a subset of Members)
    KnowsPw,          \* members who know the box account's password
    Cmds,             \* command texts
    ReqIds,           \* request ids the server may hand out
    MaxClicks,        \* Run clicks in a run
    MaxStop,          \* server stops in a run
    HardKill,         \* TRUE: a stop may land inside a synchronous block
                      \* (SIGKILL, power loss); FALSE: only between awaits
    RootOutlivesStop, \* TRUE: a stop leaves the root command running (an
                      \* office not run by systemd, for example bun run dev)
    NoPasswordNeeded, \* TRUE: sudo starts the command whatever the password
                      \* (the manager has an own OS user, NOPASSWD sudo)
    Bugs,             \* defects put back (README "Teeth")
    KnownGaps         \* gaps the board tracks; a property excuses only these

\* BEGIN CONFORMANCE
\* server/sudo-requests.ts SUDO_WRONG_PASSWORD_MAX: the refusals of sudo
\* that close a request (locked_out).
SUDO_WRONG_PASSWORD_MAX == 3
\* END CONFORMANCE

None == "-"
Pw == {"right", "wrong"}
Stages == {"auth", "live", "rowed", "run"}

VARIABLES
    \* Durable.
    ask,       \* [ReqIds -> [st, ag, mem, cmd]]: the asks store's sudo asks
    rows,      \* SUBSET ReqIds: sudo-runs.json
    rowEp,     \* [ReqIds -> Nat]: the boot (epoch) in which each row was written
    \* In memory.
    up,        \* the server runs
    busy,      \* SUBSET Agents: createSudoRequests' busy set
    refusals,  \* [ReqIds -> 0..SUDO_WRONG_PASSWORD_MAX]: attempts sudo refused
    flights,   \* the runs in flight: [n, r, ag, cmd, st]
    \* The root side.
    root,      \* SUBSET 1..MaxClicks: the flights whose root command runs
    \* The members' browsers.
    shown,     \* [Members -> [ReqIds -> Cmds \cup {None}]]: the cards shown
    \* Counters.
    clicks, stops, epoch,
    \* Ghosts.
    appr,      \* every Run that passed the server's checks:
               \* [n, who, r, shown, pw, owner, named, ep]
    starts,    \* every start of a root command: [n, r, cmd, closed, ep]
    closedG,   \* <<request, how>>: withdrawn, declined or locked out
    told,      \* <<request, "end" or "unknown", epoch>>: what its agent heard
    wrongs,    \* [ReqIds -> Nat]: wrong passwords sudo refused, over all boots
    gone,      \* SUBSET Agents: agents a member removed
    orphans,   \* flights in "auth" whose sudo outlived a stop (RootOutlivesStop)
    recovered  \* recover() ran since the last boot

vars == <<ask, rows, rowEp, up, busy, refusals, flights, root, shown, clicks, stops,
          epoch, appr, starts, closedG, told, recovered, wrongs, gone, orphans>>

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps

\* The run's row is written before sudo is spawned and recover() closes its
\* ask (task 5cb34bef). Bug "rowAfterStart": the row only after the server
\* read the start marker.
RowFirst == ~Bug("rowAfterStart")

\* A row holds its request until recover() drops it: its Run, Decline and
\* withdraw answer 409. Bugs "runWhileRowed", "declineWhileRowed" and
\* "withdrawWhileRowed" drop the check in one of them.
Rowed(r) == RowFirst /\ r \in rows

FreeAsk == [st |-> "free", ag |-> None, mem |-> None, cmd |-> None]

Init ==
    /\ ask = [r \in ReqIds |-> FreeAsk]
    /\ rows = {}
    /\ rowEp = [r \in ReqIds |-> 0]
    /\ up = TRUE
    /\ busy = {}
    /\ refusals = [r \in ReqIds |-> 0]
    /\ flights = {}
    /\ root = {}
    /\ shown = [m \in Members |-> [r \in ReqIds |-> None]]
    /\ clicks = 0 /\ stops = 0 /\ epoch = 0
    /\ appr = {} /\ starts = {} /\ closedG = {} /\ told = {}
    /\ recovered = TRUE
    /\ wrongs = [r \in ReqIds |-> 0]
    /\ gone = {}
    /\ orphans = {}

IsOpen(r) == ask[r].st = "open"
ClosedRs == {c[1] : c \in closedG}
ClosedHow(r) == {c[2] : c \in {d \in closedG : d[1] = r}}
ToldRs == {t[1] : t \in told}
ClosedBy(how) == {c[1] : c \in {d \in closedG : d[2] = how}}

-----------------------------------------------------------------------------
(* The agent *)

\* open: a fresh request id, for one office owner, with a checked command.
Open(a, r, m, c) ==
    /\ up
    /\ a \notin gone
    \* A fresh id (randomUUID). Bug "idReuse": an id can come back (a counter
    \* that restarts at a boot).
    /\ \/ ask[r].st = "free"
       \/ Bug("idReuse") /\ ask[r].st = "closed"
    /\ m \in Owners
    /\ ask' = [ask EXCEPT ![r] = [st |-> "open", ag |-> a, mem |-> m, cmd |-> c]]
    /\ UNCHANGED <<rows, rowEp, up, busy, refusals, flights, root, shown, clicks,
                   stops, epoch, appr, starts, closedG, told, recovered, wrongs, gone, orphans>>

\* The agent's delete of its ask (handlers/asks.ts): 409 run_in_progress
\* while a run of the agent holds it, or while a row holds the request
\* (runInProgress).
Withdraw(r) ==
    /\ up
    /\ IsOpen(r)
    /\ ask[r].ag \notin busy \/ Bug("withdrawWhileBusy")
    /\ ~Rowed(r) \/ Bug("withdrawWhileRowed")
    /\ ask' = [ask EXCEPT ![r].st = "closed"]
    /\ closedG' = closedG \cup {<<r, "withdrawn">>}
    /\ UNCHANGED <<rows, rowEp, up, busy, refusals, flights, root, shown, clicks,
                   stops, epoch, appr, starts, told, recovered, wrongs, gone, orphans>>

\* An edit of a sudo ask answers 409 sudo_request. Bug "editable" lets the
\* agent change the command of an open request.
Edit(r, c) ==
    /\ Bug("editable")
    /\ up
    /\ IsOpen(r)
    /\ ask[r].cmd # c
    /\ ask' = [ask EXCEPT ![r].cmd = c]
    /\ UNCHANGED <<rows, rowEp, up, busy, refusals, flights, root, shown, clicks,
                   stops, epoch, appr, starts, closedG, told, recovered, wrongs, gone, orphans>>

\* A member removes the agent: asks.removeAgent (office-event-fanout.ts)
\* closes every ask of the agent as agent_removed, once sudo has answered
\* the agent's Run in flight and run() has handled the answer
\* (whenAnswered): no flight of the agent before "run". After a boot it
\* also waits for recover() when a row of the agent is left: where sudo
\* outlives a stop, that row's command may still start. Bug
\* "removeNoWait": the close does not wait.
RemoveAgent(a) ==
    /\ up
    /\ a \notin gone
    /\ \/ /\ ~\E f \in flights : f.ag = a /\ f.st \in {"auth", "live", "rowed"}
          /\ recovered \/ ~\E q \in rows : ask[q].ag = a /\ rowEp[q] < epoch
       \/ Bug("removeNoWait")
    /\ gone' = gone \cup {a}
    /\ ask' = [r \in ReqIds |->
                 IF ask[r].ag = a /\ IsOpen(r)
                 THEN [ask[r] EXCEPT !.st = "closed"] ELSE ask[r]]
    /\ closedG' = closedG \cup
         {<<r, "agentRemoved">> : r \in {q \in ReqIds : ask[q].ag = a /\ IsOpen(q)}}
    /\ UNCHANGED <<rows, rowEp, up, busy, refusals, flights, root, shown, clicks,
                   stops, epoch, appr, starts, told, recovered, wrongs, orphans>>

-----------------------------------------------------------------------------
(* The member *)

\* askVisibleTo: the member the request names sees its card. Bug
\* "anyMember" drops the checks of answerable, so every member sees and
\* answers it.
Sees(m, r) ==
    /\ IsOpen(r)
    /\ \/ m = ask[r].mem
       \/ Bug("anyMember")
       \/ Bug("otherOwner") /\ m \in Owners

\* The browser reads the asks: each card shows the command the store holds.
Refresh(m) ==
    /\ up
    /\ shown' = [shown EXCEPT ![m] =
                    [r \in ReqIds |-> IF Sees(m, r) THEN ask[r].cmd ELSE None]]
    /\ UNCHANGED <<ask, rows, rowEp, up, busy, refusals, flights, root, clicks,
                   stops, epoch, appr, starts, closedG, told, recovered, wrongs, gone, orphans>>

\* answerable: the request is open, of this agent, for this member, who is
\* an office owner.
Answerable(who, r) ==
    /\ IsOpen(r)
    /\ \/ who = ask[r].mem /\ who \in Owners
       \/ Bug("anyMember") /\ who \in Members
       \/ Bug("otherOwner") /\ who \in Owners
       \/ Bug("agentAnswers") /\ who \in Agents

\* run: answerable, a one-line password, the agent not busy, no row of the
\* request, then busy.add and the row before the first await. A member clicks Run on a card their browser
\* shows; an agent (only with bug "agentAnswers": the route admits browser
\* sessions only) posts any request id. Nobody but a member who knows it
\* types the right password.
Run(who, r, pw) ==
    /\ up
    /\ clicks < MaxClicks
    /\ who \in Members => shown[who][r] # None
    /\ pw = "right" => who \in KnowsPw
    /\ Answerable(who, r)
    /\ ask[r].ag \notin busy \/ Bug("noBusy")
    /\ ~Rowed(r) \/ Bug("runWhileRowed")
    /\ LET n == clicks + 1 IN
       /\ clicks' = n
       /\ busy' = busy \cup {ask[r].ag}
       /\ flights' = flights \cup
            {[n |-> n, r |-> r, ag |-> ask[r].ag, cmd |-> ask[r].cmd,
              pw |-> pw, st |-> "auth"]}
       /\ appr' = appr \cup
            {[n |-> n, who |-> who, r |-> r,
              shown |-> IF who \in Members THEN shown[who][r] ELSE None,
              pw |-> pw, owner |-> who \in Owners,
              named |-> who = ask[r].mem, ep |-> epoch]}
       \* The fix: the run's row before sudo is spawned.
       /\ rows' = IF RowFirst THEN rows \cup {r} ELSE rows
       /\ rowEp' = IF RowFirst THEN [rowEp EXCEPT ![r] = epoch] ELSE rowEp
    /\ UNCHANGED <<ask, up, refusals, root, shown, stops, epoch, starts,
                   closedG, told, recovered, wrongs, gone, orphans>>

\* The member's Decline: the same checks; 409 run_in_progress while busy
\* or while a row holds the request.
Decline(m, r) ==
    /\ up
    /\ shown[m][r] # None
    /\ Answerable(m, r)
    /\ m \in Members
    /\ ask[r].ag \notin busy \/ Bug("declineWhileBusy")
    /\ ~Rowed(r) \/ Bug("declineWhileRowed")
    /\ ask' = [ask EXCEPT ![r].st = "closed"]
    /\ refusals' = [refusals EXCEPT ![r] = 0]
    /\ closedG' = closedG \cup {<<r, "declined">>}
    /\ UNCHANGED <<rows, rowEp, up, busy, flights, root, shown, clicks, stops, epoch,
                   appr, starts, told, recovered, wrongs, gone, orphans>>

-----------------------------------------------------------------------------
(* sudo and the run *)

\* startSudo: sudo checks the password. When it takes it, the wrapper
\* writes the start marker and runs the command: root runs it from here,
\* before the server reads the marker. When it refuses, the run's refusal
\* count goes up, and the last allowed refusal closes the ask (locked_out).
Auth(f) ==
    /\ up
    /\ f \in flights
    /\ f.st = "auth"
    /\ IF f.pw = "right" \/ NoPasswordNeeded
       THEN /\ root' = root \cup {f.n}
            /\ starts' = starts \cup
                 {[n |-> f.n, r |-> f.r, cmd |-> f.cmd,
                   closed |-> ClosedHow(f.r), ep |-> epoch]}
            /\ flights' = (flights \ {f}) \cup {[f EXCEPT !.st = "live"]}
            /\ UNCHANGED <<ask, rows, rowEp, busy, refusals, closedG, wrongs, orphans>>
       ELSE LET k == refusals[f.r] + 1 IN
            /\ wrongs' = [wrongs EXCEPT ![f.r] = @ + 1]
            /\ IF k >= SUDO_WRONG_PASSWORD_MAX
               THEN /\ ask' = IF Bug("lockoutOpen") THEN ask
                              ELSE [ask EXCEPT ![f.r].st = "closed"]
                    /\ refusals' = [refusals EXCEPT ![f.r] = 0]
                    /\ closedG' = closedG \cup {<<f.r, "lockedOut">>}
               ELSE /\ refusals' = [refusals EXCEPT ![f.r] = k]
                    /\ UNCHANGED <<ask, closedG, orphans>>
            /\ flights' = flights \ {f}
            /\ busy' = busy \ {f.ag}
            /\ rows' = IF RowFirst THEN rows \ {f.r} ELSE rows
            /\ UNCHANGED <<root, starts, orphans>>
    /\ UNCHANGED <<rowEp, up, shown, clicks, stops, epoch, appr, told, recovered, gone, orphans>>

\* run, after startSudo answers "started": the row first (runs.add), then
\* the ask closes (asks.remove, outcome "ran"). One synchronous block; a
\* stop lands between the two only with HardKill.
RowAdd(f) ==
    /\ up
    /\ f \in flights
    /\ f.st = "live"
    /\ rows' = rows \cup {f.r}
    /\ rowEp' = IF f.r \in rows THEN rowEp ELSE [rowEp EXCEPT ![f.r] = epoch]
    /\ flights' = (flights \ {f}) \cup {[f EXCEPT !.st = "rowed"]}
    /\ UNCHANGED <<ask, up, busy, refusals, root, shown, clicks, stops, epoch,
                   appr, starts, closedG, told, recovered, wrongs, gone, orphans>>

AskClose(f) ==
    /\ up
    /\ f \in flights
    /\ f.st = "rowed"
    /\ ask' = [ask EXCEPT ![f.r].st = IF @ = "open" THEN "closed" ELSE @]
    /\ refusals' = [refusals EXCEPT ![f.r] = 0]
    /\ flights' = (flights \ {f}) \cup {[f EXCEPT !.st = "run"]}
    /\ UNCHANGED <<rows, rowEp, up, busy, root, shown, clicks, stops, epoch, appr,
                   starts, closedG, told, recovered, wrongs, gone, orphans>>

\* The root command ends (its own end, or the 30-minute limit).
RootEnd(n) ==
    /\ n \in root
    /\ root' = root \ {n}
    /\ UNCHANGED <<ask, rows, rowEp, up, busy, refusals, flights, shown, clicks,
                   stops, epoch, appr, starts, closedG, told, recovered, wrongs, gone, orphans>>

\* finish: the row goes, the agent hears the end, the agent is free.
Finish(f) ==
    /\ up
    /\ f \in flights
    /\ f.st = "run"
    /\ f.n \notin root
    /\ rows' = rows \ {f.r}
    /\ told' = told \cup {<<f.r, "end", epoch>>}
    /\ UNCHANGED rowEp
    /\ flights' = flights \ {f}
    /\ busy' = busy \ {f.ag}
    /\ UNCHANGED <<ask, up, refusals, root, shown, clicks, stops, epoch, appr,
                   starts, closedG, recovered, wrongs, gone, orphans>>

-----------------------------------------------------------------------------
(* Stop and boot *)

\* Where the root side outlives a stop, so does a sudo that holds the
\* password on its stdin: it may still start the command, or refuse the
\* password, while the server is down or after the boot. Nothing in the
\* server hears of it.
OrphanAuth(f) ==
    /\ f \in orphans
    /\ orphans' = orphans \ {f}
    /\ IF f.pw = "right" \/ NoPasswordNeeded
       THEN /\ root' = root \cup {f.n}
            /\ starts' = starts \cup
                 {[n |-> f.n, r |-> f.r, cmd |-> f.cmd,
                   closed |-> ClosedHow(f.r), ep |-> epoch]}
            /\ UNCHANGED wrongs
       ELSE /\ wrongs' = [wrongs EXCEPT ![f.r] = @ + 1]
            /\ UNCHANGED <<root, starts>>
    /\ UNCHANGED <<ask, rows, rowEp, up, busy, refusals, flights, shown, clicks,
                   stops, epoch, appr, closedG, told, recovered, gone>>

\* A stop: the memory goes; under systemd the root command dies with the
\* unit's control group. A graceful stop (SIGTERM) lets the running
\* synchronous block end, so it never lands in "rowed" unless HardKill.
Stop ==
    /\ up
    /\ stops < MaxStop
    /\ HardKill \/ \A f \in flights : f.st # "rowed"
    /\ up' = FALSE
    /\ stops' = stops + 1
    /\ busy' = {}
    /\ refusals' = [r \in ReqIds |-> 0]
    /\ flights' = {}
    /\ root' = IF RootOutlivesStop THEN root ELSE {}
    /\ orphans' = IF RootOutlivesStop
                   THEN orphans \cup {f \in flights : f.st = "auth"} ELSE orphans
    /\ UNCHANGED <<ask, rows, rowEp, shown, clicks, epoch, appr, starts, closedG,
                   told, wrongs, gone, recovered>>

\* Boot: the server is up again, and the routes answer before recover()
\* runs (runBackgroundBoot, after the listen and the agents' restore).
Boot ==
    /\ ~up
    /\ up' = TRUE
    /\ epoch' = epoch + 1
    /\ recovered' = FALSE
    /\ UNCHANGED <<ask, rows, rowEp, busy, refusals, flights, root, shown, clicks,
                   stops, appr, starts, closedG, told, wrongs, gone, orphans>>

\* recover(): the agent of each row left from before the boot hears that
\* the result is unknown, and the row goes. With the fix, it also closes the
\* row's ask (outcome ran). createSudoRequests reads those rows before the
\* listen; a row written after the boot is a run of this server. Bug
\* "recoverAll" handles every row; bug "recoverReruns" starts each row's
\* command again.
LeftRows == IF Bug("recoverAll") THEN rows
            ELSE {r \in rows : rowEp[r] < epoch}

Recover ==
    /\ up
    /\ ~recovered
    /\ recovered' = TRUE
    /\ told' = told \cup {<<r, "unknown", epoch>> : r \in LeftRows}
    /\ rows' = rows \ LeftRows
    /\ ask' = [r \in ReqIds |->
                 IF RowFirst /\ r \in LeftRows /\ ask[r].st = "open"
                 THEN [ask[r] EXCEPT !.st = "closed"] ELSE ask[r]]
    /\ starts' = IF Bug("recoverReruns")
                 THEN starts \cup {[n |-> 0, r |-> r, cmd |-> ask[r].cmd,
                                    closed |-> ClosedHow(r), ep |-> epoch]
                                   : r \in LeftRows}
                 ELSE starts
    /\ UNCHANGED <<rowEp, up, busy, refusals, flights, root, shown, clicks, stops,
                   epoch, appr, closedG, wrongs, gone, orphans>>

-----------------------------------------------------------------------------

Next ==
    \/ \E a \in Agents, r \in ReqIds, m \in Members, c \in Cmds : Open(a, r, m, c)
    \/ \E r \in ReqIds : Withdraw(r)
    \/ \E r \in ReqIds, c \in Cmds : Edit(r, c)
    \/ \E a \in Agents : RemoveAgent(a)
    \/ \E m \in Members : Refresh(m)
    \/ \E who \in Members \cup Agents, r \in ReqIds, pw \in Pw : Run(who, r, pw)
    \/ \E m \in Members, r \in ReqIds : Decline(m, r)
    \/ \E f \in flights : Auth(f) \/ RowAdd(f) \/ AskClose(f) \/ Finish(f)
    \/ \E n \in root : RootEnd(n)
    \/ \E f \in orphans : OrphanAuth(f)
    \/ Stop
    \/ Boot
    \/ Recover

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ \A r \in ReqIds : ask[r].st \in {"free", "open", "closed"}
    /\ rows \subseteq ReqIds
    /\ busy \subseteq Agents
    /\ \A f \in flights : f.st \in Stages /\ f.pw \in Pw
    /\ root \subseteq 1..MaxClicks
    /\ \A r \in ReqIds : refusals[r] \in 0..SUDO_WRONG_PASSWORD_MAX
    /\ recovered \in BOOLEAN
    /\ \A r \in ReqIds : rowEp[r] \in Nat

ApprOf(s) == {a \in appr : a.n = s.n}

\* A root command runs only after a Run by the member the request names, an
\* office owner, with the box account's password (where sudo asks for one).
RootOnlyApproved ==
    \A s \in starts : \E a \in ApprOf(s) :
        /\ a.who \in Members
        /\ a.owner /\ a.named
        /\ a.pw = "right" \/ NoPasswordNeeded

\* No agent starts root work: every start follows a member's Run.
NoAgentRoot ==
    \A s \in starts : \E a \in ApprOf(s) : a.who \in Members

\* The command that runs is the text on the card the member approved.
RunsShownText ==
    \A s \in starts : \A a \in ApprOf(s) : a.shown = s.cmd

\* One request starts its command at most once.
AtMostOnce ==
    \A s1, s2 \in starts :
        s1.r = s2.r => s1.n = s2.n

\* A withdrawn, declined, locked-out or agent-removed request never starts.
NoRunAfterClose ==
    \A s \in starts : s.closed = {}

\* sudo refuses at most SUDO_WRONG_PASSWORD_MAX wrong passwords per request.
LockoutBound ==
    Gap("refusalsReset") \/ \A r \in ReqIds : wrongs[r] <= SUDO_WRONG_PASSWORD_MAX

\* No re-run: every start comes from one member's Run, and one Run starts
\* its command at most once (a stop or a boot never starts it again).
RestartNoRerun ==
    \A s \in starts :
        /\ ApprOf(s) # {}
        /\ \A s2 \in starts : s2.n = s.n => s2 = s

\* The agent hears "result unknown" only for a run a stop cut: never for a
\* run of this server that is still in flight.
UnknownOnlyCut ==
    \A t \in told : t[2] = "unknown" => ~\E f \in flights : f.r = t[1]

\* An agent whose command started hears how it ended, or that the result
\* is unknown.
StartTold ==
    \A s \in starts :
        \/ s.r \in ToldRs \/ s.r \in rows \/ ~up
        \/ \E f \in flights : f.r = s.r

-----------------------------------------------------------------------------
(* Witnesses: each must be violated (check.sh), so its step is reachable. *)

W_Start == starts = {}
W_Finish == ~\E t \in told : t[2] = "end"
W_Lockout == ClosedBy("lockedOut") = {}
W_Withdraw == ClosedBy("withdrawn") = {}
W_Decline == ClosedBy("declined") = {}
W_AgentRemoved == ClosedBy("agentRemoved") = {}
W_Refused == \A r \in ReqIds : refusals[r] = 0
W_RestartTold == ~\E t \in told : t[2] = "unknown"
W_RunAfterRestart == ~\E s \in starts : s.ep > 0
W_BootAfterFinish == ~(epoch > 0 /\ \E t \in told : t[2] = "end" /\ t[3] < epoch)
\* A sudo that outlived a stop starts the command after the boot.
W_OrphanStart == ~\E s \in starts : \E a \in ApprOf(s) : a.ep < s.ep
W_StaleCardRefused == ~\E m \in Members, r \in ReqIds :
                          shown[m][r] # None /\ ask[r].st = "closed"
=============================================================================
