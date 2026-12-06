---------------------------- MODULE Lifecycle ----------------------------
(***************************************************************************)
(* The agent lifecycle (formal/lifecycle/README.md): spawn, move, rename,  *)
(* manager change, kill and revive, with the tasks, schedules, messaging   *)
(* routes, webhooks and apps an agent holds.                               *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences, TLC

\* BEGIN CONFORMANCE
\* shared/agent-access.ts AGENT_ACCESS_STOPS, in order.
STOPS == <<"chat", "office", "folder", "web", "standard", "privileged">>
\* server/member-ceiling.ts clampFor(agent, pack) with the folder rules
\* allowing (folderRefusal null): <<agent stop, pack ceiling ("none": no
\* pack), engineRuns at the target, kind, stop after>>. "privileged" is
\* access "privileged" with privileged true (applyPrivileged).
CEILING_CLAMP == {
    <<"chat", "none", "T", "keep", "chat">>,
    <<"chat", "chat", "T", "keep", "chat">>,
    <<"chat", "office", "T", "keep", "chat">>,
    <<"chat", "folder", "T", "keep", "chat">>,
    <<"chat", "web", "T", "keep", "chat">>,
    <<"office", "none", "T", "keep", "office">>,
    <<"office", "chat", "T", "move", "chat">>,
    <<"office", "office", "T", "keep", "office">>,
    <<"office", "folder", "T", "keep", "office">>,
    <<"office", "web", "T", "keep", "office">>,
    <<"folder", "none", "T", "keep", "folder">>,
    <<"folder", "chat", "T", "move", "chat">>,
    <<"folder", "office", "T", "move", "office">>,
    <<"folder", "folder", "T", "keep", "folder">>,
    <<"folder", "web", "T", "keep", "folder">>,
    <<"web", "none", "T", "keep", "web">>,
    <<"web", "chat", "T", "move", "chat">>,
    <<"web", "office", "T", "move", "office">>,
    <<"web", "folder", "T", "move", "folder">>,
    <<"web", "web", "T", "keep", "web">>,
    <<"standard", "none", "T", "keep", "standard">>,
    <<"standard", "chat", "T", "move", "chat">>,
    <<"standard", "office", "T", "move", "office">>,
    <<"standard", "folder", "T", "move", "folder">>,
    <<"standard", "web", "T", "move", "web">>,
    <<"privileged", "none", "T", "keep", "privileged">>,
    <<"privileged", "chat", "T", "move", "chat">>,
    <<"privileged", "office", "T", "move", "office">>,
    <<"privileged", "folder", "T", "move", "folder">>,
    <<"privileged", "web", "T", "move", "web">>,
    <<"chat", "none", "F", "keep", "chat">>,
    <<"chat", "chat", "F", "keep", "chat">>,
    <<"chat", "office", "F", "keep", "chat">>,
    <<"chat", "folder", "F", "keep", "chat">>,
    <<"chat", "web", "F", "keep", "chat">>,
    <<"office", "none", "F", "keep", "office">>,
    <<"office", "chat", "F", "cannot", "chat">>,
    <<"office", "office", "F", "keep", "office">>,
    <<"office", "folder", "F", "keep", "office">>,
    <<"office", "web", "F", "keep", "office">>,
    <<"folder", "none", "F", "keep", "folder">>,
    <<"folder", "chat", "F", "cannot", "chat">>,
    <<"folder", "office", "F", "cannot", "office">>,
    <<"folder", "folder", "F", "keep", "folder">>,
    <<"folder", "web", "F", "keep", "folder">>,
    <<"web", "none", "F", "keep", "web">>,
    <<"web", "chat", "F", "cannot", "chat">>,
    <<"web", "office", "F", "cannot", "office">>,
    <<"web", "folder", "F", "cannot", "folder">>,
    <<"web", "web", "F", "keep", "web">>,
    <<"standard", "none", "F", "keep", "standard">>,
    <<"standard", "chat", "F", "cannot", "chat">>,
    <<"standard", "office", "F", "cannot", "office">>,
    <<"standard", "folder", "F", "cannot", "folder">>,
    <<"standard", "web", "F", "cannot", "web">>,
    <<"privileged", "none", "F", "keep", "privileged">>,
    <<"privileged", "chat", "F", "cannot", "chat">>,
    <<"privileged", "office", "F", "cannot", "office">>,
    <<"privileged", "folder", "F", "cannot", "folder">>,
    <<"privileged", "web", "F", "cannot", "web">>}
\* server/spawn-agent-limits.ts spawnExceedsAgent, a Claude child of a
\* Claude spawner in a folder inside the spawner's: <<child permissionMode,
\* spawner permissionMode, allowed>>.
SPAWN_MODE == {
    <<"default", "default", "T">>,
    <<"default", "acceptEdits", "T">>,
    <<"default", "auto", "T">>,
    <<"default", "bypassPermissions", "T">>,
    <<"acceptEdits", "default", "F">>,
    <<"acceptEdits", "acceptEdits", "T">>,
    <<"acceptEdits", "auto", "T">>,
    <<"acceptEdits", "bypassPermissions", "T">>,
    <<"auto", "default", "F">>,
    <<"auto", "acceptEdits", "F">>,
    <<"auto", "auto", "T">>,
    <<"auto", "bypassPermissions", "T">>,
    <<"bypassPermissions", "default", "F">>,
    <<"bypassPermissions", "acceptEdits", "F">>,
    <<"bypassPermissions", "auto", "F">>,
    <<"bypassPermissions", "bypassPermissions", "T">>}
\* server/policy/senders.ts routeAgentProblem for member "m": <<the agent
\* exists, its manager is m, m is an office owner, the agent is at Chat,
\* m reaches the agent's room, problem ("-": fits)>>.
ROUTE_FIT == {
    <<"T", "T", "T", "T", "T", "agent_chat_only">>,
    <<"T", "T", "T", "T", "F", "agent_chat_only">>,
    <<"T", "T", "T", "F", "T", "-">>,
    <<"T", "T", "T", "F", "F", "-">>,
    <<"T", "T", "F", "T", "T", "agent_chat_only">>,
    <<"T", "T", "F", "T", "F", "agent_chat_only">>,
    <<"T", "T", "F", "F", "T", "-">>,
    <<"T", "T", "F", "F", "F", "agent_out_of_rooms">>,
    <<"T", "F", "T", "T", "T", "agent_chat_only">>,
    <<"T", "F", "T", "T", "F", "agent_chat_only">>,
    <<"T", "F", "T", "F", "T", "-">>,
    <<"T", "F", "T", "F", "F", "-">>,
    <<"T", "F", "F", "T", "T", "agent_not_yours">>,
    <<"T", "F", "F", "T", "F", "agent_not_yours">>,
    <<"T", "F", "F", "F", "T", "agent_not_yours">>,
    <<"T", "F", "F", "F", "F", "agent_not_yours">>,
    <<"F", "F", "T", "F", "F", "agent_gone">>,
    <<"F", "F", "F", "F", "F", "agent_gone">>}
\* server/cron-agent-limits.ts scheduleLimitBreach for a Claude job in a
\* folder inside its maker's: <<maker stop, maker permissionMode, breach>>.
SCHEDULE_LIMIT == {
    <<"chat", "default", "access">>,
    <<"chat", "bypassPermissions", "access">>,
    <<"office", "default", "access">>,
    <<"office", "bypassPermissions", "access">>,
    <<"folder", "default", "access">>,
    <<"folder", "bypassPermissions", "access">>,
    <<"web", "default", "access">>,
    <<"web", "bypassPermissions", "access">>,
    <<"standard", "default", "mode">>,
    <<"standard", "bypassPermissions", "-">>}
\* server/office-managers.ts limitRefusal (scheduleMakerLimits): whether
\* the maker's limits are checked at a run: <<maker live or killed, maker
\* privileged, checked>>. A killed maker's are its kill-time ones, from its
\* history entry.
SCHEDULE_MAKER == {
    <<"live", "F", "T">>,
    <<"live", "T", "F">>,
    <<"killed", "F", "T">>,
    <<"killed", "T", "F">>}
\* guard.cedar "and(agentParam(id),agentKill)" on agents.kill: <<caller
\* ("user", "privilegedAgent", "agent" at Standard), the target's
\* spawnedByAgentId is the caller, the caller reaches the target's room,
\* allowed>>.
KILL_GUARD == {
    <<"user", "T", "T", "T">>, <<"user", "T", "F", "F">>,
    <<"user", "F", "T", "T">>, <<"user", "F", "F", "F">>,
    <<"privilegedAgent", "T", "T", "T">>, <<"privilegedAgent", "T", "F", "F">>,
    <<"privilegedAgent", "F", "T", "T">>, <<"privilegedAgent", "F", "F", "F">>,
    <<"agent", "T", "T", "T">>, <<"agent", "T", "F", "F">>,
    <<"agent", "F", "T", "F">>, <<"agent", "F", "F", "F">>}
\* The task rules over one office: live agents x (name "n1") and z (name
\* "n3"), killed agent k (name "n3" at its kill). A row is <<assignee,
\* assigneeAgentId>>, "-" for absent.
\* shared/office-state.ts updateTask (and addTask): the assigneeAgentId a
\* new assignee name gets: <<name, id>>.
TASK_ASSIGN == {<<"n1", "x">>, <<"n2", "-">>, <<"n3", "z">>}
\* updateTask: an assignee equal to the stored one keeps the stored id, a
\* killed agent's too.
TASK_ECHO_KEEPS_ID == "T"
\* server/routes/handlers/tasks.ts tasks.claim: <<assignee, assigneeAgentId,
\* claimant name, held (409 task_held)>>.
TASK_HELD == {
    <<"n1", "x", "n1", "F">>, <<"n1", "x", "n2", "T">>, <<"n1", "x", "n3", "T">>,
    <<"n3", "k", "n1", "T">>, <<"n3", "k", "n2", "T">>, <<"n3", "k", "n3", "T">>,
    <<"n3", "z", "n1", "T">>, <<"n3", "z", "n2", "T">>, <<"n3", "z", "n3", "F">>,
    <<"n3", "-", "n1", "T">>, <<"n3", "-", "n2", "T">>, <<"n3", "-", "n3", "F">>,
    <<"n2", "-", "n1", "T">>, <<"n2", "-", "n2", "F">>, <<"n2", "-", "n3", "T">>,
    <<"-", "-", "n1", "F">>, <<"-", "-", "n2", "F">>, <<"-", "-", "n3", "F">>}
\* tasks.list ?assignee=: <<assignee, assigneeAgentId, filter name, listed>>.
TASK_LIST == {
    <<"n1", "x", "n1", "T">>, <<"n1", "x", "n2", "F">>, <<"n1", "x", "n3", "F">>,
    <<"n3", "k", "n1", "F">>, <<"n3", "k", "n2", "F">>, <<"n3", "k", "n3", "F">>,
    <<"n3", "z", "n1", "F">>, <<"n3", "z", "n2", "F">>, <<"n3", "z", "n3", "T">>,
    <<"n3", "-", "n1", "F">>, <<"n3", "-", "n2", "F">>, <<"n3", "-", "n3", "T">>,
    <<"n2", "-", "n1", "F">>, <<"n2", "-", "n2", "T">>, <<"n2", "-", "n3", "F">>,
    <<"-", "-", "n1", "F">>, <<"-", "-", "n2", "F">>, <<"-", "-", "n3", "F">>}
\* The changes after which every messaging route (WhatsApp and Discord) to
\* the agent, or of the member, is checked at once (onAgentFitChanged in
\* agent-manager.ts; setOnUserAccessChanged in isomux-office.ts for a
\* member's room grants and a former office owner), and the changes after
\* which none is.
FIT_EVENTS == {"kill", "manager", "access", "move", "rooms", "ownerRoleLost"}
FIT_SILENT == {"spawn", "rename", "revive"}
\* END CONFORMANCE

CONSTANTS
    Bugs,        \* defects put back (README "Teeth")
    KnownGaps,   \* gaps of today's code; a property excuses only these
    Families,    \* which steps a model runs (README "Models")
    MaxSteps,    \* steps per behaviour
    MOwner,      \* M starts as an office owner (so a demote exists)
    CannotMove   \* agents whose engine cannot run below Standard

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Fam(f) == f \in Families

None == "-"

\* ---------------------------------------------------------------------------
\* The office. O is the office owner and the heir of a removed member. M is
\* a member (an owner when MOwner) with a grant on r1, V a member with a
\* grant on r2. Agents a and b are M's in r1: a at Standard with
\* bypassPermissions, b at Standard with default, spawned by a. c is a
\* spawn slot. M's task board has one task, M has one messaging route to
\* a, one webhook to a, and one app a made; a schedule slot.
Members == {"O", "M", "V"}
Heir == "O"
Rooms == {"r1", "r2"}
Agents == {"a", "b", "c"}
Names == {"n1", "n2", "n3"}
\* The stops the model moves agents between; the tables hold all six.
MStops == {"chat", "office", "standard", "privileged"}
Modes == {"default", "bypassPermissions"}
Ceilings == {"none", "chat", "office"}

\* Total, as TLC evaluates both sides of a disjunction in an action: "none"
\* (no ceiling) ranks above every stop.
Rank(s) == IF \E i \in 1..Len(STOPS) : STOPS[i] = s
           THEN CHOOSE i \in 1..Len(STOPS) : STOPS[i] = s ELSE Len(STOPS) + 1
TF(b) == IF b THEN "T" ELSE "F"

VARIABLES
    st,       \* agent -> "unborn" | "live" | "killed"
    nm,       \* agent -> name
    room,     \* agent -> room (the last room of a killed agent)
    mgr,      \* agent -> member (the history entry's manager when killed)
    stop,     \* agent -> stop (the kill-time snapshot when killed)
    mode,     \* agent -> permission mode
    sby,      \* agent -> spawnedByAgentId or None
    twin,     \* agent -> [stop, mgr, kmgr]: the agent had it stayed live
              \* (ghost); kmgr is the manager at the kill
    role,     \* M's role: "owner" | "member"
    pack,     \* M's pack ceiling, "none" for no pack
    grant,    \* member -> rooms granted (M and V)
    mLive,    \* M has a member record
    down,     \* a pack save waits for moveMemberAgentsDown
    tA, tI,   \* the task's assignee name and assigneeAgentId (None: absent)
    jEx, jMaker, jUser, jOn,   \* the schedule
    rAgent, rDead, rOther, rRoom,  \* M's route; ghosts: unfit since its
                                   \* last update, for another cause / room
    hTarget, hOwner,           \* the webhook
    aOwner,                    \* the app's owner (a made it)
    ev,                        \* the last step, for the properties
    steps

vars == <<st, nm, room, mgr, stop, mode, sby, twin, role, pack, grant, mLive,
          down, tA, tI, jEx, jMaker, jUser, jOn, rAgent, rDead, rOther, rRoom,
          hTarget, hOwner, aOwner, ev, steps>>

agentVars == <<st, nm, room, mgr, stop, mode, sby, twin>>
memberVars == <<role, pack, grant, mLive, down>>
taskVars == <<tA, tI>>
schedVars == <<jEx, jMaker, jUser, jOn>>
recVars == <<hTarget, hOwner, aOwner>>

NoEvent == [kind |-> "none"]

\* ---------------------------------------------------------------------------
\* Reach

Live(x) == st[x] = "live"
IsOwner(u) == u = "O" \/ (u = "M" /\ role = "owner" /\ mLive)
MemberLive(u) == u # "M" \/ mLive
\* A member reaches a room (canAccess): an owner every room, a member its
\* grants. An agent reaches its manager's rooms.
Reaches(u, r) == MemberLive(u) /\ (IsOwner(u) \/ r \in grant[u])
Ceiling(u) == IF u = "M" /\ role = "member" THEN pack ELSE "none"
LiveName(n) == {x \in Agents : Live(x) /\ nm[x] = n}
Holder(n) == IF LiveName(n) = {} THEN None ELSE CHOOSE x \in LiveName(n) : TRUE

\* agent:manage: a human, or a privileged agent. agent:spawn: an agent at
\* Standard (below it the token has no agent management area).
Manages(y) == y \in Agents /\ Live(y) /\ stop[y] = "privileged"
Spawns(y) == y \in Agents /\ Live(y) /\ stop[y] = "standard"

\* The tables of the conformance block.
Clamp(s, c, x) == CHOOSE t \in CEILING_CLAMP :
    t[1] = s /\ t[2] = c /\ t[3] = TF(x \notin CannotMove)
ModeWithin(child, sp) == <<child, sp, "T">> \in SPAWN_MODE
FullReach(y) == y \in Agents /\ mode[y] = "bypassPermissions"
KillAllowed(kind, match, reach) == <<kind, TF(match), TF(reach), "T">> \in KILL_GUARD
\* "unlisted" for a privileged maker, whose limits are never read.
Breach(s, md) == IF \E t \in SCHEDULE_LIMIT : t[1] = s /\ t[2] = md
                 THEN (CHOOSE t \in SCHEDULE_LIMIT : t[1] = s /\ t[2] = md)[3]
                 ELSE "unlisted"
MakerChecked(state, priv) == <<state, TF(priv), "T">> \in SCHEDULE_MAKER

\* routeAgentProblem for M's route to x.
RouteProblem(x) ==
    LET ex == Live(x)
        own == ex /\ mgr[x] = "M"
        chat == ex /\ stop[x] = "chat"
        reach == ex /\ Reaches("M", room[x])
    IN (CHOOSE t \in ROUTE_FIT :
          t[1] = TF(ex) /\ t[2] = TF(own) /\ t[3] = TF(IsOwner("M"))
          /\ t[4] = TF(chat) /\ t[5] = TF(reach))[6]

\* The check() a delivery runs: RouteProblem, or without the room reach
\* (mutant noRouteRoomCheck). The properties read RouteProblem.
DeliverProblem(x) ==
    IF Bug("noRouteRoomCheck") /\ RouteProblem(x) = "agent_out_of_rooms"
    THEN None ELSE RouteProblem(x)

\* Rows of the task: the claim and list rules (TASK_HELD, TASK_LIST read
\* through the same shape: an id row matches by id, a name row by name).
Held(n) == IF tI # None THEN Holder(n) # tI ELSE (tA # None /\ tA # n)
Listed(n) == IF Holder(n) # None /\ tI # None THEN tI = Holder(n) ELSE tA = n

\* ---------------------------------------------------------------------------
\* Steps. Each office step counts; each sets ev.

Step == steps < MaxSteps /\ steps' = steps + 1

\* spawn (agents.spawn): a human of member u, or agent y with agent:spawn,
\* into a room the caller reaches; a name no live agent has; at most
\* Standard (a body grant only goes below it) and at most the manager's
\* ceiling; the spawn limits (spawnRefusal) for an agent without
\* agent:manage below full reach; childSpawnTree.
Spawn(caller, x, n, r, s, md) ==
    /\ Fam("spawn") /\ Step
    /\ st[x] = "unborn" /\ LiveName(n) = {}
    /\ s \in {"chat", "office", "standard"}
    /\ LET u == IF caller \in Members THEN caller ELSE mgr[caller]
           byAgent == caller \in Agents
       IN /\ IF byAgent THEN Spawns(caller) \/ Manages(caller)
                        ELSE MemberLive(caller)
          /\ Reaches(u, r) \/ (Bug("spawnOtherRoom") /\ byAgent)
          /\ Rank(s) <= Rank(IF Ceiling(u) = "none" THEN "standard" ELSE Ceiling(u))
          /\ IF byAgent /\ ~Manages(caller) /\ ~FullReach(caller)
             THEN ModeWithin(md, mode[caller]) \/ Bug("noModeCheck")
             ELSE TRUE
          /\ st' = [st EXCEPT ![x] = "live"]
          /\ nm' = [nm EXCEPT ![x] = n]
          /\ room' = [room EXCEPT ![x] = r]
          /\ mgr' = [mgr EXCEPT ![x] = u]
          /\ stop' = [stop EXCEPT ![x] = s]
          /\ mode' = [mode EXCEPT ![x] = md]
          /\ sby' = [sby EXCEPT ![x] = IF byAgent THEN caller ELSE None]
          /\ ev' = [kind |-> "spawn", by |-> caller, x |-> x, byManage |->
                    byAgent /\ Manages(caller), byFull |-> byAgent /\ FullReach(caller),
                    spMgr |-> IF byAgent THEN mgr[caller] ELSE caller,
                    spMode |-> IF byAgent THEN mode[caller] ELSE md]
    /\ UNCHANGED <<twin, memberVars, taskVars, schedVars, rAgent, recVars>>

\* kill (agents.kill): a human who reaches the agent's room, or an agent
\* through the agentKill guard. The history entry keeps the agent's fields
\* (the model keeps them in place); the twin starts here.
Kill(caller, x) ==
    /\ Fam("kill") /\ Step /\ Live(x) /\ caller # x
    /\ IF caller \in Members
       THEN Reaches(caller, room[x])
       ELSE /\ Live(caller) /\ stop[caller] \in {"standard", "privileged"}
            /\ KillAllowed(IF Manages(caller) THEN "privilegedAgent" ELSE "agent",
                           sby[x] = caller \/ Bug("noSpawnerMatch"),
                           Reaches(mgr[caller], room[x]))
    /\ st' = [st EXCEPT ![x] = "killed"]
    /\ twin' = [twin EXCEPT ![x] = [stop |-> stop[x], mgr |-> mgr[x], kmgr |-> mgr[x]]]
    /\ ev' = [kind |-> "kill", by |-> caller, x |-> x, fitAgent |-> x,
              fit |-> IF Bug("noDeadMark") THEN "none" ELSE "kill",
              byManage |-> caller \in Agents /\ Manages(caller),
              own |-> caller \in Agents /\ sby[x] = caller,
              reach |-> caller \in Agents /\ Reaches(mgr[caller], room[x])]
    /\ UNCHANGED <<nm, room, mgr, stop, mode, sby, memberVars, taskVars,
                   schedVars, rAgent, recVars>>

\* revive (agents.revive): a human, or a privileged agent (agent:manage);
\* the caller reaches the last room and the target room
\* (reviveLastRoomAccess, bodyRoom); no live agent has its name; the
\* history entry's manager; memberCeilingClamp at that manager's ceiling
\* now ("cannot" refuses, clampedToCeiling moves). Routes are not checked
\* (revive is in FIT_SILENT).
Revive(caller, x, r) ==
    /\ Fam("revive") /\ Step /\ st[x] = "killed"
    /\ IF caller \in Members THEN MemberLive(caller) ELSE Manages(caller)
    /\ LET u == IF caller \in Members THEN caller ELSE mgr[caller]
           c == Clamp(stop[x], Ceiling(mgr[x]), x)
       IN /\ Reaches(u, room[x]) \/ Bug("noLastRoomCheck")
          /\ Reaches(u, r)
          /\ LiveName(nm[x]) = {} \/ Bug("noLiveNameCheck")
          /\ MemberLive(mgr[x])
          /\ c[4] # "cannot"
          /\ st' = [st EXCEPT ![x] = "live"]
          /\ room' = [room EXCEPT ![x] = r]
          /\ mgr' = IF Bug("reviveSnapshotManager")
                    THEN [mgr EXCEPT ![x] = twin[x].kmgr] ELSE mgr
          /\ stop' = [stop EXCEPT ![x] =
                CASE Bug("noClamp") -> stop[x]
                  [] Bug("reviveAtCeiling") ->
                       IF Ceiling(mgr[x]) = "none" THEN "standard" ELSE Ceiling(mgr[x])
                  [] OTHER -> c[5]]
          /\ ev' = [kind |-> "revive", by |-> caller, x |-> x,
                    lastReach |-> Reaches(u, room[x]), clampTo |-> c[5],
                    killStop |-> stop[x], clears |-> Bug("reviveClearsDead"),
                    twin |-> twin[x]]
    /\ UNCHANGED <<nm, mode, sby, twin, memberVars, taskVars, schedVars,
                   rAgent, recVars>>

