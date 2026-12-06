// A personal request with an owner shows to a member who is not its owner
// and not an office owner only when it is a secret or a variable, named to
// them, while its owner manages the agent.
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when {
  resource.scope == "office" || resource.roomAsk || !resource.hasAgent ||
  !resource.ownerSet || principal.isSecretOwner || principal.isOfficeOwner ||
  ((resource.kind == "secret" || resource.kind == "variable") &&
   principal.isRequestMember && resource.ownerManagesAgent)
};
