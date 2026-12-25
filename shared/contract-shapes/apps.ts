// The wire contract for the app registry (internal-docs/agent-apps-design.md).
// Defined here rather than in server/app-registry.ts so the route table, the
// registry, and the handler cannot drift.

// AppState + AppWire's canonical home is shared/types/apps.ts (next to AppRecord;
// ServerMessage carries AppWire on app_upserted). Re-exported here so
// every route-table / handler / registry import site keeps taking its wire
// shapes from one module (shared/contract-shapes.ts re-exports this file),
// exactly as UserPublicWire does there.
export type {
  AppListWire,
  AppMemoryLimitHit,
  AppState,
  AppViewerWire,
  AppWire,
} from "../types.ts";

// GET /api/apps/:name/logs. Newest last, exactly as journald renders them - the
// caller is a human reading a tail or an agent debugging its own app, and
// re-structuring log lines into fields would only lose what journald already
// formatted.
export interface AppLogsRes {
  name: string;
  lines: string[];
}

// POST /api/apps. The port is NOT here and never will be: allocating it is the
// point of the registry. cwd may use `~/`; the response carries it resolved.
export interface AppRegisterReq {
  name: string;
  command: string;
  cwd: string;
  // The most memory (MiB, a whole number) and CPU (cores, fractions allowed)
  // the app may use. Required, with no default: a hidden one makes an app slow
  // and does not say why.
  memoryMb: number;
  cpus: number;
  description?: string;
}

// POST /api/app/message - the app-SELF surface. There is no app field: the token
// says which app is speaking. targetAgentId names any agent the app's live
// owner agent could message; without it the message goes to the configured
// target.
export interface AppMessageReq {
  text: string;
  targetAgentId?: string;
}

// PATCH /api/apps/:name. Any subset of the mutable fields; an absent key
// is a field left alone. `name` and `port` are deliberately NOT here: they are
// the app's address, so a typo in either is fixed by deleting and registering
// again rather than quietly rewritten under whoever already bookmarked it.
//
// The verb exists for the opposite case. A mistyped COMMAND used to be curable
// only by deleting the app, which costs it its data directory and its port - a
// steep price for a missing `run`.
//
// `description` is three-way on purpose: absent leaves it alone, a string sets
// it, and `null` removes it. An empty string is NOT the same as absence - it
// persists as a present, empty value and reads back that way - so without null
// there would be no way to undo a description at all.
export interface AppUpdateReq {
  command?: string;
  cwd?: string;
  memoryMb?: number;
  cpus?: number;
  description?: string | null;
  messageTargetAgentId?: string;
  createdByAgentId?: string;
}

// POST /api/apps/:name/publish. `createdAt` is the app the member saw: a name
// deleted and registered again since is another app (409 app_changed).
export interface AppPublishReq {
  createdAt: number;
}

// The `error.code` values the app routes answer with, as a closed union so the
// registry (which raises them) and the handler (which maps them to statuses)
// cannot drift.
export type AppErrorCode =
  | "invalid_name"
  | "reserved_name"
  | "invalid_command"
  | "invalid_cwd"
  | "invalid_description"
  // memoryMb or cpus is missing, not a valid value, or more than the server has.
  | "invalid_resources"
  | "name_taken"
  // The requested name is an ORIGIN some other app already held. Not
  // `name_taken`: no live app has the name, and no app ever will - the label
  // ledger keeps a retired origin spoken for forever, so the address cannot be
  // handed to unrelated code. Permanent, which is why it is not `name_taken`'s
  // "come back after a delete".
  | "origin_retired"
  | "app_limit_reached"
  // The app's owner is a member whose permission pack has no apps write: the
  // app does not run.
  | "owner_pack_no_apps"
  // The app's owner has no member record (a member removed before their apps
  // passed to the heir): the app does not run.
  | "owner_gone"
  // The app's folder is inside the office state: the app does not run.
  | "folder_not_allowed"
  | "no_port_available"
  // The three server-side failures. Where one of these is the error CODE, the
  // request genuinely failed - none of them is ever dressed up as a success.
  | "registry_corrupt"
  | "persist_failed"
  // The machine refused: systemd could not install, load or control the app's
  // unit. Distinct from the registry failures because the registry is fine -
  // the record exists and the name is spoken for - and the caller's next move
  // is different.
  //
  // One deliberate asymmetry: this code is NOT used when registration commits
  // and the supervisor then fails. That answers 201, because the app really was
  // created, and the same diagnosis rides on the success body as `startError`.
  // The code is for the control routes and delete, where nothing was created
  // and a failure is simply a failure.
  | "supervisor_failed"
  // The app moves into or out of its sandbox (server/app-isolation.ts). HTTP
  // 409: try again in a minute.
  | "app_changing"
  // The app is part of a move to another OS user: the agent that made it
  // moves, or the OS user of its owner is switched on or off
  // (server/agent-host-work.ts). HTTP 409: try again when the move has ended.
  | "move_in_progress"
  // The refusals of publish and unpublish (server/app-public.ts), all HTTP
  // 409. The name is now another app; the office has no address that anyone
  // can open; the app does not run; the sandbox refused the app, or the app
  // could not leave it; a member made the app private while it was made public.
  | "app_changed"
  | "no_public_address"
  | "app_not_running"
  | "sandbox_failed"
  | "stays_private"
  | "made_private"
  // This host cannot run apps at all (no systemd: macOS). HTTP 501, and every
  // route that would change or run an app answers it before any side effect.
  | "apps_not_supported"
  // The app's owner has their own OS user (member-os-user-design.md), and it
  // is not ready: their runner is not connected or does not answer. HTTP 409.
  | "member_os_user";