\* rename (agents.update with a name): agent:manage; no other live agent
\* has the name (editAgent); syncAssigneeName: the task held by the
\* agent's id takes the new name, and updateTask stamps the id the new
\* name names (the agent itself).
Rename(x, n) ==
    /\ Fam("rename") /\ Step /\ Live(x) /\ n # nm[x]
    /\ LiveName(n) = {} \/ Bug("noLiveNameCheck")
    /\ nm' = [nm EXCEPT ![x] = n]
    /\ IF tI = x THEN tA' = n /\ tI' = tI ELSE UNCHANGED taskVars
    /\ ev' = [kind |-> "rename", x |-> x]
    /\ UNCHANGED <<st, room, mgr, stop, mode, sby, twin, memberVars, schedVars,
                   rAgent, recVars>>

\* move (agents.move): a human or a privileged agent who reaches both
\* rooms. No route check (FIT_SILENT).
Move(caller, x, r) ==
    /\ Fam("move") /\ Step /\ Live(x) /\ room[x] # r
    /\ IF caller \in Members THEN TRUE ELSE Manages(caller) /\ caller # x
    /\ LET u == IF caller \in Members THEN caller ELSE mgr[caller]
       IN Reaches(u, room[x]) /\ Reaches(u, r)
    /\ room' = [room EXCEPT ![x] = r]
    /\ ev' = [kind |-> "move", x |-> x, fitAgent |-> x,
              fit |-> IF Bug("noFitOnMove") THEN "none" ELSE "move"]
    /\ UNCHANGED <<st, nm, mgr, stop, mode, sby, twin, memberVars, taskVars,
                   schedVars, rAgent, recVars>>

