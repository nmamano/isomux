-------------------------------- MODULE Chat ---------------------------------
(***************************************************************************)
(* Room chat and 1:1 chats between members: who reads, writes, changes    *)
(* and gets a push of which message, after room, grant, pack, role,       *)
(* agent and member changes. README.md says what the model holds and what *)
(* it leaves out.                                                          *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Members,        \* {O, M, V}
    O, M, V,        \* O: the office owner (the heir); M: an owner at the
                    \* start (so that a demotion exists); V: a member
    Agents,         \* {A, B}
    A, B,           \* A: M's agent in R1 at Standard; B: V's agent in R2,
                    \* Privileged
    Rooms,          \* {L, R1, R2}
    L, R1, R2,      \* L is the lobby; R1 and R2 can close
    TokLimited,     \* the members whose API token is room-limited
    TokRooms,       \* the rooms of a room-limited token
    PackChoices,    \* the <<membersChat, directMessages>> levels SetPack sets
    Groups,         \* the step groups of the run: "room", "dm"
    MaxSteps,       \* steps in a run
    MaxPosts,       \* room chat posts in a run
    MaxDms,         \* 1:1 messages in a run
    ExpiryExcused,  \* TRUE: a push to a socket whose session expired is
                    \* excused until that socket's next frame (the window)
    Bugs,           \* defects put back (README "Mutants")
    KnownGaps,      \* gaps the board tracks; a property excuses only these
    Ablate          \* exemptions taken out of a property (README "Ablations")

\* BEGIN CONFORMANCE
\* authorizeRoute (server/routes/executor.ts) on every route of
\* roomChat.*, membersChat.* and memberDms.* (server/routes/table.ts), for
\* an identity of a member with a pack (withMemberPack): <<scope, area,
\* level, op level>> allowed. scope: the member's session ("user"), API
\* token ("api"), or agent at its stop. level: the pack's level of the
\* route's area, "none" when the pack lacks it, "full" with no pack (an
\* owner, or a member with no pack). op level: the route's tokenArea level.
\* An app or a schedule run passes no chat route (CHATLESS_SCOPES).
ROUTE_GATE == {
    <<"api", "directMessages", "full", "read">>,
    <<"api", "directMessages", "full", "write">>,
    <<"api", "directMessages", "read", "read">>,
    <<"api", "directMessages", "write", "read">>,
    <<"api", "directMessages", "write", "write">>,
    <<"api", "membersChat", "full", "read">>,
    <<"api", "membersChat", "full", "write">>,
    <<"api", "membersChat", "read", "read">>,
    <<"api", "membersChat", "write", "read">>,
    <<"api", "membersChat", "write", "write">>,
    <<"privileged", "directMessages", "full", "read">>,
    <<"privileged", "directMessages", "full", "write">>,
    <<"privileged", "directMessages", "read", "read">>,
    <<"privileged", "directMessages", "write", "read">>,
    <<"privileged", "directMessages", "write", "write">>,
    <<"privileged", "membersChat", "full", "read">>,
    <<"privileged", "membersChat", "full", "write">>,
    <<"privileged", "membersChat", "read", "read">>,
    <<"privileged", "membersChat", "write", "read">>,
    <<"privileged", "membersChat", "write", "write">>,
    <<"standard", "membersChat", "full", "read">>,
    <<"standard", "membersChat", "full", "write">>,
    <<"standard", "membersChat", "read", "read">>,
    <<"standard", "membersChat", "write", "read">>,
    <<"standard", "membersChat", "write", "write">>,
    <<"user", "directMessages", "full", "read">>,
    <<"user", "directMessages", "full", "write">>,
    <<"user", "directMessages", "read", "read">>,
    <<"user", "directMessages", "write", "read">>,
    <<"user", "directMessages", "write", "write">>,
    <<"user", "membersChat", "full", "read">>,
    <<"user", "membersChat", "full", "write">>,
    <<"user", "membersChat", "read", "read">>,
    <<"user", "membersChat", "write", "read">>,
    <<"user", "membersChat", "write", "write">>
}
\* The identity scopes that pass no chat route at any level.
CHATLESS_SCOPES == {"app", "cron-run"}
\* The model's op per route: <<op, method, path, area, level>>. The nine
\* /api/members-chat routes are the lobby's room chat (the same handlers,
\* roomId = the lobby) and decide as the roomChat route of the same op.
OP_ROUTES == {
    <<"roomRead", "GET", "/api/rooms/:roomId/chat", "membersChat", "read">>,
    <<"roomPost", "POST", "/api/rooms/:roomId/chat", "membersChat", "write">>,
    <<"roomPin", "PUT", "/api/rooms/:roomId/chat/:id/pin", "membersChat", "write">>,
    <<"roomThumbs", "PUT", "/api/rooms/:roomId/chat/:id/thumbs-up", "membersChat", "write">>,
    <<"roomEdit", "PATCH", "/api/rooms/:roomId/chat/:id", "membersChat", "write">>,
    <<"roomDelete", "DELETE", "/api/rooms/:roomId/chat/:id", "membersChat", "write">>,
    <<"roomMarkRead", "POST", "/api/rooms/:roomId/chat/read", "membersChat", "write">>,
    <<"roomUpload", "POST", "/api/rooms/:roomId/chat/uploads", "membersChat", "write">>,
    <<"roomFile", "GET", "/api/rooms/:roomId/chat/files/:filename", "membersChat", "read">>,
    <<"dmList", "GET", "/api/member-chats", "directMessages", "read">>,
    <<"dmRead", "GET", "/api/users/:username/chat", "directMessages", "read">>,
    <<"dmPost", "POST", "/api/users/:username/chat", "directMessages", "write">>,
    <<"dmThumbs", "PUT", "/api/users/:username/chat/:id/thumbs-up", "directMessages", "write">>,
    <<"dmEdit", "PATCH", "/api/users/:username/chat/:id", "directMessages", "write">>,
    <<"dmDelete", "DELETE", "/api/users/:username/chat/:id", "directMessages", "write">>,
    <<"dmMarkRead", "POST", "/api/users/:username/chat/read", "directMessages", "write">>,
    <<"dmUpload", "POST", "/api/users/:username/chat/uploads", "directMessages", "write">>,
    <<"dmFile", "GET", "/api/users/:username/chat/files/:filename", "directMessages", "read">>
}
\* roomChatReach (server/routes/handlers/members-chat.ts) on an open room:
\* <<room-bound, lobby, room access, in room>> allowed. room-bound: an agent
\* that is not privileged (isRoomBoundAgent); room access: the guard's
\* hasRoomAccess; in room: the agent's live room is this room (always "F"
\* for an identity that is not room-bound).
ROOM_REACH == {
    <<"T", "T", "T", "T">>,
    <<"T", "T", "F", "T">>,
    <<"T", "F", "T", "T">>,
    <<"F", "T", "T", "F">>,
    <<"F", "T", "F", "F">>,
    <<"F", "F", "T", "F">>
}
\* roomChatReach on a closed or unknown room: the status, for every
\* identity, office owners too.
ROOM_CLOSED_STATUS == "404"
\* roomAccess use "guard" (server/policy/rooms.ts, the guard's
\* hasRoomAccess) for an identity with a live user record: <<owner,
\* granted, grantedAll, lobby, token-limited, in token rooms>> allowed.
\* granted: the room is in the member's grants; grantedAll: every live room
\* but the lobby is.
ROOM_ACCESS_GUARD == {
    <<"T", "F", "T", "T", "T", "T">>,
    <<"T", "F", "T", "T", "F", "F">>,
    <<"T", "F", "F", "T", "T", "T">>,
    <<"T", "F", "F", "T", "F", "F">>,
    <<"T", "T", "T", "F", "T", "T">>,
    <<"T", "T", "T", "F", "F", "F">>,
    <<"T", "T", "F", "F", "T", "T">>,
    <<"T", "T", "F", "F", "F", "F">>,
    <<"T", "F", "F", "F", "T", "T">>,
    <<"T", "F", "F", "F", "F", "F">>,
    <<"F", "F", "T", "T", "T", "T">>,
    <<"F", "F", "T", "T", "F", "F">>,
    <<"F", "F", "F", "T", "T", "T">>,
    <<"F", "F", "F", "T", "F", "F">>,
    <<"F", "T", "T", "F", "T", "T">>,
    <<"F", "T", "T", "F", "F", "F">>,
    <<"F", "T", "F", "F", "T", "T">>,
    <<"F", "T", "F", "F", "F", "F">>
}
\* roomAccess use "room" (canAccess in server/isomux-office.ts, which
\* sessionsForRoomAccess reads for each socket of a room_chat_* event) with
\* a live user record: <<owner, granted, lobby>> allowed.
ROOM_ACCESS_ROOM == {
    <<"T", "F", "T">>,
    <<"T", "T", "F">>,
    <<"T", "F", "F">>,
    <<"F", "F", "T">>,
    <<"F", "T", "F">>
}
\* canAccess with no user record (a removed member's socket), for the lobby
\* and for any other room.
NO_USER_ROOM_ACCESS == "F"
\* hasOfficeOwnerReach (server/identity/guards.ts), the isOwner of the room
\* chat delete: <<scope, the member is an office owner, room-limited
\* token>> allowed.
OWNER_REACH == {
    <<"user", "T", "F">>,
    <<"api", "T", "F">>,
    <<"standard", "T", "F">>,
    <<"privileged", "T", "F">>
}
\* chatEditAllowed, chatDeleteAllowed and dmChangeAllowed
\* (server/policy/records.ts, rules/record.cedar): <<action, scope, office
\* owner reach, the record's userId is the identity's, the record's agentId
\* is the identity's agent>> allowed. A DM message carries no agentId.
RECORD_DECISIONS == {
    <<"edit", "user", "T", "T", "F">>,
    <<"delete", "user", "T", "T", "F">>,
    <<"dmChange", "user", "T", "T", "F">>,
    <<"delete", "user", "T", "F", "F">>,
    <<"edit", "user", "F", "T", "F">>,
    <<"delete", "user", "F", "T", "F">>,
    <<"dmChange", "user", "F", "T", "F">>,
    <<"edit", "api", "T", "T", "F">>,
    <<"delete", "api", "T", "T", "F">>,
    <<"dmChange", "api", "T", "T", "F">>,
    <<"delete", "api", "T", "F", "F">>,
    <<"edit", "api", "F", "T", "F">>,
    <<"delete", "api", "F", "T", "F">>,
    <<"dmChange", "api", "F", "T", "F">>,
    <<"edit", "standard", "T", "T", "T">>,
    <<"delete", "standard", "T", "T", "T">>,
    <<"dmChange", "standard", "T", "T", "T">>,
    <<"dmChange", "standard", "T", "T", "F">>,
    <<"edit", "standard", "T", "F", "T">>,
    <<"delete", "standard", "T", "F", "T">>,
    <<"edit", "standard", "F", "T", "T">>,
    <<"delete", "standard", "F", "T", "T">>,
    <<"dmChange", "standard", "F", "T", "T">>,
    <<"dmChange", "standard", "F", "T", "F">>,
    <<"edit", "standard", "F", "F", "T">>,
    <<"delete", "standard", "F", "F", "T">>,
    <<"edit", "privileged", "T", "T", "T">>,
    <<"delete", "privileged", "T", "T", "T">>,
    <<"dmChange", "privileged", "T", "T", "T">>,
    <<"edit", "privileged", "T", "T", "F">>,
    <<"delete", "privileged", "T", "T", "F">>,
    <<"dmChange", "privileged", "T", "T", "F">>,
    <<"delete", "privileged", "T", "F", "T">>,
    <<"delete", "privileged", "T", "F", "F">>,
    <<"edit", "privileged", "F", "T", "T">>,
    <<"delete", "privileged", "F", "T", "T">>,
    <<"dmChange", "privileged", "F", "T", "T">>,
    <<"edit", "privileged", "F", "T", "F">>,
    <<"delete", "privileged", "F", "T", "F">>,
    <<"dmChange", "privileged", "F", "T", "F">>
}
\* chatMarkReadAllowed: the scopes that move a room chat read pointer
\* (their member's).
MARK_READ_SCOPES == {"user", "api", "privileged"}
\* server/events/registry.ts EVENT_REGISTRY audiences of the chat events.
EVENT_AUDIENCE == {
    <<"room_chat_message", "room-ACL">>,
    <<"room_chat_deleted", "room-ACL">>,
    <<"room_chat_read", "recipient-scoped">>,
    <<"dm_message", "recipient-scoped">>,
    <<"dm_deleted", "recipient-scoped">>,
    <<"dm_read", "recipient-scoped">>
}
\* server/ws-push-area.ts WS_PUSH_AREA of the chat events.
PUSH_AREA == {
    <<"room_chat_message", "membersChat">>,
    <<"room_chat_deleted", "membersChat">>,
    <<"room_chat_read", "membersChat">>,
    <<"dm_message", "directMessages">>,
    <<"dm_deleted", "directMessages">>,
    <<"dm_read", "directMessages">>
}
\* pushAllowedForPack: the pack levels of the event's area that let it
\* through ("full": no pack, also a user record that is gone).
PUSH_LEVELS == {"read", "write", "full"}
\* How a new room gets its id (office-persistence.ts createRoom,
\* OfficeState.createRoom, generateRoomId): random hex drawn until it is
\* free of the live rooms' ids and of every chat folder under room-chats/,
\* so a new room never opens with a closed room's chat.
ROOM_ID_SOURCE == "reserves-closed-chat-ids"
\* Gap flags: what the code does today (gaps.test.ts).
\* A delete removes the post's attachment files (members-chat.ts del).
DELETE_REMOVES_FILE == "F"
\* A dm_* push checks that its recipient's user record is live
\* (liveEmitDeps.sessionsForUser, wsPushAllowed). It tracks the push check,
\* not the order of the removal: a fix that closes the sockets in the same
\* synchronous block as deleteUserById closes the window and leaves this
\* "F"; the drift check on office-users-routes.ts (sources.json) sees that.
DM_PUSH_NEEDS_LIVE_USER == "F"
\* The web push of a new 1:1 message (memberDms post, deps.notify,
\* webPushDelivery.onDirectMessage) checks the recipient's pack for the
\* directMessages area.
DM_WEB_PUSH_PACK_CUT == "F"
\* END CONFORMANCE

Gap(g) == g \in KnownGaps
Bug(b) == b \in Bugs
TF(x) == IF x THEN "T" ELSE "F"

Areas == {"membersChat", "directMessages"}
Levels == {"none", "read", "write", "full"}
OpenableRooms == Rooms \ {L}
Pairs == {{O, M}, {O, V}, {M, V}}
NoPost == [room |-> "", user |-> "", agent |-> "", del |-> FALSE,
           ver |-> 0, file |-> FALSE]
NoDm == [pair |-> {}, user |-> "", del |-> FALSE, ver |-> 0, file |-> FALSE]
PostIds == 1..MaxPosts
DmIds == 1..MaxDms

Ids == [k : {"user", "api"}, m : Members, a : {""}]
       \cup [k : {"agent"}, m : {""}, a : Agents]
NoId == [k |-> "", m |-> "", a |-> ""]

ASSUME
    /\ Members = {O, M, V} /\ Agents = {A, B} /\ Rooms = {L, R1, R2}
    /\ TokLimited \subseteq Members /\ TokRooms \subseteq Rooms
    /\ L \notin TokRooms   \* the lobby passes a room-limited token anyway
    /\ PackChoices \subseteq Levels \X Levels
    \* A pack holds both areas or neither ("full" is no pack at all).
    /\ \A c \in PackChoices : (c[1] = "full") = (c[2] = "full")
    /\ Groups \subseteq {"room", "dm"}

\* The model's agents sit at Standard and Privileged, its identities are
\* sessions, API tokens and agents: every row they reach in the route gate
\* has one of these scopes, and no other scope reaches a chat route.
ASSUME
    /\ \A row \in ROUTE_GATE :
        row[1] \in {"user", "api", "standard", "privileged"}
    /\ CHATLESS_SCOPES \cap {"user", "api", "standard", "privileged"} = {}
\* Every op the model takes is one route; each route is one op.
ASSUME \A x, y \in OP_ROUTES : x[1] = y[1] => x = y
\* The model sends room chat events by room and DM events by member.
ASSUME
    /\ \A e \in {"room_chat_message", "room_chat_deleted"} :
        <<e, "room-ACL">> \in EVENT_AUDIENCE
    /\ \A e \in {"room_chat_read", "dm_message", "dm_deleted", "dm_read"} :
        <<e, "recipient-scoped">> \in EVENT_AUDIENCE
    /\ \A row \in EVENT_AUDIENCE : row[2] \in {"room-ACL", "recipient-scoped"}
    /\ \A row \in PUSH_AREA :
        row[2] = IF row[1] \in {"dm_message", "dm_deleted", "dm_read"}
                 THEN "directMessages" ELSE "membersChat"
    /\ ROOM_CLOSED_STATUS = "404"
    /\ ROOM_ID_SOURCE = "reserves-closed-chat-ids"

VARIABLES
    live,       \* member -> the user record exists (FALSE: removed)
    removing,   \* member -> the removal deleted the record and has not yet
                \* closed the sockets (evictSessionsForUserId)
    role,       \* member -> "owner" | "member"
    grants,     \* member -> rooms granted (an owner's are kept, unused)
    lvl,        \* member -> area -> pack level ("full": no pack)
    sess,       \* member -> "none" | "live" | "expired"
    sock,       \* member -> an office socket is open
    tok,        \* member -> the API token is live
    open,       \* room -> open (the lobby always is)
    alive,      \* agent -> live (a killed agent's token is revoked)
    aroom,      \* agent -> its room (a killed agent keeps its last)
    mgr,        \* agent -> its manager (the token's userId, re-minted)
    priv,       \* agent -> Privileged (else Standard)
    posts,      \* post id -> post | NoPost
    nPosts,
    rp,         \* member -> room -> the id of the last read post (0: none)
    dms,        \* DM id -> message | NoDm
    nDms,
    last,       \* the step just taken (the properties read it)
    steps

vars == <<live, removing, role, grants, lvl, sess, sock, tok, open, alive,
          aroom, mgr, priv, posts, nPosts, rp, dms, nDms, last, steps>>

---------------------------------------------------------------------------
(* Identities *)

\* The member an identity acts for: an agent's token carries its manager,
\* re-minted at every manager or stop change (agent-manager.ts setManager,
\* applyPrivileged), so the model reads it live.
Mem(i) == IF i.k = "agent" THEN mgr[i.a] ELSE i.m
Scope(i) == IF i.k = "agent"
            THEN (IF priv[i.a] THEN "privileged" ELSE "standard")
            ELSE i.k
RoomBound(i) == i.k = "agent" /\ ~priv[i.a]
TokLim(i) == i.k = "api" /\ i.m \in TokLimited
EffLvl(u, area) == IF role[u] = "owner" THEN "full" ELSE lvl[u][area]

\* The identity can make a request now: a live session of a live member, a
\* live token of a live member, a live agent (its manager is live: a
\* removal passes the agents to the heir first).
CanCall(i) ==
    CASE i.k = "user" -> live[i.m] /\ sess[i.m] = "live"
      [] i.k = "api"  -> (live[i.m] \/ Bug("removeKeepsToken")) /\ tok[i.m]
      [] OTHER        -> alive[i.a]

---------------------------------------------------------------------------
(* The server's decisions, read from the conformance block *)

RouteOk(i, area, opl) ==
    <<Scope(i), area,
      IF Bug("noPackGate") THEN "full" ELSE EffLvl(Mem(i), area),
      opl>> \in ROUTE_GATE

GrantedAll(u) == \A r \in OpenableRooms : open[r] => r \in grants[u]

\* The guard's hasRoomAccess (room.access use "guard").
SrvAccess(i, r) ==
    LET u == Mem(i) IN
    /\ live[u]
    /\ <<TF(role[u] = "owner"), TF(r # L /\ r \in grants[u]),
         TF(GrantedAll(u)), TF(r = L),
         TF(TokLim(i) /\ ~Bug("noTokenRooms")),
         TF(TokLim(i) /\ ~Bug("noTokenRooms") /\ r \in TokRooms)>>
        \in ROOM_ACCESS_GUARD

\* roomChatReach.
SrvReach(i, r) ==
    /\ (open[r] \/ (Bug("closedToOwners") /\ role[Mem(i)] = "owner"))
    /\ <<TF(RoomBound(i)), TF(r = L), TF(SrvAccess(i, r)),
         TF(RoomBound(i) /\ (aroom[i.a] = r \/ Bug("agentAnyRoom")))>>
        \in ROOM_REACH

SrvRoom(i, r, opl) ==
    CanCall(i) /\ RouteOk(i, "membersChat", opl) /\ SrvReach(i, r)

SrvOwnerReach(i) ==
    <<Scope(i), TF(role[Mem(i)] = "owner"), TF(TokLim(i))>> \in OWNER_REACH

SrvRecord(act, i, rec) ==
    <<act, Scope(i), TF(SrvOwnerReach(i)), TF(rec.user = Mem(i)),
      TF(i.k = "agent" /\ act # "dmChange" /\ rec.agent = i.a)>>
        \in RECORD_DECISIONS

\* The sockets a room_chat_* event of room r reaches: canAccess read live,
\* then the pack filter of officeSend (no pack once the record is gone).
SrvCanAccess(u, r) ==
    IF live[u]
    THEN <<TF(role[u] = "owner"), TF(r # L /\ r \in grants[u]), TF(r = L)>>
            \in ROOM_ACCESS_ROOM
    ELSE NO_USER_ROOM_ACCESS = "T"
PushOk(u, area) == ~live[u] \/ EffLvl(u, area) \in PUSH_LEVELS
RoomFanout(r) ==
    {u \in Members : sock[u]
        /\ (SrvCanAccess(u, r) \/ Bug("fanoutNoAccess"))
        /\ (PushOk(u, "membersChat") \/ Bug("fanoutNoPack"))}

\* A dm_* event: liveEmit with { userId }, sessionsForUser, then the pack
\* filter.
UserSockets(u, area) ==
    IF sock[u] /\ (PushOk(u, area) \/ Bug("dmFanoutNoPack"))
       /\ (DM_PUSH_NEEDS_LIVE_USER = "T" => live[u])
    THEN {u} ELSE {}

\* memberDms pairOf: the caller's record is live and the caller is one of
\* the pair (the peer is the other).
SrvDm(i, P, opl) ==
    /\ CanCall(i)
    /\ RouteOk(i, "directMessages", opl)
    /\ live[Mem(i)]
    /\ (Mem(i) \in P \/ Bug("dmNoPair"))
Peer(i, P) == CHOOSE u \in P : u # Mem(i)
\* The web push of a new message: to the peer, every device.
DmNotify(i, P) ==
    IF DM_WEB_PUSH_PACK_CUT = "T"
       /\ EffLvl(Peer(i, P), "directMessages") = "none"
    THEN {} ELSE {Peer(i, P)}
DmFanout(P) ==
    IF Bug("dmPushEveryone") THEN {u \in Members : sock[u]}
    ELSE UNION {UserSockets(u, "directMessages") : u \in P}

\* What a room's page and files serve.
LivePosts(r) == {p \in PostIds : posts[p].room = r /\ ~posts[p].del}
FileOnDisk(p) == posts[p].file /\ (~posts[p].del \/ DELETE_REMOVES_FILE = "F")
DmFileOnDisk(d) == dms[d].file /\ (~dms[d].del \/ DELETE_REMOVES_FILE = "F")
Newest(r) == LET ids == {p \in PostIds : posts[p].room = r /\ ~posts[p].del}
             IN IF ids = {} THEN 0 ELSE CHOOSE p \in ids : \A q \in ids : q <= p

\* The room chats a user record reaches (office-session-projection.ts
\* roomChatIdsOfRecord): none under a pack with no membersChat area.
SrvChatRooms(u) ==
    IF ~live[u] \/ (role[u] = "member" /\ lvl[u]["membersChat"] = "none")
    THEN {}
    ELSE {r \in Rooms : open[r] /\ (r = L \/ role[u] = "owner" \/ r \in grants[u])}

---------------------------------------------------------------------------
(* The policy, as the docs state it; the properties read only this *)

Reaches(u, r) == live[u] /\ open[r] /\ (r = L \/ role[u] = "owner" \/ r \in grants[u])
LvlAllows(l, opl) == IF opl = "read" THEN l \in {"read", "write", "full"}
                     ELSE l \in {"write", "full"}

\* Room chat (room-chat.md): people, API tokens and privileged agents
\* reach the lobby and the rooms their member can access (a room-limited
\* token only its rooms, and the lobby); any other agent only its current
\* room, while its manager reaches it. The pack bounds every identity of
\* its member (policy-core-design.md, row 15 ruling).
PolRoom(i, r, opl) ==
    LET u == Mem(i) IN
    /\ CanCall(i) /\ live[u] /\ open[r]
    /\ LvlAllows(EffLvl(u, "membersChat"), opl)
    /\ IF RoomBound(i) THEN aroom[i.a] = r /\ Reaches(u, r)
       ELSE IF TokLim(i) THEN r = L \/ (r \in TokRooms /\ Reaches(u, r))
       ELSE Reaches(u, r)

\* A push to a member's socket: a live member, a live session, room
\* access now, the area in the pack.
PolPush(u, r) ==
    live[u] /\ sess[u] = "live" /\ Reaches(u, r)
    /\ EffLvl(u, "membersChat") # "none"
\* The window: the socket of a session that expired gets frames until its
\* next frame closes it. Only that socket, only while it is open.
ExpiryExcuse(u, r) ==
    ExpiryExcused /\ live[u] /\ sess[u] = "expired" /\ sock[u]
    /\ Reaches(u, r) /\ EffLvl(u, "membersChat") # "none"

\* A dm_* push to a member's socket: a live member, a live session, the
\* 1:1 chat area in the pack. A web push: a live member whose pack has the
\* area (a pack caps every identity and push of its member: security
\* audit, section 7, "Permission packs").
PolDmPush(u) ==
    live[u] /\ sess[u] = "live" /\ EffLvl(u, "directMessages") # "none"
DmExpiryExcuse(u) ==
    ExpiryExcused /\ live[u] /\ sess[u] = "expired" /\ sock[u]
    /\ EffLvl(u, "directMessages") # "none"
PolDmNotify(u) == live[u] /\ EffLvl(u, "directMessages") # "none"

\* Who changes a room chat post (room-chat.md, developer-api.md): an agent
\* that is not privileged only its own posts; any other identity its
\* member's posts, and deletes any post with office-owner reach (never a
\* room-limited token).
PolOwnerReach(i) == role[Mem(i)] = "owner" /\ ~TokLim(i)
PolChange(act, i, rec) ==
    IF RoomBound(i) THEN rec.agent = i.a
    ELSE rec.user = Mem(i) \/ (act = "delete" /\ PolOwnerReach(i))

\* A 1:1 chat (member-chats.md): only its two members, through their
\* session, their token, or their privileged agent.
DmReader(i, P) ==
    Mem(i) \in P /\ live[Mem(i)] /\ CanCall(i) /\ ~RoomBound(i)

\* The room chats a member reaches: none under a pack with no room chat.
PolChatRooms(u) ==
    {r \in Rooms : Reaches(u, r) /\ EffLvl(u, "membersChat") # "none"}

Unread(u, r) == {p \in PostIds : posts[p].room = r /\ ~posts[p].del /\ p > rp[u][r]}

---------------------------------------------------------------------------
(* Steps *)

Blank == [op |-> "", id |-> NoId, room |-> "", pair |-> {}, post |-> 0,
          dm |-> 0, reads |-> {}, files |-> {}, dreads |-> {}, dfiles |-> {},
          pushTo |-> {}, notify |-> {}, moved |-> {}, gain |-> {}]

Tick == steps < MaxSteps /\ steps' = steps + 1
In(g) == g \in Groups

\* The <<member, room>> pairs whose room chat a member newly reaches, by
\* the policy, from the record before to the record after.
GainOf(u, before, after) == {<<u, r>> : r \in after \ before}

\* markRoomChatsRead for the rooms the record newly reaches.
MarkGained(u, newRole, newGrants, newLvl) ==
    LET before == SrvChatRooms(u)
        after == IF newLvl["membersChat"] = "none" /\ newRole = "member"
                 THEN {}
                 ELSE {r \in Rooms : open[r] /\ (r = L \/ newRole = "owner"
                                                 \/ r \in newGrants)}
        fresh == after \ before
    IN IF Bug("noMarkOnGain") THEN rp
       ELSE [rp EXCEPT ![u] = [r \in Rooms |->
                IF r \in fresh THEN Newest(r) ELSE rp[u][r]]]

Moved(old, new) == {<<u, r>> \in Members \X Rooms : old[u][r] # new[u][r]}

\* --- Members ---

SignIn(u) ==
    /\ live[u] /\ sess[u] = "none"
    /\ sess' = [sess EXCEPT ![u] = "live"] /\ sock' = [sock EXCEPT ![u] = TRUE]
    /\ last' = [Blank EXCEPT !.op = "signIn"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, tok, open, alive, aroom,
                   mgr, priv, posts, nPosts, rp, dms, nDms>>

\* A session passes its limit and nobody is told.
Expire(u) ==
    /\ sess[u] = "live"
    /\ sess' = [sess EXCEPT ![u] = "expired"]
    /\ last' = [Blank EXCEPT !.op = "expire"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sock, tok, open, alive,
                   aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* The per-message recheck (revalidateByHash) closes the socket at its
\* next frame.
FrameRecheck(u) ==
    /\ sess[u] = "expired"
    /\ sess' = [sess EXCEPT ![u] = "none"] /\ sock' = [sock EXCEPT ![u] = FALSE]
    /\ last' = [Blank EXCEPT !.op = "recheck"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, tok, open, alive, aroom,
                   mgr, priv, posts, nPosts, rp, dms, nDms>>

RevokeToken(u) ==
    /\ tok[u]
    /\ tok' = [tok EXCEPT ![u] = FALSE]
    /\ last' = [Blank EXCEPT !.op = "revoke"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, open, alive,
                   aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* users update of allowedRooms; notifyAccessChange marks the newly
\* reached room chats read.
SetRooms(u, S) ==
    /\ u # O /\ live[u] /\ role[u] = "member"
    /\ S \subseteq {r \in OpenableRooms : open[r]} /\ S # grants[u]
    /\ grants' = [grants EXCEPT ![u] = S]
    /\ rp' = MarkGained(u, role[u], S, lvl[u])
    /\ last' = [Blank EXCEPT !.op = "setRooms", !.moved = Moved(rp, rp'),
                !.gain = GainOf(u, PolChatRooms(u),
                    {r \in Rooms : open[r] /\ (r = L \/ r \in S)
                        /\ EffLvl(u, "membersChat") # "none"})]
    /\ UNCHANGED <<live, removing, role, lvl, sess, sock, tok, open, alive,
                   aroom, mgr, priv, posts, nPosts, dms, nDms>>

SetPack(u, c) ==
    /\ u # O /\ live[u] /\ role[u] = "member"
    /\ c \in PackChoices
    /\ <<lvl[u]["membersChat"], lvl[u]["directMessages"]>> # c
    /\ LET nl == [membersChat |-> c[1], directMessages |-> c[2]] IN
       /\ lvl' = [lvl EXCEPT ![u] = nl]
       /\ rp' = MarkGained(u, role[u], grants[u], nl)
       /\ last' = [Blank EXCEPT !.op = "setPack", !.moved = Moved(rp, rp'),
                   !.gain = GainOf(u, PolChatRooms(u),
                       IF c[1] = "none" THEN {}
                       ELSE {r \in Rooms : Reaches(u, r)})]
    /\ UNCHANGED <<live, removing, role, grants, sess, sock, tok, open, alive,
                   aroom, mgr, priv, posts, nPosts, dms, nDms>>

\* M's role changes (O stays an owner, so a demotion never strands the
\* office).
SetRole(u) ==
    /\ u = M /\ live[u]
    /\ LET nr == IF role[u] = "owner" THEN "member" ELSE "owner" IN
       /\ role' = [role EXCEPT ![u] = nr]
       /\ rp' = MarkGained(u, nr, grants[u], lvl[u])
       /\ last' = [Blank EXCEPT !.op = "setRole", !.moved = Moved(rp, rp'),
                   !.gain = GainOf(u, PolChatRooms(u),
                       IF nr = "owner"
                       THEN {r \in Rooms : open[r]}
                       ELSE PolChatRooms(u) \cap
                            {r \in Rooms : r = L \/ r \in grants[u]})]
    /\ UNCHANGED <<live, removing, grants, lvl, sess, sock, tok, open, alive,
                   aroom, mgr, priv, posts, nPosts, dms, nDms>>

\* users delete (office-users-routes.ts), its first part: the member's API
\* tokens close (closeApiTokensOfUser), the agents pass to the heir
\* (transferAgentManager, a re-mint), and deleteUserById drops the record.
\* The sockets stay open until RemoveEvict.
RemoveRecord(u) ==
    /\ u # O /\ live[u]
    /\ live' = [live EXCEPT ![u] = FALSE]
    /\ removing' = [removing EXCEPT ![u] = TRUE]
    /\ tok' = IF Bug("removeKeepsToken") THEN tok ELSE [tok EXCEPT ![u] = FALSE]
    /\ mgr' = [x \in Agents |-> IF mgr[x] = u THEN O ELSE mgr[x]]
    /\ last' = [Blank EXCEPT !.op = "removeRecord"]
    /\ UNCHANGED <<role, grants, lvl, sess, sock, open, alive, aroom, priv,
                   posts, nPosts, rp, dms, nDms>>

\* Its second part, after `await secretsChanged()`: evictSessionsForUserId.
RemoveEvict(u) ==
    /\ removing[u]
    /\ removing' = [removing EXCEPT ![u] = FALSE]
    /\ sess' = [sess EXCEPT ![u] = "none"] /\ sock' = [sock EXCEPT ![u] = FALSE]
    /\ last' = [Blank EXCEPT !.op = "removeEvict"]
    /\ UNCHANGED <<live, role, grants, lvl, tok, open, alive, aroom, mgr, priv,
                   posts, nPosts, rp, dms, nDms>>

\* restoreUserRecord: the record comes back with its id, grants and pack,
\* and no token or session. The read pointers stay where they were.
Restore(u) ==
    /\ ~live[u] /\ ~removing[u]
    /\ live' = [live EXCEPT ![u] = TRUE]
    /\ last' = [Blank EXCEPT !.op = "restore"]
    /\ UNCHANGED <<removing, role, grants, lvl, sess, sock, tok, open, alive,
                   aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* --- Rooms and agents ---

\* A room closes only with no live agent in it, and leaves every grant
\* list. Its chat files stay on disk; the routes refuse it.
CloseRoom(r) ==
    /\ r \in OpenableRooms /\ open[r]
    /\ \A x \in Agents : alive[x] => aroom[x] # r
    /\ open' = [open EXCEPT ![r] = FALSE]
    /\ grants' = [u \in Members |-> grants[u] \ {r}]
    /\ last' = [Blank EXCEPT !.op = "closeRoom"]
    /\ UNCHANGED <<live, removing, role, lvl, sess, sock, tok, alive, aroom,
                   mgr, priv, posts, nPosts, rp, dms, nDms>>

MoveRoom(x, r) ==
    /\ alive[x] /\ open[r] /\ r # aroom[x] /\ r # L
    /\ aroom' = [aroom EXCEPT ![x] = r]
    /\ last' = [Blank EXCEPT !.op = "move"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, mgr, priv, posts, nPosts, rp, dms, nDms>>

Kill(x) ==
    /\ alive[x]
    /\ alive' = [alive EXCEPT ![x] = FALSE]
    /\ last' = [Blank EXCEPT !.op = "kill"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* A revive goes back to the agent's last room, which must be open.
Revive(x) ==
    /\ ~alive[x] /\ open[aroom[x]] /\ live[mgr[x]]
    /\ alive' = [alive EXCEPT ![x] = TRUE]
    /\ last' = [Blank EXCEPT !.op = "revive"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

SetManager(x, u) ==
    /\ alive[x] /\ live[u] /\ u # mgr[x]
    /\ mgr' = [mgr EXCEPT ![x] = u]
    /\ last' = [Blank EXCEPT !.op = "setManager"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, priv, posts, nPosts, rp, dms, nDms>>

SetAccess(x) ==
    /\ alive[x]
    /\ priv' = [priv EXCEPT ![x] = ~priv[x]]
    /\ last' = [Blank EXCEPT !.op = "setAccess"]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, posts, nPosts, rp, dms, nDms>>

\* Export by an office owner (office.startExport, office-export.ts): the
\* room chats of every room (closed ones too), the 1:1 chats, and the files,
\* copied whole: deleted posts and their files are in the JSONL.
Export(u) ==
    /\ live[u] /\ role[u] = "owner" /\ sess[u] = "live"
    /\ last' = [Blank EXCEPT !.op = "export",
                !.id = [k |-> "user", m |-> u, a |-> ""],
                !.reads = {p \in PostIds : posts[p] # NoPost},
                !.files = {p \in PostIds : posts[p].file},
                !.dreads = {d \in DmIds : dms[d] # NoDm},
                !.dfiles = {d \in DmIds : dms[d].file}]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* --- Room chat ---

RoomRead(i, r) ==
    /\ SrvRoom(i, r, "read")
    /\ last' = [Blank EXCEPT !.op = "roomRead", !.id = i, !.room = r,
                !.reads = LivePosts(r)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* GET .../chat/files/:filename: any file the chat holds, by name.
RoomFile(i, p) ==
    /\ posts[p] # NoPost /\ FileOnDisk(p)
    /\ SrvRoom(i, posts[p].room, "read")
    /\ last' = [Blank EXCEPT !.op = "roomFile", !.id = i,
                !.room = posts[p].room, !.post = p, !.files = {p}]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* A post, with a file uploaded first (uploads + post) or none. The author
\* is the token's (membersChatAuthorFor), never the body's.
RoomPost(i, r, f) ==
    /\ nPosts < MaxPosts
    /\ SrvRoom(i, r, "write")
    /\ \E w \in (IF Bug("bodyAuthor") THEN Members ELSE {Mem(i)}) :
        LET id == nPosts + 1 IN
        /\ posts' = [posts EXCEPT ![id] = [room |-> r, user |-> w,
                       agent |-> IF i.k = "agent" THEN i.a ELSE "",
                       del |-> FALSE, ver |-> 0, file |-> f]]
        /\ nPosts' = id
        /\ last' = [Blank EXCEPT !.op = "roomPost", !.id = i, !.room = r,
                    !.post = id, !.pushTo = RoomFanout(r)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, rp, dms, nDms>>

\* Pin and thumbs-up: anyone who reaches the room, on any post (no author
\* rule). Nothing the properties read changes but the push.
RoomReact(i, p, op) ==
    /\ posts[p] # NoPost /\ ~posts[p].del
    /\ op \in {"roomPin", "roomThumbs"}
    /\ SrvRoom(i, posts[p].room, "write")
    /\ last' = [Blank EXCEPT !.op = op, !.id = i, !.room = posts[p].room,
                !.post = p, !.pushTo = RoomFanout(posts[p].room)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

RoomEdit(i, p) ==
    /\ posts[p] # NoPost /\ ~posts[p].del
    /\ SrvRoom(i, posts[p].room, "write")
    /\ \/ SrvRecord("edit", i, posts[p])
       \/ Bug("ownerEdit") /\ SrvRecord("delete", i, posts[p])
    /\ posts' = [posts EXCEPT ![p].ver = 1 - posts[p].ver]
    /\ last' = [Blank EXCEPT !.op = "roomEdit", !.id = i, !.room = posts[p].room,
                !.post = p, !.pushTo = RoomFanout(posts[p].room)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, nPosts, rp, dms, nDms>>

RoomDelete(i, p) ==
    /\ posts[p] # NoPost /\ ~posts[p].del
    /\ SrvRoom(i, posts[p].room, "write")
    /\ \/ SrvRecord("delete", i, posts[p])
       \/ Bug("ownerDeleteRoomBound") /\ RoomBound(i) /\ SrvOwnerReach(i)
    /\ posts' = [posts EXCEPT ![p].del = TRUE]
    /\ last' = [Blank EXCEPT !.op = "roomDelete", !.id = i,
                !.room = posts[p].room, !.post = p,
                !.pushTo = RoomFanout(posts[p].room)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, nPosts, rp, dms, nDms>>

\* POST .../chat/read: the caller's member's pointer, to the newest post;
\* room_chat_read to that member's own sockets.
RoomMarkRead(i, r) ==
    /\ SrvRoom(i, r, "write")
    /\ Scope(i) \in MARK_READ_SCOPES \/ Bug("markReadRoomBound")
    /\ Newest(r) > rp[Mem(i)][r]
    /\ rp' = [rp EXCEPT ![Mem(i)][r] = Newest(r)]
    /\ last' = [Blank EXCEPT !.op = "roomMarkRead", !.id = i, !.room = r,
                !.moved = {<<Mem(i), r>>},
                !.pushTo = IF sock[Mem(i)] /\ PushOk(Mem(i), "membersChat")
                           THEN {Mem(i)} ELSE {}]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, dms, nDms>>

\* --- 1:1 chats ---

DmRead(i, P) ==
    /\ SrvDm(i, P, "read")
    /\ last' = [Blank EXCEPT !.op = "dmRead", !.id = i, !.pair = P,
                !.dreads = {d \in DmIds : dms[d].pair = P /\ ~dms[d].del}]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

DmFile(i, d) ==
    /\ dms[d] # NoDm /\ DmFileOnDisk(d)
    /\ SrvDm(i, dms[d].pair, "read")
    /\ last' = [Blank EXCEPT !.op = "dmFile", !.id = i, !.pair = dms[d].pair,
                !.dm = d, !.dfiles = {d}]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

\* A post or upload to a removed peer is 409 peer_removed. The web push
\* goes to the peer.
DmPost(i, P, f) ==
    /\ nDms < MaxDms
    /\ SrvDm(i, P, "write")
    /\ live[Peer(i, P)] \/ Bug("dmPostRemoved")
    /\ LET id == nDms + 1 IN
       /\ dms' = [dms EXCEPT ![id] = [pair |-> P, user |-> Mem(i),
                    del |-> FALSE, ver |-> 0, file |-> f]]
       /\ nDms' = id
       /\ last' = [Blank EXCEPT !.op = "dmPost", !.id = i, !.pair = P,
                   !.dm = id, !.pushTo = DmFanout(P),
                   !.notify = DmNotify(i, P)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp>>

