-------------------------------- MODULE Apps --------------------------------
(***************************************************************************)
(* Agent-built apps (formal/apps/README.md): an app is a registered       *)
(* service with a persisted token and an owner member. Its token has its  *)
(* owner agent's reach while that agent is live and managed by the app    *)
(* owner, else the app's own three capabilities. Members open the app on  *)
(* its hostname through a single-use code and an app session bound to an  *)
(* office session and to the app's registration.                          *)
(*                                                                         *)
(* The office side copies server/app-tokens.ts (appIdentityFromToken),    *)
(* server/policy/rules/capability.cedar (the capability sets),            *)
(* server/identity/tokens.ts (an agent token's limits below Standard),    *)
(* member-pack.ts                                                         *)
(* (withMemberPack), routes/executor.ts authorizeRoute with route.cedar   *)
(* and guard.cedar, app-auth.ts (mint, redeem, validateAppSession,        *)
(* invalidateAppRegistration), app-ws-relay.ts and app-proxy.ts (an open  *)
(* connection and its recheck), the PATCH guard                            *)
(* of routes/handlers/apps.ts, office-access-policy.ts canUserAccessApp,  *)
(* app-may-run.ts appsMayRunFor and the agent and member steps that       *)
(* move apps (app-owner-move.ts, office-users-routes.ts delete). A public *)
(* app is open to strangers from its sandbox: app-public.ts (the switch   *)
(* and the door), app-isolation.ts (the move in and out, the boot pass).  *)
(* Each action names what it copies.                                      *)
(*                                                                         *)
(* Durable: the registry row, the token hash, app-sessions.json, members, *)
(* agents, units. In memory: codes, open sockets, the switch of a public  *)
(* app and its private mark, the owner resolver (unset until Boot). Time  *)
(* is not modelled; an office session's expiry is a step that no recheck  *)
(* follows.                                                                *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
    Members,        \* <<O, M, V>> below
    O, M, V,        \* the office owner, the app owner, a visitor member
    A, P, B,        \* A made the app (manager M), P another agent of M,
                    \* B an agent of V in the other room (a message target)
    Rooms,          \* two rooms
    R1, R2,
    Stops,          \* the stops SetAccess picks from
    Packs,          \* the packs an owner gives M
    MaxSteps,       \* steps in a run
    MaxRestart,     \* restarts in a run
    MaxRollback,    \* restarts into an older server (no app sessions file)
    ExpiryExcused,  \* TRUE: a frame on a socket whose office session
                    \* expired since its last recheck is excused (the 30 s
                    \* timer of app-ws-relay.ts)
    PublicOn,       \* TRUE: the switch of public apps and strangers run, and
                    \* the steps that touch neither are off (PublicNext)
    Bugs,           \* defects put back (README "Teeth")
    KnownGaps       \* gaps the board tracks; a property excuses only these

\* BEGIN CONFORMANCE
\* server/policy/rules/capability.cedar capability-app: an app's own set.
APP_CAPABILITIES == {"app:message", "app:ask", "pager:raise"}
\* server/policy/rules/capability.cedar capability-app-never.
APP_NEVER_INHERITED == {"agent:spawn", "self:affordance", "agent:send-as-self",
    "agent:send-to-api-token", "chat:members", "chat:room", "secret:show",
    "office:rescue", "device:manage"}
\* server/policy/rules/capability.cedar capability-agent.
AGENT_CAPABILITIES == {"agent:spawn", "chat:room", "agent:send-as-self",
    "agent:send-to-api-token", "task:read", "task:write", "memory:read",
    "memory:write", "log:read", "app:read", "app:write", "webhook:read",
    "webhook:write", "cron:own", "self:affordance", "pager:raise",
    "pager:read", "pager:write", "voice:use", "office:rescue",
    "device:manage"}
\* server/policy/rules/capability.cedar capability-agent plus
\* capability-privileged-agent.
PRIVILEGED_AGENT_CAPABILITIES == {"agent:spawn", "chat:room",
    "agent:send-as-self", "agent:send-to-api-token", "task:read",
    "task:write", "memory:read", "memory:write", "log:read", "app:read",
    "app:write", "webhook:read", "webhook:write", "cron:own",
    "self:affordance", "pager:raise", "pager:read", "pager:write",
    "voice:use", "office:rescue", "device:manage", "audit:read",
    "agent:converse", "office:read", "chat:members", "agent:manage",
    "room:manage", "editor:use", "file:upload", "cron:read", "cron:manage",
    "user:create", "user:prompt", "user:rename", "user:pins",
    "integration:manage", "office:settings"}
\* shared/agent-access.ts AGENT_ACCESS_STOPS, low to high.
AGENT_ACCESS_STOPS == <<"chat", "office", "folder", "web", "standard",
    "privileged">>
\* shared/agent-access.ts AGENT_OFFICE_AREAS: the token limits at office,
\* folder and web (chat: no area at all).
AGENT_OFFICE_AREAS == {<<"agents", "write">>, <<"tasks", "write">>,
    <<"asks", "write">>, <<"membersChat", "write">>}
\* The model's member packs (MemberPack.areas), agentCeiling "office":
\* work (agents, tasks, apps, pager write), read (logs, office read; no
\* apps), msg (agents, tasks write; no apps).
\* Not code constants: the conformance test builds these packs.
PACK_AREAS == {<<"work", "agents", "write">>, <<"work", "tasks", "write">>,
    <<"work", "apps", "write">>, <<"work", "pager", "write">>,
    <<"read", "logs", "read">>, <<"read", "office", "read">>,
    <<"msg", "agents", "write">>, <<"msg", "tasks", "write">>}
\* One real route per abstract op and caller scope, from server/routes/
\* table.ts: <<scope, op, method, path, capability, tokenArea area, level>>.
\* "-" is a route with no tokenArea (closed to every limited identity).
OP_ROUTES == {
    <<"agent", "readLog", "GET", "/api/agents/:id/logs", "log:read", "logs", "read">>,
    <<"agent", "writeTask", "POST", "/api/tasks", "task:write", "tasks", "write">>,
    <<"agent", "manageApp", "POST", "/api/apps/:name/restart", "app:write", "apps", "write">>,
    <<"agent", "privOp", "GET", "/api/floors", "office:read", "office", "read">>,
    <<"agent", "msgAgent", "POST", "/api/agents/:id/messages", "agent:send-as-self", "agents", "write">>,
    <<"app", "msgTarget", "POST", "/api/app/message", "app:message", "-", "-">>,
    <<"app", "ask", "POST", "/api/app/asks", "app:ask", "-", "-">>,
    <<"app", "page", "POST", "/api/app/pager", "pager:raise", "pager", "write">>,
    <<"app", "readLog", "GET", "/api/agents/:id/logs", "log:read", "logs", "read">>,
    <<"app", "writeTask", "POST", "/api/tasks", "task:write", "tasks", "write">>,
    <<"app", "manageApp", "POST", "/api/apps/:name/restart", "app:write", "apps", "write">>,
    <<"app", "privOp", "GET", "/api/floors", "office:read", "office", "read">>,
    <<"app", "msgAgent", "POST", "/api/app/message", "app:message", "-", "-">>
}
\* The server's answers over the whole owner grid (allowed rows only):
\* <<stop, pack, roomReach, op>> for the owner agent's own token, and
\* <<stop, pack, managerMatch, ownerLive, roomReach, op>> for the app token.
\* roomReach: the manager reaches B's room. The agent is the app owner's.
AGENT_DECISIONS == {
    <<"office", "none", "T", "writeTask">>,
    <<"office", "none", "T", "msgAgent">>,
    <<"office", "none", "F", "writeTask">>,
    <<"office", "none", "F", "msgAgent">>,
    <<"office", "work", "T", "writeTask">>,
    <<"office", "work", "T", "msgAgent">>,
    <<"office", "work", "F", "writeTask">>,
    <<"office", "work", "F", "msgAgent">>,
    <<"office", "msg", "T", "writeTask">>,
    <<"office", "msg", "T", "msgAgent">>,
    <<"office", "msg", "F", "writeTask">>,
    <<"office", "msg", "F", "msgAgent">>,
    <<"folder", "none", "T", "writeTask">>,
    <<"folder", "none", "T", "msgAgent">>,
    <<"folder", "none", "F", "writeTask">>,
    <<"folder", "none", "F", "msgAgent">>,
    <<"folder", "work", "T", "writeTask">>,
    <<"folder", "work", "T", "msgAgent">>,
    <<"folder", "work", "F", "writeTask">>,
    <<"folder", "work", "F", "msgAgent">>,
    <<"folder", "msg", "T", "writeTask">>,
    <<"folder", "msg", "T", "msgAgent">>,
    <<"folder", "msg", "F", "writeTask">>,
    <<"folder", "msg", "F", "msgAgent">>,
    <<"web", "none", "T", "writeTask">>,
    <<"web", "none", "T", "msgAgent">>,
    <<"web", "none", "F", "writeTask">>,
    <<"web", "none", "F", "msgAgent">>,
    <<"web", "work", "T", "writeTask">>,
    <<"web", "work", "T", "msgAgent">>,
    <<"web", "work", "F", "writeTask">>,
    <<"web", "work", "F", "msgAgent">>,
    <<"web", "msg", "T", "writeTask">>,
    <<"web", "msg", "T", "msgAgent">>,
    <<"web", "msg", "F", "writeTask">>,
    <<"web", "msg", "F", "msgAgent">>,
    <<"standard", "none", "T", "readLog">>,
    <<"standard", "none", "T", "writeTask">>,
    <<"standard", "none", "T", "manageApp">>,
    <<"standard", "none", "T", "msgAgent">>,
    <<"standard", "none", "F", "writeTask">>,
    <<"standard", "none", "F", "manageApp">>,
    <<"standard", "none", "F", "msgAgent">>,
    <<"standard", "work", "T", "writeTask">>,
    <<"standard", "work", "T", "manageApp">>,
    <<"standard", "work", "T", "msgAgent">>,
    <<"standard", "work", "F", "writeTask">>,
    <<"standard", "work", "F", "manageApp">>,
    <<"standard", "work", "F", "msgAgent">>,
    <<"standard", "read", "T", "readLog">>,
    <<"standard", "msg", "T", "writeTask">>,
    <<"standard", "msg", "T", "msgAgent">>,
    <<"standard", "msg", "F", "writeTask">>,
    <<"standard", "msg", "F", "msgAgent">>,
    <<"privileged", "none", "T", "readLog">>,
    <<"privileged", "none", "T", "writeTask">>,
    <<"privileged", "none", "T", "manageApp">>,
    <<"privileged", "none", "T", "privOp">>,
    <<"privileged", "none", "T", "msgAgent">>,
    <<"privileged", "none", "F", "writeTask">>,
    <<"privileged", "none", "F", "manageApp">>,
    <<"privileged", "none", "F", "privOp">>,
    <<"privileged", "none", "F", "msgAgent">>,
    <<"privileged", "work", "T", "writeTask">>,
    <<"privileged", "work", "T", "manageApp">>,
    <<"privileged", "work", "T", "msgAgent">>,
    <<"privileged", "work", "F", "writeTask">>,
    <<"privileged", "work", "F", "manageApp">>,
    <<"privileged", "work", "F", "msgAgent">>,
    <<"privileged", "read", "T", "readLog">>,
    <<"privileged", "read", "T", "privOp">>,
    <<"privileged", "read", "F", "privOp">>,
    <<"privileged", "msg", "T", "writeTask">>,
    <<"privileged", "msg", "T", "msgAgent">>,
    <<"privileged", "msg", "F", "writeTask">>,
    <<"privileged", "msg", "F", "msgAgent">>
}
APP_DECISIONS == {
    <<"chat", "none", "T", "T", "T", "msgTarget">>,
    <<"chat", "none", "T", "T", "T", "ask">>,
    <<"chat", "none", "T", "T", "T", "page">>,
    <<"chat", "none", "T", "T", "F", "msgTarget">>,
    <<"chat", "none", "T", "T", "F", "ask">>,
    <<"chat", "none", "T", "T", "F", "page">>,
    <<"chat", "none", "T", "F", "T", "msgTarget">>,
    <<"chat", "none", "T", "F", "T", "ask">>,
    <<"chat", "none", "T", "F", "T", "page">>,
    <<"chat", "none", "T", "F", "F", "msgTarget">>,
    <<"chat", "none", "T", "F", "F", "ask">>,
    <<"chat", "none", "T", "F", "F", "page">>,
    <<"chat", "none", "F", "T", "T", "msgTarget">>,
    <<"chat", "none", "F", "T", "T", "ask">>,
    <<"chat", "none", "F", "T", "T", "page">>,
    <<"chat", "none", "F", "T", "F", "msgTarget">>,
    <<"chat", "none", "F", "T", "F", "ask">>,
    <<"chat", "none", "F", "T", "F", "page">>,
    <<"chat", "none", "F", "F", "T", "msgTarget">>,
    <<"chat", "none", "F", "F", "T", "ask">>,
    <<"chat", "none", "F", "F", "T", "page">>,
    <<"chat", "none", "F", "F", "F", "msgTarget">>,
    <<"chat", "none", "F", "F", "F", "ask">>,
    <<"chat", "none", "F", "F", "F", "page">>,
    <<"chat", "work", "T", "T", "T", "page">>,
    <<"chat", "work", "T", "T", "F", "page">>,
    <<"chat", "work", "T", "F", "T", "page">>,
    <<"chat", "work", "T", "F", "F", "page">>,
    <<"chat", "work", "F", "T", "T", "page">>,
    <<"chat", "work", "F", "T", "F", "page">>,
    <<"chat", "work", "F", "F", "T", "page">>,
    <<"chat", "work", "F", "F", "F", "page">>,
    <<"office", "none", "T", "T", "T", "msgTarget">>,
    <<"office", "none", "T", "T", "T", "ask">>,
    <<"office", "none", "T", "T", "T", "page">>,
    <<"office", "none", "T", "T", "T", "writeTask">>,
    <<"office", "none", "T", "T", "T", "msgAgent">>,
    <<"office", "none", "T", "T", "F", "msgTarget">>,
    <<"office", "none", "T", "T", "F", "ask">>,
    <<"office", "none", "T", "T", "F", "page">>,
    <<"office", "none", "T", "T", "F", "writeTask">>,
    <<"office", "none", "T", "T", "F", "msgAgent">>,
    <<"office", "none", "T", "F", "T", "msgTarget">>,
    <<"office", "none", "T", "F", "T", "ask">>,
    <<"office", "none", "T", "F", "T", "page">>,
    <<"office", "none", "T", "F", "F", "msgTarget">>,
    <<"office", "none", "T", "F", "F", "ask">>,
    <<"office", "none", "T", "F", "F", "page">>,
    <<"office", "none", "F", "T", "T", "msgTarget">>,
    <<"office", "none", "F", "T", "T", "ask">>,
    <<"office", "none", "F", "T", "T", "page">>,
    <<"office", "none", "F", "T", "F", "msgTarget">>,
    <<"office", "none", "F", "T", "F", "ask">>,
    <<"office", "none", "F", "T", "F", "page">>,
    <<"office", "none", "F", "F", "T", "msgTarget">>,
    <<"office", "none", "F", "F", "T", "ask">>,
    <<"office", "none", "F", "F", "T", "page">>,
    <<"office", "none", "F", "F", "F", "msgTarget">>,
    <<"office", "none", "F", "F", "F", "ask">>,
    <<"office", "none", "F", "F", "F", "page">>,
    <<"office", "work", "T", "T", "T", "page">>,
    <<"office", "work", "T", "T", "T", "writeTask">>,
    <<"office", "work", "T", "T", "F", "page">>,
    <<"office", "work", "T", "T", "F", "writeTask">>,
    <<"office", "work", "T", "F", "T", "page">>,
    <<"office", "work", "T", "F", "F", "page">>,
    <<"office", "work", "F", "T", "T", "page">>,
    <<"office", "work", "F", "T", "F", "page">>,
    <<"office", "work", "F", "F", "T", "page">>,
    <<"office", "work", "F", "F", "F", "page">>,
    <<"office", "msg", "T", "T", "T", "writeTask">>,
    <<"office", "msg", "T", "T", "F", "writeTask">>,
    <<"folder", "none", "T", "T", "T", "msgTarget">>,
    <<"folder", "none", "T", "T", "T", "ask">>,
    <<"folder", "none", "T", "T", "T", "page">>,
    <<"folder", "none", "T", "T", "T", "writeTask">>,
    <<"folder", "none", "T", "T", "T", "msgAgent">>,
    <<"folder", "none", "T", "T", "F", "msgTarget">>,
    <<"folder", "none", "T", "T", "F", "ask">>,
    <<"folder", "none", "T", "T", "F", "page">>,
    <<"folder", "none", "T", "T", "F", "writeTask">>,
    <<"folder", "none", "T", "T", "F", "msgAgent">>,
    <<"folder", "none", "T", "F", "T", "msgTarget">>,
    <<"folder", "none", "T", "F", "T", "ask">>,
    <<"folder", "none", "T", "F", "T", "page">>,
    <<"folder", "none", "T", "F", "F", "msgTarget">>,
    <<"folder", "none", "T", "F", "F", "ask">>,
    <<"folder", "none", "T", "F", "F", "page">>,
    <<"folder", "none", "F", "T", "T", "msgTarget">>,
    <<"folder", "none", "F", "T", "T", "ask">>,
    <<"folder", "none", "F", "T", "T", "page">>,
    <<"folder", "none", "F", "T", "F", "msgTarget">>,
    <<"folder", "none", "F", "T", "F", "ask">>,
    <<"folder", "none", "F", "T", "F", "page">>,
    <<"folder", "none", "F", "F", "T", "msgTarget">>,
    <<"folder", "none", "F", "F", "T", "ask">>,
    <<"folder", "none", "F", "F", "T", "page">>,
    <<"folder", "none", "F", "F", "F", "msgTarget">>,
    <<"folder", "none", "F", "F", "F", "ask">>,
    <<"folder", "none", "F", "F", "F", "page">>,
    <<"folder", "work", "T", "T", "T", "page">>,
    <<"folder", "work", "T", "T", "T", "writeTask">>,
    <<"folder", "work", "T", "T", "F", "page">>,
    <<"folder", "work", "T", "T", "F", "writeTask">>,
    <<"folder", "work", "T", "F", "T", "page">>,
    <<"folder", "work", "T", "F", "F", "page">>,
    <<"folder", "work", "F", "T", "T", "page">>,
    <<"folder", "work", "F", "T", "F", "page">>,
    <<"folder", "work", "F", "F", "T", "page">>,
    <<"folder", "work", "F", "F", "F", "page">>,
    <<"folder", "msg", "T", "T", "T", "writeTask">>,
    <<"folder", "msg", "T", "T", "F", "writeTask">>,
    <<"web", "none", "T", "T", "T", "msgTarget">>,
    <<"web", "none", "T", "T", "T", "ask">>,
    <<"web", "none", "T", "T", "T", "page">>,
    <<"web", "none", "T", "T", "T", "writeTask">>,
    <<"web", "none", "T", "T", "T", "msgAgent">>,
    <<"web", "none", "T", "T", "F", "msgTarget">>,
    <<"web", "none", "T", "T", "F", "ask">>,
    <<"web", "none", "T", "T", "F", "page">>,
    <<"web", "none", "T", "T", "F", "writeTask">>,
    <<"web", "none", "T", "T", "F", "msgAgent">>,
    <<"web", "none", "T", "F", "T", "msgTarget">>,
    <<"web", "none", "T", "F", "T", "ask">>,
    <<"web", "none", "T", "F", "T", "page">>,
    <<"web", "none", "T", "F", "F", "msgTarget">>,
    <<"web", "none", "T", "F", "F", "ask">>,
    <<"web", "none", "T", "F", "F", "page">>,
    <<"web", "none", "F", "T", "T", "msgTarget">>,
    <<"web", "none", "F", "T", "T", "ask">>,
    <<"web", "none", "F", "T", "T", "page">>,
    <<"web", "none", "F", "T", "F", "msgTarget">>,
    <<"web", "none", "F", "T", "F", "ask">>,
    <<"web", "none", "F", "T", "F", "page">>,
    <<"web", "none", "F", "F", "T", "msgTarget">>,
    <<"web", "none", "F", "F", "T", "ask">>,
    <<"web", "none", "F", "F", "T", "page">>,
    <<"web", "none", "F", "F", "F", "msgTarget">>,
    <<"web", "none", "F", "F", "F", "ask">>,
    <<"web", "none", "F", "F", "F", "page">>,
    <<"web", "work", "T", "T", "T", "page">>,
    <<"web", "work", "T", "T", "T", "writeTask">>,
    <<"web", "work", "T", "T", "F", "page">>,
    <<"web", "work", "T", "T", "F", "writeTask">>,
    <<"web", "work", "T", "F", "T", "page">>,
    <<"web", "work", "T", "F", "F", "page">>,
    <<"web", "work", "F", "T", "T", "page">>,
    <<"web", "work", "F", "T", "F", "page">>,
    <<"web", "work", "F", "F", "T", "page">>,
    <<"web", "work", "F", "F", "F", "page">>,
    <<"web", "msg", "T", "T", "T", "writeTask">>,
    <<"web", "msg", "T", "T", "F", "writeTask">>,
    <<"standard", "none", "T", "T", "T", "msgTarget">>,
    <<"standard", "none", "T", "T", "T", "ask">>,
    <<"standard", "none", "T", "T", "T", "page">>,
    <<"standard", "none", "T", "T", "T", "readLog">>,
    <<"standard", "none", "T", "T", "T", "writeTask">>,
    <<"standard", "none", "T", "T", "T", "manageApp">>,
    <<"standard", "none", "T", "T", "T", "msgAgent">>,
    <<"standard", "none", "T", "T", "F", "msgTarget">>,
    <<"standard", "none", "T", "T", "F", "ask">>,
    <<"standard", "none", "T", "T", "F", "page">>,
    <<"standard", "none", "T", "T", "F", "writeTask">>,
    <<"standard", "none", "T", "T", "F", "manageApp">>,
    <<"standard", "none", "T", "T", "F", "msgAgent">>,
    <<"standard", "none", "T", "F", "T", "msgTarget">>,
    <<"standard", "none", "T", "F", "T", "ask">>,
    <<"standard", "none", "T", "F", "T", "page">>,
    <<"standard", "none", "T", "F", "F", "msgTarget">>,
    <<"standard", "none", "T", "F", "F", "ask">>,
    <<"standard", "none", "T", "F", "F", "page">>,
    <<"standard", "none", "F", "T", "T", "msgTarget">>,
    <<"standard", "none", "F", "T", "T", "ask">>,
    <<"standard", "none", "F", "T", "T", "page">>,
    <<"standard", "none", "F", "T", "F", "msgTarget">>,
    <<"standard", "none", "F", "T", "F", "ask">>,
    <<"standard", "none", "F", "T", "F", "page">>,
    <<"standard", "none", "F", "F", "T", "msgTarget">>,
    <<"standard", "none", "F", "F", "T", "ask">>,
    <<"standard", "none", "F", "F", "T", "page">>,
    <<"standard", "none", "F", "F", "F", "msgTarget">>,
    <<"standard", "none", "F", "F", "F", "ask">>,
    <<"standard", "none", "F", "F", "F", "page">>,
    <<"standard", "work", "T", "T", "T", "page">>,
    <<"standard", "work", "T", "T", "T", "writeTask">>,
    <<"standard", "work", "T", "T", "T", "manageApp">>,
    <<"standard", "work", "T", "T", "F", "page">>,
    <<"standard", "work", "T", "T", "F", "writeTask">>,
    <<"standard", "work", "T", "T", "F", "manageApp">>,
    <<"standard", "work", "T", "F", "T", "page">>,
    <<"standard", "work", "T", "F", "F", "page">>,
    <<"standard", "work", "F", "T", "T", "page">>,
    <<"standard", "work", "F", "T", "F", "page">>,
    <<"standard", "work", "F", "F", "T", "page">>,
    <<"standard", "work", "F", "F", "F", "page">>,
    <<"standard", "read", "T", "T", "T", "readLog">>,
    <<"standard", "msg", "T", "T", "T", "writeTask">>,
    <<"standard", "msg", "T", "T", "F", "writeTask">>,
    <<"privileged", "none", "T", "T", "T", "msgTarget">>,
    <<"privileged", "none", "T", "T", "T", "ask">>,
    <<"privileged", "none", "T", "T", "T", "page">>,
    <<"privileged", "none", "T", "T", "T", "readLog">>,
    <<"privileged", "none", "T", "T", "T", "writeTask">>,
    <<"privileged", "none", "T", "T", "T", "manageApp">>,
    <<"privileged", "none", "T", "T", "T", "privOp">>,
    <<"privileged", "none", "T", "T", "T", "msgAgent">>,
    <<"privileged", "none", "T", "T", "F", "msgTarget">>,
    <<"privileged", "none", "T", "T", "F", "ask">>,
    <<"privileged", "none", "T", "T", "F", "page">>,
    <<"privileged", "none", "T", "T", "F", "writeTask">>,
    <<"privileged", "none", "T", "T", "F", "manageApp">>,
    <<"privileged", "none", "T", "T", "F", "privOp">>,
    <<"privileged", "none", "T", "T", "F", "msgAgent">>,
    <<"privileged", "none", "T", "F", "T", "msgTarget">>,
    <<"privileged", "none", "T", "F", "T", "ask">>,
    <<"privileged", "none", "T", "F", "T", "page">>,
    <<"privileged", "none", "T", "F", "F", "msgTarget">>,
    <<"privileged", "none", "T", "F", "F", "ask">>,
    <<"privileged", "none", "T", "F", "F", "page">>,
    <<"privileged", "none", "F", "T", "T", "msgTarget">>,
    <<"privileged", "none", "F", "T", "T", "ask">>,
    <<"privileged", "none", "F", "T", "T", "page">>,
    <<"privileged", "none", "F", "T", "F", "msgTarget">>,
    <<"privileged", "none", "F", "T", "F", "ask">>,
    <<"privileged", "none", "F", "T", "F", "page">>,
    <<"privileged", "none", "F", "F", "T", "msgTarget">>,
    <<"privileged", "none", "F", "F", "T", "ask">>,
    <<"privileged", "none", "F", "F", "T", "page">>,
    <<"privileged", "none", "F", "F", "F", "msgTarget">>,
    <<"privileged", "none", "F", "F", "F", "ask">>,
    <<"privileged", "none", "F", "F", "F", "page">>,
    <<"privileged", "work", "T", "T", "T", "page">>,
    <<"privileged", "work", "T", "T", "T", "writeTask">>,
    <<"privileged", "work", "T", "T", "T", "manageApp">>,
    <<"privileged", "work", "T", "T", "F", "page">>,
    <<"privileged", "work", "T", "T", "F", "writeTask">>,
    <<"privileged", "work", "T", "T", "F", "manageApp">>,
    <<"privileged", "work", "T", "F", "T", "page">>,
    <<"privileged", "work", "T", "F", "F", "page">>,
    <<"privileged", "work", "F", "T", "T", "page">>,
    <<"privileged", "work", "F", "T", "F", "page">>,
    <<"privileged", "work", "F", "F", "T", "page">>,
    <<"privileged", "work", "F", "F", "F", "page">>,
    <<"privileged", "read", "T", "T", "T", "readLog">>,
    <<"privileged", "read", "T", "T", "T", "privOp">>,
    <<"privileged", "read", "T", "T", "F", "privOp">>,
    <<"privileged", "msg", "T", "T", "T", "writeTask">>,
    <<"privileged", "msg", "T", "T", "F", "writeTask">>
}
\* END CONFORMANCE

None == "-"
Humans == {"human"}
BaseOps == {"msgTarget", "ask", "page"}
AgentOps == {"readLog", "writeTask", "manageApp", "privOp", "msgAgent"}
AppOps == BaseOps \cup AgentOps
AllStops == {AGENT_ACCESS_STOPS[i] : i \in 1..Len(AGENT_ACCESS_STOPS)}
Below == {"chat", "office", "folder", "web"}
AllPacks == {"none", "work", "read", "msg"}
Agents == {A, P, B}
TF(b) == IF b THEN "T" ELSE "F"

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps

-----------------------------------------------------------------------------
(* Reach: the decisions the conformance block pins *)

Level(x) == CASE x = "write" -> 2 [] x = "read" -> 1 [] OTHER -> 0
Min(x, y) == IF x < y THEN x ELSE y
RouteOf(scope, op) == CHOOSE r \in OP_ROUTES : r[1] = scope /\ r[2] = op
LevelIn(set, ar) ==
    IF \E t \in set : t[1] = ar THEN Level((CHOOSE t \in set : t[1] = ar)[2])
    ELSE 0
PackLevel(p, ar) == LevelIn({<<t[2], t[3]>> : t \in {u \in PACK_AREAS : u[1] = p}}, ar)
CapsOf(stop) == IF stop = "privileged" THEN PRIVILEGED_AGENT_CAPABILITIES
                ELSE AGENT_CAPABILITIES

\* shared/agent-access.ts agentLimitsAt (identity/tokens.ts agentTokenLimits):
\* the level of area `ar` at `stop`; 2 when unlimited.
SliderLevel(stop, ar) ==
    IF stop = "chat" THEN 0
    ELSE IF stop \in Below THEN LevelIn(AGENT_OFFICE_AREAS, ar)
    ELSE 2
\* Plus member-pack.ts memberPackLimits.
AgentAreaLevel(stop, pack, ar) ==
    LET pk == IF pack = "none" THEN 2 ELSE PackLevel(pack, ar)
    IN Min(SliderLevel(stop, ar), pk)
AgentLimited(stop, pack) == stop \in Below \/ pack # "none"

\* route.cedar: a route with no tokenArea is closed to a limited identity.
AgentAreaOk(stop, pack, r) ==
    IF r[6] = "-" THEN ~AgentLimited(stop, pack)
    ELSE AgentAreaLevel(stop, pack, r[6]) >= Level(r[7])
AppAreaOk(pack, r) ==
    IF r[6] = "-" THEN pack = "none"
    ELSE (IF pack = "none" THEN 2 ELSE PackLevel(pack, r[6])) >= Level(r[7])

\* The owner agent's own token on each op's route (stage 1, limits,
\* guard: logSearchAccess needs the target's room; appOwnerOrOfficeOwner
\* needs app:read; the agent's manager is the app owner).
AgentLogic(stop, pack, rr, op) ==
    LET r == RouteOf("agent", op)
    IN /\ r[5] \in CapsOf(stop)
       /\ AgentAreaOk(stop, pack, r)
       /\ op = "readLog" => rr
       /\ op = "manageApp" => "app:read" \in CapsOf(stop)

\* appIdentityFromToken + withMemberPack + authorizeRoute. The member pack
\* cuts every route. The owner agent's limits below Standard
\* (Identity.ownerAgent, executor.ts routeLimitsOf) cut each op the app
\* inherits, in the area of the agent's own route: the route itself, or for
\* msgAgent (targetAgentId on the app's message route) agents write
\* (handlers/apps.ts appTargetRefusal). logSearchAccess (with the target's
\* room), operationalAuthenticated, appOwnerOrOfficeOwner and the
\* targetAgentId branch of the message route need the owner reach.
AppLogic(stop, pack, match, live, rr, op) ==
    LET reach == match /\ live
        caps == IF reach THEN (CapsOf(stop) \ APP_NEVER_INHERITED) \cup APP_CAPABILITIES
                ELSE APP_CAPABILITIES
        r == RouteOf("app", op)
    IN /\ r[5] \in caps
       /\ AppAreaOk(pack, r)
       /\ op = "readLog" => rr
       /\ op \in AgentOps => reach
       /\ op \in AgentOps =>
            SliderLevel(stop, RouteOf("agent", op)[6]) >= Level(RouteOf("agent", op)[7])
       /\ op = "manageApp" => "app:read" \in caps

ASSUME \A s \in AllStops, p \in AllPacks, rr \in BOOLEAN, op \in AgentOps :
    AgentLogic(s, p, rr, op) <=> <<s, p, TF(rr), op>> \in AGENT_DECISIONS
ASSUME \A s \in AllStops, p \in AllPacks, m, l, rr \in BOOLEAN, op \in AppOps :
    AppLogic(s, p, m, l, rr, op) <=> <<s, p, TF(m), TF(l), TF(rr), op>> \in APP_DECISIONS

-----------------------------------------------------------------------------
VARIABLES
    \* Durable.
    role,      \* M's role: "owner" or "member" (O is an owner, V a member)
    memLive,   \* [Members -> BOOLEAN]: not removed
    pack,      \* M's pack (only while M is a member)
    grant,     \* [Members -> SUBSET Rooms]: room grants
    live,      \* [Agents -> BOOLEAN]: not killed
    room,      \* [Agents -> Rooms]
    mgr,       \* [Agents -> Members]: the manager
    stop,      \* [Agents -> AllStops]
    ex,        \* the app is registered
    reg,       \* the registration: its createdAt (always new)
    lg,        \* its label and generations (an older server derives the
               \* same again after a delete and a register)
    owner,     \* the app owner
    creator,   \* createdByAgentId, or None
    running,   \* its unit runs
    tok,       \* its token resolves (the hash for this registration)
    cmdBy,     \* who set the command or cwd last: [who, priv, race,
               \* ownerAtSet, ownerPrivAtSet: the owner agent then, and
               \* whether it was Privileged then]
    cache,     \* bug cachedReach: the owner reach at the mint
    rows,      \* app-sessions.json: [u, os, lg, reg]; mintReg (a ghost):
               \* the registration its code was minted for
    olive,     \* [Members -> BOOLEAN]: the member's office session is live
    osid,      \* [Members -> Nat]: that session's number
    \* In memory.
    booted,    \* the app-owner resolver is set (setAppOwnerAgentResolver)
    old,       \* an older server runs (it has no app-sessions.json)
    downPending, \* moveMemberAgentsDown has not run since the pack
    patch,     \* a PATCH with a cwd between its guard and its write
    codes,     \* pending codes: [u, os, lg]; reg is a ghost
    socks,     \* the members' connections that live longer than a step:
               \* [u, os, lg, reg, stale, via, up]. via: "ws" or "http" (a
               \* response that goes on, as an event stream); up: the app
               \* has answered, so its data reaches the browser
    recheck,   \* a step that announces must recheck the sockets next
    \* Counters and ghost.
    n, restarts, rollbacks,
    last,      \* the last request's facts, for the properties
    \* Public apps (all constant when PublicOn is FALSE).
    pub,       \* durable: the record says public
    iso,       \* durable: the record says isolated
    unit,      \* durable: the kind of the unit, "plain" or "iso"; a running
               \* process is of that kind, since a unit is written only while
               \* the app is stopped
    closed,    \* a member made this registration private in this process
    sw,        \* the publish that waits (NoSwitch: none): its phase, its
               \* publisher and their session, whether the app was isolated
               \* before, ran at the stop, and an off came during it
    ssocks,    \* the strangers' open sockets: [lg, reg]
    holds,     \* a ghost: an office owner's publish holds, no off since
    offLost,   \* a ghost: the last off of this registration was not saved,
               \* and a restart forgot it
    swKept,    \* a ghost: a removal found the app in a switch, and it stayed
               \* with the member (cleared by Delete)
    pend,      \* a step that starts the app after a wait: "register" (the
               \* folder check of a new app) or "move" (an app is torn down
               \* until its files are on the new host; ran: it ran before)
    passThrew  \* at a removal, the pass of the app to the heir threw and
               \* left it with the member (a ghost, cleared by Delete)

vars == <<role, memLive, pack, grant, live, room, mgr, stop, ex, reg, lg,
          owner, creator, running, tok, cmdBy, cache, rows, olive, osid,
          booted, old, downPending, patch, codes, socks, recheck, n,
          restarts, rollbacks, last, passThrew,
          pub, iso, unit, closed, sw, ssocks, holds, offLost, swKept, pend>>
pubVars == <<pub, iso, unit, closed, sw, ssocks, holds, offLost, swKept, pend>>

NoSwitch == [phase |-> "none", by |-> None, os |-> 0, was |-> FALSE,
             ran |-> FALSE, off |-> FALSE]
NoEvent == [kind |-> "none"]
NoPend == [kind |-> "none", ran |-> FALSE]
NoPatch == [who |-> None, priv |-> FALSE, agent |-> None, ownerAtSet |-> None,
            ownerPrivAtSet |-> FALSE]

Init ==
    /\ role = "owner"
    /\ memLive = [u \in Members |-> TRUE]
    /\ pack = "none"
    /\ grant = [u \in Members |-> IF u = O THEN {} ELSE {R1}]
    /\ live = [x \in Agents |-> TRUE]
    /\ room = [x \in Agents |-> IF x = B THEN R2 ELSE R1]
    /\ mgr = [x \in Agents |-> IF x = B THEN V ELSE M]
    /\ stop = [x \in Agents |-> IF x = B THEN "chat" ELSE "standard"]
    /\ ex = TRUE /\ reg = 1 /\ lg = 1
    /\ owner = M /\ creator = A /\ running = TRUE /\ tok = TRUE
    /\ cmdBy = [who |-> A, priv |-> FALSE, race |-> FALSE, ownerAtSet |-> A,
                ownerPrivAtSet |-> FALSE]
    /\ cache = [stop |-> "standard", reach |-> TRUE]
    /\ rows = {}
    /\ olive = [u \in Members |-> TRUE]
    /\ osid = [u \in Members |-> 1]
    /\ booted = TRUE /\ old = FALSE /\ downPending = FALSE
    /\ patch = NoPatch /\ codes = {} /\ socks = {} /\ recheck = FALSE
    /\ n = 0 /\ restarts = 0 /\ rollbacks = 0
    /\ last = NoEvent
    /\ passThrew = FALSE
    /\ pub = FALSE /\ iso = FALSE /\ unit = "plain" /\ closed = FALSE
    /\ sw = NoSwitch /\ ssocks = {} /\ holds = FALSE /\ offLost = FALSE
    /\ swKept = FALSE /\ pend = NoPend

-----------------------------------------------------------------------------
(* Live facts *)

RoleOf(u) == IF u = O THEN "owner" ELSE IF u = M THEN role ELSE "member"
\* withMemberPack: a live member's pack; a removed user has none.
PackOf(u) == IF u = M /\ role = "member" /\ memLive[M] THEN pack ELSE "none"
\* hasRoomAccess of a user: an owner reaches every room.
RoomReach(u, r) == memLive[u] /\ (RoleOf(u) = "owner" \/ r \in grant[u])
Priv(x) == x \in Agents /\ stop[x] = "privileged"

\* app-may-run.ts appsMayRunFor: the app of a removed member (an owner id
\* with no record) may not run (task cfcb76f8).
GoneMayRun == Bug("unknownMayRun")
MayRunFor(u) ==
    IF ~memLive[u] THEN GoneMayRun
    ELSE RoleOf(u) # "member" \/ PackOf(u) = "none"
         \/ PackLevel(PackOf(u), "apps") = 2

\* office-access-policy.ts canUserAccessApp + app-visibility.ts.
CanAccess(u) ==
    /\ memLive[u]
    /\ ~(PackOf(u) # "none" /\ PackLevel(PackOf(u), "apps") = 0)
    /\ \/ RoleOf(u) = "owner"
       \/ owner = u
       \/ creator # None /\ live[creator] /\ RoomReach(u, room[creator])

\* appIdentityFromToken: the facts of the owner reach, read live.
Match == creator # None /\ (mgr[creator] = owner \/ Bug("noMatch"))
OwnerLive == creator # None /\ live[creator] /\ (booted \/ Bug("bootAllows"))
ReachNow == IF Bug("cachedReach") THEN booted /\ cache.reach ELSE Match /\ OwnerLive
StopUsed == IF Bug("cachedReach") THEN cache.stop
            ELSE IF creator = None THEN "chat" ELSE stop[creator]
\* Bug noPackApp: the app identity skips withMemberPack.
\* Bug noPackBelow: it skips the pack only while the owner agent is below
\* Standard (a memberPackLimits path that would run when the identity
\* already carries the owner's limits).
AppPack == IF \/ Bug("noPackApp")
              \/ Bug("noPackBelow") /\ creator # None /\ stop[creator] \in Below
           THEN "none" ELSE PackOf(owner)

\* Bug noSliderLimits: the app identity skips the owner agent's limits, so
\* below Standard it acts as at Standard (the same capability set).
AppStop == IF Bug("noSliderLimits") /\ StopUsed \in Below THEN "standard"
           ELSE StopUsed

AppMay(op) ==
    AppLogic(AppStop, AppPack, ReachNow, ReachNow, RoomReach(owner, room[B]), op)

\* What the app may do with no owner reach: its own capabilities cut by its
\* live owner's pack.
AppBaseMay(op) ==
    /\ op \in BaseOps /\ memLive[owner]
    /\ AppLogic("chat", PackOf(owner), FALSE, FALSE, FALSE, op)

\* What the owner agent may do now with its own token.
OwnerMay(op) ==
    /\ op \in AgentOps
    /\ creator # None /\ live[creator] /\ mgr[creator] = owner
    /\ AgentLogic(stop[creator], PackOf(owner), RoomReach(owner, room[B]), op)

\* validateAppSession / the relay recheck, for a row or a socket.
SessionOk(s) ==
    /\ ex /\ s.lg = lg /\ (s.reg = reg \/ Bug("noCreatedAt"))
    /\ olive[s.u] /\ osid[s.u] = s.os
    /\ CanAccess(s.u)
AccessNow(s) ==
    ex /\ s.reg = reg /\ olive[s.u] /\ osid[s.u] = s.os /\ CanAccess(s.u)

\* isolationChanging: the switch works on the app, and no request starts,
\* stops, changes, moves or deletes it (refuseChanging, updateAppOwner).
Changing == sw.phase # "none"
\* Phases with no await before the next one: only their own step or a
\* restart (the server dies between two writes) may follow.
SameTurn == sw.phase \in {"moving", "ready", "leaving"}
\* appIdentityFromToken: an isolated app's token resolves to nothing.
TokOk == tok /\ (~iso \/ Bug("noIsoCheck"))
\* app-public.ts door = "open". Bug noSandboxProof: the record is enough.
\* Bug noClosedMark: an off that was not saved leaves the door open.
DoorOpen ==
    /\ ex /\ pub /\ iso /\ (~closed \/ Bug("noClosedMark"))
    /\ (running /\ unit = "iso") \/ Bug("noSandboxProof")
\* An app that stops ends its open connections.
StrangersOf(runs) == IF runs THEN ssocks ELSE {}

\* The PATCH guard of handlers/apps.ts for a caller agent `c` (None: a
\* human). `field`: "creator" (to `to`), "command" or "cwd".
PrivGuardOk(c, field, to) ==
    \/ c = None \/ Priv(c) \/ Bug("noPrivGuard")
    \/ /\ ~(field = "creator" /\ Priv(to))
       /\ ~(creator # None /\ Priv(creator))
\* The caller agent of a patch: an agent, or the app (its owner agent).
CallerAgent(by) == IF by = "app" THEN creator ELSE IF by \in {A, P} THEN by ELSE None
\* The caller may manage the app at all (stage 1, limits, guard).
MayManage(by) ==
    CASE by = "human" -> TRUE
      [] by = "app" -> running /\ TokOk /\ AppMay("manageApp")
      [] OTHER -> live[by] /\ mgr[by] = owner
                  /\ AgentLogic(stop[by], PackOf(owner), TRUE, "manageApp")

Step == n < MaxSteps /\ ~recheck /\ ~SameTurn
Bump == n' = n + 1

-----------------------------------------------------------------------------
(* Registry and supervisor *)

\* register (apps.ts POST): by the owner member, or by agent A for its
\* manager. A new createdAt; the label generation advances, except on an
\* older server, which derives the deleted app's again. `runs`: the install
\* starts it.
NewApp(by, runs) ==
    /\ ex' = TRUE /\ reg' = reg + 1
    /\ lg' = IF old THEN lg ELSE lg + 1
    /\ owner' = M
    /\ creator' = IF by = A THEN A ELSE None
    /\ running' = runs /\ tok' = TRUE
    /\ cmdBy' = [who |-> IF by = A THEN A ELSE "human",
                 priv |-> by = "human" \/ Priv(A), race |-> FALSE,
                 ownerAtSet |-> IF by = A THEN A ELSE None,
                 ownerPrivAtSet |-> by = A /\ Priv(A)]
    /\ cache' = [stop |-> stop[A], reach |-> by = A]
AppRow == <<ex, reg, lg, owner, creator, running, tok, cmdBy, cache>>
NotApp == <<passThrew, role, memLive, pack, grant, live, room, mgr, stop, rows,
            olive, osid, booted, old, downPending, patch, codes, socks,
            recheck, restarts, rollbacks>>
Register(by) ==
    /\ Step /\ ~ex /\ memLive[M]
    /\ by = "human" \/ (by = A /\ live[A] /\ mgr[A] = M
                        /\ AgentLogic(stop[A], PackOf(M), TRUE, "manageApp"))
    /\ NewApp(by, MayRunFor(M))
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, NotApp>>

\* The same with its wait (PublicOn): the route's check, then the folder
\* check awaits, then authorizeAgain and the install in one turn. A refusal
\* writes nothing. Bug noRegisterCheck: a member is not asked again.
RegisterAsk ==
    /\ Step /\ ~ex /\ booted /\ pend = NoPend /\ memLive[M] /\ MayRunFor(M)
    /\ pend' = [NoPend EXCEPT !.kind = "register"]
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<AppRow, NotApp, pub, iso, unit, closed, sw, ssocks, holds,
                   offLost, swKept>>
RegisterWrite ==
    /\ Step /\ pend.kind = "register"
    /\ pend' = NoPend
    /\ IF (memLive[M] /\ MayRunFor(M)) \/ Bug("noRegisterCheck")
       THEN NewApp("human", TRUE) /\ last' = NoEvent
       ELSE UNCHANGED AppRow /\ last' = [kind |-> "startRefused", at |-> "register"]
    /\ Bump
    /\ UNCHANGED <<NotApp, pub, iso, unit, closed, sw, ssocks, holds, offLost,
                   swKept>>

\* A host move (member-app-move.ts): appsLeave makes the app private, tears
\* it down and takes it out of its sandbox; the files move, and the manager
\* or the pack can change (SetManager, Pack); appsArrive installs an app that
\* ran, through the check of every start (startRefusal of
\* app-supervisor-router.ts, bug noArriveCheck).
Leave ==
    /\ Step /\ ~old /\ booted /\ ex /\ ~Changing /\ pend = NoPend
    /\ memLive[owner]
    /\ pend' = [kind |-> "move", ran |-> running]
    /\ running' = FALSE /\ ssocks' = {}
    /\ pub' = FALSE /\ iso' = FALSE /\ unit' = "plain" /\ closed' = FALSE
    /\ holds' = FALSE /\ offLost' = FALSE
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<NotApp, ex, reg, lg, owner, creator, tok, cmdBy, cache, sw,
                   swKept>>
Arrive ==
    /\ Step /\ pend.kind = "move"
    /\ pend' = NoPend /\ tok' = TRUE
    /\ running' = (pend.ran /\ (MayRunFor(owner) \/ Bug("noArriveCheck")))
    /\ last' = IF pend.ran /\ ~running'
               THEN [kind |-> "startRefused", at |-> "move"] ELSE NoEvent
    /\ Bump
    /\ UNCHANGED <<NotApp, ex, reg, lg, owner, creator, cmdBy, cache, pub, iso,
                   unit, closed, sw, ssocks, holds, offLost, swKept>>

\* delete: stop the unit, retire routes, purge codes and sessions
\* (invalidateAppRegistration, by label and generation), revoke the token,
\* then free the name. An older server knows no app-sessions.json.
Delete ==
    /\ Step /\ ex /\ ~Changing /\ pend.kind # "move"
    /\ ex' = FALSE /\ running' = FALSE /\ tok' = FALSE
    /\ rows' = IF old \/ Bug("noPurge") THEN rows ELSE {s \in rows : s.lg # lg}
    /\ codes' = IF Bug("noPurge") THEN codes ELSE {c \in codes : c.lg # lg}
    /\ socks' = IF Bug("noPurge") THEN socks ELSE {s \in socks : s.lg # lg}
    /\ patch' = NoPatch
    /\ last' = NoEvent /\ Bump
    /\ passThrew' = FALSE
    /\ pub' = FALSE /\ iso' = FALSE /\ unit' = "plain" /\ closed' = FALSE
    /\ sw' = NoSwitch /\ ssocks' = {} /\ holds' = FALSE /\ offLost' = FALSE
    /\ swKept' = FALSE
    /\ UNCHANGED <<pend, role, memLive, pack, grant, live, room, mgr, stop, reg, lg,
                   owner, creator, cmdBy, cache, olive, osid, booted, old,
                   downPending, recheck, restarts, rollbacks>>

\* start (refuseAppThatMayNotRun) and stop. StartApp also stands for the
\* boot start of an app whose record says it should run and that has no
\* unit (startWantedAppsAtBoot, office-apps.ts), and for the start of an app
\* that a failed move left down (putBackMovedApps): the guard is the same
\* appsMayRunFor, plus an owner with a member record.
StartApp ==
    /\ Step /\ ex /\ ~running /\ MayRunFor(owner) /\ ~Changing
    /\ pend.kind # "move"
    \* the pass over the units runs before the first request
    /\ PublicOn => booted
    /\ running' = TRUE /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, tok, cmdBy, cache, rows, olive, osid,
                   booted, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>
StopApp ==
    /\ Step /\ ex /\ running /\ ~Changing
    /\ running' = FALSE /\ ssocks' = {} /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pub, iso, unit, closed, sw, holds, offLost, swKept, pend, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, tok, cmdBy, cache, rows, olive, osid,
                   booted, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>

\* PATCH createdByAgentId: a live agent of the app owner; the privileged
\* guard. announceAppAudienceChanges follows (isomux-office.ts).
PatchCreator(by, to) ==
    /\ Step /\ ex /\ to \in {A, P} /\ to # creator /\ ~Changing
    /\ live[to] /\ mgr[to] = owner
    /\ MayManage(by)
    /\ PrivGuardOk(CallerAgent(by), "creator", to)
    /\ creator' = to /\ recheck' = TRUE
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, running, tok, cmdBy, cache, rows, olive, osid,
                   booted, old, downPending, patch, codes, socks, restarts,
                   rollbacks>>

\* PATCH command: no await between the guard and the write.
PatchCommand(by) ==
    /\ Step /\ ex /\ ~Changing /\ MayManage(by)
    /\ PrivGuardOk(CallerAgent(by), "command", None)
    /\ cmdBy' = [who |-> IF by = "app" THEN creator ELSE by,
                 priv |-> by = "human" \/ (CallerAgent(by) # None /\ Priv(CallerAgent(by))),
                 race |-> FALSE, ownerAtSet |-> creator,
                 ownerPrivAtSet |-> Priv(creator)]
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cache, rows, olive, osid,
                   booted, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>

\* PATCH cwd: the guard, then validateCwd and folderRefusal await, then the
\* record is read again and the guard runs again before the write.
PatchCwdGuard(by) ==
    /\ Step /\ ex /\ ~Changing /\ patch = NoPatch /\ MayManage(by)
    /\ PrivGuardOk(CallerAgent(by), "cwd", None)
    /\ patch' = [who |-> IF by = "app" THEN creator ELSE by,
                 priv |-> by = "human" \/ (CallerAgent(by) # None /\ Priv(CallerAgent(by))),
                 agent |-> CallerAgent(by), ownerAtSet |-> creator,
                 ownerPrivAtSet |-> Priv(creator)]
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, codes, socks, recheck,
                   restarts, rollbacks>>
\* The second guard reads the flags live. A refusal (403) writes nothing.
\* noCwdRecheck: the write skips the second guard.
PatchCwdWrite ==
    /\ Step /\ patch # NoPatch /\ ex /\ ~Changing
    /\ LET guardOk == PrivGuardOk(patch.agent, "cwd", None)
       IN IF guardOk \/ Bug("noCwdRecheck")
          THEN /\ cmdBy' = [who |-> patch.who,
                            priv |-> IF Bug("noCwdRecheck") THEN patch.priv
                                     ELSE patch.who = "human"
                                          \/ (patch.agent # None /\ Priv(patch.agent)),
                            race |-> ~guardOk,
                            ownerAtSet |-> patch.ownerAtSet,
                            ownerPrivAtSet |-> patch.ownerPrivAtSet]
               /\ last' = NoEvent
          ELSE /\ cmdBy' = cmdBy
               /\ last' = [kind |-> "cwdRefused"]
    /\ patch' = NoPatch /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cache, rows, olive, osid,
                   booted, old, downPending, codes, socks, recheck, restarts,
                   rollbacks>>

-----------------------------------------------------------------------------
(* Agents *)

\* setAccess (agent-manager.ts): the stop and the privileged flag in one
\* write, a new token. A member's pack caps the stop (ceiling "office").
SetAccess(x, s) ==
    /\ Step /\ x \in {A, P} /\ live[x] /\ s # stop[x]
    /\ PackOf(mgr[x]) # "none" => s \in {"chat", "office"}
    /\ stop' = [stop EXCEPT ![x] = s]
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks,
                   recheck, restarts, rollbacks>>

\* kill: the agent leaves the manager; its apps keep running.
\* announceAppAudienceChanges rechecks the sockets (bug noRecheckOnKill).
Kill(x) ==
    /\ Step /\ x \in {A, P} /\ live[x]
    /\ live' = [live EXCEPT ![x] = FALSE]
    /\ recheck' = ~Bug("noRecheckOnKill")
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, room, mgr, stop, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks,
                   restarts, rollbacks>>

Revive(x) ==
    /\ Step /\ x \in {A, P} /\ ~live[x] /\ memLive[mgr[x]]
    /\ live' = [live EXCEPT ![x] = TRUE] /\ recheck' = TRUE
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, room, mgr, stop, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks,
                   restarts, rollbacks>>

MoveRoom(x, r) ==
    /\ Step /\ x \in {A, P} /\ live[x] /\ room[x] # r
    /\ room' = [room EXCEPT ![x] = r] /\ recheck' = TRUE
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, mgr, stop, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks,
                   restarts, rollbacks>>

\* setManager + transferAgentManager: the apps the agent made that its old
\* manager owns move with it (moveAgentApps), then stopAppsThatMayNotRun.
\* `keep`: a host move whose new host cannot use the app's folder keeps the
\* app with the old manager (JudgedApp, agent-host-move.ts).
SetManager(x, to) ==
    /\ Step /\ x = A /\ live[x] /\ to \in {O, V} /\ to # mgr[x] /\ memLive[to]
    /\ mgr' = [mgr EXCEPT ![x] = to]
    /\ \E keep \in BOOLEAN :
       LET moves == ex /\ creator = x /\ owner = mgr[x] /\ ~keep /\ ~Changing
       IN /\ owner' = IF moves THEN to ELSE owner
          /\ running' = IF moves /\ ~MayRunFor(to) THEN FALSE ELSE running
    /\ ssocks' = StrangersOf(running')
    /\ recheck' = TRUE /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pub, iso, unit, closed, sw, holds, offLost, swKept, pend, passThrew, role, memLive, pack, grant, live, room, stop, ex, reg, lg,
                   creator, tok, cmdBy, cache, rows, olive, osid, booted, old,
                   downPending, patch, codes, socks, restarts, rollbacks>>

-----------------------------------------------------------------------------
(* Members *)

\* setAccess with a pack + afterMemberPackSaved: M's apps stop when the
\* pack has no apps write; moveMemberAgentsDown is async (MoveDown).
Pack(p) ==
    /\ Step /\ role = "member" /\ memLive[M] /\ p # pack
    /\ pack' = p
    /\ downPending' = (p # "none")
    /\ running' = IF owner = M /\ p # "none" /\ PackLevel(p, "apps") = 0
                  THEN FALSE ELSE running
    /\ ssocks' = StrangersOf(running')
    /\ recheck' = TRUE /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pub, iso, unit, closed, sw, holds, offLost, swKept, pend, passThrew, role, memLive, grant, live, room, mgr, stop, ex, reg, lg,
                   owner, creator, tok, cmdBy, cache, rows, olive, osid,
                   booted, old, patch, codes, socks, restarts, rollbacks>>

\* member-ceiling.ts moveMemberAgentsDown: M's agents above the ceiling.
MoveDown ==
    /\ Step /\ downPending
    /\ stop' = [x \in Agents |->
                  IF x # B /\ mgr[x] = M /\ PackOf(M) # "none"
                     /\ stop[x] \notin {"chat", "office"}
                  THEN "office" ELSE stop[x]]
    /\ downPending' = FALSE
    /\ last' = [kind |-> "moveDown", moved |-> \E x \in {A, P} :
                   mgr[x] = M /\ PackOf(M) # "none" /\ stop[x] \notin {"chat", "office"}]
    /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, patch, codes, socks, recheck, restarts,
                   rollbacks>>

\* An owner makes M a member (users update; announceAppAudienceChanges).
Demote ==
    /\ Step /\ role = "owner" /\ memLive[M]
    /\ role' = "member" /\ recheck' = TRUE /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, memLive, pack, grant, live, room, mgr, stop, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks,
                   restarts, rollbacks>>

SetRooms(u, rs) ==
    /\ Step /\ u \in {M, V} /\ memLive[u] /\ rs # grant[u]
    /\ grant' = [grant EXCEPT ![u] = rs] /\ recheck' = TRUE
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, live, room, mgr, stop, ex, reg, lg,
                   owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks,
                   restarts, rollbacks>>

\* users delete (office-users-routes.ts): live agents pass to the heir O
\* with the apps they made (transferAgentManager), killed agents pass too
\* (reassignKilledAgents); an app no live agent of the member made passes
\* stopped (passMemberAppsToHeir: stop, clear the run intent, then the
\* owner; a throw leaves it
\* with the member); the record goes, and an app still the member's stops
\* (stopAppsThatMayNotRun); the member's office sessions end
\* (evictSessionsForUserId, bug noEvict). An app in a switch keeps its owner
\* (updateAppOwner throws on both paths) and stops.
RemoveMember(u) ==
    /\ Step /\ u \in {M, V} /\ memLive[u]
    /\ mgr' = [x \in Agents |-> IF mgr[x] = u THEN O ELSE mgr[x]]
    /\ \E throws \in BOOLEAN :
       LET madeByLive == creator # None /\ live[creator] /\ mgr[creator] = u
           mine == ex /\ owner = u
           passStops == mine /\ ~madeByLive /\ ~throws /\ ~Bug("noPassApps")
                        /\ ~Changing
           passes == \/ mine /\ madeByLive /\ ~Bug("noMoveApps") /\ ~Changing
                     \/ passStops
           backstop == mine /\ ~passes /\ ~Bug("noBackstop") /\ ~GoneMayRun
       IN /\ owner' = IF passes THEN O ELSE owner
          /\ running' = IF passStops \/ backstop THEN FALSE ELSE running
          /\ passThrew' = (passThrew \/ (mine /\ ~madeByLive /\ throws /\ ~Changing))
          /\ swKept' = (swKept \/ (mine /\ Changing))
          /\ ssocks' = StrangersOf(running')
    /\ memLive' = [memLive EXCEPT ![u] = FALSE]
    /\ olive' = IF Bug("noEvict") THEN olive ELSE [olive EXCEPT ![u] = FALSE]
    /\ recheck' = TRUE /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pend, pub, iso, unit, closed, sw, holds, offLost, role, pack, grant, live, room, stop, ex, reg, lg, creator,
                   tok, cmdBy, cache, rows, osid, booted, old,
                   downPending, patch, codes, socks, restarts, rollbacks>>

-----------------------------------------------------------------------------
(* Office sessions, codes, app sessions, sockets *)

SignIn(u) ==
    /\ Step /\ memLive[u] /\ ~olive[u]
    /\ olive' = [olive EXCEPT ![u] = TRUE] /\ osid' = [osid EXCEPT ![u] = @ + 1]
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, booted,
                   old, downPending, patch, codes, socks, recheck, restarts,
                   rollbacks>>

\* A sign-out or a revoke: setOnSessionsChanged rechecks the sockets.
SignOut(u) ==
    /\ Step /\ olive[u]
    /\ olive' = [olive EXCEPT ![u] = FALSE] /\ recheck' = TRUE
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, osid,
                   booted, old, downPending, patch, codes, socks, restarts,
                   rollbacks>>

\* The session's idle or absolute limit passes: nobody calls back, so the
\* open sockets learn it at their next timer recheck.
Expire(u) ==
    /\ Step /\ olive[u]
    /\ olive' = [olive EXCEPT ![u] = FALSE]
    /\ socks' = {IF s.u = u THEN [s EXCEPT !.stale = TRUE] ELSE s : s \in socks}
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, osid,
                   booted, old, downPending, patch, codes, recheck, restarts,
                   rollbacks>>

\* handleAppMintRequest: a signed-in member who can access the app.
Mint(u) ==
    /\ Step /\ ~old /\ ex /\ olive[u] /\ CanAccess(u)
    /\ codes' = codes \cup {[u |-> u, os |-> osid[u], lg |-> lg, reg |-> reg]}
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, socks, recheck,
                   restarts, rollbacks>>

\* handleAppAuthRedeem: the code goes first; then its label and
\* generations, the office session (revalidateByHash, bug noLiveCheck) and
\* canAccess; the session row carries the live app's createdAt.
Redeem(c) ==
    /\ Step /\ ~old /\ c \in codes
    /\ codes' = codes \ {c}
    /\ IF /\ ex /\ (c.lg = lg \/ Bug("noGenCheck"))
          /\ (olive[c.u] /\ osid[c.u] = c.os) \/ Bug("noLiveCheck")
          /\ CanAccess(c.u)
       THEN /\ rows' = rows \cup {[u |-> c.u, os |-> c.os, lg |-> lg, reg |-> reg,
                                     mintReg |-> c.reg]}
            /\ last' = [kind |-> "redeem", sessionLive |-> olive[c.u] /\ osid[c.u] = c.os]
       ELSE rows' = rows /\ last' = NoEvent
    /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, olive, osid,
                   booted, old, downPending, patch, socks, recheck, restarts,
                   rollbacks>>

\* appHostAuthGate on each HTTP request: relayed only on a live session.
Http(s) ==
    /\ Step /\ ~old /\ s \in rows /\ SessionOk(s)
    /\ last' = [kind |-> "relay", same |-> s.reg = reg /\ s.mintReg = reg,
                access |-> AccessNow(s),
                stale |-> FALSE]
    /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>

\* A connection that lives longer than a step starts: appHostWsAuthGate at an
\* upgrade, appHostAuthGate at a request. The office then waits for the app.
Open(s, via) ==
    /\ Step /\ ~old /\ s \in rows /\ SessionOk(s)
    /\ socks' = socks \cup {[u |-> s.u, os |-> s.os, lg |-> s.lg, reg |-> s.reg,
                             mintReg |-> s.mintReg, stale |-> FALSE,
                             via |-> via, up |-> FALSE]}
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, recheck,
                   restarts, rollbacks>>

\* The app answers (its handshake, or its headers): relayWsToApp and
\* relayToApp ask the session again, then open the connection or refuse it
\* (bug noAskAtOpen: the server before task deccd025).
Connect(s) ==
    /\ Step /\ s \in socks /\ ~s.up
    /\ LET ok == SessionOk(s) \/ Bug("noAskAtOpen")
       IN /\ socks' = (socks \ {s}) \cup
                       (IF ok THEN {[s EXCEPT !.up = TRUE]} ELSE {})
          /\ last' = [kind |-> "connect", ok |-> ok]
    /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, recheck,
                   restarts, rollbacks>>

\* A frame relayed on an open socket, or a chunk of an open response.
Frame(s) ==
    /\ Step /\ s \in socks /\ s.up
    /\ last' = [kind |-> "frame", same |-> s.reg = reg /\ s.mintReg = reg,
                access |-> AccessNow(s),
                stale |-> s.stale, via |-> s.via]
    /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>

\* A stranger's socket at its recheck: its registration, and the door again
\* (bug noDoorRecheck).
StrangerSockOk(s) ==
    ex /\ s.lg = lg /\ s.reg = reg /\ (DoorOpen \/ Bug("noDoorRecheck"))

\* recheckOpenAppConnections: after a step that announces (in the same turn),
\* or on the 30 s timer. An HTTP request is on the list from its start, a
\* socket only once the app answered (then Connect asks). Bug noHttpRecheck:
\* no HTTP request is on it (the server before task deccd025).
Passed(s) ==
    \/ s.via = "ws" /\ ~s.up
    \/ s.via = "http" /\ Bug("noHttpRecheck")
Ended == {s \in socks : ~SessionOk(s) /\ ~Passed(s)}
Recheck ==
    /\ n < MaxSteps /\ ~SameTurn
    /\ socks' = socks \ Ended
    /\ ssocks' = {s \in ssocks : StrangerSockOk(s)}
    /\ recheck' = FALSE
    /\ last' = [kind |-> "recheck", closed |-> {s.via : s \in {k \in Ended : k.up}},
                strangers |-> \E s \in ssocks' : ~(DoorOpen /\ s.reg = reg)]
    /\ Bump
    /\ UNCHANGED <<pub, iso, unit, closed, sw, holds, offLost, swKept, pend, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, restarts,
                   rollbacks>>

\* A call of the app's server to the office API with its token.
AppCall(op) ==
    /\ Step /\ ~old /\ ex /\ running /\ TokOk
    /\ last' = [kind |-> "call", op |-> op, ok |-> AppMay(op),
                within |-> AppBaseMay(op) \/ OwnerMay(op),
                reach |-> ReachNow, booted |-> booted,
                liveReach |-> Match /\ creator # None /\ live[creator] /\ booted,
                privReach |-> ReachNow /\ StopUsed = "privileged",
                codeOk |-> cmdBy.who \in {"human", creator} \/ cmdBy.priv,
                race |-> cmdBy.race, boxed |-> iso \/ unit = "iso",
                promoted |-> ~cmdBy.ownerPrivAtSet \/ cmdBy.ownerAtSet # creator,
                cut |-> /\ ReachNow /\ op \in AgentOps /\ StopUsed \in Below
                        /\ AgentLogic("standard", AppPack, RoomReach(owner, room[B]), op)]
    /\ Bump
    /\ UNCHANGED <<pubVars, passThrew, role, memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, booted, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>

