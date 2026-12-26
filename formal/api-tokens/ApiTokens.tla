------------------------------ MODULE ApiTokens ------------------------------
(***************************************************************************)
(* Personal API tokens and their remote inbox: mint, expiry, revoke, the   *)
(* member's live changes, the awaits of a token request and of an inbox    *)
(* message, and the token store's lock. See formal/api-tokens/README.md.   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* Where authorizeRoute (server/routes/executor.ts) reads each fact of a token
\* request: "snapshot" = stamped on the identity at resolve (auth-middleware.ts,
\* withMemberPack; the executor resolves again after the body read, so the
\* stamp authorize reads is from after it); "live" = read from the office
\* at the authorize step (GuardDeps); "stored" = fixed on the token at mint;
\* "unread" = stamped, but no modeled decision reads it (the owner route
\* reads ownerUser, room reach reads the live record).
FACT_SOURCES == {
  <<"role", "unread">>, <<"ownerUser", "live">>,
  <<"limits", "snapshot">>, <<"memberPack", "snapshot">>,
  <<"packRooms", "snapshot">>, <<"tokenRooms", "stored">>,
  <<"memberRooms", "live">>, <<"heardFrom", "live">>,
  <<"agentRoom", "live">>, <<"agentLevel", "live">>,
  <<"agentManager", "live">>
}
\* The steps of the model, by route opId; "socket" is the /ws upgrade with a
\* bearer (server/office-front-door.ts), not a route.
MODELED_ROUTES == {
  <<"send", "agents.sendMessage">>, <<"ownerOp", "office.setInstructions">>,
  <<"drain", "apiTokenInbox.drain">>, <<"inboxPost", "apiTokenInbox.send">>,
  <<"mint", "apiTokens.mint">>, <<"revoke", "apiTokens.revoke">>,
  <<"adminRevoke", "apiTokens.adminRevoke">>
}
\* The routes no token reaches (no user:self or user:admin in the API
\* token's set, capability-api in server/policy/rules/capability.cedar):
\* only a browser session mints or revokes.
TOKEN_REFUSED == {"apiTokens.mint", "apiTokens.revoke", "apiTokens.adminRevoke"}
\* The limits kinds of the model. "full": no limits. "talkToAgents" and
\* "repliesOnly": API_TOKEN_PRESETS. "roomR1": talkToAgents with rooms
\* ["r1"]. "repliesAll": {repliesOnly: true}, no areas axis.
LIMIT_KINDS == {"full", "talkToAgents", "repliesOnly", "roomR1", "repliesAll"}
\* The presets on the modeled areas.
PRESET_AREAS == {
  <<"talkToAgents", "agents", "write">>, <<"talkToAgents", "office", "read">>,
  <<"talkToAgents", "agentManagement", "read">>,
  <<"talkToAgents", "tasks", "read">>, <<"talkToAgents", "asks", "read">>,
  <<"repliesOnly", "agents", "write">>, <<"repliesOnly", "office", "read">>,
  <<"repliesOnly", "agentManagement", "read">>,
  <<"repliesOnly", "tasks", "read">>, <<"repliesOnly", "asks", "read">>
}
\* The member pack of the model: MEMBER_PACK_PRESETS.workWithAgents.
MEMBER_PACK == "workWithAgents"
\* The limits a token request carries: <<kind, pack, agents level, office
\* level, whether the pack rule counts>> (repliesOnlyLimits, then
\* memberPackLimits, then packCountsForRule).
EFFECTIVE == {
  <<"full", "none", "write", "write", "no">>,
  <<"full", "workWithAgents", "write", "read", "yes">>,
  <<"repliesAll", "none", "write", "read", "yes">>,
  <<"repliesAll", "workWithAgents", "write", "read", "yes">>,
  <<"repliesOnly", "none", "write", "read", "yes">>,
  <<"repliesOnly", "workWithAgents", "write", "read", "yes">>,
  <<"roomR1", "none", "write", "read", "yes">>,
  <<"roomR1", "workWithAgents", "write", "read", "yes">>,
  <<"talkToAgents", "none", "write", "read", "yes">>,
  <<"talkToAgents", "workWithAgents", "write", "read", "yes">>
}
\* office.setInstructions by a token: <<kind, role, pack, outcome>>. A pack
\* applies only to a member (memberPackOf).
OWNER_DECISION == {
  <<"full", "owner", "none", "allowed">>,
  <<"full", "member", "none", "refused">>,
  <<"full", "member", "workWithAgents", "refused">>,
  <<"talkToAgents", "owner", "none", "refused">>,
  <<"talkToAgents", "member", "none", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", "refused">>,
  <<"repliesOnly", "owner", "none", "refused">>,
  <<"repliesOnly", "member", "none", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", "refused">>,
  <<"roomR1", "owner", "none", "refused">>,
  <<"roomR1", "member", "none", "refused">>,
  <<"roomR1", "member", "workWithAgents", "refused">>,
  <<"repliesAll", "owner", "none", "refused">>,
  <<"repliesAll", "member", "none", "refused">>,
  <<"repliesAll", "member", "workWithAgents", "refused">>
}
\* agents.sendMessage by a live token of a present member, to a live agent:
\* <<kind, role, pack, member's rooms (allowedRooms; an owner reaches every
\* room), agent's room, agent's level, whether the agent wrote to the token,
\* outcome>>. outcome: "refused" (authorizeRoute), "plain" (no data mark,
\* textIsPlain), "data" (the device carries the replies-only marker). The
\* agent's manager is an owner (no manager rooms).
SEND_DECISION == {
  <<"full", "owner", "none", {}, "r1", "chat", "no", "plain">>,
  <<"full", "owner", "none", {}, "r1", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {}, "r1", "standard", "no", "plain">>,
  <<"full", "owner", "none", {}, "r1", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {}, "r2", "chat", "no", "plain">>,
  <<"full", "owner", "none", {}, "r2", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {}, "r2", "standard", "no", "plain">>,
  <<"full", "owner", "none", {}, "r2", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r1", "standard", "no", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r1", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r2", "chat", "no", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r2", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r2", "standard", "no", "plain">>,
  <<"full", "owner", "none", {"r1"}, "r2", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r1", "chat", "no", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r1", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r1", "standard", "no", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r1", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r2", "chat", "no", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r2", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r2", "standard", "no", "plain">>,
  <<"full", "owner", "none", {"r2"}, "r2", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r1", "standard", "no", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r1", "standard", "yes", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r2", "chat", "no", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r2", "chat", "yes", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r2", "standard", "no", "plain">>,
  <<"full", "owner", "none", {"r1", "r2"}, "r2", "standard", "yes", "plain">>,
  <<"full", "member", "none", {}, "r1", "chat", "no", "refused">>,
  <<"full", "member", "none", {}, "r1", "chat", "yes", "refused">>,
  <<"full", "member", "none", {}, "r1", "standard", "no", "refused">>,
  <<"full", "member", "none", {}, "r1", "standard", "yes", "refused">>,
  <<"full", "member", "none", {}, "r2", "chat", "no", "refused">>,
  <<"full", "member", "none", {}, "r2", "chat", "yes", "refused">>,
  <<"full", "member", "none", {}, "r2", "standard", "no", "refused">>,
  <<"full", "member", "none", {}, "r2", "standard", "yes", "refused">>,
  <<"full", "member", "none", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"full", "member", "none", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"full", "member", "none", {"r1"}, "r1", "standard", "no", "plain">>,
  <<"full", "member", "none", {"r1"}, "r1", "standard", "yes", "plain">>,
  <<"full", "member", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"full", "member", "none", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"full", "member", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"full", "member", "none", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"full", "member", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"full", "member", "none", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"full", "member", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"full", "member", "none", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"full", "member", "none", {"r2"}, "r2", "chat", "no", "plain">>,
  <<"full", "member", "none", {"r2"}, "r2", "chat", "yes", "plain">>,
  <<"full", "member", "none", {"r2"}, "r2", "standard", "no", "plain">>,
  <<"full", "member", "none", {"r2"}, "r2", "standard", "yes", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r1", "standard", "no", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r1", "standard", "yes", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r2", "chat", "no", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r2", "chat", "yes", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r2", "standard", "no", "plain">>,
  <<"full", "member", "none", {"r1", "r2"}, "r2", "standard", "yes", "plain">>,
  <<"full", "member", "workWithAgents", {}, "r1", "chat", "no", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r1", "chat", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r1", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r1", "standard", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r2", "chat", "no", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r2", "chat", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r2", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {}, "r2", "standard", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r2", "chat", "no", "plain">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r2", "chat", "yes", "plain">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "no", "plain">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "yes", "plain">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"full", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {"r1"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "owner", "none", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "none", {}, "r1", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r1", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r1", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r2", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r2", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {}, "r2", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "none", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r1", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r1", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r1", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r2", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r2", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {}, "r2", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "no", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "yes", "plain">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"talkToAgents", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "owner", "none", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "none", {}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r1", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r1", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r2", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {}, "r2", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "none", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r1", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r1", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r2", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {}, "r2", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesOnly", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"roomR1", "owner", "none", {}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "owner", "none", {}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "owner", "none", {}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "owner", "none", {}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "owner", "none", {}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "owner", "none", {}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "owner", "none", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "owner", "none", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "owner", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "owner", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "owner", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "owner", "none", {"r2"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "owner", "none", {"r2"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "owner", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r2"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "owner", "none", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r2"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "owner", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r2"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "owner", "none", {"r1", "r2"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "none", {}, "r1", "chat", "no", "refused">>,
  <<"roomR1", "member", "none", {}, "r1", "chat", "yes", "refused">>,
  <<"roomR1", "member", "none", {}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {}, "r1", "standard", "yes", "refused">>,
  <<"roomR1", "member", "none", {}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "none", {}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "none", {}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "member", "none", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "member", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "member", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "none", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {"r2"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "none", {"r1", "r2"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r1", "chat", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r1", "chat", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r1", "standard", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r2"}, "r2", "standard", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "no", "plain">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "yes", "plain">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "yes", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"roomR1", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "yes", "refused">>,
  <<"repliesAll", "owner", "none", {}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1"}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "owner", "none", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "member", "none", {}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {}, "r1", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "none", {}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {}, "r1", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "none", {}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {}, "r2", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "none", {}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {}, "r2", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "none", {"r1"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "none", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "none", {"r1", "r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r1", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r1", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r2", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {}, "r2", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r2", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1"}, "r2", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r1", "chat", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r1", "standard", "yes", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r2"}, "r2", "standard", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r1", "chat", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r1", "standard", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r2", "chat", "yes", "data">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "no", "refused">>,
  <<"repliesAll", "member", "workWithAgents", {"r1", "r2"}, "r2", "standard", "yes", "data">>
}
\* apiTokenInbox.send by an agent at Standard to a live token
\* (apiTokenInboxSenderOf, read by apiTokenInboxTargetAvailable and inside
\* the lock): <<kind, whether the token's member manages the agent, the
\* manager's rooms, agent's room, outcome>>.
INBOX_DECISION == {
  <<"full", "same", {}, "r1", "refused">>,
  <<"full", "same", {}, "r2", "refused">>,
  <<"full", "same", {"r1"}, "r1", "allowed">>,
  <<"full", "same", {"r1"}, "r2", "refused">>,
  <<"full", "same", {"r2"}, "r1", "refused">>,
  <<"full", "same", {"r2"}, "r2", "allowed">>,
  <<"full", "same", {"r1", "r2"}, "r1", "allowed">>,
  <<"full", "same", {"r1", "r2"}, "r2", "allowed">>,
  <<"full", "other", {}, "r1", "refused">>,
  <<"full", "other", {}, "r2", "refused">>,
  <<"full", "other", {"r1"}, "r1", "refused">>,
  <<"full", "other", {"r1"}, "r2", "refused">>,
  <<"full", "other", {"r2"}, "r1", "refused">>,
  <<"full", "other", {"r2"}, "r2", "refused">>,
  <<"full", "other", {"r1", "r2"}, "r1", "refused">>,
  <<"full", "other", {"r1", "r2"}, "r2", "refused">>,
  <<"talkToAgents", "same", {}, "r1", "refused">>,
  <<"talkToAgents", "same", {}, "r2", "refused">>,
  <<"talkToAgents", "same", {"r1"}, "r1", "allowed">>,
  <<"talkToAgents", "same", {"r1"}, "r2", "refused">>,
  <<"talkToAgents", "same", {"r2"}, "r1", "refused">>,
  <<"talkToAgents", "same", {"r2"}, "r2", "allowed">>,
  <<"talkToAgents", "same", {"r1", "r2"}, "r1", "allowed">>,
  <<"talkToAgents", "same", {"r1", "r2"}, "r2", "allowed">>,
  <<"talkToAgents", "other", {}, "r1", "refused">>,
  <<"talkToAgents", "other", {}, "r2", "refused">>,
  <<"talkToAgents", "other", {"r1"}, "r1", "refused">>,
  <<"talkToAgents", "other", {"r1"}, "r2", "refused">>,
  <<"talkToAgents", "other", {"r2"}, "r1", "refused">>,
  <<"talkToAgents", "other", {"r2"}, "r2", "refused">>,
  <<"talkToAgents", "other", {"r1", "r2"}, "r1", "refused">>,
  <<"talkToAgents", "other", {"r1", "r2"}, "r2", "refused">>,
  <<"repliesOnly", "same", {}, "r1", "refused">>,
  <<"repliesOnly", "same", {}, "r2", "refused">>,
  <<"repliesOnly", "same", {"r1"}, "r1", "allowed">>,
  <<"repliesOnly", "same", {"r1"}, "r2", "refused">>,
  <<"repliesOnly", "same", {"r2"}, "r1", "refused">>,
  <<"repliesOnly", "same", {"r2"}, "r2", "allowed">>,
  <<"repliesOnly", "same", {"r1", "r2"}, "r1", "allowed">>,
  <<"repliesOnly", "same", {"r1", "r2"}, "r2", "allowed">>,
  <<"repliesOnly", "other", {}, "r1", "refused">>,
  <<"repliesOnly", "other", {}, "r2", "refused">>,
  <<"repliesOnly", "other", {"r1"}, "r1", "refused">>,
  <<"repliesOnly", "other", {"r1"}, "r2", "refused">>,
  <<"repliesOnly", "other", {"r2"}, "r1", "refused">>,
  <<"repliesOnly", "other", {"r2"}, "r2", "refused">>,
  <<"repliesOnly", "other", {"r1", "r2"}, "r1", "refused">>,
  <<"repliesOnly", "other", {"r1", "r2"}, "r2", "refused">>,
  <<"roomR1", "same", {}, "r1", "refused">>,
  <<"roomR1", "same", {}, "r2", "refused">>,
  <<"roomR1", "same", {"r1"}, "r1", "allowed">>,
  <<"roomR1", "same", {"r1"}, "r2", "refused">>,
  <<"roomR1", "same", {"r2"}, "r1", "refused">>,
  <<"roomR1", "same", {"r2"}, "r2", "refused">>,
  <<"roomR1", "same", {"r1", "r2"}, "r1", "allowed">>,
  <<"roomR1", "same", {"r1", "r2"}, "r2", "refused">>,
  <<"roomR1", "other", {}, "r1", "refused">>,
  <<"roomR1", "other", {}, "r2", "refused">>,
  <<"roomR1", "other", {"r1"}, "r1", "refused">>,
  <<"roomR1", "other", {"r1"}, "r2", "refused">>,
  <<"roomR1", "other", {"r2"}, "r1", "refused">>,
  <<"roomR1", "other", {"r2"}, "r2", "refused">>,
  <<"roomR1", "other", {"r1", "r2"}, "r1", "refused">>,
  <<"roomR1", "other", {"r1", "r2"}, "r2", "refused">>,
  <<"repliesAll", "same", {}, "r1", "refused">>,
  <<"repliesAll", "same", {}, "r2", "refused">>,
  <<"repliesAll", "same", {"r1"}, "r1", "allowed">>,
  <<"repliesAll", "same", {"r1"}, "r2", "refused">>,
  <<"repliesAll", "same", {"r2"}, "r1", "refused">>,
  <<"repliesAll", "same", {"r2"}, "r2", "allowed">>,
  <<"repliesAll", "same", {"r1", "r2"}, "r1", "allowed">>,
  <<"repliesAll", "same", {"r1", "r2"}, "r2", "allowed">>,
  <<"repliesAll", "other", {}, "r1", "refused">>,
  <<"repliesAll", "other", {}, "r2", "refused">>,
  <<"repliesAll", "other", {"r1"}, "r1", "refused">>,
  <<"repliesAll", "other", {"r1"}, "r2", "refused">>,
  <<"repliesAll", "other", {"r2"}, "r1", "refused">>,
  <<"repliesAll", "other", {"r2"}, "r2", "refused">>,
  <<"repliesAll", "other", {"r1", "r2"}, "r1", "refused">>,
  <<"repliesAll", "other", {"r1", "r2"}, "r2", "refused">>
}

\* END CONFORMANCE

CONSTANTS
    Bugs,          \* defects put back (README "Mutants")
    KnownGaps,     \* gaps the board tracks; a property excuses only these
    Families,      \* which office changes a model runs (README "Models")
    Kind1,         \* the limits kind of t1 (mA's token)
    Kind2,         \* the limits kind of t2
    Owner2,        \* the member of t2: "mO" or "mA"
    Init1,         \* t1 at the start: "live" or "none" (not minted yet)
    Init2,
    NReq,          \* token requests of a behaviour (each runs once)
    NIn,           \* inbox messages of a behaviour (each runs once)
    WriteFails,    \* TRUE: an inbox entry's write can fail
    MaxSteps       \* office changes per behaviour

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Fam(f) == f \in Families

\* ---------------------------------------------------------------------------
\* The office. mO is an office owner (the heir of a deleted member), mA a
\* member with grants and maybe the workWithAgents pack. a1 is mA's agent at
\* chat in r1, a2 mO's agent at standard in r2. t1 is mA's token, t2 Owner2's.
Members == {"mA", "mO"}
Heir == "mO"
Rooms == {"r1", "r2"}
Agents == {"a1", "a2"}
Tokens == {"t1", "t2"}
TokOwner(t) == IF t = "t1" THEN "mA" ELSE Owner2
Kind(t) == IF t = "t1" THEN Kind1 ELSE Kind2
Ops == {"send", "owner", "drain"}
Slots == 1..NReq
InSlots == 1..NIn

YN(b) == IF b THEN "yes" ELSE "no"
PackName(p) == IF p THEN MEMBER_PACK ELSE "none"
RoleName(owner) == IF owner THEN "owner" ELSE "member"
TokRoomsOf(kind) == IF kind = "roomR1" THEN {"r1"} ELSE Rooms

\* The tables as functions (TLC computes each once).
SendKey(x) == <<x[1], x[2], x[3], x[4], x[5], x[6], x[7]>>
SendFn == [k \in {SendKey(x) : x \in SEND_DECISION} |->
             (CHOOSE x \in SEND_DECISION : SendKey(x) = k)[8]]
OwnerFn == [k \in {<<x[1], x[2], x[3]>> : x \in OWNER_DECISION} |->
              (CHOOSE x \in OWNER_DECISION : <<x[1], x[2], x[3]>> = k)[4]]
InboxFn == [k \in {<<x[1], x[2], x[3], x[4]>> : x \in INBOX_DECISION} |->
              (CHOOSE x \in INBOX_DECISION : <<x[1], x[2], x[3], x[4]>> = k)[5]]

\* The rule the tables write out, in words: the token's areas after the
\* replies-only cut and the pack (EFFECTIVE); room reach is the token's rooms
\* cut by the member's live rooms (an owner has every room); an agent fits
\* when the pack rule does not count or it sits at chat; a replies-only token
\* writes only as a reply, and any other write to an agent that does not fit
\* is a reply too (fit-pack, write-reply, replies-only of the Cedar rules).
\* An agent writes to a token of its manager only, from the token's rooms
\* and from a room the manager reaches now.
Eff(kind, p) ==
  CHOOSE x \in EFFECTIVE : x[1] = kind /\ x[2] = PackName(p)
RepliesKind(kind) == kind \in {"repliesOnly", "repliesAll"}
RuleSend(kind, owner, p, mr, ar, lv, hd) ==
  LET e == Eff(kind, p)
      reach == ar \in TokRoomsOf(kind) /\ (owner \/ ar \in mr)
      fits == e[5] = "no" \/ lv = "chat"
      ro == RepliesKind(kind)
      ok == e[3] = "write" /\ reach /\ (~ro \/ hd) /\ (fits \/ hd)
  IN IF ~ok THEN "refused" ELSE IF fits /\ ~ro THEN "plain" ELSE "data"
RuleOwner(kind, owner, p) ==
  IF Eff(kind, p)[4] = "write" /\ owner /\ kind # "roomR1"
  THEN "allowed" ELSE "refused"
RuleInbox(kind, same, mr, ar) ==
  IF same /\ ar \in TokRoomsOf(kind) /\ ar \in mr THEN "allowed" ELSE "refused"

RolePacks == {<<TRUE, FALSE>>, <<FALSE, FALSE>>, <<FALSE, TRUE>>}
ASSUME \A k \in LIMIT_KINDS, rp \in RolePacks, mr \in SUBSET Rooms,
          ar \in Rooms, lv \in {"chat", "standard"}, hd \in BOOLEAN :
         SendFn[<<k, RoleName(rp[1]), PackName(rp[2]), mr, ar, lv, YN(hd)>>]
           = RuleSend(k, rp[1], rp[2], mr, ar, lv, hd)
ASSUME \A k \in LIMIT_KINDS, rp \in RolePacks :
         OwnerFn[<<k, RoleName(rp[1]), PackName(rp[2])>>] = RuleOwner(k, rp[1], rp[2])
ASSUME \A k \in LIMIT_KINDS, same \in BOOLEAN, mr \in SUBSET Rooms, ar \in Rooms :
         InboxFn[<<k, IF same THEN "same" ELSE "other", mr, ar>>]
           = RuleInbox(k, same, mr, ar)
ASSUME Cardinality(SEND_DECISION) = 5 * 3 * 4 * 2 * 2 * 2
ASSUME Cardinality(DOMAIN SendFn) = Cardinality(SEND_DECISION)
ASSUME Cardinality(DOMAIN OwnerFn) = Cardinality(OWNER_DECISION)
ASSUME Cardinality(DOMAIN InboxFn) = Cardinality(INBOX_DECISION)
ASSUME {x[1] : x \in EFFECTIVE} = LIMIT_KINDS

VARIABLES
    role,      \* member -> "owner" | "member" | "gone"
    pack,      \* member -> holds the workWithAgents pack
    grants,    \* member -> rooms a member (not an owner) reaches
    epoch,     \* member -> how often the member was removed
    delPh,     \* mA's delete: "none" | "revoking" | "revoked" (closed:
               \* no mint for mA until the removal)
    agent,     \* agent -> [room, level, mgr, alive]
    tok,       \* token -> [st, heard, ep]; st "asking" (a mint
               \* request reads its body) and "queued" (its job waits in the
               \* lock) carry in ep the membership that asked
    mintPack,  \* token -> its member's pack at mint (Bug "packAtMint" reads it)
    sock,      \* token -> it has an open socket (/ws with the bearer)
    q,         \* the token store's lock (api-tokens.ts mutate): the jobs in
               \* FIFO order; the head holds it
    req,       \* slot -> a token request
    inb,       \* slot -> an agent's message to a token's inbox
    evs,       \* what happened, with what held at that step
    seen,      \* branch tags (witnesses)
    steps

vars == <<role, pack, grants, epoch, delPh, agent, tok, mintPack, sock, q,
          req, inb, evs, seen, steps>>

Present(m) == role[m] # "gone"
IsOwner(m) == role[m] = "owner"
\* memberPackOf: only a member's pack counts.
PackOn(m) == pack[m] /\ role[m] = "member"
LiveRooms(m) ==
  IF IsOwner(m) THEN Rooms ELSE IF Present(m) THEN grants[m] ELSE {}
\* isLive with the record there: minted, not revoked, not expired.
Live(t) == tok[t].st = "live"
\* The record is in the store (revoke deletes it; expiry does not).
Stored(t) == tok[t].st \in {"live", "expired"}
\* The token belongs to its member's current membership.
Minted(t) == tok[t].ep = epoch[TokOwner(t)]
\* liveTokenSocket: the member is there and the token is live and theirs.
LiveSock(t) == Present(TokOwner(t)) /\ Live(t)

IdleReq == [st |-> "idle", t |-> "t1", op |-> "send", a |-> "a1",
            packS |-> FALSE, mark |-> "none"]
IdleIn == [st |-> "idle", a |-> "a1", t |-> "t1", uid |-> "mA"]

\* Every effect record has these fields (defaults below).
Ev0 == [kind |-> "none", t |-> "t1", a |-> "a1", sockT |-> "t1",
        live |-> TRUE, minted |-> TRUE,
        ok |-> TRUE, markOk |-> TRUE, plain |-> FALSE, ro |-> FALSE,
        heard |-> FALSE, addr |-> TRUE, reach |-> TRUE]

Init ==
  /\ role = [m \in Members |-> IF m = "mO" THEN "owner" ELSE "member"]
  /\ pack = [m \in Members |-> FALSE]
  /\ grants = [m \in Members |-> IF m = "mA" THEN {"r1"} ELSE {}]
  /\ epoch = [m \in Members |-> 0]
  /\ delPh = "none"
  /\ agent = [a \in Agents |->
       IF a = "a1" THEN [room |-> "r1", level |-> "chat", mgr |-> "mA", alive |-> TRUE]
       ELSE [room |-> "r2", level |-> "standard", mgr |-> "mO", alive |-> TRUE]]
  /\ tok = [t \in Tokens |->
       [st |-> IF t = "t1" THEN Init1 ELSE Init2, heard |-> {}, ep |-> 0]]
  /\ mintPack = [t \in Tokens |-> FALSE]
  /\ sock = [t \in Tokens |-> FALSE]
  /\ q = <<>>
  /\ req = [k \in Slots |-> IdleReq]
  /\ inb = [i \in InSlots |-> IdleIn]
  /\ evs = {}
  /\ seen = {}
  /\ steps = 0

\* ---------------------------------------------------------------------------
\* Decisions. The send and owner-op answers come from the tables; p is the
\* pack the identity carries (the snapshot), everything else is live.
\* Bugs that change the decision apply only where bugged = TRUE: the fresh
\* answers a property compares with are the code's rule.

SendAns(t, a, p, bugged) ==
  LET o == TokOwner(t)
      k == Kind(t)
      mr == IF bugged /\ Bug("tokenRoomsNotCut") /\ k = "roomR1"
            THEN grants[o] \cup TokRoomsOf(k) ELSE grants[o]
      hd == (bugged /\ Bug("noHeardCheck")) \/ a \in tok[t].heard
  IN IF ~Present(o) \/ ~agent[a].alive THEN "refused"
     ELSE SendFn[<<k, RoleName(IsOwner(o)), PackName(p /\ ~IsOwner(o)),
                   mr, agent[a].room, agent[a].level, YN(hd)>>]

OwnerAns(t, p, bugged) ==
  LET o == TokOwner(t)
      k == IF bugged /\ Bug("noRepliesOnlyCut") /\ Kind(t) = "repliesAll"
           THEN "full" ELSE Kind(t)
  IN IF ~Present(o) THEN "refused"
     ELSE OwnerFn[<<k, RoleName(IsOwner(o)), PackName(p /\ ~IsOwner(o))>>]

Allows(ans) == ans # "refused"

\* ---------------------------------------------------------------------------
\* Office changes. Each counts against MaxSteps.

Office == steps < MaxSteps /\ steps' = steps + 1
Quiet == UNCHANGED <<q, req, inb, evs, seen>>

SetGrant(r, on) ==
  /\ Fam("rooms") /\ Office /\ role["mA"] = "member"
  /\ grants' = [grants EXCEPT !["mA"] = IF on THEN @ \cup {r} ELSE @ \ {r}]
  /\ grants' # grants
  /\ UNCHANGED <<role, pack, epoch, delPh, agent, tok, mintPack, sock>> /\ Quiet

MoveAgent(a, r) ==
  /\ Fam("rooms") /\ Office /\ agent[a].alive /\ agent[a].room # r
  /\ agent' = [agent EXCEPT ![a].room = r]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, tok, mintPack, sock>> /\ Quiet

SetPack(on) ==
  /\ Fam("pack") /\ Office /\ role["mA"] = "member" /\ pack["mA"] # on
  /\ pack' = [pack EXCEPT !["mA"] = on]
  /\ UNCHANGED <<role, grants, epoch, delPh, agent, tok, mintPack, sock>> /\ Quiet

\* mO made a member: no grants, no pack.
Demote ==
  /\ Fam("roles") /\ Office /\ role["mO"] = "owner"
  /\ role' = [role EXCEPT !["mO"] = "member"]
  /\ UNCHANGED <<pack, grants, epoch, delPh, agent, tok, mintPack, sock>> /\ Quiet

SetLevel(a, l) ==
  /\ Fam("level") /\ Office /\ agent[a].alive /\ agent[a].level # l
  /\ agent' = [agent EXCEPT ![a].level = l]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, tok, mintPack, sock>> /\ Quiet

SetManager(a, m) ==
  /\ Fam("manager") /\ Office /\ agent[a].alive /\ Present(m)
  /\ agent[a].mgr # m
  /\ agent' = [agent EXCEPT ![a].mgr = m]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, tok, mintPack, sock>> /\ Quiet

Kill(a) ==
  /\ Fam("kill") /\ Office /\ agent[a].alive
  /\ agent' = [agent EXCEPT ![a].alive = FALSE]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, tok, mintPack, sock>> /\ Quiet

\* The clock passes expiresAt. No lock: isLive reads the time.
Expire(t) ==
  /\ Fam("tokens") /\ Office /\ Live(t)
  /\ tok' = [tok EXCEPT ![t].st = "expired"]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, mintPack, sock>> /\ Quiet

Busy(j) == \E n \in 1..Len(q) : q[n] = j
HeldSend == Len(q) > 0 /\ q[1][1] = "req" /\ req[q[1][2]].st = "held"

\* The member's or an office owner's revoke (the same revokeApiToken): it
\* waits for the lock.
RevokeAsk(t) ==
  /\ Fam("tokens") /\ Office /\ Stored(t) /\ ~Busy(<<"revoke", t>>)
  /\ q' = Append(q, <<"revoke", t>>)
  /\ seen' = IF HeldSend THEN seen \cup {"revokeWaits"} ELSE seen
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack, sock,
                 req, inb, evs>>

\* A browser session of the member mints (apiTokens.mint, a cookie route).
\* The session is resolved before the body read, and the call to
\* mintApiToken (MintCall) comes at a later step. The executor resolves the
\* session again after the body: the delete ended the member's sessions, so
\* a session of an ended membership is refused (Bug "noResolveAfterBody":
\* not). The job carries the membership (epoch) whose session asked.
MintAsk(t) ==
  /\ Fam("mint") /\ Office /\ tok[t].st = "none" /\ Present(TokOwner(t))
  /\ tok' = [tok EXCEPT ![t] = [@ EXCEPT !.st = "asking",
                                          !.ep = epoch[TokOwner(t)]]]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, mintPack, sock, q,
                 req, inb, evs, seen>>

MintCall(t) ==
  LET o == TokOwner(t)
      dead == ~Bug("noResolveAfterBody")
              /\ (tok[t].ep # epoch[o] \/ ~Present(o))
  IN /\ tok[t].st = "asking"
     /\ IF dead
        THEN /\ tok' = [tok EXCEPT ![t].st = "none"]
             /\ seen' = seen \cup {"mintBodyRefused"}
             /\ UNCHANGED q
        ELSE /\ q' = Append(q, <<"mint", t, tok[t].ep>>)
             /\ tok' = [tok EXCEPT ![t].st = "queued"]
             /\ UNCHANGED seen
     /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, mintPack, sock,
                    req, inb, evs, steps>>

\* mA's delete (office-users-routes.ts): the agents pass to the heir, then
\* closeApiTokensOfUser (a lock job: the tokens go and mA is closed for
\* mints), then an await, then the record goes (removeOwnerUnlessStranding)
\* and reopenApiTokensOfUser. mA is no owner, so it never strands.
DelStart ==
  /\ Fam("delete") /\ Office /\ role["mA"] = "member" /\ delPh = "none"
  /\ IsOwner(Heir)
  /\ agent' = [a \in Agents |->
                IF agent[a].mgr = "mA" THEN [agent[a] EXCEPT !.mgr = Heir]
                ELSE agent[a]]
  /\ delPh' = "revoking"
  /\ q' = Append(q, <<"del", "mA">>)
  /\ UNCHANGED <<role, pack, grants, epoch, tok, mintPack, sock, req, inb,
                 evs, seen>>

DelFinish ==
  /\ delPh = "revoked"
  /\ role' = [role EXCEPT !["mA"] = "gone"]
  /\ grants' = [grants EXCEPT !["mA"] = {}]
  /\ pack' = [pack EXCEPT !["mA"] = FALSE]
  /\ epoch' = [epoch EXCEPT !["mA"] = @ + 1]
  /\ delPh' = "none"
  /\ UNCHANGED <<agent, tok, mintPack, sock, steps>> /\ Quiet

\* An owner restores mA from Removed members: same id, a grant on r1. The
\* restore first revokes mA's tokens (revokeApiTokensOfUser, a lock job),
\* then the record returns (RunRestore). A mint job queued before it runs
\* first and finds no record. Bug "noRevokeAtRestore": the record returns
\* at once, with no lock job.
Restore ==
  /\ Fam("delete") /\ Office /\ role["mA"] = "gone"
  /\ ~Busy(<<"restore", "mA">>)
  /\ IF Bug("noRevokeAtRestore")
     THEN /\ role' = [role EXCEPT !["mA"] = "member"]
          /\ grants' = [grants EXCEPT !["mA"] = {"r1"}]
          /\ UNCHANGED q
     ELSE /\ q' = Append(q, <<"restore", "mA">>)
          /\ UNCHANGED <<role, grants>>
  /\ UNCHANGED <<pack, epoch, delPh, agent, tok, mintPack, sock, req, inb,
                 evs, seen>>

\* The bearer upgrade of /ws: it resolves the token like a request.
SockOpen(t) ==
  /\ Live(t) /\ Present(TokOwner(t)) /\ ~sock[t]
  /\ sock' = [sock EXCEPT ![t] = TRUE]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack, steps>>
  /\ Quiet

\* ---------------------------------------------------------------------------
\* Lock jobs of the office: each runs as the head, in one step.

Pop == q' = Tail(q)

RunRevoke(t) ==
  /\ Len(q) > 0 /\ q[1] = <<"revoke", t>> /\ Pop
  /\ tok' = [tok EXCEPT ![t].st = IF Stored(t) THEN "revoked" ELSE @]
  /\ sock' = [sock EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, mintPack, req, inb,
                 evs, seen, steps>>

\* mintApiToken refuses, in the lock, a closed member (their delete
\* started) or one with no record (task 1c27b906). Else the token belongs to
\* the membership that asked.
RunMint(t) ==
  /\ Len(q) > 0 /\ q[1][1] = "mint" /\ q[1][2] = t /\ Pop
  /\ LET o == TokOwner(t)
         closed == o = "mA" /\ delPh = "revoked"
         late == q[1][3] # epoch[o]
         tags == (IF closed THEN {"mintInGap"} ELSE {})
                 \cup (IF late THEN {"mintAfterRemoval"} ELSE {})
     IN IF (closed /\ ~Bug("mintIgnoresClose"))
           \/ (~Present(o) /\ ~Bug("mintIgnoresMember"))
        THEN /\ tok' = [tok EXCEPT ![t].st = "none"]
             /\ seen' = seen \cup tags \cup {"mintRefused"}
             /\ UNCHANGED mintPack
        ELSE /\ tok' = [tok EXCEPT ![t] = [st |-> "live", heard |-> {},
                                           ep |-> q[1][3]]]
             /\ seen' = seen \cup tags \cup {"minted"}
             /\ mintPack' = [mintPack EXCEPT ![t] = PackOn(o)]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, sock, req, inb, evs,
                 steps>>

RunDel ==
  /\ Len(q) > 0 /\ q[1] = <<"del", "mA">> /\ Pop
  /\ tok' = [t \in Tokens |->
              IF TokOwner(t) = "mA" /\ Stored(t) /\ ~Bug("keepTokensOnDelete")
              THEN [tok[t] EXCEPT !.st = "revoked"] ELSE tok[t]]
  /\ sock' = [t \in Tokens |->
               IF TokOwner(t) = "mA" /\ ~Bug("keepTokensOnDelete")
               THEN FALSE ELSE sock[t]]
  /\ delPh' = "revoked"
  /\ UNCHANGED <<role, pack, grants, epoch, agent, mintPack, req, inb, evs,
                 seen, steps>>

