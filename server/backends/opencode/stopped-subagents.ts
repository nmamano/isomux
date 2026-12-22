// The subagents a stop ended, and the reports they still send.
//
// A stopped subagent still reports to its parent, and the report wakes the
// parent. A woken subagent ends and reports too, so the wakes climb to the
// agent (2.6.6, evidence nested-subagent.json). The stop interrupts each
// execution that such a report starts, so none shows as a turn.
import type { OpenCodeDeadlineScheduler } from "./catalog.ts";
import {
  asRecord,
  frameSession,
  parseSseChunk,
  stringField,
} from "./records.ts";

// How long a stop waits for those wakes.
const OPENCODE_CANCEL_WAKE_WAIT_MS = 5_000;

// A stop whose reports are still to come, as a prompt and the read between
// turns see it.
interface FollowedStop {
  // The stop still interrupts the agent's session.
  followsAgent: () => boolean;
  // Ends that, once an interrupt on its way is answered.
  releaseAgent: () => Promise<void>;
}
// By the agent's session. Not in the transport: a new transport of the same
// session can send the next prompt.
const followedStops = new Map<string, Set<FollowedStop>>();

// Before a prompt to the agent's session: a stop's interrupt that lands after
// the prompt would stop it.
export async function releaseFollowedStops(sessionId: string): Promise<void> {
  await Promise.all(
    [...(followedStops.get(sessionId) ?? [])].map((stop) =>
      stop.releaseAgent(),
    ),
  );
}

// One transport's stopped subagents.
export class StoppedSubagents {
  // With the ended ones above them: a late frame or job row of theirs does
  // not put them back on the desk's list.
  private readonly stopped = new Set<string>();
  // The agent's executions a stop interrupted, by the id of their start
  // frame: the read between turns can see one after the stop's read ended.
  private readonly cut = new Set<string>();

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
    const item = asRecord(asRecord(data).item);
    const metadata = asRecord(asRecord(item.payload).metadata);
    const child = stringField(metadata, "childID");
    return item.type === "synthetic" &&
      metadata.source === "subagent" &&
      child &&
      this.stopped.has(child)
      ? child
      : null;
  }

  // Whether a stop interrupts this execution of the agent's session. ownWake:
  // an item that is no stopped subagent's report came before it.
  cuts(
    sessionId: string,
    start: Record<string, unknown>,
    ownWake: boolean,
  ): boolean {
    if (this.cut.delete(stringField(start, "id") ?? "")) return true;
    return (
      !ownWake &&
      [...(followedStops.get(sessionId) ?? [])].some((stop) =>
        stop.followsAgent(),
      )
    );
  }

  forgetCuts(): void {
    this.cut.clear();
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
  // the subagents and of the agent. It ends when no report is due, or after
  // OPENCODE_CANCEL_WAKE_WAIT_MS.
  // Resolves once the stream is open (or could not open); the read goes on
  // alone.
  private follow(
    sessionId: string,
    children: string[],
    parents: string[],
  ): Promise<void> {
    // The sessions whose wakes the stop interrupts.
    const followed = new Set([sessionId, ...children, ...parents]);
    // The subagents whose report is still to come.
    const due = new Set(children);
    // The sessions a report reached: their next execution is its wake.
    const woken = new Set<string>();
    let interrupting: Promise<void> = Promise.resolve();
    const release = (session: string): void => {
      followed.delete(session);
      woken.delete(session);
    };
    const stop: FollowedStop = {
      followsAgent: () => followed.has(sessionId),
      releaseAgent: async () => {
        release(sessionId);
        await interrupting;
      },
    };
    const stops = followedStops.get(sessionId) ?? new Set<FollowedStop>();
    followedStops.set(sessionId, stops.add(stop));
    const read = (frame: Record<string, unknown>): void => {
      const { type, data } = frame;
      const session = frameSession(frame) ?? "";
      if (!followed.has(session)) return;
      if (type === "session.inbox.enqueued") {
        const child = this.reportOf(data);
        // A prompt, or other work's end: its execution runs.
        if (!child) return release(session);
        due.delete(child);
        woken.add(session);
      } else if (
        type === "session.execution.started" &&
        woken.delete(session)
      ) {
        const sent = this.interrupt(session);
        if (session === sessionId) {
          interrupting = sent;
          const id = stringField(frame, "id");
          if (id) this.cut.add(id);
        } else due.add(session);
      }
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
            if (due.size === 0 && woken.size === 0) return;
          }
        }
      } catch {
        // Bounded: the wait ends, or the server is gone.
      } finally {
        open.resolve();
        this.scheduler.clearTimeout(timer);
        bounded.abort();
        followed.clear();
        // A prompt still waits for an interrupt on its way.
        await interrupting;
        stops.delete(stop);
        if (stops.size === 0 && followedStops.get(sessionId) === stops)
          followedStops.delete(sessionId);
      }
    })();
    return open.promise;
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
