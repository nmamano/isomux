// An ask with no agent shows only to its member.
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when { resource.hasAgent || principal.isRequestMember };