\* setAccess / setPrivileged: a human (USER only) who reaches the room; a
\* pack caps the stop.
SetAccess(u, x, s) ==
    /\ Fam("access") /\ Step /\ Live(x) /\ stop[x] # s /\ s \in MStops
    /\ Reaches(u, room[x])
    /\ Ceiling(mgr[x]) = "none" \/ Rank(s) <= Rank(Ceiling(mgr[x]))
    /\ stop' = [stop EXCEPT ![x] = s]
    /\ ev' = [kind |-> "access", x |-> x, fit |-> "access", fitAgent |-> x]
    /\ UNCHANGED <<st, nm, room, mgr, mode, sby, twin, memberVars, taskVars,
                   schedVars, rAgent, recVars>>

\* agents.update permissionMode by a human.
SetMode(u, x, md) ==
    /\ Fam("access") /\ Step /\ Live(x) /\ mode[x] # md
    /\ Reaches(u, room[x])
    /\ mode' = [mode EXCEPT ![x] = md]
    /\ ev' = [kind |-> "mode", x |-> x]
    /\ UNCHANGED <<st, nm, room, mgr, stop, sby, twin, memberVars, taskVars,
                   schedVars, rAgent, recVars>>

\* setManager + transferAgentManager: an office owner (or its privileged
\* agent) gives a live agent to another member; madeRecordsMove takes the
\* schedule, hook and app the agent made under the old manager along; a
\* new manager's ceiling clamps (memberCeilingClamp; "cannot" refuses).
\* spawnedByAgentId stays.
SetManager(x, to) ==
    /\ Fam("manager") /\ Step /\ Live(x) /\ mgr[x] # to /\ MemberLive(to)
    /\ LET from == mgr[x]
           c == Clamp(stop[x], Ceiling(to), x)
       IN /\ c[4] # "cannot"
          /\ mgr' = [mgr EXCEPT ![x] = to]
          /\ stop' = [stop EXCEPT ![x] = c[5]]
          /\ jUser' = IF jEx /\ jMaker = x /\ jUser = from THEN to ELSE jUser
          /\ hOwner' = IF x = "a" /\ hOwner = from THEN to ELSE hOwner
          /\ aOwner' = IF x = "a" /\ aOwner = from THEN to ELSE aOwner
    /\ ev' = [kind |-> "manager", x |-> x, fit |-> "manager", fitAgent |-> x]
    /\ UNCHANGED <<st, nm, room, mode, sby, twin, memberVars, taskVars, jEx,
                   jMaker, jOn, rAgent, hTarget>>