RunRestore ==
  /\ Len(q) > 0 /\ q[1] = <<"restore", "mA">> /\ Pop
  /\ tok' = [t \in Tokens |->
              IF TokOwner(t) = "mA" /\ Stored(t)
              THEN [tok[t] EXCEPT !.st = "revoked"] ELSE tok[t]]
  /\ sock' = [t \in Tokens |-> IF TokOwner(t) = "mA" THEN FALSE ELSE sock[t]]
  /\ role' = [role EXCEPT !["mA"] = "member"]
  /\ grants' = [grants EXCEPT !["mA"] = {"r1"}]
  /\ UNCHANGED <<pack, epoch, delPh, agent, mintPack, req, inb, evs, seen,
                 steps>>

\* ---------------------------------------------------------------------------
\* A token request. Resolve (auth-middleware.ts bearer branch,
\* resolveApiToken, withMemberPack) stamps the identity; the body read
\* (executor.ts `await req.text()`) lets the office move; Authorize resolves
\* the token again (opts.resolveAgain, authenticateAgain: a dead token gets
\* 401, the pack is stamped again) and runs authorizeRoute on that stamp and
\* the live office. Bug "noResolveAfterBody": authorize on the first stamp.

\* resolveApiToken takes the token (Bug "noResolveExpiry": an expired one
\* too), and withMemberPack stamps the pack.
Resolvable(t) == Live(t) \/ (Bug("noResolveExpiry") /\ tok[t].st = "expired")
Stamp(t) == IF Bug("packAtMint") THEN mintPack[t] ELSE PackOn(TokOwner(t))

