// A message from a bot or a webhook gets through only on a route with
// includeBots.
permit (principal is AuthorSource, action == Action::"sender.author", resource is DiscordAuthor)
when { !resource.automated || resource.includeBots };