-----------------------------------------------------------------------------
(* Restarts *)

\* The server stops and starts: codes and sockets go, a PATCH in flight is
\* cut, the resolver is unset until Boot. Tokens, rows and units stay. A
\* restart may go to an older server, and the next one back. A switch is cut
\* where it is, also between two of its writes, and the private marks go: an
\* off that was not saved is forgotten.
Restart ==
    /\ n < MaxSteps /\ restarts < MaxRestart
    /\ booted' = FALSE /\ codes' = {} /\ socks' = {} /\ patch' = NoPatch
    /\ recheck' = FALSE
    /\ \/ old /\ old' = FALSE /\ rollbacks' = rollbacks
       \/ ~old /\ old' = FALSE /\ rollbacks' = rollbacks
       \/ ~old /\ rollbacks < MaxRollback /\ old' = TRUE /\ rollbacks' = rollbacks + 1
    /\ restarts' = restarts + 1 /\ last' = NoEvent /\ Bump
    /\ sw' = NoSwitch /\ closed' = FALSE /\ ssocks' = {} /\ pend' = NoPend
    /\ offLost' = (offLost \/ (closed /\ pub))
    /\ UNCHANGED <<pub, iso, unit, holds, swKept, passThrew, role, memLive, pack,
                   grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, running, tok, cmdBy, cache, rows, olive,
                   osid, downPending>>

