// What a CronjobManager takes from the outside, and the events it emits.
import type { OfficeLoginSync } from "./office-login-sync.ts";
import type { LogText } from "../shared/i18n/log-message.ts";
import type { FailureNotice } from "./cronjob-failure-notice.ts";
import type { OpenCodeOutages } from "./opencode-outages.ts";
import type { AgentMcpServer } from "./mcp-servers.ts";
import type {
  AgentBackendType,
  Cronjob,
  CronjobRun,
  LogEntry,
} from "../shared/types.ts";
import type {
  DeliverToAgent,
  MemberLimitCheck,
  RunCommand,
} from "./cron-agent-fire.ts";
import type { MemoryScopeRef } from "./memory-store.ts";
import type { Backend } from "./backends/types.ts";
import type {
  buildEnvForUserId as defaultResolveEnv,
  environmentSourceKeyForUserId as defaultResolveEnvironmentKey,
  environmentSourceRevisionForUserId as defaultResolveEnvironmentRevision,
} from "./env-loader.ts";
import type { ScheduleFallback } from "./provider-fallback.ts";
import type { getUserByName as defaultResolveUser } from "./users.ts";
import type * as cronPersistence from "./cronjob-persistence.ts";

export type CronjobEvent =
  | { type: "cronjob_added"; cronjob: Cronjob }
  // `previous` rides an edit, which can move the job between rooms; the
  // per-recipient delta needs who could see it before.
  | { type: "cronjob_updated"; cronjob: Cronjob; previous?: Cronjob }
  // The removed record, so the delta knows who could see it.
  | { type: "cronjob_deleted"; id: string; cronjob: Cronjob }
  | { type: "cronjobs_prompt_updated"; value: string | null }
  | { type: "cronjob_run_updated"; run: CronjobRun }
  // jobId routes a live run entry to the sockets that may see the job.
  | { type: "log_entry"; entry: LogEntry; jobId: string }
  | { type: "clear_logs"; agentId: string };

// The cron persistence surface, named and derived from the cronjob-persistence
// module so it cannot drift from the real functions. (Consistent with the
// ReturnType choice for the public surface; flagged in the handoff note.)
export type CronPersistence = typeof cronPersistence;

export interface CronClock {
  now(): number;
}

export interface CronScheduler {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
}