\* ---------------------------------------------------------------------------
\* Members

\* users.update: M's pack saved; refused while a live agent of M cannot
\* move down (agentsThatCannotMoveDown); moveMemberAgentsDown runs later
\* (MoveDown); turnOffSchedulesAbovePack.
Pack(p) ==
    /\ Fam("members") /\ Step /\ role = "member" /\ mLive /\ p # pack
    /\ \A x \in Agents : Live(x) /\ mgr[x] = "M" => Clamp(stop[x], p, x)[4] # "cannot"
    /\ pack' = p /\ down' = (p # "none")
    /\ jOn' = IF jEx /\ jUser = "M" /\ p # "none" THEN FALSE ELSE jOn
    /\ ev' = [kind |-> "pack"]
    /\ UNCHANGED <<agentVars, role, grant, mLive, taskVars, jEx, jMaker, jUser,
                   rAgent, recVars>>

\* moveMemberAgentsDown: each live agent of M above the ceiling moves to it
\* (setAccess, which fires the route check). The twin of a killed agent of
\* M takes the same live path (README, condition C1).
MoveDown ==
    /\ Fam("members") /\ down
    /\ LET moved(x) == Live(x) /\ mgr[x] = "M" /\ Clamp(stop[x], Ceiling("M"), x)[4] = "move"
       IN /\ stop' = [x \in Agents |-> IF moved(x) THEN Clamp(stop[x], Ceiling("M"), x)[5] ELSE stop[x]]
          /\ twin' = [x \in Agents |->
                IF st[x] = "killed" /\ twin[x].mgr = "M"
                   /\ Clamp(twin[x].stop, Ceiling("M"), x)[4] = "move"
                THEN [twin[x] EXCEPT !.stop = Clamp(twin[x].stop, Ceiling("M"), x)[5]]
                ELSE twin[x]]
          /\ ev' = [kind |-> "moveDown", fit |-> IF moved(rAgent) THEN "access" ELSE "none", fitAgent |-> rAgent]
    /\ down' = FALSE
    /\ UNCHANGED <<st, nm, room, mgr, mode, sby, role, pack, grant, mLive,
                   taskVars, schedVars, rAgent, recVars, steps>>

