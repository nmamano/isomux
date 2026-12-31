// The queue watchdog: the invariant "a message cannot wait for ever for an
// agent that runs no turn" (internal-docs/queue-reliability-design.md, layer
// 3). isomux-office.ts sweeps every 30 s; tests call the sweep directly.
//
// It looks at an agent with a queued message or an open delivery attempt
// (server/delivery-attempt.ts). A turn the engine took is not its business,
// apart from the Claude arm below: a long turn looks like a hung one.
//
//   - No flush runs and the oldest item is older than stuckMs: a trigger was
//     missed, so it requests the flush.
//   - An attempt does not go on: the ladder. Two new sessions, then a new
//     shared server when the engine has one that no other turn needs, then
//     it gives up: the agent shows an error, and the messages stay queued.
//     After each step it lets go of what the closed session did not end, so
//     that the next flush can start. A let-go attempt checks its record after
//     each wait and then does nothing, so two never send the same messages.
//   - An attempt that waits for the shared server while another turn works on
//     it is no stall: the chat says what it waits for.

import type { AgentAccess } from "../shared/agent-access.ts";
import type { AgentState, LogEntry } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import {
  msg,
  type LogMessage,
  type LogPart,
  type LogText,
} from "../shared/i18n/log-message.ts";
import type { Backend, SharedServer } from "./backends/types.ts";
import {
  endAttempt,
  SERVER_REPLACE_LIMIT_MS,
  UNTAKEN_SEND_STUCK_MS,
  type DeliveryAttempt,
  type DeliveryWait,
} from "./delivery-attempt.ts";
import { engineBusy } from "./idle-release.ts";
import { inMultiStepFlow, type ManagedAgent } from "./internal-types.ts";
import { queueHeld, type FlushRun } from "./queue-flush.ts";
import type { UntakenSend } from "./untaken-send.ts";

export const QUEUE_WATCHDOG_STUCK_MS = 60_000;
// Busy-turn recovery for the silent Agent SDK async-iterator hangs in
// issues #333 and #403 in anthropics/claude-agent-sdk-typescript. Rechecked
// 2026-12-05 against 0.3.332: both issues are open and no changelog entry
// fixes them. This arm covers only the measured #333-like tool_executing
// shape; a silent thinking-state recurrence is observed but never acted on.
// Remove this arm when the SDK supplies a reliable terminal event or
// transport liveness signal. Its action shares the forced-recovery cooldown
// because both replace the session; warn-only observations never consume that
// recovery budget.
const BUSY_TURN_WATCHDOG_STUCK_MS = 10 * 60_000;
// Between two steps for one agent: each one gets a full try.
const FORCED_RECOVERY_COOLDOWN_MS = 5 * 60_000;
// New sessions before the shared server.
const SESSION_TRIES = 2;

// These waits have limits of their own for each step.
const LIMITED_WAITS: ReadonlySet<DeliveryWait> = new Set([
  "account_move",
  "model",
]);
// These waits do not hang on the session: the attempt's signal, or its next
// look at its record, ends it.
const OUTSIDE_SESSION: ReadonlySet<DeliveryWait> = new Set([
  "account_move",
  "account_server",
  "office_login",
  "model",
  "mcp",
]);

export interface QueueWatchdogDeps {
  agents: ReadonlyMap<string, ManagedAgent>;
  getBackend(type: ManagedAgent["info"]["agentType"]): Backend;
  // The agent's shared-server key and stop (Backend.sharedServer).
  serverKeyOf(managed: ManagedAgent): {
    environmentKey: string;
    access: AgentAccess;
  };
  // The turn in flight, for a look at its open tool.
  inFlightTurn(agentId: string): { activeTool: unknown } | null;
  lastEntryKind(agentId: string): LogEntry["kind"] | undefined;
  addLogEntry: (
    agentId: string,
    kind: "system" | "error",
    text: LogText,
  ) => void;
  updateState(agentId: string, state: AgentState): void;
  requestFlush(agentId: string, label: string): void;
  // A new session on the same conversation.
  recoverStalled(agentId: string, managed: ManagedAgent): Promise<void>;
  // Closes the agent's session for good: its next message starts one.
  closeSession(managed: ManagedAgent): Promise<void>;
  closeSend(agentId: string, managed: ManagedAgent, send: UntakenSend): void;
  // How long a closed session may take to end.
  drainTimeoutMs(): number;
  // True when `work` ended within the limit; rejects when it failed.
  endsInTime(work: Promise<unknown>, limitMs: number): Promise<boolean>;
  // Work on the member's host, which a move of the agent waits for.
  hostWork<T>(agentId: string, what: string, run: () => Promise<T>): Promise<T>;
}