\* setAppOwnerAgentResolver in the office's construction. With public apps
\* also the boot passes: reconcileAppIsolation (a unit that is not of the
\* record's kind is written again while the app is stopped; an isolated app
\* that may not run isolated now stays stopped, and an app whose owner may
\* not run apps gets its unit and no start, bug noBootStartCheck) and
\* reconcileAppTokens. `again`: an update changed the settings of the sandbox,
\* so an isolated app's unit is written again, and the app starts when it ran
\* or its record says it should. The stop sweep comes before the passes. An
\* older server knows no isolated app: its token pass gives every app a
\* token and writes a plain unit for one whose unit does not carry it.
Boot ==
    /\ Step /\ ~booted
    /\ booted' = TRUE /\ Bump
    /\ IF ~(PublicOn /\ ex)
       THEN UNCHANGED <<running, tok, unit>> /\ last' = NoEvent
       ELSE IF old
       THEN /\ unit' = "plain" /\ tok' = TRUE /\ UNCHANGED running
            /\ last' = NoEvent
       ELSE \E again \in BOOLEAN :
            LET kind == IF iso THEN "iso" ELSE "plain"
                writes == ~Bug("noBootPass") /\ (unit # kind \/ (again /\ iso))
                may == MayRunFor(owner) \/ Bug("noBootStartCheck")
            IN /\ unit' = IF Bug("noBootPass") THEN unit ELSE kind
               /\ tok' = ~iso
               /\ running' \in IF writes THEN {FALSE, may}
                               ELSE IF unit = kind THEN {running, running /\ ~iso}
                               ELSE {running}
               /\ last' = IF writes /\ ~may
                          THEN [kind |-> "startRefused", at |-> "boot"]
                          ELSE NoEvent
    /\ ssocks' = StrangersOf(running')
    /\ UNCHANGED <<pub, iso, closed, sw, holds, offLost, swKept, pend, passThrew, role,
                   memLive, pack, grant, live, room, mgr, stop, ex, reg,
                   lg, owner, creator, cmdBy, cache, rows, olive,
                   osid, old, downPending, patch, codes, socks, recheck,
                   restarts, rollbacks>>

