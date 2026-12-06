// An agent of a member whose permission pack has no apps area never opens
// an app (the pack binds every identity of the member).
permit (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
when { principal.kind != "agent" || !principal.packNoApps };
