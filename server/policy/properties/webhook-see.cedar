// Only a participant sees a hook; office-wide reach is never a room-limited
// viewer's; past office-wide reach, only the owner or a live room the
// viewer reaches.
permit (principal is HookViewer, action == Action::"webhook.see", resource is HookItem)
when {
  principal.participates &&
  (!principal.ownNeedsRoom || !principal.officeWide) &&
  (principal.officeWide || resource.ownerIsViewer ||
   (resource.liveRoom && resource.roomAccess))
};
