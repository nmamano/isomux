// Stage 1: no identity passes a capability route without one of the
// capabilities it needs.
permit (
  principal is GuardCaller,
  action in [Action::"route.guard", Action::"route.capability"],
  resource is GuardRoute
)
when {
  resource.stage1 != "capability" ||
  principal.caps.containsAny(resource.required)
};
