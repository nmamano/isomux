// Cronjobs: schedules, jobs and runs.
// Imported through shared/types.ts.

import type { LogPart } from "../i18n/log-message.ts";
import type { AgentBackendType, CodexSandboxMode } from "./agents.ts";
import type { EffortLevel } from "./models.ts";

// Cronjobs are scheduled SDK sessions. They are NOT agents - no desk, no room,
// no persistent identity. Each scheduled fire creates a fresh session whose
// transcript becomes a "run" row, or, for a job with an agent target, sends
// the prompt to that agent as a message.

// The shortest interval schedule, in minutes.
export const MIN_INTERVAL_MINUTES = 5;

// A clock schedule's `timeZone` is the IANA zone its hour and minute are in:
// the zone of the member or agent that set the time (task 2f7ee072). Absent:
// the server's local zone.
export type Schedule =
  | { type: "daily"; hour: number; minute: number; timeZone?: string }
  | {
      type: "weekly";
      weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6;
      hour: number;
      minute: number;
      timeZone?: string;
    }
  | { type: "interval"; minutes: number }
  // Day 1-31 of each month. In a shorter month, a day past its end runs on the
  // month's last day.
  | {
      type: "monthly";
      day: number;
      hour: number;
      minute: number;
      timeZone?: string;
    }
  // No clock: the job runs only from Run now and from webhooks.
  | { type: "none" };

// Permission modes available for cronjobs. Subset of each backend's full set:
// modes that block on human approval would hang forever in an unattended run.
//   Claude: "bypassPermissions" (auto-allow all)
//   Codex:  "never" (no approval prompts; pairs with the sandbox setting)
// agentType selects which subset is legal at validation time.
//
// Note: Claude's "auto" mode IS NOT supported for cron. With the Backend
// abstraction in place, ClaudeSession always installs `canUseTool`, which
// routes approval decisions through the agent /resolve mechanism - cron
// has no resolver, so an "auto" classifier mismatch would hang the run
// until the 30-minute hard timeout. Legacy cronjobs persisted with
// `permissionMode: "auto"` get coerced to `bypassPermissions` on load.
export type CronjobPermissionMode = "bypassPermissions" | "never";

// modelFamily is typed as `string` across all backends: Claude uses ModelFamily
// slugs, Codex uses app-server model ids, and OpenCode uses provider/model ids.
// Validation happens server-side per agentType.
export type CronjobModel = string;

// Where a fire goes. Absent on a job = a fresh session (the only kind before
// targets existed). An agent target sends the prompt to that agent as a
// message from the schedule; no session runs.
export type CronjobTarget = { kind: "agent"; agentId: string };

// The longest command a command job may carry.
export const CRONJOB_COMMAND_MAX = 8000;

export interface Cronjob {
  id: string; // 8-char hex
  name: string; // free text, not unique
  schedule: Schedule;
  prompt: string; // first user message at each fire
  target?: CronjobTarget;
  // A command job (task ab6851f2): each fire runs this shell command in cwd,
  // with no model, and messages the target agent only when the command
  // prints something, exits non-zero, times out or cannot start. Set only
  // together with an agent target; prompt, when not empty, heads the message.
  command?: string;
  cwd: string;
  agentType: AgentBackendType;
  modelFamily: CronjobModel;
  effort: EffortLevel;
  permissionMode: CronjobPermissionMode;
  codexSandbox?: CodexSandboxMode; // Codex only; undefined → backend default
  enabled: boolean;
  createdBy: string; // Actor that created the record (agent name or user name)
  // The agent that created the job, when an agent did. A manager transfer
  // moves the job with this agent (task 6a9deaba). Absent on jobs a member
  // made and on jobs made before the field existed.
  createdByAgentId?: string;
  // Identity reference used for per-user env at fire time. `username` is a
  // display snapshot that can go stale across renames; `userId` is the
  // stable handle for env / ownership lookups. Both null for legacy
  // unowned cronjobs.
  userId: string | null;
  username: string | null; // Human member this record is on behalf of
  // The room whose members may see this job. Absent = no room: the maker and
  // office owners only. Records written before rooms carried no roomId and
  // load as no room.
  roomId?: string;
  createdAt: number;
  lastFireAt: number | null;
  // null exactly when the schedule is "none".
  nextFireAt: number | null;
  // A run stopped by a usage limit that resets at this time: the next
  // scheduled fire is the first slot at or after it (task 420faed7). Dropped
  // at a fire at or after it, and when a member changes the schedule or
  // turns the job on.
  limitWaitUntil?: number;
  // A run on the office sign-in while the member's fallback was on
  // (CronjobRun.officeFallback) stopped by the office's usage limit, which
  // resets at this time. Holds the next fire only while the fallback covers
  // the job. Dropped as limitWaitUntil is, and when the engine or the model
  // changes.
  officeLimitWaitUntil?: number;
  // How often it got another OS user, or lost a folder that its OS user may
  // not use (absent: never). The server's own count: a run of an older count
  // takes no follow-up and no edit.
  hostChanges?: number;
}

