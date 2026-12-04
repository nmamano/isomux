// routeAllowedByLimits: the token's level in the route's area.
@id("area-agents-write")
permit (principal is ApiToken, action in [Action::"sendMessage", Action::"setInstructions"], resource is Agent)
when { principal.agents >= 2 };
@id("area-memory-write")
permit (principal is ApiToken, action == Action::"writeMemory", resource is Agent)
when { principal.memory >= 2 };
// The replies-only rule: an agents-write route only as a reply to an agent
// that wrote to this token.
@id("replies-only")
forbid (principal is ApiToken, action in [Action::"sendMessage", Action::"setInstructions"], resource is Agent)
when { principal.repliesOnly && !(action == Action::"sendMessage" && resource.wroteTo.contains(principal)) };
// The facts' invariants: levels are 0 (none), 1 (read) or 2 (write).
@id("facts-invalid")
forbid (principal is ApiToken, action, resource is Agent)
unless { principal.agents >= 0 && principal.agents <= 2 && principal.memory >= 0 && principal.memory <= 2 };
