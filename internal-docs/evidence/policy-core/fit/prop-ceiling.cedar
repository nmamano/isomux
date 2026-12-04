// Property: a sender never fits an agent above its own ceiling (chat fits all).
permit (principal is Sender, action == Action::"fit", resource is Agent)
when { resource.stopRank == 0 || principal.ceilingRank >= resource.stopRank };