-----------------------------------------------------------------------------
(* Public apps (app-public.ts, app-isolation.ts) *)

\* What no step of the switch or of a stranger touches.
PubRest == <<pend, passThrew, swKept, role, memLive, pack, grant, live, room, mgr, stop,
             ex, reg, lg, owner, creator, cmdBy, cache, rows, olive, osid, booted,
             old, downPending, patch, codes, socks, recheck, restarts, rollbacks>>

\* The publisher as authorizeAgain reads them: a live office owner on the
\* session that asked.
CallerOk == /\ memLive[sw.by] /\ RoleOf(sw.by) = "owner"
            /\ olive[sw.by] /\ osid[sw.by] = sw.os

\* publish up to its first wait (the probe of the sandbox): an office owner,
\* the app runs, no switch works on it.
Publish(u) ==
    /\ Step /\ ~old /\ booted /\ ex /\ running /\ ~Changing
    /\ memLive[u] /\ RoleOf(u) = "owner" /\ olive[u]
    /\ ~(pub /\ iso /\ ~closed)
    /\ sw' = [phase |-> "probe", by |-> u, os |-> osid[u], was |-> iso,
              ran |-> FALSE, off |-> FALSE]
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<PubRest, running, tok, pub, iso, unit, closed, ssocks, holds, offLost>>

