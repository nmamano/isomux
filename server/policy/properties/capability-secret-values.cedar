// A secret's value (secret:show) and a member's managed variables (user:env)
// only for a member's session or an API token: never an agent, a run or an
// app.
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  !["secret:show", "user:env"].contains(resource.name) ||
  ["user", "api"].contains(principal.kind)
};
