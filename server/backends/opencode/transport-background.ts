import type { ApprovalDecision } from "../types.ts";
import type { OpenCodeLease } from "./supervisor.ts";
import type { OpenCodeEvaluate } from "./safety-adapter.ts";
import type { ReportedBackgroundTask } from "../../../shared/types.ts";
import { folderPath } from "./catalog.ts";
import {
  asRecord,
  frameSession,
  listData,
  numberField,
  parseSseChunk,
  stringField,
} from "./records.ts";
import { StoppedSubagents } from "./stopped-subagents.ts";
import { safeJournalName } from "./transport-failures.ts";
import { handleOpenCodePermission } from "./transport-permissions.ts";
import type { OpenTurn } from "./transport-open-turn.ts";
import type { OpenCodeSession } from "./transport-session.ts";
import type {
  EngineTurnInput,
  EventSink,
  OpenCodeTransportOptions,
  OpenedEventStream,
  ShellSweepScope,
} from "./transport-types.ts";

// Between turns, how long the stream stays open after the last background
// work ended with no execution of the agent's session yet: the wake comes
// right after the work's end (task be6635ff).
export const OPENCODE_WAKE_WAIT_MS = 30_000;
// A stream between turns that ends is opened again after this pause, at
// most OPENCODE_WATCH_RETRIES times in a row.
const OPENCODE_WATCH_RETRY_MS = 1_000;
const OPENCODE_WATCH_RETRIES = 3;

// The background work of an agent's session: the subagents, the shells, the
// permission requests, and the stream between turns.
export class OpenCodeBackground {
  // What the last turn's "environment" step sent, for its subagents.
  turnEnvironment: Record<string, string> | null = null;
  readonly safetyCheck: OpenCodeEvaluate | undefined;
  // Open permission requests: request id -> OpenCode session id. OpenCode
  // runs the tool calls of one step in parallel, and each can ask at once.
  pendingPermissions = new Map<string, string>();
  // The open turn's subagent sessions, nested ones included, and the ones of
  // earlier turns that still run in the background.
  subagentSessions = new Set<string>();
  // The adapter's sink, for what OpenCode does between turns.
  sessionSink: EventSink | null = null;
  // The background work of the agent's session and its subagents, as the
  // desk lists it: agent:<child session>, command:<shell id>, job:<job id>.
  // Since 2.4.4 every subagent runs in the background, and the end of any of
  // this work wakes the agent's session (task be6635ff).
  private background = new Map<string, ReportedBackgroundTask>();
  // A subagent's running job, by child session: a stop cancels the job. A
  // subagent that a report woke runs with no job.
  private childJobs = new Map<string, string>();
  // A subagent's parent session: 2.6.6 lets a subagent start its own, and
  // the end of one wakes its parent (task d4f350f0).
  childParents = new Map<string, string>();
  // A subagent's label by its entry's key, for when it runs again.
  private childLabels = new Map<string, string>();
  // Subagents on the list because the end of one of theirs wakes them, until
  // they start: the wait that takes one off when it does not.
  childWakes = new Map<string, unknown>();
  // Entries whose label is the fallback: no title or description yet.
  private fallbackLabels = new Set<string>();
  readonly stoppedSubagents: StoppedSubagents;
  // A turn ended while subagents run on: its lease turn and its authority
  // binding stay until the last one ends, as on 2.2.7, where the child ran
  // inside the turn (releaseChildHold).
  childHold = false;
  private reportedBackground = "[]";
  // When background work last ended: its wake can still come.
  backgroundEndedAt = 0;
  // The stream read between turns (watchBackground).
  private watcher: AbortController | null = null;
  // A turn of OpenCode's own, from the start of the execution Isomux did not
  // send to its end.
  engineTurnRun: Promise<void> | null = null;
  // The shells the open turn's tools moved to the background, or that ended
  // with their tool. A stop does not remove them.
  keptShells = new Set<string>();

  constructor(
    options: OpenCodeTransportOptions,
    private readonly session: OpenCodeSession,
    private readonly turn: OpenTurn,
    // Starts the turn of an execution that Isomux did not send.
    private readonly startEngineTurn: (
      sessionId: string,
      opened: OpenedEventStream,
      input: EngineTurnInput,
    ) => void,
  ) {
    this.stoppedSubagents = new StoppedSubagents(
      (path, init) => this.session.request(path, init),
      this.session.deadlineScheduler,
      this.session.eventStreamDeadlineMs,
    );
    this.safetyCheck = options.safetyCheck;
  }

