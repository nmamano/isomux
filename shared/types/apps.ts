// Apps: the registry's records and what a member sees of them.
// Imported through shared/types.ts.

// An app is a web app an agent built and handed to isomux to run. Like a
// cronjob it is a thing isomux runs that is NOT an agent; unlike a cronjob it
// outlives the agent that made it, because it belongs to the USER (design doc
// section 3). See internal-docs/agent-apps-design.md.
//
// There is no separate id: the NAME is the key. A name is bound to one app for
// that app's whole life and there is no verb that changes it, so a second
// identifier would be dead weight and one more thing to disagree with itself.
// Everything derived from a name (the data directory, and the unit name once a
// supervisor exists) therefore has a stable value for as long as the app lives.
// Deleting an app frees the name for the next one.
export interface AppRecord {
  // Hostname label, unique across LIVE apps. Lowercase [a-z0-9-], never
  // starting or ending with a hyphen, at most 63 chars (one DNS label), so it
  // can become a hostname later without changing.
  name: string;
  // The lineage's stable hostname label and its historical label generation.
  // New lineages use the bare name at generation 1. Existing generated labels
  // remain unchanged across upgrades and later reuse, so a rollback cannot
  // move a wanted URL.
  hostLabel: string;
  hostGen: number;
  // Allocated by isomux at registration and fixed for the app's whole life:
  // moving a live app's port would break every bookmark pointing at it. A
  // deleted app's port returns to the pool.
  port: number;
  // Start command and working directory, stored verbatim / resolved. Whether
  // the command actually runs is the supervisor's problem, not the registry's.
  command: string;
  cwd: string; // absolute, verified to exist at registration
  description?: string;
  // The most memory (MiB) and CPU (cores) the app may use, as its agent stated
  // them. Absent on an app registered before apps stated them: no CPU limit,
  // and a memory limit that follows the server's size (server/app-resources.ts).
  memoryMb?: number;
  cpus?: number;
  // Absolute path isomux created and handed over, so app state lands somewhere
  // known (and inside the backup set) instead of wherever the agent felt like
  // writing. Derived from the name, and always empty at registration: deleting
  // an app keeps its data by setting the directory aside, so a later app of the
  // same name never inherits it.
  dataDir: string;
  // OWNER: the user the app belongs to - for an agent caller, its manager. The
  // app survives the agent, so ownership can never be the agent.
  userId: string | null;
  username: string | null; // display snapshot of the owner (can go stale)
  // The assigned creator; PATCH can move the app to another live agent. Its
  // room grants visibility. Older records also use this id as the message
  // target when messageTargetAgentId is absent.
  createdBy: string;
  createdByAgentId?: string;
  // Where POST /api/app/message delivers. Older records omit this and fall
  // back to createdByAgentId, so the first deployment needs no migration.
  messageTargetAgentId?: string;
  createdAt: number;
  // When the app's thumbnail was last uploaded. Absent means no thumbnail. The
  // image itself lives beside the registry, and GET /api/apps/:name/thumbnail
  // serves it; the time doubles as the cache key in that URL.
  thumbnailUpdatedAt?: number;
  // Set by a member to move a stopped app out of the way. Starting the app
  // clears it.
  archived?: boolean;
  // Whether a member or agent last asked the app to run: registration,
  // start and restart set it, stop and archive clear it, and the unit is
  // enabled or disabled with it (server/office-apps.ts). A boot that finds
  // no unit for the app (a restore onto a new box) starts it when it is
  // true (server/app-run-intent.ts). Absent on a record from before it
  // existed, until the boot seeds it. Not on the wire.
  shouldRun?: boolean;
  // Present while a move to another OS user has the app down, or tried to:
  // whether it ran before (server/member-app-move.ts). The arrival on a host
  // removes it, and so does a person's start, stop or archive, which is newer.
  // A stop that the app's host did not take leaves false: nothing starts the
  // app, and its old process, if one still runs, ends when the host is back.
  // What stays is put back at a boot, when the runner connects or is back, or
  // at the end of the next move (putBackMovedApps in
  // server/app-run-intent.ts). Not on the wire.
  ranBeforeMove?: boolean;
  // The app runs in a sandbox, away from the office's files, sign-ins and
  // agents, and has no app token (server/app-isolation.ts). Any stored value
  // but absent and false counts as true. Not on the wire.
  isolated?: boolean;
  // Anyone may open the app without signing in (server/app-public.ts). Only a
  // stored true counts, and only while the app's sandbox is proved. On the
  // wire it is true or absent.
  public?: boolean;
}

