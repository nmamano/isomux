// The OpenCode 2 transport (task e47be82a): the /api routes and the
// /api/event frames of @opencode/cli 2.1.4, as recorded on 2026-10-25 in
// fixtures/v2 and internal-docs/opencode-gate/report-2.1.4.md. 2.2.5, 2.2.7,
// 2.4.4 and the pinned 2.6.6 passed the same live tests (report-<version>.md
// there).
//
// This file sends a turn and reads its events. The agent's session is in
// transport-session.ts, its background work in transport-background.ts.

import { createHash, randomUUID } from "node:crypto";
import {
  openCodeErrorMessage,
  openCodeModelUnavailableRefusal,
  openCodeProviderRefusal,
  openCodeRetryMessage,
} from "./errors.ts";
import type { NormalizedEvent } from "../types.ts";
import { authSignal } from "../auth-signal.ts";
import type { TokenUsage } from "../types.ts";
import { OPENCODE_TURN_HANDLE_PLACEHOLDER } from "./office-proxy-shared.ts";
import { OpenCodeUnsupportedHostError } from "./runtime.ts";
import { OPENCODE_DENIAL_FRAME } from "./safety-plugin-tool.ts";
import { safetyDenialEvent } from "../safety-denial.ts";
import type { OpenCodePermissionEnvelope } from "./safety-adapter.ts";
import { msg } from "../../../shared/i18n/log-message.ts";
import { folderPath } from "./catalog.ts";
import {
  asRecord,
  frameSession,
  listData,
  numberField,
  parseSseChunk,
  stringField,
} from "./records.ts";
import { fillAuthority, toolText, untilAborted } from "./transport-helpers.ts";
import { allowTokens, stepModelCall } from "./step-tokens.ts";
import { releaseFollowedStops } from "./stopped-subagents.ts";
import {
  armFromMessages,
  finishedAfterInput,
  OPEN_REASONING_REPLAY,
  OPEN_TEXT_REPLAY,
  outcomeFrame,
  sseFrames,
  turnReplayFrames,
} from "./turn-replay.ts";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import { OpenCodeBackground, TERMINAL_FRAMES } from "./transport-background.ts";
import {
  allowError,
  allowTransportError,
  detectOpenCodeAuthError,
  OPENCODE_COMPACTION_FAILED_NOTICE,
  OPENCODE_INSTRUCTIONS_TOO_LARGE_FAILURE,
  OPENCODE_PERMISSION_ID_WARNING,
  OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  OPENCODE_TURN_STALLED_FAILURE,
  OpenCodeFolderSetupFailure,
  openCodeModelGoneFailure,
  openCodeModelUnavailableFailure,
  openCodePlanLimit,
  OpenCodeTurnFailure,
  OpenCodeTurnStopped,
  safeJournalName,
  splitModel,
} from "./transport-failures.ts";
import {
  type FolderAccess,
  requireIsomuxConfig,
  requireLimitedFolder,
  requireSafetyPlugin,
  syncMcpServers,
} from "./transport-folder-checks.ts";
import {
  handleOpenCodePermission,
  interruptedToolResults,
  toolCall,
  type TrackedTool,
} from "./transport-permissions.ts";
import {
  classifyProviderFailure,
  type ProviderAccess,
  signInFailure,
  type SignInFailure,
} from "./transport-provider-failure.ts";
import {
  admitSteer,
  cancelPendingSteers,
  type PendingSteer,
  type SteerAccess,
} from "./transport-steers.ts";
import type {
  EngineTurnInput,
  EventSink,
  LostAttempt,
  OpenCodeContextBreakdown,
  OpenCodeDropFailure,
  OpenCodeDropOutcome,
  OpenCodePromptPart,
  OpenCodeProviderFailure,
  OpenCodeSafeErrorSink,
  OpenCodeServerProbe,
  OpenCodeSilenceOutcome,
  OpenCodeStreamDrop,
  OpenCodeStreamDropSink,
  OpenCodeStreamFrame,
  OpenCodeStreamSilence,
  OpenCodeStreamSilenceSink,
  OpenCodeTransportOptions,
  OpenCodeTurnRetry,
  OpenCodeTurnRetrySink,
  OpenCodeTurnStep,
  OpenedEventStream,
  SafeOpenCodeError,
} from "./transport-types.ts";

// The pauses before a turn moves from a dropped stream to a new one, one per
// drop: a turn that loses more streams than this fails.
const OPENCODE_STREAM_DROP_PAUSES_MS = [1_000, 3_000];

// Heartbeats keep a stream alive while the turn's session makes no progress,
// for example after a sequence collision (upstream #53146) stops its writes.
// After this long without a frame of the turn's sessions, and while no
// request of the turn waits for the member, the turn asks the server whether
// the session still runs.
export const OPENCODE_TURN_PROGRESS_CHECK_MS = 60_000;
// The instruction entry that carries the agent's system prompt. 2.1.4 puts
// it in the system message as <context key="isomux">, and a changed value
// reaches the model at the next step as an update (2026-10-25). 2.1.4 takes
// at most 256 KiB per entry and answers 413 above it; the system prompts of
// this office's OpenCode agents were 19-41 KB on 2026-10-25.
const OPENCODE_INSTRUCTIONS_KEY = "isomux";

// The frames of a turn's session before its run does anything: the input is
// queued, the run starts, and the session takes its instructions and model
// (fixtures/v2). Any other frame of the turn, its input's delivery included,
// is an effect, and the turn is not retried.
export const RUN_START_FRAMES = new Set([
  "session.inbox.enqueued",
  "session.execution.started",
  "session.instructions.updated",
  "session.model.selected",
]);

export class OpenCodeTransport extends OpenCodeBackground {
  private readonly toolEnvironment?: () => Promise<Record<string, string>>;
  private readonly safeErrorSink?: OpenCodeSafeErrorSink;
  private readonly streamSilenceSink?: OpenCodeStreamSilenceSink;
  private readonly streamDropSink?: OpenCodeStreamDropSink;
  private readonly turnRetrySink?: OpenCodeTurnRetrySink;
  private readonly completedStepSink?: (
    breakdown: OpenCodeContextBreakdown,
  ) => void;
  private abortController: AbortController | null = null;
  private abortRequested = false;
  // Set when this turn's prompt request starts. A later mark for a server
  // that stopped answering replaces it even while other turns run on it.
  private promptSent = false;
  // The open turn's end has begun (its terminal frame arrived): a steer
  // admitted now could only wait for the next turn, so steer() refuses it.
  private turnClosing = false;
  // Agent steers admitted into OpenCode's inbox that it has not delivered
  // yet: the inbox id (msg_<steerId>, chosen here so the delivered frame is
  // recognized even when it outruns the admit's answer) -> the orchestrator's
  // steer id and the admit, which a cancel waits on so it never races it.
  private readonly pendingSteers = new Map<string, PendingSteer>();
  // The open turn's question forms: form id -> session id.
  private openForms = new Map<string, string>();
  // The open turn did something a second prompt could repeat or contradict:
  // a frame of its run beyond the input's queueing, or a steer (task
  // 824be3df). Only a turn without one is retried.
  private turnEffect = false;
  // From a retry's start until its turn begins on the new server: a stop
  // then only marks the turn, since no prompt is out to interrupt.
  private retrying = false;
  // A failed turn's input that may still be a pending inbox row.
  private staleInput: { id: string } | null = null;

  constructor(options: OpenCodeTransportOptions) {
    super(options);
    this.toolEnvironment = options.toolEnvironment;
    this.safeErrorSink = options.safeErrorSink;
    this.streamSilenceSink = options.streamSilenceSink;
    this.streamDropSink = options.streamDropSink;
    this.turnRetrySink = options.turnRetrySink;
    this.completedStepSink = options.completedStepSink;
  }

