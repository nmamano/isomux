// An agent below Standard, or an app of one, changes only a task that agent
// created: its non-empty reach agent id (BelowStandardHolds).
permit (
  principal is RecordActor,
  action == Action::"record.task.change",
  resource is Record
)
when {
  !(["agent", "app"].contains(principal.scope) && principal.stopRank < 4) ||
  (principal.reachAgentId != "" &&
    resource.createdByAgentId == principal.reachAgentId)
};
