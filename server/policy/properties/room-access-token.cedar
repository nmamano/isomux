// A room-limited token never reaches a room outside its rooms, an office
// owner's token too (use "guard", the only use with a token).
permit (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
when {
  resource.use != "guard" || !principal.tokenLimited || principal.inTokenRooms
};
