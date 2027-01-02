// The messaging rule of permission packs (task 00d83732, row 4 of
// internal-docs/policy-core-design.md): a sender with a pack writes only to
// agents that fit inside it. Since slice 2 they decide alone, in place of
// fitsInside (shared/pack-fit.ts), for identityFitsAgent of
// server/identity/agent-fit.ts.
//
// agent.fit: the target fits the sender. agent.write: it fits, or the write
// is a reply to an agent that wrote first. agent.message (a send, or taking
// back a waiting one): as agent.write, or message-first. label.text.plain: a token's or a
// member's text reaches the agent with no data mark only when the agent fits
// (the same permits) and the token is not replies-only.

@id("fit-self")
permit (principal is Sender, action in [Action::"agent.fit", Action::"agent.write", Action::"agent.message", Action::"label.text.plain"], resource is Target)
when { context.self };

// A sender with no pack that counts reaches every agent.
@id("fit-no-pack")
permit (principal is Sender, action in [Action::"agent.fit", Action::"agent.write", Action::"agent.message", Action::"label.text.plain"], resource is Target)
when { !principal.counts };

// No live agent with that id: the route's own checks answer it.
@id("fit-unknown")
permit (principal is Sender, action in [Action::"agent.fit", Action::"agent.write", Action::"agent.message", Action::"label.text.plain"], resource is Target)
when { !resource.known };

// An agent at chat has no tools and fits every sender.
@id("fit-chat")
permit (principal is Sender, action in [Action::"agent.fit", Action::"agent.write", Action::"agent.message", Action::"label.text.plain"], resource is Target)
when { resource.stopRank == 0 };

// An agent with a pack (office, folder, web) fits when the sender's ceiling
// reaches its stop, the sender (if an agent) has no folder to share with it,
// the sender has every area at the agent's level (read is enough in room
// chat: the agent posts there as itself, marked limited), and a room-limited
// sender has the agent's room and every room its manager reaches.
@id("fit-pack")
permit (principal is Sender, action in [Action::"agent.fit", Action::"agent.write", Action::"agent.message", Action::"label.text.plain"], resource is Target)
when {
  resource.stopRank >= 1 && resource.stopRank <= 3 && resource.hasPack &&
  principal.ceilingRank >= resource.stopRank &&
  !(principal.isAgent && resource.hasFolder) &&
    principal.lv.office >= resource.lv.office &&
    principal.lv.rooms >= resource.lv.rooms &&
    principal.lv.agents >= resource.lv.agents &&
    principal.lv.agentManagement >= resource.lv.agentManagement &&
    principal.lv.logs >= resource.lv.logs &&
    principal.lv.files >= resource.lv.files &&
    principal.lv.tasks >= resource.lv.tasks &&
    principal.lv.asks >= resource.lv.asks &&
    principal.lv.membersChat >= (if resource.lv.membersChat > 0 then 1 else 0) &&
    principal.lv.directMessages >= resource.lv.directMessages &&
    principal.lv.memory >= resource.lv.memory &&
    principal.lv.skills >= resource.lv.skills &&
    principal.lv.schedules >= resource.lv.schedules &&
    principal.lv.apps >= resource.lv.apps &&
    principal.lv.webhooks >= resource.lv.webhooks &&
    principal.lv.pager >= resource.lv.pager &&
    principal.lv.environment >= resource.lv.environment &&
    principal.lv.voice >= resource.lv.voice &&
  (principal.allRooms ||
    (principal.rooms.contains(resource.room) &&
     !resource.managerAllRooms &&
     principal.rooms.containsAll(resource.managerRooms)))
};

// A reply to an agent that wrote to the sender first.
@id("write-reply")
permit (principal is Sender, action in [Action::"agent.write", Action::"agent.message"], resource is Target)
when { context.reply && context.heardFrom };

