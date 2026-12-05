// An isolated actor spawns or revives only an agent that it manages.
permit (
  principal is ReachActor,
  action == Action::"reach.call",
  resource is ReachRoute
)
when {
  !principal.isolated ||
  resource.rule != "result" ||
  (!principal.unresolved &&
   (if resource.revive
    then context.killedManager
    else principal.userId) == principal.member)
};