Resolve(k, t, op, a) ==
  /\ req[k].st = "idle"
  /\ Resolvable(t)
  /\ Present(TokOwner(t))
  /\ req' = [req EXCEPT ![k] =
       [IdleReq EXCEPT !.st = "body", !.t = t, !.op = op, !.a = a,
          !.packS = Stamp(t)]]
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack, sock,
                 q, inb, evs, seen, steps>>

\* The facts of a token effect at this step, for request r.
ReqEv(r, kind, ans, mark) ==
  LET t == r.t
      markOkAt(x) == mark # "plain" \/ x = "plain"
  IN [Ev0 EXCEPT !.kind = kind, !.t = t, !.a = r.a,
        !.live = Live(t), !.minted = Minted(t),
        !.ok = Allows(IF kind = "drain" THEN "allowed"
                      ELSE IF kind = "send" THEN SendAns(t, r.a, PackOn(TokOwner(t)), FALSE)
                      ELSE OwnerAns(t, PackOn(TokOwner(t)), FALSE)),
        !.markOk = kind # "send" \/ markOkAt(SendAns(t, r.a, PackOn(TokOwner(t)), FALSE)),
        !.plain = mark = "plain", !.ro = RepliesKind(Kind(t)),
        !.heard = r.a \in tok[t].heard]

