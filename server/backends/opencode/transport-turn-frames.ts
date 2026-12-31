// The frames of a turn's stream, read one at a time into the turn's events:
// the parts, the steps, the tools, and the requests to the member.
import type { NormalizedEvent, TokenUsage } from "../types.ts";
import { safetyDenialEvent } from "../safety-denial.ts";
import { openCodeRetryMessage } from "./errors.ts";
import {
  asRecord,
  frameSession,
  numberField,
  stringField,
  TERMINAL_FRAMES,
} from "./records.ts";
import type { OpenCodePermissionEnvelope } from "./safety-adapter.ts";
import { OPENCODE_DENIAL_FRAME } from "./safety-plugin-tool.ts";
import { allowTokens, stepModelCall } from "./step-tokens.ts";
import type { CutRuns } from "./stopped-subagents.ts";
import {
  OPENCODE_COMPACTION_FAILED_NOTICE,
  OPENCODE_PERMISSION_ID_WARNING,
  safeJournalName,
  splitModel,
} from "./transport-failures.ts";
import { toolText } from "./transport-helpers.ts";
import type { TurnAccess } from "./transport-open-turn.ts";
import {
  handleOpenCodePermission,
  toolCall,
  type TrackedTool,
} from "./transport-permissions.ts";
import type { TurnProgress } from "./transport-stream-journal.ts";
import type { EventSink, TurnInput } from "./transport-types.ts";
import { OPEN_REASONING_REPLAY, OPEN_TEXT_REPLAY } from "./turn-replay.ts";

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

const OPEN_PART_REPLAY_FRAMES = new Set([
  OPEN_TEXT_REPLAY,
  OPEN_REASONING_REPLAY,
]);

// What a chat shows of an execution. One that a stop cut shows none of it; its
// tokens and its open requests still count.
const SHOWN_EVENTS = new Set<NormalizedEvent["kind"]>([
  "assistant_text",
  "thinking",
  "tool_call",
  "tool_result",
  "permission_denied",
  "system_text",
]);

// What a frame does to the turn's stream.
interface StreamControl {
  settle: (event: NormalizedEvent) => void;
  // A terminal frame that ends the turn.
  end: (frame: Record<string, unknown>) => Promise<true>;
  armProgress: () => void;
  // No progress check while the member has a request to answer.
  holdProgress: () => void;
}

interface TurnPart {
  reasoning: boolean;
  text: string;
  shown: boolean;
}

// The fields every handler of a frame reads.
interface TurnFrame {
  type: string;
  data: Record<string, unknown>;
  // The assistant message the frame belongs to, or "".
  message: string;
  created: number | undefined;
}

export class TurnFrames {
  // What a silence report names: the turn's open steps, its running
  // tools, its permission names and its last frames.
  readonly progress: TurnProgress = {
    openSteps: new Set(),
    runningTools: new Map(),
    permissionNames: new Map(),
  };
  readonly tools = new Map<string, TrackedTool>();
  lastStepError: unknown;
  // Text and reasoning by (kind, message, ordinal), tools by (message, id)
  // (T6). Each event is a chat entry, and OpenCode 2 sends a delta every
  // few tokens: a part shows once, whole, when it ends (task 3cb130ad).
  private readonly parts = new Map<string, TurnPart>();
  private readonly reasoningStarted = new Map<string, number>();
  // The safety plugin's refusals of this turn's calls (task fcfffe51):
  // the reason, by the call's key in `tools`.
  private readonly refusals = new Map<string, string>();
  private readonly seenPermissions = new Set<string>();
  private readonly safetyWarningState = { shown: false };
  private readonly sink: EventSink;
  // The stream is in an execution that a stop cuts.
  private cut = false;

  constructor(
    private readonly at: TurnAccess,
    private readonly sessionId: string,
    sink: EventSink,
    private readonly signal: AbortSignal,
    private readonly input: TurnInput,
    private readonly billedSteps: Map<
      string,
      { usage?: TokenUsage; cost?: number }
    >,
    private readonly stream: StreamControl,
    // Null: no stop is followed.
    private readonly cutRuns: CutRuns | null,
  ) {
    this.sink = (event) => {
      if (!this.cut || !SHOWN_EVENTS.has(event.kind)) sink(event);
    };
  }

