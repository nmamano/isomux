// Nothing works inside the office state.
permit (
  principal is FolderActor,
  action == Action::"folder.state",
  resource is FolderPlace
)
when { !resource.insideState };
