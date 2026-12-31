import { effortUnavailableNotice } from "../effort-notice.ts";
import type { NormalizedMessage } from "../types.ts";
import {
  openCodeAgentRules,
  openCodeSupervisor,
  type OpenCodeLease,
  type OpenCodeSupervisor,
} from "./supervisor.ts";
import type { OpenCodeRule } from "./stop-rules.ts";
import {
  openCodeAuthorityBroker,
  type OpenCodeAuthorityBinding,
  type OpenCodeAuthorityBroker,
} from "./authority-broker.ts";
import { openCodeLogPath } from "./profile-paths.ts";
import { OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS } from "./server-health.ts";
import { DEFAULT_EFFORT, type EffortLevel } from "../../../shared/types.ts";
import {
  currentCatalog,
  keptCatalog,
  listedCatalog,
  OPENCODE_EVENT_STREAM_DEADLINE_MS,
  pauseFor,
  realDeadlineScheduler,
  type DiscoveredOpenCodeModel,
  type OpenCodeDeadlineScheduler,
} from "./catalog.ts";
import { asRecord, stringField } from "./records.ts";
import { fillAuthority } from "./transport-helpers.ts";
import {
  notFoundIn,
  OPENCODE_EFFORT_CATALOG_UNAVAILABLE,
  OPENCODE_FOLDER_SETUP_FAILURE,
  OPENCODE_FOLDER_SETUP_NOTICE,
  OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
  OpenCodeFolderSetupFailure,
  OpenCodeTurnFailure,
  OpenCodeTurnStopped,
} from "./transport-failures.ts";
import type {
  EventSink,
  OpenCodeErrorContext,
  OpenCodeLimitedSession,
  OpenCodeServerProbe,
  OpenCodeTransportOptions,
  OpenCodeTurnStep,
} from "./transport-types.ts";

// A server that still answers health while a folder opens is setting up the
// folder, not frozen, so the turn waits up to this bound. The bound is kept
// from 1.18.35, which installed its plugin SDK into each new config folder
// first: 50-83 s, measured 2026-10-15. 2.1.4 no longer does that (gate P5),
// but at folder open it still imports the folder's .opencode/plugins and
// starts its local MCP commands, with no time limit of its own. A slow 2.1.4
// folder open was not measured.
export const OPENCODE_FOLDER_SETUP_LIMIT_MS = 3 * 60_000;

// An agent's session on the shared OpenCode server: the lease, the requests and
// their deadlines, the model list, and the calls outside a turn.
export class OpenCodeSession {
  readonly supervisor: OpenCodeSupervisor;
  readonly cwd: string;
  readonly model: string;
  private readonly effort: string;
  readonly systemPrompt: string | undefined;
  private readonly agentToken: string | undefined;
  readonly agentId: string | undefined;
  private readonly authorityBroker: OpenCodeAuthorityBroker;
  readonly agent: string | undefined;
  private readonly resumedSessionId?: string;
  readonly contractShapeSink?: (shape: string) => void;
  readonly eventStreamDeadlineMs: number;
  readonly deadlineScheduler: OpenCodeDeadlineScheduler;
  lease: OpenCodeLease | null = null;
  private prefetchedCatalog: {
    serverKey: string;
    load: Promise<DiscoveredOpenCodeModel[]>;
  } | null = null;
  sessionId: string | null = null;
  // The agent the session runs with, as far as this transport set it: the
  // create value, or the last switch. null for a resumed session, whose
  // stored agent can be another mode's (2.1.4's prompt has no agent field).
  sessionAgent: string | null = null;
  private initializing: Promise<{
    sessionId: string;
    settle: () => void;
  }> | null = null;
  stopPreStreamWait: (() => void) | null = null;
  folderSetupNoticeShown = false;
  // A failed turn's session stop that is still in flight. The next prompt
  // waits on it, so that the late interrupt does not stop the next turn.
  sessionStop: Promise<void> | null = null;
  closed = false;
  authorityBinding: OpenCodeAuthorityBinding | null = null;
  readonly limited: OpenCodeLimitedSession | undefined;
  private readonly prepare: (() => Promise<void>) | undefined;

