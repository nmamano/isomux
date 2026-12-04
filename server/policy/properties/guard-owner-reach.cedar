// An office owner's reach goes to no room-limited token and no cron run.
permit (
  principal is GuardCaller,
  action == Action::"route.guard",
  resource is GuardRoute
)
when {
  !["officeOwner", "officeEnvOwner", "integrationOfficeOwner",
    "officeSettingsOwner", "memberPinsOwner", "memberOsUserOwner",
    "auditOwner", "agentManagerOwner"].contains(resource.guard) ||
  (!principal.roomLimited && principal.scope != "cron-run")
};
