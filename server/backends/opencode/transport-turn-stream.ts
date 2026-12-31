// The read of a turn's events, from its stream to its end: the connection,
// its clocks, and the recovery from a silence or a drop. What a frame means is
// in transport-turn-frames.ts, the turn's end in transport-turn-end.ts, the
// journal lines in transport-stream-journal.ts.
import type { NormalizedEvent, TokenUsage } from "../types.ts";
import { folderPath } from "./catalog.ts";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./failure-texts.ts";
import { asRecord, listData, parseSseChunk } from "./records.ts";
import { type CutRuns, cutRunsOf } from "./stopped-subagents.ts";
import type { OpenCodeLease } from "./supervisor.ts";
import {
  OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  OPENCODE_TURN_STALLED_FAILURE,
  OpenCodeTurnFailure,
} from "./transport-failures.ts";
import type { TurnAccess } from "./transport-open-turn.ts";
import { StreamJournal } from "./transport-stream-journal.ts";
import {
  emitTurnEnd,
  endTurn,
  type TurnEndOptions,
} from "./transport-turn-end.ts";
import { TurnFrames } from "./transport-turn-frames.ts";
import type {
  EventSink,
  OpenCodeDropFailure,
  OpenedEventStream,
  TurnInput,
} from "./transport-types.ts";
import {
  armFromMessages,
  finishedAfterInput,
  outcomeFrame,
  sseFrames,
  turnReplayFrames,
} from "./turn-replay.ts";

// The pauses before a turn moves from a dropped stream to a new one, one per
// drop: a turn that loses more streams than this fails.
const OPENCODE_STREAM_DROP_PAUSES_MS = [1_000, 3_000];

// Heartbeats keep a stream alive while the turn's session makes no progress,
// for example after a sequence collision (upstream #53146) stops its writes.
// After this long without a frame of the turn's sessions, and while no
// request of the turn waits for the member, the turn asks the server whether
// the session still runs.
export const OPENCODE_TURN_PROGRESS_CHECK_MS = 60_000;

// The turn a stream belongs to, as its send gives it.
interface StreamTurn {
  sessionId: string;
  sink: EventSink;
  signal: AbortSignal;
  onFailure: (error: unknown, context: string) => void;
  billedSteps: Map<string, { usage?: TokenUsage; cost?: number }>;
  // The server the turn began on: a mark or a check names this one, also
  // when the lease has another by then.
  lease: OpenCodeLease;
  serverPid: number;
  input: TurnInput;
}

// Resolves once the turn's stream is open; the read goes on alone.
export async function consumeEvents(
  at: TurnAccess,
  sessionId: string,
  sink: EventSink,
  signal: AbortSignal,
  onFailure: (error: unknown, context: string) => void,
  billedSteps: Map<string, { usage?: TokenUsage; cost?: number }>,
  // A turn of OpenCode's own reads on the stream that found it.
  opened?: OpenedEventStream,
): Promise<void> {
  const lease = at.session.lease!;
  const serverPid = lease.pid;
  const cutRuns = opened ? null : cutRunsOf(sessionId);
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  if (opened) reader = opened.reader;
  else {
    const response = await at.session.withinDeadline(
      (bounded) => at.session.request("/api/event", { signal: bounded }),
      { signal, notice: sink },
    );
    if (!response.body) throw new Error("OpenCode event stream has no body.");
    reader = response.body.getReader();
  }
  // Only now: a subscription that failed leaves the last turn's state, and
  // the call after its recovery clears it.
  at.background.startTurn();
  const stream = new TurnStream(
    at,
    {
      sessionId,
      sink,
      signal,
      onFailure,
      billedSteps,
      lease,
      serverPid,
      input: at.turn.input,
    },
    reader,
    cutRuns,
    opened,
  );
  stream.start();
  // The pump adds hops between a read and its handling. One event-loop turn
  // lets the loop settle what the stream already holds (an early failure)
  // before the caller submits the prompt.
  await new Promise<void>((resolve) => setImmediate(resolve));
}

// The pump reads the body on its own, so any chunk resets the deadline,
// a heartbeat comment included, also while the loop awaits a permission
// reply. A fresh read starts a new connection: the loop drops the old one's
// partial frame. at: when the pump read the chunk.
// replay: frames Isomux built from a read, not from the stream.
// connection: the pump's end or error of that connection (a drop). An end
// without it only wakes the loop after the turn settled.
type StreamRead =
  | {
      value: Uint8Array | null;
      fresh?: true;
      replay?: true;
      at?: number;
      connection?: number;
    }
  | { error: unknown; connection: number };

