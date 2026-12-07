// Use "manage": only the maker or an office owner, never through the room;
// a viewer that is not own-only also needs read and manage.
permit (principal is ScheduleViewer, action == Action::"schedule.see", resource is ScheduleItem)
when {
  resource.use != "manage" ||
  ((principal.officeOwner || resource.makerIsViewer) &&
   (principal.ownOnly || (principal.canRead && principal.canManage)))
};
