// Use "see": past an office owner and the app's owner, only a live creator
// in a room the viewer reaches; a room-limited viewer who owns the app sees
// it only with the creator's room.
permit (principal is AppListViewer, action == Action::"app.see", resource is ListedApp)
when {
  resource.use != "see" ||
  ((principal.officeOwner || resource.ownerIsViewer ||
    (resource.creatorLive && resource.creatorRoomAccess)) &&
   (!principal.ownNeedsRoom || resource.creatorRoomAccess))
};