class TurnStream {
  private readonly frames: TurnFrames;
  private readonly journal: StreamJournal;
  // The turn ended for this stream. Only settle() and fail() set it.
  private settled = false;
  private decoder: TextDecoder;
  private buffer: string;
  private deadline: unknown;
  private progressTimer: unknown;
  private checking = false;
  private readonly pending: StreamRead[] = [];
  private waiter: PromiseWithResolvers<StreamRead> | null = null;
  // A recovery moves the turn to a new connection. The silent one's pump
  // then stops delivering, and the loop ignores the end or error it queued
  // before, so neither fails the turn.
  private connection = 0;
  private connectionChunks = 0;
  private connectionLastChunkAt = 0;
  private drops = 0;
  private recoveries = 0;

  constructor(
    private readonly at: TurnAccess,
    private readonly turn: StreamTurn,
    private reader: ReadableStreamDefaultReader<Uint8Array>,
    cutRuns: CutRuns | null,
    opened?: OpenedEventStream,
  ) {
    this.decoder = opened?.decoder ?? new TextDecoder();
    this.buffer = opened?.buffer ?? "";
    this.frames = new TurnFrames(
      at,
      turn.sessionId,
      turn.sink,
      turn.signal,
      turn.input,
      turn.billedSteps,
      {
        settle: (event) => this.settle(event),
        end: (frame) => this.end(frame),
        armProgress: () => {
          at.turn.progressAt = Date.now();
          this.armProgress();
        },
        holdProgress: () => this.holdProgress(),
      },
      cutRuns,
    );
    this.journal = new StreamJournal(at, turn.sessionId, this.frames.progress);
  }

  start(): void {
    this.at.turn.resumeProgressCheck = () => this.armProgress();
    // The prompt answer decides the frames that came before it.
    // T9 starts here too: a prompt that OpenCode took but never delivers
    // (its insert failed) sends no frame of the turn, only heartbeats.
    this.turn.input.onId = () => {
      this.armProgress();
      this.deliver({ value: new Uint8Array(0) });
    };
    this.armDeadline();
    this.pump(this.reader);
    // A handed-over stream's frames that are already read.
    if (this.buffer) this.deliver({ value: new Uint8Array(0) });
    void this.run();
  }

  // The turn is over for this stream: it settled, or its send aborted it.
  private get over(): boolean {
    return this.settled || this.turn.signal.aborted;
  }

  private settle(event: NormalizedEvent, options: TurnEndOptions = {}): void {
    if (this.settled) return;
    this.settled = true;
    this.holdProgress();
    this.frames.showOpenParts();
    emitTurnEnd(this.at, this.turn.sink, event, options);
  }

  private fail(error: unknown, context: string): void {
    if (this.settled) return;
    this.settled = true;
    this.holdProgress();
    this.frames.showOpenParts();
    this.turn.onFailure(error, context);
  }

  private end(frame: Record<string, unknown>): Promise<true> {
    return endTurn(this.at, frame, {
      input: this.turn.input,
      frames: this.frames,
      sink: this.turn.sink,
      signal: this.turn.signal,
      settle: (event, options) => this.settle(event, options),
      fail: (error, context) => this.fail(error, context),
    });
  }

  // The loop. It waits only for the next chunk, for a frame that must be
  // waited for (TurnFrames.read), and for a recovery.
  private async run(): Promise<void> {
    const { signal } = this.turn;
    try {
      while (!signal.aborted) {
        const read = await this.nextChunk();
        if ("error" in read || read.value === null) {
          // A drop of a connection a recovery left is stale.
          if (
            read.connection !== undefined &&
            read.connection !== this.connection
          )
            continue;
          if (read.connection !== undefined) {
            this.journal.openDrop(
              {
                drop: this.drops + 1,
                chunks: this.connectionChunks,
                lastChunkAt: this.connectionLastChunkAt,
                promptConfirmed: this.turn.input.id !== null,
              },
              "error" in read ? read.error : undefined,
            );
            if (await this.recoverFromDrop()) {
              if (this.over) break;
              continue;
            }
          }
          if ("error" in read) throw read.error;
          break;
        }
        if (read.fresh) {
          this.buffer = "";
          this.decoder = new TextDecoder();
        }
        if (await this.decideEarly()) return;
        this.buffer =
          `${this.buffer}${this.decoder.decode(read.value, { stream: true })}`.replaceAll(
            "\r\n",
            "\n",
          );
        let boundary: number;
        while ((boundary = this.buffer.indexOf("\n\n")) >= 0) {
          const frame = parseSseChunk(this.buffer.slice(0, boundary));
          this.buffer = this.buffer.slice(boundary + 2);
          if (!frame) continue;
          // No await for a plain answer: it would come between two frames.
          const ended = this.frames.read(frame, read);
          if (typeof ended === "boolean" ? ended : await ended) return;
        }
      }
      if (!this.over) {
        this.clear(this.deadline);
        await this.failStream(
          new Error(),
          "OpenCode event stream ended before turn completion",
        );
      }
    } catch (error) {
      if (!this.over) {
        this.clear(this.deadline);
        await this.failStream(error, "OpenCode event stream failed");
      }
    } finally {
      // The turn ended or was stopped while its drop was open.
      this.journal.reportDrop("ended");
      this.clear(this.deadline);
      this.clear(this.progressTimer);
    }
  }

