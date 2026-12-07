// The limits on a schedule an ordinary agent made (task c4233bfd): the job may
// not reach more than the agent itself, in permission mode or in folder. The
// cron handlers check it on the agent's writes and triggers, and the cronjob
// manager at every run start of such a job. The room is visibility only, so
// the handlers check it apart, and only where a request sets it.

import { realpathSync } from "fs";
import { sep } from "path";
import {
  CODEX_DEFAULT_SANDBOX,
  type AgentInfo,
  runsInFolder,
  type CodexSandboxMode,
  type Cronjob,
} from "../shared/types.ts";
import { resolveCwd } from "./cwd-utils.ts";
import { memberFolderHost, resolveAgentCwd } from "./agent-folder.ts";
import { sameAgentHost } from "./member-os-users.ts";
import { belowStandard } from "../shared/agent-access.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import type { PolicyFailure } from "./policy/core.ts";
import {
  isPolicyFailure,
  scheduleAllowed,
  scheduleFailureOf,
  scheduleLimitRequest,
  scheduleMakerRequest,
} from "./policy/schedules.ts";

export type ScheduleLimitJob = Pick<
  Cronjob,
  "agentType" | "codexSandbox" | "cwd" | "target"
> &
  Partial<Pick<Cronjob, "command">>;

export type ScheduleLimitAgent = Pick<
  AgentInfo,
  "agentType" | "permissionMode" | "codexSandbox" | "cwd" | "access"
>;

// The agent that made a schedule, as the limits on its runs read it: a live
// agent, or a killed one's settings when it was killed.
export type ScheduleMaker = ScheduleLimitAgent &
  Pick<AgentInfo, "name"> & { userId: string | null };

// What a run start checks a schedule against (task 84233109): "ordinary" its
// maker's limits; "exempt" none, for a privileged maker, live or killed;
// "unknown" refuses the run, for a maker that is neither live nor killed
// with a record of its settings.
export type ScheduleMakerLimits =
  | { kind: "ordinary"; maker: ScheduleMaker }
  | { kind: "exempt" }
  | { kind: "unknown" };

// The API error code of a refusal.
export const SCHEDULE_EXCEEDS_AGENT = "schedule_exceeds_agent";

export const SCHEDULE_ROOM_REFUSAL =
  "A schedule you make must be in your own room or in no room.";

// How much a run reaches without asking: 3 full access, 2 writes in its
// folder, 1 reads only, 0 asks or is gated, so it cannot run unattended.
type Reach = 0 | 1 | 2 | 3;

// A missing sandbox runs as CODEX_DEFAULT_SANDBOX.
function sandboxReach(sandbox: CodexSandboxMode | undefined): Reach {
  const mode = sandbox ?? CODEX_DEFAULT_SANDBOX;
  if (mode === "danger-full-access") return 3;
  if (mode === "read-only") return 1;
  return 2;
}

type AgentMode = Pick<
  AgentInfo,
  "agentType" | "permissionMode" | "codexSandbox"
>;

function agentReach(agent: AgentMode): Reach {
  if (agent.agentType === "codex")
    return agent.permissionMode === "never"
      ? sandboxReach(agent.codexSandbox)
      : 0;
  // Claude "auto" still has a classifier that stops risky actions, and a
  // Claude schedule always runs with bypassPermissions.
  return agent.permissionMode === "bypassPermissions" ? 3 : 0;
}

// A Claude or OpenCode schedule always runs with bypassPermissions
// (validateCronjobPermissionMode); a Codex one runs in its sandbox. A command
// job runs a shell with nobody present, whatever session fields it carries.
function jobReach(job: ScheduleLimitJob): Reach {
  if (job.command !== undefined) return 3;
  return job.agentType === "codex" ? sandboxReach(job.codexSandbox) : 3;
}

// Whether the agent may make any schedule: a privileged agent always, an
// ordinary one when its mode runs without approvals. Decides the schedule
// line of the system prompt.
// An agent below Standard makes none: it has no tool for it.
export function agentMakesSchedules(
  agent: AgentMode & Pick<AgentInfo, "privileged" | "access">,
): boolean {
  if (agent.access && belowStandard(agent.access)) return false;
  return agent.privileged === true || agentReach(agent) > 0;
}

export type ScheduleLimitBreach = "access" | "mode" | "folder";

// A breach, null when the job is within its maker's limits, or a policy
// core failure: the limits made no choice, which no caller reads as allowed.
export type ScheduleLimitAnswer = ScheduleLimitBreach | null | PolicyFailure;

