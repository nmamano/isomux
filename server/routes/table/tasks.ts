// The task board and the pager.

import { resourceTargets } from "../audit.ts";
import type { TaskItem, PagerEntry } from "../../../shared/types.ts";
import type {
  TaskCreateReq,
  TaskUpdateReq,
  TaskClaimReq,
} from "../../../shared/contract-shapes.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  agentSelf,
  type NoContent,
} from "../route-def.ts";

export const TASK_ROUTES: readonly RouteDef[] = [
  defineRoute({
    opId: "tasks.history",
    method: "GET",
    path: "/api/tasks/:id/history",
    query: ["before"],
    auth: cap("task:read", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "read" },
    emits: [],
  }),
  defineRoute({
    opId: "tasks.restore",
    method: "POST",
    path: "/api/tasks/:id/restore",
    auth: cap("audit:read", "auditOwner"),
    tokenArea: { area: "tasks", level: "write" },
    emits: ["tasks"],
    audit: { owner: "store" },
  }),

  defineRoute<void, TaskItem[]>({
    opId: "tasks.list",
    method: "GET",
    path: "/api/tasks",
    query: ["status", "assignee", "title", "roomId", "priority", "ids"],
    auth: cap("task:read", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "read" },
    emits: [],
  }),
  defineRoute<void, TaskItem>({
    opId: "tasks.get",
    method: "GET",
    path: "/api/tasks/:id",
    auth: cap("task:read", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "read" },
    emits: [],
  }),
  // Task attribution comes from the caller token, never the request body.
  defineRoute<TaskCreateReq, TaskItem>({
    opId: "tasks.create",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/tasks",
    auth: cap("task:write", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "write" },
    emits: ["tasks"],
  }),
  defineRoute<TaskUpdateReq, TaskItem>({
    opId: "tasks.update",
    audit: { owner: "store" },
    method: "PATCH",
    path: "/api/tasks/:id",
    auth: cap("task:write", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "write" },
    emits: ["tasks"],
  }),
  defineRoute<TaskClaimReq, TaskItem>({
    opId: "tasks.claim",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/tasks/:id/claim",
    auth: cap("task:write", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "write" },
    emits: ["tasks"],
  }),
  defineRoute<void, TaskItem>({
    opId: "tasks.done",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/tasks/:id/done",
    auth: cap("task:write", "operationalAuthenticated"),
    tokenArea: { area: "tasks", level: "write" },
    emits: ["tasks"],
  }),
  defineRoute<void, NoContent>({
    opId: "tasks.delete",
    audit: { owner: "store" },
    method: "DELETE",
    path: "/api/tasks/:id",
    // taskDelete, not `authenticated`: task:write is one coarse capability, and
    // a cron run holds it only for the create/complete affordance in its prompt.
    auth: cap("task:write", "taskDelete"),
    tokenArea: { area: "tasks", level: "write" },
    emits: ["tasks"],
  }),

  // The pager (internal-docs/pager-design.md). Source and target come from the
  // raising agent's token; pager:raise is held by agents and apps, and
  // agentTokenSender keeps apps on their own routes (pager.appRaise).
  // Reads and the ack/resolve verbs follow room access in the handler, like
  // tasks; an app page is also open to the app owner and office owners.
  defineRoute<{ title: string; body?: string; key?: string }, PagerEntry>({
    opId: "pager.raise",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/pager",
    auth: agentSelf(cap("pager:raise", "agentTokenSender")),
    forbiddenMessage: "only an agent can raise a page",
    tokenArea: { area: "pager", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<void, PagerEntry[]>({
    opId: "pager.list",
    method: "GET",
    path: "/api/pager",
    query: ["state", "limit", "before", "roomId"],
    auth: cap("pager:read", "operationalAuthenticated"),
    tokenArea: { area: "pager", level: "read" },
    emits: [],
  }),
  defineRoute<void, PagerEntry>({
    opId: "pager.get",
    method: "GET",
    path: "/api/pager/:id",
    auth: cap("pager:read", "operationalAuthenticated"),
    tokenArea: { area: "pager", level: "read" },
    emits: [],
  }),
  defineRoute<void, PagerEntry>({
    opId: "pager.ack",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/pager/:id/ack",
    auth: cap("pager:write", "operationalAuthenticated"),
    tokenArea: { area: "pager", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<void, PagerEntry>({
    opId: "pager.resolve",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/pager/:id/resolve",
    auth: cap("pager:write", "operationalAuthenticated"),
    tokenArea: { area: "pager", level: "write" },
    emits: ["ask_removed", "others_ask_removed"],
  }),
];
