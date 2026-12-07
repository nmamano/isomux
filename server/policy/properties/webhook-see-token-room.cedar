// A room-limited viewer sees a hook only through a live room it reaches,
// its own hooks too.
permit (principal is HookViewer, action == Action::"webhook.see", resource is HookItem)
when {
  !principal.ownNeedsRoom || (resource.liveRoom && resource.roomAccess)
};
