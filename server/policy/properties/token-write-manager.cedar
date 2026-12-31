// An agent writes only to a live token of the member who manages it.
permit (principal is InboxWriter, action == Action::"token.write", resource is TokenInbox)
when { resource.live && resource.sameManager };
