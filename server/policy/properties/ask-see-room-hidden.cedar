// A room ask that is no office request never shows to a member who hides
// the room.
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when {
  !resource.roomAsk || resource.scope == "office" || !resource.roomHidden
};
