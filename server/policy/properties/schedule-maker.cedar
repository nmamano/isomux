// An agent below Standard never makes a schedule, and an agent never makes
// one in a room that is not its own.
permit (
  principal is ScheduleMaker,
  action == Action::"schedule.maker",
  resource is ScheduleJob
)
when {
  !principal.belowStandard && (!resource.roomGiven || resource.sameRoom)
};
