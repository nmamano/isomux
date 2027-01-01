// Apps resource handlers - the agent-facing app registry (opIds
// apps.{list,get,register,update,delete,logs,start,stop,restart,archive,
// unarchive,setThumbnail,getThumbnail}) plus the one
// route the APP itself calls (apps.sendMessage). See
// internal-docs/agent-apps-design.md.
//
// The verb is REGISTER, not create: the agent already built the app: isomux is
// being handed something that exists, and answers with the port it allocated
// and the data directory it created.
//
// TWO COLLABORATORS, AND THE ORDER BETWEEN THEM IS THE INTERESTING PART. The
// registry owns the name, the port and the record; the supervisor owns the unit
// that runs it. Registration goes registry-then-supervisor and deletion goes
// supervisor-then-registry, and neither order is arbitrary:
//
//   - REGISTER commits to the registry FIRST, and a failed install does NOT
//     undo it. An app whose unit did not install is a registered app that
//     start/ update can still fix, while undoing the record would also throw
//     away its data directory and its token - so 201 plus `startError` is the
//     truthful answer, and a 500 would invite a retry of something that already
//     happened.
//   - DELETE tears the unit down FIRST because removing the record is the point
//     of no return in the other direction: it frees the name and the port, and
//     doing that while the process is still alive leaves it holding a port
//     under a name the registry has forgotten - which nothing in isomux can
//     clean up afterwards, and which the next registration could be handed.
//
// [ownership] userId/username/createdBy come from the TOKEN identity, never the
// body - the app belongs to the registering agent's MANAGER, so that it
// survives the agent (design doc section 3). A body-supplied owner would let
// any caller register an app onto someone else.
//
// [addressing] The path parameter is a NAME, not an id. A name is unique across
// LIVE apps and never changes while one exists, so it is already the key. The
// name reaches the filesystem (the data directory now, a unit name later), so
// it is validated at registration and a lookup is an exact match against the
// registry: an unregistered `../x` matches nothing and 404s like any other
// unknown name.
//
// LEAF over the executor + shared types + the registry's error type. No
// manager/auth imports - only the injected AppsDeps surface.

import { isolationChanging } from "../../app-isolation.ts";
import {
  shownRecord,
  type AppPublic,
  type SetPublicResult,
} from "../../app-public.ts";
import type { VisibilityMemo } from "../../policy/visibility.ts";
import {
  authorizeAtWrite,
  bytes,
  created,
  decisionRefusal,
  fail,
  type HandlerErrorStatus,
  type HandlerResult,
  limitsRefusalMessage,
  noContent,
  ok,
  routeLimitsOf,
  type RouteHandler,
} from "../executor.ts";
import { API_ROUTES } from "../table.ts";
import { agentWriteRefusal } from "../../identity/agent-fit.ts";
import type { GuardDeps } from "../../identity/guards.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
} from "../../policy/core.ts";
import { routeRequest } from "../../policy/facts.ts";
import type { AgentHost } from "../../agent-host.ts";
import { AppRegistryError } from "../../app-registry.ts";
import { FOLDER_NOT_ALLOWED } from "../../../shared/agent-access.ts";
import {
  FolderRulesFailedError,
  isFolderFailure,
  type FolderAnswer,
} from "../../policy/folders.ts";
import {
  APP_LOG_LINES_DEFAULT,
  AppSupervisorError,
  UNKNOWN_RUNTIME,
  type AppRuntime,
  isRunRefusal,
} from "../../app-supervisor.ts";
import {
  APP_MESSAGE_MAX_CHARS,
  type AppMessageLimiter,
} from "../../app-message-limits.ts";
import {
  actsForAgent,
  reachAgentId,
  type Identity,
} from "../../identity/index.ts";
import { noteAuditTarget } from "../../audit-context.ts";
import {
  agentHostChanging,
  APP_MOVING,
  appMoving,
} from "../../agent-host-work.ts";
import { scrubText } from "../../secret-proxy/scrub.ts";
import { appReloadRequestedAt, requestAppReload } from "../../app-revision.ts";
import type { AppRecord } from "../../../shared/types.ts";
import { checkAppResources, type AppResources } from "../../app-resources.ts";
import {
  MAX_APP_THUMBNAIL_BYTES,
  readCappedBody,
  sniffAppThumbnailType,
  type AppThumbnailStore,
} from "../../app-thumbnails.ts";
import type {
  AffordanceReadFileReq,
  AppErrorCode,
  AppPublishReq,
  AppListWire,
  AppLogsRes,
  AppRegisterReq,
  AppWire,
} from "../../../shared/contract-shapes.ts";
import { thumbnailPathAllowed } from "../../policy/calls.ts";

// App log lines with every vault value removed (task c7007f8b): an app that
// prints a secret it reads must not put the value into an agent's context.
const scrubLines = (lines: string[], patterns: readonly string[]): string[] =>
  patterns.length === 0
    ? lines
    : lines.map((line) => scrubText(line, patterns));

// The app-to-agent send outcome. messageId is optional for the same reason it
// is on the inter-agent send: the manager's dedupe branch acks an EARLIER send
// whose id this call never learned. Unreachable here (no clientMessageId is
// ever passed), but the shape follows the manager rather than the call site.
type AppSendResult =
  | { ok: true; messageId?: string; queued?: boolean }
  | {
      ok: false;
      status: HandlerErrorStatus;
      code: string;
      message: string;
      // Machine-readable extras for the error body (usage_cap: retryAtMs).
      detail?: Record<string, unknown>;
    };

type CwdCheck = { ok: true; resolved: string } | { ok: false; error: string };

// Why the host of `userId`'s apps cannot take a new one now: their own OS
// user is not ready (member_os_user) or cannot run apps
// (apps_not_supported).
export type AppOwnerRefusal = {
  code: "member_os_user" | "apps_not_supported";
  message: string;
} | null;

