// An office request with an agent shows only to an office owner, and only
// to the named one when one is named.
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when {
  resource.scope != "office" || !resource.hasAgent ||
  (principal.isOfficeOwner &&
   (!resource.answerUserSet || resource.answerIsViewer))
};