export function createQueueWatchdog(deps: QueueWatchdogDeps) {
  const { agents, addLogEntry } = deps;

  const idle = ({ info }: ManagedAgent) =>
    info.state === "idle" || info.state === "waiting_for_response";
  const nameOf = (agentId: string, managed: ManagedAgent) =>
    `[queue-watchdog] ${managed.info.name} (${agentId})`;

  async function sweepStuckFlushes(
    stuckMs: number = QUEUE_WATCHDOG_STUCK_MS,
  ): Promise<number> {
    let acted = 0;
    for (const [agentId, managed] of [...agents.entries()]) {
      if (agents.get(agentId) !== managed) continue; // killed mid-sweep
      const [attempt] = managed.attempts;
      if (managed.messageQueue.length === 0 && !attempt) {
        managed.stall = { kind: "none" };
        continue;
      }
      // The engine runs a turn of its own: the attempt waits for its end, and
      // a new session would cut it.
      const behindEngine = attempt && engineBusy(managed);
      if (behindEngine) {
        attempt.movedAt = Date.now();
        if (managed.messageQueue.length === 0) continue;
      }
      if (
        attempt && !behindEngine
          ? await sweepAttempt(agentId, managed, attempt, stuckMs)
          : await sweepQueue(agentId, managed, stuckMs)
      )
        acted++;
    }
    return acted;
  }

  // Messages wait and no attempt is open. Returns whether it acted.
  async function sweepQueue(
    agentId: string,
    managed: ManagedAgent,
    stuckMs: number,
  ): Promise<boolean> {
    const now = Date.now();
    if (busyTurnHangs(agentId, managed, now))
      return recoverBusyTurn(agentId, managed, now);
    if (!idle(managed) || inMultiStepFlow(managed)) return false;
    // A swap owns its own retry via the post-swap kick, and a held queue
    // flushes when its hold is released.
    if (managed.info.sessionSwapping || queueHeld(managed)) return false;
    const running = managed.flush.running;
    if (!running) {
      const oldest = managed.messageQueue[0]?.queuedAt ?? now;
      if (now - oldest < stuckMs) return false;
      console.warn(
        `${nameOf(agentId, managed)}: ${managed.messageQueue.length} message(s) queued while idle for ${now - oldest}ms with no flush in progress; re-triggering flush`,
      );
      deps.requestFlush(agentId, "watchdog");
      return true;
    }
    // A flush whose turn is over and that did not end.
    if (now - running.startedAt < stuckMs) return false;
    return climb(agentId, managed, {
      attempt: null,
      startedAt: running.startedAt,
      waitsOn: "its end",
      forMs: now - running.startedAt,
    });
  }

  async function sweepAttempt(
    agentId: string,
    managed: ManagedAgent,
    attempt: DeliveryAttempt,
    stuckMs: number,
  ): Promise<boolean> {
    if (
      inMultiStepFlow(managed) ||
      managed.info.sessionSwapping ||
      queueHeld(managed)
    )
      return false;
    const now = Date.now();
    const { session } = managed.sessionManager;
    const sending = attempt.waitsOn === "send";
    const sendStep = sending ? (session?.sendStep?.() ?? null) : null;
    const waitsOn = `${attempt.waitsOn ?? "nothing"}${sendStep ? ` (${sendStep})` : ""}`;
    if (attempt.step !== waitsOn) {
      if (attempt.step !== undefined) attempt.movedAt = now;
      attempt.step = waitsOn;
    }
    const forServer =
      attempt.waitsOn === "account_server" ||
      (sending && session?.serverWait?.().waiting === true);
    if (forServer && serverWorks(agentId, managed, attempt, now, stuckMs)) {
      attempt.movedAt = now;
      return false;
    }
    const quietSince = sending
      ? Math.max(attempt.movedAt, managed.lastNormalizedEventAt)
      : attempt.movedAt;
    const limitMs =
      (sending && !idle(managed)) ||
      (attempt.waitsOn && LIMITED_WAITS.has(attempt.waitsOn))
        ? UNTAKEN_SEND_STUCK_MS
        : stuckMs;
    if (now - quietSince < limitMs) return false;
    return climb(agentId, managed, {
      attempt,
      startedAt: attempt.startedAt,
      waitsOn,
      forMs: now - quietSince,
    });
  }

  // The agent's shared servers: its own side's, or both for a change of the
  // key, which each side's server takes.
  function serversOf(managed: ManagedAgent, bothSides: boolean) {
    const backend = deps.getBackend(managed.info.agentType);
    if (!backend.sharedServer) return [];
    const { environmentKey, access } = deps.serverKeyOf(managed);
    const servers = new Set<SharedServer>();
    for (const side of bothSides ? (["standard", "chat"] as const) : [access]) {
      const server = backend.sharedServer({ environmentKey, access: side });
      if (server) servers.add(server);
    }
    return [...servers];
  }

  // Whether another turn on the server this attempt waits for makes progress.
  // The chat then says once whose turn it is.
  function serverWorks(
    agentId: string,
    managed: ManagedAgent,
    attempt: DeliveryAttempt,
    now: number,
    stuckMs: number,
  ): boolean {
    const owners = serversOf(managed, attempt.waitsOn === "account_server")
      .flatMap((server) => server.describe().turns)
      .filter(
        ({ owner, progressing }) =>
          progressing && !(owner?.kind === "agent" && owner.id === agentId),
      )
      .map(({ owner }) => owner);
    if (owners.length === 0) return false;
    if (!attempt.saidServerWait && now - attempt.startedAt >= stuckMs) {
      const names = new Set(
        owners.flatMap((owner) =>
          owner?.kind === "agent"
            ? (agents.get(owner.id)?.info.name ?? [])
            : [],
        ),
      );
      const line = serverWaitLine(
        [...names],
        owners.some((owner) => owner?.kind === "schedule"),
      );
      if (line) {
        attempt.saidServerWait = true;
        addLogEntry(agentId, "system", line);
      }
    }
    return true;
  }

  // One step of the ladder. Returns whether it acted.
  async function climb(
    agentId: string,
    managed: ManagedAgent,
    stuck: {
      attempt: DeliveryAttempt | null;
      startedAt: number;
      waitsOn: string;
      forMs: number;
    },
  ): Promise<boolean> {
    const now = Date.now();
    if (now - managed.lastForcedRecoveryAt < FORCED_RECOVERY_COOLDOWN_MS)
      return false;
    managed.lastForcedRecoveryAt = now;
    const { stall } = managed;
    const tries = stall.kind === "recovering" ? stall.tries : 0;
    const replaced = stall.kind === "recovering" && stall.serverReplaced;
    const { attempt } = stuck;
    const servers = serversOf(managed, attempt?.waitsOn === "account_server");
    console.error(
      `${nameOf(agentId, managed)}: a ${attempt?.kind ?? "flush"} delivery waits on ${stuck.waitsOn} for ${stuck.forMs}ms after ${tries} recoveries, with ${managed.messageQueue.length} message(s) queued${servers.map(serverText).join("")}`,
    );
    if (tries < SESSION_TRIES) {
      managed.stall = {
        kind: "recovering",
        tries: tries + 1,
        serverReplaced: false,
      };
      await newSession(agentId, managed);
      return true;
    }
    const movedAt = attempt?.movedAt;
    const onNewServer =
      !replaced &&
      servers.length > 0 &&
      (await replaceServers(agentId, managed, servers, stuck.startedAt));
    // The wait above can end the attempt, or a member can start a new round.
    if (agents.get(agentId) !== managed || managed.stall !== stall) return true;
    if (!onNewServer) {
      await giveUp(agentId, managed);
      return true;
    }
    managed.stall = {
      kind: "recovering",
      tries: tries + 1,
      serverReplaced: true,
    };
    // The new server set the attempt free: this is its try there.
    if (attempt && (attempt.state !== "open" || attempt.movedAt !== movedAt))
      addLogEntry(agentId, "system", msg("systemEntries.deliveryStalled"));
    else await newSession(agentId, managed);
    return true;
  }

  // False when a turn on it makes progress, or when it does not start again.
  async function replaceServers(
    agentId: string,
    managed: ManagedAgent,
    servers: SharedServer[],
    olderThan: number,
  ): Promise<boolean> {
    const stale = servers.filter((server) => server.describe().stale);
    const targets =
      stale.length > 0 || servers.length === 1
        ? stale.length > 0
          ? stale
          : servers
        : serversOf(managed, false);
    let results: Awaited<ReturnType<SharedServer["replace"]>>[] = [];
    try {
      const work = deps.hostWork(agentId, "a new OpenCode server", async () => {
        results = await Promise.all(
          targets.map((server) => server.replace({ olderThan })),
        );
      });
      if (!(await deps.endsInTime(work, SERVER_REPLACE_LIMIT_MS)))
        results = ["failed"];
    } catch (err) {
      console.error(
        `${nameOf(agentId, managed)}: no new shared server:`,
        errMessage(err),
      );
      results = ["failed"];
    }
    console.error(
      `${nameOf(agentId, managed)}: shared server: ${results.join(", ")}`,
    );
    return (
      results.length > 0 &&
      results.every((result) => result === "replaced" || result === "newer")
    );
  }

  async function newSession(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    addLogEntry(agentId, "system", msg("systemEntries.deliveryStalled"));
    const old = openNow(managed);
    try {
      await deps.recoverStalled(agentId, managed);
    } catch (err) {
      // The old session stands, so its attempt is not let go.
      console.error(
        `${nameOf(agentId, managed)}: forced recovery failed:`,
        errMessage(err),
      );
      return;
    }
    await letGoOf(agentId, managed, old);
    deps.requestFlush(agentId, "watchdog");
  }

  // The end of the ladder. The state comes first: from here on, what the
  // closed session gives back only queues (enqueueMessage).
  async function giveUp(agentId: string, managed: ManagedAgent): Promise<void> {
    managed.stall = { kind: "gave_up" };
    managed.failedTurnRecovery = { kind: "used" };
    const old = openNow(managed);
    deps.updateState(agentId, "error");
    addLogEntry(agentId, "error", msg("systemEntries.deliveryGaveUp"));
    try {
      await deps.closeSession(managed);
    } catch (err) {
      console.error(
        `${nameOf(agentId, managed)}: its session did not close:`,
        errMessage(err),
      );
    }
    await letGoOf(agentId, managed, old);
  }

  // What is under way for the agent now, for letGoOf.
  function openNow(managed: ManagedAgent) {
    return { attempts: [...managed.attempts], run: managed.flush.running };
  }

  // Lets go of what is still open after its session closed: `old` is openNow
  // from before that. A send can still answer while the session ends, and the
  // engine then has the message, so it gets the time a closed session has.
  async function letGoOf(
    agentId: string,
    managed: ManagedAgent,
    old: { attempts: DeliveryAttempt[]; run: FlushRun | null },
  ): Promise<void> {
    const inSession = old.attempts.filter(
      ({ state, waitsOn }) =>
        state === "open" && !(waitsOn && OUTSIDE_SESSION.has(waitsOn)),
    );
    if (inSession.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(inSession.map((attempt) => attempt.closed)),
        new Promise<void>((r) => {
          timer = setTimeout(r, deps.drainTimeoutMs());
        }),
      ]);
      clearTimeout(timer);
    }
    if (agents.get(agentId) !== managed) return;
    const { flush } = managed;
    for (const attempt of old.attempts) {
      if (!endAttempt(managed, attempt, "let_go")) continue;
      if (flush.running?.attempt === attempt) flush.running = null;
      attempt.onLetGo?.();
      if (attempt.send) deps.closeSend(agentId, managed, attempt.send);
    }
    // A flush past its attempt, which nothing can end any more.
    if (
      old.run &&
      flush.running === old.run &&
      old.run.attempt?.state !== "open"
    )
      flush.running = null;
  }

  // A turn the engine took and that is silent with no open tool.
  function busyTurnHangs(
    agentId: string,
    managed: ManagedAgent,
    now: number,
  ): boolean {
    const inFlightTurn = deps.inFlightTurn(agentId);
    // A turn the engine runs on its own has no pendingTurn, and a hang of
    // it would hold the queue as long: the same arm covers it, quiet since
    // its own last event, with none of its own calls open.
    const engineTurn = engineBusy(managed) ? managed.engineTurn : null;
    const quietSince = busyQuietSince(managed);
    return (
      (engineTurn
        ? engineTurn.openTools.size === 0
        : managed.sessionManager.pendingTurn !== null &&
          inFlightTurn !== null &&
          inFlightTurn.activeTool === null) &&
      (managed.info.state === "thinking" ||
        managed.info.state === "tool_executing") &&
      !inMultiStepFlow(managed) &&
      !managed.info.sessionSwapping &&
      !managed.sessionManager.aborting &&
      managed.sessionManager.abortPromise === null &&
      quietSince > 0 &&
      now - quietSince >= BUSY_TURN_WATCHDOG_STUCK_MS
    );
  }

  function busyQuietSince(managed: ManagedAgent): number {
    const engineTurn = engineBusy(managed) ? managed.engineTurn : null;
    return engineTurn
      ? engineTurn.lastEventAt
      : managed.lastNormalizedEventAt || managed.turnStartedAt;
  }

  async function recoverBusyTurn(
    agentId: string,
    managed: ManagedAgent,
    now: number,
  ): Promise<boolean> {
    const quietMs = now - busyQuietSince(managed);
    const tailKind = deps.lastEntryKind(agentId) ?? "none";
    if (
      managed.info.state === "thinking" ||
      managed.info.agentType !== "claude"
    ) {
      if (!managed.busyTurnWatchdogObserved) {
        managed.busyTurnWatchdogObserved = true;
        const reason =
          managed.info.state === "thinking"
            ? "thinking state"
            : "non-Claude backend";
        console.warn(
          `[queue-watchdog] would-act ${managed.info.name} (${agentId}): ${reason} quiescent for ${quietMs}ms with ${managed.messageQueue.length} queued message(s), no active tool, tail=${tailKind}; observing without recovery`,
        );
      }
      return false;
    }
    if (now - managed.lastForcedRecoveryAt < FORCED_RECOVERY_COOLDOWN_MS)
      return false;
    managed.lastForcedRecoveryAt = now;
    console.error(
      `${nameOf(agentId, managed)}: Claude turn quiescent for ${quietMs}ms with ${managed.messageQueue.length} queued message(s), no active tool, tail=${tailKind}; forcing recovery via session replacement`,
    );
    addLogEntry(agentId, "system", msg("systemEntries.deliveryStalled"));
    try {
      await deps.recoverStalled(agentId, managed);
      return true;
    } catch (err) {
      console.error(
        `[queue-watchdog] busy-turn recovery failed for ${agentId}:`,
        errMessage(err),
      );
      return false;
    }
  }

  return { sweepStuckFlushes, openNow, letGoOf };
}

// No key and no path in it.
function serverText(server: SharedServer): string {
  const { phase, stale, waiters, holds, turns } = server.describe();
  const working = turns.filter((turn) => turn.progressing).length;
  return `; shared server ${phase}${stale ? ", stale" : ""}: ${turns.length} turn(s), ${working} working, ${holds} hold(s), ${waiters} waiting`;
}

function serverWaitLine(names: string[], schedule: boolean): LogMessage | null {
  if (names.length === 0)
    return schedule ? msg("systemEntries.serverWait.schedule") : null;
  const agents: { parts: LogPart[] } = {
    parts: names.flatMap((name, i) => (i === 0 ? [name] : [", ", name])),
  };
  return schedule
    ? msg("systemEntries.serverWait.agentsAndSchedule", { agents })
    : msg("systemEntries.serverWait.agents", { agents });
}
