// Nobody outside the agent's room, as they see it, sees an ask with an
// agent.
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when { !resource.hasAgent || (resource.roomKnown && resource.canSeeRoom) };