// What schedule.limit reads before the folder: whether the maker is below
// Standard, both reaches, and whether the job runs in a folder.
function limitHead(job: ScheduleLimitJob, agent: ScheduleLimitAgent) {
  const below = !!agent.access && belowStandard(agent.access);
  const runs = runsInFolder(job);
  const head = {
    below,
    runs,
    agentReach: agentReach(agent),
    jobReach: jobReach(job),
  };
  // The folder and the host are read only when they can decide, as before:
  // not for a maker below Standard, a job that runs in no folder, or a job
  // that reaches more than its maker.
  return {
    ...head,
    readFolder: !below && runs && head.jobReach <= head.agentReach,
  };
}

// Cedar's answer on the facts (schedule.limit), and the breach the old
// order names for a deny: access, mode, then folder.
function limitAnswer(
  head: ReturnType<typeof limitHead>,
  job: ScheduleLimitJob,
  sameHost: boolean,
  folderInside: boolean,
): ScheduleLimitAnswer {
  const answer = scheduleAllowed(
    scheduleLimitRequest(
      { belowStandard: head.below, agentReach: head.agentReach },
      {
        runsInFolder: head.runs,
        isCommand: job.command !== undefined,
        jobReach: head.jobReach,
        sameHost,
        folderInside,
      },
    ),
  );
  if (answer === true) return null;
  const failure = scheduleFailureOf(answer);
  if (failure) return failure;
  if (head.below) return "access";
  if (head.runs && head.jobReach > head.agentReach) return "mode";
  return "folder";
}

// Where the job reaches more than the agent, else null. For an agent that
// runs as the office user: scheduleLimitBreachFor picks the host.
export function scheduleLimitBreach(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  realpath: (path: string) => string = realpathSync,
): ScheduleLimitAnswer {
  const head = limitHead(job, agent);
  return limitAnswer(
    head,
    job,
    head.readFolder,
    head.readFolder && folderInside(job.cwd, agent.cwd, realpath),
  );
}

// scheduleLimitBreach on the host of the agent's manager (`agentUserId`):
// an isolated member's folders resolve as the member, through their runner.
// A job owned on another host than the agent's is refused ("folder"): the
// two cannot share a folder (member-os-user-design.md 2.4).
export async function scheduleLimitBreachFor(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  jobUserId: string | null,
  agentUserId: string | null,
): Promise<ScheduleLimitAnswer> {
  const inside = await scheduleFolderAnswerFor(
    job,
    agent,
    jobUserId,
    agentUserId,
  );
  const answer = scheduleLimitAnswerWith(
    job,
    agent,
    jobUserId,
    agentUserId,
    inside,
  );
  // The folder was read whenever the limits read it.
  if (answer === "folderUnread")
    throw new Error("schedule limits: the folder answer is missing");
  return answer;
}

// Whether the limits on `agent` read the job's folder, and on one host:
// only then is the folder answer read.
function readsFolderOn(
  head: ReturnType<typeof limitHead>,
  jobUserId: string | null,
  agentUserId: string | null,
): boolean {
  return head.readFolder && sameAgentHost(jobUserId, agentUserId);
}

// The folder answer scheduleLimitBreachFor reads: whether the job's folder
// is inside the agent's, through the host of the agent's manager. Undefined
// when the limits do not read the folder.
export async function scheduleFolderAnswerFor(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  jobUserId: string | null,
  agentUserId: string | null,
): Promise<boolean | undefined> {
  if (!readsFolderOn(limitHead(job, agent), jobUserId, agentUserId))
    return undefined;
  return folderInsideFor(job.cwd, agent.cwd, agentUserId);
}

// scheduleLimitBreachFor with the folder answer given (`inside`, from
// scheduleFolderAnswerFor), so it is sync: the recheck of a run start after
// its last await. "folderUnread" when the limits now read the folder and
// `inside` is undefined.
export function scheduleLimitAnswerWith(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  jobUserId: string | null,
  agentUserId: string | null,
  inside: boolean | undefined,
): ScheduleLimitAnswer | "folderUnread" {
  const head = limitHead(job, agent);
  const sameHost = readsFolderOn(head, jobUserId, agentUserId);
  if (head.readFolder && !sameHost)
    console.error(
      `[schedule-limits] a job of ${jobUserId ?? "no member"} and an agent of ${agentUserId ?? "no member"} run as different OS users; refused`,
    );
  if (sameHost && inside === undefined) return "folderUnread";
  return limitAnswer(head, job, sameHost, sameHost && inside === true);
}

// Whether `dir` is `agentDir` or inside it; both already resolved.
export function insideResolved(dir: string, agentDir: string): boolean {
  return (
    dir === agentDir ||
    dir.startsWith(agentDir.endsWith(sep) ? agentDir : agentDir + sep)
  );
}

// Whether `cwd` is the agent's folder or a folder inside it. `realpath`
// resolves both, so a symlink that points out is outside; a folder that does
// not exist is outside too. Also the spawn limit (server/spawn-agent-limits.ts).
export function folderInside(
  cwd: string,
  agentCwd: string,
  realpath: (path: string) => string = realpathSync,
): boolean {
  let dir: string;
  let agentDir: string;
  try {
    dir = realpath(resolveCwd(cwd));
    agentDir = realpath(resolveCwd(agentCwd));
  } catch {
    return false;
  }
  return insideResolved(dir, agentDir);
}

