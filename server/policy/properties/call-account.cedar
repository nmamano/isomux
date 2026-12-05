// Only an owner's session signs the office provider account in or out
// (the OwnerSession pattern): an API token, an agent or an app, even of an
// owner, does not.
permit (
  principal is CallActor,
  action == Action::"call.accountScope",
  resource is CallTarget
)
when {
  resource.accountScope != "office" ||
  (principal.scope == "user" && principal.role == "owner")
};