  // A turn's sink: the turn's end (its usage, the requests it leaves, its
  // session's stop after a failure) before the turn_completed goes out. An
  // owned turn and a turn of OpenCode's own share it.
  private turnEmitter(
    sink: EventSink,
    billedSteps: Map<string, { usage?: TokenUsage; cost?: number }>,
    state: {
      settled: () => boolean;
      settle: () => void;
      promptOut: () => boolean;
      promptInput: () => string | null;
      turnStarted: () => boolean;
      controller: () => AbortController | undefined;
    },
  ): EventSink {
    return (event) => {
      if (event.kind === "turn_completed") {
        if (state.settled()) return;
        state.settle();
        // OpenCode charges per step and per compaction. A repeated frame
        // replaces its snapshot; it must not charge the turn twice.
        let usage: TokenUsage | undefined;
        let cost: number | undefined;
        for (const step of billedSteps.values()) {
          if (step.usage) {
            usage ??= {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            };
            usage.inputTokens += step.usage.inputTokens;
            usage.outputTokens += step.usage.outputTokens;
            usage.cacheReadInputTokens += step.usage.cacheReadInputTokens;
            usage.cacheCreationInputTokens +=
              step.usage.cacheCreationInputTokens;
          }
          if (step.cost !== undefined) cost = (cost ?? 0) + step.cost;
        }
        event = {
          ...event,
          ...(usage ? { usage } : {}),
          ...(cost !== undefined ? { cost } : {}),
          ...(usage || cost !== undefined
            ? {
                costMode: "turn" as const,
                usageId: createHash("sha256")
                  .update(
                    JSON.stringify([
                      this.sessionId,
                      [...billedSteps.keys()].sort(),
                    ]),
                  )
                  .digest("hex"),
              }
            : {}),
        };
        this.activeTurn = false;
        this.retrying = false;
        // The input of a failed turn can still be a pending inbox row, which
        // OpenCode promotes with the next prompt: the next turn cancels it.
        const promptInput = state.promptInput();
        if (
          event.status === "failed" &&
          state.promptOut() &&
          promptInput &&
          !this.turnInput.armed
        )
          this.staleInput = { id: promptInput };
        // A request still open when the turn ends can never be answered, so
        // OpenCode gets a reject and does not wait on it. A request that
        // arrives late is refused in the same way (consumeEvents).
        // A request of a subagent that runs on in the background stays: its
        // card stays open, and the stream between turns reads its answer.
        const rejected = this.rejectPendingPermission(true);
        // A turn that fails after its prompt went out stops its session, so
        // that it does not run on unseen. The interrupt comes after the
        // reject, as in abort(). A stopped server has nothing to stop, and a
        // marked one is replaced. After a failure OpenCode reported itself,
        // the session is idle already and the interrupt changes nothing: one
        // rule for every failure is deliberate.
        if (
          event.status === "failed" &&
          state.promptOut() &&
          event.error !== OPENCODE_SERVER_STOPPED_FAILURE &&
          event.error !== OPENCODE_SERVER_UNRESPONSIVE_FAILURE &&
          this.sessionId
        ) {
          const path = `/api/session/${encodeURIComponent(this.sessionId)}/interrupt`;
          const scope = this.shellSweepScope();
          const stop: Promise<void> = rejected
            .then(() => this.request(path, { method: "POST" }))
            .then(
              () => undefined,
              () => undefined,
            )
            // A steer this turn admitted must not outlive it; the next turn
            // waits this chain out before its prompt.
            .then(() => this.cancelPendingSteers())
            .then(() => this.sweepLeakedShells(scope))
            .finally(() => {
              if (this.sessionStop === stop) this.sessionStop = null;
            });
          this.sessionStop = stop;
        }
        for (const [id, owner] of this.pendingPermissions) {
          if (this.liveChild(owner)) continue;
          this.pendingPermissions.delete(id);
          sink({ kind: "approval_withdrawn", approvalId: id });
        }
        this.openForms.clear();
        this.turnSink = null;
        this.resumeProgressCheck = null;
        // A subagent that runs on keeps the turn's server and its office
        // calls (releaseChildHold).
        // A turn that ended before it began keeps a hold it found while
        // children run, and ends it when none does.
        const held = this.childHold;
        const hold =
          (state.turnStarted() || held) && this.liveChildren().length > 0;
        this.childHold = hold;
        if (!hold) {
          this.authorityBinding?.deactivate();
          if (state.turnStarted() || held) this.lease?.endTurn();
        }
        state.controller()?.abort();
        sink(event);
        // Background work that runs on: read on until it ends and its wake
        // comes.
        this.watchBackground();
        return;
      }
      sink(event);
    };
  }

