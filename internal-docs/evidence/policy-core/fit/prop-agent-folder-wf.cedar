// Property, under the facts' invariants: an agent sender never fits an agent
// that has a folder. The invariant: a folder exists exactly at folder and web.
permit (principal is Sender, action == Action::"fit", resource is Agent)
when {
  !(resource.stopRank >= 0 && resource.stopRank <= 5 &&
    resource.hasFolder == (resource.stopRank == 2 || resource.stopRank == 3))
  || !(principal.isAgent && resource.hasFolder)
};