  // The frames that came before the prompt answer, decided by its id.
  private async decideEarly(): Promise<boolean> {
    const { input } = this.turn;
    if (input.id === null) return false;
    const early = input.early.splice(0);
    for (const item of early) {
      if (item.kind === "delivered") {
        if (item.id === input.id && !input.armed) {
          input.armed = true;
          input.deliveredAt = item.at;
        }
      } else if (input.armed) {
        await this.end(item.frame);
        return true;
      }
    }
    return false;
  }

  private pump(current: ReadableStreamDefaultReader<Uint8Array>): void {
    const id = ++this.connection;
    this.connectionChunks = 0;
    this.reader = current;
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await current.read();
          if (id !== this.connection) return;
          if (done) break;
          this.connectionChunks++;
          this.connectionLastChunkAt = Date.now();
          this.armDeadline();
          this.deliver({ value, at: Date.now() });
        }
        this.deliver({ value: null, connection: id });
      } catch (error) {
        if (id === this.connection) this.deliver({ error, connection: id });
      }
    })();
  }

  private deliver(read: StreamRead): void {
    const current = this.waiter;
    this.waiter = null;
    if (!current) this.pending.push(read);
    else current.resolve(read);
  }

  private nextChunk(): Promise<StreamRead> {
    this.waiter = Promise.withResolvers<StreamRead>();
    const { promise } = this.waiter;
    const read = this.pending.shift();
    if (read) this.deliver(read);
    return promise;
  }

  private clear(timer: unknown): void {
    this.at.session.deadlineScheduler.clearTimeout(timer);
  }

  private armDeadline(): void {
    this.clear(this.deadline);
    if (this.over) return;
    this.deadline = this.at.session.deadlineScheduler.setTimeout(() => {
      if (this.over) return;
      this.journal.openSilence(this.recoveries + 1);
      // A recovery that ended the turn wakes the loop, which waits on the
      // stream it cancelled.
      void this.recover("silence")
        .catch((error) => {
          this.journal.reportSilence("error");
          this.fail(error, "OpenCode event stream recovery failed");
        })
        .finally(() => {
          this.journal.reportSilence("ended");
          if (this.over) this.deliver({ value: null });
        });
    }, this.at.session.eventStreamDeadlineMs);
  }

  // T9: the progress check. It runs after the prompt went out, restarts at
  // every frame of the turn's sessions, and waits while a request of the
  // turn waits for the member: a session parked on a permission stays in
  // /api/session/active, with its parent (2026-10-25), but a member can
  // take hours to answer.
  private armProgress(): void {
    const { turn, background, session } = this.at;
    this.clear(this.progressTimer);
    if (this.over || !turn.promptSent) return;
    if (background.pendingPermissions.size > 0 || turn.forms.size > 0) return;
    this.progressTimer = session.deadlineScheduler.setTimeout(() => {
      if (this.over || this.checking) return;
      this.checking = true;
      void this.checkProgress()
        .catch(() => this.armProgress())
        .finally(() => {
          this.checking = false;
        });
    }, OPENCODE_TURN_PROGRESS_CHECK_MS);
  }

  private holdProgress(): void {
    this.clear(this.progressTimer);
  }

  private async checkProgress(): Promise<void> {
    const { session } = this.at;
    const { sessionId, signal, input } = this.turn;
    const read = (path: string): Promise<unknown> =>
      session.request(path, { signal }).then((r) => r.json());
    const [rawSession, active] = await Promise.all([
      read(`/api/session/${encodeURIComponent(sessionId)}`),
      read("/api/session/active"),
    ]);
    if (this.over) return;
    const messages = await session.readMessages(sessionId, signal);
    if (this.over) return;
    armFromMessages(input, messages);
    const finished = finishedAfterInput(
      asRecord(asRecord(rawSession).data),
      messages,
      input,
    );
    if (finished) {
      this.deliver({
        value: sseFrames([
          ...turnReplayFrames(sessionId, messages, input.id),
          outcomeFrame(sessionId, finished),
        ]),
        fresh: true,
        replay: true,
      });
      return;
    }
    if (asRecord(asRecord(active).data)[sessionId] !== undefined) {
      this.at.turn.progressAt = Date.now();
      this.armProgress();
      return;
    }
    this.fail(
      new OpenCodeTurnFailure(OPENCODE_TURN_STALLED_FAILURE, {
        cause: new Error(),
      }),
      "",
    );
    this.deliver({ value: null });
  }

  // The server did not answer: it is marked, and the supervisor replaces it.
  private unresponsive(): void {
    this.journal.reportSilence("marked");
    this.turn.lease.markUnresponsive(
      this.turn.serverPid,
      this.at.turn.promptSent,
    );
    this.fail(
      new OpenCodeTurnFailure(OPENCODE_SERVER_UNRESPONSIVE_FAILURE, {
        cause: new Error(),
      }),
      "",
    );
  }

  // The server answers, so only this turn fails. The turn's end stops its
  // session (send).
  private failAlone(): void {
    if (this.over) return;
    this.journal.reportSilence("failed_alone");
    this.journal.dropFailure("resubscribe_failed");
    this.journal.reportDrop("failed");
    this.fail(
      new OpenCodeTurnFailure(OPENCODE_EVENT_STREAM_LOST_FAILURE, {
        cause: new Error(),
      }),
      "",
    );
  }

  // A missed deadline is evidence about this stream, not about the shared
  // server, which other agents' turns use. Only a server that does not
  // answer is marked. Otherwise the turn moves to a new stream and catches
  // up on what the silent one missed, or fails alone. T2: /api/event
  // replays nothing, so the catch-up comes from the session's state.
  // A "drop" (the stream reset or ended) never marks the server: a server
  // that refuses health or answers it with an error gives false, and one
  // too busy to answer it in time (silent) still gets the new stream, or
  // the turn fails alone. A drop is not a silence: it has its own bound.
  private async recover(mode: "silence" | "drop"): Promise<boolean> {
    const { session, background } = this.at;
    const { sessionId, signal, input, lease } = this.turn;
    // The first stream may be recovered even when it got nothing after its
    // connect frame. A later one must have delivered a heartbeat or a
    // frame, so a folder whose streams connect and go silent does not loop.
    const recoverable =
      mode === "drop" || this.recoveries++ === 0 || this.connectionChunks > 1;
    this.connection++;
    void this.reader.cancel().catch(() => undefined);
    const probe = await session.probeServer(lease);
    this.journal.probed(probe);
    if (this.over) return true;
    // A drop on a server too busy to answer health (silent) goes on.
    if (mode === "drop" && (probe === "refused" || probe === "unhealthy")) {
      this.journal.dropFailure("server_unhealthy");
      return false;
    }
    if (probe === "refused" || probe === "unhealthy") {
      this.unresponsive();
      return true;
    }
    if (!recoverable) {
      this.failAlone();
      return true;
    }
    // One bound for the requests below. The new stream subscribes first, so
    // nothing after the reads is lost.
    const bounded = new AbortController();
    signal.addEventListener("abort", () => bounded.abort(), { once: true });
    let expired = false;
    const timer = session.deadlineScheduler.setTimeout(() => {
      expired = true;
      bounded.abort();
    }, session.eventStreamDeadlineMs);
    const read = (path: string): Promise<unknown> =>
      session.request(path, { signal: bounded.signal }).then((r) => r.json());
    let next: Response;
    let rawSession: unknown;
    let requests: unknown[] = [];
    let messages: unknown[] = [];
    let promptSent = false;
    try {
      next = await session.request("/api/event", { signal: bounded.signal });
      // OpenCode registers the listener before it answers, so a prompt
      // sent after this point is seen on the new stream.
      promptSent = this.at.turn.promptSent;
      const [state, own, folder, items] = await Promise.all([
        read(`/api/session/${encodeURIComponent(sessionId)}`),
        read(`/api/session/${encodeURIComponent(sessionId)}/permission`),
        // A subagent's requests are in its own session's list only; the
        // folder's list holds every open request, each with its session.
        read(folderPath("/api/permission/request", session.cwd)),
        promptSent
          ? session.readMessages(sessionId, bounded.signal)
          : Promise.resolve([]),
      ]);
      rawSession = state;
      messages = items;
      requests = [...listData(own), ...listData(folder)];
      await background.adoptSubagents(requests, read);
    } catch {
      if (this.over) return true;
      // A server that answered health is kept: its folder may be stuck
      // while other folders' turns run on it.
      if (mode === "silence" && expired && probe === "silent")
        this.unresponsive();
      else this.failAlone();
      return true;
    } finally {
      this.clear(timer);
    }
    if (this.over || !next.body) {
      void next.body?.cancel().catch(() => undefined);
      this.failAlone();
      return true;
    }
    if (promptSent) armFromMessages(input, messages);
    const missed = promptSent
      ? turnReplayFrames(sessionId, messages, input.id)
      : [];
    const finished = promptSent
      ? finishedAfterInput(asRecord(asRecord(rawSession).data), messages, input)
      : null;
    if (finished) {
      // The session went idle while its stream was silent. The loop settles
      // the turn from what it missed and the outcome.
      void next.body.cancel().catch(() => undefined);
      this.journal.reportSilence("completed");
      this.journal.reportDrop("completed");
      this.deliver({
        value: sseFrames([...missed, outcomeFrame(sessionId, finished)]),
        fresh: true,
        replay: true,
      });
      return true;
    }
    // A request asked while the stream was silent. The loop drops other
    // sessions' requests and the ones it already handled.
    const asked = requests.map((data) => ({
      type: "permission.asked",
      data,
    }));
    this.journal.reportSilence("recovered");
    this.journal.reportDrop("recovered");
    this.deliver({
      value: sseFrames([...missed, ...asked]),
      fresh: true,
      replay: true,
    });
    this.pump(next.body.getReader());
    this.armDeadline();
    return true;
  }

  // A stream that reset or ended before the turn settled is evidence about
  // the connection, not the turn: after a pause, the turn moves to a new
  // stream as after a silence. Only a turn OpenCode confirmed (its id) on a
  // stream that delivered something; a stopped server fails at once, so
  // the turn is retried on its replacement. False: the turn fails, and the
  // drop's line names the reason.
  private async recoverFromDrop(): Promise<boolean> {
    const { signal } = this.turn;
    const refuse = (reason: OpenCodeDropFailure): false => {
      this.journal.dropFailure(reason);
      return false;
    };
    if (this.turn.input.id === null) return refuse("prompt_unconfirmed");
    if (this.connectionChunks === 0) return refuse("nothing_received");
    if (this.drops >= OPENCODE_STREAM_DROP_PAUSES_MS.length)
      return refuse("drop_limit");
    if (this.over) return false;
    // No stream is open, so nothing re-arms the deadline until recover().
    this.clear(this.deadline);
    if (await this.serverGone()) return false;
    await this.at.session.pause(
      OPENCODE_STREAM_DROP_PAUSES_MS[this.drops++],
      signal,
    );
    if (this.over) return false;
    if (await this.serverGone()) return false;
    if (this.over) return false;
    return this.recover("drop");
  }

  private serverGone(): Promise<boolean> {
    return this.at.session.serverGone(this.turn.lease, this.turn.serverPid);
  }

  // A stream that ended or failed with the turn open. A drop of the turn's
  // stream on a server that runs fails in member words; the error line keeps
  // its cause. Any other failure keeps its own words.
  private async failStream(error: unknown, context: string): Promise<void> {
    const stopped = await this.serverGone();
    if (this.over) return;
    const failure = stopped
      ? new OpenCodeTurnFailure(OPENCODE_SERVER_STOPPED_FAILURE, {
          cause: error,
        })
      : error;
    if (!this.journal.dropOpen) {
      this.fail(failure, context);
      return;
    }
    if (stopped) {
      this.journal.reportDrop("server_stopped");
      this.fail(failure, context);
      return;
    }
    this.journal.reportDrop("failed");
    this.fail(
      new OpenCodeTurnFailure(OPENCODE_EVENT_STREAM_LOST_FAILURE, {
        cause: error,
      }),
      "",
    );
  }
}