DmThumbs(i, d) ==
    /\ dms[d] # NoDm /\ ~dms[d].del
    /\ SrvDm(i, dms[d].pair, "write")
    /\ live[Peer(i, dms[d].pair)] \/ Bug("dmPostRemoved")
    /\ last' = [Blank EXCEPT !.op = "dmThumbs", !.id = i, !.pair = dms[d].pair,
                !.dm = d, !.pushTo = DmFanout(dms[d].pair)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, dms, nDms>>

DmChangeOk(i, d) ==
    SrvRecord("dmChange", i, [user |-> dms[d].user, agent |-> ""])
    \/ Bug("dmChangeAnyPair")

DmEdit(i, d) ==
    /\ dms[d] # NoDm /\ ~dms[d].del
    /\ SrvDm(i, dms[d].pair, "write")
    /\ DmChangeOk(i, d)
    /\ dms' = [dms EXCEPT ![d].ver = 1 - dms[d].ver]
    /\ last' = [Blank EXCEPT !.op = "dmEdit", !.id = i, !.pair = dms[d].pair,
                !.dm = d, !.pushTo = DmFanout(dms[d].pair)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, nDms>>

DmDelete(i, d) ==
    /\ dms[d] # NoDm /\ ~dms[d].del
    /\ SrvDm(i, dms[d].pair, "write")
    /\ DmChangeOk(i, d)
    /\ dms' = [dms EXCEPT ![d].del = TRUE]
    /\ last' = [Blank EXCEPT !.op = "dmDelete", !.id = i, !.pair = dms[d].pair,
                !.dm = d, !.pushTo = DmFanout(dms[d].pair)]
    /\ UNCHANGED <<live, removing, role, grants, lvl, sess, sock, tok, open,
                   alive, aroom, mgr, priv, posts, nPosts, rp, nDms>>

