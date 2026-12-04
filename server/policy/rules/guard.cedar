// The route guards (row 2): server/identity/dispatch.ts stage 1 and the
// resource guards of server/identity/guards.ts, by guard id. In shadow
// (server/policy/route-guard.ts): the TS guards decide. One permit per guard
// id in KIND_A_GUARDS; a composition is written out in its own permit.
// Shared clauses, as written in each permit:
//   owner identity   scope "user" and role "owner" (isOfficeOwnerIdentity)
//   owner reach      an owner identity, or no room limit and an agent, an app
//                    acting for one or an API token whose user is an owner
//                    (hasOfficeOwnerReach)
//   self             paramUserId names the caller: both non-empty and equal

// Stage 1: a capability route needs one of its capabilities.
@id("guard-stage-1")
forbid (
  principal,
  action in [Action::"route.capability", Action::"route.guard"],
  resource
)
when {
  resource.stage1 == "capability" &&
  !principal.caps.containsAny(resource.required)
};

// route.capability is stage 1 alone.
@id("capability-all")
permit (principal, action == Action::"route.capability", resource);

// Facts no identity can have (server/identity/index.ts and member-pack.ts).
@id("guard-facts-invalid")
forbid (
  principal,
  action in [Action::"route.capability", Action::"route.guard"],
  resource
)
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
  !["capability", "authenticated"].contains(resource.stage1)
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
