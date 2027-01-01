// A message into a finished run, and an edit of one: both resume the run's
// session for one more turn. Also a run that goes on after a restart cut it.
import { claudeConfigRoot } from "./claude-session-root.ts";
import { english } from "./i18n.ts";
import {
  msg,
  renderLogText,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { LocalizedError, errorText } from "./localized-error.ts";
import {
  cronjobRunStreamId,
  type Cronjob,
  type CronjobRun,
  type LogEntry,
} from "../shared/types.ts";
import { runWithoutSession } from "./cron-target.ts";
import { cwdProblem } from "./cwd-utils.ts";
import { defuseFileMentions, formatPrefix } from "../shared/identity.ts";
import { errMessage } from "../shared/errors.ts";
import { stripOutboundEnvelope } from "./agent-turn.ts";
import { RESTART_WAKE_TEXT } from "./restart-wake.ts";
import { sentTimeStamp } from "./sent-time.ts";
import { localTimeZone } from "../shared/time-zone.ts";
import {
  editBackendUserText,
  editLogUserText,
  locateEditTarget,
  type EditBackendUser,
  type EditLogUser,
} from "./edit-target.ts";
import { FAILED_EDIT_TEXT_KEY } from "../shared/failed-edit.ts";
import type {
  BackendSession,
  CreateSessionOptions,
  SessionAccessOptions,
} from "./backends/types.ts";
import { revokeRunToken } from "./identity/tokens.ts";
import { createUserSendDedupe } from "./user-send-dedupe.ts";
import type { RunSendResult, UserSendAcceptance } from "./internal-types.ts";
import {
  runTransitionPatch,
  type RunEnd,
  type RunBeforeReopen,
  type RunTransition,
} from "./cronjob-run-state.ts";
import type { RunOwner, RunSlots, SessionRun } from "./cronjob-run-slots.ts";
import type { createRunEnds } from "./cronjob-run-ends.ts";
import type {
  CronjobEvent,
  CronjobManagerDeps,
} from "./cronjob-manager-deps.ts";
import {
  runCwdText,
  sessionAccount,
  type RunEnvironment,
} from "./cronjob-run-environment.ts";
import type { RunLog } from "./cronjob-run-log.ts";

export function createRunFollowUps(ctx: {
  deps: CronjobManagerDeps;
  environment: RunEnvironment;
  log: RunLog;
  slots: RunSlots;
  runEnds: ReturnType<typeof createRunEnds>;
  // The latest Claude resume of each run (createCronjobManager).
  restoredCostRolls: Map<string, symbol>;
  hardTimeoutMs: number;
  jobOf: (jobId: string) => Cronjob | undefined;
  eventHandler: (e: CronjobEvent) => void;
  runCall: <T>(
    jobId: string,
    what: string,
    start: () => Promise<T>,
  ) => Promise<T>;
  runHostRefusal: (run: CronjobRun) => LogText | null;
  buildRunSessionOptions: (
    run: CronjobRun,
    resumeSessionId: string,
  ) => CreateSessionOptions;
  trackSession: (jobId: string, session: BackendSession) => () => void;
  consumeUntilTurnCompleted: (active: SessionRun) => Promise<void>;
  killOnTimeout: (active: SessionRun) => void;
  endRow: (
    jobId: string,
    runId: string,
    t: Exclude<RunTransition, { kind: "reopen" }>,
  ) => CronjobRun | null;
  endRun: (owner: RunOwner, end: RunEnd) => void;
  endsForReal: (owner: RunOwner) => Promise<boolean>;
  sendOwnTurn: (
    active: SessionRun,
    userId: string | null | undefined,
    env: CreateSessionOptions["env"],
    text: string,
  ) => void;
}) {
  const {
    deps,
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
  } = ctx;
  const {
    sessionAccessForRun,
    runTurnCap,
    memberRunUserId,
    memberRunFolderCheck,
    checkResumableSession,
  } = ctx.environment;
  const { writeLog, emitRunErrorEntry } = ctx.log;
  const { sessionOwner } = slots;
  const { resolveBackend: getBackend, clock, scheduler } = deps;
  const {
    updateRun,
    updateRunOrThrow,
    findRun,
    loadRunLog,
    loadRunLogWithAncestors,
    loadRunSessionsMap,
    ensureRunSessionClaudeConfigDir,
    persistRunSessionFork,
  } = deps.persistence;

  // A run that a follow-up or an edit may not start on: a turn or a claim
  // holds it, or its last end is not saved.
  const runBusy = (runId: string): boolean =>
    slots.busy(runId) || runEnds.waits(runId);

  // The time of a message, in the zone the run's session has.
  const stampFor = (sentAt: number, options: CreateSessionOptions) =>
    sentTimeStamp(sentAt, options.env?.TZ ?? localTimeZone());

  // With endRow, the one writer of a run row's state after its first append:
  // the row's own state decides whether the transition applies
  // (cronjob-run-state.ts). A refused transition writes nothing and announces
  // nothing. THROWS when the row cannot be saved: nothing resumes then.
  function reopenRun(jobId: string, runId: string): CronjobRun | null {
    const now = clock.now();
    const updated = updateRunOrThrow(jobId, runId, (row) => {
      const patch = runTransitionPatch(row, { kind: "reopen" }, now);
      return patch && { ...patch, turn: "followUp" };
    });
    if (updated) eventHandler({ type: "cronjob_run_updated", run: updated });
    return updated;
  }

  // Why a follow-up turn may not resume a run of job `jobId` now (the
  // current job record: a manager change may have moved it).
  function resumeRefusalFor(jobId: string): LogText | null {
    const job = jobOf(jobId);
    return job ? (deps.resumeRefusal?.(job) ?? null) : null;
  }

  // Duplicate check for member run-messages that carry a clientMessageId, keyed
  // by run (task 44872c41). Same contract as agent sends: in memory only.
  const runSendDedupe = createUserSendDedupe();

  // The owner of a turn on a backend session, resumed or freshly forked.
  function resumedTurn(
    run: CronjobRun,
    session: BackendSession,
    stop: () => void,
    sessionId: string,
    account: SessionRun["account"],
    how: Pick<SessionRun, "turn" | "trigger" | "limitMs">,
  ): SessionRun {
    const streamId = cronjobRunStreamId(run.id);
    const owner = jobOf(run.cronjobId)?.userId ?? null;
    return {
      kind: "session",
      stop,
      jobId: run.cronjobId,
      runId: run.id,
      streamId,
      agentType: run.agentTypeSnapshot,
      model: run.modelFamilySnapshot,
      activatedAt: clock.now(),
      ...(run.agentTypeSnapshot === "claude" ? { claudeEnvOwner: owner } : {}),
      session,
      account,
      sessionId,
      rootSessionId: run.rootSessionId,
      consumerPromise: Promise.resolve(),
      hardTimeoutTimer: null,
      lastAssistantText: "",
      pendingEntries: [],
      toolCallTimestamps: new Map(),
      ...how,
    };
  }

  // Holds the run with a follow-up turn, whose row goes back to "running", and
  // starts its consumer and hard timeout. Returns the active so callers can
  // persist log entries / call session.send. Throws when the row's state
  // refuses the reopen: no turn runs on it.
  function installResumedActive(
    run: CronjobRun,
    session: BackendSession,
    stop: () => void,
    sessionId: string,
    account: SessionRun["account"],
  ): SessionRun {
    const active = resumedTurn(run, session, stop, sessionId, account, {
      turn: "followUp",
      // Not the run row's original trigger. hasInFlightScheduledRun uses
      // active.trigger to gate the cron scheduler - if a user resumes a
      // scheduled run, we don't want the scheduler to suppress the cronjob's
      // next regular fire while the user-driven follow-up is in flight.
      // (run.trigger on disk is unchanged - that's history, not in-flight
      // semantics.)
      trigger: "manual",
      limitMs: HARD_TIMEOUT_MS,
    });
    slots.hold(active);
    // Read after the hold: a row another owner holds reads "running", and a
    // restore to "running" does nothing.
    const row = findRun(run.cronjobId, run.id);
    const before: RunBeforeReopen | null = row
      ? {
          status: row.status,
          endedAt: row.endedAt,
          errorReason: row.errorReason,
          errorReasonMessage: row.errorReasonMessage,
          turn: row.turn,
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
    const sentAt = clock.now();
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
      let account: SessionRun["account"];
      let sentStamp: string;
      try {
        const options = buildRunSessionOptions(run, leaf);
        sentStamp = stampFor(sentAt, options);
        account = sessionAccount(run.agentTypeSnapshot, options.env);
        session = getBackend(run.agentTypeSnapshot).resumeSession(
          leaf,
          options,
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
      const before: RunBeforeReopen = {
        status: run.status,
        endedAt: run.endedAt,
        errorReason: run.errorReason,
        errorReasonMessage: run.errorReasonMessage,
        turn: run.turn,
      };
      let active: SessionRun;
      try {
        active = installResumedActive(run, session, stop, leaf, account);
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

      const prefixedText = `${formatPrefix({ username, device, sentStamp })}${sentText}`;
      void (async () => {
        try {
          await session.send(prefixedText);
        } catch (err) {
          if (!(await endsForReal(active))) return;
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
    const sentAt = clock.now();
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
        sentAt,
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
    sentAt: number,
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
    // The usage check was awaited, and the read of the messages can start an
    // engine in the run's folder.
    const movedAtRead = runHostRefusal(run);
    if (movedAtRead) {
      failEdit(movedAtRead);
      return;
    }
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
      const text = editBackendUserText(stripOutboundEnvelope(m.text));
      // Isomux's own message after a restart (continueRun): not in the log.
      if (text === RESTART_WAKE_TEXT) return;
      backendUsers.push({ index, text });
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
    let account: SessionRun["account"];
    let sentStamp: string;
    try {
      const options = buildRunSessionOptions(run, newSessionId);
      sentStamp = stampFor(sentAt, options);
      account = sessionAccount(run.agentTypeSnapshot, options.env);
      session = backend.resumeSession(newSessionId, options);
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
        account,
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
    const prefixedText = `${formatPrefix({ username, device, sentStamp })}${sentText}`;
    void (async () => {
      try {
        await session.send(prefixedText);
      } catch (err) {
        if (!(await endsForReal(active))) return;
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

  // The run's session goes on after a restart cut its turn. The caller made
  // the checks, holds the run and saved its row as "continued". Throws only
  // while the caller still holds the run, and the caller ends it then.
  function continueRun(run: CronjobRun, leftMs: number): void {
    const { id: runId, cronjobId: jobId } = run;
    const leaf = run.currentSessionId ?? run.rootSessionId;
    let options: CreateSessionOptions;
    let session: BackendSession;
    try {
      options = buildRunSessionOptions(run, leaf);
      session = getBackend(run.agentTypeSnapshot).resumeSession(leaf, options);
    } catch (err) {
      // As in sendIntoRun: endRun never runs for this turn's token.
      revokeRunToken(jobId, runId);
      restoredCostRolls.delete(runId);
      throw new LocalizedError(
        msg("systemEntries.scheduleRun.resumeFailed", {
          error: errorText(err),
        }),
      );
    }
    const active = resumedTurn(
      run,
      session,
      trackSession(jobId, session),
      leaf,
      sessionAccount(run.agentTypeSnapshot, options.env),
      // The run's own trigger: a scheduled one still makes the next slot a
      // skip.
      { turn: "continued", trigger: run.trigger, limitMs: leftMs },
    );
    slots.hold(active);
    active.consumerPromise = consumeUntilTurnCompleted(active);
    active.hardTimeoutTimer = scheduler.setTimeout(
      () => killOnTimeout(active),
      leftMs,
    );
    sendOwnTurn(
      active,
      jobOf(jobId)?.userId,
      options.env,
      `${stampFor(clock.now(), options)}${RESTART_WAKE_TEXT}`,
    );
  }

  return { sendRunMessage, editRunMessage, continueRun };
}