\* An owner makes M a member (users.update); a former owner's routes are
\* checked (ownerRoleLost).
Demote ==
    /\ Fam("members") /\ Step /\ role = "owner" /\ mLive
    /\ role' = "member"
    /\ ev' = [kind |-> "demote", fitAgent |-> rAgent,
              fit |-> IF Bug("noOwnerRoleCheck") THEN "none" ELSE "ownerRoleLost"]
    /\ UNCHANGED <<agentVars, pack, grant, mLive, down, taskVars, schedVars,
                   rAgent, recVars>>

\* users.update / setAccess with room grants (FIT_SILENT: "rooms").
SetRooms(u, rs) ==
    /\ Fam("rooms") /\ Step /\ u \in {"M", "V"} /\ MemberLive(u) /\ rs # grant[u]
    /\ grant' = [grant EXCEPT ![u] = rs]
    /\ ev' = [kind |-> "rooms", fitAgent |-> rAgent,
              fit |-> IF Bug("noFitOnRooms") THEN "none" ELSE "rooms"]
    /\ UNCHANGED <<agentVars, role, pack, mLive, down, taskVars, schedVars,
                   rAgent, recVars>>

\* users.delete of M: live agents pass to the heir (transferAgentManager,
\* with their made records), killed agents too (reassignKilledAgents), and
\* the twins with them; the schedule passes turned off; the hook and the
\* app pass to the heir.
RemoveMember ==
    /\ Fam("members") /\ Step /\ mLive
    /\ mLive' = FALSE
    /\ mgr' = [x \in Agents |-> IF st[x] # "unborn" /\ mgr[x] = "M" THEN Heir ELSE mgr[x]]
    /\ twin' = [x \in Agents |-> IF st[x] = "killed" /\ twin[x].mgr = "M"
                                 THEN [twin[x] EXCEPT !.mgr = Heir] ELSE twin[x]]
    /\ jUser' = IF jEx /\ jUser = "M" THEN Heir ELSE jUser
    /\ jOn' = IF jEx /\ jUser = "M" THEN FALSE ELSE jOn
    /\ hOwner' = IF hOwner = "M" THEN Heir ELSE hOwner
    /\ aOwner' = IF aOwner = "M" THEN Heir ELSE aOwner
    /\ ev' = [kind |-> "remove", fit |-> "manager", fitAgent |-> rAgent]
    /\ UNCHANGED <<st, nm, room, stop, mode, sby, role, pack, grant, down,
                   taskVars, jEx, jMaker, rAgent, hTarget>>

