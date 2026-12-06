// The limits on a schedule an ordinary agent made (task 00d83732 slice 14b,
// row 14 of internal-docs/policy-core-design.md). Facts:
// server/policy/schedules.ts; the reaches and the folder geometry are
// cron-agent-limits.ts. They decide alone, in place of the TS rules (frozen
// in server/test-support/schedules-frozen.ts).

// schedule.limit (scheduleLimitBreach, scheduleLimitBreachFor): a job of
// an agent below Standard never runs; one that runs in a folder runs only
// while it reaches no more than its maker, on its maker's host, inside its
// maker's folder.
@id("schedule-limit")
permit (principal is ScheduleMaker, action == Action::"schedule.limit", resource is ScheduleJob)
when {
  !principal.belowStandard &&
  (!resource.runsInFolder ||
   (resource.jobReach <= principal.agentReach &&
    resource.sameHost && resource.folderInside))
};

// schedule.maker (scheduleAccessRefusal, the room arm of ownScheduleMaker):
// an agent below Standard makes no schedule, and an agent makes one only
// in its own room.
@id("schedule-maker")
permit (principal is ScheduleMaker, action == Action::"schedule.maker", resource is ScheduleJob)
when {
  !principal.belowStandard && (!resource.roomGiven || resource.sameRoom)
};

// Facts no schedule or maker can have: a bug in the loader, never a
// refusal. A reach is 0 to 3; a command job reaches 3 and runs in its
// folder; a job that runs in no folder reads no folder or host; another
// host reads no folder; no room compared when none is given; each action's
// foreign facts are false.
@id("schedule-facts-invalid")
forbid (principal is ScheduleMaker, action in [Action::"schedule.limit", Action::"schedule.maker"], resource is ScheduleJob)
unless {
  0 <= principal.agentReach && principal.agentReach <= 3 &&
  0 <= resource.jobReach && resource.jobReach <= 3 &&
  (!resource.isCommand || (resource.jobReach == 3 && resource.runsInFolder)) &&
  (resource.runsInFolder || !resource.sameHost) &&
  (resource.sameHost || !resource.folderInside) &&
  (resource.roomGiven || !resource.sameRoom) &&
  (action == Action::"schedule.maker" || !resource.roomGiven) &&
  (action == Action::"schedule.limit" || (
    principal.agentReach == 0 && !resource.runsInFolder &&
    resource.jobReach == 0))
};
