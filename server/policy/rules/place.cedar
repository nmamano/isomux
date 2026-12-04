// The agent ceiling of a member's permission pack (task 00d83732, row 4 of
// internal-docs/policy-core-design.md): an agent sits at or below its
// manager's ceiling. Today's TS: server/policy/ts-rules.ts (agentStopRefusal
// of server/identity/agent-fit.ts).

@id("place-no-ceiling")
permit (principal is Manager, action == Action::"agent.place", resource is Placement)
when { !principal.hasCeiling };

@id("place-within-ceiling")
permit (principal is Manager, action == Action::"agent.place", resource is Placement)
when { principal.hasCeiling && principal.ceilingRank >= resource.stopRank };

// Facts no office holds: a bug in the loader, never a refusal.
@id("place-facts-invalid")
forbid (principal is Manager, action == Action::"agent.place", resource is Placement)
unless {
  principal.ceilingRank >= 0 && principal.ceilingRank <= 5 &&
  resource.stopRank >= 0 && resource.stopRank <= 5
};