  constructor(options: OpenCodeTransportOptions) {
    this.supervisor = options.supervisor ?? openCodeSupervisor;
    this.cwd = options.cwd;
    this.model = options.model;
    this.effort = options.effort ?? DEFAULT_EFFORT;
    this.agentToken = options.agentToken;
    this.agentId = options.agentId;
    this.authorityBroker = options.authorityBroker ?? openCodeAuthorityBroker;
    if (this.agentToken && this.agentId) {
      this.authorityBinding = this.authorityBroker.bind(
        this.agentId,
        this.agentToken,
      );
    }
    const binding = this.authorityBinding;
    this.systemPrompt =
      binding && options.systemPrompt !== undefined
        ? fillAuthority(options.systemPrompt, binding)
        : options.systemPrompt;
    this.agent = options.agent;
    this.resumedSessionId = options.sessionId;
    this.contractShapeSink = options.contractShapeSink;
    this.eventStreamDeadlineMs =
      options.eventStreamDeadlineMs ?? OPENCODE_EVENT_STREAM_DEADLINE_MS;
    this.deadlineScheduler = options.deadlineScheduler ?? realDeadlineScheduler;
    this.limited = options.limited;
    this.prepare = options.prepare;
  }

  // The rules a session of `agent` gets at create and at a switch.
  sessionRules(agent: string): OpenCodeRule[] {
    return this.limited ? this.limited.rules : openCodeAgentRules(agent);
  }

  async getModelContextLimit(): Promise<number | null> {
    return (await this.getModelLimits())?.context ?? null;
  }

  // The chosen model's limits from the kept catalog, or null when the
  // catalog gives it no context limit.
  async getModelLimits(): Promise<{
    context: number;
    input?: number;
  } | null> {
    const models = await this.outsideTurn(() => this.catalog().catch(() => []));
    const model = models.find((entry) => entry.id === this.model);
    if (model?.contextLimit === undefined) return null;
    return {
      context: model.contextLimit,
      ...(model.inputLimit !== undefined ? { input: model.inputLimit } : {}),
    };
  }

  modelId(): string {
    return this.model;
  }

  // The agent this transport's mode runs with: build for a normal session.
  modeAgent(): string {
    return this.agent ?? "build";
  }

  catalog(): Promise<DiscoveredOpenCodeModel[]> {
    if (!this.lease)
      return Promise.reject(
        new Error("OpenCode transport is not initialized."),
      );
    return keptCatalog(
      this.supervisor,
      this.lease,
      this.cwd,
      this.deadlineScheduler,
    );
  }

  // Every model that this server has listed for the folder.
  async listedCatalog(): Promise<DiscoveredOpenCodeModel[]> {
    await this.catalog();
    return this.lease
      ? listedCatalog(this.supervisor, this.lease, this.cwd)
      : [];
  }

  // The list of now, which the kept one can be older than.
  currentCatalog(): Promise<DiscoveredOpenCodeModel[]> {
    if (!this.lease)
      return Promise.reject(
        new Error("OpenCode transport is not initialized."),
      );
    return currentCatalog(
      this.supervisor,
      this.lease,
      this.cwd,
      this.deadlineScheduler,
    );
  }

  // The variant for the chosen effort on the server that receives the
  // prompt, or the notice that this turn runs at the model's default effort.
  async resolveEffort(): Promise<{
    variant?: EffortLevel;
    notice?: string;
  }> {
    const lease = this.lease!;
    for (;;) {
      const serverKey = lease.serverKey;
      // A turn makes one catalog request at most: a failed prefetch for this
      // server is the answer, not a reason to load again.
      const prefetch = this.prefetchedCatalog;
      this.prefetchedCatalog = null;
      const resolved = await this.effortFrom(
        prefetch && prefetch.serverKey === serverKey
          ? prefetch.load
          : this.catalog(),
      );
      if (lease.serverKey === serverKey) return resolved;
    }
  }

  private async effortFrom(
    catalog: Promise<DiscoveredOpenCodeModel[]>,
  ): Promise<{ variant?: EffortLevel; notice?: string }> {
    let models: DiscoveredOpenCodeModel[];
    try {
      models = await this.withinCatalogWait(catalog);
    } catch {
      return { notice: OPENCODE_EFFORT_CATALOG_UNAVAILABLE };
    }
    const levels: string[] =
      models
        .find((model) => model.id === this.model)
        ?.supportedEfforts.map((option) => option.level) ?? [];
    if (levels.includes(this.effort))
      return { variant: this.effort as EffortLevel };
    // A model without variants has no effort to honor (the dialogs hide the
    // field), and a model missing from the catalog fails at the prompt.
    if (levels.length === 0) return {};
    return { notice: effortUnavailableNotice(this.model, this.effort) };
  }

