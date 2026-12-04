// Property: an agent sender never fits an agent that has a folder.
permit (principal is Sender, action == Action::"fit", resource is Agent)
when { !(principal.isAgent && resource.hasFolder) };
