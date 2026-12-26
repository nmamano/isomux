// The journal lines of a turn's stream: one per silence and one per drop.
import type { TurnAccess } from "./transport-open-turn.ts";
import { allowTransportError, safeJournalName } from "./transport-failures.ts";
import type { TrackedTool } from "./transport-permissions.ts";
import type {
  OpenCodeDropFailure,
  OpenCodeDropOutcome,
  OpenCodeServerProbe,
  OpenCodeSilenceOutcome,
  OpenCodeStreamDrop,
  OpenCodeStreamFrame,
  OpenCodeStreamSilence,
} from "./transport-types.ts";

// What the frames say the turn waits on, for the lines.
export interface TurnProgress {
  openSteps: Set<string>;
  runningTools: Map<string, TrackedTool>;
  permissionNames: Map<string, string>;
  retryAttempt?: number;
  lastEvent?: OpenCodeStreamFrame;
  lastTurnEvent?: OpenCodeStreamFrame;
}

export class StreamJournal {
  // One journal line per silence: what the turn waited on at the deadline,
  // the health probe, and how the recovery ended. It is written before the
  // recovery's effects, so it comes before a failure's own line.
  private silence: {
    report: Omit<OpenCodeStreamSilence, "probe" | "outcome">;
    probe?: OpenCodeServerProbe;
  } | null = null;
  // One journal line per drop, written where its end is known: before the
  // failure's own line, as the silence line is.
  private drop: {
    report: Omit<OpenCodeStreamDrop, "outcome" | "reason">;
    reason?: OpenCodeDropFailure;
  } | null = null;

  constructor(
    private readonly at: TurnAccess,
    private readonly sessionId: string,
    private readonly progress: TurnProgress,
  ) {}

  // silence: 1 for the turn's first.
  openSilence(silence: number): void {
    this.silence = {
      report: {
        ...this.turnState(),
        silence,
        deadlineAt: new Date().toISOString(),
      },
    };
  }

  reportSilence(outcome: OpenCodeSilenceOutcome): void {
    const current = this.silence;
    this.silence = null;
    if (!current) return;
    try {
      this.at.streamSilenceSink?.({
        ...current.report,
        ...(current.probe ? { probe: current.probe } : {}),
        outcome,
      });
    } catch {
      console.error("OpenCode stream silence sink failed.");
    }
  }

  // error: the reset's; without one the stream ended.
  openDrop(
    from: {
      drop: number;
      chunks: number;
      lastChunkAt: number;
      promptConfirmed: boolean;
    },
    error?: unknown,
  ): void {
    const safe = error === undefined ? null : allowTransportError(error);
    this.drop = {
      report: {
        ...this.turnState(),
        drop: from.drop,
        droppedAt: new Date().toISOString(),
        how: safe ? "reset" : "ended",
        ...(safe?.name ? { errorName: safe.name } : {}),
        ...(safe?.code ? { errorCode: safe.code } : {}),
        chunks: from.chunks,
        ...(from.chunks > 0
          ? { sinceLastChunkMs: Date.now() - from.lastChunkAt }
          : {}),
        promptConfirmed: from.promptConfirmed,
      },
    };
  }

  get dropOpen(): boolean {
    return this.drop !== null;
  }

  // Why the open drop fails the turn, if it does.
  dropFailure(reason: OpenCodeDropFailure): void {
    if (this.drop) this.drop.reason = reason;
  }

  reportDrop(outcome: OpenCodeDropOutcome): void {
    const current = this.drop;
    this.drop = null;
    if (!current) return;
    try {
      this.at.streamDropSink?.({
        ...current.report,
        outcome,
        ...(outcome === "failed" && current.reason
          ? { reason: current.reason }
          : {}),
      });
    } catch {
      console.error("OpenCode stream drop sink failed.");
    }
  }

  probed(probe: OpenCodeServerProbe): void {
    if (this.silence) this.silence.probe = probe;
    if (this.drop) this.drop.report.probe = probe;
  }

  // What the turn waits on now: the fields the silence and drop lines share.
  private turnState() {
    const { at, progress } = this;
    const { promptSent } = at.turn;
    const { retryAttempt, lastEvent, lastTurnEvent } = progress;
    const permissions = [...at.background.pendingPermissions.keys()].map(
      (id) => progress.permissionNames.get(id) ?? "unknown",
    );
    const running = [...progress.runningTools.values()].map((tool) =>
      safeJournalName(tool.name),
    );
    const waitingOn: OpenCodeStreamSilence["waitingOn"] = !promptSent
      ? "prompt_not_sent"
      : permissions.length > 0
        ? "permission"
        : running.length > 0
          ? "tool"
          : lastTurnEvent?.type === "session.retry.scheduled"
            ? "retry"
            : progress.openSteps.size > 0
              ? "model"
              : "none";
    const { openCodeLog } = at.session.errorContext();
    const subagents = at.background.subagentSessions.size;
    return {
      ...(at.session.agentId ? { agentId: at.session.agentId } : {}),
      sessionId: this.sessionId,
      ...(lastEvent ? { lastEvent } : {}),
      ...(lastTurnEvent ? { lastTurnEvent } : {}),
      ...(promptSent
        ? { promptSentAt: new Date(at.turn.promptSentAt).toISOString() }
        : {}),
      waitingOn,
      ...(running.length > 0 ? { tools: running } : {}),
      ...(permissions.length > 0 ? { permissions } : {}),
      ...(waitingOn === "retry" && retryAttempt !== undefined
        ? { retryAttempt }
        : {}),
      ...(subagents > 0 ? { subagents } : {}),
      ...(openCodeLog ? { openCodeLog } : {}),
    };
  }
}
