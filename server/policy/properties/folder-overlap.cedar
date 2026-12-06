// A schedule or an app never works in a folder that overlaps a folder-stop
// agent's; only an agent below Standard shares one, and only with a sharer.
permit (
  principal is FolderActor,
  action == Action::"folder.overlap",
  resource is FolderPlace
)
when {
  resource.overlappers.isEmpty() ||
  (principal.isAgent &&
   principal.belowStandard &&
   ["below+room+same"].containsAll(resource.overlappers))
};
