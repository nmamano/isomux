// The OpenCode 2 transport (task e47be82a): the /api routes and the
// /api/event frames of @opencode/cli 2.1.4, as recorded on 2026-10-25 in
// fixtures/v2 and internal-docs/opencode-gate/report-2.1.4.md. 2.2.5, 2.2.7,
// 2.4.4, 2.6.6 and the pinned 2.6.7 passed the same live tests
// (report-<version>.md there).
//
// This file sends a turn. The read of its events is in
// transport-turn-stream.ts, the agent's session in transport-session.ts, its
// background work in transport-background.ts.

import { createHash, randomUUID } from "node:crypto";
import type { ApprovalDecision, NormalizedMessage } from "../types.ts";
import type { TokenUsage } from "../types.ts";
import { OPENCODE_TURN_HANDLE_PLACEHOLDER } from "./office-proxy-shared.ts";
import { OpenCodeUnsupportedHostError } from "./runtime.ts";
import { msg } from "../../../shared/i18n/log-message.ts";
import { asRecord, listData, stringField } from "./records.ts";
import { fillAuthority, untilAborted } from "./transport-helpers.ts";
import { UNTAKEN_SEND_STUCK_MS } from "../../delivery-attempt.ts";
import { runIdOfStream } from "../../../shared/types.ts";
import type { OpenCodeTurnEntry } from "./supervisor.ts";
import {
  OPENCODE_INPUT_PREFIX,
  releaseFollowedStops,
  settleFollowedStops,
} from "./stopped-subagents.ts";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import { OpenCodeBackground } from "./transport-background.ts";
import { OpenTurn, type TurnAccess } from "./transport-open-turn.ts";
import { OpenCodeSession } from "./transport-session.ts";
import { consumeEvents } from "./transport-turn-stream.ts";
import {
  allowTransportError,
  OPENCODE_INSTRUCTIONS_TOO_LARGE_FAILURE,
  OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  OpenCodeFolderSetupFailure,
  OpenCodeTurnFailure,
  OpenCodeTurnStopped,
  openCodeFreeModels,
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
  classifyProviderFailure,
  type ProviderAccess,
  signInFailure,
  type SignInFailure,
} from "./transport-provider-failure.ts";
import {
  admitSteer,
  cancelPendingSteers,
  type SteerAccess,
} from "./transport-steers.ts";
import type {
  EngineTurnInput,
  EventSink,
  LostAttempt,
  OpenCodeContextBreakdown,
  OpenCodePromptPart,
  OpenCodeProviderFailure,
  OpenCodeSafeErrorSink,
  OpenCodeStreamDropSink,
  OpenCodeStreamSilenceSink,
  OpenCodeTransportOptions,
  OpenCodeTurnRetry,
  OpenCodeTurnRetrySink,
  OpenCodeTurnStep,
  OpenedEventStream,
  SafeOpenCodeError,
} from "./transport-types.ts";

// The instruction entry that carries the agent's system prompt. 2.1.4 puts
// it in the system message as <context key="isomux">, and a changed value
// reaches the model at the next step as an update (2026-10-25). 2.1.4 takes
// at most 256 KiB per entry and answers 413 above it; the system prompts of
// this office's OpenCode agents were 19-41 KB on 2026-10-25.
const OPENCODE_INSTRUCTIONS_KEY = "isomux";

export class OpenCodeTransport {
  private readonly session: OpenCodeSession;
  private readonly background: OpenCodeBackground;
  private readonly turn = new OpenTurn();
  private readonly toolEnvironment?: () => Promise<Record<string, string>>;
  private readonly safeErrorSink?: OpenCodeSafeErrorSink;
  private readonly streamSilenceSink?: OpenCodeStreamSilenceSink;
  private readonly streamDropSink?: OpenCodeStreamDropSink;
  private readonly turnRetrySink?: OpenCodeTurnRetrySink;
  private readonly completedStepSink?: (
    breakdown: OpenCodeContextBreakdown,
  ) => void;
  private abortController: AbortController | null = null;
  // Where the send in flight is; null when none is.
  private step: OpenCodeTurnStep | null = null;
  // The last send's wait for the shared server: since when it waits now, and
  // its earlier waits.
  private serverWaitSince: number | null = null;
  private serverWaited = 0;
  // Ends the wait of a turn that enters the server.
  private turnEntry: AbortController | null = null;
  // A failed turn's input that may still be a pending inbox row.
  private staleInput: { id: string } | null = null;

