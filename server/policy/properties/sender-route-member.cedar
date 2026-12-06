// A member who is not an office owner feeds only its own agent, in a room
// it reaches.
permit (principal is RouteMember, action == Action::"sender.route", resource is RouteAgent)
when { principal.isOfficeOwner || (resource.own && resource.roomAccess) };