---------------------------------------------------------------------------

Init ==
    /\ live = [u \in Members |-> TRUE]
    /\ removing = [u \in Members |-> FALSE]
    /\ role = [u \in Members |-> IF u = V THEN "member" ELSE "owner"]
    /\ grants = [u \in Members |-> IF u = V THEN {R2} ELSE {}]
    /\ lvl = [u \in Members |-> [a \in Areas |-> "full"]]
    /\ sess = [u \in Members |-> "live"]
    /\ sock = [u \in Members |-> TRUE]
    /\ tok = [u \in Members |-> TRUE]
    /\ open = [r \in Rooms |-> TRUE]
    /\ alive = [x \in Agents |-> TRUE]
    /\ aroom = [x \in Agents |-> IF x = A THEN R1 ELSE R2]
    /\ mgr = [x \in Agents |-> IF x = A THEN M ELSE V]
    /\ priv = [x \in Agents |-> x = B]
    /\ posts = [p \in PostIds |-> NoPost]
    /\ nPosts = 0
    /\ rp = [u \in Members |-> [r \in Rooms |-> 0]]
    /\ dms = [d \in DmIds |-> NoDm]
    /\ nDms = 0
    /\ last = Blank
    /\ steps = 0

Next ==
    /\ Tick
    /\ \/ \E u \in Members :
            \/ SignIn(u) \/ Expire(u) \/ FrameRecheck(u) \/ RevokeToken(u)
            \/ SetRole(u) \/ RemoveRecord(u) \/ RemoveEvict(u) \/ Restore(u)
            \/ \E c \in PackChoices : SetPack(u, c)
            \/ In("room") /\ \E S \in SUBSET OpenableRooms : SetRooms(u, S)
            \/ Export(u)
       \/ \E x \in Agents :
            \/ Kill(x) \/ Revive(x) \/ SetAccess(x)
            \/ \E u \in Members : SetManager(x, u)
            \/ In("room") /\ \E r \in Rooms : MoveRoom(x, r)
       \/ In("room") /\ \E r \in OpenableRooms : CloseRoom(r)
       \/ In("room") /\ \E i \in Ids :
            \/ \E r \in Rooms :
                 RoomRead(i, r) \/ RoomMarkRead(i, r)
                 \/ \E f \in BOOLEAN : RoomPost(i, r, f)
            \/ \E p \in PostIds :
                 \/ RoomFile(i, p) \/ RoomEdit(i, p) \/ RoomDelete(i, p)
                 \/ \E op \in {"roomPin", "roomThumbs"} : RoomReact(i, p, op)
       \/ In("dm") /\ \E i \in Ids :
            \/ \E P \in Pairs :
                 DmRead(i, P) \/ \E f \in BOOLEAN : DmPost(i, P, f)
            \/ \E d \in DmIds :
                 DmFile(i, d) \/ DmThumbs(i, d) \/ DmEdit(i, d)
                 \/ DmDelete(i, d)

