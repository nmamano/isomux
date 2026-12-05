// An isolated actor renames a room only with no folder in the body.
permit (
  principal is ReachActor,
  action == Action::"reach.call",
  resource is ReachRoute
)
when {
  !principal.isolated ||
  resource.rule != "roomCwd" ||
  !context.bodyKeys.contains("cwd")
};
