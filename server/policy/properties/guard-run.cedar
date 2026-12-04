// A cron run stops no agent, manages no outbox, resets no conversation,
// reads no agent's conversation or session, cancels no queued message and
// reaches no webhook; it messages an agent only for its job's creator, in a
// room the run reaches.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  principal.scope != "cron-run" ||
  (!["agentAbort",
     "scheduledMessagesOwner",
     "conversationReset",
     "and(notApp,conversationReset)",
     "logSearchAccess",
     "liveAgentReadAccess",
     "queueCancelAccess",
     "webhookOwnerOrOfficeOwner(id)",
     "and(userScope,webhookOwnerOrOfficeOwner(id))",
     "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))"].contains(
     resource.guard
   ) &&
   (resource.guard != "messageSend" ||
    (context.runJobCreatorUserId != "" &&
     context.runJobCreatorUserId == principal.userId &&
     context.agentRoomAccess)))
};