\* ---------------------------------------------------------------------------
\* Records

\* A PATCH of assignee by anyone: updateTask stamps the live holder's id,
\* or none; an echo of the stored name keeps the stored id
\* (TASK_ECHO_KEEPS_ID). An explicit reassignment, exempt from NoHandOver.
Assign(n) ==
    /\ Fam("tasks") /\ Step /\ n # tA
    /\ tA' = n /\ tI' = IF n = None THEN None ELSE Holder(n)
    /\ ev' = [kind |-> "assign"]
    /\ UNCHANGED <<agentVars, memberVars, schedVars, rAgent, recVars>>

\* tasks.claim by a live agent at Office or above with its own name.
Claim(y) ==
    /\ Fam("tasks") /\ Step /\ Live(y) /\ stop[y] # "chat"
    /\ ~Held(nm[y]) \/ (Bug("claimByName") /\ tA # nm[y])
    /\ tA' = nm[y]
    /\ tI' = IF nm[y] # tA THEN Holder(nm[y]) ELSE tI
    /\ ev' = [kind |-> "claim", y |-> y, rowId |-> tI]
    /\ UNCHANGED <<agentVars, memberVars, schedVars, rAgent, recVars>>

\* An agent makes the schedule: agentMakesSchedules, and the limits at the
\* write (scheduleLimitBreach) for an ordinary maker. The job is its
\* manager's.
MakeSchedule(y) ==
    /\ Fam("sched") /\ Step /\ ~jEx /\ Live(y)
    /\ stop[y] = "privileged" \/ (stop[y] = "standard" /\ Breach(stop[y], mode[y]) = None)
    /\ Ceiling(mgr[y]) = "none"
    /\ jEx' = TRUE /\ jMaker' = y /\ jUser' = mgr[y] /\ jOn' = TRUE
    /\ ev' = [kind |-> "makeSched"]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, rAgent, recVars>>

\* The heir (or the owner) turns the schedule back on.
ScheduleOn ==
    /\ Fam("sched") /\ Step /\ jEx /\ ~jOn /\ MemberLive(jUser)
    /\ Ceiling(jUser) = "none"
    /\ jOn' = TRUE
    /\ ev' = [kind |-> "schedOn"]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, jEx, jMaker, jUser,
                   rAgent, recVars>>

\* A run start: packRefusal, then limitRefusal: the maker's limits when
\* SCHEDULE_MAKER checks them (an ordinary maker, live or killed). A killed
\* maker's stop and mode stay as it had them at the kill: its history entry.
Fire ==
    /\ Fam("sched") /\ jEx /\ jOn /\ MemberLive(jUser) /\ Ceiling(jUser) = "none"
    /\ LET y == jMaker
           checked == MakerChecked(IF Live(y) THEN "live" ELSE "killed",
                                   stop[y] = "privileged")
                      /\ ~(Bug("noKilledMakerCheck") /\ ~Live(y))
       IN ~checked \/ Bug("noMakerCheck") \/ Breach(stop[y], mode[y]) = None
    /\ ev' = [kind |-> "fire"]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, schedVars, rAgent, recVars, steps>>

\* A route update (PATCH) re-checks the agent and clears the mark.
RouteUpdate(x) ==
    /\ Fam("routes") /\ Step /\ RouteProblem(x) = None
    /\ rAgent' = x
    /\ ev' = [kind |-> "routeUpdate"]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, schedVars, recVars>>

\* An inbound message on the route: a dead row delivers nothing; check()
\* marks it dead when its agent does not fit, else it enqueues.
RouteDeliver ==
    /\ Fam("routes") /\ ~rDead
    /\ IF DeliverProblem(rAgent) # None
       THEN ev' = [kind |-> "routeRefused"]
       ELSE ev' = [kind |-> "routeDeliver", other |-> rOther, roomOnly |-> rRoom,
                   fitsNow |-> RouteProblem(rAgent) = None]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, schedVars, rAgent, recVars, steps>>

