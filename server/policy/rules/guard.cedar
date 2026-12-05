// The route guards (row 2): stage 1 and the route's guard, by guard id
// (server/policy/route-guard.ts). One permit per guard id of GUARD_FACTS; a
// composition is written out in its own permit. The TS guards these replace
// (task 00d83732 slice 6), with the reasons for their shapes, are frozen in
// server/test-support/guards-frozen.ts.
// Shared clauses, as written in each permit:
//   owner identity   scope "user" and role "owner" (isOfficeOwnerIdentity)
//   owner reach      an owner identity, or no room limit and an agent, an app
//                    acting for one or an API token whose user is an owner
//                    (hasOfficeOwnerReach)
//   self             paramUserId names the caller: both non-empty and equal

// Stage 1: a capability route needs one of its capabilities.
@id("guard-stage-1")
forbid (principal, action == Action::"route.guard", resource)
when {
  resource.stage1 == "capability" &&
  !principal.caps.containsAny(resource.required)
};

// Facts no identity can have (server/identity/index.ts and member-pack.ts).
@id("guard-facts-invalid")
forbid (principal, action == Action::"route.guard", resource)
when {
  !["user", "api", "agent", "cron-run", "app"].contains(principal.scope) ||
  !["owner", "member"].contains(principal.role) ||
  (principal.role == "owner" && !["user", "api"].contains(principal.scope)) ||
  (principal.scope == "agent" && !principal.actsForAgent) ||
  (principal.actsForAgent && !["agent", "app"].contains(principal.scope)) ||
  (principal.roomLimited && !principal.hasTokenLimits) ||
  (principal.scope == "user" && principal.roomLimited) ||
  ((principal.agentId != "") != (principal.scope == "agent")) ||
  (principal.cronjobId != "" && principal.scope != "cron-run") ||
  (principal.runId != "" && principal.scope != "cron-run") ||
  (principal.apiTokenId != "" && principal.scope != "api") ||
  (principal.appName != "" && principal.scope != "app") ||
  !["capability", "authenticated"].contains(resource.stage1) ||
  ((principal.reachAgentId != "") != principal.actsForAgent) ||
  (principal.scope == "agent" && principal.reachAgentId != principal.agentId) ||
  // A live agent has no killed record (office-persistence.ts).
  (context.agentLive &&
   (context.killedRoomKnown || context.killedManagerUserId != "")) ||
  (context.killedRoomExists && !context.killedRoomKnown) ||
  (context.bodySenderAgentId != "" && !context.bodySenderSet) ||
  // A member's session always names its member (identityFromSession), only
  // a session holds user:self, and the owner lookup needs a userId.
  (principal.scope == "user" && principal.userId == "") ||
  (principal.caps.contains("user:self") && principal.scope != "user") ||
  (context.ownerUser && principal.userId == "")
};

@id("guard:operationalAuthenticated")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "operationalAuthenticated" &&
  !(principal.scope == "app" && !principal.actsForAgent)
};

@id("guard:and(notApp,operationalAuthenticated)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(notApp,operationalAuthenticated)" &&
  principal.scope != "app"
};

@id("guard:and(operationalAuthenticated,hasOwningUser)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(operationalAuthenticated,hasOwningUser)" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  principal.userId != ""
};

@id("guard:authenticated")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "authenticated" &&
  principal.scope != "app" &&
  principal.scope != "api"
};

@id("guard:agentReferenceReader")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentReferenceReader" &&
  ["user", "api", "agent", "cron-run"].contains(principal.scope)
};

@id("guard:agentDirectoryReader")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentDirectoryReader" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  (principal.scope != "api" ||
   principal.caps.contains("api:discover-agents"))
};

@id("guard:userScope")
permit (principal, action == Action::"route.guard", resource)
when { resource.guard == "userScope" && principal.scope == "user" };

@id("guard:memberScope")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "memberScope" &&
  ["user", "api"].contains(principal.scope)
};

@id("guard:userOrApi")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "userOrApi" &&
  ["user", "api"].contains(principal.scope) &&
  principal.userId != ""
};

@id("guard:taskDelete")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "taskDelete" &&
  (["user", "api"].contains(principal.scope) || principal.actsForAgent)
};

@id("guard:appScope")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "appScope" &&
  principal.scope == "app" &&
  principal.appName != ""
};

@id("guard:agentTokenSender")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentTokenSender" &&
  principal.scope == "agent" &&
  principal.agentId != ""
};

@id("guard:apiTokenInboxSelf")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "apiTokenInboxSelf" &&
  principal.scope == "api" &&
  principal.apiTokenId != ""
};