  // One initialization at a time, so one lease. The caller whose initialize
  // acquires owns the hold that acquire takes and ends it with the settle it
  // gets back. A caller that waited for another one's initialization runs as
  // on an initialized transport: no hold outside a turn, and a turn takes its
  // own at beginTurn. A failed initialization ends its own hold.
  async initialize(
    sink: EventSink,
    withinTurn = false,
    onStep?: (step: OpenCodeTurnStep) => void,
  ): Promise<{ sessionId: string; settle: () => void }> {
    if (this.sessionId) return { sessionId: this.sessionId, settle: () => {} };
    onStep?.("acquire");
    while (this.initializing) {
      await this.initializing.catch(() => {});
      if (this.sessionId) {
        sink({
          kind: "system_init",
          sessionId: this.sessionId,
          model: this.model,
        });
        return { sessionId: this.sessionId, settle: () => {} };
      }
    }
    if (this.closed) throw new Error("OpenCode transport is closed.");
    const run = (async () => {
      try {
        return await this.openSession(sink, withinTurn, onStep);
      } finally {
        this.initializing = null;
      }
    })();
    this.initializing = run;
    return run;
  }

  private async openSession(
    sink: EventSink,
    withinTurn: boolean,
    onStep?: (step: OpenCodeTurnStep) => void,
  ): Promise<{ sessionId: string; settle: () => void }> {
    if (this.prepare) {
      onStep?.("access");
      try {
        await this.prepare();
      } catch (error) {
        throw new OpenCodeTurnFailure(
          error instanceof Error && error.message
            ? error.message
            : "Isomux could not prepare this agent's OpenCode session.",
          { cause: error },
        );
      }
    }
    const lease = await this.supervisor.acquire();
    // close() ran during the acquire and had no lease to release.
    if (this.closed) {
      lease.release();
      throw new Error("OpenCode transport is closed.");
    }
    // An initialization that failed after its acquire left its lease.
    this.lease?.release();
    this.lease = lease;
    const settle = () => lease.settle();
    try {
      // A turn-sending transport loads the catalog alongside the session.
      if (this.systemPrompt !== undefined) {
        const load = this.catalog();
        load.catch(() => {});
        this.prefetchedCatalog = { serverKey: lease.serverKey, load };
      }
      let sessionId: string;
      if (this.resumedSessionId) {
        sessionId = this.resumedSessionId;
      } else {
        onStep?.("session");
        const agent = this.modeAgent();
        const init = {
          method: "POST",
          // C1: the agent and its full rule list. The location has no
          // workspace: 2.1.4 then runs shell commands with the session's
          // environment (core/src/shell.ts:268-272).
          body: JSON.stringify({
            title: "Isomux OpenCode session",
            location: { directory: this.cwd },
            agent,
            permissions: this.sessionRules(agent),
          }),
        };
        const body = allowSession(
          withinTurn
            ? await this.withinDeadline(
                (signal) =>
                  this.request("/api/session", { ...init, signal }).then((r) =>
                    r.json(),
                  ),
                { notice: sink },
              )
            : await this.request("/api/session", init).then((r) => r.json()),
        );
        this.contractShapeSink?.("http:session:{data:{id:string}}");
        sessionId = body.id;
        this.sessionAgent = agent;
      }
      this.sessionId = sessionId;
      sink({ kind: "system_init", sessionId, model: this.model });
      return { sessionId, settle };
    } catch (error) {
      settle();
      throw error;
    }
  }

