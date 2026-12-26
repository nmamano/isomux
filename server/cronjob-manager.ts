import { PROCESS_STOP_DEATH_MS, processStopLine } from "./process-stop-text.ts";
import { companyAllows } from "./company-sign-in/accounts.ts";
import type { ProcessStop } from "./process-guard.ts";
import {
  claudeConfigRoot,
  claudeSessionRootIsPinnable,
  resolveClaudeSessionRoot,
  resolveClaudeSessionRootOnHost,
} from "./claude-session-root.ts";
import { noteLoopActivity } from "./event-loop-stall.ts";
import {
  membersOnOfficeClaude,
  officeAuthFor,
  officeLoginSync as sharedOfficeLoginSync,
  prepareOfficeLoginFor,
  type OfficeLoginSync,
} from "./office-login-sync.ts";
import { hostFor, memberHostConnected } from "./member-hosts.ts";
import {
  claudeEnvFilePath,
  claudeVertexKeyFilePath,
} from "./backends/claude/engine-env.ts";
import {
  agentCwdProblem,
  agentHome,
  memberFolderHost,
  resolveAgentCwd,
} from "./agent-folder.ts";
import { serverStopping } from "./server-stop.ts";
import { english } from "./i18n.ts";
import {
  logTextFields,
  msg,
  renderLogText,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { endLeftCommands, leftCommandsWork } from "./left-commands.ts";
import { LocalizedError, errorText } from "./localized-error.ts";
import { usageLimitStoppedText } from "./limit-resume.ts";
import {
  failureStreak,
  noticeDue,
  unattended,
  type FailureNotice,
} from "./cronjob-failure-notice.ts";
import {
  createMcpServerSources,
  mcpServersForUserId,
  type AgentMcpServer,
} from "./mcp-servers.ts";
import {
  billingAccountFor,
  directInputCapped,
  managerCapped,
  memberUsageCap,
  usageCapText,
  type BillingAccount,
} from "./member-usage-cap.ts";
// Cronjob scheduler + per-run backend session lifecycle.
//
// Scheduler tick: every 60s, looks at every enabled cronjob and fires those
// whose nextFireAt has passed. A job with the "none" schedule never fires on
// the clock. Overlap rule: if a *scheduled* run is still in flight for the
// same cronjob, write a "skipped" row instead of firing. Manual "Run now" and
// webhook runs bypass the overlap rule. A slot that came due while the server
// was down fires once on the first tick after boot, however many were missed.
//
// A job with an agent target opens no session: each fire sends the prompt to
// that agent as a message from the schedule (fireToAgent).
//
// Each fire creates a fresh session for the cronjob's selected backend, sends
// the prompt as the first user message,
// consumes the normalized event stream, and broadcasts log entries to the
// UI via the existing event bus. The synthetic "stream id" used for log
// routing is `cronjobRunStreamId(runId)` - this is also the agentId passed
// to the backend so attachments resolve under the run's logs/files dir.
//
// Cron differs from agents in lifecycle: a run is single-turn-then-close,
// not a long-lived session. consumeUntilTurnCompleted() awaits the first
// turn_completed (or error) event, finalizes the run row, and closes the
// session. Resume/edit follow the same one-turn shape.

import { prepareLogEntry } from "./persistence.ts";
import {
  generateCronjobId,
  generateCronjobRunId,
  cronjobRunStreamId,
  runsInFolder,
  MIN_INTERVAL_MINUTES,
  type AgentBackendType,
  type Attachment,
  type CodexSandboxMode,
  type Cronjob,
  type CronjobRun,
  type CronjobPermissionMode,
  type CronjobTarget,
  type LogEntry,
  type Schedule,
} from "../shared/types.ts";
import { nextScheduledFire } from "../shared/schedule-next-fire.ts";
import { validTimeZone } from "../shared/time-zone.ts";
import { runWithoutSession } from "./cron-target.ts";
import {
  createCronjobHostHold,
  sessionHostWork,
  type ScheduleHold,
} from "./cronjob-host-hold.ts";
import type { JudgedSchedule } from "./agent-host-move.ts";
import { createRunFiles } from "./cron-run-files.ts";
import {
  fireCommandJob,
  fireToAgentJob,
  startScheduleCommand,
  type AgentFireDeps,
  type DeliverToAgent,
  type FireSlot,
  type MemberLimitCheck,
  type RunCommand,
} from "./cron-agent-fire.ts";
import { cwdProblem, resolveCwd, type CwdProblem } from "./cwd-utils.ts";
import { defuseFileMentions, formatPrefix } from "../shared/identity.ts";
import { errMessage } from "../shared/errors.ts";
import { loadOfficeConfig } from "./persistence.ts";
import {
  addBucket,
  emptyBucket,
  sessionUsageTotal,
  type UsageBucket,
} from "./session-usage.ts";
import { officeAgentHost } from "./agent-host.ts";
import { cronjobPromptCore } from "./cronjob-prompt-core.ts";
import { getBackend as defaultResolveBackend } from "./backends/index.ts";
import { stripOutboundEnvelope } from "./agent-turn.ts";
import {
  editLogUserText,
  locateEditTarget,
  type EditBackendUser,
  type EditLogUser,
} from "./edit-target.ts";
import { FAILED_EDIT_TEXT_KEY } from "../shared/failed-edit.ts";
import {
  managerHiddenLine,
  memorySection,
  ownOsUserLine,
  processIsolationPromptLine,
} from "./system-prompt.ts";
import { hasMemberOsUser, sameAgentHost } from "./member-os-users.ts";
import { assertMemberOpen } from "./member-removal.ts";
import type { IsolationForm } from "./process-isolation.ts";
import { sessionIsolationForm } from "./process-isolation-state.ts";
import { memoryStore, type MemoryScopeRef } from "./memory-store.ts";
import type {
  Backend,
  BackendSession,
  CreateSessionOptions,
  NormalizedEvent,
  SessionAccessOptions,
} from "./backends/types.ts";
import {
  runSplitWriter,
  sumSplits,
  type PersistedSplit,
} from "./usage-split.ts";
import {
  validateCronjobPermissionMode,
  validateModelFamily,
  validateEffort,
  validateCodexSandbox,
} from "./agent-validators.ts";
// buildEnvFor merges process.env with the office env file and the cronjob
// owner's managed personal variables (matches agent-manager's spawn-time env). Cron uses
// the same builder so a user that successfully fetches Codex models with
// their per-user card key / CODEX_HOME via `backends.listModels` gets the
// same env when the cronjob actually fires. Imported from env-loader
// (not agent-manager) to keep cron decoupled from the orchestrator - the
// `cronjob-manager → agent-manager → command-handlers → cronjob-manager`
// cycle is what env-loader exists to break.
import {
  buildEnvForUserId as defaultResolveEnv,
  engineEnvOptions,
  environmentSourceKeyForUserId as defaultResolveEnvironmentKey,
  environmentSourceRevisionForUserId as defaultResolveEnvironmentRevision,
} from "./env-loader.ts";
import { mintRunToken, revokeRunToken } from "./identity/tokens.ts";
import { createUserSendDedupe } from "./user-send-dedupe.ts";
import type { RunSendResult, UserSendAcceptance } from "./internal-types.ts";
import { getUserById, getUserByName as defaultResolveUser } from "./users.ts";
// The cron persistence surface is injected as a whole (see CronPersistence /
// CronjobManagerDeps below). Imported as a namespace so the production factory
// can pass it verbatim and the dep type can be derived from it without drift.
import * as cronPersistence from "./cronjob-persistence.ts";
import {
  runEndFields,
  runStartFields,
  runTransitionPatch,
  type RunEnd,
  type RunTerminalFields,
  turnRunEnd,
  turnStoppedText,
  type RunTransition,
} from "./cronjob-run-state.ts";
import {
  createRunSlots,
  type PreparingRun,
  type RunOwner,
  type SessionRun,
} from "./cronjob-run-slots.ts";
import { createRunEnds, createRunNotices } from "./cronjob-run-ends.ts";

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

// CronjobManager was a singleton function-module (module-level cronjobs /
// cronjobsPrompt / eventHandler + exported functions). It is now an
// instantiable unit: createCronjobManager(deps) owns its collaborators;
// createProductionCronjobManager() (bottom of file) wires today's defaults.
// CronjobManager does NOT own officeState (rooms/agents are AgentManager's);
// its deps are the backend resolver, an event sink, env + user resolution,
// run/config persistence, and a clock + scheduler seam so schedule firing is
// deterministically testable. The factory has no global side effects.

// The cron persistence surface, named and derived from the cronjob-persistence
// module so it cannot drift from the real functions. (Consistent with the
// ReturnType choice for the public surface; flagged in the handoff note.)
export type CronPersistence = typeof cronPersistence;

// The slot a scheduled fire is for (tick): `at` is the job's nextFireAt
// that came due, written on the row as slotAt; `commit` moves the job past
// it. Each fire path calls commit right after the row's write and before it
// announces or starts anything, so a throwing write leaves the slot.
export type { FireSlot };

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
  // tries it again at the next tick. Omitted: nobody is told.
  reportFailure?: (job: Cronjob, notice: FailureNotice) => boolean | void;
  // A run of the job completed: production closes the member's failure
  // ask. Omitted: nothing.
  clearFailure?: (job: Cronjob) => void;
}

// Public surface of a CronjobManager instance, derived from the explicitly
// assembled return object below. (See handoff note re: ReturnType vs a
// hand-written interface.)
export type CronjobManager = ReturnType<typeof createCronjobManager>;

