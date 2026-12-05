// An app reads only a secret whose grant names it, and a member secret only
// of the member that owns the app.
permit (
  principal is SecretApp,
  action == Action::"secret.appRead",
  resource is Secret
)
when {
  resource.grants.contains(principal.appKey) &&
  (resource.scope == "office" || principal.appOwner == resource.secretUser)
};