  // True: the turn ended. A promise only for a frame that must be waited for,
  // a terminal one or a permission request: a wait after any other would come
  // between two frames of one chunk.
  // from.replay: a frame Isomux built from a read, not from the stream.
  // from.at: when the stream's chunk was read.
  read(
    frame: Record<string, unknown>,
    from: { replay?: true; at?: number },
  ): boolean | Promise<boolean> {
    const { at, sessionId, input } = this;
    const type = typeof frame.type === "string" ? frame.type : "";
    const data = asRecord(frame.data);
    const frameSessionId = frameSession(frame);
    if (!from.replay) {
      const seen = {
        type: safeJournalName(frame.type),
        at: new Date(from.at ?? Date.now()).toISOString(),
      };
      this.progress.lastEvent = seen;
      if (frameSessionId === sessionId) this.progress.lastTurnEvent = seen;
    }
    at.background.trackBackground(type, data);
    if (!frameSessionId) return false;
    // A subagent's session: OpenCode's subagent tool runs it as a
    // child session.
    if (type === "session.created") {
      const parentId = stringField(data, "parentID");
      if (parentId && at.background.ownsSession(parentId)) {
        at.turn.effect = true;
        at.background.childRuns(
          frameSessionId,
          stringField(data, "title") ?? "",
          parentId,
        );
      }
      return false;
    }
    const own = frameSessionId === sessionId;
    // A subagent waits on its requests like the agent does, and
    // nothing else answers them. Its other frames are its own.
    if (
      !own &&
      !(
        at.background.subagentSessions.has(frameSessionId) &&
        (type.startsWith("permission.") || type.startsWith("form."))
      )
    )
      return false;
    // Isomux's own replay frames are no OpenCode shape.
    if (!OPEN_PART_REPLAY_FRAMES.has(type))
      at.session.contractShapeSink?.(`sse:${safeJournalName(type)}`);
    if (own) this.readCut(type, frame);
    if (!RUN_START_FRAMES.has(type)) at.turn.effect = true;
    this.stream.armProgress();
    if (TERMINAL_FRAMES.has(type)) {
      if (input.id === null) {
        input.early.push({ kind: "terminal", frame });
        return false;
      }
      // A late end of an earlier busy period.
      if (!input.armed) return false;
      return this.stream.end(frame);
    }
    if (type === "permission.asked")
      return this.permissionAsked(data, frameSessionId, own);
    this.readPlain(
      {
        type,
        data,
        message: stringField(data, "assistantMessageID") ?? "",
        created: numberField(frame, "created") ?? undefined,
      },
      frame,
      frameSessionId,
      from.replay,
    );
    return false;
  }

  // A turn that ends in the middle of a part keeps what the model wrote.
  showOpenParts(): void {
    for (const part of this.parts.values()) this.showPart(part);
  }

  // Until the turn's own input is delivered, the stream can show an execution
  // that a stop cuts.
  private readCut(type: string, frame: Record<string, unknown>): void {
    const cut = !this.input.armed && (this.cutRuns?.read(type, frame) ?? false);
    // What it left open does not show later either.
    if (this.cut && !cut) this.showOpenParts();
    this.cut = cut;
  }

