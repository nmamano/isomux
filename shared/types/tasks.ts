// Tasks: the board's items, their GitHub issues and a room's GitHub link.
// Imported through shared/types.ts.

// Task item (replaces todos)
// "backlog" was a status until 2026-10; the task store load migrates it to open + P4.
// done and obsolete are both closed: done means the ask landed, obsolete
// that the task was dropped without doing it.
export type TaskStatus = "open" | "in_progress" | "done" | "obsolete";
// P4 is the old backlog: the default task list leaves it out.
export type TaskPriority = "P0" | "P1" | "P2" | "P3" | "P4";

export interface TaskItem {
  id: string; // 8-char hex hash
  title: string;
  description?: string;
  priority?: TaskPriority;
  status: TaskStatus;
  assignee?: string;
  // The agent the assignee name named when it was set, stamped by the server
  // only (task 83f71be9). Absent when the name named no live agent (a member)
  // and on rows written before the field existed. A new agent that reuses a
  // killed agent's name does not get its tasks.
  assigneeAgentId?: string;
  createdBy: string; // Actor that created the record (agent name or user name)
  // The creating agent's id, stamped by the server from an agent token. Absent
  // for members, cron runs, apps and older rows.
  createdByAgentId?: string;
  // Set by the server when an agent below Standard created the task, which
  // may carry text from strangers. No route sets or clears it from a body.
  limited?: true;
  username?: string; // Human member this record is on behalf of
  createdAt: number;
  // Room this task belongs to. ABSENT/empty === office-global (visible to
  // everyone). A non-empty id scopes the task to that room: it is visible only
  // to callers who can access the room, UNION every global task. Existing tasks
  // (persisted before room-scoping) have no roomId and so are global - no
  // migration.
  roomId?: string;
  // The GitHub issue this task was imported from (task 7fc83592). Written only
  // by the GitHub sync; every route ignores it in a body.
  external?: TaskExternal;
  // Optimistic-concurrency token: taskVersion() of the other fields, restamped
  // by OfficeState on every write. A PATCH must echo the value it read; a
  // mismatch is a 409 version_conflict. Derived, so a load recomputes it.
  version: string;
}

export type GithubIssueState = "open" | "closed";
export type GithubStateReason =
  "completed" | "not_planned" | "duplicate" | "reopened";

// The part of an imported issue that travels with the task everywhere (list,
// WS, history). It holds no text the issue author wrote: the title, body and
// labels stay in the sync's own table (task 7fc83592).
export interface TaskExternal {
  provider: "github";
  repo: string; // owner/name, as the owner typed it on the link
  number: number;
  url: string; // built by the server from repo and number
  state: GithubIssueState;
  stateReason: GithubStateReason | null;
}

// GET /api/tasks/:id only: external plus whether the repo is linked now, and
// the issue text inside the outside-data wrapper (shared/github-issue.ts).
export interface TaskDetailExternal extends TaskExternal {
  syncing: boolean;
  issue?: string;
}

export type GithubLinkStatusKind =
  "pending" | "ok" | "paused" | "waiting" | "error";
export type GithubLinkStatusReason =
  | "missing" // no office secret with that name
  | "host" // the secret's hosts do not include api.github.com
  | "refused" // GitHub answered 401
  | "no_access" // 403 without a rate-limit sign, or 404
  | "rate_limit"
  | "network"
  | "server";

export interface GithubLinkStatus {
  kind: GithubLinkStatusKind;
  reason?: GithubLinkStatusReason;
  until?: number; // waiting: the next try, epoch ms
  secretUpdatedAt?: number; // paused: the secret's updatedAt that failed
  checkedAt?: number;
}

// One room's link to one repo (task 7fc83592), as GET/PUT
// /api/rooms/:roomId/github-link return it.
export interface GithubLinkWire {
  id: string;
  roomId: string;
  repo: string;
  labels: string[];
  collaboratorsOnly: boolean;
  secretName: string;
  createdByUserId: string;
  createdAt: number;
  status: GithubLinkStatus;
}

const VALID_STATUSES = new Set<TaskStatus>([
  "open",
  "in_progress",
  "done",
  "obsolete",
]);
const VALID_PRIORITIES = new Set<TaskPriority>(["P0", "P1", "P2", "P3", "P4"]);

export function isValidStatus(s: unknown): s is TaskStatus {
  return typeof s === "string" && VALID_STATUSES.has(s as TaskStatus);
}

export function isValidPriority(p: unknown): p is TaskPriority {
  return typeof p === "string" && VALID_PRIORITIES.has(p as TaskPriority);
}
