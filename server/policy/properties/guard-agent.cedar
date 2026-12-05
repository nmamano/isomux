// A route with `agent: true` acts for the calling agent itself: its guard is
// one of AGENT_GUARDS (server/policy/route-guard.ts), and the caller is an
// agent with an agent id. The permit of each listed guard states this
// itself, so no guard-facts-invalid row is needed for it. The list below
// must equal AGENT_GUARDS (route-guard.test.ts).
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  !["agentTokenSender"].contains(resource.guard) ||
  (principal.scope == "agent" && principal.agentId != "")
};