\* The probe answers: no, or the move in begins (stop, then the record).
\* An app that is isolated already has no move.
Probed ==
    /\ Step /\ sw.phase = "probe"
    /\ \/ /\ sw' = NoSwitch /\ last' = [kind |-> "publishStopped", why |-> "probe"]
          /\ UNCHANGED <<running, iso, ssocks>>
       \/ /\ iso /\ sw' = [sw EXCEPT !.phase = "ready"] /\ last' = NoEvent
          /\ UNCHANGED <<running, iso, ssocks>>
       \/ /\ ~iso /\ sw' = [sw EXCEPT !.phase = "moving", !.ran = running]
          /\ running' = FALSE /\ iso' = TRUE /\ ssocks' = {} /\ last' = NoEvent
    /\ Bump
    /\ UNCHANGED <<PubRest, tok, pub, unit, closed, holds, offLost>>

\* The rest of the move in: the token goes, the unit is written, and an app
\* that ran starts and is watched. Its owner may run it: the office stops
\* the apps of one who may not in the same step (StartCheck).
MoveIn ==
    /\ sw.phase = "moving"
    /\ tok' = Bug("keepToken") /\ unit' = "iso" /\ running' = sw.ran
    /\ sw' = [sw EXCEPT !.phase = IF sw.ran THEN "watch" ELSE "ready"]
    /\ last' = NoEvent
    /\ UNCHANGED <<PubRest, n, pub, iso, closed, ssocks, holds, offLost>>

