// A route covers only its own scope's target: a channel route only its
// channel, a category route only a place in its category (a place with no
// category has none), a server route only its guild.
permit (principal is MatchPlace, action == Action::"sender.match", resource is MatchRoute)
when {
  (resource.scope == "channel" && resource.onChannel) ||
  (resource.scope == "category" && resource.onCategory) ||
  (resource.scope == "server" && resource.onGuild)
};
