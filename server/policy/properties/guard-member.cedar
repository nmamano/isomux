// A route with `member: true` acts for the caller's member: its guard is
// one of MEMBER_GUARDS (server/policy/route-guard.ts), or its stage 1 needs
// exactly user:self. Either way the caller has a userId. The list below must equal
// MEMBER_GUARDS (route-guard.test.ts).
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  (![
     "discordSelf",
     "userScope",
     "selfUserOrApi",
     "userOrApi",
     "and(operationalAuthenticated,hasOwningUser)",
     "integrationOfficeOwner",
     "selfOrEnvOwner",
     "officeEnvOwner"
   ].contains(resource.guard) ||
   principal.userId != "") &&
  (!(resource.stage1 == "capability" && resource.required == ["user:self"]) ||
   principal.userId != "")
};
