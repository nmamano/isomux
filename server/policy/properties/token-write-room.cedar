// The token's member can access the agent's room, and a room-limited token
// takes only agents in its rooms.
permit (principal is InboxWriter, action == Action::"token.write", resource is TokenInbox)
when {
  resource.memberRoomAccess && (!resource.roomLimited || resource.roomInToken)
};
