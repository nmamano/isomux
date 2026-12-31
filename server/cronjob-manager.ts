// Cronjob scheduler + per-run backend session lifecycle.
//
// Scheduler tick: every 60s, looks at every enabled cronjob and fires those
// whose nextFireAt has passed. A job with the "none" schedule never fires on
// the clock. Overlap rule: if a *scheduled* run is still in flight for the
// same cronjob, write a "skipped" row instead of firing. Manual "Run now" and
// webhook runs bypass the overlap rule. A slot that came due while the server
// was down fires once on the first tick after boot, however many were missed.
// A session run that a restart cut goes on once after the boot, and holds its
// slot meanwhile (cronjob-restart.ts).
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
//
// The parts of a run have their own files: what it starts with
// (cronjob-run-environment.ts), its log (cronjob-run-log.ts), and the messages
// and edits after it (cronjob-run-follow-ups.ts).

import { companyAllows } from "./company-sign-in/accounts.ts";
import { claudeConfigRoot } from "./claude-session-root.ts";
import { noteLoopActivity } from "./event-loop-stall.ts";
import {
  membersOnOfficeClaude,
  prepareOfficeLoginFor,
} from "./office-login-sync.ts";
import { hostFor, memberRunnerAnswers } from "./member-hosts.ts";
import { removeClaudeSessionFiles } from "./backends/claude/engine-env.ts";
import {
  agentCwdProblem,
  agentHome,
  memberFolderHost,
  resolveAgentCwd,
} from "./agent-folder.ts";
import { serverStopping } from "./server-stop.ts";
import { english } from "./i18n.ts";
import {
  msg,
  renderLogText,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { bootTicksNow } from "./marked-process-end.ts";
import { errorText } from "./localized-error.ts";
import {
  failureStreak,
  noticeDue,
  unattended,
} from "./cronjob-failure-notice.ts";
import {
  createMcpServerSources,
  mcpServersForUserId,
  mcpStartWait,
} from "./mcp-servers.ts";
import {
  billingAccountFor,
  managerCapped,
  memberUsageCap,
  usageCapText,
} from "./member-usage-cap.ts";
import {
  generateCronjobId,
  generateCronjobRunId,
  cronjobRunStreamId,
  runsInFolder,
  MIN_INTERVAL_MINUTES,
  type AgentBackendType,
  type CodexSandboxMode,
  type Cronjob,
  type CronjobRun,
  type CronjobPermissionMode,
  type CronjobTarget,
  type LogEntry,
  type Schedule,
} from "../shared/types.ts";
import { nextScheduledFire } from "../shared/schedule-next-fire.ts";
import { localTimeZone, validTimeZone } from "../shared/time-zone.ts";
import {
  createCronjobHostHold,
  sessionHostWork,
  type ScheduleHold,
  type ScheduleOf,
} from "./cronjob-host-hold.ts";
import type { JudgedSchedule } from "./agent-host-move.ts";
import { createRunFiles } from "./cron-run-files.ts";
import {
  fireCommandJob,
  fireToAgentJob,
  startScheduleCommand,
  type AgentFireDeps,
  type FireSlot,
} from "./cron-agent-fire.ts";
import { cwdProblem, resolveCwd } from "./cwd-utils.ts";
import { defuseFileMentions } from "../shared/identity.ts";
import { errMessage } from "../shared/errors.ts";
import {
  addBucket,
  emptyBucket,
  sessionUsageTotal,
  type UsageBucket,
} from "./session-usage.ts";
import { officeAgentHost } from "./agent-host.ts";
import { getBackend as defaultResolveBackend } from "./backends/index.ts";
import { hasMemberOsUser, sameAgentHost } from "./member-os-users.ts";
import { officeFolderTaken, type TakenFolder } from "./office-folder-rule.ts";
import { assertMemberOpen } from "./member-removal.ts";
import { sessionIsolationForm } from "./process-isolation-state.ts";
import { memoryStore } from "./memory-store.ts";
import type {
  BackendSession,
  CreateSessionOptions,
  NormalizedEvent,
} from "./backends/types.ts";
import { sumSplits, type PersistedSplit } from "./usage-split.ts";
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
  environmentSourceKeyForUserId as defaultResolveEnvironmentKey,
  environmentSourceRevisionForUserId as defaultResolveEnvironmentRevision,
} from "./env-loader.ts";
import { mintRunToken, revokeRunToken } from "./identity/tokens.ts";
import { getUserById, getUserByName as defaultResolveUser } from "./users.ts";
// The cron persistence surface is injected as a whole (see CronPersistence /
// CronjobManagerDeps). Imported as a namespace so the production factory
// can pass it verbatim and the dep type can be derived from it without drift.
import * as cronPersistence from "./cronjob-persistence.ts";
import {
  runEndFields,
  runStartFields,
  runTransitionPatch,
  type RunEnd,
  type RunTerminalFields,
  turnRunEnd,
  type RunTransition,
} from "./cronjob-run-state.ts";
import {
  createRunSlots,
  type PreparingRun,
  type RunOwner,
  type SessionRun,
} from "./cronjob-run-slots.ts";
import { createRunEnds, createRunNotices } from "./cronjob-run-ends.ts";
import {
  createServerStays,
  endCouldBeServerStop,
  goOnRefused,
  planCutRun,
  rowNamesNoSession,
  usedRunMs,
  type CutRunPlan,
} from "./cronjob-restart.ts";
import { restartWakeDelayMs } from "./restart-wake.ts";
import { usageLimitStoppedText } from "./limit-resume.ts";
import type {
  CronjobEvent,
  CronjobManagerDeps,
} from "./cronjob-manager-deps.ts";
import {
  createRunEnvironment,
  openCodeDeletedJobError,
  runCwdText,
  sessionAccount,
} from "./cronjob-run-environment.ts";
import {
  dropPastWaits,
  hasLimitWait,
  limitHold,
  runLimitAhead,
} from "./cronjob-limit-wait.ts";
import {
  keyFingerprint,
  type ScheduleFallback,
  type ScheduleSignIn,
} from "./provider-fallback.ts";
import { createRunFollowUps } from "./cronjob-run-follow-ups.ts";
import { sentTimeStamp } from "./sent-time.ts";
import {
  createRunLog,
  loginHintText,
  silentAuthFailure,
  stoppedByGuard,
} from "./cronjob-run-log.ts";

