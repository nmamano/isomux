// A job of an agent below Standard never runs, and a job that runs in a
// folder never reaches more than its maker, runs on another host, or
// leaves its maker's folder.
permit (
  principal is ScheduleMaker,
  action == Action::"schedule.limit",
  resource is ScheduleJob
)
when {
  !principal.belowStandard &&
  (!resource.runsInFolder || resource.jobReach <= principal.agentReach) &&
  (!resource.runsInFolder || resource.sameHost) &&
  (!resource.runsInFolder || resource.folderInside)
};
