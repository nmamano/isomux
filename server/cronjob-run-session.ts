// The session of a run: its row and the checks before it, its start, its one
// turn, the hard timeout, and what its end releases.
import { claudeConfigRoot } from "./claude-session-root.ts";
import { prepareOfficeLoginFor } from "./office-login-sync.ts";
import { hostFor, memberRunnerAnswers } from "./member-hosts.ts";
import { removeClaudeSessionFiles } from "./backends/claude/engine-env.ts";
import { agentCwdProblem } from "./agent-folder.ts";
import {
  msg,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { errorText } from "./localized-error.ts";
import {
  billingAccountFor,
  managerCapped,
  memberUsageCap,
  usageCapText,
} from "./member-usage-cap.ts";
import {
  cronjobRunStreamId,
  type Cronjob,
  type CronjobRun,
} from "../shared/types.ts";
import { localTimeZone } from "../shared/time-zone.ts";
import { sessionHostWork, type CronjobHostHold } from "./cronjob-host-hold.ts";
import { defuseFileMentions } from "../shared/identity.ts";
import { errMessage } from "../shared/errors.ts";
import { officeAgentHost } from "./agent-host.ts";
import { sessionIsolationForm } from "./process-isolation-state.ts";
import type {
  BackendSession,
  CreateSessionOptions,
  NormalizedEvent,
} from "./backends/types.ts";
import { mintRunToken, revokeRunToken } from "./identity/tokens.ts";
import {
  type RunEnd,
  type RunTerminalFields,
  turnRunEnd,
  type RunTransition,
} from "./cronjob-run-state.ts";
import {
  type PreparingRun,
  type RunOwner,
  type SessionRun,
  type RunSlots,
} from "./cronjob-run-slots.ts";
import { endCouldBeServerStop, type ServerStays } from "./cronjob-restart.ts";
import type { CronjobManagerDeps } from "./cronjob-manager-deps.ts";
import {
  runCwdText,
  sessionAccount,
  type RunEnvironment,
} from "./cronjob-run-environment.ts";
import { keyFingerprint, type ScheduleSignIn } from "./provider-fallback.ts";
import { sentTimeStamp } from "./sent-time.ts";
import {
  loginHintText,
  silentAuthFailure,
  type RunLog,
} from "./cronjob-run-log.ts";

// What the checks before a start give: why it may not start, or the limit
// check to run again in the start's own step.
export type RunChecks =
  { refusal: LogText } | { recheck: () => LogText | null };

export function createRunSessions(ctx: {
  deps: CronjobManagerDeps;
  environment: RunEnvironment;
  log: RunLog;
  slots: RunSlots;
  hostHold: CronjobHostHold;
  hardTimeoutMs: number;
  isStopping: () => boolean;
  serverStays: ServerStays;
  signInOf: (job: Cronjob) => ScheduleSignIn;
  startRefusal: (job: Cronjob) => LogText | null;
  endRow: (
    jobId: string,
    runId: string,
    t: Exclude<RunTransition, { kind: "reopen" }>,
    after?: (row: CronjobRun) => void,
  ) => CronjobRun | null;
  afterRunEnd: (row: CronjobRun, firstEnd: boolean) => void;
  endRun: (owner: RunOwner, end: RunEnd) => void;
}) {
  const {
    deps,
    slots,
    hostHold,
    hardTimeoutMs: HARD_TIMEOUT_MS,
    isStopping,
    serverStays,
    signInOf,
    startRefusal,
    endRow,
    afterRunEnd,
    endRun,
  } = ctx;
  const { runSync, buildCronjobSystemPrompt, runEnv, resolveRunEnvironment } =
    ctx.environment;
  const { processNormalizedEvent, writeLog, writeLoginHintIfAuthNeeded } =
    ctx.log;
  const { owns } = slots;
  const { resolveBackend: getBackend, clock, scheduler } = deps;
  const { appendRunLog } = deps.persistence;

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
    // Run ended; revoke its bearer token. Mirrors the mint in startRunSession
    // (primary turn) and in buildRunSessionOptions (resumed
    // sendRunMessage/editRunMessage turns). Idempotent: a no-op for the rare
    // run that never carried one, or one whose resume failed before install and
    // already revoked in the caller.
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

  function timedOutText(): LogMessage {
    return msg("systemEntries.scheduleRun.timedOut", {
      minutes: HARD_TIMEOUT_MS / 60_000,
    });
  }

  return {
    consumeUntilTurnCompleted,
    endsForReal,
    tellOutages,
    releaseSession,
    sessionRunRecord,
    holdPreparing,
    memberRunChecks,
    startRunSession,
    sendOwnTurn,
    trackSession,
    killOnTimeout,
  };
}
