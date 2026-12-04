// A replies-only token reaches an agents-write route only as a reply, to an
// agent that wrote to it first.
permit (principal is Caller, action == Action::"route.call", resource is Route)
when {
  !principal.repliesOnly ||
  !(resource.area == "agents" && resource.level == 2) ||
  (resource.reply && context.heardFrom)
};
