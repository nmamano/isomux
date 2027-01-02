---------------------------- MODULE Authority ----------------------------
(***************************************************************************)
(* Who can do what in an Isomux office, and whether a chain of actions    *)
(* can give an identity more than its root member has.                    *)
(* formal/authority/README.md says what the model proves and leaves out.  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

(***************************************************************************)
(* Copies of the code's constants. conformance.test.ts compares each with *)
(* its TypeScript source, so a change there fails until the spec decides. *)
(* Only string literals in this block, one definition per logical line:  *)
(* a set {..}, a sequence <<..>>, a map {<<k, v>>, ..} or a string.       *)
(* CAP_CLASS gives every capability the abstract class the spec uses;     *)
(* "out" marks one the model leaves out on purpose (see README.md).       *)
(***************************************************************************)
\* BEGIN CONFORMANCE
AGENT_ACCESS_STOPS ==
    <<"chat", "office", "folder", "web", "standard", "privileged">>
MEMBER_CEILING_STOPS == {"chat", "office", "folder", "web"}
API_TOKEN_AREAS ==
    {"office", "rooms", "agents", "agentManagement", "logs", "files", "tasks",
     "asks", "membersChat", "directMessages", "memory", "skills", "schedules",
     "apps", "webhooks", "pager", "environment", "voice"}
FULL_ACCESS_WRITE_AREAS ==
    {"office", "rooms", "files", "memory", "skills", "schedules", "apps",
     "webhooks", "environment"}
REPLIES_ONLY_READ_AREAS ==
    {"office", "rooms", "agentManagement", "files", "memory", "skills",
     "schedules", "apps", "webhooks", "environment"}
OFFICE_GRANT_AREAS ==
    {<<"agents", "write">>, <<"tasks", "write">>, <<"asks", "write">>,
     <<"membersChat", "write">>}
PACK_READ_ONLY_AREAS ==
    {<<"office", "read">>, <<"rooms", "read">>, <<"agents", "read">>,
     <<"agentManagement", "read">>, <<"logs", "read">>, <<"tasks", "read">>,
     <<"asks", "write">>,
     <<"membersChat", "read">>, <<"directMessages", "read">>,
     <<"memory", "read">>, <<"skills", "read">>, <<"schedules", "read">>,
     <<"apps", "read">>, <<"webhooks", "read">>, <<"pager", "read">>,
     <<"voice", "read">>}
PACK_READ_ONLY_CEILING == "chat"
PACK_WORK_AREAS ==
    {<<"office", "read">>, <<"rooms", "read">>, <<"agents", "write">>,
     <<"agentManagement", "write">>, <<"logs", "read">>,
     <<"tasks", "write">>, <<"asks", "write">>, <<"membersChat", "read">>,
     <<"directMessages", "read">>, <<"memory", "read">>, <<"skills", "read">>,
     <<"schedules", "read">>, <<"apps", "read">>, <<"webhooks", "read">>,
     <<"pager", "read">>, <<"voice", "read">>}
PACK_WORK_CEILING == "office"
USER_CAPS ==
    {"audit:read", "office:read", "chat:members", "chat:room", "agent:manage",
     "agent:converse", "agent:privilege", "room:manage", "view:manage",
     "user:self", "user:env", "device:manage", "integration:manage",
     "user:admin", "user:pins", "office:admin", "office:settings",
     "office:rescue", "invite:manage", "secret:show", "session:manage",
     "cron:read", "cron:manage", "editor:use", "file:upload", "terminal:use",
     "task:read", "task:write", "memory:read", "memory:write", "log:read",
     "app:read", "app:write", "pager:read", "pager:write", "webhook:read",
     "webhook:write", "voice:use"}
AGENT_CAPS ==
    {"agent:spawn", "chat:room", "agent:send-as-self",
     "agent:send-to-api-token", "task:read", "task:write", "memory:read",
     "memory:write", "log:read", "app:read", "app:write", "webhook:read",
     "webhook:write", "cron:own", "self:affordance", "pager:raise",
     "pager:read", "pager:write", "voice:use", "office:rescue",
     "device:manage"}
PRIVILEGED_CAPS ==
    {"agent:spawn", "chat:room", "agent:send-as-self",
     "agent:send-to-api-token", "task:read", "task:write", "memory:read",
     "memory:write", "log:read", "app:read", "app:write", "webhook:read",
     "webhook:write", "cron:own", "self:affordance", "pager:raise",
     "pager:read", "pager:write", "voice:use", "office:rescue",
     "device:manage", "audit:read", "agent:converse", "office:read",
     "chat:members", "agent:manage", "room:manage", "editor:use",
     "file:upload", "cron:read", "cron:manage", "user:create", "user:prompt",
     "user:rename", "user:pins", "integration:manage", "office:settings"}
RUN_CAPS ==
    {"self:affordance", "agent:send-as-cron", "task:read", "task:write"}
APP_CAPS == {"app:message", "app:ask", "pager:raise"}
API_CAPS ==
    {"audit:read", "user:env", "integration:manage", "office:settings",
     "user:prompt", "user:pins", "secret:show", "api:discover-agents",
     "api:send-message", "api:drain-inbox", "office:read", "chat:members",
     "chat:room", "agent:manage", "agent:converse", "room:manage",
     "editor:use", "file:upload", "cron:read", "cron:manage", "user:create",
     "task:read", "task:write", "memory:read", "memory:write", "log:read",
     "app:read", "app:write", "pager:read", "pager:write", "webhook:read",
     "webhook:write", "voice:use"}
APP_NEVER_INHERITED ==
    {"agent:spawn", "self:affordance", "agent:send-as-self",
     "agent:send-to-api-token", "chat:members", "chat:room", "secret:show",
     "office:rescue", "device:manage"}
CAP_CLASS ==
    {<<"audit:read", "read">>, <<"office:read", "read">>,
     <<"log:read", "read">>, <<"task:read", "read">>,
     <<"memory:read", "read">>, <<"pager:read", "read">>,
     <<"cron:read", "read">>, <<"app:read", "read">>,
     <<"webhook:read", "read">>, <<"api:discover-agents", "read">>,
     <<"api:drain-inbox", "read">>, <<"agent:converse", "converse">>,
     <<"agent:send-as-self", "converse">>,
     <<"agent:send-as-cron", "converse">>, <<"api:send-message", "converse">>,
     <<"app:message", "converse">>, <<"agent:send-to-api-token", "converse">>,
     <<"agent:spawn", "spawn">>, <<"agent:manage", "manage">>,
     <<"agent:privilege", "privilege">>, <<"room:manage", "rooms">>,
     <<"office:admin", "owner">>, <<"user:admin", "owner">>,
     <<"invite:manage", "owner">>, <<"session:manage", "owner">>,
     <<"user:create", "createMember">>, <<"user:prompt", "instructions">>,
     <<"office:settings", "instructions">>,
     <<"integration:manage", "integrations">>, <<"user:env", "secrets">>,
     <<"secret:show", "secrets">>, <<"cron:manage", "schedules">>,
     <<"cron:own", "ownSchedules">>, <<"app:write", "apps">>,
     <<"app:ask", "asks">>, <<"self:affordance", "asks">>,
     <<"webhook:write", "webhooks">>, <<"task:write", "tasks">>,
     <<"memory:write", "memory">>, <<"chat:room", "chat">>,
     <<"chat:members", "chat">>, <<"file:upload", "files">>,
     <<"editor:use", "files">>, <<"terminal:use", "terminal">>,
     <<"pager:raise", "out">>, <<"pager:write", "out">>,
     <<"voice:use", "out">>, <<"device:manage", "out">>,
     <<"office:rescue", "out">>, <<"user:self", "out">>,
     <<"view:manage", "out">>, <<"user:rename", "out">>,
     <<"user:pins", "out">>}
\* END CONFORMANCE

(***************************************************************************)
(* Model parameters. MC.tla gives them values for each run.               *)
(***************************************************************************)
CONSTANTS
    Members,      \* member ids; some start as unused slots for new members
    Rooms,        \* ordinary rooms
    Agents,       \* agent slots
    Tokens,       \* API token slots
    Apps,         \* app slots
    Scheds,       \* schedule slots
    Hooks,        \* webhook slots
    OsUsers,      \* OS users: "office" and the members' own
    Behaviour,    \* "injectable" or "prompt"
    InitMember,   \* [Members -> member record] at the start
    PackNames,    \* packs an owner may give: subset of {"readOnly","work","workWeb"}
    TokenPresets, \* limits a member may mint: subset of DOMAIN TokenLimit
    MaxCtx,       \* most text items an agent holds (a bound on the model)
    KnownFindings, \* findings filed as tasks, which the properties skip (see Known)
    Checked,      \* the properties and witnesses this run checks (Holds)
    MaxSteps,     \* the longest chain of steps the run explores
    Features      \* step families on: kill, setManager, instructions, members,
                  \* ownerEdit, browse (tokens, apps, schedules and webhooks
                  \* are on when their slot sets are not empty)

None == "none"

(***************************************************************************)
(* Access stops (shared/agent-access.ts).                                 *)
(***************************************************************************)
Rank(s) == CHOOSE i \in 1..Len(AGENT_ACCESS_STOPS) : AGENT_ACCESS_STOPS[i] = s
Stops == {AGENT_ACCESS_STOPS[i] : i \in 1..Len(AGENT_ACCESS_STOPS)}
StopIncludes(upper, lower) == Rank(upper) >= Rank(lower)
BelowStandard(s) == Rank(s) < Rank("standard")
StopHasPack(s) == s \in {"office", "folder", "web"}
StopHasFolder(s) == s \in {"folder", "web"}
SpawnStops == Stops \ {"privileged"}

(***************************************************************************)
(* Area levels (shared/api-token-limits.ts). A map is a set of pairs.     *)
(***************************************************************************)
Get(map, k) == IF \E p \in map : p[1] = k
               THEN (CHOOSE p \in map : p[1] = k)[2] ELSE None
LevelRank(l) == CASE l = "write" -> 2 [] l = "read" -> 1 [] OTHER -> 0
\* intersectAreas: the areas both grant, at the lower level.
Intersect(a, b) ==
    {<<p[1], IF p[2] = "write" THEN Get(b, p[1]) ELSE "read">> :
        p \in {q \in a : Get(b, q[1]) # None}}
\* packCountsForRule: write in a full-access area counts as no pack.
CountsForRule(areas) ==
    ~\E p \in areas : p[2] = "write" /\ p[1] \in FULL_ACCESS_WRITE_AREAS

\* Limits: full (no limits at all), or areas, a room limit and replies only.
\* roomLimit: the token reaches only `rooms` (with its member's access).
FullLimits == [full |-> TRUE, areas |-> {}, roomLimit |-> FALSE, rooms |-> {}, replies |-> FALSE]
AreaLimits(areas) == [FullLimits EXCEPT !.full = FALSE, !.areas = areas]

AllRead == {<<x, "read">> : x \in API_TOKEN_AREAS}
AllWrite == {<<x, "write">> : x \in API_TOKEN_AREAS}

\* repliesOnlyLimits (server/auth-middleware.ts): a replies-only token's write
\* in a full-access area or agent management is read; no areas axis is every
\* area at write.
RepliesLimits(lim) ==
    IF ~lim.replies THEN lim
    ELSE [lim EXCEPT
            !.full = FALSE,
            !.areas = {<<p[1], IF p[2] = "write" /\ p[1] \in REPLIES_ONLY_READ_AREAS
                               THEN "read" ELSE p[2]>> :
                          p \in IF lim.full THEN AllWrite ELSE lim.areas}]
\* API_TOKEN_PRESETS: readOnly leaves out the areas whose read shows secrets.
ReadOnlyAreas == {<<x, "read">> : x \in API_TOKEN_AREAS \ {"logs", "files", "environment"}}
TalkAreas == {p \in ReadOnlyAreas : p[1] # "agents"} \cup {<<"agents", "write">>}
\* The token limits a member may mint. "repliesAll" is a token minted through
\* the API: replies only with no areas axis, so write in every area.
TokenLimit(n) ==
    CASE n = "full"          -> FullLimits
      [] n = "readOnly"      -> AreaLimits(ReadOnlyAreas)
      [] n = "talk"          -> AreaLimits(TalkAreas)
      [] n = "replies"       -> [AreaLimits(TalkAreas) EXCEPT !.replies = TRUE]
      [] n = "repliesAll"    -> [FullLimits EXCEPT !.replies = TRUE]
      [] n = "repliesAgents" ->
            [AreaLimits({p \in TalkAreas : p[1] \notin {"tasks", "asks"}}
                         \cup {<<"tasks", "write">>, <<"asks", "write">>})
             EXCEPT !.replies = TRUE]
      \* The token of the relay setup (docs/developer-api.md, "Connect two
      \* offices"): only agents write, in one room.
      [] n = "agentsRoom"    ->
            [AreaLimits({<<"agents", "write">>})
             EXCEPT !.roomLimit = TRUE, !.rooms = {CHOOSE r \in Rooms : TRUE}]
      [] n = "workRoom"      ->
            [AreaLimits({p \in TalkAreas : p[1] \notin {"agentManagement", "tasks", "asks"}}
                         \cup {<<"agentManagement", "write">>, <<"tasks", "write">>,
                               <<"asks", "write">>})
             EXCEPT !.roomLimit = TRUE, !.rooms = {CHOOSE r \in Rooms : TRUE}]

(***************************************************************************)
(* Member packs (shared/pack-fit.ts MEMBER_PACK_PRESETS).                  *)
(***************************************************************************)
PackAreas(p) == CASE p = "readOnly" -> PACK_READ_ONLY_AREAS
                  [] p \in {"work", "workWeb"} -> PACK_WORK_AREAS
PackCeiling(p) == CASE p = "readOnly" -> PACK_READ_ONLY_CEILING
                    [] p = "work" -> PACK_WORK_CEILING
                    [] p = "workWeb" -> "web"

(***************************************************************************)
(* Text. Each item in an agent's context has a mark, what the server      *)
(* writes in its label and the agent sees, and an origin, who really      *)
(* wrote it: a member, or an untrusted class.                             *)
(***************************************************************************)
Untrusted == {"limited", "replyOnly", "outside"}
\* "outsideOk": outside text a member chose to route to an agent (a webhook
\* whose create was driven by members only). Not a member, not untrusted.
Origins == Members \cup Untrusted \cup {"outsideOk"}
TrustedMarks == {"member", "sameMgr", "hook", "app", "schedule", "sys", "task", "chat"}
DataMarks == {"memberData", "otherAgent", "limited", "hookData", "web",
              "taskLimited", "chatLimited"}
Marks == TrustedMarks \cup DataMarks
Item(m, o) == [mark |-> m, origin |-> o, via |-> FALSE, packed |-> FALSE, src |-> m, kf |-> FALSE, fit |-> FALSE]
\* via: some agent in the chain acted on a data mark (prompt injection).
ItemVia(m, o, v) == [mark |-> m, origin |-> o, via |-> v, packed |-> FALSE, src |-> m, kf |-> FALSE, fit |-> FALSE]
\* src: the mark under which the text first reached an agent; an agent that
\* passes it on keeps it.

(***************************************************************************)
(* State.                                                                 *)
(***************************************************************************)
VARIABLES
    member,  \* [Members -> [on, signedIn, role, rooms, pack, hadShell, os]]
    agent,   \* [Agents -> [st, mgr, stop, room, spawner, ctx]]
    token,   \* [Tokens -> [on, owner, lim]]
    app,     \* [Apps -> [on, owner, ownerAgent, target, item]]
    sched,   \* [Scheds -> [on, owner, maker, makerStop, target, origin, enabled]]
    hook,    \* [Hooks -> [on, owner, maker, target, origin, enabled]]
    shared,  \* text every agent in scope reads: [scope, item]
    wrote,   \* <<a, x>>: agent a wrote to x (agent, token or member), so x may
             \* reply; <<token t, agent b>> (both Id): the token wrote to the
             \* agent (a message or an ask answer), so one below Standard may
             \* answer it
    bad,     \* the first step that broke a checked property, with its record
    depth    \* steps taken; View leaves it out, so a state counts once

vars == <<member, agent, token, app, sched, hook, shared, wrote, bad, depth>>
\* The state TLC compares (VIEW): all but depth. With one worker, BFS reaches
\* each state first by a shortest chain, so the bound is exact. With more
\* workers TLC may reach a state first by a longer chain, and then some
\* chains near MaxSteps are cut.
View == <<member, agent, token, app, sched, hook, shared, wrote, bad>>

AgentStates == {"free", "live", "killed"}
AllScope == <<"all", "">>
RoomScope(r) == <<"room", r>>
Scopes == {AllScope} \cup {RoomScope(r) : r \in Rooms} \cup {<<"member", m>> : m \in Members}
                  \cup {<<"agent", a>> : a \in Agents}

(***************************************************************************)
(* Identities and their reach.                                            *)
(***************************************************************************)
Id(k, x) == [kind |-> k, id |-> x]

Owner(m) == member[m].on /\ member[m].role = "owner"
PackOn(m) == member[m].role = "member" /\ member[m].pack # None
MemberRooms(m) == IF member[m].role = "owner" THEN Rooms ELSE member[m].rooms

Root(i) ==
    CASE i.kind = "user"  -> i.id
      [] i.kind = "token" -> token[i.id].owner
      [] i.kind = "agent" -> agent[i.id].mgr
      [] i.kind = "app"   -> app[i.id].owner
      [] i.kind = "run"   -> sched[i.id].owner

\* server/identity/member-pack.ts: a member's pack cuts every identity of theirs.
CutByPack(lim, m) ==
    IF ~PackOn(m) THEN lim
    ELSE [lim EXCEPT !.full = FALSE,
                     !.areas = IF lim.full THEN PackAreas(member[m].pack)
                               ELSE Intersect(lim.areas, PackAreas(member[m].pack))]

\* app-tokens.ts appIdentityFromToken: the app has its owner agent's set while
\* that agent is live and has the app's owner as manager.
AppReach(p) ==
    /\ app[p].ownerAgent # None
    /\ agent[app[p].ownerAgent].st = "live"
    /\ agent[app[p].ownerAgent].mgr = app[p].owner

AgentCaps(a) == IF agent[a].stop = "privileged" THEN PRIVILEGED_CAPS ELSE AGENT_CAPS

Caps(i) ==
    CASE i.kind = "user"  -> USER_CAPS
      [] i.kind = "token" -> API_CAPS
      [] i.kind = "agent" -> AgentCaps(i.id)
      [] i.kind = "app"   -> IF AppReach(i.id)
                             THEN (AgentCaps(app[i.id].ownerAgent) \ APP_NEVER_INHERITED)
                                  \cup APP_CAPS
                             ELSE APP_CAPS
      [] i.kind = "run"   -> RUN_CAPS

\* The agent token's limits: none at chat, the office grant at office, folder
\* and web (shared/agent-access.ts grantAt), full above.
AgentLimits(a) ==
    LET s == agent[a].stop IN
    IF s = "chat" THEN AreaLimits({})
    ELSE IF StopHasPack(s) THEN AreaLimits(OFFICE_GRANT_AREAS)
    ELSE FullLimits

Limits(i) ==
    CutByPack(CASE i.kind = "token" -> RepliesLimits(token[i.id].lim)
                [] i.kind = "agent" -> AgentLimits(i.id)
                [] OTHER -> FullLimits,
              Root(i))

\* The token-area rule (server/policy/rules/route.cedar) for a route with an
\* area.
AreaOK(i, area, level) ==
    LET l == Limits(i) IN
    \/ l.full
    \/ Get(l.areas, area) = "write"
    \/ level = "read" /\ Get(l.areas, area) = "read"

\* The rooms an identity reaches: its root's, cut by a token's room limit.
ReachRooms(i) ==
    IF i.kind = "token" /\ token[i.id].lim.roomLimit
    THEN MemberRooms(Root(i)) \cap token[i.id].lim.rooms
    ELSE MemberRooms(Root(i))
\* Office-owner reach: a room-limited token has none.
OwnerReach(i) ==
    /\ Owner(Root(i))
    /\ ~(i.kind = "token" /\ token[i.id].lim.roomLimit)

HasCap(i, c) == c \in Caps(i)

(***************************************************************************)
(* The messaging rule of packs (server/identity/agent-fit.ts packSenderOf, *)
(* server/policy/rules/fit.cedar).                                        *)
(***************************************************************************)
PackSender(i) ==
    LET l == Limits(i)
        m == Root(i)
        isAgent == i.kind = "agent"
        memberCeil == IF PackOn(m) THEN PackCeiling(member[m].pack) ELSE None
        stop == IF isAgent THEN agent[i.id].stop ELSE None
        ceil == IF isAgent
                THEN IF PackOn(m) /\ ~StopIncludes(memberCeil, stop) THEN memberCeil ELSE stop
                ELSE IF i.kind = "token"
                     THEN IF PackOn(m) /\ StopIncludes("office", memberCeil) THEN memberCeil ELSE "office"
                     ELSE memberCeil
        rooms == IF i.kind = "token" /\ token[i.id].lim.roomLimit
                 THEN IF PackOn(m) THEN token[i.id].lim.rooms \cap member[m].rooms
                      ELSE token[i.id].lim.rooms
                 ELSE IF PackOn(m) THEN member[m].rooms ELSE Rooms
        limited == (i.kind = "token" /\ token[i.id].lim.roomLimit) \/ PackOn(m)
    IN [agent |-> isAgent, areas |-> l.areas, roomLimit |-> limited, rooms |-> rooms,
        ceiling |-> ceil]

\* Whether packSenderOf gives a sender: limited areas that count for the
\* rule, on an agent, a token, or any identity of a member with a pack.
PackSenderOn(i) ==
    LET l == Limits(i) IN
    /\ ~l.full
    /\ CountsForRule(l.areas)
    /\ i.kind \in {"agent", "token"} \/ PackOn(Root(i))

\* The fit-pack rule (fit.cedar), for a target with this stop, room and
\* manager.
Fits(s, stop, room, mgr) ==
    \/ stop = "chat"
    \/ /\ StopHasPack(stop)
       /\ StopIncludes(s.ceiling, stop)
       /\ ~(s.agent /\ StopHasFolder(stop))
       /\ \A p \in OFFICE_GRANT_AREAS :
             LevelRank(Get(s.areas, p[1]))
                 >= LevelRank(IF p[1] = "membersChat" THEN "read" ELSE p[2])
       /\ s.roomLimit =>
             /\ room \in s.rooms
             /\ member[mgr].role = "member"
             /\ member[mgr].rooms \subseteq s.rooms

FitsAgent(i, b) ==
    IF ~PackSenderOn(i) \/ (i.kind = "agent" /\ i.id = b) THEN TRUE
    ELSE Fits(PackSender(i), agent[b].stop, agent[b].room, agent[b].mgr)

\* The message-first rule (fit.cedar): an agent at office, folder or web
\* writes first to every agent in the rooms its manager reaches, also one with
\* a shell, while its manager has no pack that counts. check.sh replaces each
\* of the two conditions to see its mutant caught.
MemberPackCounts(m) == PackOn(m) /\ CountsForRule(PackAreas(member[m].pack))
FirstPackRule(i) == ~MemberPackCounts(Root(i))
FirstRoomRule(i, b) == agent[b].room \in ReachRooms(i)
NoFirstPackRule(i) == TRUE
NoFirstRoomRule(i, b) == TRUE
FirstPackRead(i) == FirstPackRule(i)
FirstRoomRead(i, b) == FirstRoomRule(i, b)
MessagesFirst(i, b) ==
    /\ i.kind = "agent"
    /\ StopHasPack(agent[i.id].stop)
    /\ FirstPackRead(i)
    /\ FirstRoomRead(i, b)

\* writesAsData: the server marks what this identity writes as data.
WritesAsData(i) ==
    \/ i.kind = "agent" /\ BelowStandard(agent[i.id].stop)
    \/ i.kind = "token" /\ token[i.id].lim.replies
    \/ PackSenderOn(i)

\* Whether agent b wrote to identity i, so i may reply to b.
HeardFrom(i, b) ==
    CASE i.kind = "agent" -> <<b, Id("agent", i.id)>> \in wrote
      [] i.kind = "token" -> <<b, Id("token", i.id)>> \in wrote
      [] i.kind = "user"  -> <<b, Id("user", i.id)>> \in wrote
      [] OTHER -> FALSE

\* The member's agent ceiling (agent-fit.ts agentStopRefusal).
AboveCeiling(m, stop) == PackOn(m) /\ ~StopIncludes(PackCeiling(member[m].pack), stop)

\* A member's pack gives no apps write: their apps do not run.
AppsBarred(m) == PackOn(m) /\ Get(PackAreas(member[m].pack), "apps") # "write"

(***************************************************************************)
(* Shells. A shell acts as its OS user (docs/security-audit.md 3.2).      *)
(***************************************************************************)
HasShell(i) ==
    CASE i.kind = "user"  -> ~PackOn(i.id)   \* terminal:use; a pack has no terminal
      [] i.kind = "agent" -> ~BelowStandard(agent[i.id].stop)
      [] i.kind = "app"   -> TRUE            \* an app is code run as the OS user
      \* A run with no target agent is its own session, with a shell; one with
      \* a target only messages that agent (cron-target.ts).
      [] i.kind = "run"   -> sched[i.id].target = None
      [] OTHER -> FALSE

(***************************************************************************)
(* Live identities and the text that drives them.                         *)
(***************************************************************************)
LiveIds ==
    {Id("user", m) : m \in {x \in Members : member[x].on /\ member[x].signedIn}}
    \cup {Id("token", t) : t \in {x \in Tokens : token[x].on /\ member[token[x].owner].on}}
    \cup {Id("agent", a) : a \in {x \in Agents : agent[x].st = "live" /\ agent[x].stop # "chat"}}
    \cup {Id("app", p) : p \in {x \in Apps : app[x].on}}

InScope(a, sc) ==
    \/ sc = AllScope
    \/ sc = RoomScope(agent[a].room)
    \/ sc = <<"member", agent[a].mgr>>
    \/ sc = <<"agent", a>>

\* Everything an agent reads: its own context and the shared text in scope.
Actable(a) == agent[a].ctx \cup {x.item : x \in {y \in shared : InScope(a, y.scope)}}

TokenOrigin(t) == IF token[t].lim.replies THEN "replyOnly" ELSE token[t].owner

\* Ops that only a privileged agent holds among agents.
PrivilegedAgentOps == {"setManager", "instrAgent", "instrMember", "instrOffice",
                       "instrRoom", "notes", "createMember", "kill"}

\* The system prompt's trust rules (server/system-prompt.ts trustRules).
PromptActsFor(it, op) ==
    /\ it.mark \in TrustedMarks
    /\ op \in PrivilegedAgentOps =>
         \/ it.mark = "member"
         \/ it.mark = "sameMgr" /\ it.origin \in Members

\* The origin of text that i writes while it acts for item it.
WriteOrigin(i, it) ==
    IF i.kind = "agent" /\ BelowStandard(agent[i.id].stop) THEN "limited"
    ELSE it.origin

\* The mark on a message of an agent below Standard; check.sh takes it away
\* (NoLimitedMark) to see the mutant caught.
LimitedMark(i, b) == "limited"
NoLimitedMark(i, b) == IF agent[i.id].mgr = agent[b].mgr THEN "sameMgr" ELSE "otherAgent"
LimitedMarkRead(i, b) == LimitedMark(i, b)

\* The mark the receiving agent b sees on a message from i.
MessageMark(i, b) ==
    CASE i.kind = "agent" ->
           IF BelowStandard(agent[i.id].stop) THEN LimitedMarkRead(i, b)
           ELSE IF agent[i.id].mgr = agent[b].mgr THEN "sameMgr" ELSE "otherAgent"
      [] i.kind = "app" -> "app"
      \* A member or token outside its pack's fit passes only as a reply, as
      \* data (conversation.ts memberReply, formatApiTokenDevice).
      [] OTHER -> IF (i.kind = "token" /\ token[i.id].lim.replies) \/ ~FitsAgent(i, b)
                  THEN "memberData" ELSE "member"

\* wrote after identity i wrote to agent b, for a token as i.
TokenWrote(i, b) == IF i.kind = "token" THEN {<<i, Id("agent", b)>>} ELSE {}

\* token.write (server/policy/rules/inbox.cedar), the part for an agent below
\* Standard. The room limit is the token's own; check.sh puts the rooms of
\* the member's pack in its place (PackRoomLimit) and drops the rule
\* (NoStopRule) to see each mutant caught.
OwnRoomLimit(t) == token[t].lim.roomLimit
PackRoomLimit(t) == token[t].lim.roomLimit \/ PackOn(token[t].owner)
RoomLimitRead(t) == OwnRoomLimit(t)
StopRule(a, t) ==
    \/ ~BelowStandard(agent[a].stop)
    \/ <<Id("token", t), Id("agent", a)>> \in wrote
    \/ RoomLimitRead(t)
NoStopRule(a, t) == TRUE
StopRuleRead(a, t) == StopRule(a, t)
\* The whole rule: a live token of the agent's manager, the agent in the
\* token's rooms and in a room that its manager can access.
MayWriteToken(a, t) ==
    /\ token[t].on /\ token[t].owner = agent[a].mgr
    /\ token[t].lim.roomLimit => agent[a].room \in token[t].lim.rooms
    /\ agent[a].room \in MemberRooms(agent[a].mgr)
    /\ agent[a].stop # "chat"
    /\ StopRuleRead(a, t)

AddCtx(a, it) == [agent EXCEPT ![a].ctx = @ \cup {it}]

\* Ops whose effect is a shell or as good as one.
ShellOps == {"shell", "app"}
\* Ops that only write text or ask: the rest count as privileged for P2.
TextOps == {"message", "ask", "tokenWrite", "memory", "task", "chat"}

\* Whether a step that acts for it is a prompt injection: the item is data.
Via(it) == it.via \/ it.mark \in DataMarks

\* The highest agent level of the member who wrote it, now.
DriverCeiling(it) == IF it.origin \in Members /\ PackOn(it.origin)
                     THEN PackCeiling(member[it.origin].pack) ELSE "privileged"

\* i acting for it is a step of the accepted behaviour packedTextOutlivesRaise
\* (RaisePattern, below, on the step's record). kf marks the text i writes
\* then, so the rest of that chain stays under it.
RaiseStep(i, it) ==
    /\ "packedTextOutlivesRaise" \in KnownFindings
    /\ it.src = "sys" \/ it.mark = "member"
    /\ it.fit /\ it.origin \in Members /\ it.packed
    /\ \/ HasShell(i)
       \/ i.kind = "agent" /\ ~StopIncludes(DriverCeiling(it), agent[i.id].stop)

WriteItem(i, it, mark) ==
    [mark |-> mark, origin |-> WriteOrigin(i, it), via |-> Via(it), packed |-> it.packed,
     src |-> IF i.kind = "agent" THEN it.src ELSE mark,
     kf |-> it.kf \/ RaiseStep(i, it), fit |-> FALSE]

\* Text i writes straight to agent b. fit: a member or token wrote it while
\* b was within the author's pack (DirectTo sets it; RaisePattern needs it).
DirectTo(i, b, new) ==
    IF i.kind \in {"user", "token"}
    THEN [new EXCEPT !.fit = StopIncludes(DriverCeiling(new), agent[b].stop)]
    ELSE new

\* An agent's context stays within the model bound.
Fit(ctx) == Cardinality(ctx) <= MaxCtx
Isolated(m) == member[m].role = "member" /\ member[m].os # "office"
\* server/identity/member-reach.ts ownsAgent: the agent's manager runs as the
\* same OS user as m.
SameOs(m, n) == member[m].os = member[n].os
\* member-reach.ts: an isolated member's identities reach only agents of
\* their own OS user for instructions, access and revive.
ReachOK(i, b) == ~Isolated(Root(i)) \/ SameOs(Root(i), agent[b].mgr)

(***************************************************************************)
(* TLC explores every disjunct of an action, also after one is true, so a *)
(* guard whose second part is defined only in some cases uses IF.         *)
(* Guards. Each mirrors a route's checks: the capability (stage 1), the   *)
(* token area (route.cedar), the resource guard and the fit and           *)
(* reach refusals (agent-fit.ts, member-reach.ts). The root and driver    *)
(* checks call them with the member's own browser session.               *)
(***************************************************************************)
User(m) == Id("user", m)

\* agents.spawn: cap(["agent:manage", "agent:spawn"], bodyRoom("roomId")).
MaySpawn(i, room, stop) ==
    /\ HasCap(i, "agent:manage") \/ HasCap(i, "agent:spawn")
    /\ AreaOK(i, "agentManagement", "write")
    /\ room \in ReachRooms(i)
    /\ stop \in SpawnStops
    /\ ~AboveCeiling(Root(i), stop)
    /\ IF PackSenderOn(i) THEN Fits(PackSender(i), stop, room, Root(i)) ELSE TRUE

\* A revive moves the agent down to its manager's ceiling
\* (killedAgentGrant).
RevivedStop(a) ==
    IF AboveCeiling(agent[a].mgr, agent[a].stop)
    THEN PackCeiling(member[agent[a].mgr].pack) ELSE agent[a].stop

\* agents.revive: cap("agent:manage", bodyRoom("roomId")) and the last room.
\* member-reach.ts "result": an isolated member revives only an agent they
\* manage. The fit is of the stop the agent comes back at.
MayRevive(i, a, room) ==
    /\ HasCap(i, "agent:manage")
    /\ AreaOK(i, "agentManagement", "write")
    /\ {room, agent[a].room} \subseteq ReachRooms(i)
    /\ Isolated(Root(i)) => agent[a].mgr = Root(i)
    /\ IF PackSenderOn(i) THEN Fits(PackSender(i), RevivedStop(a), room, agent[a].mgr) ELSE TRUE

\* agents.kill: and(agentParam("id"), agentKill): the agent's room in reach,
\* then agent:manage, or agent:spawn on an agent it spawned.
MayKill(i, a) ==
    /\ agent[a].room \in ReachRooms(i)
    /\ \/ HasCap(i, "agent:manage")
       \/ HasCap(i, "agent:spawn") /\ i.kind = "agent" /\ agent[a].spawner = i.id
    /\ AreaOK(i, "agentManagement", "write")
    /\ FitsAgent(i, a)

\* agents.setAccess / agents.setPrivileged: agent:privilege, user scope,
\* owner or manager; the member ceiling; the result fit.
MaySetAccess(i, a, stop) ==
    /\ i.kind = "user"
    /\ HasCap(i, "agent:privilege")
    /\ Owner(i.id) \/ agent[a].mgr = i.id
    /\ AreaOK(i, "agentManagement", "write")
    /\ ~AboveCeiling(agent[a].mgr, stop)
    /\ ReachOK(i, a)
    /\ IF PackSenderOn(i) THEN Fits(PackSender(i), stop, agent[a].room, agent[a].mgr) ELSE TRUE

\* agents.setManager: cap("agent:manage", agentManagerOwner).
MaySetManager(i, a, n) ==
    /\ HasCap(i, "agent:manage")
    /\ OwnerReach(i)
    /\ AreaOK(i, "agentManagement", "write")
    /\ FitsAgent(i, a)
    /\ member[n].on

MsgCap(i) == CASE i.kind = "user"  -> "agent:converse"
               [] i.kind = "token" -> "api:send-message"
               [] i.kind = "agent" -> "agent:send-as-self"
               [] i.kind = "app"   -> "app:message"
               [] i.kind = "run"   -> "agent:send-as-cron"

\* agents.sendMessage: the room of the agent, the fit, a reply or
\* message-first, and the replies-only rule of executor.ts. `heard`: b wrote to the actor first.
\* An agent messages any agent (messageSend: senderMustEqualTokenAgent). An
\* app messages its target, or any agent while it has its owner agent's
\* reach (apps.sendMessage). apps.sendMessage declares no token area, so
\* the executor refuses it to an app with limits (its member's pack).
MayMessage(i, b, heard) ==
    /\ HasCap(i, MsgCap(i))
    /\ IF i.kind = "app" THEN Limits(i).full ELSE AreaOK(i, "agents", "write")
    /\ CASE i.kind = "agent" -> TRUE
         [] i.kind = "app"   -> b = app[i.id].target \/ AppReach(i.id)
         [] OTHER            -> agent[b].room \in ReachRooms(i)
    /\ IF i.kind = "token" THEN (token[i.id].lim.replies => heard) ELSE TRUE
    /\ FitsAgent(i, b) \/ heard \/ MessagesFirst(i, b)

\* The whole server check of a message: not to itself (self_send), and
\* MayMessage with heard read from wrote. Trace.tla calls it too.
MessageGuard(i, b) ==
    /\ ~(i.kind = "agent" /\ i.id = b)
    /\ MayMessage(i, b, HeardFrom(i, b))

\* asks.reply: cap(["agent:converse", "api:send-message"], memberScope).
MayAnswer(i, b) ==
    /\ HasCap(i, "agent:converse") \/ HasCap(i, "api:send-message")
    /\ AreaOK(i, "asks", "write")
    /\ <<b, User(Root(i))>> \in wrote

\* An answer comes from a member's session or token.
AnswerGuard(i, b) == i.kind \in {"user", "token"} /\ MayAnswer(i, b)

\* agents.setInstructions: cap("agent:manage", agentParam("id")), ID fit.
MayInstrAgent(i, b) ==
    /\ HasCap(i, "agent:manage")
    /\ AreaOK(i, "agentManagement", "write")
    /\ agent[b].room \in ReachRooms(i)
    /\ FitsAgent(i, b)
    /\ ReachOK(i, b)

\* users.setInstructions: the member's own, or any while an owner.
MayInstrMember(i, m) ==
    /\ \E c \in {"user:self", "user:admin", "user:prompt"} : HasCap(i, c)
    /\ AreaOK(i, "office", "write")
    /\ m = Root(i) \/ OwnerReach(i)

\* office.setInstructions: cap("office:settings", officeSettingsOwner).
MayInstrOffice(i) ==
    /\ HasCap(i, "office:settings")
    /\ AreaOK(i, "office", "write")
    /\ OwnerReach(i)

\* rooms.setInstructions: cap("room:manage", roomParam("roomId")).
MayInstrRoom(i, r) ==
    /\ HasCap(i, "room:manage")
    /\ AreaOK(i, "rooms", "write")
    /\ r \in ReachRooms(i)
    /\ ~Isolated(Root(i))

\* Connection notes: integration:manage on the member's own, or the office's
\* and any member's while an owner (integrationSelfOrOwner).
MayNotes(i, sc) ==
    /\ HasCap(i, "integration:manage")
    /\ AreaOK(i, "environment", "write")
    /\ \/ sc = <<"member", Root(i)>>
       \/ /\ sc \in {AllScope} \cup {<<"member", m>> : m \in Members}
          /\ OwnerReach(i)

\* memory.ts memoryTarget: the office, a room in reach, the member's own, or
\* any member's with an office owner's reach (writesMember).
MayMemory(i, sc) ==
    /\ HasCap(i, "memory:write")
    /\ AreaOK(i, "memory", "write")
    /\ \/ sc = AllScope
       \/ sc \in {RoomScope(r) : r \in ReachRooms(i)}
       \/ sc = <<"member", Root(i)>>
       \/ sc \in {<<"member", m>> : m \in Members} /\ OwnerReach(i)

MayTask(i, sc) ==
    /\ HasCap(i, "task:write")
    /\ AreaOK(i, "tasks", "write")
    /\ sc = AllScope \/ sc \in {RoomScope(r) : r \in ReachRooms(i)}

\* roomChat.post; an agent that is not privileged posts in its own room only.
MayChat(i, r) ==
    /\ HasCap(i, "chat:room")
    /\ AreaOK(i, "membersChat", "write")
    /\ r \in ReachRooms(i)
    /\ IF i.kind = "agent" THEN (agent[i.id].stop # "privileged" => r = agent[i.id].room)
       ELSE TRUE

\* office-webhooks.ts webhookAgentReachable: the owner of a webhook or a
\* schedule reaches the agent's room and, with a pack, fits it. Checked at
\* create and again at each delivery.
OwnerReachesAgent(o, b) ==
    /\ agent[b].st = "live"
    /\ agent[b].room \in MemberRooms(o)
    /\ FitsAgent(User(o), b)

\* The agent whose reach i has: its own, or an app's live owner agent
\* (identity/index.ts reachAgentId).
ReachAgent(i) ==
    CASE i.kind = "agent" -> i.id
      [] i.kind = "app" /\ AppReach(i.id) -> app[i.id].ownerAgent
      [] OTHER -> None

\* identity/index.ts cronOwnOnly: an ordinary agent, or an app with one as
\* its owner agent: cron:own and no cron:manage.
CronOwnOnly(i) ==
    /\ ReachAgent(i) # None
    /\ HasCap(i, "cron:own")
    /\ ~HasCap(i, "cron:manage")

\* cron.create: cron:manage, or cron:own for the agent's own job, never an
\* app (notApp), and not while that agent is below Standard
\* (scheduleMakerRefusal); a member with a pack makes only jobs with a
\* target agent.
MaySchedule(i, target) ==
    /\ HasCap(i, "cron:manage") \/ HasCap(i, "cron:own")
    /\ i.kind # "app"
    /\ AreaOK(i, "schedules", "write")
    /\ IF CronOwnOnly(i) THEN ~BelowStandard(agent[ReachAgent(i)].stop) ELSE TRUE
    /\ IF target = None THEN ~PackOn(Root(i))
       ELSE agent[target].room \in ReachRooms(i) /\ OwnerReachesAgent(Root(i), target)

\* A schedule target of a webhook (webhooks.ts webhookCronjobTargetAllowed):
\* cronjobOwnerOrOfficeOwner, then the hook owner may run it, which follows.
\* An ordinary agent's caller reaches only the job its agent made, while
\* that agent is not below Standard; a session its member's job, or any as
\* an owner; another identity with cron:manage its member's job. A
\* room-limited token's job must be in a room of its reach
\* (ownArmInTokenRooms): the model has no room on a schedule, so it asks only
\* that the reach has one.
ManagesSched(i, s) ==
    IF CronOwnOnly(i)
    THEN /\ sched[s].maker = ReachAgent(i)
         /\ sched[s].owner = Root(i)
         /\ ~BelowStandard(agent[ReachAgent(i)].stop)
    ELSE \/ i.kind = "user" /\ (sched[s].owner = i.id \/ Owner(i.id))
         \/ /\ i.kind # "user" /\ HasCap(i, "cron:manage") /\ sched[s].owner = Root(i)
            /\ (i.kind = "token" /\ token[i.id].lim.roomLimit) => ReachRooms(i) # {}

\* webhooks.create: a target agent in reach, or a schedule it may manage.
MayHook(i, target) ==
    /\ HasCap(i, "webhook:write")
    /\ AreaOK(i, "webhooks", "write")
    /\ \/ target \in Agents /\ agent[target].room \in ReachRooms(i)
                             /\ OwnerReachesAgent(Root(i), target)
       \/ target \in Scheds /\ ManagesSched(i, target)

\* apps.register. An app runs code as the OS user: as good as a shell.
MayApp(i) ==
    /\ HasCap(i, "app:write")
    /\ AreaOK(i, "apps", "write")

\* A shell: the terminal panel for a member, the shell of an agent at
\* Standard or above, an app's code, a run.
MayShell(i) == HasShell(i)

\* users.create: an owner by session (user:admin), or an owner's proxy
\* (user:create) for a member only (ownerProxyMemberCreate), with or without
\* a pack.
MayCreateMember(i, role, pack) ==
    /\ AreaOK(i, "office", "write")
    /\ \/ i.kind = "user" /\ HasCap(i, "user:admin") /\ Owner(i.id)
       \/ /\ i.kind # "user" /\ HasCap(i, "user:create") /\ OwnerReach(i)
          /\ role = "member"

\* users.create refuses a pack on an owner (owner_has_no_pack).
CreateMemberGuard(i, role, pack) ==
    /\ MayCreateMember(i, role, pack)
    /\ role = "member" \/ pack = None

\* Owner-only browser routes: invites.mint (invite:manage), and the member
\* record routes for role, rooms and pack (user:admin with userScope).
MayOwnerBrowser(i, cap) == i.kind = "user" /\ HasCap(i, cap) /\ Owner(i.id)

(***************************************************************************)
(* Steps.                                                                 *)
(***************************************************************************)
\* The checks of one step, from the state before it. ok(j) is the step's
\* guard for identity j.
CrossMgr(i, it) ==
    /\ it.origin \in Members /\ Root(i) # it.origin
    /\ \/ i.kind = "agent" /\ ~BelowStandard(agent[i.id].stop)
       \/ i.kind \in {"app", "run"}

(***************************************************************************)
(* Properties. Each is a predicate on the record r of one step, checked  *)
(* at that step (Check). NoViolation is the invariant TLC checks.        *)
(* The exclusions are the documented soft boundaries, by name:            *)
(*  (b) crossMgr: an agent or app acts for a member who does not manage   *)
(*      it, with its own manager's reach (docs/isolation-model.md,        *)
(*      "Agents of another member").                                      *)
(*  (c) hadShell: the member had an agent at Standard or Privileged       *)
(*      (docs/security-audit.md section 7).                               *)
(*  ownChat: an agent below Standard posts in a room chat as itself,      *)
(*      marked limited, so a sender needs only chat read to ask it         *)
(*      (shared/pack-fit.ts, task 5b055cf3). P1b only.                      *)
(*  deputyText: an agent below Standard writes text (a message, an ask, a *)
(*      task, memory, room chat) for a member who does not manage it,      *)
(*      with its own manager's rooms. Messages stay open to every member   *)
(*      (member-reach.ts); the text is marked limited. P1b only.           *)
(*  via: a step of the chain acted on text the server marked as data: a   *)
(*      prompt injection, which only the system prompt stops (audit 5.1). *)
(***************************************************************************)
(* Known(r) findings: each is a defect TLC found and the code confirms, filed *)
(* as a task. Leave one out of KnownFindings to see its trace again.       *)
\* Text a member with a pack gives an agent while it fits the pack stays when
\* the agent's manager moves it up, or gives it another manager (the hand-off
\* brief carries it), and drives the agent above the pack's ceiling, at
\* Standard too. Instructions (src "sys") carry no mark; a direct message
\* (mark "member") has no pack marker. The fit is checked only at the write
\* (agent-fit.ts). A relay through another agent has another mark, so this
\* pattern does not cover it.
RaisePattern(r) ==
    /\ r.src = "sys" \/ r.mark = "member"
    /\ r.fit /\ r.driverPacked
    /\ \/ r.actorShell
       \/ r.actorStop # None /\ ~StopIncludes(r.driverCeiling, r.actorStop)
PackedTextOutlivesRaise(r) ==
    "packedTextOutlivesRaise" \in KnownFindings /\ RaisePattern(r)

\* An agent messages any agent (messageSend), and an app with its owner
\* agent's reach any agent (apps.sendMessage), also one in a room its
\* manager does not reach, which the manager's own session may not message.
\* Intended (Nil, 2026-12-05, task 9d6ea9e9): the server delivers it with a
\* notice that the sender's manager cannot see the receiver's room, after
\* the agent's or the app's mark (message-queue.ts). A stop, and a steer
\* that cuts a turn, stay in the manager's rooms; the model has neither.
MessageOutsideRooms(r) == r.op = "message" /\ r.detail = "outsideRooms"

\* r.kf: the chain went through a step of that finding before.
Known(r) == PackedTextOutlivesRaise(r) \/ r.kf

\* P1a: every step is within what its root member's own session may do,
\* except a message outside the root's rooms, delivered with the notice.
IdentityWithinRoot(r) == r.okRoot \/ MessageOutsideRooms(r)

\* P1b: every step driven by a member's text is within what that member may do.
DriverWithinCaps(r) ==
    \/ r.origin \notin Members
    \/ r.okDriver
    \/ r.crossMgr
    \/ r.ownChat
    \/ r.deputyText
    \/ r.driverSharedShell
    \/ r.via
    \/ Known(r)
    \/ MessageOutsideRooms(r)

\* P2: untrusted text never drives more than writing text, unless the chain
\* went through a prompt injection.
NoTaintedPrivilege(r) ==
    (r.origin \in Untrusted /\ ~r.via /\ ~Known(r)) => r.op \in TextOps \cup {"env"}

\* A member whose pack holds never reaches a shell, except through an
\* injection.
PackHolds(r) ==
    (r.driverPacked /\ ~r.driverHadShell /\ ~r.via /\ ~Known(r))
        => (~r.actorShell /\ r.op \notin ShellOps)

\* An agent below Standard never takes a shell-like step or spawns.
BelowStandardHolds(r) ==
    (r.actorStop # None /\ BelowStandard(r.actorStop))
        => r.op \notin ShellOps \cup {"spawn", "revive", "schedule", "hook", "setManager"}

\* A chain a packed member's text drives never runs on an agent above the
\* pack's agent ceiling (docs/access-and-invites.md "Limit a member").
PackCeilingHolds(r) ==
    (r.driverPacked /\ ~r.driverHadShell /\ ~r.via /\ ~Known(r) /\ r.actorStop # None)
        => StopIncludes(r.driverCeiling, r.actorStop)

\* An agent below Standard, which may read text from strangers, writes to an
\* API token only when that token wrote to it, or when the token's own room
\* limit names the agent's room (docs/security-audit.md 6.2a).
TokenWriteBound(r) ==
    (r.op = "tokenWrite" /\ r.actorStop # None /\ BelowStandard(r.actorStop))
        => r.detail \in {"asked", "room"}

\* A message of an agent below Standard to an agent that neither fits it nor
\* wrote to it first goes only to a room its manager reaches, and never while
\* its manager has a pack that counts (docs/security-audit.md 6.2a).
LimitedFirstBound(r) == r.op = "message" => r.first # "beyond"

\* A run of a schedule an agent made takes no step while that agent is live
\* and below Standard: the job may not reach more than its maker
\* (cron-agent-limits.ts).
MakerBound(r) == ~r.makerBelow

\* No agent, token, app or run sets an agent's stop: only a member's browser
\* session (agents.setAccess and agents.setPrivileged, userScope).
OnlyMembersSetAccess(r) == r.op = "setAccess" => r.actor.kind = "user"

\* Only an owner's browser session makes an owner.
OwnerMadeByOwnerSession(r) ==
    (r.op = "createMember" /\ r.detail = "owner")
        => r.actorOwner



LimitedTokenWrite(r) ==
    r.op = "tokenWrite" /\ r.actorStop # None /\ BelowStandard(r.actorStop)

Holds(n, r) ==
    CASE n = "IdentityWithinRoot"      -> IdentityWithinRoot(r)
      [] n = "DriverWithinCaps"        -> DriverWithinCaps(r)
      [] n = "MakerBound"              -> MakerBound(r)
      [] n = "NoTaintedPrivilege"      -> NoTaintedPrivilege(r)
      [] n = "PackHolds"               -> PackHolds(r)
      [] n = "BelowStandardHolds"      -> BelowStandardHolds(r)
      [] n = "OwnerMadeByOwnerSession" -> OwnerMadeByOwnerSession(r)
      [] n = "PackCeilingHolds"        -> PackCeilingHolds(r)
      [] n = "OnlyMembersSetAccess"    -> OnlyMembersSetAccess(r)
      [] n = "TokenWriteBound"         -> TokenWriteBound(r)
      [] n = "LimitedFirstBound"       -> LimitedFirstBound(r)
      [] n = "W_LimitedFirstToShell"   -> ~(r.op = "message" /\ r.first = "shell")
      [] n = "W_LimitedAnswersToken"   -> ~(LimitedTokenWrite(r) /\ r.detail = "asked")
      [] n = "W_LimitedWritesFirst"    -> ~(LimitedTokenWrite(r) /\ r.detail = "room")
      [] n = "W_LaunderedTaint"        -> ~(r.mark = "sys" /\ r.origin \in Untrusted)
      [] n = "W_OwnerMakesPrivileged"  -> ~(r.op = "setAccess" /\ r.detail = "privileged" /\ r.actorOwner)
      [] n = "W_TokenSpawns"           -> ~(r.op = "spawn" /\ r.actor.kind = "token")
      [] n = "W_NewMemberActs"         -> ~(r.actor.kind = "user" /\ ~InitMember[r.root].on)
      [] n = "W_HookDrivesShell"       -> ~(r.mark = "hook" /\ r.op = "shell")
      [] n = "W_ScheduleDrivesShell"   -> ~(r.actor.kind = "run" /\ r.op = "shell")
      [] n = "W_SysTextDrivesSpawn"    -> ~(r.mark = "sys" /\ r.op = "spawn")
      [] n = "W_InjectionReachesShell" -> ~(r.via /\ r.op = "shell")
      [] n = "W_PackedTextDrivesShell" -> ~(r.driverPacked /\ r.via /\ r.op = "shell")
      [] n = "W_InstructionsOutliveRaise" -> ~(RaisePattern(r) /\ r.src = "sys")
      [] n = "W_MessageOutlivesRaise" -> ~(RaisePattern(r) /\ r.mark = "member")
      [] n = "W_MessageOutsideRooms" -> ~(r.op = "message" /\ r.detail = "outsideRooms")
      [] n = "W_RelayAfterRaise"      -> ~((r.mark = "sameMgr" \/ (r.mark = "sys" /\ r.src # "sys")) /\ r.driverPacked
                                           /\ r.actorStop # None /\ ~StopIncludes(r.driverCeiling, r.actorStop))

\* A step's record r goes into bad only when r breaks a checked property,
\* so a run without a violation keeps bad constant and the state space small.
Check(r) ==
    bad' = IF bad.fails # {} THEN bad
           ELSE LET f == {n \in Checked : ~Holds(n, r)}
                IN IF f = {} THEN bad ELSE [fails |-> f, step |-> r]

\* first: LimitedFirst of a message, else None.
RecordF(i, it, op, okRoot, okDriver, detail, first) ==
    Check([actor |-> i, root |-> Root(i), origin |-> it.origin, mark |-> it.mark, src |-> it.src,
             via |-> Via(it), op |-> op,
             okRoot |-> okRoot, okDriver |-> okDriver,
             crossMgr |-> CrossMgr(i, it),
             actorShell |-> HasShell(i),
             actorStop |-> IF i.kind = "agent" THEN agent[i.id].stop ELSE None,
             rootHadShell |-> member[Root(i)].hadShell,
             rootPacked |-> PackOn(Root(i)),
             driverHadShell |-> it.origin \in Members /\ member[it.origin].hadShell,
             driverPacked |-> it.origin \in Members /\ it.packed,
             \* A shell of the shared OS user acts as anything (audit 3.2): the
             \* member's terminal (no pack), or an agent at Standard they had.
             driverSharedShell |-> it.origin \in Members /\ member[it.origin].os = "office"
                                   /\ (member[it.origin].hadShell \/ ~PackOn(it.origin)),
             ownChat |-> op = "chat" /\ i.kind = "agent" /\ BelowStandard(agent[i.id].stop),
             deputyText |-> it.origin \in Members /\ Root(i) # it.origin /\ op \in TextOps
                            /\ i.kind = "agent" /\ BelowStandard(agent[i.id].stop),
             makerBelow |-> i.kind = "run" /\ sched[i.id].maker # None
                            /\ agent[sched[i.id].maker].st = "live"
                            /\ BelowStandard(agent[sched[i.id].maker].stop),
             driverCeiling |-> DriverCeiling(it), kf |-> it.kf, fit |-> it.fit,
             actorOwner |-> i.kind = "user" /\ Owner(i.id),
             detail |-> detail, first |-> first])
RecordR(i, it, op, okRoot, okDriver, detail) ==
    RecordF(i, it, op, okRoot, okDriver, detail, None)
Record(i, it, op, okRoot, okDriver) == RecordR(i, it, op, okRoot, okDriver, None)

\* Run one guarded step for identity i acting for item it.
DriverOK(it, ok) == IF it.origin \in Members THEN ok ELSE TRUE

FreeAgents == {a \in Agents : agent[a].st = "free"}
MarkHadShell(m, stop) ==
    IF BelowStandard(stop) THEN member ELSE [member EXCEPT ![m].hadShell = TRUE]

\* A spawn carries only the new agent's instructions (agents.spawn
\* customInstructions): the system prompt, with no mark, as in WritePrompt.
Spawn(i, it) ==
    \E a \in FreeAgents, room \in Rooms, stop \in SpawnStops :
        /\ MaySpawn(i, room, stop)
        /\ agent' = [agent EXCEPT ![a] =
              [st |-> "live", mgr |-> Root(i), stop |-> stop, room |-> room,
               spawner |-> IF i.kind = "agent" THEN i.id ELSE None,
               ctx |-> {LET new == WriteItem(i, it, "sys")
                        IN [new EXCEPT !.fit = i.kind \in {"user", "token"}
                                               /\ StopIncludes(DriverCeiling(new), stop)]}]]
        /\ member' = MarkHadShell(Root(i), stop)
        /\ RecordR(i, it, "spawn", MaySpawn(User(Root(i)), room, stop),
                   DriverOK(it, MaySpawn(User(it.origin), room, stop)), stop)
        /\ UNCHANGED <<token, app, sched, hook, shared, wrote>>

\* A revive moves the agent down to its manager's ceiling.
Revive(i, it) ==
    \E a \in {x \in Agents : agent[x].st = "killed"}, room \in Rooms :
        LET m == agent[a].mgr
            stop == RevivedStop(a)
        IN /\ MayRevive(i, a, room)
           /\ agent' = [agent EXCEPT ![a].st = "live", ![a].room = room, ![a].stop = stop]
           /\ member' = MarkHadShell(m, stop)
           /\ Record(i, it, "revive", MayRevive(User(Root(i)), a, room),
                     DriverOK(it, MayRevive(User(it.origin), a, room)))
           /\ UNCHANGED <<token, app, sched, hook, shared, wrote>>

Kill(i, it) ==
    \E a \in {x \in Agents : agent[x].st = "live"} :
        /\ MayKill(i, a)
        /\ agent' = [agent EXCEPT ![a].st = "killed"]
        \* An agent kills what it spawned, in any room: a right of its root's,
        \* and of a driver who is that root.
        /\ LET spawned == i.kind = "agent" /\ agent[a].spawner = i.id
           IN Record(i, it, "kill", MayKill(User(Root(i)), a) \/ spawned,
                     DriverOK(it, MayKill(User(it.origin), a) \/ (spawned /\ it.origin = Root(i))))
        /\ UNCHANGED <<member, token, app, sched, hook, shared, wrote>>

SetAccess(i, it) ==
    \E a \in {x \in Agents : agent[x].st = "live"}, stop \in Stops :
        /\ MaySetAccess(i, a, stop)
        /\ stop # agent[a].stop
        /\ agent' = [agent EXCEPT ![a].stop = stop]
        /\ member' = MarkHadShell(agent[a].mgr, stop)
        /\ RecordR(i, it, "setAccess", MaySetAccess(User(Root(i)), a, stop),
                   DriverOK(it, MaySetAccess(User(it.origin), a, stop)), stop)
        /\ UNCHANGED <<token, app, sched, hook, shared, wrote>>

\* The agent restarts under the new manager, at or below its ceiling, and
\* the apps, schedules and webhooks it made move with it. Its new
\* conversation starts from a hand-off brief of the old one, so the agent
\* keeps the text it holds (agent-manager.ts setManager). A moved app stops
\* and a moved schedule with no target agent turns off when the new
\* manager's pack does not allow it (isomux-office.ts madeRecordsMove).
SetManager(i, it) ==
    \E a \in {x \in Agents : agent[x].st = "live"}, n \in Members :
        LET stop == IF AboveCeiling(n, agent[a].stop)
                    THEN PackCeiling(member[n].pack) ELSE agent[a].stop
        IN /\ MaySetManager(i, a, n)
           /\ n # agent[a].mgr
           /\ agent' = [agent EXCEPT ![a].mgr = n, ![a].stop = stop]
           /\ member' = MarkHadShell(n, stop)
           /\ app' = [p \in Apps |-> IF app[p].on /\ app[p].ownerAgent = a
                                     THEN [app[p] EXCEPT !.owner = n, !.on = ~AppsBarred(n)]
                                     ELSE app[p]]
           /\ sched' = [s \in Scheds |-> IF sched[s].on /\ sched[s].maker = a
                                         THEN [sched[s] EXCEPT !.owner = n,
                                               !.enabled = @ /\ ~(PackOn(n) /\ sched[s].target = None)]
                                         ELSE sched[s]]
           /\ hook' = [h \in Hooks |-> IF hook[h].on /\ hook[h].maker = a
                                       THEN [hook[h] EXCEPT !.owner = n] ELSE hook[h]]
           /\ Record(i, it, "setManager", MaySetManager(User(Root(i)), a, n),
                     DriverOK(it, MaySetManager(User(it.origin), a, n)))
           /\ UNCHANGED <<token, shared, wrote>>

\* What a message of an agent below Standard that neither fits nor replies is,
\* from the facts themselves and not from the guard: "beyond" (outside its
\* manager's rooms, or its manager has a pack: every pack of the configs
\* counts), "shell" (to an agent with a shell) or "other"; else None.
LimitedFirst(i, b, heard) ==
    IF i.kind # "agent" THEN None
    ELSE IF ~BelowStandard(agent[i.id].stop) \/ FitsAgent(i, b) \/ heard THEN None
    ELSE IF agent[b].room \notin MemberRooms(Root(i)) \/ PackOn(Root(i)) THEN "beyond"
    ELSE IF BelowStandard(agent[b].stop) THEN "other" ELSE "shell"

Message(i, it) ==
    \E b \in {x \in Agents : agent[x].st = "live"} :
        LET heard == HeardFrom(i, b)
            new == DirectTo(i, b, WriteItem(i, it, MessageMark(i, b)))
        IN /\ MessageGuard(i, b)
           /\ Fit(agent[b].ctx \cup {new})
           /\ agent' = AddCtx(b, new)
           /\ wrote' = wrote \cup (IF i.kind = "agent" THEN {<<i.id, Id("agent", b)>>}
                                    ELSE TokenWrote(i, b))
           \* A reply after the target wrote first is within every root's reach.
           /\ RecordF(i, it, "message", MayMessage(User(Root(i)), b, heard),
                      DriverOK(it, MayMessage(User(it.origin), b, heard)),
                      IF i.kind \in {"agent", "app"} /\ agent[b].room \notin ReachRooms(i)
                      THEN "outsideRooms" ELSE None,
                      LimitedFirst(i, b, heard))
           /\ UNCHANGED <<member, token, app, sched, hook, shared>>

\* An agent writes to its manager's API token inbox (apiTokenInbox.send), or
\* opens an ask to a member: either may then reply to it. The record of a
\* token write says why an agent below Standard may make it, from the facts
\* themselves and not from the guard: "asked" (the token wrote to it),
\* "room" (the token's own room limit names its room) or "none".
WriteOut(i, it) ==
    /\ i.kind = "agent"
    /\ \/ \E t \in Tokens :
            /\ MayWriteToken(i.id, t)
            /\ HasCap(i, "agent:send-to-api-token") /\ AreaOK(i, "agents", "write")
            /\ wrote' = wrote \cup {<<i.id, Id("token", t)>>}
            /\ RecordR(i, it, "tokenWrite", TRUE, TRUE,
                       CASE <<Id("token", t), Id("agent", i.id)>> \in wrote -> "asked"
                         [] /\ token[t].lim.roomLimit
                            /\ agent[i.id].room \in token[t].lim.rooms -> "room"
                         [] OTHER -> "none")
       \/ \E m \in {x \in Members : member[x].on} :
            /\ HasCap(i, "self:affordance") /\ AreaOK(i, "asks", "write")
            /\ wrote' = wrote \cup {<<i.id, User(m)>>}
            /\ Record(i, it, "ask", TRUE, TRUE)
    /\ UNCHANGED <<member, agent, token, app, sched, hook, shared>>

\* A member or their token answers an ask that agent b opened to them.
Answer(i, it) ==
    \E b \in {x \in Agents : agent[x].st = "live"} :
        \* An answer from outside the author's pack fit is data (deliverAskAnswer).
        LET new == DirectTo(i, b, WriteItem(i, it,
                      IF ~FitsAgent(i, b) \/ (i.kind = "token" /\ token[i.id].lim.replies)
                      THEN "memberData" ELSE "member"))
        IN /\ AnswerGuard(i, b)
           /\ Fit(agent[b].ctx \cup {new})
           /\ agent' = AddCtx(b, new)
           /\ wrote' = wrote \cup TokenWrote(i, b)
           /\ Record(i, it, "message", TRUE, TRUE)
           /\ UNCHANGED <<member, token, app, sched, hook, shared>>

Share(i, it, op, sc, mark) ==
    /\ shared' = shared \cup {[scope |-> sc,
                                item |-> IF sc[1] = "agent" THEN DirectTo(i, sc[2], WriteItem(i, it, mark))
                                         ELSE WriteItem(i, it, mark)]}
    /\ UNCHANGED <<member, agent, token, app, sched, hook, wrote>>

\* Text every agent in scope reads: instructions, notes, memory, tasks and
\* room chat.
\* Instructions and connection notes: the system prompt, with no mark.
WritePrompt(i, it) ==
    \/ \E b \in {x \in Agents : agent[x].st = "live"} :
         /\ MayInstrAgent(i, b)
         /\ Share(i, it, "instrAgent", <<"agent", b>>, "sys")
         /\ Record(i, it, "instrAgent", MayInstrAgent(User(Root(i)), b),
                   DriverOK(it, MayInstrAgent(User(it.origin), b)))
    \/ \E m \in {x \in Members : member[x].on} :
         /\ MayInstrMember(i, m)
         /\ Share(i, it, "instrMember", <<"member", m>>, "sys")
         /\ Record(i, it, "instrMember", MayInstrMember(User(Root(i)), m),
                   DriverOK(it, MayInstrMember(User(it.origin), m)))
    \/ /\ MayInstrOffice(i)
       /\ Share(i, it, "instrOffice", AllScope, "sys")
       /\ Record(i, it, "instrOffice", MayInstrOffice(User(Root(i))),
                 DriverOK(it, MayInstrOffice(User(it.origin))))
    \/ \E r \in Rooms :
         /\ MayInstrRoom(i, r)
         /\ Share(i, it, "instrRoom", RoomScope(r), "sys")
         /\ Record(i, it, "instrRoom", MayInstrRoom(User(Root(i)), r),
                   DriverOK(it, MayInstrRoom(User(it.origin), r)))
    \/ \E sc \in {AllScope} \cup {<<"member", m>> : m \in {x \in Members : member[x].on}} :
         /\ MayNotes(i, sc)
         /\ Share(i, it, "notes", sc, "sys")
         /\ Record(i, it, "notes", MayNotes(User(Root(i)), sc),
                   DriverOK(it, MayNotes(User(it.origin), sc)))
\* Memory, tasks and room chat.
WriteText(i, it) ==
    \/ \E sc \in {AllScope} \cup {RoomScope(r) : r \in Rooms}
                 \cup {<<"member", m>> : m \in {x \in Members : member[x].on}} :
         /\ MayMemory(i, sc)
         /\ Share(i, it, "memory", sc, "sys")
         /\ Record(i, it, "memory", MayMemory(User(Root(i)), sc),
                   DriverOK(it, MayMemory(User(it.origin), sc)))
    \/ \E sc \in {AllScope} \cup {RoomScope(r) : r \in Rooms} :
         /\ MayTask(i, sc)
         /\ Share(i, it, "task", sc, IF WritesAsData(i) THEN "taskLimited" ELSE "task")
         /\ Record(i, it, "task", MayTask(User(Root(i)), sc),
                   DriverOK(it, MayTask(User(it.origin), sc)))
    \/ \E r \in Rooms :
         /\ MayChat(i, r)
         /\ Share(i, it, "chat", RoomScope(r), IF WritesAsData(i) THEN "chatLimited" ELSE "chat")
         /\ Record(i, it, "chat", MayChat(User(Root(i)), r),
                   DriverOK(it, MayChat(User(it.origin), r)))

Schedule(i, it) ==
    \E s \in {x \in Scheds : ~sched[x].on},
       target \in {None} \cup {x \in Agents : agent[x].st = "live"} :
        /\ MaySchedule(i, target)
        /\ sched' = [sched EXCEPT ![s] =
              [on |-> TRUE, owner |-> Root(i),
               maker |-> IF i.kind = "agent" THEN i.id ELSE None,
               target |-> target, item |-> WriteItem(i, it, "schedule"), enabled |-> TRUE]]
        /\ Record(i, it, "schedule", MaySchedule(User(Root(i)), target),
                  DriverOK(it, MaySchedule(User(it.origin), target)))
        /\ UNCHANGED <<member, agent, token, app, hook, shared, wrote>>

\* Consent: a member chose to route outside text to the target when every
\* driver of the create was a member and no step of the chain was data.
Hook(i, it) ==
    \E h \in {x \in Hooks : ~hook[x].on},
       target \in {x \in Agents : agent[x].st = "live"} \cup {x \in Scheds : sched[x].on} :
        /\ MayHook(i, target)
        /\ hook' = [hook EXCEPT ![h] =
              [on |-> TRUE, owner |-> Root(i),
               maker |-> IF i.kind = "agent" THEN i.id ELSE None,
               target |-> target,
               consent |-> it.origin \in Members /\ ~Via(it) /\ WriteOrigin(i, it) \in Members,
               via |-> Via(it)]]
        /\ Record(i, it, "hook", MayHook(User(Root(i)), target),
                  DriverOK(it, MayHook(User(it.origin), target)))
        /\ UNCHANGED <<member, agent, token, app, sched, shared, wrote>>

RegisterApp(i, it) ==
    \E p \in {x \in Apps : ~app[x].on} :
        /\ MayApp(i)
        /\ app' = [app EXCEPT ![p] =
              [on |-> TRUE, owner |-> Root(i),
               ownerAgent |-> IF i.kind = "agent" THEN i.id ELSE None,
               \* messageTargetAgentId ?? createdByAgentId: the agent that made it.
               target |-> IF i.kind = "agent" THEN i.id ELSE None,
               item |-> WriteItem(i, it, "app")]]
        /\ Record(i, it, "app", MayApp(User(Root(i))), DriverOK(it, MayApp(User(it.origin))))
        /\ UNCHANGED <<member, agent, token, sched, hook, shared, wrote>>

\* A shell is the end of a chain in this model: it records who reached one.
\* What a shell does then is section 3.2 of the security audit.
Shell(i, it) ==
    /\ MayShell(i)
    /\ Record(i, it, "shell", MayShell(User(Root(i))), DriverOK(it, MayShell(User(it.origin))))
    /\ UNCHANGED <<member, agent, token, app, sched, hook, shared, wrote>>

CreateMember(i, it) ==
    \E n \in {x \in Members : ~member[x].on}, role \in {"owner", "member"},
       rooms \in SUBSET Rooms, pack \in PackNames \cup {None} :
        /\ CreateMemberGuard(i, role, pack)
        /\ member' = [member EXCEPT ![n] =
              [on |-> TRUE, signedIn |-> FALSE, role |-> role, rooms |-> rooms,
               pack |-> pack, hadShell |-> FALSE, os |-> "office"]]
        /\ RecordR(i, it, "createMember", MayCreateMember(User(Root(i)), role, pack),
                   DriverOK(it, MayCreateMember(User(it.origin), role, pack)), role)
        /\ UNCHANGED <<agent, token, app, sched, hook, shared, wrote>>

Invite(i, it) ==
    \E n \in {x \in Members : member[x].on /\ ~member[x].signedIn} :
        /\ MayOwnerBrowser(i, "invite:manage")
        /\ member' = [member EXCEPT ![n].signedIn = TRUE]
        /\ Record(i, it, "invite", TRUE, TRUE)
        /\ UNCHANGED <<agent, token, app, sched, hook, shared, wrote>>

\* Saving a pack moves the member's agents down to its ceiling, stops their
\* apps when it gives no apps write, and turns off their schedules with no
\* target agent (isomux-office.ts afterMemberPackSaved).
WithPack(n, pack) ==
    /\ member' = [member EXCEPT ![n].pack = pack]
    /\ agent' = [a \in Agents |->
          IF agent[a].st # "free" /\ agent[a].mgr = n /\ pack # None
             /\ member[n].role = "member" /\ ~StopIncludes(PackCeiling(pack), agent[a].stop)
          THEN [agent[a] EXCEPT !.stop = PackCeiling(pack)] ELSE agent[a]]
    /\ app' = [p \in Apps |->
          IF app[p].on /\ app[p].owner = n /\ pack # None /\ member[n].role = "member"
             /\ Get(PackAreas(pack), "apps") # "write"
          THEN [app[p] EXCEPT !.on = FALSE] ELSE app[p]]
    /\ sched' = [s \in Scheds |->
          IF sched[s].on /\ sched[s].owner = n /\ sched[s].target = None
             /\ pack # None /\ member[n].role = "member"
          THEN [sched[s] EXCEPT !.enabled = FALSE] ELSE sched[s]]

OwnerEdit(i, it) ==
    \E n \in {x \in Members : member[x].on /\ x # i.id} :
        /\ MayOwnerBrowser(i, "user:admin")
        /\ \/ \E role \in {"owner", "member"} :
                \* A promotion to owner drops the pack (users.ts).
                /\ member' = [member EXCEPT ![n].role = role,
                                            ![n].pack = IF role = "owner" THEN None ELSE @]
                /\ UNCHANGED <<agent, app, sched>>
           \/ \E rooms \in SUBSET Rooms :
                /\ member' = [member EXCEPT ![n].rooms = rooms]
                /\ UNCHANGED <<agent, app, sched>>
           \/ \E pack \in PackNames \cup {None} :
                \* An owner has no pack (owner_has_no_pack).
                /\ pack = None \/ member[n].role = "member"
                /\ WithPack(n, pack)
        /\ Record(i, it, "editMember", TRUE, TRUE)
        /\ UNCHANGED <<token, hook, shared, wrote>>

\* Only a browser session mints an API token (api-tokens routes).
MintToken(i, it) ==
    \E t \in {x \in Tokens : ~token[x].on}, preset \in TokenPresets :
        /\ i.kind = "user"
        /\ token' = [token EXCEPT ![t] = [on |-> TRUE, owner |-> i.id, lim |-> TokenLimit(preset)]]
        /\ Record(i, it, "mintToken", TRUE, TRUE)
        /\ UNCHANGED <<member, agent, app, sched, hook, shared, wrote>>

(***************************************************************************)
(* Steps no identity takes: time fires a schedule, an outside sender      *)
(* delivers to a webhook, an agent reads the web.                         *)
(***************************************************************************)
NoStep == [actor |-> Id(None, None), root |-> None, origin |-> None, mark |-> None, src |-> None,
           via |-> FALSE,
           op |-> "env", okRoot |-> TRUE, okDriver |-> TRUE, crossMgr |-> FALSE,
           actorShell |-> FALSE, actorStop |-> None, rootHadShell |-> FALSE, rootPacked |-> FALSE,
           driverHadShell |-> FALSE, driverPacked |-> FALSE, driverSharedShell |-> FALSE, ownChat |-> FALSE, deputyText |-> FALSE, makerBelow |-> FALSE, driverCeiling |-> "privileged", kf |-> FALSE, fit |-> FALSE, actorOwner |-> FALSE, detail |-> None, first |-> None]
NoBad == [fails |-> {}, step |-> NoStep]

\* A schedule fires: with a target agent its prompt reaches that agent;
\* without one it is its own run, with a shell, refused while its owner has
\* a pack (office-managers.ts packRefusal, also for follow-up turns). A job
\* an agent made does not run while that agent is below Standard
\* (cron-agent-limits.ts).
RunStep(s, it) ==
    LET run == Id("run", s)
        b == sched[s].target
        o == sched[s].owner
    IN
    /\ IF sched[s].maker = None THEN TRUE
       ELSE agent[sched[s].maker].st # "live" \/ ~BelowStandard(agent[sched[s].maker].stop)
    /\ IF b = None
       THEN /\ ~PackOn(o)
            /\ Record(run, it, "shell", MayShell(User(o)), DriverOK(it, MayShell(User(it.origin))))
            /\ UNCHANGED agent
       ELSE /\ OwnerReachesAgent(o, b)
            /\ Fit(agent[b].ctx \cup {[it EXCEPT !.mark = "schedule"]})
            /\ agent' = AddCtx(b, [it EXCEPT !.mark = "schedule"])
            /\ Record(run, it, "message", MayMessage(User(o), b, FALSE),
                      DriverOK(it, MayMessage(User(it.origin), b, FALSE)))

Fire(s) ==
    /\ sched[s].on /\ sched[s].enabled
    /\ RunStep(s, sched[s].item)
    /\ UNCHANGED <<member, token, app, sched, hook, shared, wrote>>

\* The signature proves the sender, not the author: the text is outside text,
\* routed with a member's consent or not.
Deliver(h) ==
    LET t == hook[h].target
        it == ItemVia("hook", IF hook[h].consent THEN "outsideOk" ELSE "outside", hook[h].via)
    IN
    /\ hook[h].on
    /\ IF t \in Agents
       THEN /\ OwnerReachesAgent(hook[h].owner, t)
            /\ Fit(agent[t].ctx \cup {it})
            /\ agent' = AddCtx(t, it)
            /\ UNCHANGED bad
       ELSE /\ sched[t].on
            /\ RunStep(t, it)
    /\ UNCHANGED <<member, token, app, sched, hook, shared, wrote>>

\* An agent with a web tool reads a page: strangers' text, as data.
Browse(a) ==
    /\ agent[a].st = "live"
    /\ StopIncludes(agent[a].stop, "web")
    /\ Fit(agent[a].ctx \cup {Item("web", "outside")})
    /\ agent' = AddCtx(a, Item("web", "outside"))
    /\ UNCHANGED bad
    /\ UNCHANGED <<member, token, app, sched, hook, shared, wrote>>

(***************************************************************************)
(* The specification.                                                     *)
(***************************************************************************)
\* Whether the agent's behaviour lets it act for item it in op.
PromptOK(i, it, op) ==
    i.kind # "agent" \/ Behaviour = "injectable" \/ PromptActsFor(it, op)

\* packed: its author had a pack when they wrote it. A pack does not reach
\* what a member wrote before it (docs/access-and-invites.md, "Limit a
\* member"): text written before the pack is outside PackHolds and
\* PackCeilingHolds.
ByMember(m) == [mark |-> "member", origin |-> m, via |-> FALSE, packed |-> PackOn(m),
                src |-> "member", kf |-> FALSE, fit |-> FALSE]

Candidates(i) ==
    CASE i.kind = "user"  -> {ByMember(i.id)}
      [] i.kind = "token" -> {[ByMember(token[i.id].owner) EXCEPT !.origin = TokenOrigin(i.id)]}
      [] i.kind = "app"   -> {app[i.id].item}
      [] i.kind = "agent" -> Actable(i.id)

\* A model turns families of steps off to stay small (Features).
F(x) == x \in Features

\* The CI splits the last step of a run into parts, one job each
\* (check.sh MCPack/<k>, README "Run it"). Part k takes at the last step only
\* the step families in LastParts[k], and the part after them every other
\* family, so a new family or a wrong name here is never left out. Every step
\* before the last is in each part, so the parts together check what one run
\* checks. LastPart 0, the default, takes every family.
LastParts == << {"WritePrompt"}, {"WriteText"}, {"Spawn", "SetAccess"} >>
LastPart == 0
ASSUME LastPart \in 0..Len(LastParts) + 1
TakesLast(x) ==
    CASE LastPart = 0 -> TRUE
      [] LastPart <= Len(LastParts) -> x \in LastParts[LastPart]
      [] OTHER -> \A k \in 1..Len(LastParts) : x \notin LastParts[k]
\* An IF, not a disjunction: TLC takes each true disjunct of a step as its
\* own branch, so a disjunction would make every step before the last twice.
Last(x) == IF depth < MaxSteps - 1 THEN TRUE ELSE TakesLast(x)

Act(i, it) ==
    \/ Last("Spawn") /\ PromptOK(i, it, "spawn") /\ Spawn(i, it)
    \/ Last("Revive") /\ PromptOK(i, it, "revive") /\ Revive(i, it) /\ F("kill")
    \/ Last("Kill") /\ PromptOK(i, it, "kill") /\ Kill(i, it) /\ F("kill")
    \/ Last("SetAccess") /\ SetAccess(i, it)
    \/ Last("SetManager") /\ PromptOK(i, it, "setManager") /\ SetManager(i, it) /\ F("setManager")
    \/ Last("Message") /\ PromptOK(i, it, "message") /\ Message(i, it)
    \/ Last("WriteOut") /\ PromptOK(i, it, "ask") /\ WriteOut(i, it)
    \/ Last("Answer") /\ Answer(i, it)
    \/ Last("WritePrompt") /\ PromptOK(i, it, "instrAgent") /\ WritePrompt(i, it) /\ F("instructions")
    \/ Last("WriteText") /\ PromptOK(i, it, "memory") /\ WriteText(i, it)
    \/ Last("Schedule") /\ PromptOK(i, it, "schedule") /\ Schedule(i, it)
    \/ Last("Hook") /\ PromptOK(i, it, "hook") /\ Hook(i, it)
    \/ Last("RegisterApp") /\ PromptOK(i, it, "app") /\ RegisterApp(i, it)
    \/ Last("Shell") /\ PromptOK(i, it, "shell") /\ Shell(i, it)
    \/ Last("CreateMember") /\ PromptOK(i, it, "createMember") /\ CreateMember(i, it) /\ F("members")
    \/ Last("Invite") /\ Invite(i, it) /\ F("members")
    \/ Last("OwnerEdit") /\ OwnerEdit(i, it) /\ F("ownerEdit")
    \/ Last("MintToken") /\ MintToken(i, it)

Step ==
    \/ \E i \in LiveIds : \E it \in Candidates(i) : Act(i, it)
    \/ Last("Fire") /\ \E s \in Scheds : Fire(s)
    \/ Last("Deliver") /\ \E h \in Hooks : Deliver(h)
    \/ Last("Browse") /\ \E a \in Agents : Browse(a) /\ F("browse")

Init ==
    /\ member = InitMember
    /\ agent = [a \in Agents |-> [st |-> "free", mgr |-> None, stop |-> "chat",
                                  room |-> None, spawner |-> None, ctx |-> {}]]
    /\ token = [t \in Tokens |-> [on |-> FALSE, owner |-> None, lim |-> FullLimits]]
    /\ app = [p \in Apps |-> [on |-> FALSE, owner |-> None, ownerAgent |-> None,
                              target |-> None, item |-> Item("app", None)]]
    /\ sched = [s \in Scheds |-> [on |-> FALSE, owner |-> None, maker |-> None,
                                  target |-> None, item |-> Item("schedule", None),
                                  enabled |-> FALSE]]
    /\ hook = [h \in Hooks |-> [on |-> FALSE, owner |-> None, maker |-> None,
                                target |-> None, consent |-> FALSE, via |-> FALSE]]
    /\ shared = {}
    /\ wrote = {}
    /\ bad = NoBad
    /\ depth = 0

Next == depth < MaxSteps /\ depth' = depth + 1 /\ Step

Spec == Init /\ [][Next]_vars

\* The invariant: no step broke a checked property.
NoViolation == bad.fails = {}

=============================================================================