Authorize(k) ==
  LET r == req[k]
      again == ~Bug("noResolveAfterBody")
      dead == again /\ ~(Resolvable(r.t) /\ Present(TokOwner(r.t)))
      p == IF again THEN Stamp(r.t) ELSE r.packS
      ans == IF dead THEN "refused"
             ELSE CASE r.op = "send" -> SendAns(r.t, r.a, p, TRUE)
                    [] r.op = "owner" -> OwnerAns(r.t, p, TRUE)
                    [] OTHER -> "allowed"
      r2 == [r EXCEPT !.mark = IF r.op = "send" THEN ans ELSE "none"]
  IN /\ r.st = "body"
     /\ IF ~Allows(ans)
        THEN /\ req' = [req EXCEPT ![k].st = "done"]
             /\ seen' = seen \cup {IF dead THEN "bodyRefused" ELSE "authRefused"}
             /\ UNCHANGED <<q, evs>>
        ELSE IF r.op = "owner"
        THEN /\ req' = [req EXCEPT ![k] = [r2 EXCEPT !.st = "done"]]
             /\ evs' = evs \cup {ReqEv(r2, "owner", ans, "none")}
             /\ UNCHANGED <<q, seen>>
        ELSE /\ req' = [req EXCEPT ![k] = [r2 EXCEPT !.st = "queued"]]
             /\ q' = Append(q, <<"req", k>>)
             /\ UNCHANGED <<evs, seen>>
     /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack,
                    sock, inb, steps>>

