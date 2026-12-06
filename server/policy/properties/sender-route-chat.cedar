// No route feeds an agent at Chat.
permit (principal is RouteMember, action == Action::"sender.route", resource is RouteAgent)
when { resource.exists && !resource.chatOnly };
