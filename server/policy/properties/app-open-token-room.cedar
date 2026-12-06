// A room-limited token opens an app, its own included, only with the room
// answer of the app's maker.
permit (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
when { principal.kind != "token" || resource.creatorRoomAccess };
