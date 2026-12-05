// An isolated, resolved actor passes an agent row only on a live agent that
// it manages or whose manager shares its OS user.
permit (
  principal is ReachActor,
  action == Action::"reach.call",
  resource is ReachRoute
)
when {
  !principal.isolated ||
  principal.unresolved ||
  resource.rule != "agent" ||
  (context.agentLive &&
   (context.agentManager == principal.member ||
    (context.agentManager != "" && context.agentSameOsUser)))
};
