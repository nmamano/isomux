// A replies-only token's text always reaches the agent as data.
permit (principal is Sender, action == Action::"label.text.plain", resource is Target)
when { !principal.repliesOnlyToken };