\* The first writes of a move out: the app stops, its record is plain.
Out(why) ==
    /\ sw' = [sw EXCEPT !.phase = "leaving"]
    /\ running' = FALSE /\ iso' = FALSE /\ ssocks' = {}
    /\ last' = [kind |-> "publishStopped", why |-> why]

\* The watch ends: the app ran in its sandbox for all of it, or it did not
\* (it failed, or the office stopped it) and the switch is undone.
Watched ==
    /\ Step /\ sw.phase = "watch"
    /\ \/ /\ running /\ sw' = [sw EXCEPT !.phase = "ready"] /\ last' = NoEvent
          /\ UNCHANGED <<running, iso, ssocks>>
       \/ Out("watch")
    /\ Bump
    /\ UNCHANGED <<PubRest, tok, pub, unit, closed, holds, offLost>>

\* The rest of a move out: the plain unit, a new token, and the start of an
\* app that ran, if its owner may run apps (refuseStart, bug noStartCheck).
MoveOut ==
    /\ sw.phase = "leaving"
    /\ unit' = "plain" /\ tok' = TRUE
    /\ running' = (sw.ran /\ (MayRunFor(owner) \/ Bug("noStartCheck")))
    /\ sw' = NoSwitch
    /\ last' = [kind |-> "movedOut", refused |-> sw.ran /\ ~MayRunFor(owner)]
    /\ UNCHANGED <<PubRest, n, pub, iso, closed, ssocks, holds, offLost>>