// folderInside on the host of `userId`: for an isolated member, `~` is their
// home and both paths resolve through their runner, as the member. A host
// that is not ready or a runner error is outside, never the office's
// realpath.
export async function folderInsideFor(
  cwd: string,
  agentCwd: string,
  userId: string | null,
): Promise<boolean> {
  const host = memberFolderHost(userId);
  if (!host) return folderInside(cwd, agentCwd);
  try {
    const dir = await host.fs.realpath(resolveAgentCwd(cwd, userId));
    const agentDir = await host.fs.realpath(resolveAgentCwd(agentCwd, userId));
    return insideResolved(dir, agentDir);
  } catch {
    return false;
  }
}

// The maker check of an ordinary agent's schedule (schedule.maker): "room"
// when `roomId` names a room that is not the agent's, "access" when the
// agent is below Standard (the old order), null when it may, or a failure.
export function scheduleMakerAnswer(
  agent: Pick<ScheduleLimitAgent, "access"> & { roomId?: string },
  roomId?: string,
): "room" | "access" | null | PolicyFailure {
  const below = !!agent.access && belowStandard(agent.access);
  const roomGiven = roomId !== undefined && roomId !== "";
  const sameRoom = roomGiven && roomId === agent.roomId;
  const answer = scheduleAllowed(
    scheduleMakerRequest(below, roomGiven, sameRoom),
  );
  if (answer === true) return null;
  const failure = scheduleFailureOf(answer);
  if (failure) return failure;
  return roomGiven && !sameRoom ? "room" : "access";
}

// The refusal reason of an agent below Standard, which makes no schedule
// whatever the job, else null, or a failure: the sync head of
// scheduleExceedsAgentFor.
export function scheduleAccessRefusal(
  agent: Pick<ScheduleLimitAgent, "access">,
): string | null | PolicyFailure {
  const answer = scheduleMakerAnswer(agent);
  return answer === "access" ? accessRefusalText() : answer;
}

// The refusal reason for the agent that asks, else null.
export function scheduleExceedsAgent(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  realpath: (path: string) => string = realpathSync,
): string | null | PolicyFailure {
  return scheduleExceedsText(scheduleLimitBreach(job, agent, realpath), job);
}

// scheduleExceedsAgent on the host of the agent's manager
// (scheduleLimitBreachFor).
export async function scheduleExceedsAgentFor(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  jobUserId: string | null,
  agentUserId: string | null,
): Promise<string | null | PolicyFailure> {
  return scheduleExceedsText(
    await scheduleLimitBreachFor(job, agent, jobUserId, agentUserId),
    job,
  );
}

// The refusal text of an agent below Standard.
export function scheduleAccessText(): string {
  return accessRefusalText();
}

function accessRefusalText(): string {
  return "An agent below Standard cannot make or run a schedule.";
}

function scheduleExceedsText(
  breach: ScheduleLimitAnswer,
  job: ScheduleLimitJob,
): string | null | PolicyFailure {
  if (isPolicyFailure(breach)) return breach;
  if (breach === "access") return accessRefusalText();
  if (breach === "mode")
    return job.agentType === "codex"
      ? "A schedule runs with nobody present, so a Codex schedule has no approvals in its sandbox. Only an agent with that access can make one or run one it made: Codex in never with the same sandbox or a wider one, or bypassPermissions. Ask the member to create it on the Schedules tab of the Automations page, or to give you that mode."
      : "A schedule runs with nobody present, so a Claude or OpenCode schedule has full permissions. Only an agent with full permissions can make one or run one it made: bypassPermissions, or Codex in never with danger-full-access. Ask the member to create it on the Schedules tab of the Automations page, or to give you that mode.";
  if (breach === "folder")
    return "A schedule you make must run in your working folder or a folder inside it.";
  return null;
}

// The reason a run start was refused, for the member who reads the run.
export function scheduleRunRefusal(
  breach: "access" | "mode" | "folder",
  maker: Pick<AgentInfo, "name" | "agentType">,
  job: ScheduleLimitJob,
): LogMessage {
  const agent = maker.name;
  if (breach === "access")
    return msg("systemEntries.scheduleRun.limit.access", { agent });
  if (breach === "folder")
    return msg("systemEntries.scheduleRun.limit.folder", { agent });
  // One key per remedy, so no translated mode name goes into a sentence.
  if (maker.agentType !== "codex")
    return msg("systemEntries.scheduleRun.limit.modeBypass", { agent });
  return job.agentType === "codex"
    ? msg("systemEntries.scheduleRun.limit.modeCodexSandbox", { agent })
    : msg("systemEntries.scheduleRun.limit.modeCodexFull", { agent });
}
