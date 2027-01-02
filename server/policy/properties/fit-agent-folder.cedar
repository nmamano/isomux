// An agent with a pack fits no agent at folder or web: their folders may not
// overlap, so each reads files the other cannot. A write there passes only
// as a reply, and its text is data.
permit (
  principal is Sender,
  action in [Action::"agent.fit", Action::"label.text.plain"],
  resource is Target
)
when {
  context.self || !principal.counts || !resource.known ||
  !(principal.isAgent && (resource.stopRank == 2 || resource.stopRank == 3))
};
permit (principal is Sender, action == Action::"agent.write", resource is Target)
when {
  context.self || !principal.counts || !resource.known ||
  !(principal.isAgent && (resource.stopRank == 2 || resource.stopRank == 3)) ||
  (context.reply && context.heardFrom)
};
permit (principal is Sender, action == Action::"agent.message", resource is Target)
when {
  context.self || !principal.counts || !resource.known ||
  !(principal.isAgent && (resource.stopRank == 2 || resource.stopRank == 3)) ||
  (context.reply && context.heardFrom) ||
  // message-first
  (principal.isAgent && !principal.isApp && !principal.memberPackCounts &&
   principal.ceilingRank >= 1 && principal.ceilingRank <= 3 &&
   context.roomReached)
};
