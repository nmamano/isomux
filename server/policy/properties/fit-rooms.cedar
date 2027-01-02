// A room-limited sender fits no agent with tools outside its rooms. A write
// there passes only as a reply, and its text is data.
permit (
  principal is Sender,
  action in [Action::"agent.fit", Action::"label.text.plain"],
  resource is Target
)
when {
  context.self || !principal.counts || !resource.known ||
  resource.stopRank == 0 || principal.allRooms ||
  principal.rooms.contains(resource.room)
};
permit (principal is Sender, action == Action::"agent.write", resource is Target)
when {
  context.self || !principal.counts || !resource.known ||
  resource.stopRank == 0 || principal.allRooms ||
  principal.rooms.contains(resource.room) ||
  (context.reply && context.heardFrom)
};
permit (principal is Sender, action == Action::"agent.message", resource is Target)
when {
  context.self || !principal.counts || !resource.known ||
  resource.stopRank == 0 || principal.allRooms ||
  principal.rooms.contains(resource.room) ||
  (context.reply && context.heardFrom) ||
  // message-first
  (principal.isAgent && !principal.isApp && !principal.memberPackCounts &&
   principal.ceilingRank >= 1 && principal.ceilingRank <= 3 &&
   context.roomReached)
};