\* publish after its wait, in one turn: an off that came during it, the proof
\* of the sandbox, the caller again, then the write, which may fail. An app
\* that was isolated before stays in its sandbox on a no.
Undo(why) ==
    IF sw.was
    THEN /\ sw' = NoSwitch /\ last' = [kind |-> "publishStopped", why |-> why]
         /\ UNCHANGED <<running, iso, ssocks>>
    ELSE /\ sw' = [sw EXCEPT !.phase = "leaving", !.ran = running]
         /\ running' = FALSE /\ iso' = FALSE /\ ssocks' = {}
         /\ last' = [kind |-> "publishStopped", why |-> why]
PublishWrite ==
    /\ sw.phase = "ready"
    /\ IF sw.off /\ ~Bug("noOffCheck")
       THEN /\ sw' = [sw EXCEPT !.phase = "leaving", !.ran = running]
            /\ running' = FALSE /\ iso' = FALSE /\ ssocks' = {}
            /\ last' = [kind |-> "publishStopped", why |-> "off"]
            /\ UNCHANGED <<pub, closed, holds, offLost>>
       ELSE \/ /\ Undo("proof") /\ UNCHANGED <<pub, closed, holds, offLost>>
            \/ /\ (running /\ unit = "iso") \/ Bug("noSandboxProof")
               /\ ~CallerOk /\ ~Bug("noPublishRecheck")
               /\ Undo("caller") /\ UNCHANGED <<pub, closed, holds, offLost>>
            \/ /\ (running /\ unit = "iso") \/ Bug("noSandboxProof")
               /\ CallerOk \/ Bug("noPublishRecheck")
               /\ \/ /\ Undo("save") /\ UNCHANGED <<pub, closed, holds, offLost>>
                  \/ /\ pub' = TRUE /\ closed' = FALSE /\ offLost' = FALSE
                     /\ holds' = ~sw.off
                     /\ sw' = NoSwitch
                     /\ last' = [kind |-> "publish", byOwner |-> CallerOk]
                     /\ UNCHANGED <<running, iso, ssocks>>
    /\ UNCHANGED <<PubRest, n, tok, unit>>

\* unpublish, by any member who may change the app: the private mark, the
\* cut of the strangers, the write (which may fail: the app is private in
\* this process only, and stays in its sandbox), then the move out. A
\* running publish sees the off when its wait ends. A move out may fail and
\* leave the app private in its sandbox.
Unpublish ==
    /\ Step /\ ~old /\ booted /\ ex /\ (pub \/ iso \/ Changing)
    /\ closed' = TRUE /\ holds' = FALSE /\ offLost' = FALSE
    /\ \E saved, moves \in BOOLEAN :
         /\ ~pub => saved
         /\ pub' = (pub /\ ~saved)
         /\ IF saved /\ iso /\ ~Changing /\ moves
            THEN /\ sw' = [NoSwitch EXCEPT !.phase = "leaving", !.ran = running]
                 /\ running' = FALSE /\ iso' = FALSE /\ ssocks' = {}
            ELSE /\ sw' = IF Changing THEN [sw EXCEPT !.off = TRUE] ELSE sw
                 /\ ssocks' = IF Bug("noCutAtOff") THEN ssocks ELSE {}
                 /\ UNCHANGED <<running, iso>>
         /\ last' = [kind |-> "off", saved |-> saved]
    /\ Bump
    /\ UNCHANGED <<PubRest, tok, unit>>

\* What a stranger's request or frame reached.
Reached(k, r) ==
    [kind |-> k, same |-> r = reg, boxed |-> unit = "iso", holds |-> holds,
     lost |-> offLost]