  // The frames that nothing waits for.
  private readPlain(
    plain: TurnFrame,
    frame: Record<string, unknown>,
    session: string,
    replay: true | undefined,
  ): void {
    const { type, data, message, created } = plain;
    if (type === "session.inbox.delivered") this.delivered(data, created);
    else if (type === "session.step.started") {
      if (message) this.progress.openSteps.add(message);
    } else if (type === "session.step.ended" || type === "session.step.failed")
      this.stepEnded(plain);
    else if (
      type === "session.compaction.ended" ||
      type === "session.compaction.failed"
    )
      this.compacted(plain, stringField(frame, "id"));
    else if (type === "session.retry.scheduled") this.retryScheduled(data);
    else if (
      type === "session.text.delta" ||
      type === "session.text.ended" ||
      type === "session.reasoning.delta" ||
      type === "session.reasoning.ended" ||
      (replay && OPEN_PART_REPLAY_FRAMES.has(type))
    )
      this.readPart(plain);
    else if (type === "session.reasoning.started") {
      const ordinal = numberField(data, "ordinal") ?? 0;
      if (created !== undefined)
        this.reasoningStarted.set(`${message}:${ordinal}`, created);
    } else if (type === OPENCODE_DENIAL_FRAME) {
      // The safety plugin refused a call of this session: its refused
      // card goes before the call's result. The frame only proves the
      // refusal; the card's tool is the call's own.
      const id = stringField(data, "id");
      const denied = stringField(data, "messageID");
      if (id && denied)
        this.refusals.set(`${denied}:${id}`, stringField(data, "reason") ?? "");
    } else if (type.startsWith("session.tool.")) this.readTool(plain);
    else if (type === "permission.replied") {
      // OpenCode closed a request: by a member answer, which took it
      // out of the map, or by another reject of its session.
      const request = stringField(data, "requestID");
      if (request && this.at.background.pendingPermissions.delete(request)) {
        this.sink({ kind: "approval_withdrawn", approvalId: request });
        this.stream.armProgress();
      }
    } else if (type === "form.created") {
      const form = asRecord(data.form);
      const id = stringField(form, "id");
      if (!id || asRecord(form.metadata).kind !== "question") return;
      this.at.turn.forms.set(id, session);
      this.stream.holdProgress();
      this.sink({
        kind: "input_request",
        inputType: "question",
        requestId: id,
      });
    } else if (type === "form.cancelled" || type === "form.replied") {
      const id = stringField(data, "id") ?? stringField(data, "formID");
      if (id) this.at.turn.forms.delete(id);
      this.stream.armProgress();
    }
  }

  private delivered(
    data: Record<string, unknown>,
    created: number | undefined,
  ): void {
    const { at, input } = this;
    const inbox = stringField(data, "inboxID");
    if (!inbox) return;
    // A steer this transport admitted: OpenCode promoted it into
    // the run, so the model reads it before its next request. The
    // orchestrator logs its items on this event.
    const steered = at.turn.steers.get(inbox);
    if (steered !== undefined) {
      at.turn.steers.delete(inbox);
      this.sink({ kind: "steer_delivered", steerId: steered.steerId });
      return;
    }
    if (input.id === null)
      input.early.push({ kind: "delivered", id: inbox, at: created });
    else if (inbox === input.id && !input.armed) {
      input.armed = true;
      input.deliveredAt = created;
    }
  }

  private stepEnded({ type, data, message }: TurnFrame): void {
    if (message) this.progress.openSteps.delete(message);
    if (type === "session.step.failed" && !this.cut)
      this.lastStepError = data.error;
    const tokens = allowTokens(data.tokens);
    const cost = numberField(data, "cost");
    if (message && (tokens || cost !== null))
      this.billedSteps.set(message, {
        ...(tokens ? { usage: tokens.usage } : {}),
        ...(cost !== null ? { cost } : {}),
      });
    if (type === "session.step.ended" && tokens) {
      this.at.completedStepSink?.(tokens.context);
      this.sink(stepModelCall(message, tokens.usage));
    }
  }

  private compacted({ type, data }: TurnFrame, frameId: string | null): void {
    const tokens = allowTokens(data.tokens);
    const cost = numberField(data, "cost");
    if (tokens || cost !== null)
      this.billedSteps.set(
        `compaction:${stringField(data, "inputID") ?? frameId ?? type}`,
        {
          ...(tokens ? { usage: tokens.usage } : {}),
          ...(cost !== null ? { cost } : {}),
        },
      );
    // T4: a failed compaction does not fail the turn.
    if (type === "session.compaction.failed")
      this.sink({
        kind: "system_text",
        text: OPENCODE_COMPACTION_FAILED_NOTICE,
      });
    else this.sink({ kind: "compacted" });
  }

