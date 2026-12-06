// A sign-out, a session revoke, a links revoke and a token revoke name the
// member the step changes or an office owner, and nobody else.
permit (principal is StepMember, action == Action::"step.name", resource is StepNominee)
when {
  !["member-sessions", "sign-in-links-revoke", "session-revoke",
    "api-token-revoke"].contains(resource.kind) ||
  (resource.targetId != "" && resource.targetId == principal.userId) ||
  principal.isOfficeOwner
};
