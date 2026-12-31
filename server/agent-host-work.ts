// A change of the host an agent runs on, and what runs for the agent there.
// The host changes in two ways: the agent moves to another manager
// (agent-host-move.ts), or its manager's own OS user is switched on or off
// (member-user-admin.ts). Two parts:
//
// - The marks, for the whole server: the phase of an agent's move, and of a
//   member's switch. The terminal, a Run, the engine calls and the apps ask
//   them before they start something.
// - The live work of an agent (AgentHostWork, one per agent manager): each
//   process that starts for it is tracked from before its start until it
//   ended. The move ends all of it before it touches a file, and fails when
//   something does not end.

import { RUNNER_KILL_GRACE_MS } from "./agent-runner/frames.ts";
import { LocalizedError } from "./localized-error.ts";
import { msg } from "../shared/i18n/log-message.ts";

// The phases of an agent's move.
// moving:  the move began. No new work starts. A session still may: the stop
//          of a running turn can replace one.
// held:    the old host's work has ended. No session starts either.
// arrived: the manager changed, so new work starts on the new host. Sessions
//          wait for the end of the move, as the queue does.
export type AgentMovePhase = "moving" | "held" | "arrived";

const moves = new Map<string, AgentMovePhase>();

// The members whose OS user is switched on or off, from the first step until
// their agents are released on the new host. By member, not by agent: an
// agent can become theirs while the switch runs.
const switches = new Map<string, "moving" | "held">();

export function memberSwitchRunning(
  userId: string | null | undefined,
): boolean {
  return !!userId && switches.has(userId);
}

// The members whose switch runs now.
export function switchingMembers(): string[] {
  return [...switches.keys()];
}

export function setMemberSwitchPhase(
  userId: string,
  phase: "moving" | "held" | null,
): void {
  if (phase === null) switches.delete(userId);
  else switches.set(userId, phase);
}

// True from the first step of a move until its end.
export function agentMoveRunning(agentId: string): boolean {
  return moves.has(agentId);
}

// True while the host of the agent changes: its own move, or the switch of
// its manager `userId`.
export function agentHostChanging(
  agentId: string,
  userId: string | null | undefined,
): boolean {
  return agentMoveRunning(agentId) || memberSwitchRunning(userId);
}

export function agentMovePhase(agentId: string): AgentMovePhase | null {
  return moves.get(agentId) ?? null;
}

export function setAgentMovePhase(
  agentId: string,
  phase: AgentMovePhase | null,
): void {
  if (phase === null) moves.delete(agentId);
  else moves.set(agentId, phase);
}

// Whether the agent that made this app moves, or its owner's OS user is
// switched: that stops and starts the app, and nothing else does or changes
// it.
export function appMoving(app: {
  createdByAgentId?: string;
  userId?: string | null;
}): boolean {
  return agentHostChanging(app.createdByAgentId ?? "", app.userId);
}

export const APP_MOVING =
  "This app is part of a move to another OS user. Try again when the move has ended.";

// What the refusal of new work says (API answers and chat lines).
export class AgentMovingError extends LocalizedError {
  constructor() {
    super(msg("systemEntries.hostMove.moving"));
    this.name = "AgentMovingError";
  }
}

// One process (or a call that starts some) of an agent.
export interface HostWork {
  // For the reason of a failed move: "the terminal", "a Run".
  what: string;
  // Settles when the process has ENDED, not when it was asked to end.
  // - terminal and Run: their own end, and then the end of everything they
  //   left in their session (left-processes.ts).
  // - session: BackendSession.processEnded().
  // - a call (run()): the call's own end.
  done: Promise<unknown>;
  // Asks it to end; `force` after forceAfterMs, and then each second.
  // Absent: the work ends by itself in a bounded time, and the move waits.
  end?: (force: boolean) => void;
  // True once the terminal or the command itself ended, and only what it
  // left running goes on.
  onlyLeft?: boolean;
}

export interface HostWorkLimits {
  forceAfterMs: number;
  // endAll rejects after this: the move fails.
  failAfterMs: number;
  // A runner's own grace, which the end of a Run waits out.
  runnerGraceMs: number;
}

const LIMITS: HostWorkLimits = {
  forceAfterMs: 2_000,
  failAfterMs: 60_000,
  runnerGraceMs: RUNNER_KILL_GRACE_MS,
};
let limits = LIMITS;

export const runnerGraceMs = (): number => limits.runnerGraceMs;

// Tests shorten the limits; null restores the defaults.
export function setHostWorkLimitsForTests(
  over: Partial<HostWorkLimits> | null,
): void {
  limits = over ? { ...LIMITS, ...over } : LIMITS;
}

