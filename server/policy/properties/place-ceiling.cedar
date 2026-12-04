// An agent sits at or below its manager's agent ceiling.
permit (principal is Manager, action == Action::"agent.place", resource is Placement)
when { !principal.hasCeiling || resource.stopRank <= principal.ceilingRank };
