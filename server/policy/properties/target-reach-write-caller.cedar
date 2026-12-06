// At a write, a room-limited caller sets only an agent in its rooms.
permit (principal is TargetOwner, action == Action::"target.reach", resource is TargetAgent)
when {
  resource.use != "write" || !principal.callerLimited ||
  resource.callerRoomAccess
};
