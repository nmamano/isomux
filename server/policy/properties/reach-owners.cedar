// An isolated actor passes no owners, refuse or none row.
permit (
  principal is ReachActor,
  action == Action::"reach.call",
  resource is ReachRoute
)
when {
  !principal.isolated ||
  !["owners", "refuse", "none"].contains(resource.rule)
};
