// A personal MCP sign-in names the manager or an office owner, and nobody
// else.
permit (principal is StepMember, action == Action::"step.name", resource is StepNominee)
when {
  !(resource.kind == "mcp-sign-in" && resource.scope == "personal") ||
  resource.managerId == principal.userId || principal.isOfficeOwner
};
