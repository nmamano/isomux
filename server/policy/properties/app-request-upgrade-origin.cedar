// A WebSocket upgrade with an Origin other than the app's own never passes.
permit (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
when {
  resource.use != "upgrade" || ["absent", "own"].contains(resource.origin)
};
