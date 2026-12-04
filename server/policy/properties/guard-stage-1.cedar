// Stage 1: no identity passes a capability route without one of the
// capabilities it needs.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  resource.stage1 != "capability" ||
  principal.caps.containsAny(resource.required)
};
