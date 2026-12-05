// Only an agent with an agent id gives an app thumbnail as a path.
permit (
  principal is CallActor,
  action == Action::"call.thumbnailPath",
  resource is CallTarget
)
when { principal.scope == "agent" && principal.agentId != "" };