@id("guard:agentParamMustEqualTokenAgent")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentParamMustEqualTokenAgent" &&
  principal.scope == "agent" &&
  principal.agentId != "" &&
  principal.agentId == context.paramId
};

@id("guard:runParamMustEqualTokenRun")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "runParamMustEqualTokenRun" &&
  principal.scope == "cron-run" &&
  principal.cronjobId != "" &&
  principal.runId != "" &&
  principal.cronjobId == context.paramId &&
  principal.runId == context.paramRunId
};

@id("guard:discordSelf")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "discordSelf" &&
  (principal.scope == "user" || principal.actsForAgent) &&
  principal.userId != ""
};

@id("guard:integrationOfficeReader")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "integrationOfficeReader" &&
  (["user", "api"].contains(principal.scope) || principal.actsForAgent) &&
  principal.userId != ""
};

@id("guard:officeOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "officeOwner" &&
  principal.scope == "user" &&
  principal.role == "owner"
};

@id("guard:officeOwnerOrOwnersAgent")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "officeOwnerOrOwnersAgent" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (principal.scope == "agent" &&
    !principal.hasTokenLimits &&
    context.ownerUser))
};

// The owner-reach guards (hasOfficeOwnerReach), one permit per id.
@id("guard:integrationOfficeOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "integrationOfficeOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:officeSettingsOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "officeSettingsOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:memberPinsOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "memberPinsOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:memberOsUserOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "memberOsUserOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:auditOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "auditOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:agentManagerOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentManagerOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:officeEnvOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "officeEnvOwner" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited && principal.scope == "api" && context.ownerUser))
};

@id("guard:selfOrOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "selfOrOwner" &&
  principal.scope == "user" &&
  (principal.role == "owner" ||
   (context.paramUserId != "" && context.paramUserId == principal.userId))
};

@id("guard:selfUserOrApi")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "selfUserOrApi" &&
  ["user", "api"].contains(principal.scope) &&
  principal.userId != "" &&
  context.paramUserId == principal.userId
};

@id("guard:selfOrEnvOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "selfOrEnvOwner" &&
  ((["user", "api"].contains(principal.scope) &&
    principal.userId != "" &&
    context.paramUserId == principal.userId) ||
   (principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited && principal.scope == "api" && context.ownerUser))
};

@id("guard:integrationSelfOrOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "integrationSelfOrOwner" &&
  (["user", "api"].contains(principal.scope) || principal.actsForAgent) &&
  principal.userId != "" &&
  (context.paramUserId == principal.userId ||
   (principal.scope == "user" && principal.role == "owner") ||
   (!principal.roomLimited &&
    (principal.actsForAgent || principal.scope == "api") &&
    context.ownerUser))
};

@id("guard:or(selfOrOwner,proxyMemberPrompt)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "or(selfOrOwner,proxyMemberPrompt)" &&
  ((principal.scope == "user" &&
    (principal.role == "owner" ||
     (context.paramUserId != "" && context.paramUserId == principal.userId))) ||
   ((principal.actsForAgent || principal.scope == "api") &&
    principal.userId != "" &&
    context.paramUserId != "" &&
    (context.paramUserId == principal.userId ||
     (!principal.roomLimited && context.ownerUser))))
};

@id("guard:or(selfOrOwner,proxyMemberRename)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "or(selfOrOwner,proxyMemberRename)" &&
  ((principal.scope == "user" &&
    (principal.role == "owner" ||
     (context.paramUserId != "" && context.paramUserId == principal.userId))) ||
   (principal.actsForAgent &&
    principal.userId != "" &&
    context.paramUserId != "" &&
    (context.paramUserId == principal.userId ||
     (!principal.roomLimited && context.ownerUser))))
};

// The kind B guards (slice 5): they read a room answer, a resource's owner
// or maker, a killed agent or the body (context facts, route-guard.ts
// GUARD_FACTS). A room answer (context.*RoomAccess, sharesMemberRoom,
// cronRunVisible) is hasRoomAccess or cronRunVisibleTo as the TS gives it:
// rows 9 and 10, which move last. Every owner or maker equality also needs
// the lookup non-empty, so two empty ids never match.
//   room-limited own arm   !principal.roomLimited || the resource's room
//                          answer (ownArmInTokenRooms)

@id("guard:agentParam(id)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentParam(id)" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  context.agentRoomAccess
};

@id("guard:and(notApp,agentParam(id))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(notApp,agentParam(id))" &&
  principal.scope != "app" &&
  context.agentRoomAccess
};

