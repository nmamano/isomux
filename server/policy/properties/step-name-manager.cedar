// browser-pairing and a personal provider sign-in name only the agent's
// manager: an office owner who is not the manager is refused.
permit (principal is StepMember, action == Action::"step.name", resource is StepNominee)
when {
  !(resource.kind == "browser-pairing" ||
    (resource.kind == "provider-sign-in" && resource.scope == "personal")) ||
  (resource.managerId != "" && resource.managerId == principal.userId)
};
