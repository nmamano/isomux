// A member's /handoff, the automatic handoff, the handoff of a setting change
// that starts a new conversation, the resume after a usage limit
// (server/limit-resume.ts) and the wake after a server restart
// (server/restart-wake.ts), with the turn record the wake reads. Moved out of
// createAgentManager (server/agent-manager.ts), which wires it.
import type { SafeId } from "./safe-id.ts";
import type {
  AgentState,
  Attachment,
  BackgroundTask,
  LogEntry,
  QueuedMessage,
} from "../shared/types.ts";
import { officeAnsweredMeta } from "./command-echo.ts";
import { errMessage } from "../shared/errors.ts";
import { formatPrefix } from "../shared/identity.ts";
import { sentTimeStamp } from "./sent-time.ts";
import {
  msg,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import type { LimitResumeClock, ManagerDeps } from "./agent-manager.ts";
import { providerDisplayName } from "./agent-auth.ts";
import { runAgentTurn } from "./agent-turn.ts";
import { recordAudit } from "./audit-store.ts";
import {
  AUTO_HANDOFF_BACKOFF_FAILURES,
  AUTO_HANDOFF_BACKOFF_TURNS,
  autoHandoffBriefPrompt,
  handoffBriefPrompt,
  settingHandoffBriefPrompt,
  settingHandoffPointerNotice,
  autoHandoffMeasureParams,
  autoHandoffTokensOf,
  autoHandoffTrigger,
  joinBriefChunks,
  type AutoHandoffTrigger,
} from "./auto-handoff.ts";
import {
  AuthNeededError,
  BackendNotConfiguredError,
  ProviderCapacityError,
  SessionSwappedError,
  inMultiStepFlow,
  type AutoHandoffPhase,
  type ContextUsageSnapshot,
  type EnqueueResult,
  type ManagedAgent,
  type ManualHandoffRequest,
} from "./internal-types.ts";
import {
  LIMIT_RESUME_BOOT_DELAY_MS,
  LIMIT_RESUME_TEXT,
  limitResumeDueAt,
  limitResumeOn,
  limitResumeWaitMs,
} from "./limit-resume.ts";
import {
  directInputCapped,
  managerCapped,
  UsageCapError,
} from "./member-usage-cap.ts";
import {
  loadTurnsInFlight,
  saveTurnsInFlight,
  type PersistedAgent,
} from "./persistence.ts";
import {
  afterStopShows,
  CONTINUE_RETRY_MS,
  RESTART_BACKGROUND_WAKE_TEXT,
  RESTART_WAKE_TEXT,
  forgetWoken,
  planBackgroundWakes,
  planRestartWakes,
  restartWakeDelayMs,
  type BackgroundWakeCandidate,
  type TurnInFlightRecord,
} from "./restart-wake.ts";
import { flushRunning, heldFor } from "./queue-flush.ts";
import { endAttempt, openAttempt } from "./delivery-attempt.ts";
import { serverStopping } from "./server-stop.ts";
import { officeStopMark } from "./stop-mark.ts";
import { limitResumeKey, TIMER_DEDUPE_TTL_MS } from "./queue-dedupe-keys.ts";

// A failed save of a resume's clear is saved again after this long.
const LIMIT_RESUME_SAVE_RETRY_MS = 5_000;
// A resume whose queue write failed (500) is tried again after this long.
const LIMIT_RESUME_ENQUEUE_RETRY_MS = 60_000;

export interface HandoffAndWakeDeps {
  agents: Map<string, ManagedAgent>;
  // MessageQueueDeps.timeZoneOf.
  timeZoneOf: (agentId: string) => string;
  limitResumeClock: LimitResumeClock;
  // The office switch for the resume after a usage limit.
  limitResumeEnabled: () => boolean;
  maybeEmitUiContextNotice: (managed: ManagedAgent) => void;
  emitEphemeralLog: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
  ) => unknown;
  addLogEntry: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
  ) => unknown;
  pickAutoResumeSessionId: (managed: ManagedAgent) => string | null;
  signedOutProvider: (managed: ManagedAgent) => string | null;
  // MessageQueueDeps.resumeIdOrDrop.
  resumeIdOrDrop: (agentId: string, managed: ManagedAgent) => SafeId | null;
  // Null: start a fresh session.
  claimAutoResume: (
    agentId: string,
    managed: ManagedAgent,
    sessionId: SafeId | null,
  ) => void;
  releaseBackendHold: (agentId: string, managed: ManagedAgent) => void;
  requestFlush: (agentId: string, label: string) => void;
  // False when the write of agents.json failed.
  persistAll: () => boolean;
  getAgentDisplay: (
    agentId: string,
  ) => { name: string; roomName: string } | null;
  enqueueMessage: (
    agentId: string,
    msg: {
      sender: QueuedMessage["sender"];
      text: string;
      limitResume?: boolean;
      limitResumeMemberIds?: string[];
      restartWake?: QueuedMessage["restartWake"];
      clientMessageId?: string;
      dedupeTtlMs?: number;
    },
  ) => EnqueueResult;
  persistQueueState: (agentId: string, managed: ManagedAgent) => void;
  memberIdsOf: (username: string | undefined) => string[];
  ownedTurnFailure: (
    agentId: string,
    managed: ManagedAgent,
    err: unknown,
    opts: {
      username?: string;
      label: string;
      frame: (error: LogMessage | string) => LogText;
    },
  ) => void;
  handoffBody: (
    agentId: string,
    text: string,
    auto?: AutoHandoffPhase,
  ) => Promise<EnqueueResult>;
  isQueueIdleState: (s: AgentState) => boolean;
  // The reply a handoff carries (task d45313eb), from the chat as it is now.
  captureCarriedReply: (
    agentId: string,
    managed: ManagedAgent,
    skipEntryId?: string,
  ) => string | null;
  // The id of the chat's last entry.
  lastLogEntryId: (agentId: string) => string | undefined;
  turnsInFlightFile: ManagerDeps["turnsInFlightFile"];
  restartWakeClock: ManagerDeps["restartWakeClock"];
  serverStopping: ManagerDeps["serverStopping"];
  takeCleanStop: ManagerDeps["takeCleanStop"];
  // The message log's rows that wait for the resume (DeliveryTracker.check).
  checkDeliveries: (agentId: string) => void;
}