@id("guard:and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  (principal.scope != "api" ||
   principal.caps.contains("api:discover-agents")) &&
  context.agentRoomAccess
};

@id("guard:and(agentParam(id),agentKill)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(agentParam(id),agentKill)" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  context.agentRoomAccess &&
  (principal.caps.contains("agent:manage") ||
   (principal.scope == "agent" &&
    principal.agentId != "" &&
    context.agentSpawnerAgentId == principal.agentId))
};

@id("guard:and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  context.agentRoomAccess &&
  context.bodyTargetRoomAccess
};

@id("guard:requiresRoomAccess(paramRoomId:roomId)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "requiresRoomAccess(paramRoomId:roomId)" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  context.paramRoomAccess
};

@id("guard:requiresRoomAccess(bodyRoomId:roomId)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "requiresRoomAccess(bodyRoomId:roomId)" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  context.bodyRoomAccess
};

@id("guard:and(authenticated,agentFilesUpload)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(authenticated,agentFilesUpload)" &&
  principal.scope != "app" &&
  principal.scope != "api" &&
  context.agentRoomAccess
};

// A live agent's files follow its room; a killed agent's its last room, and
// once that room is gone, an owner's reach; else a run stream's visibility.
@id("guard:and(authenticated,agentFilesRead)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(authenticated,agentFilesRead)" &&
  principal.scope != "app" &&
  principal.scope != "api" &&
  context.paramId != "" &&
  ((context.agentLive && context.agentRoomAccess) ||
   (!context.agentLive &&
    context.killedRoomKnown &&
    ((context.killedRoomExists && context.killedRoomAccess) ||
     (!context.killedRoomExists &&
      ((principal.scope == "user" && principal.role == "owner") ||
       (!principal.roomLimited &&
        (principal.actsForAgent || principal.scope == "api") &&
        context.ownerUser))))) ||
   (!context.agentLive &&
    !context.killedRoomKnown &&
    context.cronRunVisible))
};

@id("guard:messageSend")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "messageSend" &&
  ((["user", "api"].contains(principal.scope) && context.agentRoomAccess) ||
   (principal.scope == "agent" &&
    principal.agentId != "" &&
    (!context.bodySenderSet ||
     context.bodySenderAgentId == principal.agentId)) ||
   (principal.scope == "cron-run" &&
    principal.cronjobId != "" &&
    context.paramId != "" &&
    context.runJobCreatorUserId != "" &&
    context.runJobCreatorUserId == principal.userId &&
    context.agentRoomAccess))
};

// A stop is not a message: an agent stops only agents in its manager's
// rooms (task 9d6ea9e9), though it messages any agent.
@id("guard:agentAbort")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "agentAbort" &&
  ((["user", "api"].contains(principal.scope) && context.agentRoomAccess) ||
   (principal.scope == "agent" &&
    principal.agentId != "" &&
    context.agentRoomAccess))
};

@id("guard:scheduledMessagesOwner")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "scheduledMessagesOwner" &&
  ((["user", "api"].contains(principal.scope) && context.agentRoomAccess) ||
   (principal.scope == "agent" &&
    principal.agentId != "" &&
    principal.agentId == context.paramId))
};

@id("guard:conversationReset")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "conversationReset" &&
  ((["user", "api"].contains(principal.scope) && context.agentRoomAccess) ||
   (principal.scope == "agent" &&
    ((principal.caps.contains("agent:converse") && context.agentRoomAccess) ||
     (!principal.caps.contains("agent:converse") &&
      principal.agentId != "" &&
      principal.agentId == context.paramId))) ||
   (principal.scope == "app" &&
    principal.actsForAgent &&
    principal.caps.contains("agent:converse") &&
    context.agentRoomAccess))
};

@id("guard:and(notApp,conversationReset)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(notApp,conversationReset)" &&
  principal.scope != "app" &&
  ((["user", "api"].contains(principal.scope) && context.agentRoomAccess) ||
   (principal.scope == "agent" &&
    ((principal.caps.contains("agent:converse") && context.agentRoomAccess) ||
     (!principal.caps.contains("agent:converse") &&
      principal.agentId != "" &&
      principal.agentId == context.paramId))) ||
   (principal.scope == "app" &&
    principal.actsForAgent &&
    principal.caps.contains("agent:converse") &&
    context.agentRoomAccess))
};

@id("guard:liveAgentReadAccess")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "liveAgentReadAccess" &&
  ((["user", "api"].contains(principal.scope) && context.agentRoomAccess) ||
   (principal.scope == "agent" &&
    ((principal.agentId != "" && principal.agentId == context.paramId) ||
     context.agentRoomAccess)) ||
   (principal.scope == "app" &&
    principal.actsForAgent &&
    context.agentRoomAccess))
};

