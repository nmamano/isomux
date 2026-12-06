// A member reaches only the lobby and their granted rooms (use "room").
permit (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
when {
  resource.use != "room" || principal.owner || resource.lobby ||
  principal.granted
};
