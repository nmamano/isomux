// Property: a room-limited sender fits only agents in its rooms (chat aside).
permit (principal is Sender, action == Action::"fit", resource is Agent)
when { resource.stopRank == 0 || principal.allRooms || principal.rooms.contains(resource.room) };