// The slot a scheduled fire is for (tick): `at` is the job's nextFireAt
// that came due, written on the row as slotAt; `commit` moves the job past
// it. Each fire path calls commit right after the row's write and before it
// announces or starts anything, so a throwing write leaves the slot.
export type { FireSlot };

// CronjobManager was a singleton function-module (module-level cronjobs /
// cronjobsPrompt / eventHandler + exported functions). It is now an
// instantiable unit: createCronjobManager(deps) owns its collaborators;
// createProductionCronjobManager() (bottom of file) wires today's defaults.
// CronjobManager does NOT own officeState (rooms/agents are AgentManager's);
// its deps are the backend resolver, an event sink, env + user resolution,
// run/config persistence, and a clock + scheduler seam so schedule firing is
// deterministically testable. The factory has no global side effects.

// Public surface of a CronjobManager instance, derived from the explicitly
// assembled return object below. (See handoff note re: ReturnType vs a
// hand-written interface.)
export type CronjobManager = ReturnType<typeof createCronjobManager>;

// A schedule after it left its folder, and why (CronjobManager.leaveFolders).
interface LeftFolder {
  job: Cronjob;
  why: TakenFolder;
}

export function createCronjobManager(deps: CronjobManagerDeps) {
  const getBackend = deps.resolveBackend;
  const { resolveUser: getUserByName, clock, scheduler } = deps;
  // Bind the injected persistence surface to the same local names the body
  // already uses, so the run/config persistence call sites stay unchanged.
  const {
    loadCronjobs,
    saveCronjobs,
    saveCronjobsOrThrow,
    loadCronjobHistory,
    updateCronjobHistory,
    loadCronjobsPrompt,
    saveCronjobsPrompt,
    migrateCronjobsPromptFromOfficeConfig,
    loadRuns,
    loadRunsStrict,
    appendRun,
    updateRunOrThrow,
    findRun,
    appendRunLog,
    loadRunLogWithAncestors,
    loadRunSessionsMap,
    getRunSessionClaudeConfigDir,
    rollRunSessionUsageOnResume,
    setRunRestoredResumeCost,
    listAllCronjobIdsOnDisk,
    runHadSession,
  } = deps.persistence;

  const isStopping = deps.isStopping ?? serverStopping;
  const serverStays = createServerStays({ scheduler, isStopping });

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
    job: (jobId) => cronjobs.find((c) => c.id === jobId),
    afterLimit: (job) => {
      const signIn = signInOf(job);
      return (
        limitHold(job, signIn, clock.now()) ??
        (signIn.kind === "office" ? "office" : null)
      );
    },
    report: (job, notice, onCard) => deps.reportFailure?.(job, notice, onCard),
  });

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

  // The runs of schedules whose host changes (cronjob-host-hold.ts).
  const hostHold = createCronjobHostHold({
    listJobs: () => cronjobs,
    endRuns: (jobIds) => {
      for (const id of jobIds)
        endJobRuns(id, msg("systemEntries.scheduleRun.hostMoving"));
    },
    loadRuns,
    loadHistory: loadCronjobHistory,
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
    const schedule = hostHold.schedule(run.cronjobId);
    if (schedule && hostHold.held(schedule))
      return msg("systemEntries.scheduleRun.hostMoving");
    const job = cronjobs.find((value) => value.id === run.cronjobId);
    const past = job ? undefined : loadCronjobHistory()[run.cronjobId];
    const hostChanges = (job ?? past)?.hostChanges ?? 0;
    return hostChanges === (run.hostChanges ?? 0) && !past?.ownerIsolated
      ? null
      : msg("systemEntries.scheduleRun.oldHost");
  }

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

  // The parts of a run ask for a job and for the prompt at each use: both
  // change while the manager lives.
  const jobOf = (jobId: string) => cronjobs.find((c) => c.id === jobId);
  const environment = createRunEnvironment({
    deps,
    slots,
    jobOf,
    schedulePrompt: () => cronjobsPrompt,
  });
  const {
    runSync,
    buildCronjobSystemPrompt,
    runEnv,
    resolveRunEnvironment,
    pinRunEnvironment,
    memberRunUserId,
    prepareMemberResume,
    checkResumableSession,
  } = environment;
  const log = createRunLog({ deps, slots, jobOf, jobIdForRun, eventHandler });
  const {
    processNormalizedEvent,
    processesStopped,
    writeLog,
    writeLoginHintIfAuthNeeded,
  } = log;
  const { sendRunMessage, editRunMessage, continueRun } = createRunFollowUps({
    deps,
    environment,
    log,
    slots,
    runEnds,
    restoredCostRolls,
    hardTimeoutMs: HARD_TIMEOUT_MS,
    jobOf,
    eventHandler,
    runCall,
    runHostRefusal,
    buildRunSessionOptions,
    trackSession,
    consumeUntilTurnCompleted,
    killOnTimeout,
    endRow,
    endRun,
    endsForReal,
    sendOwnTurn,
  });

  function computeNextFire(
    schedule: Schedule,
    anchor: number,
    now: number = clock.now(),
  ): number | null {
    return nextScheduledFire(schedule, anchor, now);
  }

  // The sign-in a session of the job starts on now
  // (server/provider-fallback.ts).
  function signInOf(job: Cronjob): ScheduleSignIn {
    return (
      deps.signInFallback?.signIn(
        job.userId,
        job.agentType,
        job.modelFamily,
      ) ?? { kind: "none" }
    );
  }

  // The usage-limit reset that the job's next fire waits for, after `now`.
  function holdOf(job: Cronjob, now: number): number | null {
    return hasLimitWait(job, now) ? limitHold(job, signInOf(job), now) : null;
  }

  // The job's next slot after `now`, and not before its usage-limit wait:
  // then the first slot at or after the reset (task 420faed7).
  function nextSlot(job: Cronjob, anchor: number, now: number): number | null {
    const slot = computeNextFire(job.schedule, anchor, now);
    const wait = holdOf(job, now);
    if (slot === null || wait === null) return slot;
    const afterReset = computeNextFire(job.schedule, anchor, wait - 1);
    return afterReset === null ? slot : Math.max(slot, afterReset);
  }

  // Where the job's next fire belongs when one of its waits begins or ends
  // between fires. A due slot that nothing holds stays: it still gets its run.
  function alignedSlot(job: Cronjob, now: number): number | null {
    const slot = job.nextFireAt;
    if (slot !== null && slot <= now && holdOf(job, now) === null) return slot;
    return nextSlot(job, job.lastFireAt ?? job.createdAt, now) ?? slot;
  }

  // A usage limit stopped `run` of the job. On the member's own sign-in it
  // starts their fallback. The job's next scheduled fire waits for the reset
  // while it would meet the same limit (cronjob-limit-wait.ts). The wait is
  // kept on the job, so a restart keeps it. Returns whose limit it was.
  function recordLimitStop(
    job: Cronjob,
    run: Pick<SessionRun, "agentType" | "account">,
    stop: NonNullable<SessionRun["limitStop"]>,
  ): ReturnType<ScheduleFallback["stopped"]> | undefined {
    const whose = deps.signInFallback?.stopped(
      job.userId,
      run.agentType,
      run.account,
      stop,
    );
    const now = clock.now();
    const resetsAt = stop.resetsAtMs;
    if (resetsAt === undefined || resetsAt <= now) return whose;
    if (job.schedule.type === "none") return whose;
    if (whose === "office") {
      // A run of the job's earlier engine, or a limit of one model family
      // that the job left.
      if (run.agentType !== job.agentType) return whose;
      if (stop.family && stop.family !== job.modelFamily) return whose;
      job.officeLimitWaitUntil = Math.max(
        job.officeLimitWaitUntil ?? 0,
        resetsAt,
      );
    } else job.limitWaitUntil = Math.max(job.limitWaitUntil ?? 0, resetsAt);
    job.nextFireAt = alignedSlot(job, now);
    saveCronjobs(cronjobs);
    eventHandler({ type: "cronjob_updated", cronjob: job });
    return whose;
  }

  // Moves the job's next slot when its wait began or ended without a run (the
  // owner changed the fallback, a sign-in came or went): the tick does it
  // before it looks for due slots.
  function realignSlot(job: Cronjob, now: number): void {
    if (job.nextFireAt === null || !hasLimitWait(job, now)) return;
    const next = alignedSlot(job, now);
    if (next === job.nextFireAt) return;
    job.nextFireAt = next;
    saveSlots();
    eventHandler({ type: "cronjob_updated", cronjob: job });
  }

  // After the row of an ended run is saved: a cleared failure ask on a
  // completed run, and a failure notice when one is due
  // (cronjob-failure-notice.ts). firstEnd: the run's own end, not the end of
  // a follow-up into it. limited: a usage limit, or a member's key that
  // cannot pay, stopped the run. onCard: the member's shared card tells this
  // failure, so an earlier ask of the job closes. A deleted job gets nothing.
  // Never throws: run ends happen in stream consumers and timers.
  function afterRunEnd(
    row: CronjobRun,
    firstEnd: boolean,
    limited = false,
    onCard = false,
  ): void {
    try {
      const job = cronjobs.find((c) => c.id === row.cronjobId);
      if (!job) return;
      if (row.status === "completed" || onCard) {
        notices.drop(job.id);
        deps.clearFailure?.(job);
      }
      if (row.status === "completed") return;
      if (!firstEnd || !unattended(row.trigger)) return;
      if (row.status !== "failed" && row.status !== "timed_out") return;
      const streak = failureStreak(loadRuns(job.id));
      if (!noticeDue(streak)) return;
      notices.send(job.id, { run: row, streak, limited, onCard });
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
  // gets the owner's home, and it is off when it runs in a folder. The same on
  // one host for a folder that may not stay (office-folder-rule.ts).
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
    if (
      cronjobs[idx].userId === userId ||
      (sameAgentHost(cronjobs[idx].userId, userId) &&
        officeFolderTaken(cronjobs[idx].cwd, userId) === null)
    )
      next = { ...cronjobs[idx], userId, username };
    else {
      const old = cronjobs[idx];
      stopJobRuns(old, msg("systemEntries.scheduleRun.oldHost"), "all");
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

  // The schedules of `userId` whose folder the office user may not use
  // (officeFolderTaken) get `to`, in one save; each one that runs in a folder
  // is off. For a member whose OS user is off now. Answers the ones that
  // changed.
  function leaveFolders(userId: string, to: string): LeftFolder[] {
    const changes: { prev: Cronjob; next: Cronjob; why: TakenFolder }[] = [];
    const after = cronjobs.map((prev) => {
      const why =
        prev.userId === userId ? officeFolderTaken(prev.cwd, userId) : null;
      if (why === null) return prev;
      const owner = { id: userId, name: prev.username };
      const next = onNewHost(prev, owner, to);
      changes.push({ prev, next, why });
      return next;
    });
    if (changes.length === 0) return [];
    cronjobs = after;
    saveCronjobs(cronjobs);
    for (const { prev, next } of changes)
      eventHandler({ type: "cronjob_updated", cronjob: next, previous: prev });
    return changes.map(({ next, why }) => ({ job: next, why }));
  }

  // `job` of its new owner. `folder`: the folder it gets when it cannot keep
  // its own. A new host or a new folder closes its earlier runs.
  function onNewHost(
    job: Cronjob,
    to: { id: string; name: string | null },
    folder: string | null,
  ): Cronjob {
    // A hold keeps it: it is asked before the owner changes.
    hostHold.held(job);
    return {
      ...job,
      userId: to.id,
      username: to.name,
      ...(!sameAgentHost(job.userId, to.id) ||
      (folder !== null && folder !== job.cwd)
        ? { hostChanges: (job.hostChanges ?? 0) + 1 }
        : {}),
      ...(folder === null
        ? {}
        : { cwd: folder, enabled: job.enabled && !runsInFolder(job) }),
    };
  }

  // Holds the schedules that `mine` matches (cronjob-host-hold.ts).
  function holdJobs(mine: (job: ScheduleOf) => boolean): ScheduleHold {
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
    updateCronjobHistory((history) => {
      history[cronjob.id] = { lastName: cronjob.name };
    });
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
    // The office's limit was the earlier engine's or model's.
    if (
      next.officeLimitWaitUntil !== undefined &&
      (engineChanged || next.modelFamily !== prev.modelFamily)
    ) {
      delete next.officeLimitWaitUntil;
      next.nextFireAt = alignedSlot(next, clock.now());
    }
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
      delete next.officeLimitWaitUntil;
      next.nextFireAt = computeNextFire(
        next.schedule,
        next.lastFireAt ?? next.createdAt,
        clock.now(),
      );
    }
    cronjobs[idx] = next;
    saveCronjobs(cronjobs);
    updateCronjobHistory((history) => {
      history[next.id] = { lastName: next.name };
    });
    eventHandler({ type: "cronjob_updated", cronjob: next, previous: prev });
    return next;
  }

  function deleteCronjob(id: string): boolean {
    const idx = cronjobs.findIndex((c) => c.id === id);
    if (idx < 0) return false;
    const removed = cronjobs[idx];
    const { userId, createdByAgentId, createdAt } = removed;
    // First: a stop of the office in between keeps the owner.
    updateCronjobHistory((history) => {
      history[removed.id] = {
        lastName: removed.name,
        ...(removed.hostChanges ? { hostChanges: removed.hostChanges } : {}),
        ...(hasMemberOsUser(userId) ? { ownerIsolated: true } : {}),
        owner: { userId, createdByAgentId, createdAt },
      };
    });
    cronjobs.splice(idx, 1);
    saveCronjobs(cronjobs);
    stopJobRuns(removed, msg("systemEntries.scheduleRun.jobDeleted"));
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

  // endJobRuns, and the end of the processes: of a command its whole session,
  // of a session turn also what its commands left. `which`: "all" as in
  // CronjobHostHold.end.
  function stopJobRuns(
    job: Cronjob,
    reason: LogText,
    which: "all" | "running" = "running",
  ): void {
    // Read before the runs give up their slots.
    const stopped = {
      owners: slots
        .ownersOf(job.id)
        .flatMap((run) => (run.kind === "session" ? [run.streamId] : [])),
      startedBefore: bootTicksNow(),
    };
    endJobRuns(job.id, reason);
    hostHold.end(job, which === "all" ? which : stopped);
  }

  // Turns job `id` off and ends its runs with `reason`, also when it was
  // already off (Run now can make a live run).
  function turnOffCronjob(id: string, reason: LogText): boolean {
    const job = cronjobs.find((c) => c.id === id);
    if (!job) return false;
    // The runs end first: a throw from the write's fan-out leaves none live.
    stopJobRuns(job, reason);
    if (job.enabled) updateCronjob(id, { enabled: false });
    return true;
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

  // Consume the backend's normalized event stream until the run's single turn
  // completes (or fails). On the first `turn_completed` for this run turn,
  // finalize the run row (status from the event) and close the session via
  // endRun. Backend streams are persistent across turns, so we MUST stop
  // reading once the turn is done - otherwise a successful Codex run would
  // stay open until the hard timeout. Same one-turn shape applies to resumed
  // and edit-forked sessions installed via installResumedActive.
  //
  // An end that a stop of the server can have caused waits, before it is
  // logged (endsForReal).
  async function consumeUntilTurnCompleted(active: SessionRun) {
    try {
      for await (const ev of active.session.stream()) {
        // A replaced run (a refused send undid its resume, and a retry
        // installed a new one) must not write into the run's log.
        if (!owns(active)) return;
        if (
          failedEnd(ev) &&
          (isStopping() || endCouldBeServerStop(failedEnd(ev)!)) &&
          !(await endsForReal(active))
        )
          return;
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
        // An end that answers the engine's own input is not this turn's: a
        // resumed session can report one first.
        if (ev.kind === "turn_completed" && !ev.engineInput) {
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
      // After a kill or an end, the close ended the stream: the run is not the
      // turn's any more.
      if (!(await endsForReal(active))) return;
      endRun(active, {
        status: "failed",
        reason: msg("systemEntries.scheduleRun.streamEnded"),
      });
    } catch (err) {
      // The run already ended (a kill closed the session): not news for it.
      if (!(await endsForReal(active))) return;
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

  // The failed end that an event is for a turn, or null.
  function failedEnd(
    ev: NormalizedEvent,
  ): Parameters<typeof endCouldBeServerStop>[0] | null {
    if (ev.kind === "error") return { status: "failed", error: ev.message };
    return ev.kind === "turn_completed" &&
      !ev.engineInput &&
      ev.status !== "completed"
      ? ev
      : null;
  }

  // Whether an end of the run `owner` holds counts, asked before it leaves a
  // trace. False when the run is not the owner's any more, and when the server
  // stops: that end is the stop's, the row stays "running", and the next boot
  // goes on with it (cronjob-restart.ts).
  async function endsForReal(owner: RunOwner): Promise<boolean> {
    return owns(owner) && (await serverStays()) && owns(owner);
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
    const limitStop = owner.kind === "session" ? owner.limitStop : undefined;
    const job = cronjobs.find((c) => c.id === owner.jobId);
    let limited = limitStop !== undefined;
    let fallsBack = false;
    if (job && owner.kind === "session" && limitStop) {
      try {
        const whose = recordLimitStop(job, owner, limitStop);
        // The next runs stay on the office key, which cannot pay either: the
        // notice does not offer it as the way out.
        if (limitStop.keyCannotPay && whose === "office") limited = false;
        fallsBack = whose === "member" && signInOf(job).kind === "office";
      } catch (err) {
        console.error(
          `[cron] the usage-limit wait of ${job.id} failed: ${errMessage(err)}`,
        );
      }
    }
    const firstEnd = !(owner.kind === "session" && owner.turn === "followUp");
    const onCard = job !== undefined && tellOutages(job, owner, end, fallsBack);
    endRow(
      owner.jobId,
      owner.runId,
      { kind: "end", end },
      (row) => afterRunEnd(row, firstEnd, limited, onCard),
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

  // What the end of any OpenCode run says about the causes that others share
  // (server/opencode-outages.ts). fallsBack: the next runs go to the office
  // sign-in, so nothing is down. True: the member's card covers this failure.
  function tellOutages(
    job: Cronjob,
    owner: RunOwner,
    end: RunEnd,
    fallsBack: boolean,
  ): boolean {
    if (owner.kind !== "session" || owner.agentType !== "opencode")
      return false;
    const { model, activatedAt, outage, account } = owner;
    const { userId } = job;
    if (end.status === "completed") {
      deps.openCodeOutages?.works({ userId, model, startedAt: activatedAt });
      return false;
    }
    if (!outage || fallsBack) return false;
    const key =
      account && "apiKey" in account ? keyFingerprint(account.apiKey) : null;
    return (
      deps.openCodeOutages?.failed({
        ...outage,
        userId,
        item: { kind: "schedule", id: job.id },
        model,
        key,
      }) ?? false
    );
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
    const owner = active.claudeEnvOwner;
    void removeClaudeSessionFiles(() => hostFor(owner), active.streamId);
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
    serverStays,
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
    // After a restart, the first refresh of an MCP server's sign-in runs:
    // the session starts when it is done, as a member's after its checks.
    if (deps.mcpStartWait?.(job.userId)) {
      startAfterChecks(job, run, async () => ({
        recheck: () => deps.limitRefusal?.(job) ?? null,
      }));
      return run;
    }
    return startRunSession(job, run, "first");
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
      turn: "first",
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
      // Chosen once, here: the run and every turn into it stay there.
      ...(startState.status === "running" &&
      job.agentType !== "opencode" &&
      signInOf(job).kind === "office"
        ? { officeFallback: true as const }
        : {}),
      ...(job.hostChanges ? { hostChanges: job.hostChanges } : {}),
    };
  }

  // An isolated member's session job (member-os-user-design.md, slice 3):
  // the run is recorded running and holds a "preparing" slot, so a tick
  // meanwhile records a skip and a send or an edit into it is busy; the
  // checks then run through the member's host (memberRunChecks). A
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
    startAfterChecks(job, run, (goOn) => memberRunChecks(job, run, goOn));
    return run;
  }

  // Starts the session of `run`, whose row says running, after `checks` and
  // the wait for its MCP servers (mcpStartWait), all for the job as it was at
  // the fire (the row's snapshot). The run holds a "preparing" slot meanwhile.
  // After each await it stops, starting nothing, when the run lost its slot (a
  // delete ended it) or the server is stopping (the next boot goes on with the
  // run); after the last, the host and limit checks run again. A refusal or a
  // throw ends the run failed, once a stop would have shown (a stop ends the
  // member's runner too): nothing here rejects.
  function startAfterChecks(
    job: Cronjob,
    run: CronjobRun,
    checks: (goOn: () => boolean) => Promise<RunChecks>,
    start: () => void = () => {
      startRunSession(job, run, "first");
    },
    // Of a run that goes on after a restart: its slot, held from the boot.
    owner: PreparingRun = holdPreparing(run),
    failure: (reason: LogText) => LogText = (reason) => reason,
  ): void {
    const fail = async (why: LogText) => {
      if (!(await endsForReal(owner))) return;
      const reason = failure(why);
      endRun(
        owner,
        { status: "failed", reason },
        { previewText: renderLogText(english, reason) },
      );
    };
    const goOn = () =>
      owns(owner) &&
      !isStopping() &&
      cronjobs.some((value) => value.id === job.id);
    void hostHold.call(job, "a schedule's start", async () => {
      try {
        const checked = await checks(goOn);
        if (!goOn()) return;
        if ("refusal" in checked) {
          await fail(checked.refusal);
          return;
        }
        await deps.mcpStartWait?.(job.userId);
        if (!goOn()) return;
        // The checks again after the last await, in the start's own step: an
        // owner may have demoted the maker or saved a pack meanwhile.
        const late = startRefusal(job) ?? checked.recheck();
        if (late !== null) {
          await fail(late);
          return;
        }
        start();
      } catch (err) {
        await fail(errorText(err) || "Cannot start");
      } finally {
        // A start that failed before its session ended the row itself; the
        // slot goes too. A session that started holds its own slot.
        slots.drop(owner);
      }
    });
  }

  function holdPreparing(run: CronjobRun): PreparingRun {
    const owner: PreparingRun = {
      kind: "preparing",
      jobId: run.cronjobId,
      runId: run.id,
      trigger: run.trigger,
    };
    slots.hold(owner);
    return owner;
  }

  // What the checks before a start give: why it may not start, or the limit
  // check to run again in the start's own step.
  type RunChecks = { refusal: LogText } | { recheck: () => LogText | null };

  // The checks of an isolated member's run through their host. When `goOn`
  // is false after an await, the caller starts nothing whatever this gives.
  async function memberRunChecks(
    job: Cronjob,
    run: CronjobRun,
    goOn: () => boolean,
  ): Promise<RunChecks> {
    const stopped: RunChecks = { recheck: () => null };
    const refused = startRefusal(job);
    if (refused !== null) return { refusal: refused };
    const answers = await memberRunnerAnswers(job.userId!);
    if (!goOn()) return stopped;
    if (!answers) {
      const member = job.username ?? job.userId ?? "";
      return {
        refusal: msg("systemEntries.scheduleRun.startNotReady", { member }),
      };
    }
    const problem = await agentCwdProblem(job.cwd, job.userId);
    if (!goOn()) return stopped;
    if (problem) return { refusal: runCwdText(problem, "start") };
    const check = await deps.memberLimitCheck?.(job);
    if (!goOn()) return stopped;
    if (check && check.refusal !== null) return { refusal: check.refusal };
    const skills =
      (await deps.prepareSkillFolder?.(job.agentType, job.userId)) ?? true;
    if (!goOn()) return stopped;
    if (!skills)
      console.error(
        `[cron] run ${run.id} of ${job.id} starts without the member's skills: their runner gave no skill folder`,
      );
    await prepareOfficeLoginFor(runSync(), job.userId, job.agentType, () =>
      runEnv(run, job.userId),
    );
    return { recheck: () => check?.recheck() ?? null };
  }

  // A run that a restart cut goes on (planCutRun), in the slot that `owner`
  // holds since the boot. `held`: the job as it is now, with the folder, the
  // engine and the rights that the run started with, so that every check of a
  // start judges what will run. Its target and command are left out: an edit
  // may have added one, and the run is still a session in that folder.
  function goOnAfterCut(
    owner: PreparingRun,
    plan: Extract<CutRunPlan, { do: "goOn" }>,
  ): void {
    const live = jobOf(owner.jobId);
    const run = findRun(owner.jobId, owner.runId);
    // A delete or a pack ended the run meanwhile.
    if (!owns(owner) || !live || run?.status !== "running") {
      slots.drop(owner);
      return;
    }
    const { target: _target, command: _command, ...rest } = live;
    const held: Cronjob = {
      ...rest,
      cwd: run.cwdSnapshot,
      agentType: run.agentTypeSnapshot,
      modelFamily: run.modelFamilySnapshot,
      effort: run.effortSnapshot,
      permissionMode: run.permissionModeSnapshot,
      codexSandbox: run.codexSandboxSnapshot,
      hostChanges: run.hostChanges,
    };
    const leaf = run.currentSessionId ?? run.rootSessionId;
    const memberId = memberRunUserId(run);
    // In the start's own step, after the last await.
    const mayGoOn = (limits: () => LogText | null) => (): LogText | null => {
      if (held.userId && deps.memberPaused?.(held.userId))
        return msg("systemEntries.scheduleRun.ownerPaused");
      const signIn = signInOf(held);
      // The waits as they are now: an edit meanwhile replaced the job.
      const waits = jobOf(owner.jobId) ?? live;
      const reset = runLimitAhead(waits, run, signIn, clock.now());
      if (reset !== null) return usageLimitStoppedText(reset);
      const problem = memberId === null ? cwdProblem(held.cwd) : null;
      if (problem) return runCwdText(problem, "start");
      return (
        limits() ?? (plan.fromStart ? null : checkResumableSession(run, leaf))
      );
    };
    startAfterChecks(
      held,
      run,
      async (goOn) => {
        if (memberId === null)
          return { recheck: mayGoOn(() => deps.limitRefusal?.(held) ?? null) };
        const checked = await memberRunChecks(held, run, goOn);
        if ("refusal" in checked || !goOn()) return checked;
        if (!plan.fromStart) {
          const problem = await prepareMemberResume(run, leaf, memberId);
          if (problem) return { refusal: runCwdText(problem, "start") };
        }
        return { recheck: mayGoOn(checked.recheck) };
      },
      () => {
        // Before the session opens: whatever stops it now, the next boot does
        // not go on with it again. Throws on a failed write.
        const marked = updateRunOrThrow(run.cronjobId, run.id, (row) =>
          row.status === "running" ? { turn: "continued" } : null,
        );
        if (!marked) throw new Error("the run ended");
        if (plan.fromStart) startRunSession(held, marked, "continued");
        else continueRun(marked, plan.leftMs);
      },
      owner,
      goOnRefused,
    );
  }

  // The session of a run whose checks passed: the office's run in fire(),
  // or the start in startAfterChecks. The prompt is the row's.
  function startRunSession(
    job: Cronjob,
    run: CronjobRun,
    turn: "first" | "continued",
  ): CronjobRun {
    const { trigger, promptSnapshot: prompt } = run;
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
      environment = resolveRunEnvironment(run, job.userId ?? null);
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
      model: job.modelFamily,
      activatedAt: clock.now(),
      session,
      account: sessionAccount(job.agentType, opts.env),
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
      turn,
      limitMs: HARD_TIMEOUT_MS,
    };
    slots.hold(active);
    active.consumerPromise = consumeUntilTurnCompleted(active);
    active.hardTimeoutTimer = scheduler.setTimeout(
      () => killOnTimeout(active),
      HARD_TIMEOUT_MS,
    );

    // The time goes first (server/sent-time.ts), but not before a "/": the
    // engine runs a command only at the start of the message.
    const stamp = prompt.trimStart().startsWith("/")
      ? ""
      : sentTimeStamp(clock.now(), opts.env?.TZ ?? localTimeZone());
    // The prompt was written ahead of time, by a member or an agent, and may
    // end in a webhook's data: no file mention in it is read.
    sendOwnTurn(
      active,
      job.userId,
      opts.env,
      `${stamp}${defuseFileMentions(prompt)}`,
    );

    return run;
  }

  // Sends the message of the run's own turn: the prompt, or the one that lets
  // it go on after a restart. session.send awaits the backend's bootstrap
  // (Codex: initialize + thread/start; Claude: SDK handshake) and can reject if
  // spawn / auth fails - wrap so async bootstrap errors finalize the run
  // instead of crashing the tick.
  function sendOwnTurn(
    active: SessionRun,
    userId: string | null | undefined,
    env: CreateSessionOptions["env"],
    text: string,
  ): void {
    void (async () => {
      try {
        if (active.turn === "continued" && active.sessionId)
          writeLog(
            active,
            "system",
            msg("systemEntries.scheduleRun.continued"),
          );
        // Member usage cap: a run of a member's cronjob. The caller set the
        // run's slot; the same owner must still hold it after the provider
        // read.
        if (memberUsageCap().isEnabled() && managerCapped(userId)) {
          const admission = await memberUsageCap().admit(
            billingAccountFor(active.agentType, env),
          );
          if (!owns(active)) return;
          if (admission.kind === "refused") {
            const reason = usageCapText(admission);
            writeLog(active, "error", reason);
            endRun(active, { status: "failed", reason });
            return;
          }
        }
        await active.session.send(text);
      } catch (err) {
        // The run already ended (a kill, or a turn that ended before the send
        // settled): a late send failure is not news for it.
        if (!(await endsForReal(active))) return;
        console.error(
          `Cronjob run ${active.runId} input error:`,
          errMessage(err),
        );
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
  }

  // Tracks a session in the step that started it, and answers its stop.
  function trackSession(jobId: string, session: BackendSession): () => void {
    const job = hostHold.schedule(jobId);
    const { work, stop } = sessionHostWork(session);
    if (job) hostHold.track(job, work);
    return stop;
  }

  // The hard timeout of a session turn. Ends the turn only while it still
  // holds its run. The wait for the engine's shared server (task 20832b49)
  // has the same limit of its own: a turn that went on after it gets that
  // time back, once.
  function killOnTimeout(active: SessionRun): void {
    if (!owns(active)) return;
    const wait = active.session.serverWait?.();
    if (wait?.waiting) {
      const reason = msg("systemEntries.scheduleRun.waitedForServer", {
        minutes: Math.max(1, Math.round(active.limitMs / 60_000)),
      });
      writeLog(active, "error", reason);
      endRun(active, { status: "timed_out", reason });
      return;
    }
    if (wait && wait.waitedMs > 0 && !active.waitGivenBack) {
      active.waitGivenBack = true;
      active.hardTimeoutTimer = scheduler.setTimeout(
        () => killOnTimeout(active),
        wait.waitedMs,
      );
      return;
    }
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
      realignSlot(job, now);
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
    // The fire a wait held back: the wait is over.
    dropPastWaits(job, at);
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
    return hostHold.call(hostHold.schedule(jobId), what, start);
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
    const environment = resolveRunEnvironment(run, job?.userId ?? null);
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

  function timedOutText(): LogMessage {
    return msg("systemEntries.scheduleRun.timedOut", {
      minutes: HARD_TIMEOUT_MS / 60_000,
    });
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

  // The rows that still say running: their runs were cut. Each ends here, or
  // takes its slot here, before the first tick, and goes on later: once the
  // agents are restored, a few at a time, as their own wakes do
  // (restart-wake.ts).
  function settleCutRuns(agentsReady: Promise<unknown> | undefined): void {
    if (agentsReady) notices.hold();
    const goOns: { at: number; start: () => void }[] = [];
    for (const jobId of listAllCronjobIdsOnDisk())
      for (const row of loadRuns(jobId)) {
        if (row.status !== "running") continue;
        const plan = planCutRun(row, {
          jobExists: jobOf(jobId) !== undefined,
          hadSession: !rowNamesNoSession(row) || runHadSession(jobId, row.id),
          usedMs: usedRunMs(
            row,
            loadRunLogWithAncestors(
              jobId,
              row.id,
              row.currentSessionId ?? row.rootSessionId,
            ).at(-1)?.timestamp ?? null,
            HARD_TIMEOUT_MS,
          ),
          limitMs: HARD_TIMEOUT_MS,
        });
        if (plan.do === "end") {
          const { reason, told } = plan;
          endRow(
            jobId,
            row.id,
            { kind: "end", end: { status: "failed", reason } },
            (saved) => told && afterRunEnd(saved, true),
          );
          continue;
        }
        const owner = holdPreparing(row);
        goOns.push({
          at: row.startedAt,
          start: () => goOnAfterCut(owner, plan),
        });
      }
    goOns.sort((a, b) => a.at - b.at);
    const go = () => {
      notices.release();
      goOns.forEach(({ start }, i) =>
        scheduler.setTimeout(start, restartWakeDelayMs(i)),
      );
    };
    // A restore that failed leaves nothing to wait for.
    if (agentsReady)
      agentsReady.then(go, go).catch((err: unknown) => {
        console.error("[cron] the cut runs did not go on:", errMessage(err));
      });
    else go();
  }

  // `agentsReady`: settles when the agents are restored. Until then no run goes
  // on, and no failure notice goes out: the maker of a schedule is not known.
  function startCronjobScheduler(agentsReady?: Promise<unknown>) {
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

    settleCutRuns(agentsReady);

    scheduler.setTimeout(() => tick(), 5_000); // initial tick after small delay
    scheduler.setInterval(() => tick(), TICK_INTERVAL_MS);
  }

  // The server's stop hook (office-managers.ts): what the next boot needs to go
  // on with the runs that the stop cuts. First the ends that wait: such a run
  // is not cut. A run that went on before does not go on again, and a run that
  // waits for its go-on keeps the time of its first cut.
  function serverStops(): void {
    runEnds.save();
    const now = clock.now();
    for (const active of slots.sessionOwners()) {
      if (active.turn !== "first") continue;
      const { jobId, runId, sessionId } = active;
      try {
        updateRunOrThrow(jobId, runId, (row) =>
          row.status === "running"
            ? {
                cutAt: now,
                // The save of the session's id can have failed.
                ...(sessionId && rowNamesNoSession(row)
                  ? { rootSessionId: sessionId, currentSessionId: sessionId }
                  : {}),
              }
            : null,
        );
      } catch (err) {
        console.error(
          `[cron] the stop time of run ${runId} of ${jobId} is not saved: ${errMessage(err)}`,
        );
      }
    }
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
    leaveFolders,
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
    serverStops,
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
  openCodeOutages?: CronjobManagerDeps["openCodeOutages"];
  resolveOpenCodeSkillPaths?: CronjobManagerDeps["resolveOpenCodeSkillPaths"];
  resolveSkillFolder?: CronjobManagerDeps["resolveSkillFolder"];
  resolveOpenCodeLaunch?: CronjobManagerDeps["resolveOpenCodeLaunch"];
  signInFallback?: CronjobManagerDeps["signInFallback"];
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
    ...(overrides?.openCodeOutages
      ? { openCodeOutages: overrides.openCodeOutages }
      : {}),
    resolveBackend: overrides?.resolveBackend ?? defaultResolveBackend,
    resolveEnv: defaultResolveEnv,
    resolveEnvironmentKey: defaultResolveEnvironmentKey,
    resolveEnvironmentRevision: defaultResolveEnvironmentRevision,
    resolveMcpServers: (userId) =>
      mcpServersForUserId(createMcpServerSources(), userId),
    mcpStartWait: (userId) => mcpStartWait(createMcpServerSources(), userId),
    ...(overrides?.resolveOpenCodeSkillPaths
      ? { resolveOpenCodeSkillPaths: overrides.resolveOpenCodeSkillPaths }
      : {}),
    ...(overrides?.resolveSkillFolder
      ? { resolveSkillFolder: overrides.resolveSkillFolder }
      : {}),
    ...(overrides?.resolveOpenCodeLaunch
      ? { resolveOpenCodeLaunch: overrides.resolveOpenCodeLaunch }
      : {}),
    ...(overrides?.signInFallback
      ? { signInFallback: overrides.signInFallback }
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
