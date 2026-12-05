// A caller that is not a session changes only a member's name.
permit (
  principal is CallActor,
  action == Action::"call.userFields",
  resource is CallTarget
)
when { principal.scope == "user" || !resource.otherKeys };