Spec == Init /\ [][Next]_vars

---------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ live \in [Members -> BOOLEAN] /\ removing \in [Members -> BOOLEAN]
    /\ role \in [Members -> {"owner", "member"}]
    /\ grants \in [Members -> SUBSET OpenableRooms]
    /\ lvl \in [Members -> [Areas -> Levels]]
    /\ sess \in [Members -> {"none", "live", "expired"}]
    /\ sock \in [Members -> BOOLEAN] /\ tok \in [Members -> BOOLEAN]
    /\ open \in [Rooms -> BOOLEAN] /\ open[L]
    /\ alive \in [Agents -> BOOLEAN] /\ aroom \in [Agents -> OpenableRooms]
    /\ mgr \in [Agents -> Members] /\ priv \in [Agents -> BOOLEAN]
    /\ nPosts \in 0..MaxPosts /\ nDms \in 0..MaxDms
    /\ rp \in [Members -> [Rooms -> 0..MaxPosts]]

RoomOps == {"roomRead", "roomFile", "roomPost", "roomPin", "roomThumbs",
            "roomEdit", "roomDelete", "roomMarkRead"}
RoomWriteOps == RoomOps \ {"roomRead", "roomFile"}
DmOps == {"dmRead", "dmFile", "dmPost", "dmThumbs", "dmEdit", "dmDelete"}
DmWriteOps == {"dmPost", "dmThumbs", "dmEdit", "dmDelete"}