  private retryScheduled(data: Record<string, unknown>): void {
    const attempt = numberField(data, "attempt");
    if (attempt === null || !Number.isSafeInteger(attempt) || attempt < 2)
      return;
    // Attempt 2 is the first retry.
    const retryAttempt = attempt - 1;
    this.progress.retryAttempt = retryAttempt;
    this.sink({
      kind: "system_text",
      text: openCodeRetryMessage(
        stringField(asRecord(data.error), "message") ?? undefined,
        retryAttempt,
        splitModel(this.at.session.model)[0],
      ),
    });
  }

  private readPart({ type, data, message, created }: TurnFrame): void {
    const ordinal = numberField(data, "ordinal") ?? 0;
    const reasoning =
      type.startsWith("session.reasoning.") || type === OPEN_REASONING_REPLAY;
    const key = `${message}:${ordinal}`;
    const partKey = `${reasoning ? "reasoning" : "text"}:${key}`;
    let part = this.parts.get(partKey);
    if (!part) {
      part = { reasoning, text: "", shown: false };
      this.parts.set(partKey, part);
    }
    // A recovery can replay a part that already showed.
    if (part.shown) return;
    if (type.endsWith(".delta")) {
      part.text += stringField(data, "delta") ?? "";
      return;
    }
    // An ended frame, or the replay of a part that can still
    // stream, holds the whole part as far as it went. A shorter
    // copy is a frame older than the deltas.
    const whole = stringField(data, "text") ?? "";
    if (whole.length >= part.text.length) part.text = whole;
    if (!type.endsWith(".ended")) return;
    const started = this.reasoningStarted.get(key);
    this.showPart(
      part,
      reasoning && started !== undefined && created !== undefined
        ? Math.max(0, created - started)
        : undefined,
    );
  }

  private showPart(part: TurnPart, durationMs?: number): void {
    if (part.shown) return;
    part.shown = true;
    if (!part.text) return;
    this.sink(
      part.reasoning
        ? {
            kind: "thinking",
            text: part.text,
            ...(durationMs !== undefined ? { durationMs } : {}),
          }
        : { kind: "assistant_text", text: part.text },
    );
  }

  private readTool({ type, data, message, created }: TurnFrame): void {
    const { background } = this.at;
    const id = stringField(data, "id");
    if (!id) return;
    const key = `${message}:${id}`;
    let tool = this.tools.get(key);
    if (!tool) {
      tool = {
        callId: key,
        name: stringField(data, "name") ?? "unknown",
        input: {},
        callEmitted: false,
        terminal: false,
      };
      this.tools.set(key, tool);
    }
    if (type === "session.tool.input.started") {
      tool.name = stringField(data, "name") ?? tool.name;
      return;
    }
    if (type === "session.tool.called") {
      tool.input = asRecord(data.input);
      tool.calledAt ??= created;
      const subagent = stringField(tool.input, "sessionID");
      if (tool.name === "subagent" && subagent) {
        // A call that names a stopped child reopens it.
        background.stoppedSubagents.reopen(subagent);
        background.childParents.set(subagent, this.sessionId);
        background.adoptSubagent(subagent);
      }
      if (!tool.callEmitted && !tool.terminal) {
        tool.callEmitted = true;
        this.progress.runningTools.set(key, tool);
        this.sink(toolCall(tool));
      }
      return;
    }
    if (type === "session.tool.progress") {
      // The subagent tool names its child session before the
      // child runs, new or reopened.
      const child = stringField(asRecord(data.metadata), "sessionID");
      if (tool.name === "subagent" && child)
        background.childRuns(
          child,
          stringField(tool.input, "description") ?? "",
          this.sessionId,
        );
      tool.shellId =
        stringField(asRecord(data.metadata), "shellID") ?? tool.shellId;
      return;
    }
    if (type === "session.tool.success" || type === "session.tool.failed")
      this.toolEnded(key, tool, type === "session.tool.success", data, created);
  }

