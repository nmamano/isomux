// A secret request names nobody, the value's owner, an office owner, or any
// member for a personal secret or variable owned by the manager.
permit (principal is AskOpener, action == Action::"ask.name", resource is AskNominee)
when {
  resource.use != "secret" || !resource.answerSet ||
  resource.answerIsOwner || resource.isOfficeOwner || resource.forManager
};