\* A webhook delivery to its agent target (ingress dispatch): the target
\* lives and its owner reaches the target's room (the webhooks model).
HookDeliver ==
    /\ Fam("routes")
    /\ Live(hTarget) \/ Bug("hookToKilled")
    /\ Reaches(hOwner, room[hTarget])
    /\ ev' = [kind |-> "hook", x |-> hTarget]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, schedVars, rAgent, recVars, steps>>

\* An app call with its owner agent's reach (appIdentityFromToken): the
\* creator lives and its manager owns the app (the apps model).
AppReachCall ==
    /\ Fam("routes")
    /\ (Live("a") \/ Bug("appKilledReach")) /\ mgr["a"] = aOwner
    /\ ev' = [kind |-> "appReach"]
    /\ UNCHANGED <<agentVars, memberVars, taskVars, schedVars, rAgent, recVars, steps>>

\* ---------------------------------------------------------------------------

Callers == Members \cup Agents

Init ==
    /\ st = [x \in Agents |-> IF x = "c" THEN "unborn" ELSE "live"]
    /\ nm = [x \in Agents |-> CASE x = "a" -> "n1" [] x = "b" -> "n2" [] OTHER -> "n3"]
    /\ room = [x \in Agents |-> "r1"]
    /\ mgr = [x \in Agents |-> "M"]
    /\ stop = [x \in Agents |-> "standard"]
    /\ mode = [x \in Agents |-> IF x = "a" THEN "bypassPermissions" ELSE "default"]
    /\ sby = [x \in Agents |-> IF x = "b" THEN "a" ELSE None]
    /\ twin = [x \in Agents |-> [stop |-> "standard", mgr |-> "M", kmgr |-> "M"]]
    /\ role = IF MOwner THEN "owner" ELSE "member"
    /\ pack = "none" /\ down = FALSE
    /\ grant = [u \in Members |-> CASE u = "M" -> {"r1"} [] u = "V" -> {"r2"} [] OTHER -> {}]
    /\ mLive = TRUE
    /\ tA = None /\ tI = None
    /\ jEx = FALSE /\ jMaker = "a" /\ jUser = "M" /\ jOn = FALSE
    /\ rAgent = "a" /\ rDead = FALSE /\ rOther = FALSE /\ rRoom = FALSE
    /\ hTarget = "a" /\ hOwner = "M" /\ aOwner = "M"
    /\ ev = NoEvent /\ steps = 0

NextCore ==
    \/ \E c \in Callers, x \in Agents, n \in Names, r \in Rooms,
          s \in {"chat", "office", "standard"}, md \in Modes :
          Spawn(c, x, n, r, s, md)
    \/ \E c \in Callers, x \in Agents : Kill(c, x)
    \/ \E c \in Callers, x \in Agents, r \in Rooms : Revive(c, x, r)
    \/ \E x \in Agents, n \in Names : Rename(x, n)
    \/ \E c \in Callers, x \in Agents, r \in Rooms : Move(c, x, r)
    \/ \E u \in Members, x \in Agents, s \in MStops : SetAccess(u, x, s)
    \/ \E u \in Members, x \in Agents, md \in Modes : SetMode(u, x, md)
    \/ \E x \in Agents, to \in Members : SetManager(x, to)
    \/ \E p \in Ceilings : Pack(p)
    \/ MoveDown \/ Demote \/ RemoveMember
    \/ \E u \in {"M", "V"}, rs \in SUBSET Rooms : SetRooms(u, rs)
    \/ \E n \in Names \cup {None} : Assign(n)
    \/ \E y \in Agents : Claim(y)
    \/ \E y \in Agents : MakeSchedule(y)
    \/ ScheduleOn \/ Fire
    \/ \E x \in Agents : RouteUpdate(x)
    \/ RouteDeliver \/ HookDeliver \/ AppReachCall

\* After every step: the route's dead mark as the code keeps it (a check
\* on FIT_EVENTS, check() on a refused delivery, cleared by an update),
\* and the ghosts rOther and rRoom: unfit since the last update, for
\* another cause or for room reach.
FitOf(e) == IF "fit" \in DOMAIN e THEN e.fit ELSE "none"
Post ==
    LET e == ev'
        p == RouteProblem(rAgent)'
        upd == e.kind = "routeUpdate"
    IN /\ rDead' = CASE upd -> FALSE
                      [] e.kind = "routeRefused" -> TRUE
                      [] e.kind = "revive" /\ e.clears -> FALSE
                      [] FitOf(e) \in FIT_EVENTS /\ e.fitAgent = rAgent /\ p # None -> TRUE
                      [] OTHER -> rDead
       /\ rOther' = IF upd THEN FALSE ELSE rOther \/ (p # None /\ p # "agent_out_of_rooms")
       /\ rRoom' = IF upd THEN FALSE ELSE rRoom \/ p = "agent_out_of_rooms"

Next == NextCore /\ Post

Spec == Init /\ [][Next]_vars