  // Waits up to the stream deadline for a failed turn's session stop. A
  // stop request to a server that froze must not hold the next turn.
  async previousSessionStop(): Promise<void> {
    const stop = this.sessionStop;
    if (!stop) return;
    let timer: unknown;
    const bound = new Promise<void>((resolve) => {
      timer = this.deadlineScheduler.setTimeout(
        resolve,
        this.eventStreamDeadlineMs,
      );
    });
    try {
      await Promise.race([stop, bound]);
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  async getSessionMessages(): Promise<NormalizedMessage[]> {
    return this.outsideTurn(async (sessionId) => {
      const messages = allowMessages(await this.readMessages(sessionId));
      this.contractShapeSink?.("http:message:list");
      return messages;
    });
  }

  // Every item of a session, oldest first. T7: 2.1.4 refuses a cursor
  // together with an order, so later pages name the cursor only.
  async readMessages(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    const items: unknown[] = [];
    const path = `/api/session/${encodeURIComponent(sessionId)}/message`;
    let query = "?limit=200&order=asc";
    for (;;) {
      const body = asRecord(
        await this.request(`${path}${query}`, signal ? { signal } : {}).then(
          (r) => r.json(),
        ),
      );
      const page: unknown = body.data;
      if (!Array.isArray(page))
        throw new Error("OpenCode returned an invalid message list.");
      items.push(...(page as unknown[]));
      const next = stringField(asRecord(body.cursor), "next");
      if (!next || page.length === 0) return items;
      query = `?cursor=${encodeURIComponent(next)}&limit=200`;
    }
  }

  // OpenCode copies the messages before messageId; null copies them all.
  async forkAtMessage(messageId: string | null): Promise<string> {
    return this.outsideTurn(async (sessionId) => {
      const response = await this.request(
        `/api/session/${encodeURIComponent(sessionId)}/fork`,
        {
          method: "POST",
          body: JSON.stringify(messageId === null ? {} : { before: messageId }),
        },
      );
      const child = allowSession(await response.json()).id;
      this.contractShapeSink?.("http:fork:{data:{id:string}}");
      return child;
    });
  }

  async deleteSession(): Promise<void> {
    await this.outsideTurn(async (sessionId) => {
      await this.request(`/api/session/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      });
    });
  }

  // Work outside a turn keeps the hold its acquire took until it ends, so a
  // pending server replacement waits for it. A transport that already has
  // its session took no new hold.
  async outsideTurn<T>(work: (sessionId: string) => Promise<T>): Promise<T> {
    const { sessionId, settle } = await this.initialize(() => undefined);
    try {
      return await work(sessionId);
    } finally {
      settle();
    }
  }

  // A killed server resets its streams before the kernel reaps its process,
  // so the process check alone can still find it running (task e68394c4). A
  // server that refuses a new connection has stopped too.
  async serverGone(lease: OpenCodeLease, pid: number): Promise<boolean> {
    if (lease.serverStopped(pid)) return true;
    if ((await this.probeServer(lease)) === "refused") return true;
    return lease.serverStopped(pid);
  }

  errorContext(
    failure?: string,
    step?: OpenCodeTurnStep,
  ): OpenCodeErrorContext {
    // Before acquire returns a lease, the supervisor names the same profile.
    const profileDir = this.lease?.profileDir ?? this.supervisor.profileDir;
    return {
      ...(this.agentId ? { agentId: this.agentId } : {}),
      ...(failure ? { failure } : {}),
      ...(step ? { step } : {}),
      ...(profileDir ? { openCodeLog: openCodeLogPath(profileDir) } : {}),
    };
  }

  // The turn stops waiting at the deadline; the shared load goes on. A slow
  // catalog is no sign of a frozen server, so the server is not marked.
  async withinCatalogWait<T>(work: Promise<T>): Promise<T> {
    let timer: unknown;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = this.deadlineScheduler.setTimeout(
        () => reject(new Error("OpenCode catalog wait expired.")),
        this.eventStreamDeadlineMs,
      );
    });
    try {
      return await Promise.race([work, expired]);
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  // A pause on the deadline scheduler, ended early by the signal.
  pause(ms: number, signal?: AbortSignal): Promise<void> {
    return pauseFor(this.deadlineScheduler, ms, signal);
  }

  // A request a turn makes before its stream reads. A frozen server accepts
  // the connection and never answers, so only this bound reaches the mark.
  // At the bound, a server that answers health is setting up the folder: the
  // same request keeps waiting, up to the folder setup bound. The bounded
  // signal follows the turn's signal for the response lifetime.
  async withinDeadline<T>(
    work: (signal: AbortSignal) => Promise<T>,
    options: { signal?: AbortSignal; notice?: EventSink } = {},
  ): Promise<T> {
    const lease = this.lease!;
    const serverPid = lease.pid;
    const bounded = new AbortController();
    if (options.signal?.aborted) bounded.abort();
    options.signal?.addEventListener("abort", () => bounded.abort(), {
      once: true,
    });
    let expired: "unresponsive" | "setup" | null = null;
    let stopped = false;
    let waiting = true;
    const stop = () => {
      stopped = true;
      bounded.abort();
    };
    this.stopPreStreamWait = stop;
    const expire = (reason: "unresponsive" | "setup") => {
      if (!waiting) return;
      expired = reason;
      bounded.abort();
    };
    let timer = this.deadlineScheduler.setTimeout(() => {
      void this.probeServer(lease)
        .then((probe) => {
          if (!waiting) return;
          if (probe !== "healthy") {
            expire("unresponsive");
            return;
          }
          if (!this.folderSetupNoticeShown) {
            this.folderSetupNoticeShown = true;
            try {
              options.notice?.({
                kind: "system_text",
                text: OPENCODE_FOLDER_SETUP_NOTICE,
              });
            } catch {
              /* A notice cannot end the wait. */
            }
          }
          timer = this.deadlineScheduler.setTimeout(
            () => expire("setup"),
            OPENCODE_FOLDER_SETUP_LIMIT_MS - this.eventStreamDeadlineMs,
          );
        })
        // Not expected: the wait then ends as at a server that is not healthy.
        .catch(() => expire("unresponsive"));
    }, this.eventStreamDeadlineMs);
    try {
      const result = await work(bounded.signal);
      // A stop that landed after the answer and before this line.
      if (stopped) throw new OpenCodeTurnStopped();
      return result;
    } catch (error) {
      if (stopped) throw new OpenCodeTurnStopped();
      if (expired === "setup")
        throw new OpenCodeFolderSetupFailure(OPENCODE_FOLDER_SETUP_FAILURE, {
          cause: error,
        });
      if (expired !== "unresponsive") throw error;
      lease.markUnresponsive(serverPid, false);
      throw new OpenCodeTurnFailure(OPENCODE_SERVER_UNRESPONSIVE_FAILURE, {
        cause: error,
      });
    } finally {
      waiting = false;
      if (this.stopPreStreamWait === stop) this.stopPreStreamWait = null;
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  // One health request, bounded by the adoption health timeout on the
  // deadline scheduler. "refused" is a failed connection: a killed server
  // closes its listener with its streams.
  async probeServer(lease: OpenCodeLease): Promise<OpenCodeServerProbe> {
    const probe = new AbortController();
    const timer = this.deadlineScheduler.setTimeout(
      () => probe.abort(),
      OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS,
    );
    try {
      const response = await fetch(new URL("/api/info", lease.baseUrl), {
        headers: { authorization: lease.authHeader },
        signal: probe.signal,
      });
      await response.body?.cancel().catch(() => undefined);
      return response.ok ? "healthy" : "unhealthy";
    } catch {
      return probe.signal.aborted ? "silent" : "refused";
    } finally {
      this.deadlineScheduler.clearTimeout(timer);
    }
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.lease) throw new Error("OpenCode transport is not initialized.");
    const url = new URL(path, this.lease.baseUrl);
    const response = await fetch(url, {
      ...init,
      headers: {
        authorization: this.lease.authHeader,
        // 2.6.6 compresses the stream for a client that takes gzip, as Bun's
        // fetch does. On loopback that gains nothing.
        ...(path === "/api/event" ? { "accept-encoding": "identity" } : {}),
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      const notFound =
        response.status === 404
          ? await notFoundIn(response)
          : (await response.body?.cancel().catch(() => undefined), undefined);
      throw Object.assign(
        new Error(`OpenCode HTTP ${response.status} at ${url.pathname}.`),
        { statusCode: response.status, ...notFound },
      );
    }
    return response;
  }
}

function allowSession(raw: unknown): { id: string } {
  const id = stringField(asRecord(asRecord(raw).data), "id");
  if (!id) throw new Error("OpenCode returned an invalid session shape.");
  return { id };
}

// The member's messages and the model's answers. The items OpenCode writes
// itself (a model or agent switch, an idle marker, an instruction update)
// are not part of the conversation, and no fork can target them.
export function allowMessages(raw: unknown): NormalizedMessage[] {
  if (!Array.isArray(raw)) {
    throw new Error("OpenCode returned an invalid message list.");
  }
  const messages: NormalizedMessage[] = [];
  for (const value of raw) {
    const item = asRecord(value);
    if (item.type !== "user" && item.type !== "assistant") continue;
    const uuid = stringField(item, "id");
    if (!uuid) throw new Error("OpenCode returned an invalid message shape.");
    const text =
      item.type === "user"
        ? (stringField(item, "text") ?? "")
        : (Array.isArray(item.content) ? item.content.map(asRecord) : [])
            .filter((part) => part.type === "text")
            .map((part) => stringField(part, "text") ?? "")
            .join("");
    messages.push({ uuid, role: item.type, text });
  }
  return messages;
}
