// An agent stops an agent only with the room answer of that agent's room:
// its manager's rooms (task 9d6ea9e9).
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  principal.scope != "agent" ||
  resource.guard != "agentAbort" ||
  context.agentRoomAccess
};