// The live arm is a bare room check, though conversationReset refuses that
// shape: a reset is a MUTATION, and a room check there would let an agent
// reset every agent its member owns (hasRoomAccess keys on the spawning
// user). Reading logs is a READ of what the member can already read in the
// UI, so "every agent in its member's rooms" is the chosen scope.
// The killed arm: an office owner, or the killed agent's own member (with its
// last room, for a room-limited token).
@id("guard:logSearchAccess")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "logSearchAccess" &&
  ((["user", "api"].contains(principal.scope) &&
    (context.agentRoomAccess || ((principal.scope == "user" && principal.role == "owner") ||
     (context.paramId != "" &&
      context.killedManagerUserId != "" &&
      context.killedManagerUserId == principal.userId &&
      (!principal.roomLimited || context.killedRoomAccess))))) ||
   (principal.scope == "agent" &&
    ((principal.agentId != "" && principal.agentId == context.paramId) ||
     context.agentRoomAccess ||
     ((principal.scope == "user" && principal.role == "owner") ||
      (context.paramId != "" &&
       context.killedManagerUserId != "" &&
       context.killedManagerUserId == principal.userId &&
       (!principal.roomLimited || context.killedRoomAccess))))) ||
   (principal.scope == "app" &&
    principal.actsForAgent &&
    (context.agentRoomAccess || ((principal.scope == "user" && principal.role == "owner") ||
     (context.paramId != "" &&
      context.killedManagerUserId != "" &&
      context.killedManagerUserId == principal.userId &&
      (!principal.roomLimited || context.killedRoomAccess))))))
};

@id("guard:queueCancelAccess")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "queueCancelAccess" &&
  (principal.scope == "agent" ||
   (principal.scope != "cron-run" &&
    principal.caps.contains("agent:converse") &&
    !(principal.scope == "app" && !principal.actsForAgent) &&
    context.agentRoomAccess))
};

@id("guard:and(userScope,or(officeOwner,agentManagerMatch(id)))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(userScope,or(officeOwner,agentManagerMatch(id)))" &&
  principal.scope == "user" &&
  (principal.role == "owner" ||
   (context.paramId != "" &&
    context.agentManagerUserId != "" &&
    context.agentManagerUserId == principal.userId))
};

// An ordinary agent (cron:own, no cron:manage) reaches only the jobs its
// agent made while they are its manager's; a user or a privileged operator
// reaches the jobs its user made, an owner's session every job. Both own arms
// need the job's room for a room-limited caller.
@id("guard:cronjobOwnerOrOfficeOwner(id)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "cronjobOwnerOrOfficeOwner(id)" &&
  (((principal.actsForAgent &&
     principal.caps.contains("cron:own") &&
     !principal.caps.contains("cron:manage")) &&
    context.paramId != "" &&
    principal.reachAgentId != "" &&
    context.cronjobMakerAgentId == principal.reachAgentId &&
    context.cronjobCreatorUserId != "" &&
    context.cronjobCreatorUserId == principal.userId &&
    (!principal.roomLimited || context.cronjobRoomAccess)) ||
   (!(principal.actsForAgent &&
      principal.caps.contains("cron:own") &&
      !principal.caps.contains("cron:manage")) &&
    (principal.scope == "user" ||
     ((principal.actsForAgent || principal.scope == "api") &&
      principal.caps.contains("cron:manage"))) &&
    ((principal.scope == "user" && principal.role == "owner") ||
     (context.paramId != "" &&
      context.cronjobCreatorUserId != "" &&
      context.cronjobCreatorUserId == principal.userId &&
      (!principal.roomLimited || context.cronjobRoomAccess)))))
};

@id("guard:and(notApp,cronjobOwnerOrOfficeOwner(id))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(notApp,cronjobOwnerOrOfficeOwner(id))" &&
  principal.scope != "app" &&
  (((principal.actsForAgent &&
     principal.caps.contains("cron:own") &&
     !principal.caps.contains("cron:manage")) &&
    context.paramId != "" &&
    principal.reachAgentId != "" &&
    context.cronjobMakerAgentId == principal.reachAgentId &&
    context.cronjobCreatorUserId != "" &&
    context.cronjobCreatorUserId == principal.userId &&
    (!principal.roomLimited || context.cronjobRoomAccess)) ||
   (!(principal.actsForAgent &&
      principal.caps.contains("cron:own") &&
      !principal.caps.contains("cron:manage")) &&
    (principal.scope == "user" ||
     ((principal.actsForAgent || principal.scope == "api") &&
      principal.caps.contains("cron:manage"))) &&
    ((principal.scope == "user" && principal.role == "owner") ||
     (context.paramId != "" &&
      context.cronjobCreatorUserId != "" &&
      context.cronjobCreatorUserId == principal.userId &&
      (!principal.roomLimited || context.cronjobRoomAccess)))))
};

