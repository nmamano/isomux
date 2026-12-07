// A route of another bot or another guild never covers a place.
permit (principal is MatchPlace, action == Action::"sender.match", resource is MatchRoute)
when { resource.sameBot && resource.sameGuild };
