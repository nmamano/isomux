// Only the schedule's owner or an office owner runs a schedule from a
// webhook, and only a schedule that exists.
permit (principal is JobOwner, action == Action::"target.job", resource is TargetJob)
when {
  resource.jobExists && principal.known &&
  (principal.isOfficeOwner || resource.ownsJob)
};
