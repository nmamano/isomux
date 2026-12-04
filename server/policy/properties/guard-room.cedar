// A member's session or an API token passes a room-gated guard only with
// the room answer of the room it names (hasRoomAccess, the TS's).
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  !["user", "api"].contains(principal.scope) ||
  ((!["agentParam(id)",
      "and(notApp,agentParam(id))",
      "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))",
      "and(agentParam(id),agentKill)",
      "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))",
      "and(authenticated,agentFilesUpload)",
      "messageSend",
      "agentAbort",
      "scheduledMessagesOwner",
      "conversationReset",
      "and(notApp,conversationReset)",
      "liveAgentReadAccess",
      "queueCancelAccess"].contains(resource.guard) ||
    context.agentRoomAccess) &&
   (resource.guard !=
      "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))" ||
    context.bodyTargetRoomAccess) &&
   (resource.guard != "requiresRoomAccess(paramRoomId:roomId)" ||
    context.paramRoomAccess) &&
   (resource.guard != "requiresRoomAccess(bodyRoomId:roomId)" ||
    context.bodyRoomAccess))
};
