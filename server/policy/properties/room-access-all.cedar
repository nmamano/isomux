// Use "all": only an office owner, or a member granted every live room
// but the lobby.
permit (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
when { resource.use != "all" || principal.owner || principal.grantedAll };
