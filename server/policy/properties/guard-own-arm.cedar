// A room-limited token or a cron run has no office owner's reach: on a guard
// with an owner arm it passes only through its own arm (the resource is its
// user's, and for a room-limited token in a room it reaches), and never
// through a killed agent's room that is gone.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  !(principal.roomLimited || principal.scope == "cron-run") ||
  ((resource.guard != "appOwnerOrOfficeOwner(name)" ||
    (context.appOwnerUserId != "" &&
     context.appOwnerUserId == principal.userId &&
     (!principal.roomLimited || context.appRoomAccess))) &&
   (!["webhookOwnerOrOfficeOwner(id)",
      "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))"].contains(
      resource.guard
    ) ||
    (context.webhookOwnerUserId != "" &&
     context.webhookOwnerUserId == principal.userId &&
     (!principal.roomLimited || context.webhookRoomAccess))) &&
   (!["cronjobOwnerOrOfficeOwner(id)",
      "and(notApp,cronjobOwnerOrOfficeOwner(id))"].contains(resource.guard) ||
    (context.cronjobCreatorUserId != "" &&
     context.cronjobCreatorUserId == principal.userId &&
     (!principal.roomLimited ||
      context.cronjobRoomAccess ||
      // An ordinary agent's own job (cron:own): its agent made it, so the
      // TS asks no room (guards.ts cronjobOwnerOrOfficeOwner).
      (principal.actsForAgent &&
       principal.caps.contains("cron:own") &&
       !principal.caps.contains("cron:manage") &&
       context.cronjobMakerAgentId == principal.reachAgentId)))) &&
   (resource.guard != "memberSessionsReader(username)" ||
    (context.paramUserId != "" && context.paramUserId == principal.userId)) &&
   (resource.guard != "memberSharesRoom(username)" ||
    (context.paramUserId != "" && context.paramUserId == principal.userId) ||
    context.sharesMemberRoom) &&
   (resource.guard != "and(authenticated,agentFilesRead)" ||
    context.agentLive ||
    !context.killedRoomKnown ||
    context.killedRoomExists))
};