\* The job of request k holds the lock (or, with Bug "noTokenLock", runs
\* where it waits).
Holds(j) == Len(q) > 0 /\ (q[1] = j \/ (Bug("noTokenLock") /\ Busy(j)))
Release(j) == q' = SelectSeq(q, LAMBDA x : x # j)

\* sendApiTokenMessage: isLive, then send(). send() first runs decide(),
\* which authorizes again (ctx.authorizeAgain: the token resolved again, so
\* the live pack; room access, fit and the reply right, live) and takes the
\* mark there; then sendMessage reaches its acceptance before its first
\* await. The checks and the delivery are one step. Bug
\* "sendCheckBeforeLock": the answer and the mark of Authorize (gap
\* sendQueueStale before task 61c3af30). Bug "noResolveAfterBody" (no
\* resolveAgain): the first stamp here too.
SendRun(k) ==
  LET r == req[k]
      j == <<"req", k>>
      p == IF Bug("noResolveAfterBody") THEN r.packS ELSE Stamp(r.t)
      ans == IF Bug("sendCheckBeforeLock") THEN r.mark
             ELSE SendAns(r.t, r.a, p, TRUE)
      live == Live(r.t) \/ Bug("noSendLiveCheck")
  IN /\ r.st = "queued" /\ r.op = "send" /\ Holds(j)
     /\ IF live /\ agent[r.a].alive /\ Allows(ans)
        THEN /\ req' = [req EXCEPT ![k].st = "held"]
             /\ evs' = evs \cup {ReqEv(r, "send", ans, ans)}
             /\ UNCHANGED <<q, seen>>
        ELSE /\ req' = [req EXCEPT ![k].st = "done"]
             /\ Release(j)
             /\ seen' = seen \cup {IF ~Live(r.t) THEN "sendDead"
                                   ELSE IF ~agent[r.a].alive THEN "sendNoAgent"
                                   ELSE "sendRefusedInLock"}
             /\ UNCHANGED evs
     /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack,
                    sock, inb, steps>>

