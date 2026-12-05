// A message answers a pending prompt never through MCP or as text marked as
// data, and from an isolated actor only on an agent that it manages or whose
// manager shares its OS user.
permit (
  principal is ReachActor,
  action == Action::"prompt.answer",
  resource is ReachRoute
)
when {
  !context.viaMcp &&
  !context.textIsData &&
  (!principal.isolated ||
   (!principal.unresolved &&
    context.agentLive &&
    (context.agentManager == principal.member ||
     (context.agentManager != "" && context.agentSameOsUser))))
};
