// A cron run never lists the killed roster.
permit (
  principal is CallActor,
  action == Action::"call.killedRoster",
  resource is CallTarget
)
when { principal.scope != "cron-run" };
