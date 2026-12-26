// Cronjob resource handlers. Cronjob metadata + runs on the
// unified REST surface (opIds cron.list/get/create/update/delete/runNow
// /readInstructions/setInstructions/listRuns/listAllRuns/getRun). The run-message + RUN-bearer affordance handlers
// live alongside these once 3a.2b lands.
//
// These handlers are the ONLY cronjob surface: the legacy /cronjobs HTTP reads
// that shared these CronjobManager core ops (injected via CronDeps) are retired,
// as are the WS command arms, across 3d.3 (run-messages), 3d.4 (config muts) and
// the legacy-routes retirement (the reads).
// The manager emits the cronjob_* / run-state domain events, which the
// wireEventSinks sink routes through the emit() helper (audience `all`).
// Handlers never emit directly.
//
// [behavior-change] cron.update/delete/runNow tighten to cronjobOwnerOrOfficeOwner
// and the schedule instructions to officeOwner (the legacy WS arms had no role
// check). The
// REST routes are now the SOLE path and enforce via runAuthorize(); the WS command
// arms (and their wsCanMutateCronjob / wsIsOfficeOwner shims) were retired in 3d.4.
//
// LEAF over the executor, shared types and the schedule limits
// (cron-agent-limits.ts). Only the injected CronDeps surface.

import { errMessage } from "../../../shared/errors.ts";
import { validTimeZone } from "../../../shared/time-zone.ts";
import { scheduleZoneForWrite } from "../../../shared/schedule-next-fire.ts";
import { FOLDER_NOT_ALLOWED } from "../../../shared/agent-access.ts";
import { isFolderFailure, type FolderAnswer } from "../../policy/folders.ts";
import {
  ok,
  created,
  noContent,
  fail,
  type RouteHandler,
  type HandlerErrorStatus,
  type HandlerResult,
  refusalAfterWait,
} from "../executor.ts";
import {
  instructionsConflict,
  instructionsRes,
  parseInstructionsWrite,
} from "./instructions.ts";
import {
  cronOwnOnly,
  tokenRooms,
  type Identity,
} from "../../identity/index.ts";
import {
  SCHEDULE_EXCEEDS_AGENT,
  SCHEDULE_ROOM_REFUSAL,
  scheduleAccessText,
  scheduleExceedsAgentFor,
  scheduleMakerAnswer,
  type ScheduleLimitAgent,
  type ScheduleLimitJob,
} from "../../cron-agent-limits.ts";
import type { PolicyFailure } from "../../policy/core.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import type { RunSendResult } from "../../internal-types.ts";
import {
  COMMAND_NEEDS_TARGET,
  MESSAGE_NEEDS_PROMPT,
  parseCronjobCommand,
  parseCronjobTarget,
  runWithoutSession,
  TARGET_HAS_NO_SESSION,
} from "../../cron-target.ts";
import { USER_CLIENT_MESSAGE_ID_MAX } from "../../user-send-dedupe.ts";
import {
  MIN_INTERVAL_MINUTES,
  runsInFolder,
  type Cronjob,
  type CronjobListWire,
  type CronjobRun,
  type CronjobTarget,
  type LogEntry,
} from "../../../shared/types.ts";
import type {
  CronCreateReq,
  CronUpdateReq,
  CronRunMessageReq,
  EditMessageReq,
  AffordanceReadFileReq,
  AffordanceDiffReq,
} from "../../../shared/contract-shapes.ts";
import {
  ABOVE_AGENT_CEILING,
  ABOVE_MEMBER_CEILING,
  runMessageIsData,
} from "../../identity/agent-fit.ts";

