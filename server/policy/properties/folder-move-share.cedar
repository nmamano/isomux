// An agent that shares its room's folder never leaves the room while
// another agent shares it and either of them is at the folder or web stop.
permit (
  principal is ShareActor,
  action == Action::"folder.moveShare",
  resource is RoomShare
)
when {
  !resource.selfSharer ||
  resource.otherSharers.isEmpty() ||
  (!resource.selfFolderStop && [""].containsAll(resource.otherSharers))
};
