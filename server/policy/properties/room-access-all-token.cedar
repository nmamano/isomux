// Use "all" never for a room-limited token.
permit (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
when { resource.use != "all" || !principal.tokenLimited };