// Why a setting handoff wrote no brief: picks the member's line only.
type BriefFailureCause = "signedOut" | "limit" | "stopped" | "failed";

export function createHandoffAndWake(deps: HandoffAndWakeDeps) {
  const {
    agents,
    timeZoneOf,
    limitResumeClock,
    limitResumeEnabled,
    maybeEmitUiContextNotice,
    emitEphemeralLog,
    addLogEntry,
    pickAutoResumeSessionId,
    signedOutProvider,
    resumeIdOrDrop,
    claimAutoResume,
    releaseBackendHold,
    requestFlush,
    persistAll,
    getAgentDisplay,
    enqueueMessage,
    persistQueueState,
    memberIdsOf,
    ownedTurnFailure,
    handoffBody,
    isQueueIdleState,
    captureCarriedReply,
    lastLogEntryId,
    checkDeliveries,
  } = deps;

  // Wake after a server restart (server/restart-wake.ts). turnsInFlight holds
  // this boot's turns; wakesOwed the cut turns of the previous boot whose wake
  // is not sent yet. turns-in-flight.json mirrors both. The owed wake of an
  // agent that had only background work is ManagedAgent.backgroundWakeOwed.
  const turnsInFlight = new Map<string, TurnInFlightRecord>();
  const wakesOwed = new Map<string, TurnInFlightRecord>();
  const turnRecordClears = new Map<string, () => void>();
  // Turn deferreds a record clear already waits on.
  const watchedTurnEnds = new WeakSet<Promise<void>>();
  const restartWakeTimers = new Map<string, unknown>();
  const restartWakeClock: LimitResumeClock = deps.restartWakeClock ?? {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const isServerStopping = deps.serverStopping ?? serverStopping;
  const takeCleanStop = deps.takeCleanStop ?? officeStopMark.take;
  // Set by stopTurnRecordWrites().
  let turnRecordWritesStopped = false;

  // A member's typed /handoff (command-handlers): arms the phase with
  // `manual`, so the brief turn and the switch run as the automatic ones do.
  function requestHandoff(
    agentId: string,
    rawText: string,
    request: ManualHandoffRequest,
    attemptId?: string,
  ): void {
    const managed = agents.get(agentId);
    if (!managed) return;
    const userMeta = officeAnsweredMeta(
      request.username,
      request.device,
      attemptId,
    );
    const refuse = (line: LogMessage) => {
      emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      emitEphemeralLog(agentId, "system", line);
    };
    // One handoff at a time: a running brief turn, a reset, or a /handoff
    // or a setting handoff that waits to start.
    const current = managed.autoHandoffPhase;
    if (
      handoffInProgress.has(agentId) ||
      current?.briefStarted ||
      (current && current.kind !== "auto")
    ) {
      refuse(msg("commands.handoff.underWay"));
      return;
    }
    if (!managed.sessionManager.sessionId) {
      refuse(msg("commands.handoff.empty"));
      return;
    }
    // After a failed turn the agent is in error: the brief turn needs the
    // conversation resumed first, as a message's enqueue does. A session the
    // engine never saved is dropped instead: there is nothing to hand off,
    // and a fresh session gets the messages it had accepted.
    const state = managed.info.state;
    const resumeId =
      state === "error" ? resumeIdOrDrop(agentId, managed) : null;
    if (state === "error" && resumeId === null) {
      refuse(msg("commands.handoff.empty"));
      claimAutoResume(agentId, managed, null);
      return;
    }
    const busy =
      state === "thinking" ||
      state === "tool_executing" ||
      managed.sessionManager.pendingTurn !== null;
    // The echo pairs with the prompt the brief turn sends, for edit-fork. In a
    // turn, the line below says that the note comes after it.
    addLogEntry(agentId, "user_message", rawText, {
      ...userMeta,
      ...(busy ? {} : { starts: "handoffNote" }),
      sdkText: manualBriefText(request),
    });
    // The capture at the brief turn passes over this echo.
    const echoEntryId = lastLogEntryId(agentId);
    // An armed automatic handoff with no brief yet gives way, as it does to
    // an agent's own handoff call.
    managed.autoHandoffPhase = {
      briefStarted: false,
      kind: "manual",
      manual: request,
      ...(echoEntryId ? { echoEntryId } : {}),
    };
    if (busy) {
      addLogEntry(agentId, "system", msg("commands.handoff.waiting"));
      return;
    }
    // The resume's move out of error fires updateState's flush trigger,
    // which starts the brief turn.
    if (resumeId !== null) {
      claimAutoResume(agentId, managed, resumeId);
      return;
    }
    // A member's request for a turn retries a backend that failed, as a
    // message does; the release flushes, which starts the brief turn.
    releaseBackendHold(agentId, managed);
    requestFlush(agentId, "handoff");
  }

  // The manual brief turn's text: the member prefix, then the prompt. The
  // echo at the request names no running work: the list is read when the
  // turn starts, and the member's line after the close names what ended. It
  // has no time stamp either: only the engine's text has one.
  function manualBriefText(
    request: ManualHandoffRequest,
    running?: readonly BackgroundTask[],
    sentStamp?: string,
  ): string {
    return `${formatPrefix({ username: request.username, device: request.device, sentStamp })}${handoffBriefPrompt(request.note, running)}`;
  }

  // A member's /handoff waits for the current turn, and a setting handoff
  // for its wake: the queue gate runs it even when no message waits.
  function handoffWaiting(managed: ManagedAgent): boolean {
    const phase = managed.autoHandoffPhase;
    return !!phase && phase.kind !== "auto" && !phase.briefStarted;
  }

  // Stop before a waiting handoff's brief turn started (abort). A /handoff
  // is canceled; a setting handoff fails, so the agent still gets the pointer
  // to its previous conversation.
  function cancelWaitingHandoff(agentId: string, managed: ManagedAgent): void {
    const phase = managed.autoHandoffPhase;
    if (!phase || phase.kind === "auto" || phase.briefStarted) return;
    if (phase.kind === "setting") {
      failAutoHandoff(agentId, managed, phase, { cause: "stopped" });
      return;
    }
    managed.autoHandoffPhase = null;
    addLogEntry(agentId, "system", msg("systemEntries.handoff.canceled"));
  }

  // In-flight handoff guard. A SECOND concurrent handoff for the same agent
  // must not run: its brief would go ahead of the first's, and its reset would
  // throw away the fresh session the first one just woke. We reject the second
  // with 409 handoff_in_progress rather than chaining; first wins, the loser is
  // told to retry.
  const handoffInProgress = new Set<string>();

  // ---- Automatic handoff (internal-docs/auto-handoff-design.md) ----------
  //
  // Arms from a committed sample (evaluateAutoHandoff), or from a member's
  // /handoff (requestHandoff, with `manual`). The next message to arrive, or
  // for /handoff the end of the current turn, runs one brief turn in the old
  // session (runAutoHandoff), then hands off through handoffBody. A setting
  // change that starts a new conversation arms in newConversation (with
  // `setting`, section 8), and its brief turn runs at once in the NEW
  // conversation, which reads the previous one from the logs. While the phase
  // is set, every send path queues and flushQueue starts the brief turn
  // instead of sending, so that message and the rest of the queue go to the
  // fresh session. Every exit clears the phase and lets the queue flush.

  // Called on every committed sample. Pauses a conversation an automatic
  // handoff opened above the trigger (the loop guard), and arms on a sample
  // from the end of a completed turn, unless a back-off wait passes it.
  function evaluateAutoHandoff(
    managed: ManagedAgent,
    turnStatus: "completed" | "interrupted" | "failed" | undefined,
  ): void {
    const snap = managed.contextUsage;
    if (!snap) return;
    const opened = managed.autoHandoffOpened;
    managed.autoHandoffOpened = false;
    if (
      managed.info.autoHandoff === false ||
      !managed.info.capabilities.autoHandoff
    )
      return;
    const trigger = autoHandoffTrigger(snap, autoHandoffTokensOf(managed.info));
    if (snap.totalTokens < trigger.tokens) {
      // Below the trigger (a compaction, a new token value): the failures
      // before it are not in a row with a later crossing.
      managed.autoHandoffFailures = 0;
      managed.autoHandoffWait = 0;
      return;
    }
    if (managed.autoHandoffPaused || managed.autoHandoffPhase) return;
    const agentId = managed.info.id;
    if (opened) {
      managed.autoHandoffPaused = true;
      addLogEntry(agentId, "system", msg("systemEntries.autoHandoff.paused"));
      return;
    }
    // A member who pressed Stop wants attention, not a reset. A brief turn's
    // own sample comes here without a status too, so it neither arms nor
    // counts toward a wait.
    if (turnStatus !== "completed") return;
    if (managed.autoHandoffWait > 0) {
      managed.autoHandoffWait--;
      return;
    }
    armAutoHandoffPhase(managed, snap, trigger);
    // The reply that crossed the trigger stays on screen: the brief turn
    // starts when the next message arrives (flushQueue).
  }

  // A settings edit (editAgent) arms from the latest sample of any source:
  // the member's edit is the intent, so a stopped turn's sample counts too,
  // and it ends a back-off wait.
  function armAutoHandoffFromEdit(agentId: string, managed: ManagedAgent) {
    const snap = managed.contextUsage;
    if (
      !snap ||
      managed.info.autoHandoff === false ||
      !managed.info.capabilities.autoHandoff ||
      managed.autoHandoffPhase ||
      managed.autoHandoffPaused ||
      handoffInProgress.has(agentId)
    )
      return;
    const trigger = autoHandoffTrigger(snap, autoHandoffTokensOf(managed.info));
    if (snap.totalTokens >= trigger.tokens) {
      managed.autoHandoffWait = 0;
      armAutoHandoffPhase(managed, snap, trigger);
    }
  }

  function armAutoHandoffPhase(
    managed: ManagedAgent,
    snap: ContextUsageSnapshot,
    trigger: AutoHandoffTrigger,
  ) {
    managed.autoHandoffPhase = {
      briefStarted: false,
      kind: "auto",
      trigger,
      totalTokens: snap.totalTokens,
      percentage: snap.percentage,
    };
  }

  // Resume after a usage limit (server/limit-resume.ts). The fire time is
  // managed.limitResumeAt; this map holds the timer that waits for it.
  const limitResumeTimers = new Map<string, unknown>();

  // A clear of a resume whose save of agents.json failed: saved again on a
  // short timer until a save works (any later persistAll also writes it).
  // A restart before that loads the resume again: a sent one is deduped by
  // its queue key; a dropped one can go out (internal-docs/
  // scheduled-messages-design.md).
  let resumeSaveRetry: unknown;
  function persistResumeClear(): void {
    if (persistAll() || resumeSaveRetry !== undefined) return;
    const retry = () => {
      resumeSaveRetry = undefined;
      if (!persistAll())
        resumeSaveRetry = limitResumeClock.setTimeout(
          retry,
          LIMIT_RESUME_SAVE_RETRY_MS,
        );
    };
    resumeSaveRetry = limitResumeClock.setTimeout(
      retry,
      LIMIT_RESUME_SAVE_RETRY_MS,
    );
  }

  // A due resume that must wait, or whose enqueue answered 500 (the queue
  // could not save it): kept, and tried again after `ms`.
  function retryLimitResumeLater(agentId: string, ms: number) {
    const prev = limitResumeTimers.get(agentId);
    if (prev !== undefined) limitResumeClock.clearTimeout(prev);
    const timer = limitResumeClock.setTimeout(() => {
      limitResumeTimers.delete(agentId);
      fireLimitResume(agentId);
    }, ms);
    limitResumeTimers.set(agentId, timer);
  }

  // The manager stopped: no retry writes over the next office's files.
  function stopLimitResumeRetries(): void {
    if (resumeSaveRetry !== undefined)
      limitResumeClock.clearTimeout(resumeSaveRetry);
    resumeSaveRetry = undefined;
  }

  function scheduleLimitResume(
    agentId: string,
    managed: ManagedAgent,
    minWaitMs = 0,
  ): void {
    const prev = limitResumeTimers.get(agentId);
    if (prev !== undefined) limitResumeClock.clearTimeout(prev);
    limitResumeTimers.delete(agentId);
    const dueAt = managed.limitResumeAt;
    if (dueAt === null) return;
    const timer = limitResumeClock.setTimeout(
      () => {
        limitResumeTimers.delete(agentId);
        fireLimitResume(agentId);
      },
      limitResumeWaitMs(dueAt, limitResumeClock.now(), minWaitMs),
    );
    limitResumeTimers.set(agentId, timer);
  }

  // A turn a usage limit stopped has ended. A reset time that is not in the
  // future arms nothing (the loop guard in limit-resume.ts).
  function armLimitResume(
    agentId: string,
    managed: ManagedAgent,
    resetsAtMs: number,
  ): void {
    if (!limitResumeOn(managed.info, limitResumeEnabled())) return;
    const dueAt = limitResumeDueAt(resetsAtMs, limitResumeClock.now());
    if (dueAt === null) return;
    managed.limitResumeAt = dueAt;
    persistAll();
    scheduleLimitResume(agentId, managed);
  }

  // The office switch went off: every pending resume is dropped, with one
  // persist.
  function dropAllLimitResumes(): void {
    const dropped: string[] = [];
    for (const [agentId, managed] of agents) {
      const timer = limitResumeTimers.get(agentId);
      if (timer !== undefined) limitResumeClock.clearTimeout(timer);
      limitResumeTimers.delete(agentId);
      if (managed.limitResumeAt === null) continue;
      managed.limitResumeAt = null;
      dropped.push(agentId);
    }
    if (dropped.length > 0) persistResumeClear();
    for (const agentId of dropped) checkDeliveries(agentId);
  }

  // turnStarts: a turn that begins takes the resume's place, so the cut work
  // still goes on.
  function dropLimitResume(
    agentId: string,
    managed: ManagedAgent,
    { turnStarts = false } = {},
  ): void {
    if (managed.limitResumeAt === null) return;
    managed.limitResumeAt = null;
    const timer = limitResumeTimers.get(agentId);
    if (timer !== undefined) limitResumeClock.clearTimeout(timer);
    limitResumeTimers.delete(agentId);
    if (agents.get(agentId) === managed) persistResumeClear();
    if (!turnStarts) checkDeliveries(agentId);
  }

  // Boot: a pending resume of the conversation the agent restored. One due
  // during downtime fires shortly after boot.
  function restoreLimitResume(p: PersistedAgent): void {
    const managed = agents.get(p.id);
    const dueAt = p.limitResumeAt;
    if (!managed || typeof dueAt !== "number" || !Number.isFinite(dueAt))
      return;
    if (
      !managed.sessionManager.sessionId ||
      !limitResumeOn(managed.info, limitResumeEnabled())
    )
      return;
    managed.limitResumeAt = dueAt;
    scheduleLimitResume(p.id, managed, LIMIT_RESUME_BOOT_DELAY_MS);
  }

  // What a due continue (the resume after a usage limit, the wake after a
  // restart) does now. "wait": something is under way that ends by itself or
  // by a member's hand, and the cut work still stands after it, so the
  // continue stays owed and is tried again (CONTINUE_RETRY_MS). A turn or a
  // conversation change drops an owed one meanwhile. An armed handoff is no
  // reason: the continue starts its brief turn, and the fresh session, or the
  // old one when the brief fails, gets the continue after it
  // (formal/turns/Wake.tla).
  type DueContinue = { do: "send" | "wait" } | { do: "skip"; reason: string };

  // A member's picker is open, a conversation change runs, or the member's
  // files move. The continue does not wait in the queue: a message typed over
  // the picker goes past the queue, and the continue would come after it. A
  // backend hold is not here: the next message releases it.
  function continueMustWait(managed: ManagedAgent): boolean {
    return (
      inMultiStepFlow(managed) ||
      heldFor(managed, "conversation") ||
      heldFor(managed, "member-move")
    );
  }

  // A busy agent is already working, so the resume would stack a second turn.
  // A turn of the engine's own (a report of background work) does not
  // continue the stopped work: the resume waits for its end.
  function dueLimitResume(managed: ManagedAgent): DueContinue {
    const skip = (reason: string): DueContinue => ({ do: "skip", reason });
    if (!limitResumeOn(managed.info, limitResumeEnabled()))
      return skip("switched off");
    if (!managed.sessionManager.sessionId) return skip("no conversation");
    const state = managed.info.state;
    if (state === "stopped") return skip("stopped");
    if (managed.sessionManager.pendingTurn) return skip("busy");
    if (!isQueueIdleState(state) && state !== "error")
      return managed.turnStartedAt === 0 ? { do: "wait" } : skip("busy");
    if (managed.messageQueue.length > 0) return skip("messages queued");
    if (managed.autoHandoffPhase?.briefStarted) return skip("handoff");
    // A flush with nothing queued can end with no turn.
    if (continueMustWait(managed) || flushRunning(managed))
      return { do: "wait" };
    return { do: "send" };
  }

  // Exactly once: the check, then the send under the key
  // limit-resume:<agent id>:<due time>, then the clear. A crash or a failed
  // save of the clear fires the resume again after the restart, and the
  // queue drops that copy by its key (kept 24 h). A queue that could not
  // save the send (500) keeps the resume for a retry; every other answer
  // clears it. The queue does the rest: it wakes a released session,
  // resumes an agent in the error state, and applies the member usage cap.
  function fireLimitResume(agentId: string): void {
    const managed = agents.get(agentId);
    if (!managed || managed.limitResumeAt === null) return;
    const dueAt = managed.limitResumeAt;
    if (limitResumeClock.now() < dueAt) {
      scheduleLimitResume(agentId, managed);
      return;
    }
    const due = dueLimitResume(managed);
    if (due.do === "wait") {
      retryLimitResumeLater(agentId, CONTINUE_RETRY_MS);
      return;
    }
    const self = getAgentDisplay(agentId);
    if (due.do === "skip" || !self) {
      dropLimitResume(agentId, managed);
      console.log(
        `Resume after usage limit skipped for ${agentId}: ${due.do === "skip" ? due.reason : "agent not found"}`,
      );
      return;
    }
    const result = enqueueMessage(agentId, {
      sender: {
        kind: "agent",
        agentId,
        agentName: self.name,
        roomName: self.roomName,
      },
      text: LIMIT_RESUME_TEXT,
      limitResume: true,
      // The resume continues the stopped turn, so it stays that turn's
      // members': no turn ran since (a busy state drops the resume).
      // turnMemberIds is not persisted, so a resume that fires after a
      // restart has none.
      limitResumeMemberIds: [...managed.info.turnMemberIds],
      clientMessageId: limitResumeKey(agentId, dueAt),
      dedupeTtlMs: TIMER_DEDUPE_TTL_MS,
    });
    // The enqueue can drop the resume itself (a turn starts); then this
    // fire keeps and clears nothing more.
    const stillPending = managed.limitResumeAt === dueAt;
    if (!result.ok) {
      if (result.status === 500 && stillPending) {
        console.warn(
          `Resume after usage limit not saved for ${agentId}; trying again in a minute: ${result.error}`,
        );
        retryLimitResumeLater(agentId, LIMIT_RESUME_ENQUEUE_RETRY_MS);
        return;
      }
      console.warn(
        `Resume after usage limit not delivered to ${agentId}: ${result.status} ${result.error}`,
      );
    }
    if (stillPending) dropLimitResume(agentId, managed);
  }

  // Wake after a server restart (server/restart-wake.ts). The record is
  // written at once when a turn starts, so a crash a moment later finds it.
  function writeTurnsInFlight(): void {
    if (turnRecordWritesStopped) return;
    const store: Record<string, TurnInFlightRecord> = {};
    for (const [id, r] of wakesOwed) store[id] = r;
    for (const [id, r] of turnsInFlight) store[id] = r;
    try {
      saveTurnsInFlight(store, deps.turnsInFlightFile);
    } catch (err) {
      console.error(
        "Failed to persist turns in flight (a restart may not wake a cut turn):",
        errMessage(err),
      );
    }
  }

  // The manager stopped (agent-manager's stop()): the file stays as it is, as
  // after a crash. A clear still pending would write this manager's own map
  // over the next office's records.
  function stopTurnRecordWrites(): void {
    turnRecordWritesStopped = true;
  }

  // A new turn (beginTurn). It replaces the entry of the turn before, so the
  // mark of a woken turn does not carry over to the next one. Any turn drops
  // the agent's owed wake: the wake would speak of a turn that is over.
  function recordTurnStart(agentId: string, managed: ManagedAgent): void {
    cancelTurnRecordClear(agentId);
    dropOwedRestartWake(agentId);
    noteTurnStopped(managed, false);
    // Saved with the next change of the background list, which is what it is
    // read beside.
    if (managed.flush.running?.restartWake)
      managed.restartWokenAt = restartWakeClock.now();
    turnsInFlight.set(agentId, {
      // Wall time: it orders the wakes at the next boot, in another process.
      since: Date.now(),
      ...(managed.flush.running?.restartWake
        ? { restartWake: true as const }
        : {}),
    });
    if (managed.flush.running) managed.flush.running.restartWake = false;
    writeTurnsInFlight();
  }

  // The agent left the busy states. The entry goes after a delay, and only if
  // the turn is over by then and the server is not stopping: when the server
  // stops, every backend dies at once and ends its turn, in either order with
  // the stop signal's handler (afterStopShows).
  function scheduleTurnRecordClear(agentId: string): void {
    if (!turnsInFlight.has(agentId)) return;
    cancelTurnRecordClear(agentId);
    const cancel = afterStopShows(restartWakeClock, () => {
      turnRecordClears.delete(agentId);
      // A timer callback: a throw here would end the server.
      try {
        clearTurnRecord(agentId);
      } catch (err) {
        console.error(
          `Agent ${agentId}: the clear of its turn record failed:`,
          errMessage(err),
        );
      }
    });
    turnRecordClears.set(agentId, cancel);
  }

  function clearTurnRecord(agentId: string): void {
    if (isServerStopping()) return;
    const managed = agents.get(agentId);
    if (
      managed &&
      (managed.info.state === "thinking" ||
        managed.info.state === "tool_executing")
    )
      return;
    // The turn is not over (a permission prompt, or a Stop whose abort is
    // still draining), and its end may come with no further state change:
    // try again when it settles. Attach to the deferred; never replace it.
    const pending = managed?.sessionManager.pendingTurn;
    if (pending) {
      if (!watchedTurnEnds.has(pending.promise)) {
        watchedTurnEnds.add(pending.promise);
        const again = () => scheduleTurnRecordClear(agentId);
        pending.promise.then(again, again);
      }
      return;
    }
    if (!turnsInFlight.has(agentId)) return;
    // A death in this turn: from here on only the agent's record tells of it.
    if (managed?.cutWork) persistAll();
    turnsInFlight.delete(agentId);
    writeTurnsInFlight();
  }

  function cancelTurnRecordClear(agentId: string): void {
    turnRecordClears.get(agentId)?.();
    turnRecordClears.delete(agentId);
  }

  // Drops the owed wake of either kind. True when turns-in-flight.json held it.
  function dropOwedRestartWake(agentId: string): boolean {
    const timer = restartWakeTimers.get(agentId);
    if (timer !== undefined) restartWakeClock.clearTimeout(timer);
    restartWakeTimers.delete(agentId);
    const managed = agents.get(agentId);
    if (managed?.backgroundWakeOwed) {
      managed.backgroundWakeOwed = false;
      // With no list the record holds no mark.
      if (managed.releasedBackgroundTasks) persistAll();
    }
    return wakesOwed.delete(agentId);
  }

  // A Stop ended the agent's turn (abort), or a turn starts (recordTurnStart).
  // Work that still runs is in the record with or without a mark for it.
  function noteTurnStopped(managed: ManagedAgent, stopped: boolean): void {
    if (managed.lastTurnStopped === stopped) return;
    managed.lastTurnStopped = stopped;
    if (managed.savedBackgroundTasks) persistAll();
  }

  // The conversation the wake continues ended (resetContextUsage).
  function forgetOwedRestartWake(agentId: string): void {
    if (dropOwedRestartWake(agentId)) writeTurnsInFlight();
  }

  // Whether a restart cut the last turn and nothing took its work up yet.
  function restartWakeWaits(agentId: string, managed: ManagedAgent): boolean {
    return (
      wakesOwed.has(agentId) ||
      managed.messageQueue.some((m) => m.restartWake === true)
    );
  }

  // kill(): the agent's entries go now.
  function forgetTurnRecord(agentId: string): void {
    cancelTurnRecordClear(agentId);
    const owed = dropOwedRestartWake(agentId);
    if (turnsInFlight.delete(agentId) || owed) writeTurnsInFlight();
  }

  // Boot: plan the wakes from the previous boot's record, the cut turns
  // first, then the agents with only background work. An agent with queued
  // messages gets its wake at once, so it joins the replay; the others go
  // out a few at a time.
  function restoreRestartWakes(): void {
    const { records, complete } = loadTurnsInFlight(deps.turnsInFlightFile);
    // From the whole record: an agent that gets no wake was cut too.
    const cutSaved = noteCutAtStop(records, complete);
    let raw = records;
    if (takeCleanStop(restartWakeClock.now())) {
      raw = forgetWoken(raw);
      forgetWokenAt();
    }
    const plan = planRestartWakes(raw, {
      exists: (id) => agents.has(id),
      resumable: (id) => {
        const m = agents.get(id);
        return !!m && pickAutoResumeSessionId(m) !== null;
      },
    });
    for (const { agentId, reason } of plan.drop) {
      console.log(`Restart wake skipped for ${agentId}: ${reason}`);
      // The woken turn was cut before its send landed: its wake is still in
      // the durable queue, and must not go out a second time.
      const managed = agents.get(agentId);
      if (reason !== "already woken" || !managed) continue;
      const kept = managed.messageQueue.filter((m) => !m.restartWake);
      if (kept.length === managed.messageQueue.length) continue;
      console.log(
        `Dropping the queued restart wake of ${agentId}: its turn was cut again`,
      );
      managed.messageQueue = kept;
      persistQueueState(agentId, managed);
    }
    for (const id of plan.wake)
      wakesOwed.set(id, raw[id] as TurnInFlightRecord);
    // Else the old record stays, for the next boot to read.
    if (cutSaved) writeTurnsInFlight();
    const background = planOwedBackgroundWakes(
      new Set([
        ...plan.wake,
        ...plan.drop
          .filter((d) => d.reason === "already woken")
          .map((d) => d.agentId),
      ]),
    );
    let spread = 0;
    for (const id of [...plan.wake, ...background]) {
      const managed = agents.get(id)!;
      if (managed.messageQueue.length > 0) {
        fireRestartWake(id);
        continue;
      }
      fireRestartWakeAfter(id, restartWakeDelayMs(spread++));
    }
  }

  // Marks each agent whose turn the last run's end cut, or may have cut
  // (ManagedAgent.cutWork). False when the marks could not be saved.
  function noteCutAtStop(
    records: Record<string, unknown>,
    complete: boolean,
  ): boolean {
    let changed = false;
    for (const [agentId, managed] of agents) {
      if (managed.cutWork || managed.sessionManager.releasedReason !== "boot")
        continue;
      if (complete && !Object.hasOwn(records, agentId)) continue;
      managed.cutWork = true;
      changed = true;
    }
    return !changed || persistAll();
  }

  // After a clean stop, the wakes of the runs before are no reason to hold one
  // back. Saved now: a crash before this boot's wakes go out does not bring
  // the old ones back.
  function forgetWokenAt(): void {
    let changed = false;
    for (const managed of agents.values()) {
      if (managed.restartWokenAt === null) continue;
      managed.restartWokenAt = null;
      changed = true;
    }
    if (changed) persistAll();
  }

  // The boot plan of the background wakes. An agent it drops owes no wake any
  // more; its list stays, and its next wake names the work.
  function planOwedBackgroundWakes(inFlight: ReadonlySet<string>): string[] {
    const candidates: BackgroundWakeCandidate[] = [];
    for (const [agentId, managed] of agents) {
      if (!managed.backgroundWakeOwed) continue;
      const started = (managed.releasedBackgroundTasks ?? []).map(
        (t) => t.startedAt,
      );
      candidates.push({
        agentId,
        since: Math.min(...started),
        ...(managed.restartWokenAt !== null
          ? { wokenAt: managed.restartWokenAt }
          : {}),
        heldBy: backgroundWakeHeldBy(managed),
      });
    }
    const plan = planBackgroundWakes(candidates, {
      inFlight,
      now: restartWakeClock.now(),
    });
    for (const { agentId, reason } of plan.drop) {
      console.log(`Background wake skipped for ${agentId}: ${reason}`);
      agents.get(agentId)!.backgroundWakeOwed = false;
    }
    if (plan.drop.length > 0) persistAll();
    return plan.wake;
  }

  // An armed resume after a usage limit wakes the agent itself, and that wake
  // names the work. After a failed turn or a sign-out the wake's turn would
  // fail too.
  function backgroundWakeHeldBy(
    managed: ManagedAgent,
  ): BackgroundWakeCandidate["heldBy"] {
    if (pickAutoResumeSessionId(managed) === null) return "no conversation";
    if (managed.limitResumeAt !== null) return "limit resume";
    if (managed.info.failure) return "failed";
    return signedOutProvider(managed) ? "signed out" : null;
  }

  function fireRestartWakeAfter(agentId: string, ms: number): void {
    const timer = restartWakeClock.setTimeout(() => {
      restartWakeTimers.delete(agentId);
      fireRestartWake(agentId);
    }, ms);
    restartWakeTimers.set(agentId, timer);
  }

  // Queued messages are no reason to skip: the wake joins them. A turn's
  // start dropped the owed wake already (recordTurnStart), so "busy" and
  // "handoff" are backstops.
  function dueRestartWake(managed: ManagedAgent): DueContinue {
    const skip = (reason: string): DueContinue => ({ do: "skip", reason });
    const state = managed.info.state;
    if (state === "stopped") return skip("stopped");
    if (!isQueueIdleState(state) && state !== "error") return skip("busy");
    if (managed.sessionManager.pendingTurn) return skip("busy");
    // A wake from a boot that ended before the turn started is replayed.
    if (managed.messageQueue.some((m) => m.restartWake))
      return skip("already queued");
    if (managed.autoHandoffPhase?.briefStarted) return skip("handoff");
    return { do: continueMustWait(managed) ? "wait" : "send" };
  }

  // The owed wake goes when it is sent: from then on the wake is in
  // the durable queue, and the turn it starts carries the mark. A wake the
  // queue refuses stays owed, for the next boot.
  function fireRestartWake(agentId: string): void {
    const managed = agents.get(agentId);
    const background = !wakesOwed.has(agentId);
    if (background && !managed?.backgroundWakeOwed) return;
    const self = getAgentDisplay(agentId);
    const due = managed ? dueRestartWake(managed) : null;
    if (due?.do === "wait") {
      fireRestartWakeAfter(agentId, CONTINUE_RETRY_MS);
      return;
    }
    if (!due || !self || due.do === "skip") {
      dropOwedRestartWake(agentId);
      writeTurnsInFlight();
      console.log(
        `Restart wake skipped for ${agentId}: ${due?.do === "skip" ? due.reason : "agent not found"}`,
      );
      return;
    }
    const result = enqueueMessage(agentId, {
      sender: {
        kind: "agent",
        agentId,
        agentName: self.name,
        roomName: self.roomName,
      },
      text: background ? RESTART_BACKGROUND_WAKE_TEXT : RESTART_WAKE_TEXT,
      restartWake: background ? "background" : true,
    });
    if (!result.ok) {
      console.warn(
        `Restart wake not delivered to ${agentId}: ${result.status} ${result.error}`,
      );
      return;
    }
    dropOwedRestartWake(agentId);
    writeTurnsInFlight();
  }

  // Check-and-set with no await before it, so only one caller starts the
  // brief turn. briefStarted stays true until the phase goes.
  function startAutoHandoffBrief(agentId: string, managed: ManagedAgent): void {
    const phase = managed.autoHandoffPhase;
    if (!phase || phase.briefStarted) return;
    phase.briefStarted = true;
    void runAutoHandoff(agentId, managed, phase);
  }

  async function runAutoHandoff(
    agentId: string,
    managed: ManagedAgent,
    phase: AutoHandoffPhase,
  ): Promise<void> {
    // The reply the fresh chat carries (task d45313eb), taken once: a brief
    // turn run again after an engine turn must not take the first brief. A
    // setting phase got its reply when the change armed it: its brief turn
    // runs in the new conversation.
    if (phase.kind !== "setting" && phase.carriedReply === undefined)
      phase.carriedReply = captureCarriedReply(
        agentId,
        managed,
        phase.kind === "manual" ? phase.echoEntryId : undefined,
      );
    if (phase.kind === "auto")
      addLogEntry(agentId, "system", autoHandoffLine(phase, "writing"));
    else if (phase.kind === "setting")
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.settingHandoff.writing"),
      );
    const capture: NonNullable<ManagedAgent["autoHandoffCapture"]> = {
      chunks: [],
      status: null,
      limitStopped: false,
    };
    managed.autoHandoffCapture = capture;
    // When the queue watchdog lets go of the brief turn, the handoff fails and
    // the queue goes on.
    const attempt = openAttempt(managed, "brief", () => {
      if (managed.autoHandoffPhase === phase)
        failAutoHandoff(agentId, managed, phase, {
          temporary: true,
          cause: "failed",
        });
    });
    const letGo = () => attempt.state === "let_go";
    let threw = false;
    let temporary = false;
    let failedErr: unknown = null;
    // The background work the handoff will end, for the brief. A setting
    // handoff's brief turn runs after the close: its wake notice names it.
    const running = managed.info.backgroundTasks ?? undefined;
    try {
      // runAgentTurn calls beginTurn before its first await, so the agent is
      // busy before this function yields.
      await runAgentTurn(
        phase.kind === "manual"
          ? {
              managed,
              attempt,
              sdkText: manualBriefText(
                phase.manual,
                running,
                sentTimeStamp(phase.manual.sentAt, timeZoneOf(agentId)),
              ),
              memberIds: memberIdsOf(phase.manual.username),
              starter: "member",
              usageCapped: directInputCapped(phase.manual.username),
              usageCapUsername: phase.manual.username,
            }
          : {
              managed,
              attempt,
              sdkText: `${sentTimeStamp(Date.now(), timeZoneOf(agentId))}${
                phase.kind === "setting"
                  ? settingHandoffBriefPrompt(phase.setting, agentId)
                  : autoHandoffBriefPrompt(phase, running)
              }`,
              memberIds: [],
              starter: "office",
              // No member sent it: capped as the agent's other input no
              // human sends, by its manager (usage-caps-design.md 3b).
              usageCapped: managerCapped(managed.info.userId),
            },
      );
    } catch (err) {
      if (letGo()) return;
      threw = true;
      failedErr = err;
      temporary = temporaryBriefTurnError(err);
      if (agents.has(agentId)) briefTurnFailure(agentId, managed, err);
    } finally {
      endAttempt(managed, attempt, "ended");
      if (managed.autoHandoffCapture === capture)
        managed.autoHandoffCapture = null;
    }
    // A conversation boundary (/clear, resume, fork), a stop or a kill took
    // the phase: the member's action explains it.
    if (!agents.has(agentId) || managed.autoHandoffPhase !== phase) return;
    const brief = joinBriefChunks(capture.chunks);
    if (
      threw ||
      capture.limitStopped ||
      capture.status !== "completed" ||
      !brief
    ) {
      failAutoHandoff(agentId, managed, phase, {
        temporary: temporary || capture.limitStopped,
        cause: briefFailureCause(managed, failedErr, capture),
      });
      return;
    }
    const result = await handoffBody(agentId, brief, phase);
    if (!agents.has(agentId)) return;
    // A turn of the engine's own runs or is due (handoffBody): no failure.
    // The phase waits for its end, and the next flush runs a new brief turn
    // that sees it. The flush here covers a turn that ended meanwhile.
    if (
      !result.ok &&
      result.error === "engine_turn" &&
      managed.autoHandoffPhase === phase
    ) {
      phase.briefStarted = false;
      requestFlush(agentId, "handoff after engine turn");
      return;
    }
    if (!result.ok) {
      if (managed.autoHandoffPhase === phase)
        failAutoHandoff(agentId, managed, phase, {
          temporary: TEMPORARY_HANDOFF_ERRORS.has(result.error),
          cause: result.error === "usage_cap" ? "limit" : "failed",
        });
      return;
    }
    // A typed /handoff records nothing, as a typed /clear does. A setting
    // handoff records nothing either: the settings change itself is audited.
    if (phase.kind !== "auto") return;
    recordAudit({
      actor: {
        kind: "auto_handoff",
        id: "auto-handoff",
        name: "auto-handoff",
        ...(managed.info.userId ? { ownerId: managed.info.userId } : {}),
      },
      operation: "agents.handoff",
      targets: [agentId],
      fields: [],
    });
  }

  // The brief turn's own errors, worded and stated as on a member's send.
  function briefTurnFailure(
    agentId: string,
    managed: ManagedAgent,
    err: unknown,
  ): void {
    // The swapper (stop, send-now, a settings change, a reset) owns the state.
    if (err instanceof SessionSwappedError) return;
    ownedTurnFailure(agentId, managed, err, {
      label: "auto-handoff brief",
      frame: (raw) => msg("systemEntries.genericError", { error: raw }),
    });
  }

  // The member's two lines, the old chat's ("writing") and the fresh chat's
  // first ("done"). Both name the limit that fired, so they give one reason.
  function autoHandoffLine(
    phase: AutoHandoffPhase & { kind: "auto" },
    which: "writing" | "done",
  ): LogMessage {
    const params = autoHandoffMeasureParams(phase.trigger);
    switch (phase.trigger.measure) {
      case "tokens":
        return which === "writing"
          ? msg("systemEntries.autoHandoff.writingTokens", params)
          : msg("systemEntries.autoHandoff.doneTokens", params);
      case "percent":
        return which === "writing"
          ? msg("systemEntries.autoHandoff.writingPercent", params)
          : msg("systemEntries.autoHandoff.donePercent", params);
      case "compaction":
        return which === "writing"
          ? msg("systemEntries.autoHandoff.writingCompaction", params)
          : msg("systemEntries.autoHandoff.doneCompaction", params);
    }
  }

  // handoffBody refusals that can pass later: the cap, a failed write, or
  // another handoff under way.
  const TEMPORARY_HANDOFF_ERRORS = new Set([
    "usage_cap",
    "persist_failed",
    "handoff_in_progress",
  ]);

  // A brief turn that could not run now: the next completed turn shows it
  // can, so the automatic attempt stays open.
  function temporaryBriefTurnError(err: unknown): boolean {
    return (
      err instanceof UsageCapError ||
      err instanceof ProviderCapacityError ||
      err instanceof BackendNotConfiguredError ||
      err instanceof AuthNeededError
    );
  }

  // Why a brief turn wrote no brief, for a setting handoff's line. The turn's
  // flags are still the brief turn's: no other turn ran since.
  function briefFailureCause(
    managed: ManagedAgent,
    err: unknown,
    capture: NonNullable<ManagedAgent["autoHandoffCapture"]>,
  ): BriefFailureCause {
    // An AuthNeededError is thrown only when the flag is set.
    if (
      err instanceof BackendNotConfiguredError ||
      managed.turnFlags.authNeeded
    )
      return "signedOut";
    if (err instanceof UsageCapError || capture.limitStopped) return "limit";
    // A swap that left the phase in place is the agent's stop (a settings
    // change or a reset takes the phase).
    if (err instanceof SessionSwappedError || capture.status === "interrupted")
      return "stopped";
    return "failed";
  }

  // The setting handoff's failure line, by cause. The engine is the one the
  // brief turn ran on.
  function settingFailedLine(
    managed: ManagedAgent,
    cause: BriefFailureCause,
  ): LogMessage {
    switch (cause) {
      case "signedOut":
        return msg("systemEntries.settingHandoff.failedSignedOut", {
          engine: providerDisplayName(managed.info.agentType),
        });
      case "limit":
        return msg("systemEntries.settingHandoff.failedLimit");
      case "stopped":
        return msg("systemEntries.settingHandoff.failedStopped");
      case "failed":
        return msg("systemEntries.settingHandoff.failed");
    }
  }

  // No handoff: the conversation continues and the queue flushes to the old
  // session. A failed automatic attempt stays open: the next completed turn
  // above the trigger arms it again (evaluateAutoHandoff). From
  // AUTO_HANDOFF_BACKOFF_FAILURES failures in a row on, temporary ones not
  // counted, each failure waits AUTO_HANDOFF_BACKOFF_TURNS completed turns
  // first, and the fullness notices come back.
  function failAutoHandoff(
    agentId: string,
    managed: ManagedAgent,
    phase: AutoHandoffPhase,
    opts: { temporary?: boolean; cause?: BriefFailureCause } = {},
  ): void {
    managed.autoHandoffPhase = null;
    if (phase.kind === "manual") {
      addLogEntry(agentId, "system", msg("systemEntries.handoff.failed"));
    } else if (phase.kind === "setting") {
      // The conversation the change opened stays. Its next prompt names the
      // previous conversation, and a second change still reads that one
      // (settingHandoffSource stays until the pointer goes out).
      addLogEntry(
        agentId,
        "system",
        settingFailedLine(managed, opts.cause ?? "failed"),
      );
      managed.autoHandoffNotice = settingHandoffPointerNotice(phase.setting);
    } else if (
      opts.temporary ||
      ++managed.autoHandoffFailures < AUTO_HANDOFF_BACKOFF_FAILURES
    ) {
      addLogEntry(agentId, "system", msg("systemEntries.autoHandoff.retry"));
    } else {
      managed.autoHandoffWait = AUTO_HANDOFF_BACKOFF_TURNS;
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.autoHandoff.backoff", {
          failures: managed.autoHandoffFailures,
          turns: AUTO_HANDOFF_BACKOFF_TURNS,
        }),
      );
      maybeEmitUiContextNotice(managed);
    }
    // After the phase goes, nothing else may be waiting for it: flush what
    // queued up behind it.
    requestFlush(agentId, "auto-handoff release");
  }

  return {
    requestHandoff,
    handoffWaiting,
    cancelWaitingHandoff,
    handoffInProgress,
    evaluateAutoHandoff,
    armAutoHandoffFromEdit,
    armLimitResume,
    dropLimitResume,
    dropAllLimitResumes,
    restoreLimitResume,
    stopLimitResumeRetries,
    stopTurnRecordWrites,
    recordTurnStart,
    scheduleTurnRecordClear,
    forgetTurnRecord,
    forgetOwedRestartWake,
    noteTurnStopped,
    restartWakeWaits,
    restoreRestartWakes,
    startAutoHandoffBrief,
    autoHandoffLine,
  };
}
