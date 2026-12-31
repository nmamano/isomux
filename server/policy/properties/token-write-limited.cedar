// An agent below Standard writes to a token only as a reply to that token,
// or to a token limited to rooms with the agent's room among them.
permit (principal is InboxWriter, action == Action::"token.write", resource is TokenInbox)
when {
  principal.stopRank >= 4 ||
  (principal.stopRank >= 1 &&
   (resource.wroteToAgent || (resource.roomLimited && resource.roomInToken)))
};