\* strangerAnswer on each HTTP request, and at the upgrade of a socket.
StrangerHttp ==
    /\ Step /\ ~old /\ DoorOpen /\ running
    /\ last' = Reached("stranger", reg) /\ Bump
    /\ UNCHANGED <<PubRest, running, tok, pubVars>>
StrangerOpen ==
    /\ Step /\ ~old /\ DoorOpen /\ running
    /\ ssocks' = ssocks \cup {[lg |-> lg, reg |-> reg]}
    /\ last' = NoEvent /\ Bump
    /\ UNCHANGED <<PubRest, running, tok, pub, iso, unit, closed, sw, holds, offLost>>
StrangerFrame(s) ==
    /\ Step /\ s \in ssocks /\ running
    /\ last' = Reached("strangerFrame", s.reg) /\ Bump
    /\ UNCHANGED <<PubRest, running, tok, pubVars>>

\* The base model: no public apps.
BaseNext ==
    \/ \E by \in {"human", A} : Register(by)
    \/ Delete \/ StartApp \/ StopApp
    \/ \E by \in {"human", "app", A, P}, to \in {A, P} : PatchCreator(by, to)
    \/ \E by \in {"human", "app", A, P} : PatchCommand(by)
    \/ \E by \in {"human", "app", A, P} : PatchCwdGuard(by)
    \/ PatchCwdWrite
    \/ \E x \in {A, P}, s \in Stops : SetAccess(x, s)
    \/ \E x \in {A, P} : Kill(x)
    \/ \E x \in {A, P} : Revive(x)
    \/ \E x \in {A, P}, r \in Rooms : MoveRoom(x, r)
    \/ \E to \in {O, V} : SetManager(A, to)
    \/ \E p \in Packs : Pack(p)
    \/ MoveDown \/ Demote
    \/ \E u \in {M, V}, rs \in SUBSET Rooms : SetRooms(u, rs)
    \/ \E u \in {M, V} : RemoveMember(u)
    \/ \E u \in Members : SignIn(u)
    \/ \E u \in Members : SignOut(u)
    \/ \E u \in Members : Expire(u)
    \/ \E u \in Members : Mint(u)
    \/ \E c \in codes : Redeem(c)
    \/ \E s \in rows : Http(s)
    \/ \E s \in rows, via \in {"ws", "http"} : Open(s, via)
    \/ \E s \in socks : Connect(s)
    \/ \E s \in socks : Frame(s)
    \/ Recheck
    \/ \E op \in AppOps : AppCall(op)
    \/ Restart \/ Boot

\* With public apps: the switch, the strangers, and the steps that change who
\* owns the app, whether it runs, or who may publish it. Rooms, the slider,
\* PATCH, codes and app sessions touch none of that, and AppsBase has them.
PublicNext ==
    \/ RegisterAsk \/ RegisterWrite \/ Leave \/ Arrive
    \/ Delete \/ StartApp \/ StopApp
    \/ Kill(A)
    \/ \E to \in {O, V} : SetManager(A, to)
    \/ \E p \in Packs : Pack(p)
    \/ Demote \/ RemoveMember(M)
    \/ \E u \in {O, M} : SignIn(u) \/ SignOut(u) \/ Expire(u) \/ Publish(u)
    \/ Recheck
    \/ \E op \in {"ask", "manageApp"} : AppCall(op)
    \/ Restart \/ Boot
    \/ Probed \/ MoveIn \/ Watched \/ PublishWrite \/ MoveOut \/ Unpublish
    \/ StrangerHttp \/ StrangerOpen
    \/ \E s \in ssocks : StrangerFrame(s)

Spec == Init /\ [][BaseNext]_vars
\* The spec of the configs with PublicOn.
PublicSpec == Init /\ [][PublicNext]_vars

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ role \in {"owner", "member"} /\ pack \in AllPacks
    /\ stop \in [Agents -> AllStops] /\ mgr \in [Agents -> Members]
    /\ owner \in Members /\ creator \in {None, A, P}
    /\ pend.kind \in {"none", "register", "move"}

\* An allowed app call is one of the app's own (cut by its live owner's
\* pack), or one its owner agent may make now with its own token.
AppWithinOwner ==
    last.kind = "call" /\ last.ok => last.within

\* An app call with privileged reach runs a command and cwd set by a human,
\* a privileged agent, or the owner agent itself. laterPromotion excuses
\* only a command set while the app's owner agent then was not Privileged
\* (or was another agent): a human promoted it, or pointed the app at a
\* privileged agent, later.
PrivReachHumanCode ==
    last.kind = "call" /\ last.ok /\ last.privReach =>
        \/ last.codeOk
        \/ Gap("laterPromotion") /\ ~last.race /\ last.promoted

\* A relayed request or frame carries an app session, and a code, minted for
\* this registration.
SessionOnlyThatApp ==
    last.kind \in {"relay", "frame"} => last.same

\* A relayed request or frame belongs to a member whose office session is
\* live and who can access the app now. A frame may trail an expiry until
\* the socket's next timer recheck (ExpiryExcused).
RelayOnlyWithAccess ==
    /\ last.kind = "relay" => last.access
    /\ last.kind = "frame" => last.access \/ (ExpiryExcused /\ last.stale)

\* An app session starts only for a live office session.
SessionRowsLive == last.kind = "redeem" => last.sessionLive

\* A removed member has no office session and no open connection (a socket
\* that still waits for the app is refused at Connect), and no app of theirs
\* runs.
KilledOrRemovedEnds ==
    ~recheck => \A u \in {M, V} : ~memLive[u] =>
        /\ ~olive[u]
        /\ \A s \in socks : s.u = u => s.via = "ws" /\ ~s.up
        /\ ~(ex /\ running /\ owner = u)

\* A removed member owns no app: each passed to the heir, unless its pass
\* threw or a switch worked on it at the removal (then KilledOrRemovedEnds:
\* it is stopped).
RemovedOwnsNothing ==
    \A u \in {M, V} : ~memLive[u] => ~(ex /\ owner = u) \/ passThrew \/ swKept

\* Before Boot no app call has owner reach; after it, the reach is the live
\* owner agent's (registry, agents, members), nothing cached.
RestartNoWiden ==
    last.kind = "call" =>
        /\ ~last.booted => ~last.reach
        /\ last.reach => last.liveReach

\* A deleted registration has no token, no unit, no code and no socket
\* (its rows: SessionOnlyThatApp).
DeleteEnds ==
    ~ex => ~tok /\ ~running /\ codes = {} /\ socks = {} /\ ssocks = {}

\* A stranger's request or frame reaches only this registration, in its
\* sandbox, while an office owner's publish holds. An off whose save failed
\* is forgotten by a restart (the refusal says so); a new off, a publish or
\* a delete ends that excuse.
StrangerOnlyPublic ==
    last.kind \in {"stranger", "strangerFrame"} =>
        last.same /\ last.boxed /\ (last.holds \/ last.lost)

\* At the write that opens an app, its publisher is a live office owner on a
\* live session.
PublishByOwner == last.kind = "publish" => last.byOwner

\* An app in its sandbox, or whose record says so, has no office call.
SandboxNoCalls == last.kind = "call" => ~last.boxed

\* Once the boot passes ran, a running app is of the kind its record says:
\* no plain process under a record that says isolated.
UnitFitsRecord ==
    booted /\ ~old /\ ex /\ running => (unit = "iso") = iso

\* No app runs whose owner may not run apps.
OnlyWhoMayRun == ~recheck /\ ex /\ running => MayRunFor(owner)

\* A recheck leaves no stranger's socket open that the door would refuse.
StrangersRechecked == last.kind = "recheck" => ~last.strangers

-----------------------------------------------------------------------------
(* Witnesses: each must be violated (check.sh), so its step is reachable. *)

W_CallOwnerReach == ~(last.kind = "call" /\ last.ok /\ last.reach /\ last.op \in AgentOps)
W_CallBase == ~(last.kind = "call" /\ last.ok /\ ~last.reach)
W_PrivCall == ~(last.kind = "call" /\ last.ok /\ last.privReach /\ last.codeOk)
W_Redeem == ~(last.kind = "redeem")
W_Relay == ~(last.kind = "relay")
W_Frame == ~(last.kind = "frame" /\ last.access /\ last.via = "ws")
W_HttpFrame == ~(last.kind = "frame" /\ last.access /\ last.via = "http")
\* The ask after the app's answer refuses a connection.
W_ConnectRefused == ~(last.kind = "connect" /\ ~last.ok)
\* The expiry excuse of RelayOnlyWithAccess is reached.
W_StaleFrame == ~(last.kind = "frame" /\ last.stale /\ ~last.access)
W_RecheckCloses == ~(last.kind = "recheck" /\ "ws" \in last.closed)
W_RecheckEndsHttp == ~(last.kind = "recheck" /\ "http" \in last.closed)
W_RolledBack == ~(rollbacks > 0 /\ ex /\ reg > 1 /\ ~old)
W_HeirApp == ~(ex /\ owner = O)
W_PreBootCall == ~(last.kind = "call" /\ ~last.booted)
W_MovedDown == ~(last.kind = "moveDown" /\ last.moved)
\* The owner agent's limits refuse a call it could make at Standard.
W_SliderCut == ~(last.kind = "call" /\ ~last.ok /\ last.cut)
\* Each excuse of AppWithinOwner, PrivReachHumanCode and
\* KilledOrRemovedEnds is reached.
\* An app no live agent made passed to the heir stopped; a pass that threw
\* left the app with the removed member, stopped.
W_PassedStopped == ~(ex /\ owner = O /\ creator = None /\ ~running)
W_PassThrew == ~(ex /\ passThrew /\ ~memLive[owner] /\ ~running)
\* A host move kept the app with the old manager, and it runs on.
W_KeptApp == ~(ex /\ running /\ creator # None /\ mgr[creator] # owner)
W_LaterPromotion == ~(last.kind = "call" /\ last.ok /\ last.privReach
                      /\ ~last.codeOk /\ ~last.race /\ last.promoted)
\* The second guard of a PATCH cwd refuses.
W_CwdRefused == ~(last.kind = "cwdRefused")
\* Public apps: a stranger's request and frame, each way a publish stops, a
\* start that the undo refuses, an app public again after a restart whose off
\* was not saved, an app that a switch kept with a removed member, and a
\* plain unit of an older server that the boot pass writes again.
W_Stranger == ~(last.kind = "stranger" /\ last.holds)
W_StrangerFrame == ~(last.kind = "strangerFrame" /\ last.holds)
W_StoppedByOff == ~(last.kind = "publishStopped" /\ last.why = "off")
W_StoppedByCaller == ~(last.kind = "publishStopped" /\ last.why = "caller")
W_StartRefused == ~(last.kind = "movedOut" /\ last.refused)
W_OffForgotten == ~(last.kind = "stranger" /\ ~last.holds)
\* Each start that a check refuses because the owner may not run apps.
W_RegisterRefused == ~(last.kind = "startRefused" /\ last.at = "register")
W_BootStartRefused == ~(last.kind = "startRefused" /\ last.at = "boot")
W_ArriveRefused == ~(last.kind = "startRefused" /\ last.at = "move")
W_SwitchKept == ~(ex /\ swKept /\ ~memLive[owner] /\ ~passThrew)
W_PlainUnit == ~(ex /\ iso /\ unit = "plain" /\ running /\ ~old)
=============================================================================
