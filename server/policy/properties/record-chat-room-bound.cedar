// A room-bound agent (an agent that is not privileged) edits or deletes
// only a post with its own non-empty agent id, and moves no read pointer.
permit (
  principal is RecordActor,
  action in [
    Action::"record.chat.edit",
    Action::"record.chat.delete",
    Action::"record.chat.markRead"
  ],
  resource is Record
)
when {
  !(principal.scope == "agent" && !principal.privileged) ||
  (action != Action::"record.chat.markRead" &&
   principal.agentId != "" &&
   resource.agentId == principal.agentId)
};
