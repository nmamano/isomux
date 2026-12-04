// Property: text from a replies-only token reaches an agent only as a reply.
permit (principal is ApiToken, action, resource is Agent)
when { !principal.repliesOnly || (action == Action::"sendMessage" && resource.wroteTo.contains(principal)) };