  async approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    const sessionId = this.pendingPermissions.get(approvalId);
    if (!sessionId || !this.ownsSession(sessionId)) return;
    // C2: Isomux never sends "always", which 2.1.4 saves for the whole
    // project (gate P2). OpenCode agents offer Allow once and Deny only, so
    // no session rule list changes.
    if (decision.kind !== "allow_once" && decision.kind !== "deny") {
      throw new Error("OpenCode supports Allow once and Deny.");
    }
    // Out of the map while the reply is in flight, so an abort cannot answer
    // it a second time.
    this.pendingPermissions.delete(approvalId);
    this.turn.resumeProgressCheck?.();
    try {
      await this.replyPermission(
        sessionId,
        approvalId,
        decision.kind === "allow_once" ? "once" : "reject",
        decision.kind === "deny" ? decision.reason : undefined,
      );
    } catch (err) {
      // Another reject of the session closed the request first: 2.1.4
      // answers 404, and the request is gone (2026-10-25).
      if (asRecord(err).statusCode === 404) return;
      // OpenCode did not take the answer, so the request is still open,
      // unless its turn ended meanwhile.
      if (this.turn.active && this.ownsSession(sessionId))
        this.pendingPermissions.set(approvalId, sessionId);
      throw err;
    }
    // Only after OpenCode took the reject: it closes every open request of
    // the session, so none of the others can be answered after it.
    if (decision.kind === "deny") this.forgetPermissions(sessionId);
  }

  // A turn's stream is open: what the last turn left is cleared.
  startTurn(): void {
    // A subagent of an earlier turn that runs on in the background stays the
    // agent's, and so does one that its end will wake.
    const kept = new Set(
      this.liveChildren().flatMap((child) => [child, ...this.parentsOf(child)]),
    );
    for (const session of this.subagentSessions)
      if (!kept.has(session)) this.subagentSessions.delete(session);
    this.keptShells.clear();
    this.stoppedSubagents.forgetCuts();
  }

  // Read when the turn stops, before the next turn clears its state.
  shellSweepScope(): ShellSweepScope {
    return {
      sessions: new Set([
        ...(this.session.sessionId ? [this.session.sessionId] : []),
        ...this.subagentSessions,
      ]),
      kept: new Set(this.keptShells),
      since: this.turn.promptSentAt,
    };
  }

  // OpenCode 2.1.4 can end a stopped turn and leave its shell command
  // running: a stop that lands after the spawn, before the shell tool sets
  // up its cancel, ends the tool and not the process (task 1c6c1b25). So a
  // stop removes the turn's running shells, and keeps the ones its tools
  // moved to the background and those of other sessions or earlier turns.
  // OpenCode adds a shell to the list once its spawn returns; a spawn still
  // pending at the end of the busy period can add it after this read, and
  // no 2.1.4 signal orders the two. Errors are dropped, as for the stop.
  async sweepLeakedShells(scope: ShellSweepScope): Promise<void> {
    const bounded = new AbortController();
    const timer = this.session.deadlineScheduler.setTimeout(
      () => bounded.abort(),
      this.session.eventStreamDeadlineMs,
    );
    try {
      const rows = listData(
        await this.session
          .request(folderPath("/api/shell", this.session.cwd), {
            signal: bounded.signal,
          })
          .then((response) => response.json()),
      ).map(asRecord);
      const leaked = rows.flatMap((row) => {
        const id = stringField(row, "id");
        const session = stringField(asRecord(row.metadata), "sessionID");
        const started = numberField(asRecord(row.time), "started");
        return id &&
          row.status === "running" &&
          session &&
          scope.sessions.has(session) &&
          started !== null &&
          started >= scope.since &&
          !scope.kept.has(id)
          ? [id]
          : [];
      });
      await Promise.all(
        leaked.map((id) =>
          this.session
            .request(
              folderPath(
                `/api/shell/${encodeURIComponent(id)}`,
                this.session.cwd,
              ),
              { method: "DELETE", signal: bounded.signal },
            )
            .catch(() => undefined),
        ),
      );
    } catch {
      // The stop stands without the sweep. A server that stopped took its
      // shells with it.
    } finally {
      this.session.deadlineScheduler.clearTimeout(timer);
    }
  }

  // A subagent session of the agent's that runs in the background.
  liveChild(sessionId: string): boolean {
    return (
      sessionId !== this.session.sessionId &&
      this.background.has(`agent:${sessionId}`)
    );
  }

  liveChildren(): string[] {
    return [...this.background.keys()].flatMap((key) => childOf(key) ?? []);
  }

  // Background shells stay (task 1c6c1b25); their end shows as a turn of
  // OpenCode's own.
  async stopChildren(children: string[]): Promise<void> {
    if (children.length === 0 || !this.session.sessionId) return;
    const parents = children.flatMap((child) => this.parentsOf(child));
    await this.stoppedSubagents.stop(
      this.session.sessionId,
      children,
      parents,
      this.childJobs,
    );
  }

  // The live subagents, off the desk's list: a stop ends them, and no wake
  // is waited for.
  takeLiveChildren(): string[] {
    const children = this.liveChildren();
    this.stoppedSubagents.add(
      children.flatMap((child) => [child, ...this.parentsOf(child)]),
    );
    for (const child of children) this.dropBackground(`agent:${child}`);
    this.reportBackground();
    this.releaseChildHold();
    return children;
  }

  // The subagents between a subagent and the agent's session, nearest first.
  parentsOf(child: string): string[] {
    const parents: string[] = [];
    let parent = this.childParents.get(child);
    while (
      parent &&
      parent !== this.session.sessionId &&
      !parents.includes(parent)
    ) {
      parents.push(parent);
      parent = this.childParents.get(parent);
    }
    return parents;
  }

  // The last subagent ended after its turn: the turn's lease turn and
  // authority binding end now.
  private releaseChildHold(): void {
    if (
      !this.childHold ||
      this.turn.active ||
      this.engineTurnRun ||
      this.liveChildren().length > 0
    )
      return;
    this.childHold = false;
    this.session.authorityBinding?.deactivate();
    this.session.lease?.endTurn();
  }

  addBackground(key: string, task: ReportedBackgroundTask): void {
    if (this.stoppedSubagents.has(childOf(key) ?? "")) return;
    const known = this.background.get(key);
    if (!task.label) task = { ...task, label: this.childLabels.get(key) ?? "" };
    // A label read later replaces only the fallback of an entry that had
    // none.
    if (known && (!this.fallbackLabels.has(key) || task.label === "")) return;
    if (task.label) this.fallbackLabels.delete(key);
    else this.fallbackLabels.add(key);
    if (task.kind === "agent" && task.label)
      this.childLabels.set(key, task.label);
    this.background.set(key, {
      ...task,
      label: task.label || (task.kind === "agent" ? "subagent" : task.kind),
    });
    this.reportBackground();
  }

  // The work ended by itself: its end wakes the session that started it.
  private endBackground(key: string): void {
    if (!this.dropBackground(key)) return;
    this.backgroundEndedAt = Date.now();
    this.expectParentWake(childOf(key));
    this.reportBackground();
    this.releaseChildHold();
  }

  private dropBackground(key: string): boolean {
    this.fallbackLabels.delete(key);
    this.clearChildWake(childOf(key));
    return this.background.delete(key);
  }

  // A subagent of a subagent ended: the parent runs again at once, so it
  // takes the ended one's place on the list. The desk and the hold
  // (releaseChildHold) see no gap.
  private expectParentWake(child: string | null): void {
    const parent = child && this.parentsOf(child)[0];
    if (!parent || this.background.has(`agent:${parent}`)) return;
    this.childRuns(parent);
    if (!this.background.has(`agent:${parent}`)) return;
    this.childWakes.set(
      parent,
      this.session.deadlineScheduler.setTimeout(() => {
        this.childWakes.delete(parent);
        this.endBackground(`agent:${parent}`);
      }, OPENCODE_WAKE_WAIT_MS),
    );
  }

  clearChildWake(child: string | null): void {
    if (!child) return;
    this.session.deadlineScheduler.clearTimeout(this.childWakes.get(child));
    this.childWakes.delete(child);
  }

  // The desk's list of background work, sent when it changes.
  private reportBackground(): void {
    const tasks = [...this.background].map(([id, task]) => ({ ...task, id }));
    const reported = JSON.stringify(tasks);
    if (reported === this.reportedBackground) return;
    this.reportedBackground = reported;
    this.sessionSink?.({ kind: "background_tasks", tasks });
  }

  // A subagent session that runs: an adopted one, or one that runs again.
  childRuns(sessionId: string, label = "", parent?: string): void {
    if (parent) this.childParents.set(sessionId, parent);
    if (this.stoppedSubagents.has(sessionId)) return;
    this.adoptSubagent(sessionId);
    this.addBackground(`agent:${sessionId}`, {
      id: sessionId,
      kind: "agent",
      label,
    });
  }

  // What a frame says about the background work, in a turn and between
  // turns: a job's start or end (experimental.job.updated, owner =
  // sessionID), a subagent's run and its end, and the synthetic item that
  // reports an end to the agent's session.
  trackBackground(type: string, data: Record<string, unknown>): void {
    if (type === "experimental.job.updated") {
      const info = asRecord(data.info);
      const owner = stringField(info, "sessionID");
      if (!owner || !this.ownsSession(owner)) return;
      const entry = this.jobEntry(info);
      if (!entry) return;
      if (info.status !== "running") {
        const child = stringField(info, "childSessionID");
        if (child && this.childJobs.get(child) === info.id)
          this.childJobs.delete(child);
        this.endBackground(entry.key);
      } else this.addBackground(entry.key, entry.task);
      return;
    }
    const session = stringField(data, "sessionID");
    if (!session) return;
    if (session !== this.session.sessionId) {
      if (
        type === "session.inbox.enqueued" &&
        this.stoppedSubagents.reopenedBy(session, data)
      )
        this.childRuns(session);
      if (!this.subagentSessions.has(session)) return;
      if (type === "session.execution.started") {
        this.clearChildWake(session);
        this.childRuns(session);
      } else if (TERMINAL_FRAMES.has(type))
        this.endBackground(`agent:${session}`);
      return;
    }
    if (type !== "session.inbox.enqueued") return;
    const item = asRecord(data.item);
    if (item.type !== "synthetic") return;
    const metadata = asRecord(asRecord(item.payload).metadata);
    const shell = stringField(metadata, "shellID");
    if (metadata.source === "shell" && shell)
      this.endBackground(`command:${shell}`);
    const child = stringField(metadata, "childID");
    if (metadata.source === "subagent" && child)
      this.endBackground(`agent:${child}`);
  }

  // A job of GET /api/experimental/job or experimental.job.updated as an
  // entry of the desk's list; a subagent's child is adopted.
  private jobEntry(
    info: Record<string, unknown>,
  ): { key: string; task: ReportedBackgroundTask } | null {
    const id = stringField(info, "id");
    if (!id) return null;
    const title = stringField(info, "title") ?? "";
    if (info.kind === "subagent") {
      const child = stringField(info, "childSessionID");
      if (!child) return null;
      const owner = stringField(info, "sessionID");
      if (owner && owner !== child) {
        this.childParents.set(child, owner);
        // A listed job can name a parent whose own frames were lost.
        if (owner !== this.session.sessionId) this.adoptSubagent(owner);
      }
      if (info.status === "running" && !this.stoppedSubagents.has(child)) {
        this.childJobs.set(child, id);
        this.adoptSubagent(child);
      }
      const key = `agent:${child}`;
      return {
        key,
        task: {
          id: key,
          kind: "agent",
          label: stringField(info, "description") ?? title,
        },
      };
    }
    const shell = info.kind === "shell" ? stringField(info, "shellID") : null;
    const key = shell ? `command:${shell}` : `job:${id}`;
    return {
      key,
      task: {
        id: key,
        kind: info.kind === "codemode" ? "workflow" : "command",
        label: stringField(info, "command") ?? title,
      },
    };
  }

  // A stream between turns opened: frames sent while none was open are
  // lost, so the list follows the running jobs of the agent's session and
  // its descendants, and the known subagents that run with no job. A list
  // that cannot be read leaves the list as it is.
  private async resyncJobs(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const read = (path: string): Promise<unknown> =>
      this.session
        .request(path, { signal })
        .then((response) => response.json());
    let rows: Record<string, unknown>[];
    let active: Record<string, unknown>;
    try {
      const [jobs, sessions] = await Promise.all([
        read(
          `/api/experimental/job?sessionID=${encodeURIComponent(sessionId)}&descendants=true&status=running`,
        ),
        read("/api/session/active"),
      ]);
      rows = listData(jobs).map(asRecord);
      active = asRecord(asRecord(sessions).data);
    } catch {
      return;
    }
    if (signal.aborted) return;
    const listed = new Map<string, ReportedBackgroundTask>();
    for (const row of rows) {
      if (row.status !== "running") continue;
      const entry = this.jobEntry(row);
      if (entry) listed.set(entry.key, entry.task);
    }
    for (const child of [...this.childJobs.keys()])
      if (!listed.has(`agent:${child}`)) this.childJobs.delete(child);
    for (const child of [...this.subagentSessions])
      if (active[child] !== undefined && !listed.has(`agent:${child}`)) {
        const id = `agent:${child}`;
        listed.set(id, { id, kind: "agent", label: "" });
      }
    // Added first: an ended subagent whose parent works wakes nothing more.
    for (const [key, task] of listed) {
      this.clearChildWake(childOf(key));
      this.addBackground(key, task);
    }
    // A subagent that is about to wake is in neither list yet.
    for (const key of [...this.background.keys()])
      if (!listed.has(key) && !this.childWakes.has(childOf(key) ?? ""))
        this.endBackground(key);
  }

  // Between turns, while background work runs or its wake can still come,
  // the stream stays open: a subagent's request reaches the member, the
  // work's end updates the desk, and an execution of the agent's session
  // that Isomux did not send becomes a turn of OpenCode's own (task
  // be6635ff).
  watchBackground(): void {
    if (
      this.watcher ||
      this.session.closed ||
      this.turn.active ||
      this.engineTurnRun ||
      !this.session.sessionId ||
      !this.session.lease ||
      !this.sessionSink ||
      !this.backgroundWatched()
    )
      return;
    const controller = new AbortController();
    this.watcher = controller;
    void this.runWatcher(this.session.sessionId, this.session.lease, controller)
      .catch(() => undefined)
      .finally(() => {
        if (this.watcher === controller) this.watcher = null;
      });
  }

  private backgroundWatched(): boolean {
    return (
      this.background.size > 0 ||
      Date.now() - this.backgroundEndedAt < OPENCODE_WAKE_WAIT_MS
    );
  }

  stopWatcher(): void {
    const watcher = this.watcher;
    this.watcher = null;
    watcher?.abort();
  }

  private async runWatcher(
    sessionId: string,
    lease: OpenCodeLease,
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    const warningState = { shown: false };
    // The synthetic item of the wake that comes next: the turn's input.
    let wakeInput: string | null = null;
    // An item since the last execution is no report of a stopped subagent.
    let ownWake = false;
    // Ends the read once nothing runs and the wake did not come in time.
    let waitTimer: unknown;
    const armWait = (): void => {
      this.session.deadlineScheduler.clearTimeout(waitTimer);
      if (signal.aborted || this.background.size > 0) return;
      waitTimer = this.session.deadlineScheduler.setTimeout(
        () => {
          if (!this.backgroundWatched()) controller.abort();
          else armWait();
        },
        Math.max(
          0,
          this.backgroundEndedAt + OPENCODE_WAKE_WAIT_MS - Date.now(),
        ),
      );
    };
    let failures = 0;
    try {
      while (!signal.aborted && !this.session.closed) {
        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        try {
          const response = await this.session.request("/api/event", { signal });
          if (!response.body) throw new Error("No event stream body.");
          reader = response.body.getReader();
        } catch {
          reader = null;
        }
        if (reader) {
          failures = 0;
          await this.resyncJobs(sessionId, signal);
          armWait();
          const decoder = new TextDecoder();
          let buffer = "";
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done || signal.aborted) break;
              buffer =
                `${buffer}${decoder.decode(value, { stream: true })}`.replaceAll(
                  "\r\n",
                  "\n",
                );
              let boundary: number;
              while ((boundary = buffer.indexOf("\n\n")) >= 0) {
                const frame = parseSseChunk(buffer.slice(0, boundary));
                buffer = buffer.slice(boundary + 2);
                if (!frame || signal.aborted) continue;
                const type = typeof frame.type === "string" ? frame.type : "";
                const data = asRecord(frame.data);
                const session = frameSession(frame);
                if (
                  session === sessionId &&
                  type === "session.inbox.enqueued"
                ) {
                  wakeInput = stringField(data, "inboxID") ?? wakeInput;
                  if (!this.stoppedSubagents.reportOf(data)) ownWake = true;
                }
                if (
                  session === sessionId &&
                  type === "session.execution.started" &&
                  !this.stoppedSubagents.cuts(sessionId, frame, ownWake)
                ) {
                  // The turn takes the stream over where this read stopped.
                  if (this.watcher === controller) this.watcher = null;
                  this.session.deadlineScheduler.clearTimeout(waitTimer);
                  this.startEngineTurn(
                    sessionId,
                    { reader, decoder, buffer, stop: controller },
                    {
                      id: wakeInput,
                      at: numberField(frame, "created") ?? undefined,
                    },
                  );
                  return;
                }
                await this.watchedFrame(
                  type,
                  data,
                  session,
                  frame,
                  warningState,
                );
                armWait();
              }
            }
          } catch {
            // The stream failed: opened again below.
          }
          void reader.cancel().catch(() => undefined);
        }
        if (signal.aborted || this.session.closed) return;
        // The server is gone, and its background work with it.
        if (
          lease.serverStopped(lease.pid) ||
          ++failures > OPENCODE_WATCH_RETRIES
        ) {
          this.background.clear();
          this.fallbackLabels.clear();
          this.reportBackground();
          this.releaseChildHold();
          return;
        }
        await this.session
          .pause(OPENCODE_WATCH_RETRY_MS, signal)
          .catch(() => undefined);
      }
    } finally {
      this.session.deadlineScheduler.clearTimeout(waitTimer);
    }
  }

  // One frame between turns, other than the wake's start.
  private async watchedFrame(
    type: string,
    data: Record<string, unknown>,
    session: string | null,
    frame: Record<string, unknown>,
    warningState: { shown: boolean },
  ): Promise<void> {
    const sink = this.sessionSink;
    if (!sink) return;
    if (type === "session.created") {
      const parentId = stringField(data, "parentID");
      if (session && parentId && this.ownsSession(parentId))
        this.childRuns(session, stringField(data, "title") ?? "", parentId);
      return;
    }
    this.trackBackground(type, data);
    if (!session || session === this.session.sessionId) return;
    if (!this.subagentSessions.has(session)) return;
    if (type === "permission.replied") {
      const request = stringField(data, "requestID");
      if (request && this.pendingPermissions.delete(request))
        sink({ kind: "approval_withdrawn", approvalId: request });
      return;
    }
    if (type !== "permission.asked") return;
    const id = stringField(data, "id");
    if (!id || this.pendingPermissions.has(id)) return;
    this.session.contractShapeSink?.(`sse:${safeJournalName(frame.type)}`);
    const handled = await handleOpenCodePermission(
      {
        id,
        sessionId: session,
        action: data.action,
        resources: data.resources,
        metadata: data.metadata,
      },
      {
        cwd: this.session.cwd,
        autoApprove: !!this.session.agent,
        warningState,
        reply: (reply, message) =>
          this.replyPermission(session, id, reply, message),
        evaluate: this.safetyCheck,
        sink,
      },
    );
    if (handled === "answered") return;
    this.askMember(id, session, data, sink);
  }

  // A request only the member can answer: its card.
  askMember(
    id: string,
    sessionId: string,
    data: Record<string, unknown>,
    sink: EventSink,
  ): string {
    const permissionName =
      typeof data.action === "string" ? data.action : "unknown tool";
    const displayPatterns = Array.isArray(data.resources)
      ? data.resources.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    this.pendingPermissions.set(id, sessionId);
    sink({
      kind: "approval_request",
      approvalId: id,
      toolName: permissionName,
      input: displayPatterns.length ? { patterns: displayPatterns } : {},
      title: `OpenCode wants to use ${permissionName}`,
    });
    return permissionName;
  }

  // The turn's subagent sessions among the sessions of open requests: their
  // session.created frames were lost in a silence. A child names its parent;
  // the walk stops at a session the turn owns, at a root, or after 8 levels.
  async adoptSubagents(
    requests: unknown[],
    read: (path: string) => Promise<unknown>,
  ): Promise<void> {
    const parents = new Map<string, string | null>();
    for (const request of requests) {
      const start = stringField(asRecord(request), "sessionID");
      if (!start || this.ownsSession(start)) continue;
      const chain: string[] = [];
      let current: string | null = start;
      for (let level = 0; current && level < 8; level++) {
        if (this.ownsSession(current)) {
          for (const session of chain) {
            const parent = parents.get(session);
            if (parent) this.childParents.set(session, parent);
            this.adoptSubagent(session);
          }
          break;
        }
        chain.push(current);
        if (!parents.has(current)) {
          const session = asRecord(
            asRecord(await read(`/api/session/${encodeURIComponent(current)}`))
              .data,
          );
          parents.set(current, stringField(session, "parentID"));
        }
        current = parents.get(current) ?? null;
      }
    }
  }

  async replyPermission(
    sessionId: string,
    id: string,
    reply: "once" | "reject",
    message?: string,
  ): Promise<void> {
    const sent = this.session.request(
      `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(id)}/reply`,
      {
        method: "POST",
        body: JSON.stringify({
          decision: reply,
          ...(message ? { message } : {}),
        }),
      },
    );
    // A reject without a message of the turn's own session ends its busy
    // period (T3), once OpenCode took it. A 404 means another reject closed
    // the request, and that reject counts.
    if (
      reply === "reject" &&
      !message &&
      sessionId === this.session.sessionId
    ) {
      const turn = this.turn.input;
      turn.rejecting.push(
        sent.then(
          () => {
            turn.rejected = true;
          },
          () => undefined,
        ),
      );
    }
    await sent;
  }

  // A subagent's session of the open turn. A child does not inherit its
  // parent's environment (probe, 2026-10-25), so it gets the turn's. A child
  // shell command that runs before this PUT lands, or after it failed, runs
  // with the server's environment.
  adoptSubagent(sessionId: string): void {
    if (this.subagentSessions.has(sessionId)) return;
    this.subagentSessions.add(sessionId);
    // Kept, not asked again: a wait here would give the child's first shell
    // commands the server's environment.
    if (!this.turnEnvironment) return;
    void this.session
      .request(`/api/session/${encodeURIComponent(sessionId)}/environment`, {
        method: "PUT",
        body: JSON.stringify({ variables: this.turnEnvironment }),
      })
      .catch(() => undefined);
  }

  // The agent's session or one of the open turn's subagent sessions.
  ownsSession(sessionId: string): boolean {
    return (
      sessionId === this.session.sessionId ||
      this.subagentSessions.has(sessionId)
    );
  }

  // One reject per session is enough: OpenCode rejects the other open
  // requests of that session with it.
  // keepLive: the requests of subagents that run on in the background stay.
  async rejectPendingPermission(keepLive = false): Promise<void> {
    const firstByOwner = new Map<string, string>();
    for (const [id, owner] of this.pendingPermissions)
      if (
        this.ownsSession(owner) &&
        !(keepLive && this.liveChild(owner)) &&
        !firstByOwner.has(owner)
      )
        firstByOwner.set(owner, id);
    await Promise.all(
      [...firstByOwner].map(([owner, id]) => {
        this.forgetPermissions(owner);
        return this.replyPermission(owner, id, "reject").catch(() => undefined);
      }),
    );
  }

  private forgetPermissions(sessionId: string): void {
    for (const [id, owner] of this.pendingPermissions) {
      if (owner !== sessionId) continue;
      this.pendingPermissions.delete(id);
      this.turn.sink?.({ kind: "approval_withdrawn", approvalId: id });
    }
  }
}

// The subagent an entry of the background list is; null for other work.
function childOf(key: string): string | null {
  return key.startsWith("agent:") ? key.slice("agent:".length) : null;
}

export const TERMINAL_FRAMES = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);
