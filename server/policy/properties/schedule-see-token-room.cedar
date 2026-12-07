// A room-limited viewer that is not an office owner sees or manages a job
// only through a live room it reaches. ownNeedsRoom with officeOwner is not
// forbidden, so an office owner's cell is outside this property.
permit (principal is ScheduleViewer, action == Action::"schedule.see", resource is ScheduleItem)
when {
  !principal.ownNeedsRoom || principal.officeOwner ||
  (resource.liveRoom && resource.roomAccess)
};
