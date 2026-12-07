// The outside senders (task 00d83732 slice 16, row 16 of
// internal-docs/policy-core-design.md). Facts: server/policy/senders.ts;
// the room answer is row 2's room check for a member's direct message to
// the agent, a fact. They decide alone, in place of the TS rules (frozen in
// server/test-support/senders-frozen.ts). sender.author has no facts-invalid
// rule: its two facts are free.

// sender.route (agentProblem in server/discord/routes.ts and
// server/whatsapp/routes.ts): a route feeds an agent that exists, that the
// member manages or any agent for an office owner, that is not at Chat,
// and, for a member who is not an office owner, in a room the member
// reaches.
@id("sender-route")
permit (principal is RouteMember, action == Action::"sender.route", resource is RouteAgent)
when {
  resource.exists &&
  (resource.own || principal.isOfficeOwner) &&
  !resource.chatOnly &&
  (principal.isOfficeOwner || resource.roomAccess)
};

// sender.author (server/discord/inbound.ts): a message from a bot or a
// webhook reaches the agent only on a route with includeBots.
@id("sender-author")
permit (principal is AuthorSource, action == Action::"sender.author", resource is DiscordAuthor)
when { !resource.automated || resource.includeBots };

// Facts no route agent can have: a bug in the loader, never a refusal. A
// missing agent has no manager, no stop and no room. A state the loader
// does not read (lookup economy) is false and the permit decides it.
@id("sender-facts-invalid")
forbid (principal is RouteMember, action == Action::"sender.route", resource is RouteAgent)
unless {
  (!resource.own || resource.exists) &&
  (!resource.chatOnly || resource.exists) &&
  (!resource.roomAccess || resource.exists)
};

// sender.match (forPlace in server/discord/routes.ts, slice 24): a live
// route of the place's bot and guild covers the place when its target is
// the place's channel (a channel route), the place's category (a category
// route; a place with no category has none) or the place's guild (a server
// route). A thread is its parent channel. The most specific covering route
// is chosen in TS: a selection among allowed routes.
@id("sender-match")
permit (principal is MatchPlace, action == Action::"sender.match", resource is MatchRoute)
when {
  resource.sameBot &&
  resource.sameGuild &&
  ((resource.scope == "channel" && resource.onChannel) ||
   (resource.scope == "category" && resource.onCategory) ||
   (resource.scope == "server" && resource.onGuild))
};

// A scope no route can have: a bug in the loader, never a refusal. The id
// compares are free facts (forPlace reads only routes of the place's bot
// and guild, so sameBot and sameGuild are true there: lookup economy).
@id("sender-match-facts-invalid")
forbid (principal is MatchPlace, action == Action::"sender.match", resource is MatchRoute)
unless {
  resource.scope == "channel" ||
  resource.scope == "category" ||
  resource.scope == "server"
};

// sender.echo (server/discord/inbound.ts, server/whatsapp/inbound.ts,
// slice 24): the integration's own message (the Discord bot's own, an
// agent's own WhatsApp send) never reaches the agent: a loop guard. Its one
// fact is free: no facts-invalid rule.
@id("sender-echo")
permit (principal is EchoSource, action == Action::"sender.echo", resource is EchoMessage)
when { !resource.own };
