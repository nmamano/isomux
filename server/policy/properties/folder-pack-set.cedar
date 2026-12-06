// A member with a pack never sets a folder other than the one the agent
// has.
permit (
  principal is PackActor,
  action == Action::"folder.packSet",
  resource is PackFolder
)
when {
  !principal.memberPack || !resource.setsFolder || resource.sameFolder
};
