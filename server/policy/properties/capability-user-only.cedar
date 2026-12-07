// The owner-level capabilities only for a member's own session: no API
// token, agent (privileged or not), cron run or app holds them.
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  !["invite:manage", "session:manage", "user:self", "user:admin",
    "office:admin", "view:manage", "terminal:use", "agent:privilege"]
     .contains(resource.name) ||
  principal.kind == "user"
};
