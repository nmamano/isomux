// An app context on a message comes only from a session or an API token.
permit (
  principal is CallActor,
  action == Action::"call.appContext",
  resource is CallTarget
)
when { ["user", "api"].contains(principal.scope) };
