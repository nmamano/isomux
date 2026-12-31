// The subagents a stop ended, and the reports they still send.
//
// A stopped subagent still reports to its parent, and the report wakes the
// parent. A woken subagent ends and reports too, so the wakes climb to the
// agent (2.6.6, evidence nested-subagent.json). The stop interrupts each
// execution that such a report starts, so none shows as a turn. A prompt to the
// agent waits until its stop's reports are in, and the turn it starts shows
// nothing of an execution that the stop cut.
import { pauseFor, type OpenCodeDeadlineScheduler } from "./catalog.ts";
import {
  asRecord,
  frameSession,
  parseSseChunk,
  stringField,
  TERMINAL_FRAMES,
} from "./records.ts";
import { untilAborted } from "./transport-helpers.ts";

// How long a stop waits for those wakes.
const OPENCODE_CANCEL_WAKE_WAIT_MS = 5_000;
// The transport names each prompt's input.
export const OPENCODE_INPUT_PREFIX = "msg_isomux-input-";
// How often a prompt asks whether the stopped subagents have ended.
const OPENCODE_STOPPED_POLL_MS = 50;

// A stop whose reports are still to come, as a prompt, the turn it starts and
// the read between turns see it.
interface FollowedStop {
  // What the stop does with the agent's session: it interrupts the executions
  // that reports start ("followed"), until its last interrupt before a prompt
  // is sent ("settled"), that prompt goes out ("prompted"), other work's end or
  // a prompt is in the inbox ("other"), or no report can come ("over").
  agent: "followed" | "settled" | "prompted" | "other" | "over";
  // The agent's last execution since the stop: one that a report started, up
  // to its end frame and after it, or none of those.
  run: "none" | "cut" | "ended";
  // The executions of the agent that reports started, by the id of their start
  // frame. Another read can see one after the stop's read ended.
  readonly cut: Set<string>;
  // The subagents it stopped, and those above them.
  readonly subagents: ReadonlySet<string>;
  // Resolves when no report of the stop can start an execution of the agent,
  // when the stop follows no more, or when `signal` aborts.
  settle: (signal: AbortSignal) => Promise<void>;
}
// By the agent's session. Not in the transport: a new transport of the same
// session can send the next prompt.
const followedStops = new Map<string, Set<FollowedStop>>();

// Before a prompt to the agent's session: a report that comes after the prompt
// would wake the agent for work that was stopped, and a stop's interrupt that
// lands after the prompt would stop it. The stops go on when `signal` aborts.
export async function settleFollowedStops(
  sessionId: string,
  signal: AbortSignal,
): Promise<void> {
  await Promise.all(
    [...(followedStops.get(sessionId) ?? [])].map((stop) =>
      stop.settle(signal),
    ),
  );
}

// The prompt goes out: no stop interrupts the agent's session after this.
export function releaseFollowedStops(sessionId: string): void {
  for (const stop of followedStops.get(sessionId) ?? [])
    if (interruptsReports(stop)) stop.agent = "prompted";
}

// The executions of the agent that a turn's stream shows before the turn's own
// input: which of them a stop cuts. Null when no stop is followed. Made before
// the stream opens, so that no stop ends unseen.
export function cutRunsOf(sessionId: string): CutRuns | null {
  const stops = followedStops.get(sessionId);
  return stops ? new CutRuns([...stops]) : null;
}

export class CutRuns {
  // The inbox items, not delivered yet, that are no stopped subagent's report.
  private readonly others = new Set<string>();
  // The execution the stream is in. Null until its first frame: the stream can
  // open in the middle of one.
  private current: "cut" | "shown" | null = null;

  constructor(private readonly stops: FollowedStop[]) {}

  // Takes the next frame of the agent's session. True: it belongs to an
  // execution that a stop cuts.
  read(type: string, frame: Record<string, unknown>): boolean {
    const data = asRecord(frame.data);
    const item = stringField(data, "inboxID") ?? "";
    if (type === "session.inbox.enqueued") {
      const child = reportingChild(data);
      if (!child || !this.stops.some((stop) => stop.subagents.has(child)))
        this.others.add(item);
    } else if (type === "session.execution.started") {
      const id = stringField(frame, "id") ?? "";
      const cut =
        this.stops.some((stop) => stop.cut.has(id)) ||
        (this.others.size === 0 && this.stops.some(awaitsReports));
      this.current = cut ? "cut" : "shown";
    } else if (type === "session.inbox.delivered") {
      // Other work's end, or the prompt, is in the execution. A stream that was
      // opened again can have missed that the prompt was queued.
      if (this.others.delete(item) || item.startsWith(OPENCODE_INPUT_PREFIX))
        this.current = "shown";
    } else
      this.current ??= this.stops.some(
        (stop) => stop.run !== "none" || awaitsReports(stop),
      )
        ? "cut"
        : "shown";
    return this.current === "cut";
  }
}