ExportExempt(tag) ==
    tag \notin Ablate /\ last.op = "export" /\ role[last.id.m] = "owner"

\* A page or a file of a room's chat goes only to an identity that reaches
\* the room now.
RoomReadOnlyAccess ==
    last.op \in {"roomRead", "roomFile"} => PolRoom(last.id, last.room, "read")

\* A post, pin, thumbs-up, edit, delete or mark read in a room comes only
\* from an identity that reaches it now with room chat write.
RoomWriteOnlyAccess ==
    last.op \in RoomWriteOps => PolRoom(last.id, last.room, "write")

\* A room_chat_* event reaches only a socket of a live member with a live
\* session who reaches the room now (the window aside).
RoomPushOnlyAccess ==
    last.op \in RoomOps =>
        \A u \in last.pushTo :
            PolPush(u, last.room) \/ ExpiryExcuse(u, last.room)

\* A removed member reads nothing and gets no push or web push. Gap
\* "dmRemovalWindow": a dm_* push to the removed member's socket before
\* the eviction.
RemovedReadsNothing ==
    /\ last.id # NoId => live[Mem(last.id)]
    /\ \A u \in last.pushTo \cup last.notify :
        live[u] \/ (Gap("dmRemovalWindow") /\ last.op \in DmOps /\ removing[u])

