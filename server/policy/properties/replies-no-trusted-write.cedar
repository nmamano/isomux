// A replies-only token writes in no area of REPLIES_ONLY_READ_AREAS (the
// full-access areas and agent management): agents read what it would write
// there as trusted, with no data mark, or take it as an order.
permit (principal is Caller, action == Action::"route.call", resource is Route)
when {
  !principal.repliesOnly || resource.level != 2 ||
  !["office", "rooms", "agentManagement", "files", "memory", "skills", "schedules", "apps", "webhooks", "environment"].contains(resource.area)
};
