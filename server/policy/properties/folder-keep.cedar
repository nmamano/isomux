// An agent at the folder or web stop never keeps the home folder, a folder
// that holds or sits in the office state or a provider home, a folder that
// overlaps a schedule or an app, or one that overlaps an agent that is not
// a below-Standard agent of its room at the room folder; under a member's
// pack, only its room's folder.
permit (
  principal is FolderActor,
  action == Action::"folder.keep",
  resource is FolderPlace
)
when {
  !resource.isHome &&
  !resource.overlapsState &&
  !resource.overlapsProviderHome &&
  !resource.overlapsSchedule &&
  !resource.overlapsApp &&
  ["below+room+same"].containsAll(resource.overlappers) &&
  (!principal.roomFolderOnly || resource.isRoomFolder)
};
