// agents.update by an isolated actor on an agent that is not its own: only a
// body inside the open keys.
permit (
  principal is ReachActor,
  action == Action::"reach.call",
  resource is ReachRoute
)
when {
  !principal.isolated ||
  resource.rule != "agentFields" ||
  resource.open.containsAll(context.bodyKeys) ||
  (!principal.unresolved &&
   context.agentLive &&
   (context.agentManager == principal.member ||
    (context.agentManager != "" && context.agentSameOsUser)))
};
