// Only an office owner opens an app whose maker is gone or in no live room,
// except the app's owner when that owner is not a room-limited token.
permit (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
when {
  principal.isOfficeOwner ||
  resource.creatorLive ||
  (resource.ownApp && principal.kind != "token")
};
