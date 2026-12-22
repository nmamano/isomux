// The background work of a Codex session: the child threads that run and the
// thread's background terminals.

import { sanitizeTaskLabel } from "../task-label.ts";
import type {
  ReportedBackgroundTask,
  SubagentOrigin,
} from "../../../shared/types.ts";
import type { NormalizedEvent } from "../types.ts";
import type { ThreadBackgroundTerminalsListResponse } from "./_generated/v2/ThreadBackgroundTerminalsListResponse.ts";
import type { CodexSessionAccess } from "./transport.ts";

// While a thread has background terminals, how often the session lists them.
export const CODEX_BACKGROUND_POLL_MS = 30_000;

export class CodexBackgroundWork {
  // Background work (AgentInfo.backgroundTasks): known child threads whose
  // thread/status/changed says active, and the background terminals the
  // last successful thread/backgroundTerminals/list reported. `backgroundSent`
  // is the list last sent, so an equal list sends nothing.
  private runningChildren = new Set<string>();
  private backgroundTerminals: ReportedBackgroundTask[] = [];
  private backgroundSent = "[]";
  private backgroundListInFlight = false;
  private cancelBackgroundPoll: (() => void) | null = null;

  constructor(
    private readonly session: Pick<
      CodexSessionAccess,
      "threadId" | "closed" | "request"
    > & {
      enqueue(ev: NormalizedEvent): void;
      child(threadId: string): SubagentOrigin | undefined;
    },
    // Deterministic timer seam for tests.
    private readonly schedulePoll?: (
      delayMs: number,
      run: () => void,
    ) => () => void,
  ) {}

  // A known child thread became active, or stopped being so.
  childRunning(threadId: string, running: boolean): void {
    if (running) this.runningChildren.add(threadId);
    else this.runningChildren.delete(threadId);
    this.sendBackgroundTasks();
  }

  // The session closes: no poll runs any more.
  stop(): void {
    this.cancelBackgroundPoll?.();
    this.cancelBackgroundPoll = null;
  }

  // Sends the background work list when it differs from the last one sent.
  private sendBackgroundTasks(): void {
    const tasks: ReportedBackgroundTask[] = [];
    for (const id of this.runningChildren) {
      const origin = this.session.child(id);
      tasks.push({
        id,
        kind: "agent",
        label: sanitizeTaskLabel(origin?.description || origin?.type || id),
      });
    }
    tasks.push(...this.backgroundTerminals);
    const key = JSON.stringify(tasks);
    if (key === this.backgroundSent) return;
    this.backgroundSent = key;
    this.session.enqueue({ kind: "background_tasks", tasks });
  }

  // Lists the thread's background terminals (every page), and polls again
  // while any run. One call at a time; a failed call keeps the last list.
  async refreshBackgroundTerminals(): Promise<void> {
    if (
      this.session.closed() ||
      !this.session.threadId() ||
      this.backgroundListInFlight
    )
      return;
    this.backgroundListInFlight = true;
    let terminals: ReportedBackgroundTask[] | null = [];
    try {
      let cursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const resp: ThreadBackgroundTerminalsListResponse =
          await this.session.request<ThreadBackgroundTerminalsListResponse>(
            "thread/backgroundTerminals/list",
            {
              threadId: this.session.threadId(),
              ...(cursor ? { cursor } : {}),
            },
          );
        for (const t of resp.data ?? [])
          terminals.push({
            id: t.processId,
            kind: "command",
            label: sanitizeTaskLabel(t.command || t.processId),
          });
        cursor = resp.nextCursor ?? null;
        if (!cursor) break;
      }
    } catch {
      terminals = null;
    } finally {
      this.backgroundListInFlight = false;
    }
    if (this.session.closed()) return;
    if (terminals) {
      this.backgroundTerminals = terminals;
      this.sendBackgroundTasks();
    }
    if (this.backgroundTerminals.length > 0) this.scheduleBackgroundPoll();
  }

  private scheduleBackgroundPoll(): void {
    this.cancelBackgroundPoll?.();
    const schedule =
      this.schedulePoll ??
      ((delayMs: number, run: () => void) => {
        const timer = setTimeout(run, delayMs);
        timer.unref?.();
        return () => clearTimeout(timer);
      });
    this.cancelBackgroundPoll = schedule(CODEX_BACKGROUND_POLL_MS, () => {
      this.cancelBackgroundPoll = null;
      void this.refreshBackgroundTerminals();
    });
  }
}
