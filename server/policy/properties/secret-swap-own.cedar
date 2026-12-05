// A member connection never swaps another member's secret: only a
// connection that is not a member's, an office secret, or a secret of a
// member tied to the connection's uid.
permit (
  principal is SecretClient,
  action == Action::"secret.swap",
  resource is Secret
)
when {
  !principal.member ||
  resource.scope == "office" ||
  principal.userIds.contains(resource.secretUser)
};
