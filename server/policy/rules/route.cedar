// Token areas and the replies-only rule (task 00d83732, row 3 of
// internal-docs/policy-core-design.md). Since slice 2 they decide alone, in
// place of routeAllowedByLimits (shared/api-token-limits.ts) and the
// replies-only block of server/routes/executor.ts authorizeRoute.
//
// route.call is a route call; route.area is the same area check without the
// replies-only rule for agents, which a reply can pass (the MCP tool list,
// the areas of a chat command).

// An identity with no token limits has full access.
@id("no-limits")
permit (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)
when { !principal.limited };

// Limits with no areas axis reach every area; a route with no tokenArea is
// closed to every limited identity.
@id("token-all-areas")
permit (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)
when { principal.limited && resource.declared && !principal.hasAreas };

// tokenArea "always": every token (its own inbox, the agent reference).
@id("token-always")
permit (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)
when { principal.limited && resource.always };

// The token's level in the route's area. Write includes read.
@id("token-area")
permit (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)
when {
  principal.limited && resource.declared && !resource.always &&
  ((resource.area == "office" && principal.lv.office >= resource.level)
    || (resource.area == "rooms" && principal.lv.rooms >= resource.level)
    || (resource.area == "agents" && principal.lv.agents >= resource.level)
    || (resource.area == "agentManagement" && principal.lv.agentManagement >= resource.level)
    || (resource.area == "logs" && principal.lv.logs >= resource.level)
    || (resource.area == "files" && principal.lv.files >= resource.level)
    || (resource.area == "tasks" && principal.lv.tasks >= resource.level)
    || (resource.area == "asks" && principal.lv.asks >= resource.level)
    || (resource.area == "membersChat" && principal.lv.membersChat >= resource.level)
    || (resource.area == "directMessages" && principal.lv.directMessages >= resource.level)
    || (resource.area == "memory" && principal.lv.memory >= resource.level)
    || (resource.area == "skills" && principal.lv.skills >= resource.level)
    || (resource.area == "schedules" && principal.lv.schedules >= resource.level)
    || (resource.area == "apps" && principal.lv.apps >= resource.level)
    || (resource.area == "webhooks" && principal.lv.webhooks >= resource.level)
    || (resource.area == "pager" && principal.lv.pager >= resource.level)
    || (resource.area == "environment" && principal.lv.environment >= resource.level)
    || (resource.area == "voice" && principal.lv.voice >= resource.level))
};

// A replies-only token writes to an agent only as a reply, to an agent that
// wrote to it first. Only once its areas let the call through: an area
// refusal answers first.
@id("replies-only")
forbid (principal is Caller, action == Action::"route.call", resource is Route)
when {
  principal.repliesOnly &&
  resource.area == "agents" && resource.level == 2 &&
  (!principal.hasAreas || principal.lv.agents == 2) &&
  !(resource.reply && context.heardFrom)
};

// A replies-only token writes in no area of REPLIES_ONLY_READ_AREAS
// (shared/api-token-limits.ts): the full-access areas and agent management.
// Agents read what it would write there (instructions, memory, skills, notes,
// schedules, a spawn's brief) as trusted, or take it as an order. The server
// already lowers those writes to read (repliesOnlyLimits), so this holds for
// facts that skip it. Also on route.area: no reply passes it. Only once its
// areas let the call through, as above.
@id("replies-only-trusted-write")
forbid (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)
when {
  principal.repliesOnly && resource.level == 2 &&
  ((resource.area == "office" && (!principal.hasAreas || principal.lv.office == 2))
    || (resource.area == "rooms" && (!principal.hasAreas || principal.lv.rooms == 2))
    || (resource.area == "agentManagement" && (!principal.hasAreas || principal.lv.agentManagement == 2))
    || (resource.area == "files" && (!principal.hasAreas || principal.lv.files == 2))
    || (resource.area == "memory" && (!principal.hasAreas || principal.lv.memory == 2))
    || (resource.area == "skills" && (!principal.hasAreas || principal.lv.skills == 2))
    || (resource.area == "schedules" && (!principal.hasAreas || principal.lv.schedules == 2))
    || (resource.area == "apps" && (!principal.hasAreas || principal.lv.apps == 2))
    || (resource.area == "webhooks" && (!principal.hasAreas || principal.lv.webhooks == 2))
    || (resource.area == "environment" && (!principal.hasAreas || principal.lv.environment == 2)))
};

// Facts no office holds: a bug in the loader, never a refusal.
@id("route-facts-invalid")
forbid (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)
unless {
  principal.lv.office >= 0 && principal.lv.office <= 2 &&
  principal.lv.rooms >= 0 && principal.lv.rooms <= 2 &&
  principal.lv.agents >= 0 && principal.lv.agents <= 2 &&
  principal.lv.agentManagement >= 0 && principal.lv.agentManagement <= 2 &&
  principal.lv.logs >= 0 && principal.lv.logs <= 2 &&
  principal.lv.files >= 0 && principal.lv.files <= 2 &&
  principal.lv.tasks >= 0 && principal.lv.tasks <= 2 &&
  principal.lv.asks >= 0 && principal.lv.asks <= 2 &&
  principal.lv.membersChat >= 0 && principal.lv.membersChat <= 2 &&
  principal.lv.directMessages >= 0 && principal.lv.directMessages <= 2 &&
  principal.lv.memory >= 0 && principal.lv.memory <= 2 &&
  principal.lv.skills >= 0 && principal.lv.skills <= 2 &&
  principal.lv.schedules >= 0 && principal.lv.schedules <= 2 &&
  principal.lv.apps >= 0 && principal.lv.apps <= 2 &&
  principal.lv.webhooks >= 0 && principal.lv.webhooks <= 2 &&
  principal.lv.pager >= 0 && principal.lv.pager <= 2 &&
  principal.lv.environment >= 0 && principal.lv.environment <= 2 &&
  principal.lv.voice >= 0 && principal.lv.voice <= 2 &&
  (principal.limited || (!principal.hasAreas && !principal.repliesOnly)) &&
  // A tokenArea is absent, "always", or an area at read or write; only an
  // agents write route takes a reply.
  (resource.declared || (!resource.always && resource.area == "" && resource.level == 0 && !resource.reply)) &&
  (!resource.always || (resource.declared && resource.area == "" && resource.level == 0 && !resource.reply)) &&
  (!resource.declared || resource.always || (resource.level >= 1 && resource.level <= 2)) &&
  (!resource.reply || (resource.area == "agents" && resource.level == 2)) &&
  (resource.always || !resource.declared || ["office", "rooms", "agents", "agentManagement", "logs", "files", "tasks", "asks", "membersChat", "directMessages", "memory", "skills", "schedules", "apps", "webhooks", "pager", "environment", "voice"].contains(resource.area))
};
