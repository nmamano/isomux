// Who sees a board task (task 00d83732 slice 20, row 10 of
// internal-docs/policy-core-design.md). Facts: server/policy/visibility.ts.

// task.see (taskVisibleTo): a task with no room; a task in a room the
// viewer's set names (a stale grant to a closed room included); a closed
// room's task for a viewer who sees closed rooms. They decide alone, in
// place of the TS rule (frozen in server/test-support/visibility-frozen.ts).
@id("task-see")
permit (principal is BoardViewer, action == Action::"task.see", resource is BoardTask)
when {
  resource.global || resource.accessible ||
  (principal.seesClosedRooms && !resource.live)
};

// Facts no task can have: a task with no room is in no room set.
@id("task-see-facts-invalid")
forbid (principal is BoardViewer, action == Action::"task.see", resource is BoardTask)
unless { !resource.global || (!resource.accessible && !resource.live) };