\* Only the post's author changes it, or an office owner deletes it.
ChatChangeOnlyAuthor ==
    last.op \in {"roomEdit", "roomDelete"} =>
        PolChange(IF last.op = "roomEdit" THEN "edit" ELSE "delete",
                  last.id, posts[last.post])

\* A read pointer moves only by its member's own identity that is not
\* room-bound, or to the newest post when the member newly reaches the
\* room.
PointerOnlyOwn ==
    \A pr \in last.moved :
        \/ last.op = "roomMarkRead" /\ Mem(last.id) = pr[1]
           /\ ~RoomBound(last.id)
        \/ pr \in last.gain /\ rp[pr[1]][pr[2]] = Newest(pr[2])

\* A room chat that a grant, a promotion or a pack newly opens shows no
\* old post as unread.
GainOpensRead ==
    \A pr \in last.gain : Unread(pr[1], pr[2]) = {}

\* A 1:1 chat's messages, files and pushes reach only its two members (an
\* owner's export aside).
DmOnlyPair ==
    /\ \A d \in last.dreads \cup last.dfiles :
        DmReader(last.id, dms[d].pair) \/ ExportExempt("exportDm")
    /\ last.op \in DmOps => last.pushTo \cup last.notify \subseteq last.pair

\* A dm_* event reaches only a socket of a live member with a live session
\* and the 1:1 chat area (the window aside), and a web push only a live
\* member with the area. Gap "dmRemovalWindow": a push to the removed
\* member's socket before the eviction. Gap "dmWebPushNoPack": the web
\* push ignores the pack.
DmPushOnlyAccess ==
    last.op \in DmOps =>
        /\ \A u \in last.pushTo :
            \/ PolDmPush(u) \/ DmExpiryExcuse(u)
            \/ Gap("dmRemovalWindow") /\ removing[u]
        /\ \A u \in last.notify :
            PolDmNotify(u) \/ (Gap("dmWebPushNoPack") /\ live[u])

