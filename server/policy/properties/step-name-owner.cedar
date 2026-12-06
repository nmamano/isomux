// A sign-in link extension, a member email, an office provider or MCP
// sign-in, a GitHub link and a role change name only an office owner.
permit (principal is StepMember, action == Action::"step.name", resource is StepNominee)
when {
  !(["sign-in-link-extend", "member-email", "github-link", "member-role"]
      .contains(resource.kind) ||
    (["provider-sign-in", "mcp-sign-in"].contains(resource.kind) &&
     resource.scope == "office")) ||
  principal.isOfficeOwner
};
