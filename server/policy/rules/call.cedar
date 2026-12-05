// A handler's decision on who sends a request, with what in it (task
// 00d83732 slice 12, row 8 of internal-docs/policy-core-design.md). Facts:
// server/policy/calls.ts.
// Since slice 12 they decide alone, in place of the TS rules (frozen in
// server/test-support/calls-frozen.ts).

// providerAccounts.start, callback, disconnect: the member's own account,
// or the office account by an owner's session (Nil, 2026-10-14).
@id("call-account-personal")
permit (principal is CallActor, action == Action::"call.accountScope", resource is CallTarget)
when { resource.accountScope == "personal" };

@id("call-account-owner")
permit (principal is CallActor, action == Action::"call.accountScope", resource is CallTarget)
when { principal.scope == "user" && principal.role == "owner" };

// agents.sendMessage: an app context comes from a session or an API token.
@id("call-app-context")
permit (principal is CallActor, action == Action::"call.appContext", resource is CallTarget)
when { ["user", "api"].contains(principal.scope) };

// users.update: a caller that is not a session changes only the name.
@id("call-user-fields-session")
permit (principal is CallActor, action == Action::"call.userFields", resource is CallTarget)
when { principal.scope == "user" };

@id("call-user-fields-name")
permit (principal is CallActor, action == Action::"call.userFields", resource is CallTarget)
when { !resource.otherKeys };

// agents.discovery?killed=1: a cron run carries its creator's userId, so it
// would out-reach the killed-agent log route.
@id("call-killed-roster")
permit (principal is CallActor, action == Action::"call.killedRoster", resource is CallTarget)
when { principal.scope != "cron-run" };

// apps.setThumbnail by path: read as the host of the agent's manager.
@id("call-thumbnail-path")
permit (principal is CallActor, action == Action::"call.thumbnailPath", resource is CallTarget)
when { principal.scope == "agent" && principal.agentId != "" };

// Facts no identity or request can have: a bug in the loader, never a
// refusal. As guard-facts-invalid: an owner role only on a session or an
// API token, an agent id exactly on an agent. The account scope is named
// exactly on call.accountScope, so a loader that forgets it is a 500.
@id("call-facts-invalid")
forbid (principal is CallActor, action in [Action::"call.accountScope", Action::"call.appContext", Action::"call.userFields", Action::"call.killedRoster", Action::"call.thumbnailPath"], resource is CallTarget)
unless {
  ["user", "api", "agent", "cron-run", "app"].contains(principal.scope) &&
  ["owner", "member"].contains(principal.role) &&
  (principal.role != "owner" || ["user", "api"].contains(principal.scope)) &&
  (principal.scope == "agent") == (principal.agentId != "") &&
  (if action == Action::"call.accountScope"
   then ["personal", "office"].contains(resource.accountScope)
   else resource.accountScope == "") &&
  (!resource.otherKeys || action == Action::"call.userFields")
};
