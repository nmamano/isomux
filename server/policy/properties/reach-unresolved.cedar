// An isolated actor whose agent is gone passes only open rows.
permit (
  principal is ReachActor,
  action == Action::"reach.call",
  resource is ReachRoute
)
when {
  !principal.isolated || !principal.unresolved || resource.rule == "open"
};