// What an app is doing. The registry persists NO state field: a stored
// "running" is a lie the moment the box reboots, so state is DERIVED at read
// time, by asking systemd.
//
// `unknown` is not a synonym for `stopped`, and the difference is the point of
// having it: `stopped` means systemd is holding the app still on purpose, while
// `unknown` means there is no unit at all, or systemd could not be asked. One
// of those is a state somebody chose and the other is a fault.
export type AppState =
  "running" | "starting" | "stopped" | "failed" | "unknown";

// The app reached its memory limit. `stopped`: its last stop was for that.
// Otherwise it runs, and has waited `stalledSeconds` for memory since it
// started: at its limit an app often gets very slow and is not stopped.
export type AppMemoryLimitHit =
  | { limitMb: number; stopped: true }
  | { limitMb: number; stopped: false; stalledSeconds: number };

// An app as it goes over the wire: the record plus what only the supervisor
// knows. Its canonical home is here rather than contract-shapes.ts because
// ServerMessage carries it (app_upserted), and contract-shapes.ts imports from
// shared/types.ts - the same reason UserPublicWire is in shared/types/users.ts.
export interface AppWire extends AppRecord {
  state: AppState;
  // AUTOMATIC restarts since the app was last activated (systemd's NRestarts).
  // A number climbing on its own is the signal that an app is crash-looping
  // rather than serving. It resets when the app is stopped and started again,
  // which is the honest scope rather than a lifetime total: an explicit restart
  // is a new activation, and counting across one would report a fixed app as
  // still broken.
  restartCount: number;
  // Why the last install or start attempt failed, when one did, and for a
  // failed app, the process outside the app that holds its port (read at each
  // request). Absent means no attempt has failed since isomux started and no
  // such process was found.
  //
  // It exists because registering an app answers 201 even when the app does not
  // come up - the registration really did happen, and a 500 would invite a
  // retry that can only ever be told the name is taken. That leaves `state` as
  // the only signal, and `state` cannot say WHY. An agent has no access to the
  // server log, and a failure to install the unit at all happens before there
  // is anything in journald to read, so without this the reason is invisible
  // to the API's main consumer.
  //
  // In memory only, so it does not survive an isomux restart. That is the
  // honest scope: it describes an attempt this process made, and after a
  // restart `state` still tells the truth while the next attempt regenerates
  // the reason.
  startError?: string;
  // Absent: no sign that the app reached its memory limit.
  memoryLimitHit?: AppMemoryLimitHit;
  // The app runs in its sandbox. With no `public`: a private app that could
  // not leave it, and unpublish tries again.
  sandboxed?: true;
  // The app's owner has their own OS user and is not an office owner, so the
  // app cannot be public. Derived at read time, never stored.
  staysPrivate?: true;
  // Only in the list and the events that an office owner gets, and only when the
  // app's owner has their own OS user: what a stranger who breaks out of the
  // sandbox reaches.
  osUser?: AppOsUserReach;
  // The app's address for members: an office path that shows the app with its
  // shared chat. Absent without an app domain or for reserved names.
  shortUrl?: string;
  // The app's direct address, on its own host, when the office has app
  // hostnames at all. Derived from the office's public origin and the app's
  // issued LABEL (never its name, which is reusable), and never stored -
  // present exactly when a URL exists, absent otherwise, the same rule the
  // app's own ISOMUX_APP_URL follows.
  url?: string;
  // When the office last asked open app widgets to reload the app (the reload
  // route, or a verb that ran a new process). In memory: null after an office
  // restart, so a restart reloads nothing. Absent: no request since then.
  reloadRequestedAt?: number;
}

// The launch-only projection returned to a room-derived viewer who may open
// an app but may not manage it. Process arguments and filesystem paths stay on
// AppWire, which is returned only to the app owner and office owners.
export interface AppViewerWire {
  name: string;
  port: number;
  description?: string;
  userId: string | null;
  username: string | null;
  createdByAgentId: string;
  createdAt: number;
  state: AppState;
  restartCount: number;
  // See AppWire: shortUrl is the address for members, url the direct one.
  shortUrl?: string;
  url?: string;
  thumbnailUpdatedAt?: number;
  archived?: boolean;
  public?: true;
  reloadRequestedAt?: number;
  canManage: false;
}

export type AppListWire = (AppWire & { canManage?: true }) | AppViewerWire;

// own: the files and sign-ins of the owner's OS user. shared: also those of the
// other members who run as it. root: the whole server.
export type AppOsUserReach = "own" | "shared" | "root";