export interface AppsDeps {
  // Why this host cannot run apps, or null when it can (server/app-hosting.ts).
  appHostingUnsupportedReason(): string | null;
  list(): AppRecord[];
  get(name: string): AppRecord | null;
  register(input: {
    name: string;
    command: string;
    cwd: string;
    memoryMb: number;
    cpus: number;
    description?: string;
    userId: string | null;
    username: string | null;
    createdBy: string;
    createdByAgentId?: string;
  }): AppRecord;
  // Get the new app's certificate before the register route answers, so the
  // first member who opens it does not wait for one (server/app-cert-warm.ts).
  // Absent on an office without app hostnames. Awaited after the announce; a
  // throw is logged and the answer stays 201.
  warmCertificate?(record: AppRecord): Promise<void>;
  remove(name: string): AppRecord | null;
  // Apply a patch to a registered app. Returns the updated record, or null when
  // the app is gone.
  update(
    name: string,
    patch: {
      command?: string;
      cwd?: string;
      memoryMb?: number;
      cpus?: number;
      description?: string | null;
      messageTargetAgentId?: string;
      creator?: { id: string; name: string };
      thumbnailUpdatedAt?: number;
      archived?: boolean;
      shouldRun?: boolean;
      ranBeforeMove?: boolean;
    },
  ): AppRecord | null;
  // The server-held identity of one registration of a name
  // (appRegistrationGeneration). A name deleted and registered again gets a
  // new one.
  registrationGeneration(app: AppRecord): number;
  // What this server has, for the check of the stated limits.
  serverResources(): AppResources;
  thumbnails: AppThumbnailStore;
  // The JSON form of the thumbnail upload. resolveAgentPath is the path check
  // of the read-file affordance (resolveEditorPath against the agent's cwd),
  // null when it refuses, with the host of the agent's manager;
  // readThumbnailFile reads as that host (readCappedFile for the office).
  resolveAgentPath(
    agentId: string,
    rawPath: string,
  ): { path: string; host: AgentHost } | null;
  readThumbnailFile(
    resolved: { path: string; host: AgentHost },
    max: number,
  ): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }>;
  now(): number;
  // Resolve a proposed message target against the APP OWNER's access, not the
  // caller's. An office owner managing somebody else's app must not widen what
  // that app token can reach. A room-limited API token caller must reach the
  // agent's room too.
  resolveMessageTarget(
    ownerUserId: string | null,
    agentId: string,
    identity: Identity,
  ): "ok" | "invalid_id" | "unavailable";
  // Whether this live agent is privileged now. False for an unknown agent.
  isPrivilegedAgent(agentId: string): boolean;
  // The live guard deps, for the rule of a chosen message target.
  guardDeps(): GuardDeps;
  // Both the caller and the app owner must reach this live agent.
  resolveCreator(
    identity: Identity,
    ownerUserId: string | null,
    agentId: string,
  ):
    | { id: string; name: string; userId: string | null }
    | "invalid_id"
    | "unavailable";
  // Token-derived attribution, shared with the task board: createdBy is the
  // caller's display identity (agent name, or the human's name), username the
  // token's owning user.
  attributionFor(identity: Identity): {
    createdBy: string;
    username: string | undefined;
  };
  // Resolve + verify a working directory (the same check the spawn path runs)
  // on the host of the app's owner. Returns the resolved absolute path, or an
  // error string.
  validateCwd(
    cwd: string,
    ownerUserId: string | null,
  ): CwdCheck | Promise<CwdCheck>;
  // Why an app of `ownerUserId` may not work in this resolved folder (it
  // overlaps the folder of an agent below Standard), or null; a policy core
  // failure is a 500.
  folderRefusal?(
    cwd: string,
    ownerUserId: string | null,
  ): FolderAnswer | Promise<FolderAnswer>;
  // Why an isolated app could not run with this record, or null (also for a
  // plain app).
  isolationRefusal?(app: AppRecord): string | null;
  // The switch of public apps (server/app-public.ts).
  publicApps?: Pick<AppPublic, "publish" | "unpublish">;
  // Asked at register, before any write (app-supervisor-router.ts).
  ownerAppsRefusal?(ownerUserId: string | null): AppOwnerRefusal;
  // memo: the answers of one list (server/policy/visibility.ts).
  projectForList(
    identity: Identity,
    record: AppRecord,
    ownerWire: AppWire,
    memo?: VisibilityMemo,
  ): AppListWire | null;
  // The app's public address, or null when this office has no app hostnames.
  // Derived on every read from the boot-frozen domain and the app's label -
  // the same value its unit injects as ISOMUX_APP_URL.
  publicUrl(app: AppRecord): string | null;
  shortUrl(app: AppRecord): string | null;
  canAccess(app: AppRecord, userId: string, identity: Identity): boolean;

  // Tell every socket that may see this app about it. Called with the SAME wire
  // object the response carries, so what the caller is told and what the office
  // is told cannot drift. Only ever called for an outcome that COMMITTED: a
  // validation refusal, a 404, or a verb that threw announces nothing, because
  // nothing changed. A register or update whose supervisor step failed DOES
  // announce - the record really did change, and the fresh runtime in the wire
  // is the truthful result of it.
  //
  // Never called anywhere its throw could change the response: see announced().
  announce(wire: AppWire, before?: AppRecord): void;
  // Tell the same audience the app is gone. The full record preserves the
  // creator facts after the registry removes it.
  announceRemoved(app: AppRecord): void;

  // Provision the app's token: mint it, persist its hash, and write the
  // plaintext into the environment file its unit reads. Returns whether the app
  // ended up with one. NEVER throws - an app that could not be given a token is
  // an app that runs without one, not a failed registration.
  //
  // The two halves are a PAIR: the hash is worthless without the plaintext (an
  // app that can never authenticate and cannot be repaired), so a failure to
  // write the file revokes the hash again rather than leaving one behind.
  provisionToken(app: AppRecord): boolean;
  // Write the app's secrets file (its proxy secret and the vault secrets it
  // holds) before the install, so the unit's first start reads it. Never
  // throws; the new app is not running yet, so nothing restarts.
  syncAppSecrets?(app: AppRecord): void;
  // Drop an app's token when the app is deleted. Throws if the hash could not
  // be removed, which fails the delete before the name is freed - a credential
  // outliving the thing it names is worth a retry.
  revokeToken(name: string): void;
  retireRegistration(app: AppRecord): void;
  invalidateRegistration(app: AppRecord): void;

  // Write the unit and start the app. Throws only when the unit could not be
  // INSTALLED; an app that installs and then fails to run is a state, not an
  // error (see the register handler).
  install(record: AppRecord): void;
  // Regenerate the app's unit from a changed record, preserving whether it was
  // running. Throws when the machine could not be brought in line.
  reinstall(record: AppRecord): void;
  // Stop the app and remove everything isomux generated for it. Throws if the
  // app survived, which is what keeps a failed teardown from tombstoning.
  teardown(name: string): void;
  start(name: string): void;
  stop(name: string): void;
  // After an archive: a reboot of the server does not start the app. Never
  // throws. `stop` does this by itself.
  keepOff(name: string): void;
  restart(name: string): void;
  // Runtime state for a SET of apps: one lookup for a whole list, never one per
  // app. A name the supervisor cannot speak for is simply absent.
  states(names: readonly string[]): Map<string, AppRuntime>;
  // For failed apps only: per app name, a sentence that names the process
  // outside the app that holds its port (app-port-owner.ts
  // describePortHolders). Absent: no such sentence.
  portHolders?(
    apps: readonly { name: string; port: number }[],
  ): Map<string, string>;
  // Proof, asked now, that nothing runs for the app; false when the
  // supervisor cannot tell. Archive hides an app only on this proof.
  provablyNotRunning(name: string): boolean;
  logs(name: string, lines: number): string[];
  // Every vault value as exact scrub patterns (secret-proxy/scrub.ts): no
  // log line leaves this route with one (task c7007f8b).
  secretScrubPatterns?(): readonly string[];
  // After a delete committed: the app's secret grants and its secrets file
  // go (task c7007f8b). Synchronous, as the rest of the delete, and never
  // throws.
  forgetSecrets?(record: AppRecord): void;

  // Deliver a message from `appName` to `targetAgentId`. The SENDER is built
  // server-side by the wiring, from the app name the token resolved to - so
  // nothing a caller writes can appear as the sender, and no app can speak as
  // another app, an agent, or a member. Never steers: an app must not be able to
  // interrupt a turn in progress.
  sendAsApp(
    appName: string,
    targetAgentId: string,
    text: string,
  ): AppSendResult | Promise<AppSendResult>;
  // Rate limits (server/app-message-limits.ts). Two calls rather than one
  // because the two limits are spent at different moments - see the module
  // header and the handler.
  limiter: AppMessageLimiter;
}

function withReloadRequest(name: string): { reloadRequestedAt?: number } {
  const at = appReloadRequestedAt(name);
  return at === null ? {} : { reloadRequestedAt: at };
}

