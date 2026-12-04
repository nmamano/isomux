// A killed agent's conversation: past the caller's own and the live room
// arms, only an office owner's session or the killed agent's own member.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  resource.guard != "logSearchAccess" ||
  context.agentRoomAccess ||
  (principal.scope == "agent" &&
   principal.agentId != "" &&
   principal.agentId == context.paramId) ||
  (principal.scope == "user" && principal.role == "owner") ||
  (context.killedManagerUserId != "" &&
   context.killedManagerUserId == principal.userId)
};