\* A log entry of token t: onLogEntry pushes it to t's open socket through
\* liveTokenSocket, which closes a dead one. Bug "pushAll": to every socket.
PushEvs(t, a) ==
  {[Ev0 EXCEPT !.kind = "push", !.t = t, !.a = a, !.sockT = s,
               !.live = LiveSock(s), !.minted = Minted(s)] :
     s \in {s \in Tokens : sock[s] /\ (s = t \/ Bug("pushAll"))
                         /\ (LiveSock(s) \/ Bug("noSocketLiveCheck"))}}
SockAfter(t) ==
  [s \in Tokens |-> IF sock[s] /\ (s = t \/ Bug("pushAll")) /\ ~LiveSock(s)
                      /\ ~Bug("noSocketLiveCheck")
                    THEN FALSE ELSE sock[s]]

\* After `await send()`: commitEntry writes the to_agent entry and pushes it.
SendCommit(k) ==
  LET r == req[k]
      j == <<"req", k>>
  IN /\ r.st = "held" /\ Holds(j)
     /\ Release(j)
     /\ req' = [req EXCEPT ![k].st = "done"]
     /\ evs' = evs \cup PushEvs(r.t, r.a)
     /\ sock' = SockAfter(r.t)
     /\ seen' = IF \E s \in Tokens : sock[s] /\ ~SockAfter(r.t)[s]
                THEN seen \cup {"sockClosed"} ELSE seen
     /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack,
                    inb, steps>>

