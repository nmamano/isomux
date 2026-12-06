// The TS schedule limits as they decided before the switch (task 00d83732,
// slice 14b), copied verbatim from main 900be11c
// (server/cron-agent-limits.ts) apart from names: the reaches,
// breachBeforeFolder, scheduleLimitBreach, scheduleLimitBreachFor,
// folderInside, scheduleAccessRefusal, the texts, and the room arm of
// ownScheduleMaker (server/routes/handlers/cron.ts). belowStandard,
// runsInFolder, resolveCwd and CODEX_DEFAULT_SANDBOX are inlined.
// scheduleLimitBreachFor takes the host answer and the runner's folder
// answer as functions (sameAgentHost and folderInsideFor need a live
// office). TEST ONLY: no production file imports it, and it imports types
// only (and node's fs, os and path). It is the oracle of the schedule grid.
// A later change to a schedule rule edits rules/schedule.cedar and this copy
// in the same commit.

import { realpathSync } from "fs";
import { homedir } from "os";
import { resolve, sep } from "path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  AgentInfo,
  CodexSandboxMode,
  Cronjob,
} from "../../shared/types.ts";

export type ScheduleLimitJob = Pick<
  Cronjob,
  "agentType" | "codexSandbox" | "cwd" | "target"
> &
  Partial<Pick<Cronjob, "command">>;

export type ScheduleLimitAgent = Pick<
  AgentInfo,
  "agentType" | "permissionMode" | "codexSandbox" | "cwd" | "access"
>;

// shared/agent-access.ts belowStandard, copied.
const AGENT_ACCESS_STOPS = [
  "chat",
  "office",
  "folder",
  "web",
  "standard",
  "privileged",
] as const;
function belowStandard(access: AgentAccess): boolean {
  return (
    AGENT_ACCESS_STOPS.indexOf(access) < AGENT_ACCESS_STOPS.indexOf("standard")
  );
}

// shared/types.ts runsInFolder and CODEX_DEFAULT_SANDBOX, copied.
function runsInFolder(job: Pick<Cronjob, "target" | "command">): boolean {
  return !job.target || job.command !== undefined;
}
const CODEX_DEFAULT_SANDBOX: CodexSandboxMode = "danger-full-access";

// server/cwd-utils.ts resolveCwd, copied.
function resolveCwd(cwd: string): string {
  if (cwd.startsWith("~/")) return resolve(homedir(), cwd.slice(2));
  if (cwd === "~") return homedir();
  return resolve(cwd);
}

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

export type ScheduleLimitBreach = "access" | "mode" | "folder";

// The breach found before the folder, or "check folder" when only the folder
// is left to compare.
function breachBeforeFolder(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
): ScheduleLimitBreach | null | "check folder" {
  // A job runs as its own run, with a shell: an agent below Standard reaches
  // less than any job.
  if (agent.access && belowStandard(agent.access)) return "access";
  // A job that only messages an agent runs nothing: its mode and folder are
  // never used.
  if (!runsInFolder(job)) return null;
  if (jobReach(job) > agentReach(agent)) return "mode";
  return "check folder";
}

// Where the job reaches more than the agent, else null. For an agent that
// runs as the office user: scheduleLimitBreachFor picks the host.
export function frozenScheduleLimitBreach(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  realpath: (path: string) => string = realpathSync,
): ScheduleLimitBreach | null {
  const before = breachBeforeFolder(job, agent);
  if (before !== "check folder") return before;
  return folderInside(job.cwd, agent.cwd, realpath) ? null : "folder";
}

// scheduleLimitBreach on the host of the agent's manager (`agentUserId`):
// an isolated member's folders resolve as the member, through their runner.
// A job owned on another host than the agent's is refused ("folder"): the
// two cannot share a folder (member-os-user-design.md 2.4).
export async function frozenScheduleLimitBreachFor(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  jobUserId: string | null,
  agentUserId: string | null,
  sameAgentHost: (a: string | null, b: string | null) => boolean,
  folderInsideFor: (
    cwd: string,
    agentCwd: string,
    userId: string | null,
  ) => Promise<boolean>,
): Promise<ScheduleLimitBreach | null> {
  const before = breachBeforeFolder(job, agent);
  if (before !== "check folder") return before;
  if (!sameAgentHost(jobUserId, agentUserId)) {
    console.error(
      `[schedule-limits] a job of ${jobUserId ?? "no member"} and an agent of ${agentUserId ?? "no member"} run as different OS users; refused`,
    );
    return "folder";
  }
  return (await folderInsideFor(job.cwd, agent.cwd, agentUserId))
    ? null
    : "folder";
}

// Whether `dir` is `agentDir` or inside it; both already resolved.
function insideResolved(dir: string, agentDir: string): boolean {
  return (
    dir === agentDir ||
    dir.startsWith(agentDir.endsWith(sep) ? agentDir : agentDir + sep)
  );
}

// Whether `cwd` is the agent's folder or a folder inside it. `realpath`
// resolves both, so a symlink that points out is outside; a folder that does
// not exist is outside too. Also the spawn limit (server/spawn-agent-limits.ts).
function folderInside(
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

// The refusal reason of an agent below Standard, which makes no schedule
// whatever the job, else null: the sync head of scheduleExceedsAgentFor.
export function frozenScheduleAccessRefusal(
  agent: Pick<ScheduleLimitAgent, "access">,
): string | null {
  return agent.access && belowStandard(agent.access)
    ? accessRefusalText()
    : null;
}

function accessRefusalText(): string {
  return "An agent below Standard cannot make or run a schedule.";
}

function scheduleExceedsText(
  breach: ScheduleLimitBreach | null,
  job: ScheduleLimitJob,
): string | null {
  if (breach === "access") return accessRefusalText();
  if (breach === "mode")
    return job.agentType === "codex"
      ? "A schedule runs with nobody present, so a Codex schedule has no approvals in its sandbox. Only an agent with that access can make one or run one it made: Codex in never with the same sandbox or a wider one, or bypassPermissions. Ask the member to create it on the Schedules tab of the Automations page, or to give you that mode."
      : "A schedule runs with nobody present, so a Claude or OpenCode schedule has full permissions. Only an agent with full permissions can make one or run one it made: bypassPermissions, or Codex in never with danger-full-access. Ask the member to create it on the Schedules tab of the Automations page, or to give you that mode.";
  if (breach === "folder")
    return "A schedule you make must run in your working folder or a folder inside it.";
  return null;
}

// routes/handlers/cron.ts ownScheduleMaker, its room and access arms: the
// text of the 403, or null.
const SCHEDULE_ROOM_REFUSAL =
  "A schedule you make must be in your own room or in no room.";
export function frozenOwnScheduleMakerRefusal(
  limits: Pick<ScheduleLimitAgent, "access"> & { roomId: string },
  roomId: string | undefined,
): string | null {
  if (roomId !== undefined && roomId !== "" && roomId !== limits.roomId)
    return SCHEDULE_ROOM_REFUSAL;
  return frozenScheduleAccessRefusal(limits);
}

// cron-agent-limits.ts scheduleExceedsAgent, copied: the whole answer.
export function frozenScheduleExceedsAgent(
  job: ScheduleLimitJob,
  agent: ScheduleLimitAgent,
  realpath: (path: string) => string = realpathSync,
): string | null {
  return scheduleExceedsText(
    frozenScheduleLimitBreach(job, agent, realpath),
    job,
  );
}