export interface CronjobManagerDeps {
  // Backend resolver (production: getBackend). Run sessions flow through this,
  // making FakeBackend injectable.
  resolveBackend: (agentType: AgentBackendType) => Backend;
  // Per-run env resolution (production: buildEnvForUserId from env-loader).
  resolveEnv: typeof defaultResolveEnv;
  // The office sign-in in isolated members' own space
  // (server/office-login-sync.ts). Defaults to the office's; tests inject it.
  officeLoginSync?: OfficeLoginSync;
  resolveEnvironmentKey: typeof defaultResolveEnvironmentKey;
  resolveEnvironmentRevision: typeof defaultResolveEnvironmentRevision;
  // The remote MCP servers a run of this member gets (production:
  // server/mcp-servers.ts). None when omitted.
  resolveMcpServers?: (userId: string | null | undefined) => AgentMcpServer[];
  // What the start of a run waits for before it (production: mcpStartWait
  // of server/mcp-servers.ts). Null: nothing.
  mcpStartWait?: (userId: string | null | undefined) => Promise<void> | null;
  // The skill folders of a member's OpenCode server (the agent manager's,
  // so a run passes the same list as the member's agent sessions).
  // Undefined keeps the list the server has.
  resolveOpenCodeSkillPaths?: (
    userId: string | null | undefined,
  ) => string[] | undefined;
  // The member skill folder a Claude or Codex run gets (the agent manager's,
  // built now). Null: none (split mode, or the build failed).
  resolveSkillFolder?: (
    agentType: "claude" | "codex",
    userId: string | null | undefined,
  ) => string | null;
  // The launch env and environment revision of a member's OpenCode server
  // (the agent manager's, so a run starts the server as the member's agents
  // do). Omitted: the member's env and environment revision.
  resolveOpenCodeLaunch?: (userId: string | null | undefined) => {
    env: Record<string, string | undefined> | undefined;
    environmentRevision: string;
  };
  // The fallback to the office sign-in (the agent manager's, so a member's
  // schedules follow the state of their agents). Omitted: no fallback.
  signInFallback?: ScheduleFallback;
  // Owner lookup for env/identity (production: getUserByName).
  resolveUser: typeof defaultResolveUser;
  // The whole cron config/run persistence surface, injected as one unit.
  persistence: CronPersistence;
  // Time + scheduling seams so schedule-firing tests are deterministic.
  clock: CronClock;
  scheduler: CronScheduler;
  // Event sink. Optional at construction (default noop); isomux-office.ts registers the
  // real WS-broadcast sink via onCronjobEvent() after construction.
  eventSink?: (e: CronjobEvent) => void;
  // Memory render seam for the cron system prompt (production:
  // memoryStore.renderForPromptMulti). Injected so buildCronjobSystemPrompt stays
  // off real state in tests; default (omitted) renders no memory.
  renderMemoryForPrompt?: (refs: readonly MemoryScopeRef[]) => string | null;
  // Why a run of this job may not start (server/cron-agent-limits.ts): a job
  // whose live maker agent is ordinary and now reaches less than the job.
  // Null to start. A refusal makes a failed run, like a missing folder.
  // Omitted: no limit.
  limitRefusal?: (job: Cronjob) => LogText | null;
  // Company sign-in paused the job's member: the tick starts no run of the job.
  // Run now and a webhook of another member still do. Omitted: nobody is.
  memberPaused?: (userId: string) => boolean;
  // Why a follow-up turn may not resume a run of this job (the CURRENT job
  // record): the owner's permission pack allows no session at Standard.
  // Checked after the last await of the resume, before its session starts.
  // Omitted: no check.
  resumeRefusal?: (job: Cronjob) => LogText | null;
  // True once the server is stopping (production: serverStopping, which
  // never resets; a test sets its own). An isolated member's run that waits
  // for its checks starts nothing then.
  isStopping?: () => boolean;
  // limitRefusal for a job of an isolated member, whose folders resolve
  // through their runner, with its recheck (MemberLimitCheck). Omitted: no
  // limit.
  memberLimitCheck?: (job: Cronjob) => Promise<MemberLimitCheck>;
  // An isolated member's run: their skill folder for the run's engine,
  // built before the start (within the build's time bound). False when they
  // get none. Omitted: nothing to wait for.
  prepareSkillFolder?: (
    agentType: AgentBackendType,
    userId: string | null | undefined,
  ) => Promise<boolean>;
  // Starts the command of a command job (production: the terminal panel's
  // shell and environment for the job's member, through the member's host,
  // with TERM=dumb). Rejects when the command cannot start; `done` resolves
  // when it ends. Omitted: every command fire fails to start.
  runCommand?: RunCommand;
  // Sends `text` to the agent target of `job` as a message from the schedule
  // (production: isomux-office.ts). Checks the job owner's reach to the agent
  // again, and with `recheck` the run start's limits (DeliverToAgent).
  deliverToAgent?: DeliverToAgent;
  // An unattended run failed and a notice is due (cronjob-failure-notice.ts):
  // production sends it to the agent that made the job, else opens an ask
  // for its member. False: the notice could not be saved, and the manager
  // tries it again at the next tick. onCard: the member's shared card tells
  // this failure, so no ask opens. Omitted: nobody is told.
  reportFailure?: (
    job: Cronjob,
    notice: FailureNotice,
    onCard: boolean,
  ) => boolean | void;
  // A run of the job completed, or the member's shared card tells its
  // failure: production closes the member's failure ask. Omitted: nothing.
  clearFailure?: (job: Cronjob) => void;
  // The shared cards for OpenCode causes that stop many schedules at once
  // (server/opencode-outages.ts). Omitted: each schedule tells its own.
  openCodeOutages?: Pick<OpenCodeOutages, "failed" | "works">;
}