  constructor(options: OpenCodeTransportOptions) {
    this.session = new OpenCodeSession(options);
    this.background = new OpenCodeBackground(
      options,
      this.session,
      this.turn,
      (sessionId, opened, input) =>
        this.startEngineTurn(sessionId, opened, input),
    );
    this.toolEnvironment = options.toolEnvironment;
    this.safeErrorSink = options.safeErrorSink;
    this.streamSilenceSink = options.streamSilenceSink;
    this.streamDropSink = options.streamDropSink;
    this.turnRetrySink = options.turnRetrySink;
    this.completedStepSink = options.completedStepSink;
  }

  // The start of the session with no turn: a server that does not run starts.
  async start(sink: EventSink): Promise<void> {
    const { settle } = await this.session.initialize(sink);
    settle();
  }

  modelId(): string {
    return this.session.modelId();
  }

  getModelLimits(): ReturnType<OpenCodeSession["getModelLimits"]> {
    return this.session.getModelLimits();
  }

  getModelContextLimit(): Promise<number | null> {
    return this.session.getModelContextLimit();
  }

  getSessionMessages(): Promise<NormalizedMessage[]> {
    return this.session.getSessionMessages();
  }

  forkAtMessage(messageId: string | null): Promise<string> {
    return this.session.forkAtMessage(messageId);
  }

  deleteSession(): Promise<void> {
    return this.session.deleteSession();
  }

  approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    return this.background.approve(approvalId, decision);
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
          // Not for a turn that OpenCode ended or that stalled: its server
          // lives on.
          ...(event.error === OPENCODE_SERVER_STOPPED_FAILURE ||
          event.error === OPENCODE_SERVER_UNRESPONSIVE_FAILURE ||
          event.error === OPENCODE_EVENT_STREAM_LOST_FAILURE
            ? { engineDied: true as const }
            : {}),
          ...(usage ? { usage } : {}),
          ...(cost !== undefined ? { cost } : {}),
          ...(usage || cost !== undefined
            ? {
                costMode: "turn" as const,
                usageId: createHash("sha256")
                  .update(
                    JSON.stringify([
                      this.session.sessionId,
                      [...billedSteps.keys()].sort(),
                    ]),
                  )
                  .digest("hex"),
              }
            : {}),
        };
        this.turn.active = false;
        this.turn.retrying = false;
        // The input of a failed turn can still be a pending inbox row, which
        // OpenCode promotes with the next prompt: the next turn cancels it.
        const promptInput = state.promptInput();
        if (
          event.status === "failed" &&
          state.promptOut() &&
          promptInput &&
          !this.turn.input.armed
        )
          this.staleInput = { id: promptInput };
        // A request still open when the turn ends can never be answered, so
        // OpenCode gets a reject and does not wait on it. A request that
        // arrives late is refused in the same way (TurnFrames.refuseLate).
        // A request of a subagent that runs on in the background stays: its
        // card stays open, and the stream between turns reads its answer.
        const rejected = this.background.rejectPendingPermission(true);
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
          this.session.sessionId
        ) {
          const path = `/api/session/${encodeURIComponent(this.session.sessionId)}/interrupt`;
          const scope = this.background.shellSweepScope();
          const stop: Promise<void> = rejected
            .then(() => this.session.request(path, { method: "POST" }))
            .then(
              () => undefined,
              () => undefined,
            )
            // A steer this turn admitted must not outlive it; the next turn
            // waits this chain out before its prompt.
            .then(() => this.cancelPendingSteers())
            .then(() => this.background.sweepLeakedShells(scope))
            .finally(() => {
              if (this.session.sessionStop === stop)
                this.session.sessionStop = null;
            });
          this.session.sessionStop = stop;
        }
        for (const [id, owner] of this.background.pendingPermissions) {
          if (this.background.liveChild(owner)) continue;
          this.background.pendingPermissions.delete(id);
          sink({ kind: "approval_withdrawn", approvalId: id });
        }
        this.turn.forms.clear();
        this.turn.sink = null;
        this.turn.resumeProgressCheck = null;
        // A subagent that runs on keeps the turn's server and its office
        // calls (releaseChildHold).
        // A turn that ended before it began keeps a hold it found while
        // children run, and ends it when none does.
        const held = this.background.childHold;
        const hold =
          (state.turnStarted() || held) &&
          this.background.liveChildren().length > 0;
        this.background.childHold = hold;
        if (!hold) {
          this.session.authorityBinding?.deactivate();
          if (state.turnStarted() || held) this.session.lease?.endTurn();
        }
        state.controller()?.abort();
        sink(event);
        // Background work that runs on: read on until it ends and its wake
        // comes.
        this.background.watchBackground();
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
    this.background.stopWatcher();
    this.serverWaited = 0;
    if (this.background.engineTurnRun) {
      this.step = "engine_turn";
      await this.background.engineTurnRun;
      this.step = null;
    }
    this.background.stopWatcher();
    const billedSteps = new Map<
      string,
      { usage?: TokenUsage; cost?: number }
    >();
    let settled = false;
    let turnStarted = false;
    let controller: AbortController | undefined;
    // Set when this turn's prompt request starts. this.turn.promptSent can still
    // hold the previous turn's value until this turn begins.
    let promptOut = false;
    // The id the current attempt gave its prompt's input; null until its
    // prompt goes out.
    let promptInput: string | null = null;
    // What send returns: false until an attempt's prompt request starts.
    let taken: string | null | false = false;
    // The step a failure happened in, for the journal.
    let step: OpenCodeTurnStep | undefined;
    const enter = (next: OpenCodeTurnStep): void => {
      step = next;
      this.step = next;
      this.turn.progressAt = Date.now();
    };
    // 1 for the first attempt, 2 for its one retry on a new server (task
    // 824be3df). A late failure or event of a previous attempt is dropped.
    let attempt = 1;
    // The pid of the server the current attempt's turn began on.
    let attemptPid = 0;
    let settingsNoticeShown = false;
    this.turn.effect = false;
    this.background.sessionSink = sink;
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
    this.turn.sink = emit;
    const fail = (
      error: unknown,
      context: string,
      at = step,
      from = attempt,
    ): void => {
      // Late failures after settlement or intentional close are deliberately
      // silent, and so are a previous attempt's.
      if (settled || this.session.closed || from !== attempt) return;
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
          ...this.session.errorContext(failure, at),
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
    // replaces it. The turn stays open: turn.active holds, so a stop works
    // in place, and turn.promptSent drops, so a steer is refused until the new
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
        serverPid: attemptPid || (this.session.lease?.pid ?? 0),
        input: promptOut ? promptInput : null,
      };
      attempt = 2;
      this.turn.retrying = true;
      this.turn.promptSent = false;
      promptOut = false;
      promptInput = null;
      // The input the next turn cancels if this retry never gets to it. A
      // first attempt that failed before its prompt never reached the
      // cancel of an earlier turn's input, so that one is kept.
      if (lost.input !== null && !this.turn.input.armed)
        this.staleInput = { id: lost.input };
      this.turn.resumeProgressCheck = null;
      this.session.authorityBinding?.deactivate();
      if (turnStarted) this.session.lease?.endTurn();
      turnStarted = false;
      controller?.abort();
      runAttempt(2, lost).catch(() => {
        console.error("OpenCode turn retry failed.");
      });
    };
    if (this.session.systemPrompt === undefined) {
      fail(
        new Error(),
        "OpenCode cannot send a turn without an Isomux system prompt",
      );
      return taken;
    }
    if (this.session.systemPrompt.includes(OPENCODE_TURN_HANDLE_PLACEHOLDER)) {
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
      if (!this.session.authorityBinding) {
        fail(
          new Error(),
          "OpenCode cannot send office calls without an authority binding",
        );
        return taken;
      }
      turnText = fillAuthority(turnText, this.session.authorityBinding);
    }
    this.session.folderSetupNoticeShown = false;
    // One attempt: from the session to the prompt's answer. lost: the first
    // attempt, when this is its retry.
    const runAttempt = async (
      mine: number,
      lost?: LostAttempt,
    ): Promise<void> => {
      const stale = () => settled || this.session.closed || attempt !== mine;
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
        const { sessionId, settle } = await this.session.initialize(
          emitHere,
          true,
          enter,
        );
        settleAcquire = settle;
        if (stale()) return;
        enter("begin_turn");
        await this.enterServer();
        turnStarted = true;
        if (stale()) return;
        attemptPid = this.session.lease!.pid;
        // A saved setting's server replacement waits for this turn, so the
        // turn runs on the previous settings (task d4a7031e).
        if (this.session.lease!.replacementPending && !settingsNoticeShown) {
          settingsNoticeShown = true;
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodePreviousSettings"),
          });
        }
        this.session.authorityBinding?.activate(this.session.lease!.pid);
        this.turn.active = true;
        // A stop while the retry waited for the new server stays.
        if (!lost) this.turn.abortRequested = false;
        this.turn.retrying = false;
        if (this.turn.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        this.turn.promptSent = false;
        this.turn.closing = false;
        this.turn.input = {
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
              clear = await this.session.withinDeadline(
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
              ...(this.session.agentId
                ? { agentId: this.session.agentId }
                : {}),
              sessionId,
              failure: lost.kind,
              ...(lost.at ? { step: lost.at } : {}),
              serverPid: lost.serverPid,
            });
          } catch {
            console.error("OpenCode turn retry sink failed.");
          }
        }
        enter("event_stream");
        try {
          await consumeEvents(
            this.turnAccess(),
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
          enter("recovery");
          try {
            await this.session.lease!.recoverBeforePrompt();
          } catch (recoveryError) {
            throw error instanceof OpenCodeTurnFailure ? error : recoveryError;
          }
          this.session.authorityBinding?.activate(this.session.lease!.pid);
          enter("event_stream");
          await consumeEvents(
            this.turnAccess(),
            sessionId,
            emitHere,
            controller.signal,
            failInStream,
            billedSteps,
          );
        }
        if (stale()) return;
        const session = encodeURIComponent(sessionId);
        // A server can go on sending heartbeats and answer no request.
        const bounded = (path: string, init: RequestInit): Promise<Response> =>
          this.session.withinDeadline(
            (signal) => this.session.request(path, { ...init, signal }),
            { signal: controller!.signal, notice: emitHere },
          );
        // 1010dd4b: the session's shell commands run with the environment of
        // the agent's conversation, without the server's password. The store
        // is in memory, so a replaced server needs it again: every turn.
        if (this.toolEnvironment) {
          enter("environment");
          const variables = await this.session.withinDeadline(
            (bounded) => untilAborted(this.toolEnvironment!(), bounded),
            { signal: controller.signal, notice: emitHere },
          );
          this.background.turnEnvironment = variables;
          if (stale()) return;
          await bounded(`/api/session/${session}/environment`, {
            method: "PUT",
            body: JSON.stringify({ variables }),
          });
        }
        if (stale()) return;
        const folder: FolderAccess = {
          supervisor: this.session.supervisor,
          lease: this.session.lease!,
          cwd: this.session.cwd,
          limited: this.session.limited,
          eventStreamDeadlineMs: this.session.eventStreamDeadlineMs,
          stopped: () => this.turn.abortRequested,
          request: (path, init) => this.session.request(path, init),
          withinDeadline: (work, options) =>
            this.session.withinDeadline(work, options),
          pause: (ms, signal) => this.session.pause(ms, signal),
        };
        enter("mcp");
        await syncMcpServers(folder, controller.signal, emitHere);
        if (stale()) return;
        enter("config");
        await requireIsomuxConfig(folder, controller.signal, emitHere);
        if (stale()) return;
        enter("safety_plugin");
        await requireSafetyPlugin(folder, controller.signal, emitHere);
        if (stale()) return;
        if (this.session.limited) {
          enter("access");
          await requireLimitedFolder(folder, controller.signal, emitHere);
          if (stale()) return;
        }
        // After beginTurn and recovery, which can each replace the server.
        const { variant, notice } = await this.session.resolveEffort();
        if (stale()) return;
        await this.session.previousSessionStop();
        if (stale()) return;
        // A steer row a previous turn's cancel could not reach (its server was
        // replaced mid-turn) must not ride into this run: OpenCode promotes
        // pending steers before the input they were never claimed with.
        await this.session.withinDeadline(
          (signal) => untilAborted(this.cancelPendingSteers(), signal),
          { signal: controller.signal, notice: emitHere },
        );
        if (stale()) return;
        await this.session.withinDeadline(
          (signal) => this.cancelStaleInput(sessionId, signal),
          { signal: controller.signal, notice: emitHere },
        );
        if (stale()) return;
        // A stop during the waits above: no prompt is out, so none goes.
        if (this.turn.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        if (notice) emitHere({ kind: "system_text", text: notice });
        // R7: the session runs with this mode's agent and its rules. 2.1.4
        // changes an agent only through this route; PATCH ignores the field
        // (2026-10-25).
        const agent = this.session.modeAgent();
        if (this.session.sessionAgent !== agent) {
          // Rules set on the session come after the agent's own, so the
          // session takes the new agent's rules first (C1).
          enter("permissions");
          await bounded(`/api/session/${session}`, {
            method: "PATCH",
            body: JSON.stringify({
              permissions: this.session.sessionRules(agent),
            }),
          });
          if (stale()) return;
          enter("agent");
          await bounded(`/api/session/${session}/agent`, {
            method: "POST",
            body: JSON.stringify({ agent }),
          });
          this.session.sessionAgent = agent;
        }
        if (stale()) return;
        // A PUT of the same value changes nothing for the model.
        enter("instructions");
        try {
          await bounded(
            `/api/experimental/session/${session}/instructions/entries/${OPENCODE_INSTRUCTIONS_KEY}`,
            {
              method: "PUT",
              body: JSON.stringify({ value: this.session.systemPrompt }),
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
        enter("model");
        const [providerID, modelID] = splitModel(this.session.model);
        await bounded(`/api/session/${session}/model`, {
          method: "POST",
          body: JSON.stringify({
            model: { providerID, id: modelID, ...(variant ? { variant } : {}) },
          }),
        });
        if (stale()) return;
        await this.stopReportsIn(sessionId, controller.signal);
        if (stale()) return;
        if (this.turn.abortRequested) {
          emitHere({ kind: "turn_completed", status: "interrupted" });
          return;
        }
        releaseFollowedStops(sessionId);
        enter("prompt");
        // The transport names the input, so a lost prompt is found by its id
        // even when its answer never came (task 864e01b1). A retry names its
        // input anew.
        const chosen = `${OPENCODE_INPUT_PREFIX}${randomUUID()}`;
        promptInput = chosen;
        promptOut = true;
        const postPrompt = () => {
          taken = null;
          this.turn.promptSent = true;
          this.turn.promptSentAt = Date.now();
          return this.session.request(`/api/session/${session}/prompt`, {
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
          this.turn.promptSent = false;
          taken = false;
          try {
            await bounded(`/api/session/${session}/move`, {
              method: "POST",
              body: JSON.stringify({ directory: this.session.cwd }),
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
          if (this.turn.abortRequested) {
            emitHere({ kind: "turn_completed", status: "interrupted" });
            return;
          }
          emitHere({
            kind: "system_text",
            text: msg("systemEntries.openCodeSessionMoved", {
              from: gone,
              to: this.session.cwd,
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
        this.session.contractShapeSink?.("http:prompt:{data:{id:string}}");
        if (input !== chosen)
          throw new Error("OpenCode returned an invalid prompt answer.");
        this.turn.input.id = input;
        taken = input;
        // The send's receipt names the first attempt's input, which the
        // retry withdrew: the office's record takes the new id.
        if (lost?.input)
          emitHere({ kind: "input_renamed", from: lost.input, to: input });
        this.turn.input.onId?.();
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
        if (attempt === mine) this.step = null;
      }
    };
    await runAttempt(1);
    return taken;
  }

  // Waits until no report of an earlier stop can wake the agent. A stop of this
  // turn ends the wait, and so does the turn's end.
  private async stopReportsIn(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const waiting = new AbortController();
    const end = () => waiting.abort();
    this.turn.endStopWait = end;
    if (this.turn.abortRequested) end();
    await settleFollowedStops(
      sessionId,
      AbortSignal.any([waiting.signal, signal]),
    );
    if (this.turn.endStopWait === end) this.turn.endStopWait = null;
  }

  // The shared server was lost under the turn, and nothing the turn did
  // could repeat: the one case a turn is retried (task 824be3df).
  private serverLoss(error: unknown): OpenCodeTurnRetry["failure"] | null {
    if (
      this.turn.effect ||
      this.turn.abortRequested ||
      this.session.closed ||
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
    const messages = (await this.session.readMessages(sessionId, signal)).map(
      asRecord,
    );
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
      await this.session
        .request(`/api/session/${session}/inbox`, signal ? { signal } : {})
        .then((r) => r.json()),
    ).map(asRecord);
    for (const row of rows) {
      const id = stringField(row, "id");
      if (id !== input) continue;
      await this.session
        .request(`/api/session/${session}/inbox/${encodeURIComponent(id)}`, {
          method: "DELETE",
          ...(signal ? { signal } : {}),
        })
        .catch((error: unknown) => {
          if (asRecord(error).statusCode !== 404) throw error;
        });
    }
  }

  // The previous turn failed with its input maybe still pending. Best
  // effort, as the steer cancel: a row this misses runs with this prompt.
  // When the signal ended it, the retry of this turn tries again.
  private async cancelStaleInput(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const stale = this.staleInput;
    if (!stale) return;
    await this.cancelPendingInput(sessionId, stale.id, signal).catch(
      () => undefined,
    );
    signal.throwIfAborted();
    if (this.staleInput === stale) this.staleInput = null;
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
      !this.turn.active ||
      !this.turn.promptSent ||
      this.turn.abortRequested ||
      this.turn.closing ||
      !this.session.sessionId
    )
      return false;
    const inboxId = `msg_${steerId}`;
    this.turn.effect = true;
    const admitted = admitSteer(this.steerAccess(), inboxId, text);
    this.turn.steers.set(inboxId, { steerId, admitted });
    if (await admitted) return true;
    const entry = this.turn.steers.get(inboxId);
    if (entry?.admitted === admitted) this.turn.steers.delete(inboxId);
    return false;
  }

  async abort(): Promise<void> {
    // The stopped subagents leave the desk's list before anything else, so
    // the list's change reaches the agent manager before the turn's end: a
    // list that empties with no owned turn reads as work that ended on its
    // own, whose wake the next message waits for.
    const children = this.background.takeLiveChildren();
    // No prompt is out during a pre-stream wait, so OpenCode has nothing to
    // interrupt, and a request to this folder would wait on its setup too.
    if (this.session.stopPreStreamWait) {
      this.session.stopPreStreamWait();
      void this.background.stopChildren(children);
      return;
    }
    // The retry's turn has not begun, and its server may not answer.
    if (this.turn.retrying) {
      this.turn.abortRequested = true;
      return;
    }
    if (!this.session.sessionId) return;
    this.turn.abortRequested = true;
    this.turn.endStopWait?.();
    await this.background.rejectPendingPermission();
    // No resume: queued input stays parked (T5).
    await this.session
      .request(
        `/api/session/${encodeURIComponent(this.session.sessionId)}/interrupt`,
        { method: "POST" },
      )
      .catch(() => undefined);
    // The parent's interrupt leaves its subagents running, and each one's
    // end would wake it again with nobody reading.
    await this.background.stopChildren(children);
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
      return await this.session.outsideTurn(async (sessionId) => {
        const messages = (await this.session.readMessages(sessionId)).map(
          asRecord,
        );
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

  private startEngineTurn(
    sessionId: string,
    opened: OpenedEventStream,
    input: EngineTurnInput,
  ): void {
    const run: Promise<void> = this.runEngineTurn(sessionId, opened, input)
      .catch(() => {
        console.error("OpenCode turn of its own failed.");
      })
      .finally(() => {
        if (this.background.engineTurnRun === run)
          this.background.engineTurnRun = null;
        this.background.watchBackground();
      });
    this.background.engineTurnRun = run;
  }

  // An execution of the agent's session that Isomux did not send: the wake
  // of background work's end. It runs as an owned turn does after its
  // prompt, on the stream the read between turns hands over.
  private async runEngineTurn(
    sessionId: string,
    opened: OpenedEventStream,
    input: EngineTurnInput,
  ): Promise<void> {
    const sink = this.background.sessionSink!;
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
      if (settled || this.session.closed) return;
      const safeError = allowTransportError(
        error instanceof OpenCodeTurnFailure ? error.cause : error,
      );
      const failure =
        error instanceof OpenCodeTurnFailure
          ? error.message
          : `${context} (${safeError.name}${safeError.code ? `/${safeError.code}` : ""}; HTTP status: ${safeError.statusCode ?? "unavailable"}).`;
      try {
        this.safeErrorSink?.(safeError, {
          ...this.session.errorContext(failure, "event_stream"),
          ...(error instanceof OpenCodeTurnFailure && error.detail
            ? { detail: error.detail }
            : {}),
        });
      } catch {
        console.error("OpenCode error sink failed.");
      }
      emit({ kind: "turn_completed", status: "failed", error: failure });
    };
    this.turn.sink = emit;
    // The wake came: after this turn the read stays only for work that
    // still runs, or ends later.
    this.background.backgroundEndedAt = 0;
    // The desk shows the turn busy before its first part ends.
    emit({ kind: "turn_started" });
    this.turn.active = true;
    this.turn.abortRequested = false;
    this.turn.promptSent = true;
    this.turn.promptSentAt = Date.now();
    this.turn.progressAt = Date.now();
    this.turn.closing = false;
    // Never sent again: the execution runs already.
    this.turn.effect = true;
    // The silence recovery reads the turn's end from the session's idle
    // time after the execution's start.
    this.turn.input = {
      id: input.id ?? `isomux-wake-${Date.now()}`,
      armed: true,
      ...(input.at !== undefined ? { deliveredAt: input.at } : {}),
      early: [],
      rejected: false,
      rejecting: [],
    };
    this.abortController = controller;
    try {
      await this.session.lease!.beginTurn({
        ...this.serverTurn(),
        running: true,
      });
      turnStarted = true;
      if (settled) return;
      this.session.authorityBinding?.activate(this.session.lease!.pid);
      await consumeEvents(
        this.turnAccess(),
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
    return this.turn.active;
  }

  // BackendSession.sendStep.
  sendStep(): OpenCodeTurnStep | null {
    return this.step;
  }

  // BackendSession.serverWait.
  serverWait(): { waiting: boolean; waitedMs: number } {
    const since = this.serverWaitSince;
    return {
      waiting: since !== null,
      waitedMs: this.serverWaited + (since === null ? 0 : Date.now() - since),
    };
  }

  // A new turn's entry, which can wait for the server's replacement. A stop
  // or a close ends that wait: no prompt is out.
  private async enterServer(): Promise<void> {
    const entry = new AbortController();
    this.turnEntry = entry;
    let stopped = false;
    const stop = () => {
      stopped = true;
      entry.abort();
    };
    try {
      await this.session.lease!.beginTurn({
        ...this.serverTurn(),
        signal: entry.signal,
        onWait: (waiting) => {
          if (this.serverWaitSince !== null)
            this.serverWaited += Date.now() - this.serverWaitSince;
          this.serverWaitSince = waiting ? Date.now() : null;
          if (waiting) this.session.stopPreStreamWait = stop;
          else if (this.session.stopPreStreamWait === stop)
            this.session.stopPreStreamWait = null;
        },
      });
    } catch (error) {
      if (stopped) throw new OpenCodeTurnStopped();
      throw error;
    } finally {
      if (this.turnEntry === entry) this.turnEntry = null;
    }
  }

  // What the shared server knows of a turn (SharedServer.describe).
  private serverTurn(): Pick<OpenCodeTurnEntry, "owner" | "progressing"> {
    const { agentId } = this.session;
    return {
      ...(agentId
        ? {
            owner: runIdOfStream(agentId)
              ? { kind: "schedule" as const }
              : { kind: "agent" as const, id: agentId },
          }
        : {}),
      progressing: () =>
        Date.now() - this.turn.progressAt < UNTAKEN_SEND_STUCK_MS ||
        this.background.pendingPermissions.size > 0 ||
        this.turn.forms.size > 0 ||
        this.background.liveChildren().length > 0,
    };
  }

  close(): void {
    if (this.session.closed) return;
    this.session.closed = true;
    this.background.stopWatcher();
    for (const child of [...this.background.childWakes.keys()])
      this.background.clearChildWake(child);
    this.background.childHold = false;
    // release() only drops the supervisor reference count. It must keep this
    // lease's endpoint fields usable until this close-time reject and
    // interrupt chain finishes.
    if (this.turn.active) {
      const scope = this.turn.promptSent
        ? this.background.shellSweepScope()
        : null;
      // No terminal frame comes after close, so a parked steer is cancelled
      // here, or the next prompt to this session promotes it.
      void this.background
        .rejectPendingPermission()
        .then(() => this.abort())
        .then(() => this.cancelPendingSteers())
        .then(() =>
          scope ? this.background.sweepLeakedShells(scope) : undefined,
        );
    } else if (this.background.liveChildren().length > 0) {
      // Nobody reads the session after this: a subagent's end would wake
      // it unseen.
      void this.background.stopChildren(this.background.takeLiveChildren());
    }
    this.turnEntry?.abort();
    this.abortController?.abort();
    this.session.authorityBinding?.deactivate();
    this.session.authorityBinding?.unbind();
    this.session.authorityBinding = null;
    this.session.lease?.endTurn();
    this.session.lease?.release();
  }

  private turnAccess(): TurnAccess {
    return {
      session: this.session,
      background: this.background,
      turn: this.turn,
      safeErrorSink: this.safeErrorSink,
      streamSilenceSink: this.streamSilenceSink,
      streamDropSink: this.streamDropSink,
      completedStepSink: this.completedStepSink,
      cancelPendingSteers: () => this.cancelPendingSteers(),
      classifyProviderFailure: (error, signal) =>
        this.classifyProviderFailure(error, signal),
      signInFailure: (error, failure) => this.signInFailure(error, failure),
      freeModels: () =>
        this.session
          .withinCatalogWait(this.session.catalog())
          .then(openCodeFreeModels, () => []),
    };
  }

  private steerAccess(): SteerAccess {
    return {
      sessionId: this.session.sessionId,
      pendingSteers: this.turn.steers,
      turnSink: () => this.turn.sink,
      contractShapeSink: this.session.contractShapeSink,
      request: (path, init) => this.session.request(path, init),
    };
  }

  private cancelPendingSteers(): Promise<void> {
    return cancelPendingSteers(this.steerAccess());
  }

  private providerAccess(): ProviderAccess {
    return {
      cwd: this.session.cwd,
      model: this.session.model,
      lease: this.session.lease,
      eventStreamDeadlineMs: this.session.eventStreamDeadlineMs,
      stopped: () => this.turn.abortRequested,
      request: (path, init) => this.session.request(path, init),
      pause: (ms, signal) => this.session.pause(ms, signal),
      listedCatalog: () =>
        this.session.withinCatalogWait(this.session.listedCatalog()),
      currentCatalog: () =>
        this.session.withinCatalogWait(this.session.currentCatalog()),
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
