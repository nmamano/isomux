// A sudo request is answered only with the audience's owner answer (false
// for a room-limited token) and the owner role.
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when {
  resource.use != "sudo" || (principal.isOfficeOwner && principal.roleOwner)
};
