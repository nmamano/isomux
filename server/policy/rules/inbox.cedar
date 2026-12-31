// An agent and the inbox of an API token (task 4e85b97d). Facts:
// server/policy/inbox.ts.

// token.write: an agent writes to a live token of its manager, from a room
// that the manager can access. A room-limited token takes only agents in its
// rooms. An agent below Standard may read text from strangers, so it writes
// only to a token that wrote to it, or to one that is limited to rooms. At
// chat it writes to none.
@id("token-write")
permit (principal is InboxWriter, action == Action::"token.write", resource is TokenInbox)
when {
  resource.live && resource.sameManager && resource.memberRoomAccess &&
  (!resource.roomLimited || resource.roomInToken) &&
  (principal.stopRank >= 4 ||
   (principal.stopRank >= 1 &&
    (resource.wroteToAgent || resource.roomLimited)))
};

// token.list: only an agent below Standard, which cannot learn a token's id
// another way.
@id("token-list")
permit (principal is InboxWriter, action == Action::"token.list", resource is TokenList)
when { principal.stopRank >= 1 && principal.stopRank <= 3 };

// Facts no office holds: a bug in the loader, never a refusal.
@id("inbox-facts-invalid")
forbid (principal is InboxWriter, action == Action::"token.write", resource is TokenInbox)
unless {
  principal.stopRank >= 0 && principal.stopRank <= 5 &&
  (!resource.roomInToken || resource.roomLimited)
};

@id("token-list-facts-invalid")
forbid (principal is InboxWriter, action == Action::"token.list", resource is TokenList)
unless { principal.stopRank >= 0 && principal.stopRank <= 5 };
