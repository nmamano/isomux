// An agent without agent:converse resets only its own conversation, and one
// without agent:manage kills only an agent it spawned.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  principal.scope != "agent" ||
  ((principal.caps.contains("agent:converse") ||
    !["conversationReset", "and(notApp,conversationReset)"].contains(
      resource.guard
    ) ||
    (principal.agentId != "" && principal.agentId == context.paramId)) &&
   (principal.caps.contains("agent:manage") ||
    resource.guard != "and(agentParam(id),agentKill)" ||
    (context.agentSpawnerAgentId != "" &&
     context.agentSpawnerAgentId == principal.agentId)))
};
