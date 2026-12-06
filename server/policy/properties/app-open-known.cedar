// A viewer with no user, an unknown member and a dead agent open no app.
permit (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
when { principal.hasUser && principal.known };