  private toolEnded(
    key: string,
    tool: TrackedTool,
    success: boolean,
    data: Record<string, unknown>,
    created: number | undefined,
  ): void {
    const { background } = this.at;
    this.progress.runningTools.delete(key);
    // A background command's tool succeeds while its shell runs.
    if (success && tool.shellId) {
      background.keptShells.add(tool.shellId);
      // Its end wakes the agent's session.
      if (asRecord(data.metadata).status === "running")
        background.addBackground(`command:${tool.shellId}`, {
          id: `command:${tool.shellId}`,
          kind: "command",
          label: stringField(tool.input, "command") ?? "",
        });
    }
    if (tool.terminal) return;
    tool.terminal = true;
    if (!tool.callEmitted) {
      tool.callEmitted = true;
      this.sink(toolCall(tool));
    }
    const refusal = this.refusals.get(key);
    this.refusals.delete(key);
    if (!success && refusal !== undefined)
      this.sink(
        safetyDenialEvent({
          toolUseId: tool.callId,
          toolName: tool.name,
          reason: refusal,
        }),
      );
    // T3: a shell command that exits non-zero is a success frame
    // with its exit code.
    const exit = numberField(asRecord(data.metadata), "exit");
    this.sink({
      kind: "tool_result",
      toolUseId: tool.callId,
      content: success
        ? toolText(data.content)
        : (stringField(asRecord(data.error), "message") ?? ""),
      ...(tool.calledAt !== undefined && created !== undefined
        ? { durationMs: Math.max(0, created - tool.calledAt) }
        : {}),
      ...(!success || (exit !== null && exit !== 0) ? { isError: true } : {}),
    });
  }

  // own: a request of the agent's session, not of a subagent's.
  private permissionAsked(
    data: Record<string, unknown>,
    session: string,
    own: boolean,
  ): boolean | Promise<boolean> {
    const id = stringField(data, "id");
    if (!id) {
      this.sink({
        kind: "system_text",
        text: OPENCODE_PERMISSION_ID_WARNING,
      });
      this.stream.settle({
        kind: "turn_completed",
        status: "failed",
        error: OPENCODE_PERMISSION_ID_WARNING,
      });
      return true;
    }
    if (this.seenPermissions.has(id)) return false;
    this.seenPermissions.add(id);
    if (this.signal.aborted) {
      this.refuseLate(session, id);
      return false;
    }
    return this.answerPermission(
      {
        id,
        sessionId: session,
        action: data.action,
        resources: data.resources,
        metadata: data.metadata,
      },
      data,
      own,
    );
  }

  // After the turn settles, no member can answer a request and
  // no one reads what its tool does, so it is refused unseen.
  private refuseLate(session: string, id: string): void {
    void this.at.background
      .replyPermission(session, id, "reject")
      .catch(() => undefined);
  }

  private async answerPermission(
    envelope: OpenCodePermissionEnvelope,
    data: Record<string, unknown>,
    own: boolean,
  ): Promise<false> {
    const { at } = this;
    const { id, sessionId: session } = envelope;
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
      cwd: at.session.cwd,
      autoApprove: !!at.session.agent,
      warningState: this.safetyWarningState,
      reply: (reply, message) =>
        at.background.replyPermission(session, id, reply, message),
      evaluate: at.background.safetyCheck,
      sink: this.sink,
      ...(callKey
        ? {
            onRefusal: (reason: string) => this.refusals.set(callKey, reason),
          }
        : {}),
    });
    if (handled === "answered") return false;
    if (this.signal.aborted) {
      this.refuseLate(session, id);
      return false;
    }
    const permissionName = at.background.askMember(
      id,
      session,
      data,
      this.sink,
    );
    this.stream.holdProgress();
    this.progress.permissionNames.set(id, safeJournalName(permissionName));
    return false;
  }
}