\* drainApiTokenInbox: isLive inside the lock, then the file read. The
\* answer is recorded at the isLive step (README "Left out": an expiry
\* during the read). Bug "drainTimeAtCall": the check uses the time of the
\* call, so a token that expired in the wait still passes.
DrainRun(k) ==
  LET r == req[k]
      j == <<"req", k>>
  IN /\ r.st = "queued" /\ r.op = "drain" /\ Holds(j)
     /\ Release(j)
     /\ req' = [req EXCEPT ![k].st = "done"]
     /\ IF Live(r.t) \/ Bug("noDrainLiveCheck")
           \/ (Bug("drainTimeAtCall") /\ tok[r.t].st = "expired")
        THEN /\ evs' = evs \cup {ReqEv(r, "drain", "allowed", "none")}
             /\ UNCHANGED seen
        ELSE /\ seen' = seen \cup {"drainDead"}
             /\ UNCHANGED evs
     /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack,
                    sock, inb, steps>>

\* ---------------------------------------------------------------------------
\* An agent's message to a token's inbox (apiTokenInbox.send). The
\* precondition apiTokenInboxTargetAvailable (apiTokenInboxSenderOf: live,
\* owned by the agent's manager, the agent in the token's rooms and in a room
\* the manager reaches) and the handler (it reads the manager) run in one
\* step; enqueueApiTokenInboxMessage waits for the lock and reads the same
\* decision again there.

AddrOk(t, a) ==
  /\ Live(t)
  /\ agent[a].mgr = TokOwner(t)
  /\ agent[a].room \in TokRoomsOf(Kind(t))

\* A room-limited token takes only agents in its rooms. Bug
\* "noInboxRoomCheck": neither the precondition nor the write checks it.
InboxRooms(a, t) ==
  agent[a].room \in TokRoomsOf(Kind(t)) \/ Bug("noInboxRoomCheck")

\* The manager reaches the agent's room. Bug "noInboxMemberReach": nobody
\* checks it (gap inboxOutsideReach before task 61c3af30).
InboxReach(a) ==
  agent[a].room \in LiveRooms(agent[a].mgr) \/ Bug("noInboxMemberReach")

InboxPost(i, a, t) ==
  /\ inb[i].st = "idle" /\ agent[a].alive /\ Live(t)
  /\ (agent[a].mgr = TokOwner(t) \/ Bug("noInboxOwnerCheck") \/ Bug("noPreOwnerCheck"))
  /\ InboxRooms(a, t)
  /\ InboxReach(a)
  /\ inb' = [inb EXCEPT ![i] = [st |-> "queued", a |-> a, t |-> t,
                                uid |-> agent[a].mgr]]
  /\ q' = Append(q, <<"inbox", i>>)
  /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, tok, mintPack, sock,
                 req, evs, seen, steps>>

EntryEv(m, ok) ==
  [Ev0 EXCEPT !.kind = "entry", !.t = m.t, !.a = m.a,
     !.live = Live(m.t), !.minted = Minted(m.t),
     !.addr = AddrOk(m.t, m.a),
     !.reach = agent[m.a].room \in LiveRooms(TokOwner(m.t))]