  // Resolves with the id of the input once OpenCode answered the prompt
  // (settleInputs), false when OpenCode did not get it, or null when it can
  // have it but gave no answer.
  async send(
    parts: OpenCodePromptPart[],
    sink: EventSink,
  ): Promise<string | null | false> {
    // The owned turn reads a stream of its own. A turn of OpenCode's own ends
    // first: the desk shows it busy, so a message waits for it anyway.
    this.stopWatcher();
    if (this.engineTurnRun) await this.engineTurnRun;
    this.stopWatcher();
    const billedSteps = new Map<
      string,
      { usage?: TokenUsage; cost?: number }
    >();
    let settled = false;
    let turnStarted = false;
    let controller: AbortController | undefined;
    // Set when this turn's prompt request starts. this.promptSent can still
    // hold the previous turn's value until this turn begins.
    let promptOut = false;
    // The id the current attempt gave its prompt's input; null until its
    // prompt goes out.
    let promptInput: string | null = null;
    // What send returns: false until an attempt's prompt request starts.
    let taken: string | null | false = false;
    // The step a failure happened in, for the journal.
    let step: OpenCodeTurnStep | undefined;
    // 1 for the first attempt, 2 for its one retry on a new server (task
    // 824be3df). A late failure or event of a previous attempt is dropped.
    let attempt = 1;
    // The pid of the server the current attempt's turn began on.
    let attemptPid = 0;
    let settingsNoticeShown = false;
    this.turnEffect = false;
    this.sessionSink = sink;
    const emit = this.turnEmitter(sink, billedSteps, {
      settled: () => settled,
      settle: () => {
        settled = true;
      },
      promptOut: () => promptOut,
      promptInput: () => promptInput,
      turnStarted: () => turnStarted,
      controller: () => controller,
    });
    this.turnSink = emit;
    const fail = (
      error: unknown,
      context: string,
      at = step,
      from = attempt,
    ): void => {
      // Late failures after settlement or intentional close are deliberately
      // silent, and so are a previous attempt's.
      if (settled || this.closed || from !== attempt) return;
      const safeError = allowTransportError(
        error instanceof OpenCodeTurnFailure ? error.cause : error,
      );
      const failure =
        error instanceof OpenCodeUnsupportedHostError ||
        error instanceof OpenCodeTurnFailure
          ? error.message
          : `${context} (${safeError.name}${safeError.code ? `/${safeError.code}` : ""}; HTTP status: ${safeError.statusCode ?? "unavailable"}).`;
      // Observability must not stop delivery of the failed completion.
      try {
        this.safeErrorSink?.(safeError, {
          ...this.errorContext(failure, at),
          ...(error instanceof OpenCodeTurnFailure && error.detail
            ? { detail: error.detail }
            : {}),
        });
      } catch {
        console.error("OpenCode error sink failed.");
      }
      const lost = from === 1 ? this.serverLoss(error) : null;
      if (lost) {
        retry({ failure, kind: lost, at });
        return;
      }
      const sessionNotFound = stringField(asRecord(error), "sessionNotFound");
      emit({
        kind: "turn_completed",
        status: "failed",
        error: failure,
        ...(sessionNotFound ? { sessionNotFound } : {}),
      });
    };
    // GitHub #87: the shared server stopped answering or stopped, and the
    // turn had no effect yet, so it goes once more to the server that
    // replaces it. The turn stays open: activeTurn holds, so a stop works
    // in place, and promptSent drops, so a steer is refused until the new
    // prompt.
    const retry = (from: {
      failure: string;
      kind: OpenCodeTurnRetry["failure"];
      at?: OpenCodeTurnStep;
    }): void => {
      const lost: LostAttempt = {
        ...from,
        // A first attempt that failed before its turn began lost the
        // server its lease had then.
        serverPid: attemptPid || (this.lease?.pid ?? 0),
        input: promptOut ? promptInput : null,
      };
      attempt = 2;
      this.retrying = true;
      this.promptSent = false;
      promptOut = false;
      promptInput = null;
      // The input the next turn cancels if this retry never gets to it. A
      // first attempt that failed before its prompt never reached the
      // cancel of an earlier turn's input, so that one is kept.
      if (lost.input !== null && !this.turnInput.armed)
        this.staleInput = { id: lost.input };
      this.resumeProgressCheck = null;
      this.authorityBinding?.deactivate();
      if (turnStarted) this.lease?.endTurn();
      turnStarted = false;
      controller?.abort();
      runAttempt(2, lost).catch(() => {
        console.error("OpenCode turn retry failed.");
      });
    };
    if (this.systemPrompt === undefined) {
      fail(
        new Error(),
        "OpenCode cannot send a turn without an Isomux system prompt",
      );
      return taken;
    }
    if (this.systemPrompt.includes(OPENCODE_TURN_HANDLE_PLACEHOLDER)) {
      fail(
        new Error(),
        "OpenCode cannot send office instructions without an authority binding",
      );
      return taken;
    }
    // A skill's office calls carry the turn handle placeholder too
    // (command-handlers.ts executeSkill).
    let turnText = parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n\n");
    // Files go out only as data: URIs: 2.1.4 reads a file: URI from the
    // server's own disk (probe pf, 2026-11-01).
    const files = parts.flatMap((part) =>
      part.type === "file" && part.uri.startsWith("data:")
        ? [{ uri: part.uri, mime: part.mime, name: part.name }]
        : [],
    );
    if (turnText.includes(OPENCODE_TURN_HANDLE_PLACEHOLDER)) {
      if (!this.authorityBinding) {
        fail(
          new Error(),
          "OpenCode cannot send office calls without an authority binding",
        );
        return taken;
      }
      turnText = fillAuthority(turnText, this.authorityBinding);
    }
    this.folderSetupNoticeShown = false;
    // One attempt: from the session to the prompt's answer. lost: the first
    // attempt, when this is its retry.
    const runAttempt = async (
      mine: number,
      lost?: LostAttempt,
    ): Promise<void> => {
      const stale = () => settled || this.closed || attempt !== mine;
      const emitHere: EventSink = (event) => {
        if (attempt === mine) emit(event);
      };
      // The event stream reports its own failures, whatever step the turn
      // is in.
      const failInStream = (error: unknown, context: string): void =>
        fail(error, context, "event_stream", mine);
      // Set once the retry passed its checks and the member saw its notice.
      let announced = false;
      let settleAcquire = () => {};
      try {
        const { sessionId, settle } = await this.initialize(
          emitHere,
          true,
          (next) => {
            step = next;
          },
        );
        settleAcquire = settle;
        if (stale()) return;
        step = "begin_turn";
        await this.lease!.beginTurn();
        turnStarted = true;
        if (stale()) return;
        attemptPid = this.lease!.pid;
        // A saved setting's server replacement waits for this turn, so the
        // turn runs on the previous settings (task d4a7031e).
        if (this.lease!.replacementPending && !settingsNoticeShown) {
          settingsNoticeShown = true;
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodePreviousSettings"),
          });
        }
        this.authorityBinding?.activate(this.lease!.pid);
        this.activeTurn = true;
        // A stop while the retry waited for the new server stays.
        if (!lost) this.abortRequested = false;
        this.retrying = false;
        if (this.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        this.promptSent = false;
        this.turnClosing = false;
        this.turnInput = {
          id: null,
          armed: false,
          early: [],
          rejected: false,
          rejecting: [],
        };
        controller = new AbortController();
        this.abortController = controller;
        if (lost) {
          // The first attempt's input must not run with this prompt, and an
          // input OpenCode already took must not go in twice.
          const lostInput = lost.input;
          if (lostInput !== null) {
            let clear = false;
            // Bounded as a request before the stream: a replacement that does
            // not answer is marked, and a stop ends the wait.
            try {
              clear = await this.withinDeadline(
                (signal) => this.clearLostInput(sessionId, lostInput, signal),
                { signal: controller.signal, notice: emitHere },
              );
            } catch (error) {
              if (error instanceof OpenCodeTurnStopped) throw error;
              clear = false;
            }
            if (stale()) return;
            if (!clear) {
              emitHere({
                kind: "turn_completed",
                status: "failed",
                error: lost.failure,
              });
              return;
            }
            this.staleInput = null;
          }
          announced = true;
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodeTurnRetried"),
          });
          try {
            this.turnRetrySink?.({
              ...(this.agentId ? { agentId: this.agentId } : {}),
              sessionId,
              failure: lost.kind,
              ...(lost.at ? { step: lost.at } : {}),
              serverPid: lost.serverPid,
            });
          } catch {
            console.error("OpenCode turn retry sink failed.");
          }
        }
        step = "event_stream";
        try {
          await this.consumeEvents(
            sessionId,
            emitHere,
            controller.signal,
            failInStream,
            billedSteps,
          );
        } catch (error) {
          if (
            controller.signal.aborted ||
            error instanceof OpenCodeTurnStopped ||
            error instanceof OpenCodeFolderSetupFailure
          )
            throw error;
          // No prompt is out yet, so recovery replays nothing. When the guard
          // keeps a live server another turn uses, a missed deadline fails the
          // turn in member words.
          step = "recovery";
          try {
            await this.lease!.recoverBeforePrompt();
          } catch (recoveryError) {
            throw error instanceof OpenCodeTurnFailure ? error : recoveryError;
          }
          this.authorityBinding?.activate(this.lease!.pid);
          step = "event_stream";
          await this.consumeEvents(
            sessionId,
            emitHere,
            controller.signal,
            failInStream,
            billedSteps,
          );
        }
        if (stale()) return;
        const session = encodeURIComponent(sessionId);
        // 1010dd4b: the session's shell commands run with the environment of
        // the agent's conversation, without the server's password. The store
        // is in memory, so a replaced server needs it again: every turn.
        if (this.toolEnvironment) {
          step = "environment";
          const variables = await this.withinDeadline(
            (bounded) => untilAborted(this.toolEnvironment!(), bounded),
            { signal: controller.signal, notice: emitHere },
          );
          this.turnEnvironment = variables;
          if (stale()) return;
          await this.request(`/api/session/${session}/environment`, {
            method: "PUT",
            signal: controller.signal,
            body: JSON.stringify({ variables }),
          });
        }
        if (stale()) return;
        const folder: FolderAccess = {
          supervisor: this.supervisor,
          lease: this.lease!,
          cwd: this.cwd,
          limited: this.limited,
          eventStreamDeadlineMs: this.eventStreamDeadlineMs,
          stopped: () => this.abortRequested,
          request: (path, init) => this.request(path, init),
          withinDeadline: (work, options) => this.withinDeadline(work, options),
          pause: (ms, signal) => this.pause(ms, signal),
        };
        step = "mcp";
        await syncMcpServers(folder, controller.signal, emitHere);
        if (stale()) return;
        step = "config";
        await requireIsomuxConfig(folder, controller.signal, emitHere);
        if (stale()) return;
        step = "safety_plugin";
        await requireSafetyPlugin(folder, controller.signal, emitHere);
        if (stale()) return;
        if (this.limited) {
          step = "access";
          await requireLimitedFolder(folder, controller.signal, emitHere);
          if (stale()) return;
        }
        // After beginTurn and recovery, which can each replace the server.
        const { variant, notice } = await this.resolveEffort();
        if (stale()) return;
        await this.previousSessionStop();
        if (stale()) return;
        // A steer row a previous turn's cancel could not reach (its server was
        // replaced mid-turn) must not ride into this run: OpenCode promotes
        // pending steers before the input they were never claimed with.
        await this.cancelPendingSteers();
        if (stale()) return;
        await this.cancelStaleInput(sessionId);
        if (stale()) return;
        // A stop during the waits above: no prompt is out, so none goes.
        if (this.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        if (notice) emitHere({ kind: "system_text", text: notice });
        // R7: the session runs with this mode's agent and its rules. 2.1.4
        // changes an agent only through this route; PATCH ignores the field
        // (2026-10-25).
        const agent = this.modeAgent();
        if (this.sessionAgent !== agent) {
          // Rules set on the session come after the agent's own, so the
          // session takes the new agent's rules first (C1).
          step = "permissions";
          await this.request(`/api/session/${session}`, {
            method: "PATCH",
            signal: controller.signal,
            body: JSON.stringify({ permissions: this.sessionRules(agent) }),
          });
          if (stale()) return;
          step = "agent";
          await this.request(`/api/session/${session}/agent`, {
            method: "POST",
            signal: controller.signal,
            body: JSON.stringify({ agent }),
          });
          this.sessionAgent = agent;
        }
        if (stale()) return;
        // A PUT of the same value changes nothing for the model.
        step = "instructions";
        try {
          await this.request(
            `/api/experimental/session/${session}/instructions/entries/${OPENCODE_INSTRUCTIONS_KEY}`,
            {
              method: "PUT",
              signal: controller.signal,
              body: JSON.stringify({ value: this.systemPrompt }),
            },
          );
        } catch (error) {
          if (asRecord(error).statusCode === 413)
            throw new OpenCodeTurnFailure(
              OPENCODE_INSTRUCTIONS_TOO_LARGE_FAILURE,
              { cause: error },
            );
          throw error;
        }
        if (stale()) return;
        // E4: an explicit model on every prompt. Without one, 2.1.4 runs the
        // prompt on its default free cloud model.
        step = "model";
        const [providerID, modelID] = splitModel(this.model);
        await this.request(`/api/session/${session}/model`, {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({
            model: { providerID, id: modelID, ...(variant ? { variant } : {}) },
          }),
        });
        if (stale()) return;
        await releaseFollowedStops(sessionId);
        if (stale()) return;
        if (this.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        step = "prompt";
        // The transport names the input, so a lost prompt is found by its id
        // even when its answer never came (task 864e01b1). A retry names its
        // input anew.
        const chosen = `msg_isomux-input-${randomUUID()}`;
        promptInput = chosen;
        promptOut = true;
        const postPrompt = () => {
          taken = null;
          this.promptSent = true;
          this.promptSentAt = Date.now();
          return this.request(`/api/session/${session}/prompt`, {
            method: "POST",
            signal: controller!.signal,
            body: JSON.stringify({
              id: chosen,
              text: turnText,
              ...(files.length > 0 ? { files } : {}),
            }),
          });
        };
        let response: Response;
        try {
          response = await postPrompt();
        } catch (error) {
          const gone = stringField(asRecord(error), "locationNotFound");
          if (!gone) throw error;
          // The session's folder is gone (a model can move its session with
          // OpenCode's session.move tool, into a folder deleted later). The
          // session goes back to the agent's folder and the prompt goes once
          // more, with the same id: the 404 took no input. No steer is
          // admitted until then, or it would run before the input.
          this.promptSent = false;
          taken = false;
          try {
            await this.request(`/api/session/${session}/move`, {
              method: "POST",
              signal: controller.signal,
              body: JSON.stringify({ directory: this.cwd }),
            });
          } catch (moveError) {
            // Only OpenCode's refusal drops the session (the manager starts
            // a new conversation); a move with no answer fails as today.
            if (typeof asRecord(moveError).statusCode !== "number")
              throw moveError;
            throw Object.assign(moveError as Error, {
              sessionNotFound: sessionId,
            });
          }
          // The move runs a busy period of its own (session.execution.started
          // and .succeeded, 2.4.4): its end comes before this input is
          // delivered, so decideEarly skips it.
          if (stale()) return;
          if (this.abortRequested) {
            emitHere({ kind: "turn_completed", status: "interrupted" });
            return;
          }
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodeSessionMoved", {
              from: gone,
              to: this.cwd,
            }),
          });
          try {
            response = await postPrompt();
          } catch (againError) {
            if (stringField(asRecord(againError), "locationNotFound"))
              throw Object.assign(againError as Error, {
                sessionNotFound: sessionId,
              });
            throw againError;
          }
        }
        const input = stringField(
          asRecord(asRecord(await response.json()).data),
          "id",
        );
        // The first attempt's prompt answered late, after its retry began.
        if (attempt !== mine) return;
        this.contractShapeSink?.("http:prompt:{data:{id:string}}");
        if (input !== chosen)
          throw new Error("OpenCode returned an invalid prompt answer.");
        this.turnInput.id = input;
        taken = input;
        // The send's receipt names the first attempt's input, which the
        // retry withdrew: the office's record takes the new id.
        if (lost?.input)
          emitHere({ kind: "input_renamed", from: lost.input, to: input });
        this.turnInput.onId?.();
      } catch (error) {
        if (attempt !== mine) return;
        if (error instanceof OpenCodeTurnStopped) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        // A retry that failed before its checks passed ends as the first
        // attempt did; the new error goes to the journal as its cause.
        if (lost && !announced) {
          fail(
            new OpenCodeTurnFailure(lost.failure, { cause: error }),
            "",
            step,
            mine,
          );
          return;
        }
        fail(error, "OpenCode turn failed", step, mine);
      } finally {
        // A turn that ended before beginTurn, even a silent one after close(),
        // still holds its acquire; after beginTurn this is a no-op.
        settleAcquire();
      }
    };
    await runAttempt(1);
    return taken;
  }

  // The shared server was lost under the turn, and nothing the turn did
  // could repeat: the one case a turn is retried (task 824be3df).
  private serverLoss(error: unknown): OpenCodeTurnRetry["failure"] | null {
    if (
      this.turnEffect ||
      this.abortRequested ||
      this.closed ||
      !(error instanceof OpenCodeTurnFailure)
    )
      return null;
    if (error.message === OPENCODE_SERVER_UNRESPONSIVE_FAILURE)
      return "unresponsive";
    if (error.message === OPENCODE_SERVER_STOPPED_FAILURE) return "stopped";
    return null;
  }

  // On the new server, before the retry's prompt. False when OpenCode
  // already took the lost input into the conversation: a delivered input
  // keeps the id the transport gave it, answered or not.
  private async clearLostInput(
    sessionId: string,
    input: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const messages = (await this.readMessages(sessionId, signal)).map(asRecord);
    if (
      messages.some(
        (message) =>
          stringField(message, "id") === input && message.type === "user",
      )
    )
      return false;
    await this.cancelPendingInput(sessionId, input, signal);
    return true;
  }

  // A frozen 2.2.7 or 2.4.4 server keeps an answered input as a pending inbox row,
  // and its replacement promotes that row with the next prompt (probe,
  // 2026-12-03). A cancel of a row that is gone answers 204 or 404.
  private async cancelPendingInput(
    sessionId: string,
    input: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = encodeURIComponent(sessionId);
    const rows = listData(
      await this.request(
        `/api/session/${session}/inbox`,
        signal ? { signal } : {},
      ).then((r) => r.json()),
    ).map(asRecord);
    for (const row of rows) {
      const id = stringField(row, "id");
      if (id !== input) continue;
      await this.request(
        `/api/session/${session}/inbox/${encodeURIComponent(id)}`,
        { method: "DELETE", ...(signal ? { signal } : {}) },
      ).catch((error: unknown) => {
        if (asRecord(error).statusCode !== 404) throw error;
      });
    }
  }

  // The previous turn failed with its input maybe still pending. Best
  // effort, as the steer cancel: a row this misses runs with this prompt.
  private async cancelStaleInput(sessionId: string): Promise<void> {
    const stale = this.staleInput;
    if (!stale) return;
    this.staleInput = null;
    await this.cancelPendingInput(sessionId, stale.id).catch(() => undefined);
  }

  // An agent steer into the running turn, through OpenCode's own inbox
  // (internal-docs/steer-delivery-design.md §3.5, probed on 2.2.5).
  // delivery:"steer" makes the run promote the text at its next step
  // boundary: the running tool finishes and the next model request carries
  // the steer, with no interrupt. resume:false admits WITHOUT scheduling a
  // run, so a steer that misses the run's last boundary check stays a
  // pending inbox row instead of starting an unowned run; the turn's end
  // cancels it and the orchestrator's flush delivers it. Answers false,
  // never throws, when no turn is running or OpenCode refused the admit.
  async steer(text: string, steerId: string): Promise<boolean> {
    if (
      !this.activeTurn ||
      !this.promptSent ||
      this.abortRequested ||
      this.turnClosing ||
      !this.sessionId
    )
      return false;
    const inboxId = `msg_${steerId}`;
    this.turnEffect = true;
    const admitted = admitSteer(this.steerAccess(), inboxId, text);
    this.pendingSteers.set(inboxId, { steerId, admitted });
    if (await admitted) return true;
    const entry = this.pendingSteers.get(inboxId);
    if (entry?.admitted === admitted) this.pendingSteers.delete(inboxId);
    return false;
  }

  async abort(): Promise<void> {
    // The stopped subagents leave the desk's list before anything else, so
    // the list's change reaches the agent manager before the turn's end: a
    // list that empties with no owned turn reads as work that ended on its
    // own, whose wake the next message waits for.
    const children = this.takeLiveChildren();
    // No prompt is out during a pre-stream wait, so OpenCode has nothing to
    // interrupt, and a request to this folder would wait on its setup too.
    if (this.stopPreStreamWait) {
      this.stopPreStreamWait();
      void this.stopChildren(children);
      return;
    }
    // The retry's turn has not begun, and its server may not answer.
    if (this.retrying) {
      this.abortRequested = true;
      return;
    }
    if (!this.sessionId) return;
    this.abortRequested = true;
    await this.rejectPendingPermission();
    // No resume: queued input stays parked (T5).
    await this.request(
      `/api/session/${encodeURIComponent(this.sessionId)}/interrupt`,
      { method: "POST" },
    ).catch(() => undefined);
    // The parent's interrupt leaves its subagents running, and each one's
    // end would wake it again with nobody reading.
    await this.stopChildren(children);
    // A parked steer is cancelled at the interrupted frame, once the run has
    // stopped: 2.2.5 answers the interrupt before that, while a promote can
    // still be in flight.
  }

  // Of these inputs (their prompt ids), the ones the conversation holds.
  // Each other one is withdrawn from the inbox, where a frozen server keeps
  // an answered input that a later prompt would promote. A failed read or
  // withdraw cannot tell (null).
  async settleInputs(inputIds: string[]): Promise<Set<string> | null> {
    try {
      return await this.outsideTurn(async (sessionId) => {
        const messages = (await this.readMessages(sessionId)).map(asRecord);
        const held = new Set(
          inputIds.filter((id) =>
            messages.some(
              (message) =>
                stringField(message, "id") === id && message.type === "user",
            ),
          ),
        );
        for (const id of inputIds)
          if (!held.has(id)) await this.cancelPendingInput(sessionId, id);
        return held;
      });
    } catch {
      return null;
    }
  }

  protected startEngineTurn(
    sessionId: string,
    opened: OpenedEventStream,
    input: EngineTurnInput,
  ): void {
    const run: Promise<void> = this.runEngineTurn(sessionId, opened, input)
      .catch(() => {
        console.error("OpenCode turn of its own failed.");
      })
      .finally(() => {
        if (this.engineTurnRun === run) this.engineTurnRun = null;
        this.watchBackground();
      });
    this.engineTurnRun = run;
  }

  // An execution of the agent's session that Isomux did not send: the wake
  // of background work's end. It runs as an owned turn does after its
  // prompt, on the stream the read between turns hands over.
  private async runEngineTurn(
    sessionId: string,
    opened: OpenedEventStream,
    input: EngineTurnInput,
  ): Promise<void> {
    const sink = this.sessionSink!;
    const billedSteps = new Map<
      string,
      { usage?: TokenUsage; cost?: number }
    >();
    let settled = false;
    let turnStarted = false;
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => opened.stop.abort(), {
      once: true,
    });
    const emit = this.turnEmitter(sink, billedSteps, {
      settled: () => settled,
      settle: () => {
        settled = true;
      },
      promptOut: () => true,
      // A turn of OpenCode's own: its input is delivered already (armed).
      promptInput: () => null,
      turnStarted: () => turnStarted,
      controller: () => controller,
    });
    const fail = (error: unknown, context: string): void => {
      if (settled || this.closed) return;
      const safeError = allowTransportError(
        error instanceof OpenCodeTurnFailure ? error.cause : error,
      );
      const failure =
        error instanceof OpenCodeTurnFailure
          ? error.message
          : `${context} (${safeError.name}${safeError.code ? `/${safeError.code}` : ""}; HTTP status: ${safeError.statusCode ?? "unavailable"}).`;
      try {
        this.safeErrorSink?.(safeError, {
          ...this.errorContext(failure, "event_stream"),
          ...(error instanceof OpenCodeTurnFailure && error.detail
            ? { detail: error.detail }
            : {}),
        });
      } catch {
        console.error("OpenCode error sink failed.");
      }
      emit({ kind: "turn_completed", status: "failed", error: failure });
    };
    this.turnSink = emit;
    // The wake came: after this turn the read stays only for work that
    // still runs, or ends later.
    this.backgroundEndedAt = 0;
    // The desk shows the turn busy before its first part ends.
    emit({ kind: "turn_started" });
    this.activeTurn = true;
    this.abortRequested = false;
    this.promptSent = true;
    this.promptSentAt = Date.now();
    this.turnClosing = false;
    // Never sent again: the execution runs already.
    this.turnEffect = true;
    // The silence recovery reads the turn's end from the session's idle
    // time after the execution's start.
    this.turnInput = {
      id: input.id ?? `isomux-wake-${Date.now()}`,
      armed: true,
      ...(input.at !== undefined ? { deliveredAt: input.at } : {}),
      early: [],
      rejected: false,
      rejecting: [],
    };
    this.abortController = controller;
    try {
      await this.lease!.beginTurn();
      turnStarted = true;
      if (settled) return;
      this.authorityBinding?.activate(this.lease!.pid);
      await this.consumeEvents(
        sessionId,
        emit,
        controller.signal,
        fail,
        billedSteps,
        opened,
      );
    } catch (error) {
      if (controller.signal.aborted && settled) return;
      fail(error, "OpenCode turn failed");
    }
  }

  canAbortInPlace(): boolean {
    return this.activeTurn;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopWatcher();
    for (const child of [...this.childWakes.keys()]) this.clearChildWake(child);
    this.childHold = false;
    // release() only drops the supervisor reference count. It must keep this
    // lease's endpoint fields usable until this close-time reject and
    // interrupt chain finishes.
    if (this.activeTurn) {
      const scope = this.promptSent ? this.shellSweepScope() : null;
      // No terminal frame comes after close, so a parked steer is cancelled
      // here, or the next prompt to this session promotes it.
      void this.rejectPendingPermission()
        .then(() => this.abort())
        .then(() => this.cancelPendingSteers())
        .then(() => (scope ? this.sweepLeakedShells(scope) : undefined));
    } else if (this.liveChildren().length > 0) {
      // Nobody reads the session after this: a subagent's end would wake
      // it unseen.
      void this.stopChildren(this.takeLiveChildren());
    }
    this.abortController?.abort();
    this.authorityBinding?.deactivate();
    this.authorityBinding?.unbind();
    this.authorityBinding = null;
    this.lease?.endTurn();
    this.lease?.release();
  }

  private async consumeEvents(
    sessionId: string,
    sink: EventSink,
    signal: AbortSignal,
    onFailure: (error: unknown, context: string) => void,
    billedSteps: Map<string, { usage?: TokenUsage; cost?: number }>,
    // A turn of OpenCode's own reads on the stream that found it.
    opened?: OpenedEventStream,
  ): Promise<void> {
    const lease = this.lease!;
    const serverPid = lease.pid;
    let reader: ReadableStreamDefaultReader<Uint8Array>;
    let decoder: TextDecoder;
    if (opened) {
      reader = opened.reader;
      decoder = opened.decoder;
    } else {
      const response = await this.withinDeadline(
        (bounded) => this.request("/api/event", { signal: bounded }),
        { signal, notice: sink },
      );
      if (!response.body) throw new Error("OpenCode event stream has no body.");
      reader = response.body.getReader();
      decoder = new TextDecoder();
    }
    const turn = this.turnInput;
    // Text and reasoning by (kind, message, ordinal), tools by (message, id)
    // (T6). Each event is a chat entry, and OpenCode 2 sends a delta every
    // few tokens: a part shows once, whole, when it ends (task 3cb130ad).
    const parts = new Map<
      string,
      { reasoning: boolean; text: string; shown: boolean }
    >();
    const reasoningStarted = new Map<string, number>();
    const showPart = (
      part: { reasoning: boolean; text: string; shown: boolean },
      durationMs?: number,
    ): void => {
      if (part.shown) return;
      part.shown = true;
      if (!part.text) return;
      sink(
        part.reasoning
          ? {
              kind: "thinking",
              text: part.text,
              ...(durationMs !== undefined ? { durationMs } : {}),
            }
          : { kind: "assistant_text", text: part.text },
      );
    };
    // A turn that ends in the middle of a part keeps what the model wrote.
    const showOpenParts = (): void => {
      for (const part of parts.values()) showPart(part);
    };
    const tools = new Map<string, TrackedTool>();
    // The safety plugin's refusals of this turn's calls (task fcfffe51):
    // the reason, by the call's key in `tools`.
    const refusals = new Map<string, string>();
    const seenPermissions = new Set<string>();
    const safetyWarningState = { shown: false };
    // A subagent of an earlier turn that runs on in the background stays the
    // agent's, and so does one that its end will wake.
    const kept = new Set(
      this.liveChildren().flatMap((child) => [child, ...this.parentsOf(child)]),
    );
    for (const session of this.subagentSessions)
      if (!kept.has(session)) this.subagentSessions.delete(session);
    this.keptShells.clear();
    this.stoppedSubagents.forgetCuts();
    // What a silence report names: the turn's open steps, its running
    // tools, its permission names and its last frames.
    const openSteps = new Set<string>();
    const runningTools = new Set<string>();
    const permissionNames = new Map<string, string>();
    let retryAttempt: number | undefined;
    let lastEvent: OpenCodeStreamFrame | undefined;
    let lastTurnEvent: OpenCodeStreamFrame | undefined;
    let lastStepError: unknown;
    let settled = false;
    // A turn that ends on a sign-in failure sends auth_needed first.
    const settle = (
      event: NormalizedEvent,
      options: {
        authNeeded?: boolean;
        usageLimit?: boolean;
        resetsAtMs?: number;
        freeLimit?: boolean;
      } = {},
    ): void => {
      if (settled) return;
      settled = true;
      this.deadlineScheduler.clearTimeout(progressTimer);
      showOpenParts();
      if (options.usageLimit)
        sink({
          kind: "usage_limit_stop",
          ...(options.resetsAtMs !== undefined
            ? { resetsAtMs: options.resetsAtMs }
            : {}),
          ...(options.freeLimit
            ? {
                freeLimit: {
                  keyless:
                    this.lease?.hasLaunchVariable("OPENCODE_API_KEY") !== true,
                },
              }
            : {}),
        });
      if (options.authNeeded) {
        sink({ kind: "auth_needed" });
        sink(event);
        return;
      }
      for (const out of authSignal(event, detectOpenCodeAuthError)) sink(out);
    };
    const fail = (error: unknown, context: string): void => {
      if (settled) return;
      settled = true;
      this.deadlineScheduler.clearTimeout(progressTimer);
      showOpenParts();
      onFailure(error, context);
    };
    let buffer = opened?.buffer ?? "";
    let deadline: unknown;
    const armDeadline = (): void => {
      this.deadlineScheduler.clearTimeout(deadline);
      if (signal.aborted || settled) return;
      deadline = this.deadlineScheduler.setTimeout(() => {
        if (signal.aborted || settled) return;
        silence = { report: silenceAtDeadline() };
        // A recovery that ended the turn wakes the loop below, which waits on
        // the stream it cancelled.
        void recover("silence")
          .catch((error) => {
            reportSilence("error");
            fail(error, "OpenCode event stream recovery failed");
          })
          .finally(() => {
            reportSilence("ended");
            if (settled || signal.aborted) deliver({ value: null });
          });
      }, this.eventStreamDeadlineMs);
    };
    // T9: the progress check. It runs after the prompt went out, restarts at
    // every frame of the turn's sessions, and waits while a request of the
    // turn waits for the member: a session parked on a permission stays in
    // /api/session/active, with its parent (2026-10-25), but a member can
    // take hours to answer.
    let progressTimer: unknown;
    let checking = false;
    const armProgress = (): void => {
      this.deadlineScheduler.clearTimeout(progressTimer);
      if (signal.aborted || settled || !this.promptSent) return;
      if (this.pendingPermissions.size > 0 || this.openForms.size > 0) return;
      progressTimer = this.deadlineScheduler.setTimeout(() => {
        if (signal.aborted || settled || checking) return;
        checking = true;
        void checkProgress()
          .catch(() => armProgress())
          .finally(() => {
            checking = false;
          });
      }, OPENCODE_TURN_PROGRESS_CHECK_MS);
    };
    this.resumeProgressCheck = armProgress;
    const checkProgress = async (): Promise<void> => {
      const read = (path: string): Promise<unknown> =>
        this.request(path, { signal }).then((r) => r.json());
      const [rawSession, active] = await Promise.all([
        read(`/api/session/${encodeURIComponent(sessionId)}`),
        read("/api/session/active"),
      ]);
      if (signal.aborted || settled) return;
      const session = asRecord(asRecord(rawSession).data);
      const messages = await this.readMessages(sessionId, signal);
      if (signal.aborted || settled) return;
      armFromMessages(turn, messages);
      const finished = finishedAfterInput(session, messages, turn);
      if (finished) {
        deliver({
          value: sseFrames([
            ...turnReplayFrames(sessionId, messages, turn.id),
            outcomeFrame(sessionId, finished),
          ]),
          fresh: true,
          replay: true,
        });
        return;
      }
      if (asRecord(asRecord(active).data)[sessionId] !== undefined) {
        armProgress();
        return;
      }
      fail(
        new OpenCodeTurnFailure(OPENCODE_TURN_STALLED_FAILURE, {
          cause: new Error(),
        }),
        "",
      );
      deliver({ value: null });
    };
    const streamFailure = async (error: unknown): Promise<unknown> =>
      (await this.serverGone(lease, serverPid))
        ? new OpenCodeTurnFailure(OPENCODE_SERVER_STOPPED_FAILURE, {
            cause: error,
          })
        : error;
    // The pump reads the body on its own, so any chunk resets the deadline,
    // a heartbeat comment included, also while the loop below awaits a
    // permission reply. A fresh read starts a new connection: the loop drops
    // the old one's partial frame. at: when the pump read the chunk.
    // replay: frames Isomux built from a read, not from the stream.
    // connection: the pump's end or error of that connection (a drop). An end
    // without it only wakes the loop after the turn settled.
    type Read =
      | {
          value: Uint8Array | null;
          fresh?: true;
          replay?: true;
          at?: number;
          connection?: number;
        }
      | { error: unknown; connection: number };
    const pending: Read[] = [];
    let waiter: PromiseWithResolvers<Read> | null = null;
    const deliver = (read: Read): void => {
      const current = waiter;
      waiter = null;
      if (!current) pending.push(read);
      else current.resolve(read);
    };
    // The prompt answer decides the frames that came before it.
    // T9 starts here too: a prompt that OpenCode took but never delivers
    // (its insert failed) sends no frame of the turn, only heartbeats.
    turn.onId = () => {
      armProgress();
      deliver({ value: new Uint8Array(0) });
    };
    // A recovery moves the turn to a new connection. The silent one's pump
    // then stops delivering, and the loop ignores the end or error it queued
    // before, so neither fails the turn.
    let connection = 0;
    let connectionChunks = 0;
    let connectionLastChunkAt = 0;
    const pump = (current: ReadableStreamDefaultReader<Uint8Array>): void => {
      const id = ++connection;
      connectionChunks = 0;
      reader = current;
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await current.read();
            if (id !== connection) return;
            if (done) break;
            connectionChunks++;
            connectionLastChunkAt = Date.now();
            armDeadline();
            deliver({ value, at: Date.now() });
          }
          deliver({ value: null, connection: id });
        } catch (error) {
          if (id === connection) deliver({ error, connection: id });
        }
      })();
    };
    // One journal line per silence: what the turn waited on at the deadline,
    // the health probe, and how the recovery ended. It is written before the
    // recovery's effects, so it comes before a failure's own line.
    let silence: {
      report: Omit<OpenCodeStreamSilence, "probe" | "outcome">;
      probe?: OpenCodeServerProbe;
    } | null = null;
    const reportSilence = (outcome: OpenCodeSilenceOutcome): void => {
      const current = silence;
      silence = null;
      if (!current) return;
      try {
        this.streamSilenceSink?.({
          ...current.report,
          ...(current.probe ? { probe: current.probe } : {}),
          outcome,
        });
      } catch {
        console.error("OpenCode stream silence sink failed.");
      }
    };
    // What the turn waits on now: the fields the silence and drop lines share.
    const turnState = () => {
      const permissions = [...this.pendingPermissions.keys()].map(
        (id) => permissionNames.get(id) ?? "unknown",
      );
      const running = [...runningTools].map((key) =>
        safeJournalName(tools.get(key)?.name),
      );
      const waitingOn: OpenCodeStreamSilence["waitingOn"] = !this.promptSent
        ? "prompt_not_sent"
        : permissions.length > 0
          ? "permission"
          : running.length > 0
            ? "tool"
            : lastTurnEvent?.type === "session.retry.scheduled"
              ? "retry"
              : openSteps.size > 0
                ? "model"
                : "none";
      const { openCodeLog } = this.errorContext();
      return {
        ...(this.agentId ? { agentId: this.agentId } : {}),
        sessionId,
        ...(lastEvent ? { lastEvent } : {}),
        ...(lastTurnEvent ? { lastTurnEvent } : {}),
        ...(this.promptSent
          ? { promptSentAt: new Date(this.promptSentAt).toISOString() }
          : {}),
        waitingOn,
        ...(running.length > 0 ? { tools: running } : {}),
        ...(permissions.length > 0 ? { permissions } : {}),
        ...(waitingOn === "retry" && retryAttempt !== undefined
          ? { retryAttempt }
          : {}),
        ...(this.subagentSessions.size > 0
          ? { subagents: this.subagentSessions.size }
          : {}),
        ...(openCodeLog ? { openCodeLog } : {}),
      };
    };
    const silenceAtDeadline = (): Omit<
      OpenCodeStreamSilence,
      "probe" | "outcome"
    > => ({
      ...turnState(),
      silence: recoveries + 1,
      deadlineAt: new Date().toISOString(),
    });
    // One journal line per drop, written where its end is known: before the
    // failure's own line, as the silence line is.
    let drops = 0;
    let dropped: {
      report: Omit<OpenCodeStreamDrop, "outcome" | "reason">;
      reason?: OpenCodeDropFailure;
    } | null = null;
    const dropAt = (error?: unknown): void => {
      const safe = error === undefined ? null : allowTransportError(error);
      dropped = {
        report: {
          ...turnState(),
          drop: drops + 1,
          droppedAt: new Date().toISOString(),
          how: safe ? "reset" : "ended",
          ...(safe?.name ? { errorName: safe.name } : {}),
          ...(safe?.code ? { errorCode: safe.code } : {}),
          chunks: connectionChunks,
          ...(connectionChunks > 0
            ? { sinceLastChunkMs: Date.now() - connectionLastChunkAt }
            : {}),
          promptConfirmed: turn.id !== null,
        },
      };
    };
    const reportDrop = (
      outcome: OpenCodeDropOutcome,
      reason?: OpenCodeDropFailure,
    ): void => {
      const current = dropped;
      dropped = null;
      if (!current) return;
      try {
        this.streamDropSink?.({
          ...current.report,
          outcome,
          ...(outcome === "failed" && reason ? { reason } : {}),
        });
      } catch {
        console.error("OpenCode stream drop sink failed.");
      }
    };
    // The server did not answer: it is marked, and the supervisor replaces it.
    const unresponsive = (): void => {
      reportSilence("marked");
      lease.markUnresponsive(serverPid, this.promptSent);
      fail(
        new OpenCodeTurnFailure(OPENCODE_SERVER_UNRESPONSIVE_FAILURE, {
          cause: new Error(),
        }),
        "",
      );
    };
    // The server answers, so only this turn fails. The turn's end stops its
    // session (send).
    const failAlone = (): void => {
      if (settled || signal.aborted) return;
      reportSilence("failed_alone");
      reportDrop("failed", "resubscribe_failed");
      fail(
        new OpenCodeTurnFailure(OPENCODE_EVENT_STREAM_LOST_FAILURE, {
          cause: new Error(),
        }),
        "",
      );
    };
    // A missed deadline is evidence about this stream, not about the shared
    // server, which other agents' turns use. Only a server that does not
    // answer is marked. Otherwise the turn moves to a new stream and catches
    // up on what the silent one missed, or fails alone. T2: /api/event
    // replays nothing, so the catch-up comes from the session's state.
    // A "drop" (the stream reset or ended) never marks the server: a server
    // that refuses health or answers it with an error gives false, and one
    // too busy to answer it in time (silent) still gets the new stream, or
    // the turn fails alone. A drop is not a silence: it has its own bound.
    let recoveries = 0;
    const recover = async (mode: "silence" | "drop"): Promise<boolean> => {
      // The first stream may be recovered even when it got nothing after its
      // connect frame. A later one must have delivered a heartbeat or a
      // frame, so a folder whose streams connect and go silent does not loop.
      const recoverable =
        mode === "drop" || recoveries++ === 0 || connectionChunks > 1;
      connection++;
      void reader.cancel().catch(() => undefined);
      const probe = await this.probeServer(lease);
      if (silence) silence.probe = probe;
      if (dropped) dropped.report.probe = probe;
      if (signal.aborted || settled) return true;
      // A drop on a server too busy to answer health (silent) goes on.
      if (mode === "drop" && (probe === "refused" || probe === "unhealthy")) {
        if (dropped) dropped.reason = "server_unhealthy";
        return false;
      }
      if (probe === "refused" || probe === "unhealthy") {
        unresponsive();
        return true;
      }
      if (!recoverable) {
        failAlone();
        return true;
      }
      // One bound for the requests below. The new stream subscribes first, so
      // nothing after the reads is lost.
      const bounded = new AbortController();
      signal.addEventListener("abort", () => bounded.abort(), { once: true });
      let expired = false;
      const timer = this.deadlineScheduler.setTimeout(() => {
        expired = true;
        bounded.abort();
      }, this.eventStreamDeadlineMs);
      const read = (path: string): Promise<unknown> =>
        this.request(path, { signal: bounded.signal }).then((r) => r.json());
      let next: Response;
      let rawSession: unknown;
      let requests: unknown[] = [];
      let messages: unknown[] = [];
      let promptSent = false;
      try {
        next = await this.request("/api/event", { signal: bounded.signal });
        // OpenCode registers the listener before it answers, so a prompt
        // sent after this point is seen on the new stream.
        promptSent = this.promptSent;
        const [session, own, folder, items] = await Promise.all([
          read(`/api/session/${encodeURIComponent(sessionId)}`),
          read(`/api/session/${encodeURIComponent(sessionId)}/permission`),
          // A subagent's requests are in its own session's list only; the
          // folder's list holds every open request, each with its session.
          read(folderPath("/api/permission/request", this.cwd)),
          promptSent
            ? this.readMessages(sessionId, bounded.signal)
            : Promise.resolve([]),
        ]);
        rawSession = session;
        messages = items;
        requests = [...listData(own), ...listData(folder)];
        await this.adoptSubagents(requests, read);
      } catch {
        if (signal.aborted || settled) return true;
        // A server that answered health is kept: its folder may be stuck
        // while other folders' turns run on it.
        if (mode === "silence" && expired && probe === "silent") unresponsive();
        else failAlone();
        return true;
      } finally {
        this.deadlineScheduler.clearTimeout(timer);
      }
      if (signal.aborted || settled || !next.body) {
        void next.body?.cancel().catch(() => undefined);
        failAlone();
        return true;
      }
      if (promptSent) armFromMessages(turn, messages);
      const missed = promptSent
        ? turnReplayFrames(sessionId, messages, turn.id)
        : [];
      const finished = promptSent
        ? finishedAfterInput(
            asRecord(asRecord(rawSession).data),
            messages,
            turn,
          )
        : null;
      if (finished) {
        // The session went idle while its stream was silent. The loop below
        // settles the turn from what it missed and the outcome.
        void next.body.cancel().catch(() => undefined);
        reportSilence("completed");
        reportDrop("completed");
        deliver({
          value: sseFrames([...missed, outcomeFrame(sessionId, finished)]),
          fresh: true,
          replay: true,
        });
        return true;
      }
      // A request asked while the stream was silent. The loop below drops
      // other sessions' requests and the ones it already handled.
      const asked = requests.map((data) => ({
        type: "permission.asked",
        data,
      }));
      reportSilence("recovered");
      reportDrop("recovered");
      deliver({
        value: sseFrames([...missed, ...asked]),
        fresh: true,
        replay: true,
      });
      pump(next.body.getReader());
      armDeadline();
      return true;
    };
    // A stream that reset or ended before the turn settled is evidence about
    // the connection, not the turn: after a pause, the turn moves to a new
    // stream as after a silence. Only a turn OpenCode confirmed (its id) on a
    // stream that delivered something; a stopped server fails at once, so
    // the turn is retried on its replacement. False: the turn fails, and the
    // drop's line names the reason.
    const recoverFromDrop = async (): Promise<boolean> => {
      const refuse = (reason: OpenCodeDropFailure): false => {
        if (dropped) dropped.reason = reason;
        return false;
      };
      if (turn.id === null) return refuse("prompt_unconfirmed");
      if (connectionChunks === 0) return refuse("nothing_received");
      if (drops >= OPENCODE_STREAM_DROP_PAUSES_MS.length)
        return refuse("drop_limit");
      if (settled || signal.aborted) return false;
      // No stream is open, so nothing re-arms the deadline until recover().
      this.deadlineScheduler.clearTimeout(deadline);
      if (await this.serverGone(lease, serverPid)) return false;
      await this.pause(OPENCODE_STREAM_DROP_PAUSES_MS[drops++], signal);
      if (settled || signal.aborted) return false;
      if (await this.serverGone(lease, serverPid)) return false;
      if (settled || signal.aborted) return false;
      return recover("drop");
    };
    // A stream that ended or failed with the turn open. A drop of the turn's
    // stream on a server that runs fails in member words; the error line keeps
    // its cause. Any other failure keeps its own words.
    const failStream = async (error: unknown, context: string) => {
      const failure = await streamFailure(error);
      if (signal.aborted || settled) return;
      if (!dropped) {
        fail(failure, context);
        return;
      }
      if (failure !== error) {
        reportDrop("server_stopped");
        fail(failure, context);
        return;
      }
      reportDrop("failed", dropped.reason);
      fail(
        new OpenCodeTurnFailure(OPENCODE_EVENT_STREAM_LOST_FAILURE, {
          cause: error,
        }),
        "",
      );
    };
    armDeadline();
    pump(reader);
    // A handed-over stream's frames that are already read.
    if (opened?.buffer) deliver({ value: new Uint8Array(0) });
    const nextChunk = (): Promise<Read> => {
      waiter = Promise.withResolvers<Read>();
      const { promise } = waiter;
      const read = pending.shift();
      if (read) deliver(read);
      return promise;
    };
    // An end of this turn's busy period, mapped to the turn's end.
    const terminal = async (frame: Record<string, unknown>): Promise<void> => {
      this.turnClosing = true;
      // A steer the run never picked up is cancelled before the completion
      // reaches the orchestrator, whose flush would send its items again.
      // A cancel that finds the row promoted reports the delivery first.
      await this.cancelPendingSteers();
      const data = asRecord(frame.data);
      if (frame.type === "session.execution.succeeded") {
        settle({ kind: "turn_completed", status: "completed" });
        return;
      }
      if (frame.type === "session.execution.interrupted") {
        // T3: a Deny without a message ends the busy period like this. A
        // member's stop wins over it.
        if (!this.abortRequested) await Promise.all(turn.rejecting);
        if (!this.abortRequested && turn.rejected) {
          for (const result of interruptedToolResults(tools.values()))
            sink(result);
          settle({ kind: "turn_completed", status: "completed" });
          return;
        }
        if (this.abortRequested || data.reason !== "shutdown") {
          // The busy period is over, so every shell whose spawn returned is
          // in the list. The sweep runs before the turn ends, on the turn's
          // lease.
          if (this.abortRequested)
            await this.sweepLeakedShells(this.shellSweepScope());
          for (const result of interruptedToolResults(tools.values()))
            sink(result);
          settle({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        // A shutdown that Isomux did not cause is a failure.
        fail(new Error(), "OpenCode shut down the turn");
        return;
      }
      const error = allowError(data.error ?? lastStepError);
      try {
        this.safeErrorSink?.(error, this.errorContext());
      } catch {
        /* Logging cannot end a turn. */
      }
      const refusal = openCodeProviderRefusal(error, splitModel(this.model)[0]);
      const failure =
        refusal === null
          ? await this.classifyProviderFailure(error, signal)
          : null;
      if (
        failure === "authentication" ||
        failure === "provider_not_connected"
      ) {
        const signIn = await this.signInFailure(error, failure);
        settle(
          {
            kind: "turn_completed",
            status: "failed",
            error: signIn.error,
            ...(signIn.pickModel ? { pickModel: true as const } : {}),
          },
          { authNeeded: signIn.authNeeded },
        );
        return;
      }
      // Another model fixes this turn: the line offers the picker.
      if (failure === "model_gone" || failure === "model_refused") {
        settle({
          kind: "turn_completed",
          status: "failed",
          error:
            failure === "model_gone"
              ? openCodeModelGoneFailure(this.model)
              : openCodeModelUnavailableFailure(this.model),
          pickModel: true,
          ...(failure === "model_gone" ? { goneModel: this.model } : {}),
          modelUnavailable: true,
        });
        return;
      }
      settle(
        {
          kind: "turn_completed",
          status: "failed",
          error: refusal ?? openCodeErrorMessage(error),
          // Another model fixes the turn: the line offers the picker.
          ...(refusal !== null && openCodeModelUnavailableRefusal(error)
            ? { modelUnavailable: true as const, pickModel: true as const }
            : {}),
        },
        {
          usageLimit: refusal !== null && openCodePlanLimit(error, this.model),
          resetsAtMs: error.resetsAtMs,
          freeLimit: error.name === "provider.free-limit",
        },
      );
    };
    // The frames that came before the prompt answer, decided by its id.
    const decideEarly = async (): Promise<boolean> => {
      if (turn.id === null) return false;
      const early = turn.early.splice(0);
      for (const item of early) {
        if (item.kind === "delivered") {
          if (item.id === turn.id && !turn.armed) {
            turn.armed = true;
            turn.deliveredAt = item.at;
          }
        } else if (turn.armed) {
          await terminal(item.frame);
          return true;
        }
      }
      return false;
    };
    void (async () => {
      try {
        while (!signal.aborted) {
          const read = await nextChunk();
          if ("error" in read || read.value === null) {
            // A drop of a connection a recovery left is stale.
            if (read.connection !== undefined && read.connection !== connection)
              continue;
            if (read.connection !== undefined) {
              dropAt("error" in read ? read.error : undefined);
              if (await recoverFromDrop()) {
                if (settled || signal.aborted) break;
                continue;
              }
            }
            if ("error" in read) throw read.error;
            break;
          }
          if (read.fresh) {
            buffer = "";
            decoder = new TextDecoder();
          }
          if (await decideEarly()) return;
          buffer =
            `${buffer}${decoder.decode(read.value, { stream: true })}`.replaceAll(
              "\r\n",
              "\n",
            );
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const frame = parseSseChunk(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            if (!frame) continue;
            const type = typeof frame.type === "string" ? frame.type : "";
            const data = asRecord(frame.data);
            const frameSessionId = frameSession(frame);
            if (!read.replay) {
              const seen = {
                type: safeJournalName(frame.type),
                at: new Date(read.at ?? Date.now()).toISOString(),
              };
              lastEvent = seen;
              if (frameSessionId === sessionId) lastTurnEvent = seen;
            }
            this.trackBackground(type, data);
            if (!frameSessionId) continue;
            // A subagent's session: OpenCode's subagent tool runs it as a
            // child session.
            if (type === "session.created") {
              const parentId = stringField(data, "parentID");
              if (parentId && this.ownsSession(parentId)) {
                this.turnEffect = true;
                this.childRuns(
                  frameSessionId,
                  stringField(data, "title") ?? "",
                  parentId,
                );
              }
              continue;
            }
            const own = frameSessionId === sessionId;
            // A subagent waits on its requests like the agent does, and
            // nothing else answers them. Its other frames are its own.
            if (
              !own &&
              !(
                this.subagentSessions.has(frameSessionId) &&
                (type.startsWith("permission.") || type.startsWith("form."))
              )
            )
              continue;
            // Isomux's own replay frames are no OpenCode shape.
            if (!OPEN_PART_REPLAY_FRAMES.has(type))
              this.contractShapeSink?.(`sse:${safeJournalName(type)}`);
            if (!RUN_START_FRAMES.has(type)) this.turnEffect = true;
            armProgress();
            const created = numberField(frame, "created") ?? undefined;
            const message = stringField(data, "assistantMessageID") ?? "";
            if (type === "session.inbox.delivered") {
              const inbox = stringField(data, "inboxID");
              if (!inbox) continue;
              // A steer this transport admitted: OpenCode promoted it into
              // the run, so the model reads it before its next request. The
              // orchestrator logs its items on this event.
              const steered = this.pendingSteers.get(inbox);
              if (steered !== undefined) {
                this.pendingSteers.delete(inbox);
                sink({ kind: "steer_delivered", steerId: steered.steerId });
                continue;
              }
              if (turn.id === null)
                turn.early.push({ kind: "delivered", id: inbox, at: created });
              else if (inbox === turn.id && !turn.armed) {
                turn.armed = true;
                turn.deliveredAt = created;
              }
              continue;
            }
            if (TERMINAL_FRAMES.has(type)) {
              if (turn.id === null) {
                turn.early.push({ kind: "terminal", frame });
                continue;
              }
              // A late end of an earlier busy period.
              if (!turn.armed) continue;
              await terminal(frame);
              return;
            }
            if (type === "session.step.started") {
              if (message) openSteps.add(message);
              continue;
            }
            if (
              type === "session.step.ended" ||
              type === "session.step.failed"
            ) {
              if (message) openSteps.delete(message);
              if (type === "session.step.failed") lastStepError = data.error;
              const tokens = allowTokens(data.tokens);
              const cost = numberField(data, "cost");
              if (message && (tokens || cost !== null))
                billedSteps.set(message, {
                  ...(tokens ? { usage: tokens.usage } : {}),
                  ...(cost !== null ? { cost } : {}),
                });
              if (type === "session.step.ended" && tokens) {
                this.completedStepSink?.(tokens.context);
                sink(stepModelCall(message, tokens.usage));
              }
              continue;
            }
            if (
              type === "session.compaction.ended" ||
              type === "session.compaction.failed"
            ) {
              const tokens = allowTokens(data.tokens);
              const cost = numberField(data, "cost");
              if (tokens || cost !== null)
                billedSteps.set(
                  `compaction:${stringField(data, "inputID") ?? stringField(frame, "id") ?? type}`,
                  {
                    ...(tokens ? { usage: tokens.usage } : {}),
                    ...(cost !== null ? { cost } : {}),
                  },
                );
              // T4: a failed compaction does not fail the turn.
              if (type === "session.compaction.failed")
                sink({
                  kind: "system_text",
                  text: OPENCODE_COMPACTION_FAILED_NOTICE,
                });
              else sink({ kind: "compacted" });
              continue;
            }
            if (type === "session.retry.scheduled") {
              const attempt = numberField(data, "attempt");
              if (
                attempt === null ||
                !Number.isSafeInteger(attempt) ||
                attempt < 2
              )
                continue;
              // Attempt 2 is the first retry.
              retryAttempt = attempt - 1;
              sink({
                kind: "system_text",
                text: openCodeRetryMessage(
                  stringField(asRecord(data.error), "message") ?? undefined,
                  retryAttempt,
                  splitModel(this.model)[0],
                ),
              });
              continue;
            }
            if (
              type === "session.text.delta" ||
              type === "session.text.ended" ||
              type === "session.reasoning.delta" ||
              type === "session.reasoning.ended" ||
              (read.replay && OPEN_PART_REPLAY_FRAMES.has(type))
            ) {
              const ordinal = numberField(data, "ordinal") ?? 0;
              const reasoning =
                type.startsWith("session.reasoning.") ||
                type === OPEN_REASONING_REPLAY;
              const key = `${message}:${ordinal}`;
              const partKey = `${reasoning ? "reasoning" : "text"}:${key}`;
              let part = parts.get(partKey);
              if (!part) {
                part = { reasoning, text: "", shown: false };
                parts.set(partKey, part);
              }
              // A recovery can replay a part that already showed.
              if (part.shown) continue;
              if (type.endsWith(".delta")) {
                part.text += stringField(data, "delta") ?? "";
                continue;
              }
              // An ended frame, or the replay of a part that can still
              // stream, holds the whole part as far as it went. A shorter
              // copy is a frame older than the deltas.
              const whole = stringField(data, "text") ?? "";
              if (whole.length >= part.text.length) part.text = whole;
              if (!type.endsWith(".ended")) continue;
              const started = reasoningStarted.get(key);
              showPart(
                part,
                reasoning && started !== undefined && created !== undefined
                  ? Math.max(0, created - started)
                  : undefined,
              );
              continue;
            }
            if (type === "session.reasoning.started") {
              const ordinal = numberField(data, "ordinal") ?? 0;
              if (created !== undefined)
                reasoningStarted.set(`${message}:${ordinal}`, created);
              continue;
            }
            // The safety plugin refused a call of this session: its refused
            // card goes before the call's result. The frame only proves the
            // refusal; the card's tool is the call's own.
            if (type === OPENCODE_DENIAL_FRAME) {
              const id = stringField(data, "id");
              const denied = stringField(data, "messageID");
              if (id && denied)
                refusals.set(
                  `${denied}:${id}`,
                  stringField(data, "reason") ?? "",
                );
              continue;
            }
            if (type.startsWith("session.tool.")) {
              const id = stringField(data, "id");
              if (!id) continue;
              const key = `${message}:${id}`;
              let tool = tools.get(key);
              if (!tool) {
                tool = {
                  callId: key,
                  name: stringField(data, "name") ?? "unknown",
                  input: {},
                  callEmitted: false,
                  terminal: false,
                };
                tools.set(key, tool);
              }
              if (type === "session.tool.input.started") {
                tool.name = stringField(data, "name") ?? tool.name;
                continue;
              }
              if (type === "session.tool.called") {
                tool.input = asRecord(data.input);
                tool.calledAt ??= created;
                const subagent = stringField(tool.input, "sessionID");
                if (tool.name === "subagent" && subagent) {
                  // A call that names a stopped child reopens it.
                  this.stoppedSubagents.reopen(subagent);
                  this.childParents.set(subagent, sessionId);
                  this.adoptSubagent(subagent);
                }
                if (!tool.callEmitted && !tool.terminal) {
                  tool.callEmitted = true;
                  runningTools.add(key);
                  sink(toolCall(tool));
                }
                continue;
              }
              if (type === "session.tool.progress") {
                // The subagent tool names its child session before the
                // child runs, new or reopened.
                const child = stringField(asRecord(data.metadata), "sessionID");
                if (tool.name === "subagent" && child)
                  this.childRuns(
                    child,
                    stringField(tool.input, "description") ?? "",
                    sessionId,
                  );
                tool.shellId =
                  stringField(asRecord(data.metadata), "shellID") ??
                  tool.shellId;
                continue;
              }
              if (
                type !== "session.tool.success" &&
                type !== "session.tool.failed"
              )
                continue;
              runningTools.delete(key);
              // A background command's tool succeeds while its shell runs.
              if (type === "session.tool.success" && tool.shellId) {
                this.keptShells.add(tool.shellId);
                // Its end wakes the agent's session.
                if (asRecord(data.metadata).status === "running")
                  this.addBackground(`command:${tool.shellId}`, {
                    id: `command:${tool.shellId}`,
                    kind: "command",
                    label: stringField(tool.input, "command") ?? "",
                  });
              }
              if (tool.terminal) continue;
              tool.terminal = true;
              if (!tool.callEmitted) {
                tool.callEmitted = true;
                sink(toolCall(tool));
              }
              const success = type === "session.tool.success";
              const refusal = refusals.get(key);
              refusals.delete(key);
              if (!success && refusal !== undefined)
                sink(
                  safetyDenialEvent({
                    toolUseId: tool.callId,
                    toolName: tool.name,
                    reason: refusal,
                  }),
                );
              // T3: a shell command that exits non-zero is a success frame
              // with its exit code.
              const exit = numberField(asRecord(data.metadata), "exit");
              sink({
                kind: "tool_result",
                toolUseId: tool.callId,
                content: success
                  ? toolText(data.content)
                  : (stringField(asRecord(data.error), "message") ?? ""),
                ...(tool.calledAt !== undefined && created !== undefined
                  ? { durationMs: Math.max(0, created - tool.calledAt) }
                  : {}),
                ...(!success || (exit !== null && exit !== 0)
                  ? { isError: true }
                  : {}),
              });
              continue;
            }
            if (type === "permission.replied") {
              // OpenCode closed a request: by a member answer, which took it
              // out of the map, or by another reject of its session.
              const request = stringField(data, "requestID");
              if (request && this.pendingPermissions.delete(request)) {
                sink({ kind: "approval_withdrawn", approvalId: request });
                armProgress();
              }
              continue;
            }
            if (type === "permission.asked") {
              const id = stringField(data, "id");
              if (!id) {
                sink({
                  kind: "system_text",
                  text: OPENCODE_PERMISSION_ID_WARNING,
                });
                settle({
                  kind: "turn_completed",
                  status: "failed",
                  error: OPENCODE_PERMISSION_ID_WARNING,
                });
                return;
              }
              if (seenPermissions.has(id)) continue;
              seenPermissions.add(id);
              const envelope: OpenCodePermissionEnvelope = {
                id,
                sessionId: frameSessionId,
                action: data.action,
                resources: data.resources,
                metadata: data.metadata,
              };
              // After the turn settles, no member can answer a request and
              // no one reads what its tool does, so it is refused unseen.
              const refuseLate = (): void =>
                void this.replyPermission(frameSessionId, id, "reject").catch(
                  () => undefined,
                );
              if (signal.aborted) {
                refuseLate();
                continue;
              }
              // The call of an ask of this session's own tool: a policy
              // refusal of it is its refused card, as the plugin's is. A
              // subagent's calls have no cards, so its refusal stays a line.
              const source = asRecord(data.source);
              const sourceMessage = stringField(source, "messageID");
              const sourceCall = stringField(source, "id");
              const callKey =
                own && source.type === "tool" && sourceMessage && sourceCall
                  ? `${sourceMessage}:${sourceCall}`
                  : null;
              const handled = await handleOpenCodePermission(envelope, {
                cwd: this.cwd,
                autoApprove: !!this.agent,
                warningState: safetyWarningState,
                reply: (reply, message) =>
                  this.replyPermission(frameSessionId, id, reply, message),
                evaluate: this.safetyCheck,
                sink,
                ...(callKey
                  ? {
                      onRefusal: (reason: string) =>
                        refusals.set(callKey, reason),
                    }
                  : {}),
              });
              if (handled === "answered") continue;
              if (signal.aborted) {
                refuseLate();
                continue;
              }
              const permissionName = this.askMember(
                id,
                frameSessionId,
                data,
                sink,
              );
              this.deadlineScheduler.clearTimeout(progressTimer);
              permissionNames.set(id, safeJournalName(permissionName));
              continue;
            }
            if (type === "form.created") {
              const form = asRecord(data.form);
              const id = stringField(form, "id");
              if (!id || asRecord(form.metadata).kind !== "question") continue;
              this.openForms.set(id, frameSessionId);
              this.deadlineScheduler.clearTimeout(progressTimer);
              sink({
                kind: "input_request",
                inputType: "question",
                requestId: id,
              });
              continue;
            }
            if (type === "form.cancelled" || type === "form.replied") {
              const id = stringField(data, "id") ?? stringField(data, "formID");
              if (id) this.openForms.delete(id);
              armProgress();
            }
          }
        }
        if (!signal.aborted && !settled) {
          this.deadlineScheduler.clearTimeout(deadline);
          await failStream(
            new Error(),
            "OpenCode event stream ended before turn completion",
          );
        }
      } catch (error) {
        if (!signal.aborted && !settled) {
          this.deadlineScheduler.clearTimeout(deadline);
          await failStream(error, "OpenCode event stream failed");
        }
      } finally {
        // The turn ended or was stopped while its drop was open.
        reportDrop("ended");
        this.deadlineScheduler.clearTimeout(deadline);
        this.deadlineScheduler.clearTimeout(progressTimer);
      }
    })();
    // The pump adds hops between a read and its handling. One event-loop turn
    // lets the loop settle what the stream already holds (an early failure)
    // before the caller submits the prompt.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  private steerAccess(): SteerAccess {
    return {
      sessionId: this.sessionId,
      pendingSteers: this.pendingSteers,
      turnSink: () => this.turnSink,
      contractShapeSink: this.contractShapeSink,
      request: (path, init) => this.request(path, init),
    };
  }

  private cancelPendingSteers(): Promise<void> {
    return cancelPendingSteers(this.steerAccess());
  }

  private providerAccess(): ProviderAccess {
    return {
      cwd: this.cwd,
      model: this.model,
      lease: this.lease,
      eventStreamDeadlineMs: this.eventStreamDeadlineMs,
      stopped: () => this.abortRequested,
      request: (path, init) => this.request(path, init),
      pause: (ms, signal) => this.pause(ms, signal),
      catalog: () => this.withinCatalogWait(this.catalog()),
    };
  }

  private classifyProviderFailure(
    error: SafeOpenCodeError,
    signal: AbortSignal,
  ): Promise<OpenCodeProviderFailure> {
    return classifyProviderFailure(this.providerAccess(), error, signal);
  }

  private signInFailure(
    error: SafeOpenCodeError,
    failure: "authentication" | "provider_not_connected",
  ): Promise<SignInFailure> {
    return signInFailure(this.providerAccess(), error, failure);
  }
}

const OPEN_PART_REPLAY_FRAMES = new Set([
  OPEN_TEXT_REPLAY,
  OPEN_REASONING_REPLAY,
]);
