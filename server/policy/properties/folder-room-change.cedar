// The folder of a room that 2 or more agents share never changes while a
// sharer is at the folder or web stop under a manager with no pack.
permit (
  principal is ShareActor,
  action == Action::"folder.roomChange",
  resource is RoomShare
)
when {
  !resource.changes ||
  !resource.shared ||
  ["", "pack", "folder+pack"].containsAll(resource.sharers)
};
