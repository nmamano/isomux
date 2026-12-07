// Use "see": a viewer that is not own-only sees a job only with read; an
// own-only viewer sees only a job its agent made for its user.
permit (principal is ScheduleViewer, action == Action::"schedule.see", resource is ScheduleItem)
when {
  resource.use != "see" ||
  (if principal.ownOnly
   then resource.makerAgentIsOwn && resource.makerIsViewer
   else principal.canRead)
};