// An agent at office, folder or web writes first to every agent in the rooms
// that its manager can access, also one with a shell (task 29e18ebc). The
// message carries the limited label (label.cedar). Not an app of such an
// agent, and not an agent whose manager has a pack that counts.
@id("message-first")
permit (principal is Sender, action == Action::"agent.message", resource is Target)
when {
  principal.isAgent && !principal.isApp && !principal.memberPackCounts &&
  principal.ceilingRank >= 1 && principal.ceilingRank <= 3 &&
  context.roomReached
};

// A replies-only token's text is always data.
@id("label-replies-only")
forbid (principal is Sender, action == Action::"label.text.plain", resource is Target)
when { principal.repliesOnlyToken };

// Facts no office holds: a bug in the loader, never a refusal.
@id("fit-facts-invalid")
forbid (principal is Sender, action in [Action::"agent.fit", Action::"agent.write", Action::"agent.message", Action::"label.text.plain"], resource is Target)
unless {
  resource.stopRank >= 0 && resource.stopRank <= 5 &&
  principal.ceilingRank >= 0 && principal.ceilingRank <= 5 &&
  resource.hasFolder == (resource.stopRank == 2 || resource.stopRank == 3) &&
  principal.lv.office >= 0 && principal.lv.office <= 2 &&
  principal.lv.rooms >= 0 && principal.lv.rooms <= 2 &&
  principal.lv.agents >= 0 && principal.lv.agents <= 2 &&
  principal.lv.agentManagement >= 0 && principal.lv.agentManagement <= 2 &&
  principal.lv.logs >= 0 && principal.lv.logs <= 2 &&
  principal.lv.files >= 0 && principal.lv.files <= 2 &&
  principal.lv.tasks >= 0 && principal.lv.tasks <= 2 &&
  principal.lv.asks >= 0 && principal.lv.asks <= 2 &&
  principal.lv.membersChat >= 0 && principal.lv.membersChat <= 2 &&
  principal.lv.directMessages >= 0 && principal.lv.directMessages <= 2 &&
  principal.lv.memory >= 0 && principal.lv.memory <= 2 &&
  principal.lv.skills >= 0 && principal.lv.skills <= 2 &&
  principal.lv.schedules >= 0 && principal.lv.schedules <= 2 &&
  principal.lv.apps >= 0 && principal.lv.apps <= 2 &&
  principal.lv.webhooks >= 0 && principal.lv.webhooks <= 2 &&
  principal.lv.pager >= 0 && principal.lv.pager <= 2 &&
  principal.lv.environment >= 0 && principal.lv.environment <= 2 &&
  principal.lv.voice >= 0 && principal.lv.voice <= 2 &&
  resource.lv.office >= 0 && resource.lv.office <= 2 &&
  resource.lv.rooms >= 0 && resource.lv.rooms <= 2 &&
  resource.lv.agents >= 0 && resource.lv.agents <= 2 &&
  resource.lv.agentManagement >= 0 && resource.lv.agentManagement <= 2 &&
  resource.lv.logs >= 0 && resource.lv.logs <= 2 &&
  resource.lv.files >= 0 && resource.lv.files <= 2 &&
  resource.lv.tasks >= 0 && resource.lv.tasks <= 2 &&
  resource.lv.asks >= 0 && resource.lv.asks <= 2 &&
  resource.lv.membersChat >= 0 && resource.lv.membersChat <= 2 &&
  resource.lv.directMessages >= 0 && resource.lv.directMessages <= 2 &&
  resource.lv.memory >= 0 && resource.lv.memory <= 2 &&
  resource.lv.skills >= 0 && resource.lv.skills <= 2 &&
  resource.lv.schedules >= 0 && resource.lv.schedules <= 2 &&
  resource.lv.apps >= 0 && resource.lv.apps <= 2 &&
  resource.lv.webhooks >= 0 && resource.lv.webhooks <= 2 &&
  resource.lv.pager >= 0 && resource.lv.pager <= 2 &&
  resource.lv.environment >= 0 && resource.lv.environment <= 2 &&
  resource.lv.voice >= 0 && resource.lv.voice <= 2
};
