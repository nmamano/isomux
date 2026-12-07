// A sign-in link or a session is revoked only by an office owner or by the
// member it is bound to.
permit (principal is MemberActor, action == Action::"member.change", resource is MemberTarget)
when {
  !["invite-revoke", "session-revoke"].contains(resource.use) ||
  principal.isOfficeOwner || resource.own
};