// Nothing but the stop's reports can have started an execution of the agent.
function awaitsReports(stop: FollowedStop): boolean {
  return interruptsReports(stop) || stop.agent === "prompted";
}

// No prompt went out: each execution that a report starts is interrupted, by
// the stop's read or by its last interrupt.
function interruptsReports(stop: FollowedStop): boolean {
  return stop.agent === "followed" || stop.agent === "settled";
}

// The subagent whose report an inbox item is; null for any other item.
function reportingChild(data: unknown): string | null {
  const item = asRecord(asRecord(data).item);
  const metadata = asRecord(asRecord(item.payload).metadata);
  return item.type === "synthetic" && metadata.source === "subagent"
    ? stringField(metadata, "childID")
    : null;
}

// One transport's stopped subagents.
export class StoppedSubagents {
  // With the ended ones above them: a late frame or job row of theirs does
  // not put them back on the desk's list.
  private readonly stopped = new Set<string>();
  // Its stops since the last turn began.
  private readonly recent = new Set<FollowedStop>();

  constructor(
    private readonly request: (
      path: string,
      init: RequestInit,
    ) => Promise<Response>,
    private readonly scheduler: OpenCodeDeadlineScheduler,
    // The longest wait for an interrupt's answer: a server that froze must
    // not hold the next prompt.
    private readonly interruptLimitMs: number,
  ) {}

  add(sessions: string[]): void {
    for (const session of sessions) this.stopped.add(session);
  }

  has(session: string): boolean {
    return this.stopped.has(session);
  }

  // The subagent works again: a call names it.
  reopen(session: string): void {
    this.stopped.delete(session);
  }

  // Whether an inbox item gives a stopped subagent new work, as a call of
  // another subagent does: that call shows in no frame of the agent's turn.
  // The subagent is reopened. Its job id is the same as before.
  reopenedBy(session: string, data: Record<string, unknown>): boolean {
    return asRecord(data.item).type === "user" && this.stopped.delete(session);
  }

  // The stopped subagent whose report an inbox item is; null for any other
  // item.
  reportOf(data: unknown): string | null {
    const child = reportingChild(data);
    return child && this.stopped.has(child) ? child : null;
  }

  // Whether a stop interrupts this execution of the agent's session. ownWake:
  // an item that is no stopped subagent's report came before it.
  cuts(
    sessionId: string,
    start: Record<string, unknown>,
    ownWake: boolean,
  ): boolean {
    const id = stringField(start, "id") ?? "";
    const followed = [...(followedStops.get(sessionId) ?? [])];
    return (
      [...this.recent, ...followed].some((stop) => stop.cut.has(id)) ||
      (!ownWake && followed.some(interruptsReports))
    );
  }

  forgetCuts(): void {
    this.recent.clear();
  }

  // Cancels each running subagent's job; one whose job the transport never saw
  // gets an interrupt of its session. Errors are dropped, as for the stop.
  // `parents`: the subagents above them. `jobs`: the job ids by subagent.
  async stop(
    sessionId: string,
    children: string[],
    parents: string[],
    jobs: ReadonlyMap<string, string>,
  ): Promise<void> {
    await this.follow(sessionId, children, parents);
    await Promise.all(
      children.map((child) => {
        const job = jobs.get(child);
        if (!job) return this.interrupt(child);
        return this.request(
          `/api/experimental/job/${encodeURIComponent(job)}/cancel`,
          { method: "POST" },
        ).catch(() => undefined);
      }),
    );
  }

