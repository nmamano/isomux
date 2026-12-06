// The targets of webhooks and schedules (task 00d83732 slice 16, row 16 of
// internal-docs/policy-core-design.md). Facts: server/policy/targets.ts;
// the room answer is row 9's and fits is row 4's agent.fit answer, both
// facts. They decide alone, in place of the TS rules (frozen in
// server/test-support/targets-frozen.ts).

// target.reach (server/identity/target-reach.ts): the owner reaches an
// agent with a safe id in a live room it has access to and that it fits;
// at a write ("write"), a room-limited caller also needs the agent's room.
@id("target-reach")
permit (principal is TargetOwner, action == Action::"target.reach", resource is TargetAgent)
when {
  resource.validId && principal.known && resource.placed &&
  resource.roomAccess && resource.fits &&
  (resource.use == "dispatch" || !principal.callerLimited ||
   resource.callerRoomAccess)
};

// target.job (ownerMayRunCronjob): the owner of a webhook runs a schedule
// that exists when it is an office owner or made the schedule.
@id("target-job")
permit (principal is JobOwner, action == Action::"target.job", resource is TargetJob)
when {
  resource.jobExists && principal.known &&
  (principal.isOfficeOwner || resource.ownsJob)
};

// Facts no owner or target agent can have: a bug in the loader, never a
// refusal. An owner with no record has no rooms and fits nothing; an agent
// in no live room has no room answer and is no target; an unsafe id names
// no live agent; a dispatch has no caller. A state the loader does not
// read (lookup economy) is false and the permit decides it.
@id("target-facts-invalid")
forbid (principal is TargetOwner, action == Action::"target.reach", resource is TargetAgent)
unless {
  ["dispatch", "write"].contains(resource.use) &&
  (!resource.roomAccess || (resource.placed && principal.known)) &&
  (!resource.fits || (resource.placed && principal.known)) &&
  (resource.validId || !resource.placed) &&
  (resource.use == "write" ||
   (!principal.callerLimited && !resource.callerRoomAccess))
};

// Facts no webhook owner or schedule can have: an office owner has a
// record, and a job its owner made exists.
@id("job-facts-invalid")
forbid (principal is JobOwner, action == Action::"target.job", resource is TargetJob)
unless {
  (!principal.isOfficeOwner || principal.known) &&
  (!resource.ownsJob || resource.jobExists)
};
