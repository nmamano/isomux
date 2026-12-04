// officeOwner: only an owner's own session, never through role alone on an
// agent, a run, an app or a token.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  resource.guard != "officeOwner" ||
  (principal.scope == "user" && principal.role == "owner")
};
