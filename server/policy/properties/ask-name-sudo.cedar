// A sudo request names only an office owner.
permit (principal is AskOpener, action == Action::"ask.name", resource is AskNominee)
when { resource.use != "sudo" || resource.isOfficeOwner };