// The runtime of each app as the wire shows it: the supervisor's, and for a
// failed app whose port a process outside it holds, a sentence that names
// that process, added to startError (app-port-owner.ts). A failed unit has no
// process left, so only failed apps are asked about, all in one lookup. Every
// reply that carries an app's state reads it here. The audience push
// (office-access-policy.ts appWireForDependency) does not: the next poll of
// the Apps tab shows the sentence again.
function runtimesOf(
  deps: AppsDeps,
  records: readonly AppRecord[],
): Map<string, AppRuntime> {
  // A copy: the supervisor's map is its own.
  const runtimes = new Map(deps.states(records.map((r) => r.name)));
  const failed = records.filter(
    (r) => runtimes.get(r.name)?.state === "failed",
  );
  if (failed.length === 0 || !deps.portHolders) return runtimes;
  let holders: Map<string, string>;
  try {
    holders = deps.portHolders(
      failed.map((r) => ({ name: r.name, port: r.port })),
    );
  } catch (err) {
    // A side note to the state: its failure never fails the request.
    console.error("[apps] the holder of a failed app's port is unknown:", err);
    return runtimes;
  }
  for (const [name, holder] of holders) {
    const runtime = runtimes.get(name);
    if (!runtime || runtime.state !== "failed") continue;
    runtimes.set(name, {
      ...runtime,
      startError: runtime.startError
        ? `${runtime.startError}; ${holder}`
        : holder,
    });
  }
  return runtimes;
}

const runtimeOf = (deps: AppsDeps, record: AppRecord): AppRuntime | undefined =>
  runtimesOf(deps, [record]).get(record.name);

// The ONE place a record becomes wire. `state` and `restartCount` are derived
// from the supervisor at read time and never stored - a persisted "running"
// would be a lie the moment the box reboots. `url` is derived too, from the
// office's origin and the app's label.
function toWire(
  record: AppRecord,
  runtime: AppRuntime | undefined,
  url: string | null,
  shortUrl: string | null,
): AppWire {
  const { state, restartCount, startError, memoryLimitHit } =
    runtime ?? UNKNOWN_RUNTIME;
  return {
    ...shownRecord(record),
    state,
    restartCount,
    ...(startError ? { startError } : {}),
    ...(memoryLimitHit ? { memoryLimitHit } : {}),
    // `!== null`, not truthiness: the rule is present-iff-there-is-a-URL, and
    // an empty string would be a URL-shaped answer meaning "none". shortUrl
    // comes first because it is the address agents give members; an agent
    // that reads url first tends to give the direct address instead.
    ...(shortUrl !== null ? { shortUrl } : {}),
    ...(url !== null ? { url } : {}),
    ...withReloadRequest(record.name),
  };
}

// Registry refusals -> HTTP. A 400 is "your request is wrong", a 409 is "the
// world says no", a 500 is "we failed". Kept as one exhaustive table so a new
// code cannot quietly default to 500.
const STATUS_BY_CODE: Record<AppErrorCode, HandlerErrorStatus> = {
  invalid_name: 400,
  reserved_name: 400,
  invalid_command: 400,
  invalid_cwd: 400,
  invalid_description: 400,
  invalid_resources: 400,
  name_taken: 409,
  origin_retired: 409,
  app_limit_reached: 409,
  owner_pack_no_apps: 403,
  owner_gone: 409,
  folder_not_allowed: 422,
  no_port_available: 409,
  registry_corrupt: 500,
  persist_failed: 500,
  app_changing: 409,
  move_in_progress: 409,
  app_changed: 409,
  no_public_address: 409,
  app_not_running: 409,
  sandbox_failed: 409,
  stays_private: 409,
  made_private: 409,
  supervisor_failed: 500,
  apps_not_supported: 501,
  member_os_user: 409,
};

// Answered first by every route that would change or run an app, so a host
// that cannot run apps makes no registry write and no supervisor call.
function refuseUnsupportedHost(deps: AppsDeps) {
  const reason = deps.appHostingUnsupportedReason();
  return reason === null ? null : fail(501, "apps_not_supported", reason);
}

// While the app moves into or out of its sandbox, no request changes it: a
// second hand could start the plain unit under a record that says isolated.
function refuseChanging(name: string) {
  return isolationChanging(name)
    ? fail(
        409,
        "app_changing",
        "the app is moving into or out of its sandbox; try again in a minute",
      )
    : null;
}

// While the app is part of a move to another host, no request changes or
// starts it (server/agent-host-work.ts).
function refuseMoving(record: Parameters<typeof appMoving>[0]) {
  return appMoving(record) ? fail(409, "move_in_progress", APP_MOVING) : null;
}

// A JSON body names a file; it holds one short path, so 16 KB is generous.
const MAX_THUMBNAIL_PATH_BODY_BYTES = 16 * 1024;

type ThumbnailBytes =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; refusal: ReturnType<RouteHandler> };

// The raw form: the body is the image itself.
async function thumbnailFromBody(req: Request): Promise<ThumbnailBytes> {
  const body = await readCappedBody(req, MAX_APP_THUMBNAIL_BYTES);
  if (!body.ok) {
    return {
      ok: false,
      refusal: fail(
        413,
        "payload_too_large",
        `the image must be at most ${MAX_APP_THUMBNAIL_BYTES} bytes`,
      ),
    };
  }
  if (body.bytes.length === 0) {
    return {
      ok: false,
      refusal: fail(
        400,
        "invalid_request",
        "send the image as the request body",
      ),
    };
  }
  return { ok: true, bytes: body.bytes };
}

// The JSON form {path}. Agent-only, and every refusal up to the resolved path
// answers as POST /api/agents/:id/read-file does: a non-agent caller gets the
// guard's 403 before its body is read, an empty path the handler's 400, and a
// path the shared check refuses the manager's 400. The file is read as the
// host of the agent's manager, as in read-file: an isolated member's agent
// reads only what that member can read.
async function thumbnailFromPath(
  deps: AppsDeps,
  ctx: Parameters<RouteHandler>[0],
): Promise<ThumbnailBytes> {
  const refusal = decisionRefusal(
    thumbnailPathAllowed(ctx.identity),
    "forbidden",
  );
  if (refusal) return { ok: false, refusal };
  // thumbnailPathAllowed admits only an agent with an id.
  const agentId = ctx.identity.agentId ?? "";
  const raw = await readCappedBody(ctx.req, MAX_THUMBNAIL_PATH_BODY_BYTES);
  if (!raw.ok) {
    return {
      ok: false,
      refusal: fail(
        413,
        "payload_too_large",
        `the JSON body must be at most ${MAX_THUMBNAIL_PATH_BODY_BYTES} bytes`,
      ),
    };
  }
  let body: Partial<AffordanceReadFileReq> | null;
  try {
    body = JSON.parse(new TextDecoder().decode(raw.bytes)) as typeof body;
  } catch {
    return {
      ok: false,
      refusal: fail(400, "invalid_json", "Request body is not valid JSON"),
    };
  }
  const path = body?.path;
  if (typeof path !== "string" || path.length === 0) {
    return {
      ok: false,
      refusal: fail(400, "invalid_request", "path is required"),
    };
  }
  const resolved = deps.resolveAgentPath(agentId, path);
  if (resolved === null) {
    return {
      ok: false,
      refusal: fail(400, "read_file_failed", "missing or empty path"),
    };
  }
  // One answer for a missing, non-regular, oversize or unreadable file, with
  // no echo of the resolved path.
  const file = await deps.readThumbnailFile(resolved, MAX_APP_THUMBNAIL_BYTES);
  if (!file.ok) {
    return {
      ok: false,
      refusal: fail(
        400,
        "invalid_request",
        `path must name a readable file of at most ${MAX_APP_THUMBNAIL_BYTES} bytes`,
      ),
    };
  }
  return { ok: true, bytes: file.bytes };
}

