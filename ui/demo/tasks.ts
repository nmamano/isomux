// The demo's task board, and the audit log that its changes fill.
import type { AuditEntry } from "../../shared/audit.ts";
import type { TaskCreateReq } from "../../shared/contract-shapes.ts";
import { ApiError } from "../api.ts";
import { type DemoCall, emitEvents, NO_ROUTE, state } from "./state.ts";

const demoAudit: AuditEntry[] = [];
let restoringDemoTask = false;
state.beforeTaskChange = (change) => {
  const old = state.tasks.find((task) => task.id === change.task.id);
  const next = change.kind === "deleted" ? undefined : change.task;
  const taskChanges: NonNullable<AuditEntry["taskChanges"]> = {};
  for (const key of new Set([
    ...Object.keys(old ?? {}),
    ...Object.keys(next ?? {}),
  ])) {
    if (key === "version") continue;
    const before =
      (old as unknown as Record<string, unknown> | undefined)?.[key] ?? null;
    const after =
      (next as unknown as Record<string, unknown> | undefined)?.[key] ?? null;
    if (JSON.stringify(before) !== JSON.stringify(after))
      taskChanges[key] = { old: before, new: after };
  }
  demoAudit.unshift({
    sequence: demoAudit.length + 1,
    time: Date.now(),
    actor: { kind: "member", id: "maya", name: "Maya" },
    operation: restoringDemoTask
      ? "tasks.restore"
      : `tasks.${change.kind === "created" ? "create" : change.kind === "updated" ? "update" : "delete"}`,
    targets: [change.task.id],
    fields: Object.keys(taskChanges),
    taskChanges,
    ...(change.kind === "deleted" ? { deletedTask: { ...change.task } } : {}),
  });
};

export function taskRoutes(call: DemoCall): unknown {
  const { method, path, pathname, route, body } = call;
  if (route === "GET /api/audit-log") {
    const query = new URLSearchParams(path.split("?")[1]);
    const items = demoAudit.filter(
      (row) =>
        (!query.get("targetId") ||
          row.targets.includes(query.get("targetId")!)) &&
        (!query.get("operation") || row.operation === query.get("operation")) &&
        (!query.get("actorKind") ||
          row.actor.kind === query.get("actorKind")) &&
        (!query.get("actorId") || row.actor.id === query.get("actorId")) &&
        (!query.get("ownerId") || row.actor.ownerId === query.get("ownerId")) &&
        (!query.get("from") || row.time >= Number(query.get("from"))) &&
        (!query.get("to") || row.time <= Number(query.get("to"))) &&
        (!query.get("before") || row.sequence < Number(query.get("before"))),
    );
    const limit = Math.min(1000, Number(query.get("limit") ?? 100));
    return {
      items: items.slice(0, limit),
      nextBefore: items.length > limit ? items[limit - 1].sequence : null,
    };
  }
  const taskAuditMatch = pathname.match(
    /^\/api\/tasks\/([^/]+)\/(history|restore)$/,
  );
  if (taskAuditMatch) {
    const id = decodeURIComponent(taskAuditMatch[1]);
    const task = state.tasks.find((task) => task.id === id);
    if (method === "GET" && taskAuditMatch[2] === "history") {
      if (!task) throw new ApiError(404, "not_found", "");
      const before = new URLSearchParams(path.split("?")[1]).get("before");
      const items = demoAudit.filter(
        (row) =>
          row.targets.includes(id) &&
          (!before || row.sequence < Number(before)),
      );
      return {
        createdAt: task.createdAt,
        createdBy: task.createdBy,
        items: items.slice(0, 100),
        nextBefore: items.length > 100 ? items[99].sequence : null,
      };
    }
    if (method === "POST" && taskAuditMatch[2] === "restore") {
      const deleted = demoAudit.find(
        (row) => row.deletedTask?.id === id,
      )?.deletedTask;
      if (task || !deleted)
        throw new ApiError(
          409,
          task ? "task_exists" : "no_stored_deletion",
          "",
        );
      if (
        deleted.roomId &&
        !state.getState().rooms.some((room) => room.id === deleted.roomId)
      )
        throw new ApiError(409, "room_unavailable", "");
      restoringDemoTask = true;
      try {
        emitEvents(state.restoreTask(deleted));
      } finally {
        restoringDemoTask = false;
      }
      return state.tasks.find((task) => task.id === id);
    }
  }
  switch (route) {
    // tasks.create - push + broadcast the `tasks` event; return the created task
    // (the caller ignores it - fire-and-forget - but the contract shape is
    // TaskItem). createdBy/username are token-derived in prod; demo user = Maya.
    case "POST /api/tasks": {
      const b = (body ?? {}) as TaskCreateReq;
      // Room-scoped board: the demo user Maya is an owner who reaches every
      // room, so a per-recipient projection is the identity (Maya sees all
      // rooms ∪ globals). We still thread roomId through so the board exercises
      // room-scoped tasks; the Tasks view's create-target selector supplies it
      // (absent/"" → office-global).
      emitEvents(
        state.addTask(b.title, "Maya", {
          description: b.description,
          priority: b.priority,
          assignee: b.assignee,
          username: "Maya",
          roomId: b.roomId,
        }),
      );
      return state.tasks.at(-1);
    }
  }
  // tasks.update (PATCH) / tasks.delete (DELETE) - mutate the demo board and
  // broadcast the `tasks` event. PATCH takes a FLAT TaskUpdateReq body and
  // returns the merged task (caller ignores it); DELETE returns no body. The raw
  // body is applied as-is (matching the retired update_task handleCommand), so a
  // key carrying `undefined` clears that field - the demo's pre-cutover behavior.
  const taskIdMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskIdMatch && (method === "PATCH" || method === "DELETE")) {
    const id = decodeURIComponent(taskIdMatch[1]);
    if (method === "PATCH") {
      // Raw body applied as-is (it satisfies the Partial change shape); a key
      // carrying `undefined` clears that field - the demo's pre-cutover behavior.
      emitEvents(state.updateTask(id, body ?? {}));
      return state.tasks.find((t) => t.id === id);
    }
    emitEvents(state.deleteTask(id));
    return undefined;
  }
  return NO_ROUTE;
}
