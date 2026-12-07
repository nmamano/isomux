// A task in a room that is not live only for a viewer who sees closed rooms
// or whose set names that room; a task in a live room only when the
// viewer's set names it.
permit (principal is BoardViewer, action == Action::"task.see", resource is BoardTask)
when {
  resource.global || resource.accessible ||
  (!resource.live && principal.seesClosedRooms)
};
