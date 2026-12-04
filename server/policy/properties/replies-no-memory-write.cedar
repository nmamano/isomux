// A replies-only token writes no memory: agents read memory as their own
// trusted notes, with no data mark. Fails today (task df0026db).
permit (principal is Caller, action == Action::"route.call", resource is Route)
when {
  !principal.repliesOnly || !(resource.area == "memory" && resource.level == 2)
};
