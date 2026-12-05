// An agent below Standard changes only a task it created: its own
// non-empty agent id (BelowStandardHolds).
permit (
  principal is RecordActor,
  action == Action::"record.task.change",
  resource is Record
)
when {
  !(principal.scope == "agent" && principal.stopRank < 4) ||
  (principal.agentId != "" && resource.createdByAgentId == principal.agentId)
};
