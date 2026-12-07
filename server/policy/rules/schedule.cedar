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

// schedule.see (task 00d83732 slice 20, row 10): who sees a schedule (use
// "see", cronjobVisibleTo) and who manages it (use "manage",
// cronjobManageFor). Facts: server/policy/visibility.ts. They decide
// alone, in place of the TS rules (frozen in
// server/test-support/visibility-frozen.ts).

// An own-only viewer: only the job its agent made for its user. Anyone
// else: "see" needs read, then an office owner, the maker, or the job's
// live room the viewer reaches; "manage" needs read and manage, then an
// office owner or the maker, never the room. A room-limited viewer's own
// job counts only in a live room it reaches.
@id("schedule-see")
permit (principal is ScheduleViewer, action == Action::"schedule.see", resource is ScheduleItem)
when {
  if principal.ownOnly
  then
    resource.makerAgentIsOwn && resource.makerIsViewer &&
    (!principal.ownNeedsRoom || (resource.liveRoom && resource.roomAccess))
  else if resource.use == "manage"
  then
    principal.canRead && principal.canManage &&
    (principal.officeOwner ||
     (resource.makerIsViewer &&
      (!principal.ownNeedsRoom ||
       (resource.liveRoom && resource.roomAccess))))
  else
    principal.canRead &&
    (principal.officeOwner ||
     (resource.makerIsViewer &&
      (!principal.ownNeedsRoom ||
       (resource.liveRoom && resource.roomAccess))) ||
     (resource.liveRoom && resource.roomAccess))
};

// Facts no viewer or job can have: a bug in the loader, never a refusal.
// officeOwner and makerIsViewer need a user; makerAgentIsOwn is read only
// for an own-only viewer; an own-only viewer (cronOwnOnly: an agent without
// cron:manage) is never an office owner and never manages; roomAccess is
// read only in a live room, and only where the rule needs it.
@id("schedule-see-facts-invalid")
forbid (principal is ScheduleViewer, action == Action::"schedule.see", resource is ScheduleItem)
unless {
  ["see", "manage"].contains(resource.use) &&
  (!principal.officeOwner || principal.hasUser) &&
  (!resource.makerIsViewer || principal.hasUser) &&
  (!resource.makerAgentIsOwn || principal.ownOnly) &&
  (!principal.ownOnly || (!principal.officeOwner && !principal.canManage)) &&
  (!resource.roomAccess ||
   (resource.liveRoom &&
    (if principal.ownOnly
     then resource.makerAgentIsOwn && resource.makerIsViewer &&
          principal.ownNeedsRoom
     else principal.canRead && !principal.officeOwner &&
          (!resource.makerIsViewer || principal.ownNeedsRoom))))
};