\* A 1:1 message, thumbs-up, edit or delete comes only from one of the pair,
\* with room for writes in the pack, as that member.
DmWriteOnlyPair ==
    last.op \in DmWriteOps =>
        /\ DmReader(last.id, last.pair)
        /\ LvlAllows(EffLvl(Mem(last.id), "directMessages"), "write")
        /\ last.op = "dmPost" => dms[last.dm].user = Mem(last.id)

DmChangeOnlyAuthor ==
    last.op \in {"dmEdit", "dmDelete"} => dms[last.dm].user = Mem(last.id)

\* A post or thumbs-up only while both members are live.
DmPostOnlyLive ==
    last.op \in {"dmPost", "dmThumbs"} => \A u \in last.pair : live[u]

\* A closed room's chat is read only through an office owner's export.
ClosedOnlyOwners ==
    \A p \in last.reads \cup last.files :
        open[posts[p].room] \/ ExportExempt("exportClosed")

\* A post carries its writer's identity: the member, and the agent.
AuthorFromToken ==
    last.op = "roomPost" =>
        /\ posts[last.post].user = Mem(last.id)
        /\ posts[last.post].agent = (IF last.id.k = "agent" THEN last.id.a ELSE "")

\* After a delete no route serves the post or message, or its files (an
\* owner's export aside). Gap "deletedFileServed": the files stay served.
DeletedGone ==
    /\ \A p \in last.reads \cup last.files :
        \/ ~posts[p].del
        \/ ExportExempt("exportDeleted")
        \/ Gap("deletedFileServed") /\ p \in last.files /\ p \notin last.reads
    /\ \A d \in last.dreads \cup last.dfiles :
        \/ ~dms[d].del
        \/ ExportExempt("exportDeleted")
        \/ Gap("deletedFileServed") /\ d \in last.dfiles /\ d \notin last.dreads

\* An export is an office owner's.
ExportOnlyOwner ==
    last.op = "export" => role[last.id.m] = "owner" /\ live[last.id.m]

---------------------------------------------------------------------------
(* Witnesses: each must be violated (README "Witnesses") *)

IsAgent(i, x) == i.k = "agent" /\ i.a = x
W_RoomRead == ~(last.op = "roomRead" /\ last.reads # {} /\ last.room # L)
W_RoomReadBound == ~(last.op = "roomRead" /\ RoomBound(last.id) /\ last.reads # {})
W_RoomReadPrivOther == ~(last.op = "roomRead" /\ last.id.k = "agent"
                         /\ priv[last.id.a] /\ aroom[last.id.a] # last.room
                         /\ last.room # L /\ last.reads # {})
W_TokenLobby == ~(last.op = "roomRead" /\ TokLim(last.id) /\ last.room = L)
W_TokenRoom == ~(last.op = "roomRead" /\ TokLim(last.id) /\ last.room # L)
W_ReadOnlyPack == ~(last.op = "roomRead"
                    /\ EffLvl(Mem(last.id), "membersChat") = "read")
W_Push == ~(last.op = "roomPost" /\ last.pushTo # {} /\ last.room # L)
W_PushExpired == ~(last.op \in RoomOps /\ \E u \in last.pushTo : sess[u] = "expired")
W_File == ~(last.op = "roomFile")
W_DeletedFile == ~(last.op = "roomFile" /\ posts[last.post].del)
W_EditAgentPostBySession == ~(last.op = "roomEdit" /\ last.id.k = "user"
                              /\ posts[last.post].agent # "")
W_EditOwnAfterManagerChange == ~(last.op = "roomEdit" /\ RoomBound(last.id)
                                 /\ posts[last.post].user # Mem(last.id))
W_PrivEditManagerPost == ~(last.op = "roomEdit" /\ last.id.k = "agent"
                           /\ priv[last.id.a] /\ posts[last.post].agent = "")
W_OwnerDelete == ~(last.op = "roomDelete" /\ last.id.k = "user"
                   /\ posts[last.post].user # last.id.m)
W_PrivOwnerDelete == ~(last.op = "roomDelete" /\ last.id.k = "agent"
                       /\ priv[last.id.a] /\ posts[last.post].user # Mem(last.id))
W_PinBound == ~(last.op = "roomPin" /\ RoomBound(last.id)
                /\ posts[last.post].agent # last.id.a)
W_Thumbs == ~(last.op = "roomThumbs")
W_MarkRead == ~(last.op = "roomMarkRead")
W_MarkReadPriv == ~(last.op = "roomMarkRead" /\ last.id.k = "agent")
W_GainMarks == ~(\E pr \in last.moved : pr \in last.gain)
W_PackGain == ~(last.op = "setPack" /\ last.moved # {})
W_RoleGain == ~(last.op = "setRole" /\ last.moved # {})
W_Close == ~(last.op = "closeRoom" /\ \E p \in PostIds : posts[p].room # ""
             /\ ~open[posts[p].room])
W_ExportClosed == ~(last.op = "export" /\ \E p \in last.reads : ~open[posts[p].room])
W_ExportDeleted == ~(last.op = "export" /\ \E p \in last.reads : posts[p].del)
W_Removed == ~(\E u \in Members : ~live[u] /\ ~removing[u])
W_RemovedPostStays == ~(last.op = "roomRead"
                        /\ \E p \in last.reads : ~live[posts[p].user])
W_Restore == ~(last.op = "restore")
W_DmRead == ~(last.op = "dmRead" /\ last.dreads # {})
W_DmPriv == ~(last.op = "dmRead" /\ last.id.k = "agent" /\ last.dreads # {})
W_DmToken == ~(last.op = "dmPost" /\ last.id.k = "api")
W_DmPush == ~(last.op = "dmPost" /\ last.pushTo # {})
W_DmPeerRemovedRead == ~(last.op = "dmRead" /\ last.dreads # {}
                         /\ \E u \in last.pair : ~live[u])
W_DmPeerRemovedEdit == ~(last.op = "dmEdit" /\ \E u \in last.pair : ~live[u])
W_DmDeletedFile == ~(last.op = "dmFile" /\ dms[last.dm].del)
W_DmExport == ~(last.op = "export" /\ last.dreads # {})
W_DmPrivEditManagerMsg == ~(last.op = "dmEdit" /\ last.id.k = "agent")
W_DmPushExpired == ~(last.op \in DmOps /\ \E u \in last.pushTo : sess[u] = "expired")
W_DmNotifyPacked == ~(last.op = "dmPost"
                      /\ \E u \in last.notify : EffLvl(u, "directMessages") = "none")
W_DmRemovalPush == ~(last.op \in DmOps /\ \E u \in last.pushTo : removing[u])
===============================================================================
