// Only a person with a user answers; the pass-on card only its owner, and
// a copy never comes from the member's own scope.
permit (principal is AskAnswerer, action == Action::"ask.answer", resource is AskValue)
when {
  principal.hasUser && principal.human &&
  (resource.use != "passOn" || resource.isRequestOwner) &&
  (resource.use != "copyFrom" || !resource.isScopeUser)
};
