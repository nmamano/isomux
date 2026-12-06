// An office owner's view of another member's ask: never a value request, a
// sudo request or a room ask, and an agent's ask only in a room the owner
// sees.
permit (principal is AskViewer, action == Action::"ask.ownerView", resource is AskItem)
when {
  principal.isOfficeOwner && resource.kind == "none" && !resource.sudoAsk &&
  !resource.roomAsk && (!resource.hasAgent || resource.canSeeRoom)
};