StateBound == steps <= MaxSteps

\* ---------------------------------------------------------------------------
\* Properties

TypeOK ==
    /\ st \in [Agents -> {"unborn", "live", "killed"}]
    /\ nm \in [Agents -> Names]
    /\ stop \in [Agents -> MStops]
    /\ mgr \in [Agents -> Members]

\* A revive gives no stop or manager the twin lacks. Exempt by design:
\* the stop the manager's ceiling now allows of the kill-time stop, when an
\* earlier, lower ceiling moved the twin down (a revive comes back up to
\* the pack's agent level, docs/developer-api.md; a live agent is never
\* moved up). Stop only, and never above the kill-time stop.
ReviveStrict == ev.kind = "revive" =>
    /\ mgr[ev.x] = ev.twin.mgr
    /\ Rank(stop[ev.x]) <= Rank(ev.twin.stop)
ReviveWithinTwin ==
    ev.kind = "revive" =>
        /\ mgr[ev.x] = ev.twin.mgr
        /\ \/ Rank(stop[ev.x]) <= Rank(ev.twin.stop)
           \/ /\ stop[ev.x] = ev.clampTo
              /\ Rank(stop[ev.x]) <= Rank(ev.killStop)
\* A revive lands where the same caller could move the twin: it reaches
\* the last room.
ReviveWhereMovable == ev.kind = "revive" => ev.lastReach

\* NoHandOver: an id row is never listed for, or claimed by, another live
\* agent. A name row matches by name by design (tasks.md): exempt.
NoHandOverList ==
    \A y \in Agents : Live(y) /\ tI # None /\ tI # y => ~Listed(nm[y])
NoHandOverClaim == ev.kind = "claim" => ev.rowId \in {None, ev.y}
\* The schedule, the route, the hook and the app keep the agent id they
\* name: no rename, move, spawn or revive changes it.
IdBound ==
    /\ jMaker' = jMaker \/ ~jEx
    /\ (rAgent' = rAgent \/ ev'.kind = "routeUpdate")
    /\ hTarget' = hTarget
IdBoundAction == [][IdBound]_vars

\* A run of a schedule an ordinary agent made stays within that maker's
\* limits: live, or its twin's stop when killed (ScheduleStrict). Exempt by
\* design: a killed maker's kill-time stop, when a pack after the kill moved
\* the twin down. The run reads the history entry, as a revive does (README,
\* the revive's ceiling); never above the kill-time stop.
ScheduleStrict ==
    ev.kind = "fire" =>
        LET y == jMaker
            s == IF Live(y) THEN stop[y] ELSE twin[y].stop
        IN s = "privileged" \/ Breach(s, mode[y]) = None
ScheduleWithinMaker ==
    ev.kind = "fire" =>
        LET y == jMaker
            s == IF Live(y) THEN stop[y] ELSE twin[y].stop
        IN \/ s = "privileged"
           \/ Breach(s, mode[y]) = None
           \/ ~Live(y) /\ Rank(s) <= Rank(stop[y])
              /\ (stop[y] = "privileged" \/ Breach(stop[y], mode[y]) = None)

\* A delivery on a route runs only when its agent fits now and fitted at
\* every moment since the route's last update.
RouteDeadAfterFit ==
    ev.kind = "routeDeliver" => ev.fitsNow /\ ~ev.other /\ ~ev.roomOnly

HookNoKilled == ev.kind = "hook" => Live(ev.x)
AppNoKilledReach == ev.kind = "appReach" => Live("a")

\* A child of an agent without agent:manage: the spawner's manager, a room
\* that manager reaches, a mode within the spawner's (unless it has full
\* reach), at most Standard.
SpawnWithinSpawner ==
    ev.kind = "spawn" /\ ev.by \in Agents /\ ~ev.byManage =>
        /\ mgr[ev.x] = ev.spMgr
        /\ Reaches(ev.spMgr, room[ev.x])
        /\ ev.byFull \/ ModeWithin(mode[ev.x], ev.spMode)
        /\ Rank(stop[ev.x]) <= Rank("standard")

\* An agent without agent:manage kills only an agent it spawned, in a room
\* its manager reaches.
SpawnerKillsOwn ==
    ev.kind = "kill" /\ ev.by \in Agents /\ ~ev.byManage => ev.own /\ ev.reach

\* ---------------------------------------------------------------------------
\* Witnesses: each must be reachable (check.sh expects each violated).

W_Revive == ev.kind # "revive"
W_ReviveClamped == ~(ev.kind = "revive" /\ stop[ev.x] # ev.killStop)
W_ReviveByAgent == ~(ev.kind = "revive" /\ ev.by \in Agents)
W_SpawnByAgent == ~(ev.kind = "spawn" /\ ev.by \in Agents)
W_SpawnerKill == ~(ev.kind = "kill" /\ ev.by \in Agents /\ ~ev.byManage)
W_KilledHolderTask == ~(tI # None /\ st[tI] = "killed" /\ LiveName(tA) # {})
W_NameRowFollowsName == ~(ev.kind = "claim" /\ ev.rowId = None /\ tA # None)
W_RenameSync == ~(ev.kind = "rename" /\ tI = ev.x)
W_FireLive == ~(ev.kind = "fire" /\ Live(jMaker))
W_FireKilled == ~(ev.kind = "fire" /\ ~Live(jMaker))
W_RouteDeliver == ev.kind # "routeDeliver"
W_Hook == ev.kind # "hook"
W_AppReach == ev.kind # "appReach"
W_MoveDownTwin == ~(ev.kind = "moveDown" /\ \E x \in Agents : st[x] = "killed" /\ twin[x].stop # stop[x])
W_RemoveHeir == ~(ev.kind = "remove" /\ \E x \in Agents : st[x] = "killed")
W_ManagerChange == ev.kind # "manager"
W_DeliverAfterDemote == ~(ev.kind = "routeDeliver" /\ MOwner /\ role = "member")
W_DeliverOwnerBypass == ~(ev.kind = "routeDeliver" /\ mgr[rAgent] # "M")

=============================================================================