export interface CronDeps {
  listCronjobs(): Cronjob[];
  // The member `userId` when they have a permission pack, else null: a job of
  // theirs with no target agent runs at Standard, above every agent ceiling.
  memberWithPack?(userId: string): { id: string; name: string } | null;
  // The jobs this caller may see (server/cronjob-visibility.ts), each with
  // the caller's canManage.
  listCronjobsFor(identity: Identity): CronjobListWire[];
  projectCronjobFor(
    identity: Identity,
    cronjob: Cronjob,
  ): CronjobListWire | null;
  // May this caller see the job, its runs and its system prompt? A job that
  // is gone keeps only office owners.
  visibleTo(identity: Identity, jobId: string): boolean;
  // Room ids this caller may file a cronjob into: live rooms they can access.
  assignableRoomIds(identity: Identity): ReadonlySet<string>;
  // The room a create with no roomId defaults to: an agent caller's own room.
  defaultCreateRoomId(identity: Identity): string | undefined;
  // May a job owned by ownerUserId, written by this caller, message the
  // agent? The owner must reach the agent's room, and a room-limited token
  // must reach it too.
  // Any answer but "ok" refuses; a PolicyFailure (the rules made no choice)
  // is a 500 with the code.
  agentTargetReachable(
    identity: Identity,
    ownerUserId: string | null,
    agentId: string,
  ): "ok" | "invalid_id" | "unavailable" | PolicyFailure;
  // The live settings of the agent whose reach the caller has (the agent, or
  // an app's owner agent), for the limits on its own schedules. Null when that
  // agent is gone or the caller acts for no agent.
  ownScheduleLimits(
    identity: Identity,
  ): (ScheduleLimitAgent & { roomId: string; userId: string | null }) | null;
  // The caller decides whether the maker's special instructions show.
  buildCronjobSystemPrompt(cronjob: Cronjob, caller: Identity): string;
  createCronjob(input: {
    name: string;
    schedule: Cronjob["schedule"];
    prompt: string;
    cwd: string;
    agentType?: Cronjob["agentType"];
    modelFamily?: Cronjob["modelFamily"];
    effort?: Cronjob["effort"];
    permissionMode?: Cronjob["permissionMode"];
    codexSandbox?: Cronjob["codexSandbox"];
    target?: CronjobTarget;
    username: string | undefined;
    userId: string | null;
    roomId: string | undefined;
    createdByAgentId?: string;
  }): Promise<Cronjob>;
  // stillAllowed: asked after the last wait, right before the write; false
  // writes nothing.
  updateCronjob(
    id: string,
    changes: CronUpdateReq,
    stillAllowed?: () => boolean,
  ): Promise<Cronjob | null>;
  deleteCronjob(id: string): boolean;
  // The zone of the schedule times a caller with this userId writes
  // (timeZoneForUserId, task 2f7ee072). Absent: none, the server's.
  timeZoneFor?(userId: string | null): string | null;
  // The instructions every schedule run gets (null: none).
  getPrompt(): string | null;
  setPrompt(value: string | null): void;
  runNow(id: string, username: string): CronjobRun | null;
  runsForCronjob(jobId: string): CronjobRun[];
  allRunsByJob(): { jobId: string; runs: CronjobRun[] }[];
  runTranscript(
    jobId: string,
    runId: string,
  ): { run: CronjobRun | null; entries: LogEntry[] };
  // 3a.2b - run-message + RUN-affordance core ops (run-message WS arms retired in
  // 3d.3; the RUN-bearer affordance handlers remain). Run-messages are fire-and-forget
  // (the turn streams in the background); the REST handler threads a boundary
  // `messageId` so the persisted/broadcast user_message entry id === the ack.
  // The affordance ops return the manager's own { ok } | { ok:false,status,error }
  // shape (status is only ever 400 bad-input / 404 unknown-or-inactive run).
  findRun(jobId: string, runId: string): CronjobRun | null;
  sendRunMessage(
    jobId: string,
    runId: string,
    text: string,
    username: string | undefined,
    device: string | undefined,
    opts: {
      messageId?: string;
      clientMessageId?: string;
      asData?: boolean;
      stillAllowed?: () => boolean;
    },
  ): Promise<RunSendResult>;
  editRunMessage(
    jobId: string,
    runId: string,
    logEntryId: string,
    newText: string,
    username: string | undefined,
    device: string | undefined,
    opts: {
      messageId?: string;
      asData?: boolean;
      stillAllowed?: () => boolean;
    },
  ): void;
  emitCronjobRunReadFile(
    jobId: string,
    runId: string,
    path: string,
  ): Promise<
    { ok: true } | { ok: false; status: number; code?: string; error: string }
  >;
  emitCronjobRunDiff(
    jobId: string,
    runId: string,
    dir: string | undefined,
    commit: string | undefined,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  attributionFor(identity: Identity): {
    createdBy: string;
    username: string | undefined;
  };
  // The problem of `cwd` for a job of `ownerUserId`, checked on their host,
  // else null.
  validateCwd(cwd: string, ownerUserId: string | null): Promise<string | null>;
  // The overlap of `cwd` (of a job of `ownerUserId`) with the folder of an
  // agent at the folder or web stop (server/agent-folder-rules.ts), else null.
  // A policy core failure is a 500.
  folderRefusal?(
    cwd: string,
    ownerUserId: string | null,
  ): Promise<FolderAnswer>;
  saveRecentCwd(cwd: string): void;
  modelFamilyError(
    agentType: Cronjob["agentType"],
    modelFamily: string | undefined,
  ): string | null;
}

// The roomId field, task semantics. `undefined` = the body has no roomId; ""
// = no room; any other value must be a live room the caller can access, and an
// inaccessible or unknown room is one indistinguishable 404.
// A token limited to rooms sees no job outside them, so it may not file a job
// into no room: it could never read or manage it again.
const TOKEN_NEEDS_ROOM = "roomId must name one of this token's rooms";

function roomIdFromBody(
  body: object,
  identity: Identity,
  deps: CronDeps,
):
  | { ok: true; roomId: string | undefined }
  | { ok: false; response: ReturnType<typeof fail> } {
  if (!Object.prototype.hasOwnProperty.call(body, "roomId")) {
    return { ok: true, roomId: undefined };
  }
  const raw = (body as { roomId?: unknown }).roomId;
  if (typeof raw !== "string") {
    return {
      ok: false,
      response: fail(400, "invalid_request", "roomId must be a string"),
    };
  }
  if (raw.length === 0 || deps.assignableRoomIds(identity).has(raw)) {
    return { ok: true, roomId: raw };
  }
  return { ok: false, response: fail(404, "not_found") };
}

// Why a schedule in a request body is not one of the five shapes, naming the
// field; null when it is. Extra keys are ignored. Out-of-range and non-integer
// values are refused, not clamped, so what is stored is what was sent.
function scheduleError(schedule: unknown): string | null {
  if (typeof schedule !== "object" || schedule === null) {
    return "schedule must be an object";
  }
  const s = schedule as Record<string, unknown>;
  const intIn = (field: string, min: number, max: number): string | null => {
    const v = s[field];
    if (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max)
      return null;
    return max === Infinity
      ? `schedule.${field} must be an integer of at least ${min}`
      : `schedule.${field} must be an integer from ${min} to ${max}`;
  };
  // An absent zone is the writer's (scheduleZoneForWrite); a sent one must be
  // a zone the server knows.
  const zone = () =>
    s.timeZone === undefined || validTimeZone(s.timeZone) !== null
      ? null
      : "schedule.timeZone must be an IANA time zone name, such as America/New_York";
  const time = () => intIn("hour", 0, 23) ?? intIn("minute", 0, 59) ?? zone();
  switch (s.type) {
    case "none":
      return null;
    case "interval":
      return intIn("minutes", MIN_INTERVAL_MINUTES, Infinity);
    case "daily":
      return time();
    case "weekly":
      return intIn("weekday", 0, 6) ?? time();
    case "monthly":
      return intIn("day", 1, 31) ?? time();
    default:
      return 'schedule.type must be "daily", "weekly", "monthly", "interval" or "none"';
  }
}

// An ordinary agent's limits on a schedule it made (task c4233bfd): the
// refusal when the job, as it would be, reaches more than the agent's current
// mode or folder, or when a request sets a room other than the agent's own.
// Null for every other caller, and within the limits.
// The folders resolve on the host of the agent's manager; `jobUserId` is the
// job's owner.
async function ownScheduleRefusal(
  identity: Identity,
  deps: CronDeps,
  job: ScheduleLimitJob,
  jobUserId: string | null,
  roomId?: string,
): Promise<ReturnType<typeof fail> | null> {
  const { refusal, limits } = ownScheduleMaker(identity, roomId, deps);
  if (refusal || !limits) return refusal;
  const reason = await scheduleExceedsAgentFor(
    job,
    limits,
    jobUserId,
    limits.userId,
  );
  if (reason === null) return null;
  // The limits made no choice: a 500 with the code.
  if (isPolicyFailure(reason)) return fail(500, reason.failure);
  return fail(403, SCHEDULE_EXCEEDS_AGENT, reason);
}

// cron.create's target check: the job's owner and the caller reach the
// target agent, else 404.
export function scheduleTargetRefusal(
  identity: Identity,
  target: CronjobTarget | undefined,
  deps: Pick<CronDeps, "agentTargetReachable">,
): ReturnType<typeof fail> | null {
  if (!target) return null;
  const reach = deps.agentTargetReachable(
    identity,
    identity.userId,
    target.agentId,
  );
  if (isPolicyFailure(reach)) return fail(500, reach.failure);
  return reach === "ok" ? null : fail(404, "not_found");
}

// The maker check of a job an ordinary agent makes (cron:own only), before
// the job's mode and folder: its agent is live, the room is its own, and it
// is not below Standard.
export function scheduleMakerRefusal(
  identity: Identity,
  roomId: string | undefined,
  deps: Pick<CronDeps, "ownScheduleLimits">,
): ReturnType<typeof fail> | null {
  return ownScheduleMaker(identity, roomId, deps).refusal;
}

// scheduleMakerRefusal, and the limits of the agent when it passes.
function ownScheduleMaker(
  identity: Identity,
  roomId: string | undefined,
  deps: Pick<CronDeps, "ownScheduleLimits">,
): {
  refusal: ReturnType<typeof fail> | null;
  limits: ReturnType<CronDeps["ownScheduleLimits"]>;
} {
  if (!cronOwnOnly(identity)) return { refusal: null, limits: null };
  const limits = deps.ownScheduleLimits(identity);
  if (!limits) return { refusal: fail(404, "not_found"), limits };
  // Cedar decides the room and access arms (schedule.maker).
  const maker = scheduleMakerAnswer(limits, roomId);
  if (maker === null) return { refusal: null, limits };
  if (isPolicyFailure(maker))
    return { refusal: fail(500, maker.failure), limits };
  return {
    refusal: fail(
      403,
      SCHEDULE_EXCEEDS_AGENT,
      maker === "room" ? SCHEDULE_ROOM_REFUSAL : scheduleAccessText(),
    ),
    limits,
  };
}

// The refusal of a job with no target agent whose owner `ownerUserId` has a
// permission pack: 403 to that member and their identities, 409 to an owner.
export function headlessCeilingRefusal(
  identity: Identity,
  ownerUserId: string | null,
  deps: Pick<CronDeps, "memberWithPack">,
) {
  const owner = ownerUserId ? deps.memberWithPack?.(ownerUserId) : null;
  if (!owner) return null;
  return owner.id === identity.userId
    ? fail(
        403,
        ABOVE_AGENT_CEILING,
        "Your permission pack allows only schedules that message an agent.",
      )
    : fail(
        409,
        ABOVE_MEMBER_CEILING,
        `${owner.name}'s permission pack allows only schedules that message an agent.`,
      );
}

// Turning a job off only narrows it, as a delete does.
function onlyTurnsOff(body: CronUpdateReq): boolean {
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === "enabled" && body.enabled === false;
}

// The folder a job with an agent target stores when the request names none.
const HOME_CWD = "~";

function hasKey(body: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function jobById(deps: CronDeps, id: string | undefined): Cronjob | undefined {
  return deps.listCronjobs().find((cronjob) => cronjob.id === id);
}

export function cronHandlers(deps: CronDeps): Record<string, RouteHandler> {
  // A run started or steered by an ordinary agent: the job as it is must be
  // within the agent's current limits.
  const runRefusal = async (identity: Identity, jobId: string | undefined) => {
    if (!cronOwnOnly(identity)) return null;
    const job = jobById(deps, jobId);
    return job
      ? ownScheduleRefusal(identity, deps, job, job.userId)
      : fail(404, "not_found");
  };
  // A follow-up turn in a run of a job with no target agent resumes a
  // session at Standard: refused while the job's owner has a pack. The
  // manager checks again right before the resume (resumeRefusal).
  const resumeRefusal = async (
    identity: Identity,
    jobId: string | undefined,
  ) => {
    const refusal = await runRefusal(identity, jobId);
    if (refusal) return refusal;
    const job = jobById(deps, jobId);
    return job && runsInFolder(job)
      ? headlessCeilingRefusal(identity, job.userId, deps)
      : null;
  };
  return {
    "cron.list": (ctx) => ok(deps.listCronjobsFor(ctx.identity)),

    // A job the caller may not see is the same 404 as an unknown id.
    "cron.get": (ctx) => {
      const job = deps.listCronjobs().find((c) => c.id === ctx.params.id);
      const projected = job ? deps.projectCronjobFor(ctx.identity, job) : null;
      return projected ? ok(projected) : fail(404, "not_found");
    },

    "cron.readSystemPrompt": (ctx) => {
      const job = deps.listCronjobs().find((c) => c.id === ctx.params.id);
      if (!job || !deps.visibleTo(ctx.identity, job.id))
        return fail(404, "not_found");
      if (job.target) return fail(409, "agent_target", TARGET_HAS_NO_SESSION);
      return ok({
        systemPrompt: deps.buildCronjobSystemPrompt(job, ctx.identity),
        firstUserMessage: job.prompt,
      });
    },

    "cron.create": async (ctx) => {
      const body = (ctx.body ?? {}) as Partial<CronCreateReq>;
      if (typeof body.name !== "string" || body.name.length === 0) {
        return fail(400, "invalid_request", "name is required");
      }
      if (typeof body.prompt !== "string") {
        return fail(400, "invalid_request", "prompt is required");
      }
      let target: CronjobTarget | undefined;
      if (hasKey(body, "target")) {
        const parsed = parseCronjobTarget(body.target);
        if (!parsed.ok) return fail(422, "invalid_request", parsed.error);
        target = parsed.target ?? undefined;
      }
      let command: string | undefined;
      if (hasKey(body, "command") && body.command !== undefined) {
        const parsed = parseCronjobCommand(body.command);
        if (!parsed.ok || parsed.command === null)
          return fail(
            422,
            "invalid_request",
            parsed.ok ? "command must be a non-empty string" : parsed.error,
          );
        if (!target) return fail(422, "invalid_request", COMMAND_NEEDS_TARGET);
        command = parsed.command;
      }
      // A job that only messages an agent runs nothing, so it may omit the
      // session fields; any it sends are checked as for a session job. A
      // command job runs its command in cwd.
      if (
        (!target || command !== undefined) &&
        (typeof body.cwd !== "string" || body.cwd.length === 0)
      ) {
        return fail(400, "invalid_request", "cwd is required");
      }
      if (
        body.cwd !== undefined &&
        (typeof body.cwd !== "string" || body.cwd.length === 0)
      ) {
        return fail(400, "invalid_request", "cwd must be a non-empty string");
      }
      if (body.schedule === undefined) {
        return fail(400, "invalid_request", "schedule is required");
      }
      if (!target && body.modelFamily === undefined) {
        return fail(
          400,
          "invalid_request",
          "schedule and modelFamily are required",
        );
      }
      const shapeErr = scheduleError(body.schedule);
      if (shapeErr) return fail(422, "invalid_request", shapeErr);
      if (
        !target &&
        (body.effort === undefined || body.permissionMode === undefined)
      ) {
        return fail(
          400,
          "invalid_request",
          "effort and permissionMode are required",
        );
      }
      if (body.cwd !== undefined) {
        const cwdErr = await deps.validateCwd(body.cwd, ctx.identity.userId);
        if (cwdErr) return fail(400, "invalid_cwd", cwdErr);
        const folderErr = await deps.folderRefusal?.(
          body.cwd,
          ctx.identity.userId,
        );
        if (isFolderFailure(folderErr)) return fail(500, folderErr.failure);
        if (folderErr) return fail(422, FOLDER_NOT_ALLOWED, folderErr);
      }
      if (body.modelFamily !== undefined) {
        const familyErr = deps.modelFamilyError(
          body.agentType ?? "claude",
          body.modelFamily,
        );
        if (familyErr) return fail(422, "invalid_model_family", familyErr);
      }
      const room = roomIdFromBody(body, ctx.identity, deps);
      if (!room.ok) return room.response;
      const roomId =
        room.roomId === undefined
          ? deps.defaultCreateRoomId(ctx.identity)
          : room.roomId || undefined;
      if (roomId === undefined && tokenRooms(ctx.identity) !== null)
        return fail(422, "invalid_request", TOKEN_NEEDS_ROOM);
      const targetRefusal = scheduleTargetRefusal(ctx.identity, target, deps);
      if (targetRefusal) return targetRefusal;
      const cwd = body.cwd ?? HOME_CWD;
      const refusal = await ownScheduleRefusal(
        ctx.identity,
        deps,
        {
          agentType: body.agentType ?? "claude",
          codexSandbox: body.codexSandbox,
          cwd,
          target,
          ...(command !== undefined ? { command } : {}),
        },
        ctx.identity.userId,
        room.roomId,
      );
      if (refusal) return refusal;
      if (runsInFolder({ target, command })) {
        const ceiling = headlessCeilingRefusal(
          ctx.identity,
          ctx.identity.userId,
          deps,
        );
        if (ceiling) return ceiling;
      }
      if (body.cwd !== undefined) deps.saveRecentCwd(body.cwd);
      const { username } = deps.attributionFor(ctx.identity);
      const job = await deps.createCronjob({
        name: body.name,
        schedule: scheduleZoneForWrite(
          body.schedule,
          undefined,
          deps.timeZoneFor?.(ctx.identity.userId) ?? null,
        ),
        prompt: body.prompt,
        cwd,
        ...(target ? { target } : {}),
        ...(command !== undefined ? { command } : {}),
        agentType: body.agentType,
        modelFamily: body.modelFamily,
        effort: body.effort,
        permissionMode: body.permissionMode,
        codexSandbox: body.codexSandbox,
        username,
        userId: ctx.identity.userId,
        ...(ctx.identity.scope === "agent" && ctx.identity.agentId
          ? { createdByAgentId: ctx.identity.agentId }
          : {}),
        roomId,
      });
      // The creator is the maker, so the projection is the whole record; a
      // null here would be a rule bug, and it must not fall back to the raw job.
      const projected = deps.projectCronjobFor(ctx.identity, job);
      return projected
        ? created(projected)
        : fail(500, "internal_error", "created schedule is not visible");
    },

    "cron.update": async (ctx) => {
      // Authorization (cronjobOwnerOrOfficeOwner) was already enforced by the
      // route guard. Re-validate cwd if it's being changed (the now-retired WS
      // arm did the same).
      const body = (ctx.body ?? {}) as CronUpdateReq;
      if (body.schedule !== undefined) {
        const shapeErr = scheduleError(body.schedule);
        if (shapeErr) return fail(422, "invalid_request", shapeErr);
      }
      // undefined: the body does not set the target.
      let target: CronjobTarget | null | undefined;
      if (hasKey(body, "target")) {
        const parsed = parseCronjobTarget(body.target);
        if (!parsed.ok) return fail(422, "invalid_request", parsed.error);
        target = parsed.target;
      }
      // undefined: the body does not set the command.
      let command: string | null | undefined;
      if (hasKey(body, "command")) {
        const parsed = parseCronjobCommand(body.command);
        if (!parsed.ok) return fail(422, "invalid_request", parsed.error);
        command = parsed.command;
      }
      const room = roomIdFromBody(body, ctx.identity, deps);
      if (!room.ok) return room.response;
      if (room.roomId === "" && tokenRooms(ctx.identity) !== null)
        return fail(422, "invalid_request", TOKEN_NEEDS_ROOM);
      const existing = jobById(deps, ctx.params.id);
      if ((target !== undefined || command !== undefined) && !existing)
        return fail(404, "not_found");
      // The job as it will be, in the fields that decide what it runs.
      const nextTarget =
        target === undefined ? existing?.target : (target ?? undefined);
      const nextCommand =
        command === undefined ? existing?.command : (command ?? undefined);
      if (existing && nextCommand !== undefined && !nextTarget)
        return fail(422, "invalid_request", COMMAND_NEEDS_TARGET);
      if (
        existing &&
        command === null &&
        existing.command !== undefined &&
        nextTarget &&
        (body.prompt ?? existing.prompt).trim() === ""
      )
        return fail(422, "invalid_request", MESSAGE_NEEDS_PROMPT);
      // The job as it will be runs a session or a command: it runs at
      // Standard. A turn-off alone still passes.
      const headless =
        existing !== undefined &&
        runsInFolder({ target: nextTarget, command: nextCommand });
      if (existing && headless && !onlyTurnsOff(body)) {
        const ceiling = headlessCeilingRefusal(
          ctx.identity,
          existing.userId,
          deps,
        );
        if (ceiling) return ceiling;
      }
      // The reach is the job OWNER's, whoever writes.
      if (target) {
        const reach = deps.agentTargetReachable(
          ctx.identity,
          existing!.userId,
          target.agentId,
        );
        if (isPolicyFailure(reach)) return fail(500, reach.failure);
        if (reach !== "ok") return fail(404, "not_found");
      }
      // Back to a session job, or a job that only messaged an agent taking a
      // command: the job as it will be runs in its folder, so it is checked,
      // also in the fields this body does not send.
      const sessionFrom = target === null && existing?.target ? existing : null;
      const toSession = sessionFrom !== null;
      const commandFrom =
        existing && existing.command === undefined && nextCommand !== undefined
          ? existing
          : null;
      const folderFrom = sessionFrom ?? commandFrom;
      const cwdToCheck = folderFrom ? (body.cwd ?? folderFrom.cwd) : body.cwd;
      if (cwdToCheck !== undefined) {
        const owner = existing?.userId ?? null;
        const cwdErr = await deps.validateCwd(cwdToCheck, owner);
        if (cwdErr) return fail(400, "invalid_cwd", cwdErr);
        const folderErr = await deps.folderRefusal?.(cwdToCheck, owner);
        if (isFolderFailure(folderErr)) return fail(500, folderErr.failure);
        if (folderErr) return fail(422, FOLDER_NOT_ALLOWED, folderErr);
      }
      if (
        toSession ||
        body.modelFamily !== undefined ||
        body.agentType !== undefined
      ) {
        if (!existing) return fail(404, "not_found");
        const familyErr = deps.modelFamilyError(
          body.agentType ?? existing.agentType,
          body.modelFamily ?? (toSession ? existing.modelFamily : undefined),
        );
        if (familyErr) return fail(422, "invalid_model_family", familyErr);
      }
      if (!onlyTurnsOff(body) && cronOwnOnly(ctx.identity)) {
        if (!existing) return fail(404, "not_found");
        const refusal = await ownScheduleRefusal(
          ctx.identity,
          deps,
          {
            agentType: body.agentType ?? existing.agentType,
            codexSandbox: Object.prototype.hasOwnProperty.call(
              body,
              "codexSandbox",
            )
              ? body.codexSandbox
              : existing.codexSandbox,
            cwd: body.cwd ?? existing.cwd,
            target: nextTarget,
            ...(nextCommand !== undefined ? { command: nextCommand } : {}),
          },
          existing.userId,
          room.roomId,
        );
        if (refusal) return refusal;
      }
      if (body.cwd !== undefined) deps.saveRecentCwd(body.cwd);
      const {
        roomId: _roomId,
        target: _target,
        command: _command,
        ...rest
      } = body;
      // A schedule sent back with its time unchanged keeps its zone; a new
      // time takes the writer's.
      if (rest.schedule !== undefined)
        rest.schedule = scheduleZoneForWrite(
          rest.schedule,
          existing?.schedule,
          deps.timeZoneFor?.(ctx.identity.userId) ?? null,
        );
      // The job can have passed to another owner during the waits above.
      let late: HandlerResult | null = null;
      const job = await deps.updateCronjob(
        ctx.params.id,
        {
          ...rest,
          ...(target !== undefined ? { target } : {}),
          ...(command !== undefined ? { command } : {}),
          ...(room.roomId !== undefined ? { roomId: room.roomId } : {}),
        },
        () => (late = refusalAfterWait(ctx)) === null,
      );
      if (late) return late;
      const projected = job ? deps.projectCronjobFor(ctx.identity, job) : null;
      return projected ? ok(projected) : fail(404, "not_found");
    },

    "cron.delete": (ctx) =>
      deps.deleteCronjob(ctx.params.id) ? noContent() : fail(404, "not_found"),

    "cron.runNow": async (ctx) => {
      const refusal = await runRefusal(ctx.identity, ctx.params.id);
      if (refusal) return refusal;
      const late = refusalAfterWait(ctx);
      if (late) return late;
      const { username } = deps.attributionFor(ctx.identity);
      let run: CronjobRun | null;
      try {
        run = deps.runNow(ctx.params.id, username ?? "unknown");
      } catch (err) {
        // The run's row could not be written: nothing started.
        console.error("Run now failed:", errMessage(err));
        return fail(500, "persist_failed");
      }
      return run ? ok({ runId: run.id }) : fail(404, "not_found");
    },

    // The schedule instructions. The version guards one owner tab's write
    // against another's. Check-then-write is atomic on the event loop.
    "cron.readInstructions": () => ok(instructionsRes(deps.getPrompt())),

    "cron.setInstructions": (ctx) => {
      const input = parseInstructionsWrite(ctx.body);
      if (!input.ok) return input.result;
      const current = instructionsRes(deps.getPrompt());
      if (input.version !== current.version)
        return instructionsConflict(current.version);
      deps.setPrompt(input.instructions);
      return ok(instructionsRes(deps.getPrompt()));
    },

    "cron.listRuns": (ctx) =>
      deps.visibleTo(ctx.identity, ctx.params.id)
        ? ok({ runs: deps.runsForCronjob(ctx.params.id) })
        : fail(404, "not_found"),

    // Map the manager's internal `jobId` to the public `cronjobId` so the wire
    // matches the documented contract and the rest of the cron surface (every
    // other cron field identifies a cronjob by `cronjobId`).
    // Only jobs the caller may see.
    "cron.listAllRuns": (ctx) =>
      ok({
        jobs: deps
          .allRunsByJob()
          .filter((j) => deps.visibleTo(ctx.identity, j.jobId))
          .map((j) => ({ cronjobId: j.jobId, runs: j.runs })),
      }),

    "cron.getRun": (ctx) => {
      if (!deps.visibleTo(ctx.identity, ctx.params.id)) {
        return fail(404, "not_found");
      }
      const { run, entries } = deps.runTranscript(
        ctx.params.id,
        ctx.params.runId,
      );
      return run ? ok({ run, entries }) : fail(404, "not_found");
    },

    // 3a.2b - run-messages. The manager threads our messageId into the
    // persisted user_message so the ack === the transcript entry id. The 200
    // means the message is in the run log (task 44872c41); every refusal
    // (unknown run, busy run, unresumable session, usage cap, resume failure)
    // is an HTTP error with its code, so the composer keeps the attempt. The
    // turn itself streams in the background. A clientMessageId resend of an
    // accepted attempt answers 200 with an empty messageId and sends nothing.
    // The cronjobOwnerOrOfficeOwner guard already ran.
    "cron.runMessage": async (ctx) => {
      const body = (ctx.body ?? {}) as Partial<CronRunMessageReq>;
      if (typeof body.text !== "string" || body.text.length === 0) {
        return fail(400, "invalid_request", "text is required");
      }
      if (
        body.clientMessageId !== undefined &&
        typeof body.clientMessageId !== "string"
      ) {
        return fail(422, "invalid_request", "clientMessageId must be a string");
      }
      if (
        body.clientMessageId !== undefined &&
        body.clientMessageId.length > USER_CLIENT_MESSAGE_ID_MAX
      ) {
        return fail(
          422,
          "invalid_client_message_id",
          `clientMessageId must be at most ${USER_CLIENT_MESSAGE_ID_MAX} characters.`,
        );
      }
      const { id: jobId, runId } = ctx.params;
      if (!deps.findRun(jobId, runId)) return fail(404, "not_found");
      const refusal = await resumeRefusal(ctx.identity, jobId);
      if (refusal) return refusal;
      const late = refusalAfterWait(ctx);
      if (late) return late;
      const messageId = crypto.randomUUID();
      const { username } = deps.attributionFor(ctx.identity);
      const device = typeof body.device === "string" ? body.device : undefined;
      const r = await deps.sendRunMessage(
        jobId,
        runId,
        body.text,
        username,
        device,
        {
          messageId,
          clientMessageId: body.clientMessageId,
          asData: runMessageIsData(ctx.identity),
          stillAllowed: () => refusalAfterWait(ctx) === null,
        },
      );
      if (!r.ok) return fail(r.status, r.code, r.message);
      return ok({ messageId: r.deduped ? "" : messageId });
    },

    "cron.editRunMessage": async (ctx) => {
      const body = (ctx.body ?? {}) as Partial<EditMessageReq>;
      if (typeof body.newText !== "string" || body.newText.length === 0) {
        return fail(400, "invalid_request", "newText is required");
      }
      const { id: jobId, runId, logEntryId } = ctx.params;
      const run = deps.findRun(jobId, runId);
      if (!run) return fail(404, "not_found");
      const refusal = await resumeRefusal(ctx.identity, jobId);
      if (refusal) return refusal;
      const late = refusalAfterWait(ctx);
      if (late) return late;
      const noSession = runWithoutSession(run);
      if (noSession) return fail(409, "run_not_resumable", noSession);
      const messageId = crypto.randomUUID();
      const { username } = deps.attributionFor(ctx.identity);
      const device = typeof body.device === "string" ? body.device : undefined;
      deps.editRunMessage(
        jobId,
        runId,
        logEntryId,
        body.newText,
        username,
        device,
        {
          messageId,
          asData: runMessageIsData(ctx.identity),
          stillAllowed: () => refusalAfterWait(ctx) === null,
        },
      );
      return ok({ messageId });
    },

    // RUN-bearer affordances (self:affordance + runParamMustEqualTokenRun). The
    // manager op surfaces the file/diff card into the LIVE run transcript and
    // returns its own active-run 404 / bad-input 400; map it straight through.
    "cron.runReadFile": async (ctx) => {
      const body = (ctx.body ?? {}) as Partial<AffordanceReadFileReq>;
      if (typeof body.path !== "string" || body.path.length === 0) {
        return fail(400, "invalid_request", "path is required");
      }
      const r = await deps.emitCronjobRunReadFile(
        ctx.params.id,
        ctx.params.runId,
        body.path,
      );
      return r.ok
        ? ok({ ok: true })
        : fail(
            r.status as HandlerErrorStatus,
            r.code ?? "run_read_file_failed",
            r.error,
          );
    },

    "cron.runDiff": async (ctx) => {
      const body = (ctx.body ?? {}) as Partial<AffordanceDiffReq>;
      const dir = typeof body.dir === "string" ? body.dir : undefined;
      const commit = typeof body.commit === "string" ? body.commit : undefined;
      const r = await deps.emitCronjobRunDiff(
        ctx.params.id,
        ctx.params.runId,
        dir,
        commit,
      );
      return r.ok
        ? ok({ ok: true })
        : fail(r.status as HandlerErrorStatus, "run_diff_failed", r.error);
    },
  };
}