@id("guard:webhookOwnerOrOfficeOwner(id)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "webhookOwnerOrOfficeOwner(id)" &&
  (principal.scope == "user" ||
   principal.scope == "api" ||
   (principal.actsForAgent && principal.caps.contains("webhook:read"))) &&
  context.paramId != "" &&
  context.webhookOwnerUserId != "" &&
  (((principal.scope == "user" && principal.role == "owner") ||
    (!principal.roomLimited &&
     (principal.actsForAgent || principal.scope == "api") &&
     context.ownerUser)) ||
   (context.webhookOwnerUserId == principal.userId &&
    (!principal.roomLimited || context.webhookRoomAccess)))
};

// A user is never room-limited (guard-facts-invalid), so the own arm needs
// no room answer.
@id("guard:and(userScope,webhookOwnerOrOfficeOwner(id))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(userScope,webhookOwnerOrOfficeOwner(id))" &&
  principal.scope == "user" &&
  context.paramId != "" &&
  context.webhookOwnerUserId != "" &&
  (principal.role == "owner" ||
   context.webhookOwnerUserId == principal.userId)
};

@id("guard:and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))" &&
  (principal.scope == "user" ||
   (principal.scope == "agent" &&
    principal.agentId != "" &&
    context.paramId != "" &&
    context.webhookMakerAgentId == principal.agentId &&
    context.webhookOwnerUserId != "" &&
    context.webhookOwnerUserId == principal.userId)) &&
  (principal.scope == "user" ||
   principal.scope == "api" ||
   (principal.actsForAgent && principal.caps.contains("webhook:read"))) &&
  context.paramId != "" &&
  context.webhookOwnerUserId != "" &&
  (((principal.scope == "user" && principal.role == "owner") ||
    (!principal.roomLimited &&
     (principal.actsForAgent || principal.scope == "api") &&
     context.ownerUser)) ||
   (context.webhookOwnerUserId == principal.userId &&
    (!principal.roomLimited || context.webhookRoomAccess)))
};

@id("guard:appOwnerOrOfficeOwner(name)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "appOwnerOrOfficeOwner(name)" &&
  (principal.scope == "user" ||
   principal.scope == "api" ||
   (principal.actsForAgent && principal.caps.contains("app:read"))) &&
  (((principal.scope == "user" && principal.role == "owner") ||
    (!principal.roomLimited &&
     (principal.actsForAgent || principal.scope == "api") &&
     context.ownerUser)) ||
   (context.appOwnerUserId != "" &&
    context.appOwnerUserId == principal.userId &&
    (!principal.roomLimited || context.appRoomAccess)))
};

@id("guard:memberSessionsReader(username)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "memberSessionsReader(username)" &&
  principal.actsForAgent &&
  principal.userId != "" &&
  context.paramUserId != "" &&
  (context.paramUserId == principal.userId ||
   ((principal.scope == "user" && principal.role == "owner") ||
    (!principal.roomLimited &&
     (principal.actsForAgent || principal.scope == "api") &&
     context.ownerUser)))
};

@id("guard:memberSharesRoom(username)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "memberSharesRoom(username)" &&
  !(principal.scope == "app" && !principal.actsForAgent) &&
  context.paramUserId != "" &&
  (context.paramUserId == principal.userId ||
   ((principal.scope == "user" && principal.role == "owner") ||
    (!principal.roomLimited &&
     (principal.actsForAgent || principal.scope == "api") &&
     context.ownerUser)) ||
   context.sharesMemberRoom)
};

// An owner's proxy creates a member only: never an owner.
@id("guard:or(officeOwner,ownerProxyMemberCreate)")
permit (principal, action == Action::"route.guard", resource)
when {
  resource.guard == "or(officeOwner,ownerProxyMemberCreate)" &&
  ((principal.scope == "user" && principal.role == "owner") ||
   ((principal.actsForAgent || principal.scope == "api") &&
    ((principal.scope == "user" && principal.role == "owner") ||
     (!principal.roomLimited &&
      (principal.actsForAgent || principal.scope == "api") &&
      context.ownerUser)) &&
    context.bodyRole == "member"))
};