export function createCronjobManager(deps: CronjobManagerDeps) {
  const getBackend = deps.resolveBackend;
  const {
    resolveEnv: buildEnvForUserId,
    resolveEnvironmentKey: environmentSourceKeyForUserId,
    resolveEnvironmentRevision: environmentSourceRevisionForUserId,
    resolveUser: getUserByName,
    clock,
    scheduler,
  } = deps;
  // Bind the injected persistence surface to the same local names the body
  // already uses, so the run/config persistence call sites stay unchanged.
  const {
    loadCronjobs,
    saveCronjobs,
    saveCronjobsOrThrow,
    loadCronjobHistory,
    saveCronjobHistory,
    loadCronjobsPrompt,
    saveCronjobsPrompt,
    migrateCronjobsPromptFromOfficeConfig,
    loadRuns,
    loadRunsStrict,
    saveRuns,
    appendRun,
    updateRun,
    updateRunOrThrow,
    findRun,
    appendRunLog,
    loadRunLog,
    loadRunLogWithAncestors,
    loadRunSessionsMap,
    getRunSessionClaudeConfigDir,
    ensureRunSessionClaudeConfigDir,
    accumulateRunSessionUsage,
    persistRunSessionFork,
    rollRunSessionUsageOnResume,
    setRunRestoredResumeCost,
    listAllCronjobIdsOnDisk,
  } = deps.persistence;

  // The latest Claude resume of each run: an answer of an older one (a
  // replaced session) does not refine the base.
  const restoredCostRolls = new Map<string, symbol>();

  // A save of the job list that moved a job past a slot failed: the file
  // may still name the slot. Each tick retries (a best-effort save of the
  // list does not report its outcome, so only saveSlots clears it). A
  // restart meanwhile finds the slot's row (boot slot check in
  // startCronjobScheduler).
  let slotSaveDirty = false;

  // The save that moves a job past a slot (the tick, a skip, the boot
  // check). A failure is retried at the next tick.
  function saveSlots(): void {
    try {
      saveCronjobsOrThrow(cronjobs);
      slotSaveDirty = false;
    } catch (err) {
      slotSaveDirty = true;
      console.error(
        "Failed to save the next slot of the schedules (retried at the next tick):",
        errMessage(err),
      );
    }
  }

  // One slot per live run (cronjob-run-slots.ts).
  const slots = createRunSlots();
  const { owns, sessionOwner } = slots;

  // The run ends that wait for the disk (cronjob-run-ends.ts).
  const runEnds = createRunEnds(updateRunOrThrow);
  const notices = createRunNotices({
    now: () => clock.now(),
    job: (jobId) => cronjobs.find((c) => c.id === jobId),
    report: (job, notice) => deps.reportFailure?.(job, notice),
  });

  // A run that a follow-up or an edit may not start on: a turn or a claim
  // holds it, or its last end is not saved.
  const runBusy = (runId: string): boolean =>
    slots.busy(runId) || runEnds.waits(runId);

  // With endRow, the one writer of a run row's state after its first append:
  // the row's own state decides whether the transition applies
  // (cronjob-run-state.ts). A refused transition writes nothing and announces
  // nothing. THROWS when the row cannot be saved: nothing resumes then.
  function reopenRun(jobId: string, runId: string): CronjobRun | null {
    const now = clock.now();
    const updated = updateRunOrThrow(jobId, runId, (row) =>
      runTransitionPatch(row, { kind: "reopen" }, now),
    );
    if (updated) eventHandler({ type: "cronjob_run_updated", run: updated });
    return updated;
  }

  // Ends the row of a running run, or gives it back its end after a refused
  // follow-up. A row that cannot be saved waits (cronjob-run-ends.ts); the
  // event and `after` come once it is saved. Returns the saved row, or null.
  function endRow(
    jobId: string,
    runId: string,
    t: Exclude<RunTransition, { kind: "reopen" }>,
    after: (row: CronjobRun) => void = () => {},
    extra: Omit<Partial<CronjobRun>, keyof RunTerminalFields> = {},
  ): CronjobRun | null {
    const now = clock.now();
    return runEnds.add({
      jobId,
      runId,
      change: (row) => {
        const patch = runTransitionPatch(row, t, now);
        return patch && { ...extra, ...patch };
      },
      saved: (row) => {
        try {
          eventHandler({ type: "cronjob_run_updated", run: row });
        } finally {
          after(row);
        }
      },
    });
  }

  // Whose marker a session of the job's runs carried.
  const runOwners = (job: Cronjob) =>
    loadRuns(job.id).map((run) => cronjobRunStreamId(run.id));

  // The runs of schedules whose host changes (cronjob-host-hold.ts).
  const hostHold = createCronjobHostHold({
    listJobs: () => cronjobs,
    endRuns: (jobIds) => {
      for (const id of jobIds)
        endJobRuns(id, msg("systemEntries.scheduleRun.hostMoving"));
    },
    endLeft: async (jobs) => {
      const byUser = new Map<string | null, string[]>();
      for (const job of jobs) {
        const userId = job.userId ?? null;
        const owners = byUser.get(userId) ?? [];
        byUser.set(userId, [...owners, ...runOwners(job)]);
      }
      for (const [userId, owners] of byUser)
        await endLeftCommands(hostFor(userId), owners);
    },
    leftWork: (job, after) =>
      leftCommandsWork(
        { host: hostFor(job.userId), owners: runOwners(job) },
        after,
      ),
  });

  // Why a process may not start for `job`, a job as it was when its start
  // began. Asked again after the last await, in the step of the start.
  function startRefusal(job: Cronjob): LogText | null {
    const now = cronjobs.find((value) => value.id === job.id);
    if (!now) return msg("systemEntries.scheduleRun.jobDeleted");
    if (hostHold.held(now)) return msg("systemEntries.scheduleRun.hostMoving");
    return (now.hostChanges ?? 0) === (job.hostChanges ?? 0)
      ? null
      : msg("systemEntries.scheduleRun.oldHost");
  }

  // Why no follow-up or edit may go into `run`: its schedule's host changes,
  // or changed since the run started. Of a deleted schedule only the history
  // is left: with an owner who had their own OS user, the run's host is not
  // known any more.
  function runHostRefusal(run: CronjobRun): LogText | null {
    const job = cronjobs.find((value) => value.id === run.cronjobId);
    if (job && hostHold.held(job))
      return msg("systemEntries.scheduleRun.hostMoving");
    const past = job ? undefined : loadCronjobHistory()[run.cronjobId];
    const hostChanges = (job ?? past)?.hostChanges ?? 0;
    return hostChanges === (run.hostChanges ?? 0) && !past?.ownerIsolated
      ? null
      : msg("systemEntries.scheduleRun.oldHost");
  }

  // Duplicate check for member run-messages that carry a clientMessageId, keyed
  // by run (task 44872c41). Same contract as agent sends: in memory only.
  const runSendDedupe = createUserSendDedupe();

  let cronjobs: Cronjob[] = [];
  let cronjobsPrompt: string | null = null;

  const HARD_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
  const TICK_INTERVAL_MS = 60 * 1000;

  // Event sink (instance-scoped). isomux-office.ts overrides via onCronjobEvent() after
  // construction; deps.eventSink lets tests capture emitted events.
  let eventSink: (e: CronjobEvent) => void = deps.eventSink ?? (() => {});

  function onCronjobEvent(handler: (e: CronjobEvent) => void) {
    eventSink = handler;
  }

  function eventHandler(e: CronjobEvent) {
    if (e.type === "cronjob_run_updated") {
      runJobIndex.set(e.run.id, e.run.cronjobId);
    }
    eventSink(e);
  }

  // runId → jobId, for routing a run's files and live entries to the job's
  // readers. Filled from run events, and from disk on a miss.
  const runJobIndex = new Map<string, string>();

  function jobIdForRun(runId: string): string | null {
    const hit = runJobIndex.get(runId);
    if (hit) return hit;
    for (const jobId of listAllCronjobIdsOnDisk()) {
      for (const run of loadRuns(jobId)) runJobIndex.set(run.id, jobId);
    }
    return runJobIndex.get(runId) ?? null;
  }

  function computeNextFire(
    schedule: Schedule,
    anchor: number,
    now: number = clock.now(),
  ): number | null {
    return nextScheduledFire(schedule, anchor, now);
  }

  // The job's next slot after `now`, and not before its usage-limit wait:
  // then the first slot at or after the reset (task 420faed7).
  function nextSlot(job: Cronjob, anchor: number, now: number): number | null {
    const slot = computeNextFire(job.schedule, anchor, now);
    const wait = job.limitWaitUntil;
    if (slot === null || wait === undefined || wait <= now) return slot;
    const afterReset = computeNextFire(job.schedule, anchor, wait - 1);
    return afterReset === null ? slot : Math.max(slot, afterReset);
  }

  // A run stopped by a usage limit that resets at `resetsAt`: the job's next
  // scheduled fire waits for it. The wait is kept on the job, so a restart
  // keeps it.
  function waitForLimitReset(job: Cronjob, resetsAt: number): void {
    const now = clock.now();
    if (resetsAt <= now || job.schedule.type === "none") return;
    job.limitWaitUntil = Math.max(job.limitWaitUntil ?? 0, resetsAt);
    const next = nextSlot(job, job.lastFireAt ?? job.createdAt, now);
    if (next !== null && (job.nextFireAt === null || next > job.nextFireAt))
      job.nextFireAt = next;
    saveCronjobs(cronjobs);
    eventHandler({ type: "cronjob_updated", cronjob: job });
  }

  // After the row of an ended run is saved: a cleared failure ask on a
  // completed run, and a failure notice when one is due
  // (cronjob-failure-notice.ts). firstEnd: the run's own end, not the end of
  // a follow-up into it. limited: a usage limit stopped the run. A deleted
  // job gets nothing. Never throws: run ends happen in stream consumers and
  // timers.
  function afterRunEnd(
    row: CronjobRun,
    firstEnd: boolean,
    limited = false,
  ): void {
    try {
      const job = cronjobs.find((c) => c.id === row.cronjobId);
      if (!job) return;
      if (row.status === "completed") {
        notices.drop(job.id);
        deps.clearFailure?.(job);
        return;
      }
      if (!firstEnd || !unattended(row.trigger)) return;
      if (row.status !== "failed" && row.status !== "timed_out") return;
      const streak = failureStreak(loadRuns(job.id));
      if (!noticeDue(streak)) return;
      notices.send(job.id, { run: row, streak, limited });
    } catch (err) {
      console.error(
        `[cron] after the end of run ${row.id} of ${row.cronjobId}: ${errMessage(err)}`,
      );
    }
  }

  function clampSchedule(schedule: Schedule): Schedule {
    if (schedule.type === "none") return { type: "none" };
    if (schedule.type === "interval") {
      return {
        type: "interval",
        minutes: Math.max(MIN_INTERVAL_MINUTES, Math.floor(schedule.minutes)),
      };
    }
    // A zone this runtime does not know is dropped: the server's zone.
    const zone = validTimeZone(schedule.timeZone);
    const timeZone = zone ? { timeZone: zone } : {};
    if (schedule.type === "daily") {
      return {
        type: "daily",
        hour: Math.min(23, Math.max(0, Math.floor(schedule.hour))),
        minute: Math.min(59, Math.max(0, Math.floor(schedule.minute))),
        ...timeZone,
      };
    }
    if (schedule.type === "monthly") {
      return {
        type: "monthly",
        day: Math.min(31, Math.max(1, Math.floor(schedule.day))),
        hour: Math.min(23, Math.max(0, Math.floor(schedule.hour))),
        minute: Math.min(59, Math.max(0, Math.floor(schedule.minute))),
        ...timeZone,
      };
    }
    return {
      type: "weekly",
      weekday: Math.min(6, Math.max(0, Math.floor(schedule.weekday))) as
        0 | 1 | 2 | 3 | 4 | 5 | 6,
      hour: Math.min(23, Math.max(0, Math.floor(schedule.hour))),
      minute: Math.min(59, Math.max(0, Math.floor(schedule.minute))),
      ...timeZone,
    };
  }

  function listCronjobs(): Cronjob[] {
    return cronjobs;
  }

  function getCronjobsPrompt(): string | null {
    return cronjobsPrompt;
  }

  function setCronjobsPrompt(value: string | null) {
    const normalized = value && value.trim() ? value.trim() : null;
    cronjobsPrompt = normalized;
    saveCronjobsPrompt(normalized);
    eventHandler({ type: "cronjobs_prompt_updated", value: normalized });
  }

  interface AddCronjobInput {
    name: string;
    schedule: Schedule;
    prompt: string;
    cwd: string;
    agentType: AgentBackendType;
    // Absent: the engine's default (a job with an agent target may omit
    // them; it runs no session).
    modelFamily?: Cronjob["modelFamily"];
    effort?: Cronjob["effort"];
    permissionMode?: CronjobPermissionMode;
    codexSandbox?: CodexSandboxMode;
    // Display snapshot of the owning user's name at creation time.
    username: string;
    // Stable identity reference for per-user env at fire time. Optional
    // for legacy/unowned cronjobs; new caller paths pass session.userId.
    userId?: string | null;
    // Absent = no room (maker + office owners only).
    roomId?: string;
    // The creating agent, from the token identity.
    createdByAgentId?: string;
    // Absent: each fire runs a fresh session.
    target?: CronjobTarget;
    // A command job: set only with a target (the caller checked).
    command?: string;
  }

  // Give a job a new owner (an agent manager transfer, task 6a9deaba), or a
  // new name of its owner. An owner on another host (the heir of a removed
  // member, a restore) has no move that judged the folder: its runs end, it
  // gets the owner's home, and it is off when it runs in a folder.
  // Null when no job has that id.
  function setCronjobOwner(
    id: string,
    userId: string,
    username: string,
  ): Cronjob | null {
    const idx = cronjobs.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    // A new name of the same owner is no new owner.
    if (cronjobs[idx].userId !== userId) assertMemberOpen(userId);
    let next: Cronjob;
    if (sameAgentHost(cronjobs[idx].userId, userId))
      next = { ...cronjobs[idx], userId, username };
    else {
      stopJobRuns(id, msg("systemEntries.scheduleRun.oldHost"), "all");
      let folder = cronjobs[idx].cwd;
      try {
        folder = agentHome(userId);
      } catch {
        // The owner's host is not ready, so their home is not known. Their
        // own OS user may use any folder that it can enter.
      }
      next = onNewHost(cronjobs[idx], { id: userId, name: username }, folder);
    }
    const prev = cronjobs[idx];
    cronjobs[idx] = next;
    saveCronjobs(cronjobs);
    eventHandler({ type: "cronjob_updated", cronjob: next, previous: prev });
    return next;
  }

  // A manager change between hosts (agent-host-move.ts): the schedules
  // `ids` go to `to` in one save. One whose judged folder fits keeps it. Any
  // other one (its folder does not fit, or it was made or edited after the
  // move judged the folders) gets `folder`, and is turned off when it runs
  // in a folder. Answers the schedules that moved, and of them those that
  // run in a folder and got `folder`.
  function moveCronjobsToHost(input: {
    ids: readonly string[];
    to: { id: string; name: string };
    folder: string;
    judged: readonly JudgedSchedule[];
  }): { moved: Cronjob[]; turnedOff: Cronjob[] } {
    assertMemberOpen(input.to.id);
    const judged = new Map(input.judged.map((one) => [one.id, one]));
    const changes: { prev: Cronjob; next: Cronjob }[] = [];
    const turnedOff: Cronjob[] = [];
    cronjobs = cronjobs.map((prev) => {
      if (!input.ids.includes(prev.id)) return prev;
      const verdict = judged.get(prev.id);
      const fits = verdict?.fits === true && verdict.cwd === prev.cwd;
      const next = onNewHost(prev, input.to, fits ? null : input.folder);
      changes.push({ prev, next });
      if (!fits && runsInFolder(next)) turnedOff.push(next);
      return next;
    });
    saveCronjobs(cronjobs);
    for (const { prev, next } of changes)
      eventHandler({ type: "cronjob_updated", cronjob: next, previous: prev });
    return { moved: changes.map(({ next }) => next), turnedOff };
  }

  // `job` of an owner on another host. `folder`: the folder it gets when it
  // cannot keep its own.
  function onNewHost(
    job: Cronjob,
    to: { id: string; name: string },
    folder: string | null,
  ): Cronjob {
    // A hold keeps it: it is asked before the owner changes.
    hostHold.held(job);
    return {
      ...job,
      userId: to.id,
      username: to.name,
      hostChanges: (job.hostChanges ?? 0) + 1,
      ...(folder === null
        ? {}
        : { cwd: folder, enabled: job.enabled && !runsInFolder(job) }),
    };
  }

  // Holds the schedules that `mine` matches (cronjob-host-hold.ts).
  function holdJobs(mine: (job: Cronjob) => boolean): ScheduleHold {
    return hostHold.hold(mine);
  }

  // The folder a job of `userId` stores: an isolated member's `~` and
  // relative paths are in their home (resolveAgentCwd, which throws while
  // their host has no home); everyone else's as resolveCwd.
  function jobFolder(cwd: string, userId: string | null | undefined): string {
    return memberFolderHost(userId)
      ? resolveAgentCwd(cwd, userId)
      : resolveCwd(cwd);
  }

  function addCronjob(input: AddCronjobInput): Cronjob {
    const schedule = clampSchedule(input.schedule);
    const now = clock.now();
    const agentType = input.agentType;
    const modelFamily = validateModelFamily(agentType, input.modelFamily);
    const effort = validateEffort(agentType, modelFamily, input.effort);
    const permissionMode = validateCronjobPermissionMode(
      agentType,
      input.permissionMode,
    );
    const codexSandbox =
      agentType === "codex"
        ? validateCodexSandbox(input.codexSandbox)
        : undefined;
    const userId =
      input.userId ??
      (input.username ? (getUserByName(input.username)?.id ?? null) : null);
    assertMemberOpen(userId);
    const cronjob: Cronjob = {
      id: generateCronjobId(cronjobs.map((c) => c.id)),
      name: input.name.trim() || "Untitled schedule",
      schedule,
      prompt: input.prompt,
      ...(input.target
        ? { target: { kind: "agent" as const, agentId: input.target.agentId } }
        : {}),
      ...(input.command !== undefined ? { command: input.command } : {}),
      cwd: jobFolder(input.cwd, userId),
      agentType,
      modelFamily,
      effort,
      permissionMode,
      ...(codexSandbox ? { codexSandbox } : {}),
      enabled: true,
      createdBy: input.username,
      userId,
      username: input.username,
      ...(input.createdByAgentId
        ? { createdByAgentId: input.createdByAgentId }
        : {}),
      ...(input.roomId ? { roomId: input.roomId } : {}),
      createdAt: now,
      lastFireAt: null,
      nextFireAt: computeNextFire(schedule, now, now),
    };
    cronjobs.push(cronjob);
    saveCronjobs(cronjobs);
    // Update history with the latest name so /isomux-usage attribution survives delete.
    const history = loadCronjobHistory();
    history[cronjob.id] = { lastName: cronjob.name };
    saveCronjobHistory(history);
    eventHandler({ type: "cronjob_added", cronjob });
    return cronjob;
  }

  function updateCronjob(
    id: string,
    changes: Partial<
      Pick<
        Cronjob,
        | "name"
        | "schedule"
        | "prompt"
        | "cwd"
        | "agentType"
        | "modelFamily"
        | "effort"
        | "permissionMode"
        | "codexSandbox"
        | "enabled"
        | "roomId"
      >
    > & {
      // null: back to a fresh session at each fire.
      target?: CronjobTarget | null;
      // null: no command (the caller checked the result).
      command?: string | null;
    },
  ): Cronjob | null {
    const idx = cronjobs.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    const prev = cronjobs[idx];
    const next: Cronjob = { ...prev };
    const agentType =
      changes.agentType === "claude" ||
      changes.agentType === "codex" ||
      changes.agentType === "opencode"
        ? changes.agentType
        : prev.agentType;
    const engineChanged = agentType !== prev.agentType;
    next.agentType = agentType;
    if (changes.name !== undefined)
      next.name = changes.name.trim() || prev.name;
    if (changes.prompt !== undefined) next.prompt = changes.prompt;
    if (changes.cwd !== undefined)
      next.cwd = jobFolder(changes.cwd, prev.userId);
    if (
      engineChanged ||
      changes.modelFamily !== undefined ||
      changes.effort !== undefined ||
      changes.permissionMode !== undefined
    ) {
      next.modelFamily = validateModelFamily(
        agentType,
        changes.modelFamily ?? (engineChanged ? undefined : prev.modelFamily),
      );
      next.effort = validateEffort(
        agentType,
        next.modelFamily,
        changes.effort ?? (engineChanged ? undefined : prev.effort),
      );
      next.permissionMode = validateCronjobPermissionMode(
        agentType,
        changes.permissionMode ??
          (engineChanged ? undefined : prev.permissionMode),
      );
    }
    if (agentType !== "codex") {
      delete next.codexSandbox;
    } else if (changes.codexSandbox !== undefined) {
      const sandbox = validateCodexSandbox(changes.codexSandbox);
      if (sandbox) next.codexSandbox = sandbox;
      else delete next.codexSandbox;
    }
    if (changes.target === null) delete next.target;
    else if (changes.target !== undefined)
      next.target = { kind: "agent", agentId: changes.target.agentId };
    if (changes.command === null) delete next.command;
    else if (changes.command !== undefined) next.command = changes.command;
    if (changes.enabled !== undefined) next.enabled = changes.enabled;
    // "" clears the room; the caller validated any other value.
    if (changes.roomId !== undefined) {
      if (changes.roomId) next.roomId = changes.roomId;
      else delete next.roomId;
    }
    if (changes.schedule !== undefined)
      next.schedule = clampSchedule(changes.schedule);
    // A member's change of the schedule, or turning the job on, ends a
    // usage-limit wait and moves the job to its first slot after now, from
    // the last fire (or createdAt). So neither fires at once, and the slots
    // that passed while the job was off are not caught up (task 2c05920a).
    if (changes.schedule !== undefined || (next.enabled && !prev.enabled)) {
      delete next.limitWaitUntil;
      next.nextFireAt = computeNextFire(
        next.schedule,
        next.lastFireAt ?? next.createdAt,
        clock.now(),
      );
    }
    cronjobs[idx] = next;
    saveCronjobs(cronjobs);
    const history = loadCronjobHistory();
    history[next.id] = { lastName: next.name };
    saveCronjobHistory(history);
    eventHandler({ type: "cronjob_updated", cronjob: next, previous: prev });
    return next;
  }

  function deleteCronjob(id: string): boolean {
    const idx = cronjobs.findIndex((c) => c.id === id);
    if (idx < 0) return false;
    const removed = cronjobs[idx];
    cronjobs.splice(idx, 1);
    saveCronjobs(cronjobs);
    const history = loadCronjobHistory();
    history[removed.id] = {
      lastName: removed.name,
      ...(removed.hostChanges ? { hostChanges: removed.hostChanges } : {}),
      ...(hasMemberOsUser(removed.userId) ? { ownerIsolated: true } : {}),
    };
    saveCronjobHistory(history);
    stopJobRuns(id, msg("systemEntries.scheduleRun.jobDeleted"));
    eventHandler({ type: "cronjob_deleted", id, cronjob: removed });
    return true;
  }

  // Ends the runs of job `id` with `reason`: a run token carries the
  // creator's reach until endRun revokes it. A run whose command runs ends
  // failed with `reason` once the command has ended (stopJobRuns, or the
  // hold's own end of the work). A send to an agent ends by its answer: a
  // message already queued cannot be taken back, and it holds no token.
  function endJobRuns(id: string, reason: LogText): void {
    for (const owner of slots.ownersOf(id)) {
      if (owner.kind === "delivery") continue;
      if (owner.kind === "command" && owner.started) {
        owner.stopped ??= reason;
        continue;
      }
      // A run that prepares its start has no session log yet: its row
      // carries the reason, and it starts nothing.
      if (owner.kind === "session") {
        writeLog(owner, "error", reason);
        owner.stopTurn = true;
      }
      endRun(owner, { status: "failed", reason });
    }
  }

  // endJobRuns, and the end of the processes: of a command its whole session.
  // `which`: CronjobHostHold.end.
  function stopJobRuns(
    id: string,
    reason: LogText,
    which: "all" | "running" = "running",
  ): void {
    endJobRuns(id, reason);
    hostHold.end(id, which);
  }

  // Turns job `id` off and ends its runs with `reason`, also when it was
  // already off (Run now can make a live run).
  function turnOffCronjob(id: string, reason: LogText): boolean {
    const job = cronjobs.find((c) => c.id === id);
    if (!job) return false;
    // The runs end first: a throw from the write's fan-out leaves none live.
    stopJobRuns(id, reason);
    if (job.enabled) updateCronjob(id, { enabled: false });
    return true;
  }

  // Why a follow-up turn may not resume a run of job `jobId` now (the
  // current job record: a manager change may have moved it).
  function resumeRefusalFor(jobId: string): LogText | null {
    const job = cronjobs.find((c) => c.id === jobId);
    return job ? (deps.resumeRefusal?.(job) ?? null) : null;
  }

  function getRunsForCronjob(jobId: string): CronjobRun[] {
    return loadRuns(jobId);
  }

  // Returns one entry per cronjob id that has a runs.json on disk - including
  // jobs whose configs have since been deleted. The Runs tab uses this so
  // historical runs from deleted cronjobs remain visible.
  function getAllRunsByJob(): { jobId: string; runs: CronjobRun[] }[] {
    return listAllCronjobIdsOnDisk().map((jobId) => ({
      jobId,
      runs: loadRuns(jobId),
    }));
  }

  function getRunTranscript(
    jobId: string,
    runId: string,
  ): { run: CronjobRun | null; entries: LogEntry[] } {
    const run = findRun(jobId, runId);
    if (!run) return { run: null, entries: [] };
    // Walk back from the leaf of the fork chain so edit-to-fork transcripts
    // render correctly. Old runs without currentSessionId fall back to the
    // root - equivalent to the un-forked case.
    const leaf = run.currentSessionId ?? run.rootSessionId;
    const entries = loadRunLogWithAncestors(jobId, runId, leaf);
    return { run, entries };
  }

  // Same rationale as system-prompt.ts: hoist PORT once so a non-default isomux
  // (e.g. betatest2 on 4001) tells its cronjobs to POST to the right port.
  const PORT = process.env.PORT || "4000";

  function buildCronjobSystemPrompt(
    cronjob: Cronjob,
    runId?: string,
    trigger?: CronjobRun["trigger"],
    // The run's PID namespace form, the same value its session options get.
    // Inspection takes the form a run starting now would get.
    isolation: IsolationForm | null = sessionIsolationForm({
      agentType: cronjob.agentType,
      codexSandbox: cronjob.codexSandbox,
    }),
    // Inspection by a caller that may not read the maker's special
    // instructions (hidesManagerData). A run always gets them.
    hideOwner = false,
  ): string {
    const officeConfig = loadOfficeConfig();
    let prompt = cronjobPromptCore(cronjob, runId, trigger, PORT);

    if (officeConfig.prompt)
      prompt += `\n\n## Office Instructions\n\n${officeConfig.prompt}`;
    if (cronjobsPrompt)
      prompt += `\n\n## Schedule Instructions\n\n${cronjobsPrompt}`;
    // The memberPrompt of the member the job runs for, by id at build time so a
    // rename or a profile edit takes effect on the next fire (legacy: by name).
    const ownerRecord = cronjob.userId
      ? getUserById(cronjob.userId)
      : getUserByName(cronjob.username);
    if (ownerRecord?.memberPrompt) {
      prompt += `\n\n## Special instructions for "${ownerRecord.name}"\n\n${hideOwner ? managerHiddenLine(ownerRecord.name) : ownerRecord.memberPrompt}`;
    }
    prompt += processIsolationPromptLine(isolation);
    if (hasMemberOsUser(cronjob.userId))
      prompt += `\n\n${ownOsUserLine("the member")}`;
    // Auto-loaded OFFICE memory (a cron job has no room or agent identity of its
    // own; member memory is intentionally NOT injected - see the member-memory
    // auto-load boundary in the design doc). Rendered via the injected seam + the
    // shared memorySection helper so tests stay off real state.
    prompt += memorySection(
      deps.renderMemoryForPrompt?.([
        { scope: "office", scopeId: null, label: "Office-wide" },
      ]) ?? null,
    );
    return prompt;
  }

  // Translate a NormalizedEvent into cron's LogEntry / sessions.json side
  // effects. Mirror of agent-manager.processNormalizedEvent, but with the cron
  // writeLog signature (which routes to the run's <runId>/<sessionId>.jsonl).
  //
  // Per-turn lifecycle (finalize on turn_completed, error termination, etc.)
  // lives in consumeUntilTurnCompleted - this function only logs / accumulates
  // and never closes the session.
  // A run's usage split: its turns are the schedule's (server/usage-split.ts).
  const runSplit = runSplitWriter(
    loadRunSessionsMap,
    accumulateRunSessionUsage,
  );

  function processNormalizedEvent(active: SessionRun, ev: NormalizedEvent) {
    runSplit.observe(active, ev);
    switch (ev.kind) {
      case "system_init": {
        const sessionId = ev.sessionId;
        if (sessionId && !active.sessionId) {
          active.sessionId = sessionId;
          if (active.launchedClaudeConfigDir) {
            ensureRunSessionClaudeConfigDir(
              active.jobId,
              active.runId,
              sessionId,
              active.launchedClaudeConfigDir,
            );
          }
          // If the backend assigned a different id than rootSessionId, update
          // the run row so the transcript loads correctly. On resume the same
          // id is reused, so this branch only fires for fresh-fire init or a
          // forked-then-resumed leaf where currentSessionId is already in sync.
          if (sessionId !== active.rootSessionId) {
            // Only sync rootSessionId on the initial fire. For resumed/forked
            // runs the root is fixed history; the leaf is currentSessionId.
            const patch: Partial<CronjobRun> = active.isResume
              ? { currentSessionId: sessionId }
              : { rootSessionId: sessionId, currentSessionId: sessionId };
            const updated = updateRun(active.jobId, active.runId, patch);
            if (updated) {
              if (!active.isResume) active.rootSessionId = sessionId;
              eventHandler({ type: "cronjob_run_updated", run: updated });
            }
          }
          // Flush any pre-init log entries (errors, etc.) to the now-known
          // session's JSONL so they survive a reload.
          for (const entry of active.pendingEntries) {
            appendRunLog(active.jobId, active.runId, sessionId, entry);
          }
          active.pendingEntries = [];
        }
        break;
      }
      case "assistant_text": {
        active.lastAssistantText = ev.text;
        writeLog(active, "text", ev.text);
        break;
      }
      case "system_text": {
        writeLog(active, "system", ev.text);
        break;
      }
      case "file_view": {
        writeLog(active, "file-view", ev.title, undefined, ev.attachments);
        break;
      }
      case "task_lifecycle": {
        // Background-task breadcrumb - same shape as the agent path so cron
        // run transcripts also show background work start/settle.
        writeLog(active, "system", ev.label, {
          taskEvent: {
            taskId: ev.taskId,
            phase: ev.phase,
            ...(ev.report ? { report: ev.report } : {}),
          },
        });
        break;
      }
      case "permission_denied": {
        // Auto-denied tool call - same shape as the agent path so cron run
        // transcripts render the denial card too.
        const reason = ev.decisionReason || ev.message;
        writeLog(
          active,
          "system",
          reason
            ? msg("systemEntries.toolCallDeniedWithReason", {
                tool: ev.toolName,
                reason,
              })
            : msg("systemEntries.toolCallDenied", { tool: ev.toolName }),
          {
            permissionDenied: {
              toolUseId: ev.toolUseId,
              toolName: ev.toolName,
              message: ev.message,
              ...(ev.decisionReason
                ? { decisionReason: ev.decisionReason }
                : {}),
              ...(ev.agentId ? { agentId: ev.agentId } : {}),
            },
          },
        );
        break;
      }
      case "thinking": {
        writeLog(
          active,
          "thinking",
          ev.text,
          ev.durationMs != null ? { duration_ms: ev.durationMs } : undefined,
        );
        break;
      }
      case "tool_call": {
        active.toolCallTimestamps.set(ev.toolUseId, clock.now());
        writeLog(active, "tool_call", ev.name, {
          toolId: ev.toolUseId,
          input: ev.input,
        });
        break;
      }
      case "tool_result": {
        const callStart = active.toolCallTimestamps.get(ev.toolUseId);
        const duration_ms =
          ev.durationMs ?? (callStart ? clock.now() - callStart : undefined);
        if (callStart) active.toolCallTimestamps.delete(ev.toolUseId);
        writeLog(
          active,
          "tool_result",
          ev.content.slice(0, 10000),
          {
            toolUseId: ev.toolUseId,
            ...(duration_ms != null ? { duration_ms } : {}),
            ...(ev.isError != null ? { isError: ev.isError } : {}),
          },
          ev.attachments,
        );
        break;
      }
      case "approval_request": {
        writeLog(
          active,
          "error",
          msg("systemEntries.scheduleRun.permissionRequested"),
        );
        break;
      }
      case "input_request": {
        writeLog(
          active,
          "error",
          msg("systemEntries.scheduleRun.questionRequested"),
        );
        break;
      }
      case "turn_completed": {
        // Accumulate usage *before* the caller closes the session: close()
        // ends the stream.
        if (ev.usage)
          runSplit.accumulate(active, ev.usage, ev.cost ?? 0, {
            costMode: ev.costMode,
            usageId: ev.usageId,
          });
        if (
          ev.status !== "completed" &&
          !active.usageLimitReason &&
          !silentAuthFailure(active, ev.error)
        ) {
          // consumeUntilTurnCompleted adds the login hint before it
          // finalizes the run.
          writeLog(active, "error", ev.error ?? turnStoppedText(ev.status));
        }
        break;
      }
      case "usage_limit_stop": {
        // The run's one error line and reason (OpenCode: the turn's error).
        if (ev.resetsAtMs === undefined) break;
        active.usageLimitReason = usageLimitStoppedText(ev.resetsAtMs);
        active.usageLimitResetsAt = ev.resetsAtMs;
        writeLog(active, "error", active.usageLimitReason);
        break;
      }
      case "usage_update": {
        // Backend emitted running totals outside a turn boundary (Codex). Treat
        // it like a turn_completed for accumulation; no log/state side effects.
        runSplit.accumulate(active, ev.tokenUsage, 0);
        break;
      }
      case "compacted": {
        writeLog(
          active,
          "system",
          ev.summary
            ? msg("systemEntries.contextCompacted", { summary: ev.summary })
            : msg("systemEntries.contextCompactedNoSummary"),
        );
        break;
      }
      case "error": {
        // consumeUntilTurnCompleted adds the login hint before it finalizes
        // the run.
        if (!silentAuthFailure(active, ev.message))
          writeLog(active, "error", ev.message);
        break;
      }
      case "auth_needed": {
        active.authNeeded = true;
        break;
      }
    }
  }

  function openCodeDeletedJobError(): Error {
    return new LocalizedError(
      msg("systemEntries.scheduleRun.openCodeJobDeleted"),
    );
  }

  function resolveRunEnvironment(
    agentType: AgentBackendType,
    userId: string | null | undefined,
  ): Pick<
    CreateSessionOptions,
    | "env"
    | "environmentKey"
    | "environmentRevision"
    | "mcpServers"
    | "skillPaths"
    | "skillFolder"
    | "officeAuth"
  > {
    const env = buildEnvForUserId(
      userId,
      undefined,
      engineEnvOptions(agentType),
    );
    const mcpServers = deps.resolveMcpServers?.(userId) ?? [];
    if (agentType !== "opencode") {
      const skillFolder = deps.resolveSkillFolder?.(agentType, userId);
      return {
        env,
        mcpServers,
        ...(skillFolder ? { skillFolder } : {}),
        officeAuth: officeAuthFor(runSync(), userId, agentType, env),
      };
    }
    // One OpenCode server serves all of a member's OpenCode work, so a run
    // starts it with the key the member's agents use (on a provider fallback,
    // the office key).
    const launch = deps.resolveOpenCodeLaunch?.(userId);
    return {
      env: launch ? launch.env : env,
      environmentKey: environmentSourceKeyForUserId(userId),
      environmentRevision: launch
        ? launch.environmentRevision
        : environmentSourceRevisionForUserId(userId),
      mcpServers,
      ...openCodeSkillPaths(userId),
    };
  }

  function openCodeSkillPaths(userId: string | null | undefined): {
    skillPaths?: string[];
  } {
    const skillPaths = deps.resolveOpenCodeSkillPaths?.(userId);
    return skillPaths ? { skillPaths } : {};
  }

  function pinRunEnvironment(
    run: CronjobRun,
    sessionId: string,
    env: Record<string, string | undefined> | undefined,
  ) {
    if (run.agentTypeSnapshot !== "claude") return env;
    const job = cronjobs.find((value) => value.id === run.cronjobId);
    const root = resolveClaudeSessionRoot(
      sessionId,
      run.cwdSnapshot,
      env,
      getRunSessionClaudeConfigDir(run.cronjobId, run.id, sessionId),
      job?.userId ?? null,
    );
    if (claudeSessionRootIsPinnable(job?.userId ?? null))
      ensureRunSessionClaudeConfigDir(run.cronjobId, run.id, sessionId, root);
    return { ...(env ?? officeAgentHost().baseEnv()), CLAUDE_CONFIG_DIR: root };
  }

  function sessionAccessForRun(run: CronjobRun): SessionAccessOptions {
    const job = cronjobs.find((candidate) => candidate.id === run.cronjobId);
    if (run.agentTypeSnapshot === "opencode" && !job) {
      throw openCodeDeletedJobError();
    }
    const environment = resolveRunEnvironment(
      run.agentTypeSnapshot,
      job?.userId ?? null,
    );
    environment.env = pinRunEnvironment(
      run,
      run.currentSessionId ?? run.rootSessionId,
      environment.env,
    );
    return {
      cwd: run.cwdSnapshot,
      modelFamily: run.modelFamilySnapshot,
      permissionMode: run.permissionModeSnapshot,
      ...environment,
    };
  }

  // Member usage cap for a follow-up or edited turn in a run: input a human
  // sends directly, capped unless that human is an owner. Runs after the
  // starting claim; the run's leaf session is captured before the provider
  // read and checked after it, and a change abandons the turn. A run whose
  // session access cannot be built is left to the resume path's own error.
  async function runTurnCap(
    run: CronjobRun,
    username: string | undefined,
  ): Promise<
    | { kind: "proceed" }
    | { kind: "abandon" }
    | { kind: "refused"; text: LogText }
  > {
    if (!memberUsageCap().isEnabled() || !directInputCapped(username))
      return { kind: "proceed" };
    let billing: BillingAccount;
    try {
      billing = billingAccountFor(
        run.agentTypeSnapshot,
        sessionAccessForRun(run).env,
      );
    } catch {
      return { kind: "proceed" };
    }
    const leafAtGate = run.currentSessionId ?? run.rootSessionId;
    const admission = await memberUsageCap().admit(billing);
    const current = findRun(run.cronjobId, run.id);
    if (
      !current ||
      (current.currentSessionId ?? current.rootSessionId) !== leafAtGate
    )
      return { kind: "abandon" };
    if (admission.kind !== "refused") return { kind: "proceed" };
    return {
      kind: "refused",
      text: usageCapText(admission),
    };
  }

  // The line of the process guard while the death it caused is still news.
  function stoppedByGuard(active: SessionRun): LogText | null {
    const stop = active.processesStopped;
    return stop && Date.now() - stop.at < PROCESS_STOP_DEATH_MS
      ? stop.line
      : null;
  }

  // The process guard stopped a run's processes. One line in the run's log,
  // also when the run has ended. As the agent manager's processesStopped.
  function processesStopped(
    runId: string,
    stop: ProcessStop,
    member: string | undefined,
  ): boolean {
    const jobId = jobIdForRun(runId);
    if (!jobId) return false;
    const owner = cronjobs.find((job) => job.id === jobId)?.userId;
    if (member !== undefined && owner !== member) return false;
    const line = processStopLine(stop);
    const active = slots.sessionOwners().find((run) => run.runId === runId);
    if (!active) emitRunErrorEntry(jobId, runId, line);
    else {
      writeLog(active, "error", line);
      if (stop.scope !== "group")
        active.processesStopped = { at: Date.now(), line };
    }
    return true;
  }

  function writeLog(
    active: SessionRun,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
    // `extra.id` overrides the generated entry id, so a REST boundary can thread
    // a correlation/ack id and the response's messageId === the persisted entry id.
    extra?: Partial<Pick<LogEntry, "id" | "diff" | "file" | "terminal">>,
    // mustPersist: a failed disk write is not broadcast, and the call returns
    // false (run-message acceptance, task 44872c41). Otherwise it returns true.
    opts?: { mustPersist?: boolean },
  ): boolean {
    // The guard's line says why already.
    if (kind === "error" && stoppedByGuard(active)) return true;
    if (kind === "error" && active.failedEditText !== undefined)
      metadata = { [FAILED_EDIT_TEXT_KEY]: active.failedEditText, ...metadata };
    const entry = prepareLogEntry({
      id: `log-${clock.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: active.streamId,
      timestamp: clock.now(),
      kind,
      ...logTextFields(content),
      ...(metadata ? { metadata } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(extra ?? {}),
    });
    if (active.sessionId) {
      const saved = appendRunLog(
        active.jobId,
        active.runId,
        active.sessionId,
        entry,
      );
      if (!saved && opts?.mustPersist) return false;
    } else {
      // Pre-init: buffer until processCronjobMessage(system/init) flushes us.
      active.pendingEntries.push(entry);
    }
    eventHandler({ type: "log_entry", entry, jobId: active.jobId });
    return true;
  }

  // Consume the backend's normalized event stream until the run's single turn
  // completes (or fails). On the first `turn_completed` for this run turn,
  // finalize the run row (status from the event) and close the session via
  // endRun. Backend streams are persistent across turns, so we MUST stop
  // reading once the turn is done - otherwise a successful Codex run would
  // stay open until the hard timeout. Same one-turn shape applies to resumed
  // and edit-forked sessions installed via installResumedActive.
  async function consumeUntilTurnCompleted(active: SessionRun) {
    try {
      for await (const ev of active.session.stream()) {
        // A replaced run (a refused send undid its resume, and a retry
        // installed a new one) must not write into the run's log.
        if (!owns(active)) return;
        processNormalizedEvent(active, ev);
        if (ev.kind === "approval_request") {
          const reason = msg("systemEntries.scheduleRun.permissionRequested");
          try {
            await active.session.approve(ev.approvalId, { kind: "deny" });
            if (active.session.canAbortInPlace()) await active.session.abort();
          } finally {
            endRun(active, { status: "failed", reason });
          }
          return;
        }
        if (ev.kind === "input_request") {
          const reason = msg("systemEntries.scheduleRun.questionRequested");
          try {
            if (active.session.canAbortInPlace()) await active.session.abort();
          } finally {
            endRun(active, { status: "failed", reason });
          }
          return;
        }
        if (ev.kind === "turn_completed") {
          if (ev.status !== "completed") writeLoginHintIfAuthNeeded(active);
          endRun(
            active,
            ev.status !== "completed" &&
              !active.usageLimitReason &&
              silentAuthFailure(active, ev.error)
              ? { status: "failed", reason: loginHintText(active) }
              : turnRunEnd(ev, active.usageLimitReason),
          );
          return;
        }
        if (ev.kind === "error") {
          // processNormalizedEvent already wrote the error LogEntry, unless
          // the sign-in hint replaces it; terminate.
          writeLoginHintIfAuthNeeded(active);
          endRun(active, {
            status: "failed",
            reason: silentAuthFailure(active, ev.message)
              ? loginHintText(active)
              : ev.message,
          });
          return;
        }
      }
      // Stream ended without a turn_completed - should not happen with healthy
      // backends, but if it does (e.g. transport closed mid-turn), record it.
      // After a kill or an end, the close ended the stream: endRun refuses.
      endRun(active, {
        status: "failed",
        reason: msg("systemEntries.scheduleRun.streamEnded"),
      });
    } catch (err) {
      // The run already ended (a kill closed the session): not news for it.
      if (!owns(active)) return;
      console.error(
        `Cronjob run ${active.runId} stream error:`,
        errMessage(err),
      );
      writeLog(
        active,
        "error",
        msg("systemEntries.streamError", { error: errorText(err) }),
      );
      endRun(active, {
        status: "failed",
        reason: msg("systemEntries.streamError", { error: errorText(err) }),
      });
    }
  }

  // A run has no sign-in card and no /clear, and the next run starts a fresh
  // session: the hint names the Integrations page instead of the chat
  // walkthrough. One wording covers a rejected sign-in and a rejected API key.
  function writeLoginHintIfAuthNeeded(active: SessionRun): void {
    if (!active.authNeeded) return;
    writeLog(active, "system", loginHintText(active));
  }

  function loginHintText(active: SessionRun): LogMessage {
    return active.agentType === "opencode"
      ? msg("systemEntries.scheduleRun.signInOpenCode")
      : msg("systemEntries.scheduleRun.signIn", {
          provider: active.agentType === "claude" ? "Claude" : "Codex",
        });
  }

  // After auth_needed the hint is the run's line and reason: the provider's
  // own words (a plain string, or none) stay out, since they can name a CLI
  // sign-in command (task 604d052b). An error Isomux wrote stays.
  function silentAuthFailure(
    active: SessionRun,
    error: LogText | undefined,
  ): boolean {
    return (
      active.authNeeded === true &&
      (error === undefined || typeof error === "string")
    );
  }

  // Ends the run `owner` holds, once: the first end wins and every later one
  // (a stream end after a kill's close, a late send failure) is refused here.
  // A kill site (delete, a hard timeout) calls this in the same synchronous
  // block that closes the session, so the consumer that the close wakes no
  // longer owns the run and cannot end it again with a stream error.
  function endRun(
    owner: RunOwner,
    end: RunEnd,
    extra: Omit<Partial<CronjobRun>, keyof RunTerminalFields> = {},
  ): void {
    if (!slots.drop(owner)) return;
    if (owner.kind === "session") {
      const reason = stoppedByGuard(owner);
      if (reason && end.status === "failed") end = { ...end, reason };
      releaseSession(owner);
      restoredCostRolls.delete(owner.runId);
    }
    // The wait counts from the end, also while the row waits for the disk.
    const resetsAt =
      owner.kind === "session" ? owner.usageLimitResetsAt : undefined;
    const job = cronjobs.find((c) => c.id === owner.jobId);
    if (job && resetsAt !== undefined) {
      try {
        waitForLimitReset(job, resetsAt);
      } catch (err) {
        console.error(
          `[cron] the usage-limit wait of ${job.id} failed: ${errMessage(err)}`,
        );
      }
    }
    const firstEnd = !(owner.kind === "session" && owner.isResume);
    endRow(
      owner.jobId,
      owner.runId,
      { kind: "end", end },
      (row) => afterRunEnd(row, firstEnd, resetsAt !== undefined),
      {
        ...(owner.kind === "session"
          ? {
              previewText: (owner.lastAssistantText || "")
                .trim()
                .replace(/\s+/g, " ")
                .slice(0, 120),
            }
          : {}),
        ...extra,
      },
    );
    // A scheduled fire set lastFireAt and nextFireAt right after its row
    // (FireSlot.commit) - no further schedule update needed here.
  }

  // A session turn's cleanup when its run ends, whatever the row write does.
  function releaseSession(active: SessionRun): void {
    // Run ended; revoke its bearer token. Mirrors the mint in fire() (primary
    // turn) and in buildRunSessionOptions (resumed sendRunMessage/editRunMessage
    // turns). Idempotent: a no-op for the rare run that never carried one, or
    // one whose resume failed before install and already revoked in the caller.
    revokeRunToken(active.jobId, active.runId);
    if (active.hardTimeoutTimer) {
      scheduler.clearTimeout(active.hardTimeoutTimer);
      active.hardTimeoutTimer = null;
    }
    // If init never arrived, the run row's rootSessionId is still the
    // `pending-<runId>` placeholder. Flush any buffered pre-init entries to
    // a JSONL named after that placeholder so loadRunLogWithAncestors finds
    // them on reload (the canonical motivating example: "Failed to send
    // prompt" surfaced before the SDK assigned a sessionId).
    if (!active.sessionId && active.pendingEntries.length > 0) {
      for (const entry of active.pendingEntries) {
        appendRunLog(active.jobId, active.runId, active.rootSessionId, entry);
      }
      active.pendingEntries = [];
    }
    // Release the backend session (Claude SDK process or Codex subprocess).
    // Backend streams are persistent across turns; consumeUntilTurnCompleted
    // returns after the first turn_completed, so close() here is what actually
    // tears down the subprocess. Idempotent on the Backend contract.
    try {
      if (active.stopTurn) active.stop();
      else active.session.close();
    } catch {}
    removeRunClaudeEnvFile(active);
  }

  // A Claude run's session env file holds the variable keys its commands
  // got, and its Vertex key file a key (engine-env.ts). They go when the run
  // ends: a resumed or edit-forked turn writes them again at its spawn.
  function removeRunClaudeEnvFile(active: SessionRun): void {
    if (active.claudeEnvOwner === undefined) return;
    try {
      const host = hostFor(active.claudeEnvOwner);
      for (const file of [
        claudeEnvFilePath(host.agentRoot(), active.streamId),
        claudeVertexKeyFilePath(host.agentRoot(), active.streamId),
      ])
        void host.fs.rm(file).catch(() => {});
    } catch {
      // No host for the member now: nothing to reach.
    }
  }

  // What a fire that messages an agent (cron-agent-fire.ts) uses of this
  // manager.
  const agentFireDeps: AgentFireDeps = {
    now: () => clock.now(),
    ...(deps.limitRefusal ? { limitRefusal: deps.limitRefusal } : {}),
    ...(deps.memberLimitCheck
      ? { memberLimitCheck: deps.memberLimitCheck }
      : {}),
    ...(deps.runCommand ? { runCommand: deps.runCommand } : {}),
    ...(deps.deliverToAgent ? { deliverToAgent: deps.deliverToAgent } : {}),
    appendRun,
    // A row that is appended already ended (a start that failed) ends here.
    announce: (run) => {
      eventHandler({ type: "cronjob_run_updated", run });
      if (run.status !== "running") afterRunEnd(run, true);
    },
    hold: (owner) => slots.hold(owner),
    owns,
    startRefusal,
    track: (job, work) => hostHold.track(job, work),
    endRun: (owner, end, extra) => endRun(owner, end, extra),
    findRun,
    startCwdText: (problem) => runCwdText(problem, "start"),
  };

  function fire(
    job: Cronjob,
    trigger: CronjobRun["trigger"],
    extra: {
      triggeredBy?: string;
      // A webhook run: the delivery it links to, and the data block that
      // follows the job's prompt in the first message.
      webhook?: NonNullable<CronjobRun["webhook"]>;
      block?: string;
      // A scheduled fire (FireSlot): the row carries `at`, and `commit`
      // moves the job past the slot right after the row is written.
      slot?: FireSlot;
    } = {},
  ): CronjobRun {
    const jobId = job.id;
    noteLoopActivity("schedule", `${jobId} ${trigger}`);
    // First the ends that wait: a start that is refused counts the failure
    // streak at once.
    runEnds.save(jobId);
    const { triggeredBy, webhook } = extra;
    const prompt =
      extra.block === undefined
        ? job.prompt
        : `${job.prompt}\n\n${extra.block}`;
    if (job.target && job.command !== undefined)
      return fireCommandJob(
        agentFireDeps,
        { ...job, target: job.target, command: job.command },
        trigger,
        extra,
      );
    if (job.target)
      return fireToAgentJob(
        agentFireDeps,
        job,
        job.target,
        trigger,
        extra,
        prompt,
      );

    // An isolated member's job: the checks below go through their host, so
    // they run after the record (fireMemberSessionJob).
    if (memberFolderHost(job.userId))
      return fireMemberSessionJob(job, trigger, extra, prompt);

    // Validate cwd before spawning so a moved directory surfaces as a failed
    // run rather than an opaque backend process-exit message. A job that
    // reaches more than the ordinary agent that made it fails the same way,
    // whoever starts it (task c4233bfd).
    let startError = startRefusal(job);
    let startable = startError === null;
    try {
      const problem = startable ? cwdProblem(job.cwd) : null;
      if (problem) {
        startable = false;
        startError = runCwdText(problem, "start");
      }
    } catch (err) {
      startable = false;
      startError = errMessage(err) || "Invalid cwd";
    }
    if (startable) {
      const refusal = deps.limitRefusal?.(job) ?? null;
      if (refusal !== null) {
        startable = false;
        startError = refusal;
      }
    }

    const runId = generateCronjobRunId();
    const now = clock.now();
    const startState = startable
      ? runStartFields()
      : runEndFields({ status: "failed", reason: startError }, now);
    const run = sessionRunRecord(job, runId, trigger, now, startState, {
      prompt,
      triggeredBy,
      webhook,
      slotAt: extra.slot?.at,
    });
    // Throws on a failed write: nothing starts, and a tick keeps the slot.
    appendRun(jobId, run);
    extra.slot?.commit();
    eventHandler({ type: "cronjob_run_updated", run });

    if (!startable) {
      afterRunEnd(run, true);
      return run;
    }
    return startRunSession(job, run, trigger, prompt);
  }

  // The row of a session job's run, before its session.
  function sessionRunRecord(
    job: Cronjob,
    runId: string,
    trigger: CronjobRun["trigger"],
    now: number,
    startState: RunTerminalFields,
    extra: {
      prompt: string;
      triggeredBy?: string;
      webhook?: NonNullable<CronjobRun["webhook"]>;
      slotAt?: number;
    },
  ): CronjobRun {
    const placeholderSessionId = `pending-${runId}`;
    return {
      id: runId,
      cronjobId: job.id,
      cronjobName: job.name,
      trigger,
      ...(extra.slotAt !== undefined ? { slotAt: extra.slotAt } : {}),
      startedAt: now,
      ...startState,
      promptSnapshot: extra.prompt,
      agentTypeSnapshot: job.agentType,
      modelFamilySnapshot: job.modelFamily,
      effortSnapshot: job.effort,
      cwdSnapshot: job.cwd,
      permissionModeSnapshot: job.permissionMode,
      ...(job.codexSandbox ? { codexSandboxSnapshot: job.codexSandbox } : {}),
      rootSessionId: placeholderSessionId,
      currentSessionId: placeholderSessionId,
      previewText: startState.errorReason ?? "",
      ...(extra.triggeredBy ? { triggeredBy: extra.triggeredBy } : {}),
      ...(extra.webhook ? { webhook: extra.webhook } : {}),
      ...(job.hostChanges ? { hostChanges: job.hostChanges } : {}),
    };
  }

  // An isolated member's session job (member-os-user-design.md, slice 3):
  // the run is recorded running and holds a "preparing" slot, so a tick
  // meanwhile records a skip and a send or an edit into it is busy; the
  // checks then run through the member's host (startMemberRun). A
  // scheduled fire set lastFireAt and nextFireAt right after the row, so a
  // check that fails sets nothing more.
  function fireMemberSessionJob(
    job: Cronjob,
    trigger: CronjobRun["trigger"],
    extra: {
      triggeredBy?: string;
      webhook?: NonNullable<CronjobRun["webhook"]>;
      slot?: FireSlot;
    },
    prompt: string,
  ): CronjobRun {
    const runId = generateCronjobRunId();
    const run = sessionRunRecord(
      job,
      runId,
      trigger,
      clock.now(),
      runStartFields(),
      {
        prompt,
        triggeredBy: extra.triggeredBy,
        webhook: extra.webhook,
        slotAt: extra.slot?.at,
      },
    );
    // Throws on a failed write: nothing starts, and a tick keeps the slot.
    appendRun(job.id, run);
    extra.slot?.commit();
    eventHandler({ type: "cronjob_run_updated", run });
    const owner: PreparingRun = {
      kind: "preparing",
      jobId: job.id,
      runId,
      trigger,
    };
    slots.hold(owner);
    void hostHold.call(job, "a schedule's start", () =>
      startMemberRun(job, run, owner, prompt),
    );
    return run;
  }

  // The checks of an isolated member's run through their host, then the
  // start, all for the job as it was at the fire (the row's snapshot). After
  // each await it stops, starting nothing, when the run lost its slot (a
  // delete ended it) or the server is stopping (the next boot ends the row,
  // start()); after the last, the host and limit checks run again. Any throw
  // ends the run failed: nothing here rejects.
  async function startMemberRun(
    job: Cronjob,
    run: CronjobRun,
    owner: PreparingRun,
    prompt: string,
  ): Promise<void> {
    const fail = (reason: LogText) =>
      endRun(
        owner,
        { status: "failed", reason },
        { previewText: renderLogText(english, reason) },
      );
    const goOn = () =>
      owns(owner) &&
      !(deps.isStopping ?? serverStopping)() &&
      cronjobs.some((value) => value.id === job.id);
    try {
      const refused = startRefusal(job);
      if (refused !== null) {
        fail(refused);
        return;
      }
      if (!memberHostConnected(job.userId!)) {
        const member = job.username ?? job.userId ?? "";
        fail(msg("systemEntries.scheduleRun.startNotReady", { member }));
        return;
      }
      const problem = await agentCwdProblem(job.cwd, job.userId);
      if (!goOn()) return;
      if (problem) {
        fail(runCwdText(problem, "start"));
        return;
      }
      const check = await deps.memberLimitCheck?.(job);
      if (!goOn()) return;
      if (check && check.refusal !== null) {
        fail(check.refusal);
        return;
      }
      const skills =
        (await deps.prepareSkillFolder?.(job.agentType, job.userId)) ?? true;
      if (!goOn()) return;
      if (!skills)
        console.error(
          `[cron] run ${run.id} of ${job.id} starts without the member's skills: their runner gave no skill folder`,
        );
      await prepareOfficeLoginFor(runSync(), job.userId, job.agentType, () =>
        buildEnvForUserId(job.userId),
      );
      if (!goOn()) return;
      // The checks again after the last await, in the start's own step: an
      // owner may have demoted the maker or saved a pack meanwhile.
      const late = startRefusal(job) ?? check?.recheck() ?? null;
      if (late !== null) {
        fail(late);
        return;
      }
      startRunSession(job, run, owner.trigger, prompt);
    } catch (err) {
      fail(errMessage(err) || "Cannot start");
    } finally {
      // A start that failed before its session ended the row itself; the
      // slot goes too. A session that started holds its own slot.
      slots.drop(owner);
    }
  }

  // The office sign-in in isolated members' own space
  // (server/office-login-sync.ts): the office's, unless a test injects one.
  const runSync = () => deps.officeLoginSync ?? sharedOfficeLoginSync();

  // The session of a run whose checks passed: the office's run in fire(),
  // an isolated member's after startMemberRun's checks.
  function startRunSession(
    job: Cronjob,
    run: CronjobRun,
    trigger: CronjobRun["trigger"],
    prompt: string,
  ): CronjobRun {
    const jobId = job.id;
    const runId = run.id;
    const placeholderSessionId = run.rootSessionId;
    // The run has no owner yet, so endRun cannot end it.
    const failStart = (reason: LogText): CronjobRun =>
      endRow(
        jobId,
        runId,
        { kind: "end", end: { status: "failed", reason } },
        (row) => afterRunEnd(row, true),
      ) ?? run;
    // One decision for the spawn and the prompt line (task 8db21c8b).
    const isolation = sessionIsolationForm({
      agentType: job.agentType,
      codexSandbox: job.codexSandbox,
    });
    const systemPrompt = buildCronjobSystemPrompt(
      job,
      runId,
      trigger,
      isolation,
    );
    // Resolve env up-front so a broken env file surfaces as a "Failed to create
    // session" run row instead of a stream-time error. Falls back to
    // process.env when no env file is configured for the cronjob owner.
    let environment: Pick<
      CreateSessionOptions,
      "env" | "environmentKey" | "environmentRevision" | "mcpServers"
    >;
    try {
      environment = resolveRunEnvironment(job.agentType, job.userId ?? null);
    } catch (err) {
      return failStart(
        msg("systemEntries.scheduleRun.envFailed", { error: errorText(err) }),
      );
    }
    // For Claude and Codex, mint this run's bearer after cwd and env validation
    // and inject it as ISOMUX_AGENT_TOKEN. OpenCode shares one server process,
    // so it gets no run token and its prompt advertises no token affordances.
    // Tokens are revoked on every terminal path: the createSession failure
    // below, and endRun for everything after the run's slot is set.
    //
    // The same rule applies to resumed and edit-forked turns through
    // buildRunSessionOptions.
    if (job.agentType !== "opencode") {
      const runToken = mintRunToken(jobId, runId, job.userId ?? null);
      environment.env = {
        ...(environment.env ?? officeAgentHost().baseEnv()),
        ISOMUX_AGENT_TOKEN: runToken,
      };
    }
    const opts: CreateSessionOptions = {
      isolation,
      agentId: cronjobRunStreamId(runId),
      cwd: job.cwd,
      systemPrompt,
      modelFamily: job.modelFamily,
      effort: job.effort,
      permissionMode: job.permissionMode,
      sandbox: job.codexSandbox,
      ...environment,
    };
    let session: BackendSession;
    try {
      session = getBackend(job.agentType).createSession(opts);
    } catch (err) {
      // Session never started; revoke the run token minted above (the run has
      // no owner yet, so endRun does not run for it).
      revokeRunToken(jobId, runId);
      return failStart(
        msg("systemEntries.scheduleRun.sessionFailed", {
          error: errorText(err),
        }),
      );
    }
    const stop = trackSession(jobId, session);

    const streamId = cronjobRunStreamId(runId);
    const active: SessionRun = {
      kind: "session",
      stop,
      jobId,
      runId,
      streamId,
      agentType: job.agentType,
      session,
      sessionId: null,
      launchedClaudeConfigDir:
        job.agentType === "claude" ? claudeConfigRoot(opts.env) : undefined,
      ...(job.agentType === "claude"
        ? { claudeEnvOwner: job.userId ?? null }
        : {}),
      rootSessionId: placeholderSessionId,
      consumerPromise: Promise.resolve(),
      hardTimeoutTimer: null,
      lastAssistantText: "",
      trigger,
      pendingEntries: [],
      toolCallTimestamps: new Map(),
      isResume: false,
    };
    slots.hold(active);
    active.consumerPromise = consumeUntilTurnCompleted(active);
    active.hardTimeoutTimer = scheduler.setTimeout(
      () => killOnTimeout(active),
      HARD_TIMEOUT_MS,
    );

    // Send the prompt as the first user message. session.send awaits the
    // backend's bootstrap (Codex: initialize + thread/start; Claude: SDK
    // handshake) and can reject if spawn / auth fails - wrap so async
    // bootstrap errors finalize the run instead of crashing the tick.
    void (async () => {
      try {
        // Member usage cap: a run of a member's cronjob. The run's slot is
        // set above; the same owner must still hold it after the provider
        // read.
        if (memberUsageCap().isEnabled() && managerCapped(job.userId)) {
          const admission = await memberUsageCap().admit(
            billingAccountFor(job.agentType, opts.env),
          );
          if (!owns(active)) return;
          if (admission.kind === "refused") {
            const text = usageCapText(admission);
            writeLog(active, "error", text);
            endRun(active, { status: "failed", reason: text });
            return;
          }
        }
        // The prompt was written ahead of time, by a member or an agent, and
        // may end in a webhook's data: no file mention in it is read.
        await session.send(defuseFileMentions(prompt));
      } catch (err) {
        // The run already ended (a kill, or a turn that ended before the send
        // settled): a late send failure is not news for it.
        if (!owns(active)) return;
        console.error(`Cronjob run ${runId} input error:`, errMessage(err));
        writeLog(
          active,
          "error",
          msg("systemEntries.scheduleRun.sendFailed", {
            error: errorText(err),
          }),
        );
        endRun(active, { status: "failed", reason: errorText(err) });
      }
    })();

    return run;
  }

  // Tracks a session in the step that started it, and answers its stop. A
  // run of a deleted schedule has no owner whose host can change.
  function trackSession(jobId: string, session: BackendSession): () => void {
    const job = cronjobs.find((value) => value.id === jobId);
    const { work, stop } = sessionHostWork(session);
    if (job) hostHold.track(job, work);
    return stop;
  }

  // The hard timeout of a session turn. Ends the turn only while it still
  // holds its run.
  function killOnTimeout(active: SessionRun): void {
    if (!owns(active)) return;
    writeLog(active, "error", timedOutText());
    endRun(active, { status: "timed_out", reason: timedOutText() });
  }

  // Throws when the row cannot be written (the tick then keeps the slot).
  function recordSkippedRun(
    job: Cronjob,
    slotAt: number,
    reason: LogText,
  ): CronjobRun {
    const runId = generateCronjobRunId();
    const now = clock.now();
    // Skipped runs never open a session, so there's deliberately no
    // <runId>/<sessionId>.jsonl on disk. The "skipped-<runId>" placeholder
    // satisfies the type; CronjobRunView shows "This run was skipped" without
    // attempting to render a transcript (loadRunLog returns [] for missing
    // files, which is handled by the empty-state branch).
    const run: CronjobRun = {
      id: runId,
      cronjobId: job.id,
      cronjobName: job.name,
      trigger: "scheduled",
      slotAt,
      startedAt: now,
      ...runEndFields({ status: "skipped", reason }, now),
      promptSnapshot: job.prompt,
      agentTypeSnapshot: job.agentType,
      modelFamilySnapshot: job.modelFamily,
      effortSnapshot: job.effort,
      cwdSnapshot: job.cwd,
      permissionModeSnapshot: job.permissionMode,
      ...(job.codexSandbox ? { codexSandboxSnapshot: job.codexSandbox } : {}),
      rootSessionId: `skipped-${runId}`,
      previewText: "",
    };
    appendRun(job.id, run);
    eventHandler({ type: "cronjob_run_updated", run });
    return run;
  }

  function hasInFlightScheduledRun(jobId: string): boolean {
    return slots.scheduledInFlight(jobId);
  }

  // The jobs of paused members whose pause has its row. In memory: a restart
  // in the pause gives one more.
  const pausedRows = new Set<string>();

  // Each due slot gets one row (a run or a skip, with slotAt): the row is
  // written first, then the job moves past the slot. A row that cannot be
  // written starts nothing and leaves the slot for the next tick; a crash
  // after the row is caught by the boot slot check. While company sign-in
  // pauses the job's member, only the first slot gets a row: a pause can last
  // for months.
  function tick() {
    noteLoopActivity("timer", "schedules");
    const now = clock.now();
    if (slotSaveDirty) saveSlots();
    runEnds.save();
    notices.sendWaiting();
    for (const job of cronjobs) {
      const paused = !!job.userId && deps.memberPaused?.(job.userId) === true;
      if (!paused) pausedRows.delete(job.id);
      if (!job.enabled) continue;
      if (job.nextFireAt === null || now < job.nextFireAt) continue;
      // Held: the slot stays, and one run takes it after the release.
      if (runsInFolder(job) && hostHold.held(job)) continue;
      const slotAt = job.nextFireAt;
      try {
        if (paused || hasInFlightScheduledRun(job.id)) {
          if (!paused)
            recordSkippedRun(
              job,
              slotAt,
              msg("systemEntries.scheduleRun.skippedInFlight"),
            );
          else if (!pausedRows.has(job.id)) {
            recordSkippedRun(
              job,
              slotAt,
              msg("systemEntries.scheduleRun.skippedPaused"),
            );
            pausedRows.add(job.id);
          }
          job.nextFireAt = nextSlot(job, job.lastFireAt ?? job.createdAt, now);
          saveSlots();
          eventHandler({ type: "cronjob_updated", cronjob: job });
          continue;
        }
        fire(job, "scheduled", {
          slot: { at: slotAt, commit: () => moveJobPastFire(job, now) },
        });
      } catch (err) {
        console.error(
          `Cronjob ${job.id}: a scheduled run did not start (a run with no record is tried again at the next tick):`,
          errMessage(err),
        );
      }
    }
  }

  // The job's fields after a fire at `at` (a tick, or the boot slot check
  // for a run whose fields were not saved), saved.
  function setFireFields(job: Cronjob, at: number): void {
    job.lastFireAt = at;
    // The fire the wait held back: the wait is over.
    if (job.limitWaitUntil !== undefined && at >= job.limitWaitUntil)
      delete job.limitWaitUntil;
    job.nextFireAt = nextSlot(job, at, at);
  }

  function moveJobPastFire(job: Cronjob, now: number): void {
    setFireFields(job, now);
    saveSlots();
    eventHandler({ type: "cronjob_updated", cronjob: job });
  }

  function runCronjobNow(id: string, username: string): CronjobRun | null {
    const job = cronjobs.find((c) => c.id === id);
    if (!job) return null;
    return fire(job, "manual", { triggeredBy: username });
  }

  // A webhook delivery's run (internal-docs/webhooks-design.md section 4b).
  // Like Run now: no `enabled` check and no in-flight skip, and a webhook run
  // never blocks a scheduled one. null when the job does not exist.
  function runCronjobFromWebhook(
    id: string,
    webhook: NonNullable<CronjobRun["webhook"]>,
    block: string,
  ): CronjobRun | null {
    const job = cronjobs.find((c) => c.id === id);
    if (!job) return null;
    return fire(job, "webhook", { webhook, block });
  }

  // The read-file and diff cards of a live run (cron-run-files.ts).
  const runFiles = createRunFiles({
    sessionOwner,
    findRun,
    findJob: (jobId) => cronjobs.find((value) => value.id === jobId),
    writeLog,
  });
  const emitCronjobRunReadFile: typeof runFiles.emitCronjobRunReadFile = (
    jobId,
    ...rest
  ) =>
    runCall(jobId, "a file that a run shows", () =>
      runFiles.emitCronjobRunReadFile(jobId, ...rest),
    );
  const emitCronjobRunDiff: typeof runFiles.emitCronjobRunDiff = (
    jobId,
    ...rest
  ) =>
    runCall(jobId, "a diff that a run shows", () =>
      runFiles.emitCronjobRunDiff(jobId, ...rest),
    );

  // A call for a run of job `jobId`, on its host: a hold waits for it.
  function runCall<T>(
    jobId: string,
    what: string,
    start: () => Promise<T>,
  ): Promise<T> {
    const job = cronjobs.find((value) => value.id === jobId);
    return hostHold.call(job, what, start);
  }

  // Append a one-off log entry without an active session. Used to surface
  // pre-flight errors (cwd invalid, leaf is a placeholder, etc.) so the user
  // sees them in the run transcript instead of the message vanishing.
  function emitRunErrorEntry(
    jobId: string,
    runId: string,
    message: LogText,
    metadata?: Record<string, unknown>,
  ) {
    const run = findRun(jobId, runId);
    if (!run) return;
    const sessionId = run.currentSessionId ?? run.rootSessionId;
    const entry = prepareLogEntry({
      id: `log-${clock.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: cronjobRunStreamId(runId),
      timestamp: clock.now(),
      kind: "error",
      ...logTextFields(message),
      ...(metadata ? { metadata } : {}),
    });
    appendRunLog(jobId, runId, sessionId, entry);
    eventHandler({ type: "log_entry", entry, jobId });
  }

  // Build CreateSessionOptions for a resumed cronjob run. The current run's
  // usage is rolled into priorRunsUsage before each resume, with the cost a
  // resumed Claude process counts on from (see rollRunSessionUsageOnResume).
  //
  // systemPrompt: re-built from the live cronjob config when still present so
  // resumed runs pick up office/cronjobs prompt edits. Claude and Codex keep
  // their old empty-prompt fallback after deletion. OpenCode refuses because
  // its shared environment profile can no longer be resolved from the job.
  //
  // env: resolved from the live cronjob's username (env file paths are
  // per-user, not snapshotted). Deleted Claude/Codex jobs fall back to
  // process.env. A broken env file throws here - the caller surfaces it as a
  // "Failed to resume" entry in the run transcript.
  function buildRunSessionOptions(
    run: CronjobRun,
    resumeSessionId: string,
  ): CreateSessionOptions {
    const job = cronjobs.find((c) => c.id === run.cronjobId);
    if (run.agentTypeSnapshot === "opencode" && !job) {
      throw openCodeDeletedJobError();
    }
    // One decision for the spawn and the prompt line (task 8db21c8b), from
    // the run's snapshots, as the session options below.
    const isolation = sessionIsolationForm({
      agentType: run.agentTypeSnapshot,
      codexSandbox: run.codexSandboxSnapshot,
    });
    const systemPrompt = job
      ? buildCronjobSystemPrompt(job, run.id, run.trigger, isolation)
      : "";
    // Resolve env before minting so a broken env file cannot leak a token.
    // Claude and Codex get a rotated RUN token. OpenCode gets no token because
    // its shared server cannot hold per-run authority. Spread
    // `env ?? process.env` so the subprocess keeps PATH/HOME/etc.
    //
    // Revoke ownership: the minted token has exactly one terminal owner - the
    // caller's resume-failure catch (revokeRunToken) if resumeSession throws
    // before installResumedActive, otherwise endRun once the run's slot holds
    // the turn.
    const environment = resolveRunEnvironment(
      run.agentTypeSnapshot,
      job?.userId ?? null,
    );
    environment.env = pinRunEnvironment(run, resumeSessionId, environment.env);
    // A resumed Claude process reports cost counting on from the session's
    // last cost-state. The roll records the last report; the backend reads
    // the cost-state on the run's host after the resume step, before the CLI
    // starts, and onRestoredCost lowers the base to it (as agent-manager
    // createSession). A refine that cannot be saved throws and stops the
    // start: out of resumeSession on the office host; on a runner host the
    // runner child is killed and its start fails.
    const claude = run.agentTypeSnapshot === "claude";
    rollRunSessionUsageOnResume(
      run.cronjobId,
      run.id,
      resumeSessionId,
      claude ? "last-reported" : null,
    );
    const roll = Symbol(resumeSessionId);
    if (claude) restoredCostRolls.set(run.id, roll);
    else restoredCostRolls.delete(run.id);
    const onRestoredCost = (restoredCostUSD: number | null) => {
      if (restoredCostUSD === null || restoredCostRolls.get(run.id) !== roll)
        return;
      setRunRestoredResumeCost(
        run.cronjobId,
        run.id,
        resumeSessionId,
        restoredCostUSD,
      );
    };
    if (run.agentTypeSnapshot !== "opencode") {
      const runToken = mintRunToken(run.cronjobId, run.id, job?.userId ?? null);
      environment.env = {
        ...(environment.env ?? officeAgentHost().baseEnv()),
        ISOMUX_AGENT_TOKEN: runToken,
      };
    }
    return {
      isolation,
      agentId: cronjobRunStreamId(run.id),
      cwd: run.cwdSnapshot,
      systemPrompt,
      modelFamily: run.modelFamilySnapshot,
      effort: run.effortSnapshot,
      permissionMode: run.permissionModeSnapshot,
      sandbox: run.codexSandboxSnapshot,
      ...environment,
      ...(claude ? { onRestoredCost } : {}),
    };
  }

  // Wire up a SessionRun around a backend session (resumed or freshly forked).
  // Reopens the run row as "running", starts the consumer + hard timeout, and
  // returns the active so callers can persist log entries / call session.send.
  // Throws when the row's state refuses the reopen: no turn runs on it.
  function installResumedActive(
    run: CronjobRun,
    session: BackendSession,
    stop: () => void,
    sessionId: string,
  ): SessionRun {
    const streamId = cronjobRunStreamId(run.id);
    const owner = cronjobs.find((c) => c.id === run.cronjobId)?.userId ?? null;
    const active: SessionRun = {
      kind: "session",
      stop,
      jobId: run.cronjobId,
      runId: run.id,
      streamId,
      agentType: run.agentTypeSnapshot,
      ...(run.agentTypeSnapshot === "claude" ? { claudeEnvOwner: owner } : {}),
      session,
      sessionId,
      rootSessionId: run.rootSessionId,
      consumerPromise: Promise.resolve(),
      hardTimeoutTimer: null,
      lastAssistantText: "",
      // Force trigger="manual" for resumed turns regardless of the run row's
      // original trigger. hasInFlightScheduledRun uses active.trigger to gate
      // the cron scheduler - if a user resumes a scheduled run, we don't want
      // the scheduler to suppress the cronjob's next regular fire while the
      // user-driven follow-up is in flight. (run.trigger on disk is unchanged
      // - that's history, not in-flight semantics.)
      trigger: "manual",
      pendingEntries: [],
      toolCallTimestamps: new Map(),
      isResume: true,
    };
    slots.hold(active);
    // Read after the hold: a row another owner holds reads "running", and a
    // restore to "running" does nothing.
    const row = findRun(run.cronjobId, run.id);
    const before: RunTerminalFields | null = row
      ? {
          status: row.status,
          endedAt: row.endedAt,
          errorReason: row.errorReason,
          errorReasonMessage: row.errorReasonMessage,
        }
      : null;
    try {
      // The run row goes back to "running" until endRun.
      if (!reopenRun(run.cronjobId, run.id))
        throw new Error("the run cannot be reopened");
      active.consumerPromise = consumeUntilTurnCompleted(active);
      active.hardTimeoutTimer = scheduler.setTimeout(
        () => killOnTimeout(active),
        HARD_TIMEOUT_MS,
      );
    } catch (err) {
      // A throw after the reopen wrote (its event, the consumer, the timer)
      // would leave the row "running" with no owner: put the ended fields back.
      if (before)
        endRow(run.cronjobId, run.id, { kind: "restore", to: before });
      throw err;
    }
    return active;
  }

  // Revoke a resumed turn's RUN token after a post-mint failure that happens
  // BEFORE installResumedActive hands ownership to endRun: a fork-metadata
  // / persistence throw in editRunMessageImpl steps 5–7, installResumedActive
  // itself throwing after it set the slot, or a refused send undoing a whole
  // install. Drops the slot when this session's turn holds it (and its hard
  // timeout) and closes the orphaned session. Idempotent (revoke + delete +
  // close all no-op if already done). Once install fully succeeds, endRun owns
  // the revoke on every other path.
  function abortResumedRunToken(
    jobId: string,
    runId: string,
    session: BackendSession,
  ): void {
    const held = sessionOwner(runId);
    if (held?.session === session && slots.drop(held)) {
      if (held.hardTimeoutTimer) {
        scheduler.clearTimeout(held.hardTimeoutTimer);
        held.hardTimeoutTimer = null;
      }
    }
    revokeRunToken(jobId, runId);
    restoredCostRolls.delete(runId);
    try {
      session.close();
    } catch {}
  }

  // Send a follow-up message into a finalized run by resuming the leaf session.
  // Resolves once the message is accepted (its user_message is in the run log)
  // or refused; it never waits for the turn. Every refusal is an HTTP-shaped
  // result, so the composer keeps the attempt (task 44872c41).
  async function sendRunMessage(
    jobId: string,
    runId: string,
    text: string,
    username?: string,
    device?: string,
    // REST boundary threads a messageId so the persisted/broadcast user_message
    // entry id equals the route response's ack. clientMessageId dedupes a
    // resend of an attempt that was accepted but whose response was lost.
    // asData: the sender is not a member at the keyboard (an agent, app,
    // run or API token), so the text is defused before the engine reads it.
    // stillAllowed: asked after the last wait, right before the turn starts.
    // The job can have passed to another owner meanwhile.
    opts?: {
      messageId?: string;
      clientMessageId?: string;
      asData?: boolean;
      stillAllowed?: () => boolean;
    },
  ): Promise<RunSendResult> {
    if (!opts?.clientMessageId)
      return sendRunMessageInner(jobId, runId, text, username, device, opts);
    // Keyed by sender as well, so one member cannot answer for another
    // member's attempt id.
    const claim = runSendDedupe.claim(
      runId,
      `${username ?? ""}\u0000${opts.clientMessageId}`,
    );
    if (claim.kind === "accepted") return { ok: true, deduped: true };
    if (claim.kind === "in_flight")
      return claim.wait.then((r) => (r.ok ? { ok: true, deduped: true } : r));
    let result: UserSendAcceptance = {
      ok: false,
      status: 500,
      code: "acceptance_missing",
      message: "The message did not reach an acceptance decision.",
    };
    try {
      result = await sendRunMessageInner(
        jobId,
        runId,
        text,
        username,
        device,
        opts,
      );
      return result;
    } finally {
      claim.settle(result);
    }
  }

  function sendRunMessageInner(
    ...args: Parameters<typeof sendIntoRun>
  ): Promise<UserSendAcceptance> {
    return runCall(args[0], "a message into a run", () => sendIntoRun(...args));
  }

  async function sendIntoRun(
    jobId: string,
    runId: string,
    text: string,
    username: string | undefined,
    device: string | undefined,
    opts:
      | {
          messageId?: string;
          asData?: boolean;
          stillAllowed?: () => boolean;
        }
      | undefined,
  ): Promise<UserSendAcceptance> {
    const notResumable = (message: string): UserSendAcceptance => ({
      ok: false,
      status: 409,
      code: "run_not_resumable",
      message,
    });
    const run = findRun(jobId, runId);
    if (!run)
      return {
        ok: false,
        status: 404,
        code: "run_not_found",
        message: "No such run.",
      };
    const noSession = runWithoutSession(run);
    if (noSession) return notResumable(noSession);
    // Synchronous claim - must happen before any await so a concurrent
    // send/edit for the same runId bails immediately. installResumedActive
    // replaces the claim with the turn; the `finally` below releases a claim
    // that is still there.
    if (runBusy(runId))
      return {
        ok: false,
        status: 409,
        code: "run_busy",
        message: "The run is busy. Send again when it stops.",
      };
    // The entry is a message each reader words; the API answer is its
    // English (API errors stay English).
    const refuse = (text: LogText): UserSendAcceptance => {
      emitRunErrorEntry(jobId, runId, text);
      return notResumable(renderLogText(english, text));
    };
    if (run.status === "skipped")
      return refuse(msg("systemEntries.scheduleRun.resumeSkipped"));
    const leaf = run.currentSessionId ?? run.rootSessionId;
    if (leaf.startsWith("pending-") || leaf.startsWith("skipped-"))
      return refuse(msg("systemEntries.scheduleRun.resumeNoInit"));
    const moved = runHostRefusal(run);
    if (moved) return refuse(moved);
    // The office's checks stay synchronous up to its claim; an isolated
    // member's run claims first (memberRunFolderCheck).
    const memberUserId = memberRunUserId(run);
    const checked =
      memberUserId !== null
        ? await memberRunFolderCheck(run, leaf, memberUserId)
        : { claim: null, problem: cwdProblem(run.cwdSnapshot) };
    const release = () => {
      if (checked.claim) slots.release(runId, checked.claim);
    };
    if (checked.problem) {
      release();
      return refuse(runCwdText(checked.problem, "resume"));
    }
    const precheckError = checkResumableSession(run, leaf);
    if (precheckError) {
      release();
      return refuse(precheckError);
    }

    const claim = checked.claim ?? slots.claim(runId);
    try {
      const changed: UserSendAcceptance = {
        ok: false,
        status: 409,
        code: "run_changed",
        message: "The run changed before the message was sent.",
      };
      const cap = await runTurnCap(run, username);
      if (cap.kind === "abandon") return changed;
      if (cap.kind === "refused") {
        emitRunErrorEntry(jobId, runId, cap.text);
        return {
          ok: false,
          status: 429,
          code: "usage_cap",
          message: renderLogText(english, cap.text),
        };
      }
      // After the last await: a change of host, or a pack saved meanwhile,
      // refuses the resume (before it, turnOffCronjob had no session to end).
      const late = runHostRefusal(run) ?? resumeRefusalFor(jobId);
      if (late) return refuse(late);
      if (opts?.stillAllowed?.() === false) return changed;
      let session: BackendSession;
      try {
        session = getBackend(run.agentTypeSnapshot).resumeSession(
          leaf,
          buildRunSessionOptions(run, leaf),
        );
      } catch (err) {
        // buildRunSessionOptions minted this turn's RUN token before resume.
        // Resume failed before installResumedActive, so endRun never runs
        // for it - revoke here so the token doesn't outlive the attempt. The
        // failure can be the refine's (setRunRestoredResumeCost throws).
        revokeRunToken(jobId, runId);
        restoredCostRolls.delete(runId);
        const failed = msg("systemEntries.scheduleRun.resumeFailed", {
          error: errorText(err),
        });
        emitRunErrorEntry(jobId, runId, failed);
        return {
          ok: false,
          status: 500,
          code: "resume_failed",
          message: renderLogText(english, failed),
        };
      }

      const stop = trackSession(jobId, session);

      // installResumedActive marks the row "running"; a refused send puts it
      // back.
      const before: RunTerminalFields = {
        status: run.status,
        endedAt: run.endedAt,
        errorReason: run.errorReason,
        errorReasonMessage: run.errorReasonMessage,
      };
      let active: SessionRun;
      try {
        active = installResumedActive(run, session, stop, leaf);
      } catch (err) {
        // installResumedActive threw after the mint (possibly after it set
        // the slot): revoke the token, drop any half-registered active,
        // close the orphaned session. endRun only owns the token once
        // install fully succeeds.
        abortResumedRunToken(jobId, runId, session);
        const failed = msg("systemEntries.scheduleRun.resumeFailed", {
          error: errorText(err),
        });
        emitRunErrorEntry(jobId, runId, failed);
        return {
          ok: false,
          status: 500,
          code: "resume_failed",
          message: renderLogText(english, failed),
        };
      }
      // asData: the engine gets the text defused, and the entry records what
      // it got (sdkText), so an edit of it finds the engine's message.
      const sentText = opts?.asData ? defuseFileMentions(text) : text;
      const meta: Record<string, unknown> | undefined =
        username || device || sentText !== text
          ? {
              ...(username ? { username } : {}),
              ...(device ? { device } : {}),
              ...(sentText !== text ? { sdkText: sentText } : {}),
            }
          : undefined;
      const saved = writeLog(
        active,
        "user_message",
        text,
        meta,
        undefined,
        opts?.messageId ? { id: opts.messageId } : undefined,
        { mustPersist: true },
      );
      if (!saved) {
        // Nothing was sent: undo the resume so the run is as it was, and the
        // member can send the same attempt again.
        abortResumedRunToken(jobId, runId, session);
        endRow(jobId, runId, { kind: "restore", to: before });
        return {
          ok: false,
          status: 500,
          code: "persist_failed",
          message: "The message could not be saved.",
        };
      }

      const prefix = formatPrefix({ username, device });
      const prefixedText = prefix ? `${prefix}${sentText}` : sentText;
      void (async () => {
        try {
          await session.send(prefixedText);
        } catch (err) {
          if (!owns(active)) return;
          console.error(`Cronjob run ${runId} send error:`, errMessage(err));
          writeLog(
            active,
            "error",
            msg("systemEntries.scheduleRun.sendFailed", {
              error: errorText(err),
            }),
          );
          endRun(active, { status: "failed", reason: errorText(err) });
        }
      })();
      // The text is in the run log; a later send failure is a turn error.
      return { ok: true };
    } finally {
      slots.release(runId, claim);
    }
  }

  function timedOutText(): LogMessage {
    return msg("systemEntries.scheduleRun.timedOut", {
      minutes: HARD_TIMEOUT_MS / 60_000,
    });
  }

  // Why a run's cwd cannot start, resume (a follow-up) or take an edit.
  function runCwdText(
    problem: CwdProblem,
    action: "start" | "resume" | "edit",
  ): LogMessage {
    const path = problem.path;
    const message = problem.message ?? "";
    if (action === "start") {
      if (problem.kind === "missing")
        return msg("systemEntries.scheduleRun.startCwd.missing", { path });
      if (problem.kind === "not_directory")
        return msg("systemEntries.scheduleRun.startCwd.notDirectory", {
          path,
        });
      return msg("systemEntries.scheduleRun.startCwd.inaccessible", {
        path,
        message,
      });
    }
    if (action === "resume") {
      if (problem.kind === "missing")
        return msg("systemEntries.scheduleRun.resumeCwd.missing", { path });
      if (problem.kind === "not_directory")
        return msg("systemEntries.scheduleRun.resumeCwd.notDirectory", {
          path,
        });
      return msg("systemEntries.scheduleRun.resumeCwd.inaccessible", {
        path,
        message,
      });
    }
    if (problem.kind === "missing")
      return msg("systemEntries.scheduleRun.editCwd.missing", { path });
    if (problem.kind === "not_directory")
      return msg("systemEntries.scheduleRun.editCwd.notDirectory", { path });
    return msg("systemEntries.scheduleRun.editCwd.inaccessible", {
      path,
      message,
    });
  }

  // Per-backend resume-precheck: a moved/renamed cwd or missing on-disk
  // session/rollout surfaces here as a readable error, rather than letting
  // the backend return an opaque "process exited with code 1" later. Returns
  // null when the session looks resumable; otherwise returns the error
  // message to surface in the run transcript.
  //
  // For Codex, CODEX_HOME is honored via the cronjob owner's env file, so
  // the rollout-file lookup happens under the *same* sessions/ dir the
  // actual session would use at resume - preventing a precheck pass under
  // process.env's CODEX_HOME and a resume-time failure under the user's.
  // The owner of `run`'s job when they are an isolated member, else null.
  function memberRunUserId(run: CronjobRun): string | null {
    const userId =
      cronjobs.find((value) => value.id === run.cronjobId)?.userId ?? null;
    return memberFolderHost(userId) ? userId : null;
  }

  // The folder check of a follow-up or an edit of an isolated member's run,
  // through their host. The claim comes first, before any await, so a second
  // send or edit meanwhile is busy; the caller releases it on a refusal. A
  // Claude run's session root is searched through their host and pinned, so
  // checkResumableSession and the turn's env read the pin.
  async function memberRunFolderCheck(
    run: CronjobRun,
    leaf: string,
    userId: string,
  ): Promise<{
    claim: ReturnType<typeof slots.claim>;
    problem: CwdProblem | null;
  }> {
    const claim = slots.claim(run.id);
    const problem = await agentCwdProblem(run.cwdSnapshot, userId);
    if (!problem && run.agentTypeSnapshot === "claude") {
      try {
        const root = await resolveClaudeSessionRootOnHost(
          leaf,
          run.cwdSnapshot,
          buildEnvForUserId(userId),
          getRunSessionClaudeConfigDir(run.cronjobId, run.id, leaf),
          userId,
        );
        ensureRunSessionClaudeConfigDir(run.cronjobId, run.id, leaf, root);
      } catch {
        // No root found (or no env): the precheck reports it.
      }
    }
    if (!problem)
      await prepareOfficeLoginFor(
        runSync(),
        userId,
        run.agentTypeSnapshot,
        () => pinRunEnvironment(run, leaf, buildEnvForUserId(userId)),
      );
    return { claim, problem };
  }

  function checkResumableSession(
    run: CronjobRun,
    leaf: string,
  ): LogText | null {
    // Build env once for both branches - Claude honors CLAUDE_CONFIG_DIR for
    // its project dir lookup, Codex honors CODEX_HOME for its sessions/ dir.
    // An environment load error is a real precheck failure: fall through to a clear
    // error rather than silently checking the wrong directory.
    const job = cronjobs.find((c) => c.id === run.cronjobId);
    if (run.agentTypeSnapshot === "opencode" && !job) {
      return msg("systemEntries.scheduleRun.openCodeJobDeleted");
    }
    let env: { [key: string]: string | undefined } | undefined;
    try {
      env = pinRunEnvironment(
        run,
        leaf,
        buildEnvForUserId(job?.userId ?? null),
      );
    } catch (err) {
      return msg("systemEntries.scheduleRun.envFailed", {
        error: errorText(err),
      });
    }
    return getBackend(run.agentTypeSnapshot).checkSessionResumable(leaf, {
      cwd: run.cwdSnapshot,
      env,
      environmentKey: environmentSourceKeyForUserId(job?.userId ?? null),
    });
  }

  // Edit-to-fork a user message in a finalized run. Mirrors agent-manager's
  // editMessage: asks the backend to fork the session before the target
  // message, persists fork lineage in the run's sessions.json, then resumes
  // the new leaf and sends the edited text.
  //
  // The matching strategy (content + occurrence-index) operates on the
  // backend-agnostic NormalizedMessage list so all three transcript shapes
  // look identical to this layer. Per-backend fork mechanics (Claude: SDK
  // forkSession at predecessor; Codex: thread/fork with beforeTurnId;
  // OpenCode: HTTP session fork) hide behind backend.forkSessionBeforeMessage.
  function editRunMessage(
    ...args: Parameters<typeof editInRun>
  ): Promise<void> {
    return runCall(args[0], "an edit in a run", () => editInRun(...args));
  }

  async function editInRun(
    jobId: string,
    runId: string,
    logEntryId: string,
    newText: string,
    username?: string,
    device?: string,
    // As sendRunMessage's asData and stillAllowed.
    opts?: {
      messageId?: string;
      asData?: boolean;
      stillAllowed?: () => boolean;
    },
  ): Promise<void> {
    const run = findRun(jobId, runId);
    // A run that sent a message to an agent has no session to edit; the
    // route answers 409 before it gets here.
    if (!run || runWithoutSession(run)) return;
    // Every exit that ends the edit without the edited message in the log
    // goes through here: the error entry keeps the edited text
    // (FAILED_EDIT_TEXT_KEY).
    const failEdit = (message: LogText) =>
      emitRunErrorEntry(jobId, runId, message, {
        [FAILED_EDIT_TEXT_KEY]: newText,
      });
    // Synchronous claim - see sendRunMessage. Without this,
    // getSessionMessages + forkSessionBeforeMessage below would race against
    // a second concurrent submission.
    if (runBusy(runId)) {
      failEdit(msg("systemEntries.scheduleRun.editBusy"));
      return;
    }
    if (run.status === "skipped") {
      failEdit(msg("systemEntries.scheduleRun.editSkipped"));
      return;
    }
    const leaf = run.currentSessionId ?? run.rootSessionId;
    if (leaf.startsWith("pending-") || leaf.startsWith("skipped-")) {
      failEdit(msg("systemEntries.scheduleRun.editNoInit"));
      return;
    }
    const moved = runHostRefusal(run);
    if (moved) {
      failEdit(moved);
      return;
    }
    // As in sendRunMessage: an isolated member's run claims first.
    const memberUserId = memberRunUserId(run);
    const checked =
      memberUserId !== null
        ? await memberRunFolderCheck(run, leaf, memberUserId)
        : { claim: null, problem: cwdProblem(run.cwdSnapshot) };
    const release = () => {
      if (checked.claim) slots.release(runId, checked.claim);
    };
    if (checked.problem) {
      release();
      failEdit(runCwdText(checked.problem, "edit"));
      return;
    }
    // The precheck sentence states the whole problem, so it stands alone.
    const precheckError = checkResumableSession(run, leaf);
    if (precheckError) {
      release();
      failEdit(precheckError);
      return;
    }

    const claim = checked.claim ?? slots.claim(runId);
    try {
      const cap = await runTurnCap(run, username);
      if (cap.kind === "abandon") return;
      if (cap.kind === "refused") {
        failEdit(cap.text);
        return;
      }
      await editRunMessageImpl(
        run,
        logEntryId,
        newText,
        leaf,
        username,
        device,
        opts,
      );
    } catch (err) {
      failEdit(
        msg("systemEntries.scheduleRun.editFailed", {
          error: errorText(err),
        }),
      );
    } finally {
      slots.release(runId, claim);
    }
  }

  async function editRunMessageImpl(
    run: CronjobRun,
    logEntryId: string,
    newText: string,
    leaf: string,
    username?: string,
    device?: string,
    opts?: {
      messageId?: string;
      asData?: boolean;
      stillAllowed?: () => boolean;
    },
  ): Promise<void> {
    const jobId = run.cronjobId;
    const runId = run.id;
    const failEdit = (message: LogText) =>
      emitRunErrorEntry(jobId, runId, message, {
        [FAILED_EDIT_TEXT_KEY]: newText,
      });
    const backend = getBackend(run.agentTypeSnapshot);
    let sessionAccess: SessionAccessOptions;
    try {
      sessionAccess = sessionAccessForRun(run);
    } catch (err) {
      failEdit(errorText(err));
      return;
    }

    // 1. Locate the target log entry in the run's transcript (with ancestry).
    const oldEntries = loadRunLogWithAncestors(jobId, runId, leaf);
    const targetEntry = oldEntries.find((e) => e.id === logEntryId);
    if (!targetEntry || targetEntry.kind !== "user_message") {
      failEdit(msg("systemEntries.scheduleRun.editMessageNotFound"));
      return;
    }

    // 2. Match the target to a position in the backend session's message list.
    //    Uses NormalizedMessage (role + text + uuid) so the matching is engine-
    //    agnostic - all three backends surface user turns identically here.
    let sessionMessages: Awaited<ReturnType<typeof backend.getSessionMessages>>;
    try {
      sessionMessages = await backend.getSessionMessages(
        leaf,
        run.cwdSnapshot,
        sessionAccess,
      );
    } catch (err) {
      failEdit(
        msg("systemEntries.scheduleRun.loadMessagesFailed", {
          error: errorText(err),
        }),
      );
      return;
    }
    // The cronjob's original prompt is the backend's first user message but
    // not a LogEntry (it's stored only as run.promptSnapshot), so it is left
    // out of the match: the log side starts at the first follow-up turn.
    //
    // stripOutboundEnvelope recovers `sdkText` from any turn where a built-in
    // block (such as a context-fullness notice)
    // contributed a prefix block - the SDK records the wrapped form built in
    // agent-turn.ts, but log entries only carry `sdkText`. Without the strip,
    // every edit on a turn that carried an envelope block would fall through to
    // the "could not locate" branch below.
    const backendUsers: EditBackendUser[] = [];
    let promptSkipped = false;
    sessionMessages.forEach((m, index) => {
      if (m.role !== "user") return;
      if (!promptSkipped) {
        promptSkipped = true;
        return;
      }
      backendUsers.push({ index, text: stripOutboundEnvelope(m.text) });
    });
    const logUsers: EditLogUser[] = oldEntries
      .filter((e) => e.kind === "user_message")
      .map((e) => ({ id: e.id, text: editLogUserText(e) }));
    const location = locateEditTarget(backendUsers, logUsers, logEntryId);
    if (location.kind === "missing") {
      failEdit(msg("systemEntries.scheduleRun.editMessageNotInSession"));
      return;
    }

    const movedAtFork = runHostRefusal(run);
    if (movedAtFork) {
      failEdit(movedAtFork);
      return;
    }

    // 3. Ask the backend to fork before the target message (null: the
    //    backend never recorded it, keep the whole history). Each backend
    //    handles its own fork mechanics:
    //      Claude: SDK forkSession at predecessor (excludes target)
    //      Codex:  thread/fork with beforeTurnId = the target's turn
    //    The result is either a linked fork (returns { sessionId,
    //    forkedFromSessionId }) or a fresh session (no id yet - fills on
    //    system_init). Cron only supports the linked-fork path because the
    //    "fresh" branch would lose the run's identity; if a backend returns
    //    "fresh" here, surface it as an error.
    const targetMessageId =
      location.kind === "found" ? sessionMessages[location.index].uuid : null;
    let newSessionId: string;
    try {
      const forkResult = await backend.forkSessionBeforeMessage(
        leaf,
        targetMessageId,
        sessionAccess,
      );
      if (forkResult.kind !== "fork") {
        failEdit(msg("systemEntries.scheduleRun.editNoFork"));
        return;
      }
      newSessionId = forkResult.sessionId;
      if (run.agentTypeSnapshot === "claude") {
        ensureRunSessionClaudeConfigDir(
          jobId,
          runId,
          newSessionId,
          claudeConfigRoot(sessionAccess.env),
        );
      }
    } catch (err) {
      failEdit(
        msg("systemEntries.scheduleRun.forkFailed", {
          error: errorText(err),
        }),
      );
      return;
    }

    // A change of host, or a pack saved, during the awaits above refuses the
    // resume.
    const late = runHostRefusal(run) ?? resumeRefusalFor(jobId);
    if (late) {
      failEdit(late);
      return;
    }
    // The run is no longer the sender's: no line in its chat.
    if (opts?.stillAllowed?.() === false) return;

    // 4. Resume the new fork. If this fails, do NOT update currentSessionId -
    //    leave the run pointing at the old leaf so a retry can start over.
    let session: BackendSession;
    try {
      session = backend.resumeSession(
        newSessionId,
        buildRunSessionOptions(run, newSessionId),
      );
    } catch (err) {
      // Symmetric to sendRunMessage: buildRunSessionOptions minted the RUN token
      // before this fork resume; it failed before installResumedActive, so
      // endRun never runs for it - revoke here.
      revokeRunToken(jobId, runId);
      restoredCostRolls.delete(runId);
      failEdit(
        msg("systemEntries.scheduleRun.forkStartFailed", {
          error: errorText(err),
        }),
      );
      return;
    }

    const stop = trackSession(jobId, session);

    // Steps 5–8 run AFTER buildRunSessionOptions minted this turn's RUN token
    // (it rides the resumed session env created at step 4) but BEFORE
    // installResumedActive hands token ownership to endRun. The persistence
    // / event-emit calls below can throw; without this guard a throw would leak
    // a live RUN token (and wedge the run). On any failure here revoke + clean up.
    let active: SessionRun;
    try {
      // 5. The target log entry may live in an ancestor's JSONL (if the user has
      //    forked before). Walk back to find which JSONL actually contains it,
      //    and point forkedFrom at that ancestor - keeps loadRunLogWithAncestors
      //    cutting at the right level.
      let forkFromSessionId = leaf;
      const leafEntries = loadRunLog(jobId, runId, leaf);
      if (!leafEntries.some((e) => e.id === logEntryId)) {
        const sessMap = loadRunSessionsMap(jobId, runId);
        let walk: string | undefined = sessMap[leaf]?.forkedFrom;
        const visited = new Set<string>([leaf]);
        while (walk && !visited.has(walk)) {
          visited.add(walk);
          const ancestorEntries = loadRunLog(jobId, runId, walk);
          if (ancestorEntries.some((e) => e.id === logEntryId)) {
            forkFromSessionId = walk;
            break;
          }
          walk = sessMap[walk]?.forkedFrom;
        }
      }

      // 6. Persist fork metadata, then update the run's currentSessionId so
      //    getRunTranscript walks back from the fork. The fork's usage starts
      //    at zero (session-usage.ts).
      persistRunSessionFork(
        jobId,
        runId,
        newSessionId,
        forkFromSessionId,
        logEntryId,
      );
      const updatedRun = updateRun(jobId, runId, {
        currentSessionId: newSessionId,
      });
      if (updatedRun)
        eventHandler({ type: "cronjob_run_updated", run: updatedRun });

      // 7. Re-emit the transcript up to (but not including) the edited entry so
      //    every connected client switches to the new branch immediately.
      const streamId = cronjobRunStreamId(runId);
      const parentEntries: LogEntry[] = [];
      for (const e of oldEntries) {
        if (e.id === logEntryId) break;
        parentEntries.push(e);
      }
      eventHandler({ type: "clear_logs", agentId: streamId });
      for (const e of parentEntries) {
        eventHandler({ type: "log_entry", entry: e, jobId });
      }

      // 8. Wire up the active run, persist the new edited message, send it.
      active = installResumedActive(
        updatedRun ?? run,
        session,
        stop,
        newSessionId,
      );
      active.failedEditText = newText;
    } catch (err) {
      abortResumedRunToken(jobId, runId, session);
      failEdit(
        msg("systemEntries.scheduleRun.forkStartFailed", {
          error: errorText(err),
        }),
      );
      return;
    }
    // As in sendRunMessageInner.
    const sentText = opts?.asData ? defuseFileMentions(newText) : newText;
    const editMeta: Record<string, unknown> | undefined =
      username || device || sentText !== newText
        ? {
            ...(username ? { username } : {}),
            ...(device ? { device } : {}),
            ...(sentText !== newText ? { sdkText: sentText } : {}),
          }
        : undefined;
    writeLog(
      active,
      "user_message",
      newText,
      editMeta,
      undefined,
      opts?.messageId ? { id: opts.messageId } : undefined,
    );
    const editPrefix = formatPrefix({ username, device });
    const prefixedText = editPrefix ? `${editPrefix}${sentText}` : sentText;
    void (async () => {
      try {
        await session.send(prefixedText);
      } catch (err) {
        if (!owns(active)) return;
        console.error(`Cronjob run ${runId} edit-send error:`, errMessage(err));
        writeLog(
          active,
          "error",
          msg("systemEntries.scheduleRun.editFailed", {
            error: errorText(err),
          }),
        );
        endRun(active, { status: "failed", reason: errorText(err) });
      }
    })();
  }

  // The boot slot check: while the job's overdue slot has its scheduled
  // row in runs.json (a crash or a failed save after that row), set the
  // job's fields as the tick did after it, and go on with the next slot.
  // Returns true when it moved the job. A runs.json that cannot be read
  // counts as holding a row for every overdue slot: a corrupt file can lose
  // slots, never run one twice.
  function moveJobPastSlotsWithRows(job: Cronjob, now: number): boolean {
    let rows: CronjobRun[] | null;
    try {
      rows = loadRunsStrict(job.id);
    } catch (err) {
      console.error(
        `Cronjob ${job.id}: runs.json cannot be read; its overdue runs are skipped:`,
        errMessage(err),
      );
      rows = null;
    }
    let moved = false;
    // Each step moves nextFireAt later; the bound only guards a schedule
    // whose next slot does not move.
    for (let i = 0; i < 10_000; i++) {
      const slotAt = job.nextFireAt;
      if (slotAt === null || slotAt > now) break;
      const row =
        rows === null
          ? null
          : rows.find((r) => r.trigger === "scheduled" && r.slotAt === slotAt);
      if (rows !== null && !row) break;
      if (!row) setFireFields(job, slotAt);
      else if (row.status === "skipped")
        job.nextFireAt = nextSlot(
          job,
          job.lastFireAt ?? job.createdAt,
          row.startedAt,
        );
      else setFireFields(job, row.startedAt);
      moved = true;
      if (job.nextFireAt === slotAt) break;
    }
    return moved;
  }

  function startCronjobScheduler() {
    // Load configs and cronjobsPrompt (with one-shot migration from the legacy
    // location in office-config.json - see migrateCronjobsPromptFromOfficeConfig).
    cronjobs = loadCronjobs();
    // userid migration: legacy cronjobs had only a `username` snapshot for
    // identity. Resolve to the stable user.id so env selection from now on
    // goes through buildEnvForUserId(job.userId), unaffected by renames.
    let cronjobsMigrated = 0;
    for (const job of cronjobs) {
      if (typeof job.userId === "string" && job.userId) {
        // Its owner's name now (renamed before task 3278f29c). No record: kept.
        const owner = getUserById(job.userId);
        if (!owner || owner.name === job.username) continue;
        job.username = owner.name;
      } else if (job.username) {
        const owner = getUserByName(job.username);
        job.userId = owner?.id ?? null;
        if (!owner) {
          console.log(
            `[migration] cronjob "${job.name}" (username="${job.username}") has no matching user record; runs unowned`,
          );
        }
      } else {
        job.userId = null;
      }
      cronjobsMigrated++;
    }
    if (cronjobsMigrated > 0) {
      // Persist the upgraded shape so next boot doesn't re-run the
      // migration on every record.
      saveCronjobs(cronjobs);
    }
    migrateCronjobsPromptFromOfficeConfig();
    cronjobsPrompt = loadCronjobsPrompt();

    const now = clock.now();
    let dirty = false;
    for (const job of cronjobs) {
      const schedule = clampSchedule(job.schedule);
      // Keep an overdue slot so the initial tick fires it as the catch-up;
      // recomputing from `now` would skip to the next future slot. A slot
      // that already has its row (a crash or a failed save after the row)
      // is moved past instead; the first overdue slot with no row is then
      // the catch-up.
      if (
        job.enabled &&
        schedule.type !== "none" &&
        typeof job.nextFireAt === "number" &&
        job.nextFireAt <= now
      ) {
        if (moveJobPastSlotsWithRows(job, now)) dirty = true;
        continue;
      }
      const anchor = job.lastFireAt ?? job.createdAt;
      const next = nextSlot({ ...job, schedule }, anchor, now);
      if (next !== job.nextFireAt) {
        job.nextFireAt = next;
        dirty = true;
      }
    }
    if (dirty) saveSlots();

    for (const jobId of listAllCronjobIdsOnDisk()) {
      const runs = loadRuns(jobId);
      let mutated = false;
      for (const r of runs) {
        if (r.status === "running") {
          Object.assign(
            r,
            runEndFields(
              {
                status: "failed",
                reason: msg("systemEntries.scheduleRun.serverRestarted"),
              },
              now,
            ),
          );
          mutated = true;
        }
      }
      if (mutated) saveRuns(jobId, runs);
    }

    scheduler.setTimeout(() => tick(), 5_000); // initial tick after small delay
    scheduler.setInterval(() => tick(), TICK_INTERVAL_MS);
  }

  // The rule: session-usage.ts. Every session of every run adds its total,
  // and its usage split (server/usage-split.ts).
  function readCronjobLifetimeUsage(jobId: string): CronjobLifetimeUsage {
    const totals = emptyBucket();
    const entries = loadRuns(jobId).flatMap((run) =>
      Object.values(loadRunSessionsMap(jobId, run.id)),
    );
    for (const entry of entries) addBucket(totals, sessionUsageTotal(entry));
    const split = sumSplits(entries);
    return split ? { ...totals, split } : totals;
  }

  // Explicitly assembled public surface. listCronjobs and readCronjobLifetimeUsage
  // are also forwarded by the module-read bridge below for
  // command-handlers/usage-report.
  return {
    // Isolated members whose live Claude run is on the office sign-in in
    // their own space (server/office-login-sync.ts).
    officeClaudeMembers: () =>
      membersOnOfficeClaude(
        slots.sessionOwners().map((active) => ({
          userId: cronjobs.find((job) => job.id === active.jobId)?.userId,
          dir:
            active.launchedClaudeConfigDir ??
            (active.agentType === "claude"
              ? getRunSessionClaudeConfigDir(
                  active.jobId,
                  active.runId,
                  active.sessionId ?? active.rootSessionId,
                )
              : null),
        })),
      ),
    onCronjobEvent,
    processesStopped,
    listCronjobs,
    getCronjobsPrompt,
    setCronjobsPrompt,
    addCronjob,
    updateCronjob,
    setCronjobOwner,
    moveCronjobsToHost,
    holdJobs,
    deleteCronjob,
    turnOffCronjob,
    getRunsForCronjob,
    getAllRunsByJob,
    getRunTranscript,
    jobIdForRun,
    buildCronjobSystemPrompt,
    runCronjobNow,
    runCronjobFromWebhook,
    findRun,
    emitCronjobRunReadFile,
    emitCronjobRunDiff,
    sendRunMessage,
    editRunMessage,
    startCronjobScheduler,
    readCronjobLifetimeUsage,
  };
}

// Production factory: wires today's defaults (real backend resolver, env/user
// resolution, the cronjob-persistence module, the system clock, and global
// timers). No global side effects. isomux-office.ts calls this at boot; tests build
// createCronjobManager(...) with fakes (FakeBackend, fake clock/scheduler,
// in-memory persistence) instead.
export function createProductionCronjobManager(overrides?: {
  resolveBackend?: typeof defaultResolveBackend;
  limitRefusal?: CronjobManagerDeps["limitRefusal"];
  memberLimitCheck?: CronjobManagerDeps["memberLimitCheck"];
  resumeRefusal?: CronjobManagerDeps["resumeRefusal"];
  prepareSkillFolder?: CronjobManagerDeps["prepareSkillFolder"];
  deliverToAgent?: CronjobManagerDeps["deliverToAgent"];
  reportFailure?: CronjobManagerDeps["reportFailure"];
  clearFailure?: CronjobManagerDeps["clearFailure"];
  resolveOpenCodeSkillPaths?: CronjobManagerDeps["resolveOpenCodeSkillPaths"];
  resolveSkillFolder?: CronjobManagerDeps["resolveSkillFolder"];
  resolveOpenCodeLaunch?: CronjobManagerDeps["resolveOpenCodeLaunch"];
}): CronjobManager {
  return createCronjobManager({
    ...(overrides?.limitRefusal
      ? { limitRefusal: overrides.limitRefusal }
      : {}),
    ...(overrides?.memberLimitCheck
      ? { memberLimitCheck: overrides.memberLimitCheck }
      : {}),
    ...(overrides?.resumeRefusal
      ? { resumeRefusal: overrides.resumeRefusal }
      : {}),
    ...(overrides?.prepareSkillFolder
      ? { prepareSkillFolder: overrides.prepareSkillFolder }
      : {}),
    ...(overrides?.deliverToAgent
      ? { deliverToAgent: overrides.deliverToAgent }
      : {}),
    ...(overrides?.reportFailure
      ? { reportFailure: overrides.reportFailure }
      : {}),
    ...(overrides?.clearFailure
      ? { clearFailure: overrides.clearFailure }
      : {}),
    resolveBackend: overrides?.resolveBackend ?? defaultResolveBackend,
    resolveEnv: defaultResolveEnv,
    resolveEnvironmentKey: defaultResolveEnvironmentKey,
    resolveEnvironmentRevision: defaultResolveEnvironmentRevision,
    resolveMcpServers: (userId) =>
      mcpServersForUserId(createMcpServerSources(), userId),
    ...(overrides?.resolveOpenCodeSkillPaths
      ? { resolveOpenCodeSkillPaths: overrides.resolveOpenCodeSkillPaths }
      : {}),
    ...(overrides?.resolveSkillFolder
      ? { resolveSkillFolder: overrides.resolveSkillFolder }
      : {}),
    ...(overrides?.resolveOpenCodeLaunch
      ? { resolveOpenCodeLaunch: overrides.resolveOpenCodeLaunch }
      : {}),
    resolveUser: defaultResolveUser,
    memberPaused: (userId) => !companyAllows(userId, "schedule"),
    runCommand: startScheduleCommand({ buildEnvForUserId: defaultResolveEnv }),
    persistence: cronPersistence,
    clock: { now: Date.now },
    scheduler: {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    },
    renderMemoryForPrompt: (refs) => memoryStore.renderForPromptMulti(refs),
  });
}

// listCronjobs / readCronjobLifetimeUsage are read
// by command-handlers.ts and usage-report.ts, which don't hold the manager
// instance. Rather than thread the instance through their signatures (deferred
// until handler/module ownership is clearer), isomux-office.ts registers the production
// instance once at boot and these module-level functions forward to it. This
// mirrors the existing provider-registration idiom (setRoomsSnapshotProvider,
// setOfficeEnvFileProvider). Registration-only: no lazy construction, and it
// throws if used before registration so a missing wire fails loudly.

let productionForModuleReads: CronjobManager | null = null;

// isomux-office.ts passes the production instance at boot. Tests may pass null to clear
// the registration so a fake instance doesn't leak into a shared test process.
export function registerProductionCronjobManagerForModuleReads(
  manager: CronjobManager | null,
): void {
  productionForModuleReads = manager;
}

function requireProductionForModuleReads(): CronjobManager {
  if (!productionForModuleReads) {
    throw new Error(
      "CronjobManager production instance not registered for module reads. " +
        "isomux-office.ts must call registerProductionCronjobManagerForModuleReads() at boot.",
    );
  }
  return productionForModuleReads;
}

export function listCronjobs(): Cronjob[] {
  return requireProductionForModuleReads().listCronjobs();
}

export type CronjobLifetimeUsage = UsageBucket & { split?: PersistedSplit };

export function readCronjobLifetimeUsage(jobId: string): CronjobLifetimeUsage {
  return requireProductionForModuleReads().readCronjobLifetimeUsage(jobId);
}
