// Member reach (row 6): a member with their own OS user, and their tokens,
// agents, schedules and apps, make no office-user process act on their input
// (server/identity/member-reach.ts, internal-docs/member-os-user-design.md
// section 3.1). reach.call is one route call or one agent check
// (agentReachRefusal); prompt.answer is whether a message may answer the
// agent's pending prompt. Facts: server/policy/reach.ts.

// Facts no request can have (reach.ts loadReachFacts).
@id("reach-facts-invalid")
forbid (
  principal,
  action in [Action::"reach.call", Action::"prompt.answer"],
  resource
)
when {
  !["open", "owners", "agent", "agentFields", "result", "roomCwd", "refuse",
    "none"].contains(resource.rule) ||
  (principal.unresolved && principal.member != "") ||
  (principal.isolated && !principal.unresolved && principal.member == "") ||
  (resource.revive && resource.rule != "result") ||
  (!resource.open.isEmpty() && resource.rule != "agentFields") ||
  (context.agentSameOsUser && context.agentManager == "") ||
  (!context.agentLive && context.agentManager != "") ||
  (action == Action::"reach.call" && (context.viaMcp || context.textIsData)) ||
  (action == Action::"prompt.answer" && resource.rule != "agent")
};

// An actor without their own OS user: the office is unchanged.
@id("reach-not-isolated")
permit (
  principal,
  action in [Action::"reach.call", Action::"prompt.answer"],
  resource
)
when { !principal.isolated };

// A row that is open to every actor, a gone agent's token too.
@id("reach-open")
permit (
  principal,
  action in [Action::"reach.call", Action::"prompt.answer"],
  resource
)
when { resource.rule == "open" };

// The actor's own agent: live, and managed by the actor or by a member on
// the same OS user (task 12c796b2).
@id("reach-own-agent")
permit (
  principal,
  action in [Action::"reach.call", Action::"prompt.answer"],
  resource
)
when {
  ["agent", "agentFields"].contains(resource.rule) &&
  !principal.unresolved &&
  context.agentLive &&
  (context.agentManager == principal.member ||
   (context.agentManager != "" && context.agentSameOsUser))
};

// agents.update on an agent that is not the actor's: only the open keys.
@id("reach-open-fields")
permit (principal, action == Action::"reach.call", resource)
when {
  resource.rule == "agentFields" &&
  !principal.unresolved &&
  resource.open.containsAll(context.bodyKeys)
};

// A spawn or a revive: the agent it makes has the actor as its manager.
@id("reach-result")
permit (principal, action == Action::"reach.call", resource)
when {
  resource.rule == "result" &&
  !principal.unresolved &&
  (if resource.revive
   then context.killedManager
   else principal.userId) == principal.member
};

// A room rename: no folder in the body.
@id("reach-room-cwd")
permit (principal, action == Action::"reach.call", resource)
when {
  resource.rule == "roomCwd" &&
  !principal.unresolved &&
  !context.bodyKeys.contains("cwd")
};

// A message through MCP, or text marked as data, answers no prompt.
@id("prompt-via-mcp")
forbid (principal, action == Action::"prompt.answer", resource)
when { context.viaMcp };

@id("prompt-text-data")
forbid (principal, action == Action::"prompt.answer", resource)
when { context.textIsData };
