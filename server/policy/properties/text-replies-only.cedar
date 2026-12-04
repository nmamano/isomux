// A replies-only API token's text on a board task, in a chat or in a
// schedule run always reaches agents as data.
permit (
  principal is Writer,
  action in [Action::"label.shared.plain", Action::"label.run.plain"],
  resource is Surface
)
when { !(principal.scope == "api" && principal.repliesOnly) };
