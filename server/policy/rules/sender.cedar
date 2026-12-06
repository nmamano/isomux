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
