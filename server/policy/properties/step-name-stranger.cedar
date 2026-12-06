// A member who is not an office owner, not the agent's manager and not the
// member the step changes is refused for every kind.
permit (principal is StepMember, action == Action::"step.name", resource is StepNominee)
when {
  principal.isOfficeOwner ||
  (principal.userId != "" &&
   (resource.managerId == principal.userId ||
    resource.targetId == principal.userId))
};
