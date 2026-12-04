// Past an owner's session, a member is created only with the member role: an
// owner's proxy never makes an owner.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  resource.guard != "or(officeOwner,ownerProxyMemberCreate)" ||
  (principal.scope == "user" && principal.role == "owner") ||
  context.bodyRole == "member"
};
