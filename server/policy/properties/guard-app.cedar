// An app with no live owner agent passes only the app's own routes.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  !(principal.scope == "app" && !principal.actsForAgent) ||
  resource.guard == "appScope"
};
