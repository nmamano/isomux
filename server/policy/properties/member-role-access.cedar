// A member's role or access changes only for an office owner in their own
// browser session.
permit (principal is MemberActor, action == Action::"member.change", resource is MemberTarget)
when {
  !["role", "access"].contains(resource.use) ||
  (principal.userScope && principal.isOfficeOwner)
};