function isJsonRequest(req: Request): boolean {
  const type = req.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

// The owner agent's own send route, looked up on use: this module loads
// while the route table may still be loading.
function sendRoute() {
  const route = API_ROUTES.find((r) => r.opId === "agents.sendMessage");
  if (!route) throw new Error("agents.sendMessage is missing from API_ROUTES");
  return route;
}

// Whether an app may message `targetAgentId`, a target it chose
// (apps.sendMessage): only with a live owner agent, and then as that agent's
// own send. Below Standard the owner's limits must hold agents write, and the
// target must fit the owner's pack rule. Null when it may.
export function appTargetRefusal(
  identity: Identity,
  targetAgentId: string,
  guardDeps: GuardDeps,
): HandlerResult | null {
  if (!actsForAgent(identity))
    return fail(
      403,
      "forbidden",
      "this app has no live owner agent, so it can message only its configured target",
    );
  if (!identity.ownerAgent) return null;
  const route = sendRoute();
  const area = decide(
    routeRequest(
      "route.call",
      routeLimitsOf(identity, route),
      route.tokenArea,
      false,
    ),
  );
  if (
    !area.allow &&
    (area.code === POLICY_FACTS_INVALID || area.code === POLICY_ENGINE_ERROR)
  )
    return fail(500, area.code);
  if (!area.allow)
    return fail(403, "forbidden", limitsRefusalMessage(identity), {
      area: "agents",
      level: "write",
    });
  const refusal = agentWriteRefusal(
    identity,
    route,
    { id: targetAgentId },
    undefined,
    guardDeps,
  );
  return refusal ? fail(refusal.status, refusal.code, refusal.message) : null;
}

export function appsHandlers(deps: AppsDeps): Record<string, RouteHandler> {
  // toWire with this office's address rule applied, so no call site can build
  // a wire object for one app carrying another's URL - or forget the field.
  const wireOf = (
    record: AppRecord,
    runtime: AppRuntime | undefined,
  ): AppWire =>
    toWire(record, runtime, deps.publicUrl(record), deps.shortUrl(record));

  function announceNow(record: AppRecord): AppWire {
    const wire = wireOf(record, runtimeOf(deps, record));
    announced(record.name, () => deps.announce(wire));
    return wire;
  }

  // Runs the switch of a public app and tells who sees the app how it stands,
  // also after a refusal: the move into the sandbox restarts it.
  async function switchPublic(
    name: string,
    act: (
      apps: NonNullable<AppsDeps["publicApps"]>,
    ) => Promise<SetPublicResult>,
  ): Promise<HandlerResult> {
    if (!deps.publicApps)
      return fail(501, "apps_not_supported", "this office has no public apps");
    try {
      const result = await act(deps.publicApps);
      if (result.ok) return ok(announceNow(result.app));
      const now = deps.get(name);
      if (now) announceNow(now);
      return result.code === null
        ? fail(404, "not_found")
        : fail(STATUS_BY_CODE[result.code], result.code, result.error);
    } catch (err) {
      return renderRegistryError(err);
    }
  }

  // Every handler wraps its registry access, so a corrupt registry answers with
  // its own code on a READ as well as a write - a list that silently returned
  // [] would read as "you have no apps".
  return {
    "apps.list": (ctx) => {
      try {
        const all = deps.list();
        const visible = all;
        // ONE state lookup for the whole list. A per-app lookup would be a
        // subprocess per app per render, and the Apps tab polls.
        const runtimes = runtimesOf(deps, visible);
        const memo: VisibilityMemo = new Map();
        return ok(
          visible.flatMap((a) => {
            const ownerWire = wireOf(a, runtimes.get(a.name));
            const projected = deps.projectForList(
              ctx.identity,
              a,
              ownerWire,
              memo,
            );
            return projected ? [projected] : [];
          }),
        );
      } catch (err) {
        return renderRegistryError(err);
      }
    },

    // The owner-or-office-owner guard has already run on :name, so reaching
    // here means the caller may see this app - a miss is a genuine unknown.
    "apps.get": (ctx) => {
      try {
        const record = deps.get(ctx.params.name);
        if (!record) return fail(404, "not_found");
        return ok(wireOf(record, runtimeOf(deps, record)));
      } catch (err) {
        return renderRegistryError(err);
      }
    },
    // Served to anyone who can see the app, like the list. The file is
    // read synchronously from the record just checked, and its path names the
    // registration, so no await can let a re-registered name's picture answer
    // for the app that was authorized.
    "apps.getThumbnail": (ctx) => {
      try {
        const app = deps.get(ctx.params.name);
        const userId = ctx.identity.userId;
        if (!app || !userId || !deps.canAccess(app, userId, ctx.identity)) {
          return fail(404, "not_found");
        }
        const version = app.thumbnailUpdatedAt;
        if (version === undefined) return fail(404, "not_found");
        const image = deps.thumbnails.read(
          app.name,
          deps.registrationGeneration(app),
          version,
        );
        const type = image ? sniffAppThumbnailType(image) : null;
        if (!image || !type) return fail(404, "not_found");
        // Only the current version may be cached for good: a stale ?v= (or
        // none) must revalidate, or a browser keeps the old picture.
        const current = ctx.query.get("v") === String(version);
        return bytes(new Uint8Array(image), type, {
          "Cache-Control": current
            ? "private, max-age=31536000, immutable"
            : "private, no-cache",
          "X-Content-Type-Options": "nosniff",
        });
      } catch (err) {
        return renderRegistryError(err);
      }
    },

    // Two body forms, told apart by Content-Type: application/json carries
    // {path} (thumbnailFromPath), anything else is the image itself. Read
    // here, after authorization, with a cap; the bytes decide the type and
    // Content-Type is never consulted for that.
    "apps.setThumbnail": async (ctx) => {
      const refused = refuseUnsupportedHost(deps);
      if (refused) return refused;
      try {
        const before = deps.get(ctx.params.name);
        if (!before) return fail(404, "not_found");
        const gen = deps.registrationGeneration(before);

        const body = isJsonRequest(ctx.req)
          ? await thumbnailFromPath(deps, ctx)
          : await thumbnailFromBody(ctx.req);
        if (!body.ok) return body.refusal;
        if (!sniffAppThumbnailType(body.bytes)) {
          return fail(
            415,
            "unsupported_image",
            "the image must be a PNG, JPEG or WebP file",
          );
        }

        // NO AWAIT FROM HERE TO THE RESPONSE. The body read above let other
        // requests run: the app may have been deleted, or deleted and
        // registered again by someone else. The upload belongs to the
        // registration that was authorized, so a different generation is the
        // same answer as no app.
        const current = deps.get(ctx.params.name);
        if (!current || deps.registrationGeneration(current) !== gen) {
          return fail(404, "not_found");
        }
        const previous = current.thumbnailUpdatedAt;
        // Strictly newer than the version it replaces, even under a clock that
        // stands still or steps back: a reused version would put new bytes
        // behind a URL a browser has cached for good.
        const version = Math.max(deps.now(), (previous ?? 0) + 1);
        deps.thumbnails.write(current.name, gen, version, body.bytes);
        let after: AppRecord | null;
        try {
          after = deps.update(current.name, { thumbnailUpdatedAt: version });
        } catch (err) {
          // The record still names the previous file, which was never
          // touched, so the old URL keeps its bytes.
          deps.thumbnails.remove(current.name, gen, version);
          throw err;
        }
        if (!after) {
          deps.thumbnails.remove(current.name, gen, version);
          return fail(404, "not_found");
        }
        if (previous !== undefined) {
          deps.thumbnails.remove(current.name, gen, previous);
        }
        const wire = wireOf(after, runtimeOf(deps, after));
        announced(after.name, () => deps.announce(wire));
        return ok(wire);
      } catch (err) {
        return renderRegistryError(err);
      }
    },

    "apps.register": async (ctx) => {
      const refused = refuseUnsupportedHost(deps);
      if (refused) return refused;
      const owner = deps.ownerAppsRefusal?.(ctx.identity.userId) ?? null;
      if (owner)
        return fail(STATUS_BY_CODE[owner.code], owner.code, owner.message);
      const maker: { createdByAgentId?: string } =
        ctx.identity.scope === "agent" && ctx.identity.agentId
          ? { createdByAgentId: ctx.identity.agentId }
          : {};
      const moving = refuseMoving({ ...maker, userId: ctx.identity.userId });
      if (moving) return moving;
      const body = (ctx.body ?? {}) as Partial<AppRegisterReq>;
      if (typeof body.name !== "string") {
        return fail(400, "invalid_name", "name is required");
      }
      if (typeof body.command !== "string") {
        return fail(400, "invalid_command", "command is required");
      }
      if (typeof body.cwd !== "string" || body.cwd.trim() === "") {
        return fail(400, "invalid_cwd", "cwd is required");
      }
      if (
        body.description !== undefined &&
        typeof body.description !== "string"
      ) {
        return fail(400, "invalid_description", "description must be a string");
      }
      const resourcesErr = checkAppResources(body, deps.serverResources(), {
        required: true,
      });
      if (resourcesErr) return fail(400, "invalid_resources", resourcesErr);
      // Resolved here rather than in the registry so `~/` expands the same way
      // it does for an agent's own cwd, and so the stored path is absolute.
      const cwd = await deps.validateCwd(body.cwd, ctx.identity.userId);
      if (!cwd.ok) return fail(400, "invalid_cwd", cwd.error);
      const folderErr = await deps.folderRefusal?.(
        cwd.resolved,
        ctx.identity.userId,
      );
      if (isFolderFailure(folderErr)) return fail(500, folderErr.failure);
      if (folderErr) return fail(422, FOLDER_NOT_ALLOWED, folderErr);

      // Again after the awaits above. An agent's move can also have ended by
      // now, and then its app is not this request's owner's.
      const movingNow = refuseMoving({
        ...maker,
        userId: ctx.identity.userId,
      });
      if (movingNow) return movingNow;
      const again = ctx.authorizeAgain?.();
      if (again && "refusal" in again) return again.refusal;
      if (again && again.identity.userId !== ctx.identity.userId)
        return fail(409, "move_in_progress", APP_MOVING);
      const { createdBy, username } = deps.attributionFor(ctx.identity);
      try {
        const record = deps.register({
          name: body.name,
          command: body.command,
          cwd: cwd.resolved,
          memoryMb: body.memoryMb as number,
          cpus: body.cpus as number,
          description: body.description,
          userId: ctx.identity.userId,
          username: username ?? null,
          createdBy,
          ...maker,
        });
        // The token BEFORE the install, so the unit's first start already has
        // it: a process's environment is fixed at exec, so an app started
        // before its token file exists would run tokenless until something
        // restarted it. Never throws (see AppsDeps.provisionToken) - an app
        // without a token is a working app with one capability missing, and
        // failing the registration over it would be the wrong trade.
        deps.provisionToken(record);
        // The secrets file too, for the same reason: it holds the app's
        // proxy secret. Never throws.
        deps.syncAppSecrets?.(record);
        // THE RECORD IS COMMITTED, SO THE ANSWER IS 201 - whatever the
        // supervisor then does. A 500 here would describe a resource that
        // really was created, and the natural response to a 500 is a retry,
        // which can only ever be told the name is taken. So a failure to
        // install or start is reported through `state` and `startError`, not
        // through the status code.
        try {
          deps.install(record);
        } catch (err) {
          // EVERY error, not just AppSupervisorError. The supervisor converts
          // its own failures, but making the 201 depend on that conversion
          // would mean one unconverted throw - a raw fs error, a bug - turns a
          // committed registration back into a 500. Past this line the app
          // exists, so nothing that happens can make the answer a failure.
          // Logged as well: the wire field is in-memory, the log is durable.
          console.error(
            `[apps] "${record.name}" registered but not running:`,
            err,
          );
        }
        // ONE wire object: announced and returned, so the office and the caller
        // are told the same thing by construction. Built after install, so its
        // state reflects whether the app actually came up.
        const wire = wireOf(record, runtimeOf(deps, record));
        announced(record.name, () => deps.announce(wire));
        // The certificate before the answer: the caller shares the link as
        // soon as it has it. After the announce, never before: a delete or
        // update during the warm-up announces its own event, and a later
        // announce of this record would overwrite it. Same rule as the
        // install: past the commit, a failure is logged and the answer stays
        // 201.
        try {
          await deps.warmCertificate?.(record);
        } catch (err) {
          console.error(
            `[apps] "${record.name}" registered; certificate warm-up failed:`,
            err,
          );
        }
        return created(wire);
      } catch (err) {
        return renderRegistryError(err);
      }
    },

    // The verb that stops a mistyped command from costing an app its address
    // and its data. Everything about it is shaped by one fact: the registry
    // write is the commit point, and past it the update HAS happened.
    "apps.update": async (ctx) => {
      const refused = refuseUnsupportedHost(deps);
      if (refused) return refused;
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      // Inside the try from the first registry touch onward, like every other
      // handler here: a corrupt registry must answer `registry_corrupt`, not an
      // unmapped 500.
      try {
        const before = deps.get(ctx.params.name);
        if (!before) return fail(404, "not_found");
        const changing = refuseChanging(before.name) ?? refuseMoving(before);
        if (changing) return changing;

        // The immutable fields. PRESENCE is what triggers the check, not type:
        // testing `typeof body.name === "string"` first would let `{name: 7}`
        // and `{name: null}` slip past as "not a rename" and be silently
        // ignored, which is the same lie as accepting one.
        //
        // Present is then tolerated in exactly one case: the right type AND the
        // value the app already has. Reading an app and PATCHing the object
        // back with one field edited is the obvious way to use this route, and
        // that body carries the app's own name and port; rejecting it would
        // punish the natural pattern for asking for nothing. Anything else is
        // asking for something this route will never do, and answering 200
        // would leave the caller believing its app had been renamed.
        if (Object.hasOwn(body, "name") && body.name !== before.name) {
          return fail(
            400,
            "invalid_request",
            "an app's name cannot be changed: it is the address people " +
              "bookmark. To use a different name, delete the app and " +
              "register it again",
          );
        }
        if (Object.hasOwn(body, "port") && body.port !== before.port) {
          return fail(
            400,
            "invalid_request",
            "an app's port cannot be changed: Isomux allocates it at " +
              "registration and it stays with the app for its whole life",
          );
        }

        if (body.command !== undefined && typeof body.command !== "string") {
          return fail(400, "invalid_command", "command must be a string");
        }
        if (
          body.cwd !== undefined &&
          (typeof body.cwd !== "string" || body.cwd.trim() === "")
        ) {
          return fail(400, "invalid_cwd", "cwd must be a non-empty string");
        }
        if (
          body.description !== undefined &&
          body.description !== null &&
          typeof body.description !== "string"
        ) {
          return fail(
            400,
            "invalid_description",
            "description must be a string, or null to remove it",
          );
        }
        const resourcesErr = checkAppResources(body, deps.serverResources(), {
          required: false,
        });
        if (resourcesErr) return fail(400, "invalid_resources", resourcesErr);
        const memoryMb = body.memoryMb as number | undefined;
        const cpus = body.cpus as number | undefined;
        if (
          body.messageTargetAgentId !== undefined &&
          typeof body.messageTargetAgentId !== "string"
        ) {
          return fail(
            400,
            "invalid_request",
            "messageTargetAgentId must be a valid agent id",
          );
        }
        if (typeof body.messageTargetAgentId === "string") {
          const target = deps.resolveMessageTarget(
            before.userId,
            body.messageTargetAgentId,
            ctx.identity,
          );
          if (target === "invalid_id") {
            return fail(
              400,
              "invalid_request",
              "messageTargetAgentId must be a valid agent id",
            );
          }
          if (target === "unavailable") {
            return fail(
              403,
              "forbidden",
              "messageTargetAgentId must name a live agent the app owner can access",
            );
          }
        }
        let creator: { id: string; name: string } | undefined;
        if (body.createdByAgentId !== undefined) {
          if (typeof body.createdByAgentId !== "string") {
            return fail(
              400,
              "invalid_request",
              "createdByAgentId must be a valid agent id",
            );
          }
          const resolved = deps.resolveCreator(
            ctx.identity,
            before.userId,
            body.createdByAgentId,
          );
          if (resolved === "invalid_id") {
            return fail(
              400,
              "invalid_request",
              "createdByAgentId must be a valid agent id",
            );
          }
          if (resolved === "unavailable") {
            return fail(
              403,
              "forbidden",
              "createdByAgentId must name a live agent the caller and app owner can access",
            );
          }
          creator = { id: resolved.id, name: resolved.name };
        }
        // The agent that gets the app must not change its host either.
        const refuseMovingCreator = () => {
          if (!creator) return null;
          const now = deps.resolveCreator(
            ctx.identity,
            before.userId,
            creator.id,
          );
          return typeof now === "object" &&
            agentHostChanging(now.id, now.userId)
            ? fail(409, "move_in_progress", APP_MOVING)
            : null;
        };
        const movingCreator = refuseMovingCreator();
        if (movingCreator) return movingCreator;
        // Only a human sets the privileged flag, so an app must not be a way
        // around it: an agent caller that is not privileged (an app counts as
        // its owner agent) may not point an app at a privileged agent, nor
        // change the owner, command or cwd of an app whose owner is privileged.
        // The app would run that caller's choice with privileged reach. It
        // runs again on the record read after the awaits below, with the
        // flags read again: a human may change either in the gap.
        const privilegedRefusal = (record: AppRecord): HandlerResult | null => {
          const callerAgent = reachAgentId(ctx.identity);
          if (callerAgent === null || deps.isPrivilegedAgent(callerAgent)) {
            return null;
          }
          const ownerPrivileged =
            !!record.createdByAgentId &&
            deps.isPrivilegedAgent(record.createdByAgentId);
          if (
            (creator && deps.isPrivilegedAgent(creator.id)) ||
            (ownerPrivileged &&
              (body.createdByAgentId !== undefined ||
                body.command !== undefined ||
                body.cwd !== undefined))
          ) {
            return fail(
              403,
              "forbidden",
              "only a human or a privileged agent can change the owner, command or cwd of a privileged agent's app",
            );
          }
          return null;
        };
        const refusedBefore = privilegedRefusal(before);
        if (refusedBefore) return refusedBefore;
        // An empty patch is a caller mistake, not a no-op: answering 200 to a
        // request that asked for nothing hides whatever built it.
        if (
          body.command === undefined &&
          body.cwd === undefined &&
          memoryMb === undefined &&
          cpus === undefined &&
          body.description === undefined &&
          body.messageTargetAgentId === undefined &&
          body.createdByAgentId === undefined
        ) {
          return fail(
            400,
            "invalid_request",
            "nothing to update: send at least one of command, cwd, memoryMb, cpus, description, messageTargetAgentId, createdByAgentId",
          );
        }

        let cwd: string | undefined;
        if (body.cwd !== undefined) {
          // Same resolution as register, so `~/` means the same thing on both
          // routes and what is stored is absolute.
          const resolved = await deps.validateCwd(body.cwd, before.userId);
          if (!resolved.ok) return fail(400, "invalid_cwd", resolved.error);
          const folderErr = await deps.folderRefusal?.(
            resolved.resolved,
            before.userId,
          );
          if (isFolderFailure(folderErr)) return fail(500, folderErr.failure);
          if (folderErr) return fail(422, FOLDER_NOT_ALLOWED, folderErr);
          cwd = resolved.resolved;
        }
        // The checks above await: a write in the gap is what this update
        // changes, so the compare below reads the record again, and the
        // privileged guard runs again on it.
        const prior = cwd !== undefined ? deps.get(before.name) : before;
        if (!prior) return fail(404, "not_found");
        // The folder was checked for the owner of before.
        if (prior.userId !== before.userId)
          return fail(409, "move_in_progress", APP_MOVING);
        const refusedPrior = privilegedRefusal(prior);
        if (refusedPrior) return refusedPrior;
        const changingNow =
          refuseChanging(prior.name) ??
          refuseMoving(prior) ??
          refuseMovingCreator();
        if (changingNow) return changingNow;
        // Before the write: the record must not name a folder that the app's
        // sandbox refuses.
        if (cwd !== undefined) {
          const unsafe = deps.isolationRefusal?.({ ...prior, cwd }) ?? null;
          if (unsafe) return fail(422, FOLDER_NOT_ALLOWED, unsafe);
        }

        const after = deps.update(before.name, {
          ...(creator ? { creator } : {}),
          ...(body.command !== undefined ? { command: body.command } : {}),
          ...(cwd !== undefined ? { cwd } : {}),
          ...(memoryMb !== undefined ? { memoryMb } : {}),
          ...(cpus !== undefined ? { cpus } : {}),
          ...(body.description !== undefined
            ? { description: body.description }
            : {}),
          ...(body.messageTargetAgentId !== undefined
            ? { messageTargetAgentId: body.messageTargetAgentId }
            : {}),
        });
        // Deleted between the read and the write. Nothing was updated, so this
        // is the same answer an unknown name gets.
        if (!after) return fail(404, "not_found");

        // The machine only hears about changes it can act on. A description
        // edit - or a patch that sets a field to what it already held - leaves
        // systemd alone entirely, so editing an app's blurb never bounces a
        // running process.
        if (
          after.command !== prior.command ||
          after.cwd !== prior.cwd ||
          after.memoryMb !== prior.memoryMb ||
          after.cpus !== prior.cpus
        ) {
          try {
            deps.reinstall(after);
          } catch (err) {
            // 200 EVEN SO, and for the same reason register answers 201 when
            // the supervisor fails: the record has already changed, and a
            // status that says otherwise would describe a resource that really
            // was updated. The failure rides back on the body instead, as the
            // app's truthful state plus `startError`. Every error, not just
            // AppSupervisorError, so one unconverted throw cannot turn a
            // committed update into a 500. An app that may not run has its new
            // unit and stays stopped: no error.
            if (!isRunRefusal(err))
              console.error(
                `[apps] "${after.name}" updated but not restarted into the change:`,
                err,
              );
          }
        }
        const wire = wireOf(after, runtimeOf(deps, after));
        announced(after.name, () => deps.announce(wire, prior));
        return ok(wire);
      } catch (err) {
        return renderRegistryError(err);
      }
    },

    "apps.delete": (ctx) => {
      try {
        // Existence is checked before anything is torn down, so an unknown name
        // is a plain 404 rather than a systemd error about a unit that was
        // never there.
        const record = deps.get(ctx.params.name);
        if (!record) return fail(404, "not_found");
        const changing = refuseChanging(record.name);
        if (changing) return changing;
        // Throws if the app survived; the record below is then never removed,
        // its name and port stay spoken for, and a retried DELETE can finish
        // the job.
        deps.teardown(record.name);
        // Both are synchronous void functions. Keeping them between teardown
        // and removal without an await is the name/port reuse reservation.
        deps.retireRegistration(record);
        deps.invalidateRegistration(record);
        // Between the teardown and the removal: the app is provably not
        // running, so its token has nothing left to authenticate, and the
        // registry still holds the record that would let a retry finish the
        // job if this throws. Revoking after the record was gone would be a
        // credential whose owner nothing can look up.
        deps.revokeToken(record.name);
        if (!deps.remove(record.name)) return fail(404, "not_found");
        // The grants of this registration go with it, and its secrets file
        // before the answer. Logged, never thrown: the delete happened.
        try {
          deps.forgetSecrets?.(record);
        } catch {
          console.error(
            `[apps] the secrets of the deleted app "${record.name}" could not be removed`,
          );
        }
        // The name is free from this line on, so the message budget attached to
        // it has to go with the old app. Otherwise the next app to take the
        // name - which can belong to a different user - inherits whatever the
        // previous one had already spent, up to a full day's cap. AFTER the
        // removal committed and non-throwing, because forgetting a rate limit
        // is not worth failing a delete that already happened.
        deps.limiter.forget(record.name);
        // Same moment and same reason: the name is free, and nothing of this
        // registration may reach the next one. Bound to this registration's
        // generation, so it cannot remove a later registration's upload.
        deps.thumbnails.removeRegistration(
          record.name,
          deps.registrationGeneration(record),
        );
        // AFTER the removal committed, and from the record read before teardown:
        // the registry no longer holds an owner to project the audience from.
        announced(record.name, () => deps.announceRemoved(record));
        return noContent();
      } catch (err) {
        return renderRegistryError(err);
      }
    },

    // The recovery verbs. Without them the only cure for an app that has come
    // to rest in `failed` is DELETE, which costs it its port and its data
    // directory - a steep price for a crash loop or a source file that has
    // since been fixed.
    // (A mistyped start COMMAND is cured by apps.update instead, which
    // rewrites the unit and restarts what was running.)
    // start and restart also take the app out of the archive: a member who
    // runs an app again wants it back on the page.
    // Each also records the run intent (AppRecord.shouldRun): a restore onto
    // a new box starts the apps whose record says they should run.
    "apps.start": actionHandler(deps, (name) => deps.start(name), {
      unarchives: true,
      shouldRun: true,
    }),
    "apps.stop": actionHandler(deps, (name) => deps.stop(name), {
      shouldRun: false,
    }),
    "apps.restart": actionHandler(deps, (name) => deps.restart(name), {
      unarchives: true,
      shouldRun: true,
    }),

    // Asks every open widget of the app to reload it once it serves (task
    // d7ac4f73): the agent decides when the member sees a change.
    // No supervisor verb: the app's process is left alone.
    "apps.reload": actionHandler(deps, (name) => requestAppReload(name), {}),

    // A shared flag that moves a stopped app out of the way on the Apps page.
    // A running app cannot be archived: it would be hidden while it serves.
    // Any other app is archived only when the supervisor proves, asked now,
    // that nothing runs for it: the shown state can lag a stop in progress.
    // Asking for the state an app already has is a 200, as start is on a
    // running app.
    "apps.archive": archiveHandler(deps, true),
    "apps.unarchive": archiveHandler(deps, false),

    "apps.publish": async (ctx) => {
      const { createdAt } = (ctx.body ?? {}) as Partial<AppPublishReq>;
      if (typeof createdAt !== "number")
        return fail(400, "invalid_request", "createdAt is the app's createdAt");
      const refused = refuseUnsupportedHost(deps);
      if (refused) return refused;
      const moving = refuseMoving(deps.get(ctx.params.name) ?? {});
      if (moving) return moving;
      const atWrite = authorizeAtWrite(ctx);
      const answer = await switchPublic(ctx.params.name, (apps) =>
        apps.publish(ctx.params.name, createdAt, atWrite.stillAllowed),
      );
      return atWrite.refusal() ?? answer;
    },
    // Only a move that the app is part of refuses it: the switch starts the app
    // again out of its sandbox. No other refusal comes before the switch:
    // nothing may keep an app public.
    "apps.unpublish": (ctx) =>
      refuseMoving(deps.get(ctx.params.name) ?? {}) ??
      switchPublic(ctx.params.name, (apps) =>
        apps.unpublish(ctx.params.name, announceNow),
      ),

    // The loop closed: an app messaging its configured agent. The only route
    // an app token reaches, and the only handler here whose caller is the app
    // rather than its owner.
    //
    // The caller chooses the text and, optionally, a target. Which app is
    // speaking comes from the token and how it is labelled comes from the app's
    // registered name, so a body field for either would be a field to lie in.
    // Without targetAgentId the message goes to the configured target. A chosen
    // target needs a live owner agent (the identity's reach), and then reaches
    // what that agent's own send reaches (appTargetRefusal), with the
    // delivery's own refusals.
    "apps.sendMessage": async (ctx) => {
      const appName = ctx.identity.appName ?? "";
      const body = (ctx.body ?? {}) as {
        text?: unknown;
        targetAgentId?: unknown;
      };
      if (typeof body.text !== "string" || body.text.trim() === "") {
        // trim, not length: a whitespace-only message wakes an agent and burns
        // model tokens on nothing, which is precisely the shape of an unattended
        // caller's bug.
        return fail(400, "invalid_text", "text is required");
      }
      if (body.text.length > APP_MESSAGE_MAX_CHARS) {
        return fail(
          400,
          "text_too_long",
          `text must be at most ${APP_MESSAGE_MAX_CHARS} characters`,
        );
      }
      const requested = body.targetAgentId;
      if (
        requested !== undefined &&
        (typeof requested !== "string" || requested === "")
      ) {
        return fail(
          400,
          "invalid_target",
          "targetAgentId must be a non-empty string",
        );
      }

      // THE BURST SLOT IS TAKEN HERE, before this handler's registry read -
      // deliberately earlier than the delivery attempt. (Authentication has
      // already looked the app record up to resolve the token, so this is not
      // the first read of the request; it is the first one the handler can
      // decide not to do.) Everything below this line costs isomux something
      // else, and a caller that hammers a request which always fails would
      // otherwise pay nothing for it. So a syntactically valid request spends a
      // burst slot whatever its outcome, while the DAILY budget - the one that
      // stands for model spend - is spent at the bottom, only on a delivery the
      // receiver accepted.
      const limit = deps.limiter.takeBurst(appName);
      if (!limit.ok) {
        return fail(
          429,
          limit.kind === "burst" ? "rate_limited" : "daily_cap_reached",
          limit.kind === "burst"
            ? `too many messages: retry in ${limit.retryAfterSec}s`
            : `daily message limit reached: retry in ${limit.retryAfterSec}s`,
          // Machine-readable alongside the sentence, so a caller can back off
          // without parsing prose.
          { retryAfterSec: limit.retryAfterSec },
        );
      }

      // Hold a daily slot across the delivery, which awaits: settled below by
      // commitDaily on acceptance, else released in the finally.
      deps.limiter.holdDaily(appName);
      let committed = false;
      try {
        // Token resolution already refused a token whose app is gone, so this is
        // the narrow race where the app was deleted between the two.
        const record = deps.get(appName);
        if (!record) {
          return fail(404, "not_found", "this app is no longer registered");
        }
        if (requested !== undefined) {
          const refused = appTargetRefusal(
            ctx.identity,
            requested,
            deps.guardDeps(),
          );
          if (refused) return refused;
        }
        // Without a chosen target, the one the app owner configured. Old
        // records fall back to their creator for compatibility.
        const targetAgentId =
          requested ?? record.messageTargetAgentId ?? record.createdByAgentId;
        if (!targetAgentId) {
          return fail(
            409,
            "no_target",
            "this app was not registered by an agent, so there is no agent to message",
          );
        }
        const sent = await deps.sendAsApp(appName, targetAgentId, body.text);
        if (!sent.ok) {
          // The configured agent is gone. Reported as its own code with
          // an answer to "so what do I do", because the raw delivery error
          // ("agent not found") reads like a bad parameter - and there is no
          // parameter.
          // A chosen target that is gone gets the answer the owner agent's own
          // send gives (its messageRecipientExists precondition).
          if (sent.status === 404 && requested !== undefined)
            return fail(404, "recipient_not_found", "Recipient not found.");
          if (sent.status === 404) {
            return fail(
              404,
              "target_gone",
              "this app's message target no longer exists; its owner must point it at a live agent",
            );
          }
          return fail(sent.status, sent.code, sent.message, sent.detail);
        }
        // ACCEPTED, so the day's budget moves. A stopped, missing or full
        // receiver never reaches this line: it woke nobody, so it costs the app
        // nothing but its burst slot.
        deps.limiter.commitDaily(appName);
        committed = true;
        noteAuditTarget(targetAgentId);
        return ok({
          messageId: sent.messageId ?? "",
          ...(sent.queued === undefined ? {} : { queued: sent.queued }),
        });
      } catch (err) {
        return renderRegistryError(err);
      } finally {
        if (!committed) deps.limiter.releaseDaily(appName);
      }
    },

    "apps.logs": (ctx) => {
      const refused = refuseUnsupportedHost(deps);
      if (refused) return refused;
      try {
        const record = deps.get(ctx.params.name);
        if (!record) return fail(404, "not_found");
        // Validated here rather than clamped silently: `lines=banana` and
        // `lines=-5` are caller mistakes, and quietly answering with the
        // default hides the bug in whatever built the URL. A number that is
        // merely too big IS clamped - asking for more than we cap at is a
        // reasonable thing to want, unlike asking for nonsense.
        const raw = ctx.query.get("lines");
        let lines = APP_LOG_LINES_DEFAULT;
        if (raw !== null) {
          // isSafeInteger as well as the digit grammar: a long enough digit
          // string passes the regex and converts to something that is not a
          // usable integer at all. Better to refuse it here than to let the
          // clamp downstream turn nonsense into a plausible answer.
          if (
            !/^\d+$/.test(raw) ||
            !Number.isSafeInteger(Number(raw)) ||
            Number(raw) < 1
          ) {
            return fail(
              400,
              "invalid_request",
              "lines must be a positive whole number",
            );
          }
          lines = Number(raw);
        }
        const body: AppLogsRes = {
          name: record.name,
          // Clamped inside the supervisor, which is also where the ceiling is
          // defined - so a caller cannot ask journald for a million lines.
          lines: scrubLines(
            deps.logs(record.name, lines),
            deps.secretScrubPatterns?.() ?? [],
          ),
        };
        return ok(body);
      } catch (err) {
        return renderRegistryError(err);
      }
    },
  };
}

// Announce, and never let the telling of it change what was told.
//
// Every announce call site sits AFTER its commit point and inside the handler's
// outer try, whose catch renders an HTTP failure. So a throw from the injected
// wire seam - a send implementation that reports failure by throwing, a test
// fake, a future fan-out that does real work - would answer 500 for a register
// that really did register, or a delete that really did remove the record. The
// caller's natural response to a 500 is a retry, and there is nothing left to
// retry: the name is taken, or already gone.
//
// This is the same rule the handler already applies to install/reinstall, one
// layer out. The announcement is the LAST thing that happens and the least
// important: a socket that missed a frame re-converges on the Apps tab's next
// poll, while a lie about whether the mutation happened does not heal.
function announced(what: string, send: () => void): void {
  try {
    send();
  } catch (err) {
    console.error(`[apps] "${what}" changed but was not announced:`, err);
  }
}

// start / stop / restart differ only in the verb. Each answers with the app's
// FRESH state rather than 204, so the caller learns whether the thing it asked
// for actually happened without a second round trip.
function actionHandler(
  deps: AppsDeps,
  act: (name: string) => void,
  // unarchives: the verb takes the app out of the archive. shouldRun: the
  // run intent the verb records; absent leaves it.
  after: { unarchives?: boolean; shouldRun?: boolean },
): RouteHandler {
  return (ctx) => {
    const refused = refuseUnsupportedHost(deps);
    if (refused) return refused;
    try {
      let record = deps.get(ctx.params.name);
      if (!record) return fail(404, "not_found");
      const changing =
        after.shouldRun === undefined
          ? null
          : (refuseChanging(record.name) ??
            (after.shouldRun ? refuseMoving(record) : null));
      if (changing) return changing;
      // A throw here escapes to renderRegistryError, so nothing is announced -
      // a verb that failed changed nothing that the wire shows.
      try {
        act(record.name);
      } catch (err) {
        if (after.shouldRun === false) keepOffAfterMove(deps, record);
        throw err;
      }
      const patch: { archived?: false; shouldRun?: boolean } = {};
      if (after.unarchives && record.archived === true) patch.archived = false;
      // Also when only the note of a move is there: this write removes it.
      if (
        after.shouldRun !== undefined &&
        (record.shouldRun !== after.shouldRun ||
          record.ranBeforeMove !== undefined)
      )
        patch.shouldRun = after.shouldRun;
      if (Object.keys(patch).length > 0) {
        // AFTER the verb, which has happened: a failure to write the record
        // must not turn a start that worked into an error. The app shows as
        // running whatever the record says, and the next verb writes it.
        try {
          record = deps.update(record.name, patch) ?? record;
        } catch (err) {
          console.error(
            `[apps] "${record.name}" changed but its record was not updated:`,
            err,
          );
        }
      }
      const wire = toWire(
        record,
        runtimeOf(deps, record),
        deps.publicUrl(record),
        deps.shortUrl(record),
      );
      announced(record.name, () => deps.announce(wire));
      return ok(wire);
    } catch (err) {
      return renderRegistryError(err);
    }
  };
}

// A stop that failed while a move has the app down, or tried to: the app's host
// may not answer yet. The record then says that the app did not run, so neither
// the move nor a later pass starts it (AppRecord.ranBeforeMove). Never throws:
// the failed stop is the answer.
function keepOffAfterMove(deps: AppsDeps, record: AppRecord): void {
  if (record.ranBeforeMove === undefined) return;
  try {
    deps.update(record.name, { shouldRun: false, ranBeforeMove: false });
  } catch (err) {
    console.error(`[apps] "${record.name}" may start after its move:`, err);
  }
}

function archiveHandler(deps: AppsDeps, archived: boolean): RouteHandler {
  return (ctx) => {
    const refused = refuseUnsupportedHost(deps);
    if (refused) return refused;
    try {
      let record = deps.get(ctx.params.name);
      if (!record) return fail(404, "not_found");
      const changing = refuseChanging(record.name);
      if (changing) return changing;
      const runtime = runtimeOf(deps, record);
      const state = (runtime ?? UNKNOWN_RUNTIME).state;
      if (archived && (state === "running" || state === "starting")) {
        return fail(409, "app_running", "stop the app before you archive it");
      }
      if (archived && !deps.provablyNotRunning(record.name)) {
        return fail(
          409,
          "app_state_unknown",
          "Isomux cannot tell whether the app is running. Stop the app first, then archive it, or delete it.",
        );
      }
      // Archive says "do not run": it clears the run intent too, so a
      // restore onto a new box does not start an app hidden on the page (a
      // failed app can be archived). Unarchive leaves the intent alone.
      if (
        (record.archived === true) !== archived ||
        (archived && record.shouldRun !== false)
      ) {
        const after = deps.update(record.name, {
          archived,
          ...(archived ? { shouldRun: false } : {}),
        });
        if (!after) return fail(404, "not_found");
        record = after;
      }
      if (archived) deps.keepOff(record.name);
      const wire = toWire(
        record,
        runtime,
        deps.publicUrl(record),
        deps.shortUrl(record),
      );
      announced(record.name, () => deps.announce(wire));
      return ok(wire);
    } catch (err) {
      return renderRegistryError(err);
    }
  };
}

// A registry or supervisor error carries the wire code; anything else is a
// genuine surprise and is re-thrown for the executor to log and answer 500.
function renderRegistryError(err: unknown) {
  if (err instanceof AppRegistryError || err instanceof AppSupervisorError) {
    return fail(STATUS_BY_CODE[err.code], err.code, err.message);
  }
  // The folder rules made no choice: a 500 with the code, as every route
  // answers a policy core failure.
  if (err instanceof FolderRulesFailedError) return fail(500, err.failure);
  throw err;
}
