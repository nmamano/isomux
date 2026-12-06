// An agent below Standard never opens a sudo request.
permit (principal is AskOpener, action == Action::"ask.name", resource is AskNominee)
when { resource.use != "sudoOpener" || !principal.limited };