export interface AgentHostWork {
  // Throw AgentMovingError when the move's phase refuses the start.
  assertMayStart(agentId: string): void;
  assertSessionMayStart(agentId: string): void;
  // As assertSessionMayStart.
  sessionMayStart(agentId: string): boolean;
  // Tracks work that starts in the same synchronous step. `manager`: for an
  // agent that is killed already.
  track(agentId: string, work: HostWork, manager?: string | null): void;
  // assertMayStart, then `start`, tracked until its promise settles. A move
  // aborts the signal; the call then rejects with AgentMovingError.
  // A call that has no use for the signal is waited for.
  run<T>(
    agentId: string,
    what: string,
    start: (signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
  // What is alive now, by its `what`.
  alive(agentId: string): string[];
  // The agents, killed ones too, with live work that started while `userId`
  // was their manager.
  agentsWithWorkOf(userId: string): string[];
  // Ends everything tracked, also what is added meanwhile. Rejects, naming
  // what is still alive, after failAfterMs.
  endAll(agentId: string): Promise<void>;
  // As endAll, for what is tracked now only: a killed agent that is revived
  // starts new work under the same id. "running": not what earlier work left
  // running, where the host stays the same.
  endCurrent(agentId: string, which?: "all" | "running"): Promise<void>;
}

// The calls that start an engine for a member and name no agent (a model
// list, a test prompt, a sign-in), keyed by the member's id: a switch of the
// member's OS user refuses new ones from its first step, and ends and waits
// for the others (agent-move-holds.ts holdMember).
export const memberHostWork: AgentHostWork = createAgentHostWork(
  (userId) => userId,
);

// memberHostWork.run for a call whose member may be nobody: an agent with no
// manager runs on the office's host, which no switch changes.
export function runForMember<T>(
  userId: string | null | undefined,
  what: string,
  start: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  return userId ? memberHostWork.run(userId, what, start) : start(undefined);
}

// The reason of a failed move: "the terminal and a command run did not end".
export function notEnded(alive: readonly string[]): string {
  return `${[...new Set(alive)].join(" and ")} did not end`;
}

// After the first forced end, how often it is forced again.
const FORCE_AGAIN_MS = 1_000;

export function createAgentHostWork(
  // The member who manages an agent now.
  managerOf: (agentId: string) => string | null | undefined = () => null,
): AgentHostWork {
  // Per agent, each live work and its manager when it started.
  const live = new Map<string, Map<HostWork, string | null>>();
  // Wakes endAll at a start or an end of the agent's work.
  const waiting = new Map<string, Set<() => void>>();

  const changed = (agentId: string) => {
    const wakes = waiting.get(agentId);
    waiting.delete(agentId);
    for (const wake of wakes ?? []) wake();
  };
  const nextChange = (agentId: string, ms: number) =>
    new Promise<void>((resolve) => {
      const wakes = waiting.get(agentId) ?? new Set();
      waiting.set(agentId, wakes);
      const wake = () => {
        clearTimeout(timer);
        wakes.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      timer.unref?.();
      wakes.add(wake);
    });

  // Returns the end of the tracking.
  const add = (
    agentId: string,
    work: HostWork,
    manager = managerOf(agentId),
  ): (() => void) => {
    const items = live.get(agentId) ?? new Map<HostWork, string | null>();
    live.set(agentId, items);
    items.set(work, manager ?? null);
    changed(agentId);
    return () => {
      if (!items.delete(work)) return;
      if (items.size === 0 && live.get(agentId) === items) live.delete(agentId);
      changed(agentId);
    };
  };
  const alive = (agentId: string) =>
    [...(live.get(agentId)?.keys() ?? [])].map((work) => work.what);

  const assertMayStart = (agentId: string) => {
    const phase = agentMovePhase(agentId);
    if (
      phase === "moving" ||
      phase === "held" ||
      memberSwitchRunning(managerOf(agentId))
    )
      throw new AgentMovingError();
  };
  const sessionMayStart = (agentId: string) => {
    const phase = agentMovePhase(agentId);
    if (phase === "held" || phase === "arrived") return false;
    return switches.get(managerOf(agentId) ?? "") !== "held";
  };

  return {
    assertMayStart,
    sessionMayStart,
    assertSessionMayStart: (agentId) => {
      if (!sessionMayStart(agentId)) throw new AgentMovingError();
    },
    track: (agentId, work, manager) => {
      const end = add(agentId, work, manager);
      // An end known only by an error is an end too.
      void work.done.then(end, end);
    },
    run: async (agentId, what, start) => {
      assertMayStart(agentId);
      const stop = new AbortController();
      const settled = Promise.withResolvers<void>();
      const end = add(agentId, {
        what,
        done: settled.promise,
        end: () => stop.abort(),
      });
      try {
        return await start(stop.signal);
      } catch (err) {
        if (stop.signal.aborted) throw new AgentMovingError();
        throw err;
      } finally {
        end();
        settled.resolve();
      }
    },
    alive,
    agentsWithWorkOf: (userId) =>
      [...live].flatMap(([agentId, items]) =>
        [...items.values()].includes(userId) ? [agentId] : [],
      ),
    endAll: (agentId) => endWork(agentId, () => true),
    endCurrent: (agentId, which = "all") => {
      const current = new Set(
        [...(live.get(agentId)?.keys() ?? [])].filter(
          (work) => which === "all" || !work.onlyLeft,
        ),
      );
      return endWork(agentId, (work) => current.has(work));
    },
  };

  async function endWork(
    agentId: string,
    mine: (work: HostWork) => boolean,
  ): Promise<void> {
    const failAt = Date.now() + limits.failAfterMs;
    // When each is asked again.
    const askAt = new Map<HostWork, number>();
    for (;;) {
      const items = [...(live.get(agentId)?.keys() ?? [])].filter(mine);
      if (items.length === 0) return;
      const now = Date.now();
      if (now >= failAt)
        throw new Error(notEnded(items.map((work) => work.what)));
      for (const work of items) {
        const at = askAt.get(work);
        if (at !== undefined && now < at) continue;
        const force = at !== undefined;
        askAt.set(work, now + (force ? FORCE_AGAIN_MS : limits.forceAfterMs));
        try {
          work.end?.(force);
        } catch (err) {
          console.error(`[agent-move] ${agentId}: ending ${work.what}:`, err);
        }
      }
      const next = Math.min(
        failAt,
        ...items.map((work) => askAt.get(work) ?? now),
      );
      await nextChange(agentId, Math.max(0, next - Date.now()));
    }
  }
}