  // Reads the stream from before the cancels and interrupts the wakes of
  // the subagents and of the agent. It ends when no report is due and the
  // agent's cut execution sent its last frames, or after
  // OPENCODE_CANCEL_WAKE_WAIT_MS.
  // Resolves once the stream is open (or could not open); the read goes on
  // alone.
  private follow(
    sessionId: string,
    children: string[],
    parents: string[],
  ): Promise<void> {
    // The subagents whose wakes the stop interrupts.
    const followed = new Set([...children, ...parents]);
    // The subagents whose report is still to come.
    const due = new Set(children);
    // The sessions a report reached: their next execution is its wake.
    const woken = new Set<string>();
    // Resolves when each interrupt sent to the agent has its answer.
    let interrupting: Promise<unknown> = Promise.resolve();
    const interruptAgent = (): void => {
      interrupting = Promise.all([interrupting, this.interrupt(sessionId)]);
    };
    const stop: FollowedStop = {
      agent: "followed",
      run: "none",
      cut: new Set(),
      subagents: new Set(followed),
      settle: async (signal) => {
        const over = AbortSignal.any([bounded.signal, signal]);
        while (
          stop.agent === "followed" &&
          (await this.anyActive(followed, over))
        )
          await pauseFor(this.scheduler, OPENCODE_STOPPED_POLL_MS, over);
        // Every report is in the agent's inbox. Its interrupt silences one that
        // started nothing yet. It can silence other work's end too, whose item
        // stays in the inbox and goes in with the prompt. The read can be
        // behind and see such an execution only now: an interrupt of its own
        // would land on the prompt.
        if (stop.agent === "followed" && !over.aborted) {
          stop.agent = "settled";
          interruptAgent();
        }
        await untilAborted(interrupting, signal).catch(() => undefined);
      },
    };
    const stops = followedStops.get(sessionId) ?? new Set<FollowedStop>();
    followedStops.set(sessionId, stops.add(stop));
    this.recent.add(stop);
    const read = (frame: Record<string, unknown>): void => {
      const { type, data } = frame;
      const session = frameSession(frame) ?? "";
      const ofAgent = session === sessionId;
      if (!ofAgent && !followed.has(session)) return;
      if (type === "session.inbox.enqueued") {
        const child = this.reportOf(data);
        if (child) {
          due.delete(child);
          if (!ofAgent || stop.agent !== "other") woken.add(session);
          return;
        }
        // A prompt, or other work's end: its execution runs.
        woken.delete(session);
        if (ofAgent) stop.agent = "other";
        else followed.delete(session);
      } else if (type === "session.execution.started") {
        const wake = woken.delete(session);
        if (!ofAgent) {
          if (!wake) return;
          void this.interrupt(session);
          due.add(session);
          return;
        }
        stop.run = wake ? "cut" : "none";
        if (!wake) return;
        const id = stringField(frame, "id");
        if (id) stop.cut.add(id);
        // Later, the last interrupt did this.
        if (stop.agent === "followed") interruptAgent();
      } else if (
        ofAgent &&
        stop.run === "cut" &&
        TERMINAL_FRAMES.has(String(type))
      )
        stop.run = "ended";
    };
    const bounded = new AbortController();
    const timer = this.scheduler.setTimeout(
      () => bounded.abort(),
      OPENCODE_CANCEL_WAKE_WAIT_MS,
    );
    const open = Promise.withResolvers<void>();
    void (async () => {
      try {
        const response = await this.request("/api/event", {
          signal: bounded.signal,
        });
        open.resolve();
        if (!response.body) return;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buffer =
            `${buffer}${decoder.decode(value, { stream: true })}`.replaceAll(
              "\r\n",
              "\n",
            );
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const frame = parseSseChunk(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            if (!frame) continue;
            read(frame);
            if (due.size === 0 && woken.size === 0 && stop.run !== "cut")
              return;
          }
        }
      } catch {
        // Bounded: the wait ends, or the server is gone.
      } finally {
        open.resolve();
        this.scheduler.clearTimeout(timer);
        bounded.abort();
        followed.clear();
        if (stop.agent !== "other") stop.agent = "over";
        // A prompt still waits for an interrupt on its way.
        await interrupting;
        stops.delete(stop);
        if (stops.size === 0 && followedStops.get(sessionId) === stops)
          followedStops.delete(sessionId);
      }
    })();
    return open.promise;
  }

  // Whether one of the subagents still runs. OpenCode lists a session until its
  // report is in its parent's inbox and the parent is listed (2.6.6). False
  // when it cannot tell, or `signal` aborts.
  private async anyActive(
    subagents: ReadonlySet<string>,
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      const response = await this.request("/api/session/active", { signal });
      const active = asRecord(asRecord(await response.json()).data);
      // The set as it is now: the stop can have let one go meanwhile.
      return (
        !signal.aborted &&
        [...subagents].some((session) => active[session] !== undefined)
      );
    } catch {
      return false;
    }
  }

  private async interrupt(session: string): Promise<void> {
    const bounded = new AbortController();
    const timer = this.scheduler.setTimeout(
      () => bounded.abort(),
      this.interruptLimitMs,
    );
    await this.request(
      `/api/session/${encodeURIComponent(session)}/interrupt`,
      { method: "POST", signal: bounded.signal },
    ).catch(() => undefined);
    this.scheduler.clearTimeout(timer);
  }
}