\* Inside the lock: the record is there and live, and the sender decision is
\* read again with the live office (the agent alive, its manager the
\* record's owner, the agent in the token's rooms and in a room the manager
\* reaches); then the entry and, for a token with limits, the agent's reply
\* right, in one step. Bug "inboxCheckBeforeLock": the write checks only
\* that the record's owner is the manager read before the wait (gap
\* inboxQueueStale before task 61c3af30). Bug "noInboxOwnerCheck" drops the
\* owner check here and in the precondition; Bug "noPreOwnerCheck" only in
\* the precondition. With WriteFails the append can throw: the reply right
\* is undone.
InboxRun(i) ==
  LET m == inb[i]
      j == <<"inbox", i>>
      t == m.t
      a == m.a
      owner == IF Bug("inboxCheckBeforeLock") THEN m.uid ELSE agent[a].mgr
      again == Bug("inboxCheckBeforeLock")
               \/ (agent[a].alive /\ InboxRooms(a, t) /\ InboxReach(a))
      okRec == Stored(t) /\ (owner = TokOwner(t) \/ Bug("noInboxOwnerCheck"))
               /\ (Live(t) \/ Bug("noEnqueueLiveCheck")) /\ again
      limited == Kind(t) # "full"
  IN /\ m.st = "queued" /\ Holds(j)
     /\ Release(j)
     /\ inb' = [inb EXCEPT ![i].st = "done"]
     /\ IF ~okRec
        THEN /\ seen' = seen \cup {IF Live(t) THEN "inboxSenderRefused"
                                   ELSE "inboxRefused"}
             /\ UNCHANGED <<tok, evs, sock>>
        ELSE \/ /\ evs' = evs \cup {EntryEv(m, TRUE)} \cup PushEvs(t, a)
                /\ sock' = SockAfter(t)
                /\ tok' = IF limited
                          THEN [tok EXCEPT ![t].heard = @ \cup {a}] ELSE tok
                /\ UNCHANGED seen
             \/ /\ WriteFails
                /\ tok' = IF limited /\ Bug("heardOnFailedWrite")
                          THEN [tok EXCEPT ![t].heard = @ \cup {a}] ELSE tok
                /\ seen' = seen \cup {"writeFailed"}
                /\ UNCHANGED <<evs, sock>>
     /\ UNCHANGED <<role, pack, grants, epoch, delPh, agent, mintPack, req,
                    steps>>

\* ---------------------------------------------------------------------------

Next ==
  \/ \E r \in Rooms, on \in BOOLEAN : SetGrant(r, on)
  \/ \E a \in Agents, r \in Rooms : MoveAgent(a, r)
  \/ \E on \in BOOLEAN : SetPack(on)
  \/ Demote
  \/ \E a \in Agents, l \in {"chat", "standard"} : SetLevel(a, l)
  \/ \E a \in Agents, m \in Members : SetManager(a, m)
  \/ \E a \in Agents : Kill(a)
  \/ \E t \in Tokens : Expire(t) \/ RevokeAsk(t) \/ MintAsk(t) \/ SockOpen(t)
       \/ MintCall(t) \/ RunRevoke(t) \/ RunMint(t)
  \/ DelStart \/ RunDel \/ DelFinish \/ Restore \/ RunRestore
  \/ \E k \in Slots, t \in Tokens, op \in Ops, a \in Agents : Resolve(k, t, op, a)
  \/ \E k \in Slots : Authorize(k) \/ SendRun(k) \/ SendCommit(k) \/ DrainRun(k)
  \/ \E i \in InSlots, a \in Agents, t \in Tokens : InboxPost(i, a, t)
  \/ \E i \in InSlots : InboxRun(i)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties. A KnownGaps flag excuses only an effect whose own facts show
\* that gap's window: the decision held when the window opened and not when
\* it closed.

TypeOK ==
  /\ role \in [Members -> {"owner", "member", "gone"}]
  /\ \A t \in Tokens :
       tok[t].st \in {"none", "asking", "queued", "live", "expired", "revoked"}
  /\ \A k \in Slots : req[k].st \in {"idle", "body", "queued", "held", "done"}

\* An expired or revoked token makes no call: a delivery, an owner op and a
\* drain answer happen only while the token is live.
NoDeadCall ==
  \A e \in evs : e.kind \in {"send", "owner", "drain"} => e.live

\* An expired or revoked token receives no new message: no inbox entry, no
\* socket push, no drain answer for a dead token.
NoDeadInbox ==
  \A e \in evs : e.kind \in {"entry", "push", "drain"} => e.live

\* A token's effect fits its member's current reach and its own limits: the
\* live role, rooms and pack and the token's kind allow it at that step.
WithinReach ==
  \A e \in evs : e.kind \in {"send", "owner"} => e.ok

\* Text reaches an agent unmarked only when the agent fits the token's live
\* pack and the token is not replies-only, at the delivery.
MarkedText ==
  \A e \in evs : e.kind = "send" => e.markOk

\* A replies-only token writes only replies to agents that wrote to it,
\* marked replies only, and never an owner op.
RepliesOnlyReplies ==
  \A e \in evs :
    e.ro =>
      /\ e.kind # "owner"
      /\ e.kind = "send" => e.heard /\ ~e.plain

\* An agent's reply right on a token comes only from an entry it wrote.
HeardHonest ==
  \A t \in Tokens : \A a \in tok[t].heard :
    \E e \in evs : e.kind = "entry" /\ e.t = t /\ e.a = a

\* The inbox delivers an agent's message only to the token it addressed,
\* while that token is live, belongs to the agent's manager and has the
\* agent's room, at the write. A socket gets only its own token's entries.
InboxToAddressee ==
  /\ \A e \in evs : e.kind = "entry" => e.addr
  /\ \A e \in evs : e.kind = "push" => e.sockT = e.t

\* At the write, the token's member reaches the agent's room.
InboxWithinReach ==
  \A e \in evs : e.kind = "entry" => e.reach

\* No token minted before its member's removal acts after the removal or
\* after a restore.
NoRemovedToken ==
  \A e \in evs :
    e.kind \in {"send", "owner", "drain", "entry", "push"} => e.minted

\* While mA is removed, the store keeps no token of mA.
NoTokenOfRemoved ==
  role["mA"] = "gone" => \A t \in Tokens : TokOwner(t) = "mA" => ~Stored(t)

\* Witnesses: each must be reachable (check.sh expects each violated).
W_SendPlain == ~\E e \in evs : e.kind = "send" /\ e.plain
W_SendData == ~\E e \in evs : e.kind = "send" /\ ~e.plain
W_RepliesOnlyReply == ~\E e \in evs : e.kind = "send" /\ e.ro
W_Owner == ~\E e \in evs : e.kind = "owner"
W_Drain == ~\E e \in evs : e.kind = "drain"
W_Entry == ~\E e \in evs : e.kind = "entry"
W_Push == ~\E e \in evs : e.kind = "push"
W_Revoked == ~\E t \in Tokens : tok[t].st = "revoked"
W_Expired == ~\E t \in Tokens : tok[t].st = "expired"
W_Removed == role["mA"] # "gone"
W_Restored == ~(role["mA"] = "member" /\ epoch["mA"] > 0)
W_Seen(tag) == tag \notin seen
W_Minted == W_Seen("minted")
W_RevokeWaits == W_Seen("revokeWaits")
W_AuthRefused == W_Seen("authRefused")
W_BodyRefused == W_Seen("bodyRefused")
W_SendDead == W_Seen("sendDead")
W_SendRefusedInLock == W_Seen("sendRefusedInLock")
W_DrainDead == W_Seen("drainDead")
W_InboxRefused == W_Seen("inboxRefused")
W_InboxSenderRefused == W_Seen("inboxSenderRefused")
W_SockClosed == W_Seen("sockClosed")
W_WriteFailed == W_Seen("writeFailed")
W_MintInGap == W_Seen("mintInGap")
W_MintAfterRemoval == W_Seen("mintAfterRemoval")
W_MintRefused == W_Seen("mintRefused")
W_MintBodyRefused == W_Seen("mintBodyRefused")

=============================================================================