// A cronjob as its viewer receives it. canManage is the run/edit/delete
// authority, which read access alone never grants.
export type CronjobListWire = Cronjob & { canManage: boolean };

export type CronjobRunStatus =
  "running" | "completed" | "failed" | "timed_out" | "skipped";
export type CronjobRunTrigger = "scheduled" | "manual" | "webhook";

export interface CronjobRun {
  id: string; // 8-char hex
  cronjobId: string;
  cronjobName: string; // denormalized so deleted-cronjob runs still display
  trigger: CronjobRunTrigger;
  // A scheduled row (a run or a skip): the job's nextFireAt that the tick
  // fired. The boot skips a slot that has its row (startCronjobScheduler).
  slotAt?: number;
  status: CronjobRunStatus;
  startedAt: number;
  endedAt: number | null;
  errorReason: string | null;
  // errorReason as a catalog message, for each reader's language. Absent
  // when the reason is plain text, and on rows written before it existed.
  errorReasonMessage?: LogPart[];
  promptSnapshot: string;
  agentTypeSnapshot: AgentBackendType;
  modelFamilySnapshot: CronjobModel;
  effortSnapshot: EffortLevel;
  cwdSnapshot: string;
  permissionModeSnapshot: CronjobPermissionMode;
  codexSandboxSnapshot?: CodexSandboxMode;
  rootSessionId: string; // first session id created at fire time
  // Leaf of the fork chain - equals rootSessionId for un-forked runs. Tracked
  // separately from rootSessionId so loadRunLogWithAncestors can walk back from
  // the leaf when the user has edited a message and forked. Optional for
  // backwards compatibility with runs persisted before resume support landed.
  currentSessionId?: string;
  previewText: string; // last assistant text block, truncated ~120 chars
  // Set on manual fires only (run_cronjob_now) - captures the user that
  // triggered the run so the UI can show "Manually triggered by Nil".
  // Scheduled fires leave this undefined.
  triggeredBy?: string;
  // Set on webhook fires only: the hook and the delivery row that started
  // the run.
  webhook?: { webhookId: string; webhookName: string; deliveryRowId: string };
  // Set on a fire of an agent-target job: the agent and its name at fire time.
  // Such a run has no session and no transcript.
  targetAgentSnapshot?: { agentId: string; agentName: string };
  // Set on a fire of a command job: the command, and its result once it
  // ended (absent when it could not start).
  commandSnapshot?: string;
  commandResult?: CronjobCommandResult;
  // The run uses the office sign-in: at its start its member's own sign-in
  // was at its usage limit (server/provider-fallback.ts). Claude and Codex
  // sessions only. A follow-up or an edit stays there.
  officeFallback?: true;
  // The schedule's hostChanges at the start of the run.
  hostChanges?: number;
  // What holds the row while it says running, for the boot after a cut
  // (server/cronjob-restart.ts): the run's own work, the same after it went on
  // once, or a follow-up or an edit. Absent on rows of older versions and of a
  // copied office: such a run only ends.
  turn?: "first" | "continued" | "followUp";
  // When a stop of the server cut the run. Absent after a crash.
  cutAt?: number;
}

// How a command job's command ended. output is the tail of stdout and
// stderr, escape codes removed and secrets masked.
export interface CronjobCommandResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
}

// Whether a job runs a process in its folder: a session job, or a command
// job. A job that only messages an agent does not. Every folder, mode and
// pack check of a schedule reads this.
export function runsInFolder(
  job: Pick<Cronjob, "target" | "command">,
): boolean {
  return !job.target || job.command !== undefined;
}

// Cronjob runs piggy-back on the LogEntry.agentId routing by using a
// "cronrun-<runId>" prefix as a synthetic stream id. Entries written for a run
// carry this in `agentId` so the existing client-side Map<streamId, entries>
// routing works unchanged.
export function cronjobRunStreamId(runId: string): string {
  return `cronrun-${runId}`;
}

export function runIdOfStream(streamId: string): string | null {
  return streamId.startsWith("cronrun-") ? streamId.slice(8) : null;
}

// A clock time names its zone when it has one (task 2f7ee072).
export function humanizeSchedule(s: Schedule): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  const time = (c: { hour: number; minute: number; timeZone?: string }) =>
    `${pad(c.hour)}:${pad(c.minute)}${c.timeZone ? ` ${c.timeZone}` : ""}`;
  if (s.type === "daily") return `Daily at ${time(s)}`;
  if (s.type === "weekly") {
    const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return `Weekly ${weekdays[s.weekday]} at ${time(s)}`;
  }
  if (s.type === "monthly") return `Monthly on day ${s.day} at ${time(s)}`;
  if (s.type === "none") return "On demand";
  if (s.minutes < 60) return `Every ${s.minutes}m`;
  if (s.minutes % 60 === 0) return `Every ${s.minutes / 60}h`;
  return `Every ${Math.floor(s.minutes / 60)}h${s.minutes % 60}m`;
}
