// A post whose user and agent are not the caller's (a non-empty id equal
// to the caller's) is edited by nobody, and deleted only by an office owner
// that is not a room-bound agent. A post with userId "" (an agent with no
// manager) is no caller's through its user id.
permit (
  principal is RecordActor,
  action in [Action::"record.chat.edit", Action::"record.chat.delete"],
  resource is Record
)
when {
  (principal.userId != "" && resource.userId == principal.userId) ||
  (principal.agentId != "" && resource.agentId == principal.agentId) ||
  (action == Action::"record.chat.delete" &&
   principal.officeOwner &&
   !(principal.scope == "agent" && !principal.privileged))
};
