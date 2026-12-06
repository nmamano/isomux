// Which member a step ask may name (task 00d83732 slice 18b, row 18 of
// internal-docs/policy-core-design.md). Facts: server/policy/step-asks.ts.
// They decide alone, in place of the TS rules (frozen in
// server/test-support/step-naming-frozen.ts). The other step kinds decide
// through the route's own guard (authorizeAs) or sender.route.

// step.name: browser-pairing and a personal provider sign-in name only the
// agent's manager; a personal MCP sign-in the manager or an office owner;
// a sign-out, a session revoke, a links revoke and a token revoke the
// member the step changes or an office owner; every other kind (a link
// extension, a member email, an office provider or MCP sign-in, a GitHub
// link, a role change) only an office owner.
@id("step-name")
permit (principal is StepMember, action == Action::"step.name", resource is StepNominee)
when {
  if resource.kind == "browser-pairing" ||
     (resource.kind == "provider-sign-in" && resource.scope == "personal")
  then resource.managerId == principal.userId
  else if resource.kind == "mcp-sign-in" && resource.scope == "personal"
  then resource.managerId == principal.userId || principal.isOfficeOwner
  else if ["member-sessions", "sign-in-links-revoke", "session-revoke",
           "api-token-revoke"].contains(resource.kind)
  then resource.targetId == principal.userId || principal.isOfficeOwner
  else principal.isOfficeOwner
};

// Facts no step can have: a bug in the loader, never a refusal. A fact the
// loader does not read for a kind (lookup economy) is "" or false.
@id("step-facts-invalid")
forbid (principal is StepMember, action == Action::"step.name", resource is StepNominee)
unless {
  principal.userId != "" &&
  ["sign-in-link-extend", "member-email", "provider-sign-in", "mcp-sign-in",
   "browser-pairing", "github-link", "member-sessions",
   "sign-in-links-revoke", "session-revoke", "api-token-revoke",
   "member-role"].contains(resource.kind) &&
  (["provider-sign-in", "mcp-sign-in"].contains(resource.kind) ==
   ["personal", "office"].contains(resource.scope)) &&
  (["provider-sign-in", "mcp-sign-in"].contains(resource.kind) ||
   resource.scope == "") &&
  (resource.managerId == "" || resource.kind == "browser-pairing" ||
   resource.scope == "personal") &&
  (resource.kind != "mcp-sign-in" || resource.scope != "personal" ||
   resource.managerId != "") &&
  (["member-sessions", "sign-in-links-revoke", "session-revoke",
    "api-token-revoke"].contains(resource.kind) == (resource.targetId != "")) &&
  (!principal.isOfficeOwner ||
   !(resource.kind == "browser-pairing" ||
     (resource.kind == "provider-sign-in" && resource.scope == "personal")))
};
