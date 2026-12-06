// A member whose permission pack has no apps area opens no app, and nor
// does any viewer that acts for such a member.
permit (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
when { !principal.packNoApps };
