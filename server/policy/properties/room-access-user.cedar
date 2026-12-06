// No user, no room.
permit (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
when { principal.hasUser };
