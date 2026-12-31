// What the office holds back while a server stop could still be the cause.
//
// The service manager signals the server and its engines together, so the
// office can handle an engine's death before its own stop signal. A death
// that a stop could have caused therefore waits for the stop to show
// (afterStopShows) before it leaves a trace:
//   - its chat lines (task 51c187f4): when the stop shows, they go to the
//     console, and the member reads the restart wake's one line;
//   - its failure record (AgentInfo.failure): the stop is no failure of the
//     agent, and each record is a write of the whole state in a server that
//     must stop;
//   - the end of the agent's background work in its saved record: the wake
//     after a restart names the work the stop ended.

import type { AgentInfo, AgentState, BackgroundTask } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import { nextFailure, type NextFailureInput } from "./agent-failure.ts";
import { deathCouldBeServerStop } from "./backend-failure-text.ts";
import type { ManagedAgent } from "./internal-types.ts";
import { PROCESS_STOP_DEATH_MS } from "./process-stop-text.ts";
import { afterStopShows } from "./restart-wake.ts";

type ErrorMove = Pick<NextFailureInput, "prevState" | "turnMemberIds">;

interface HeldDeath {
  writes: (() => void)[];
  cancel: () => void;
  // The move into error that the death makes: not seen yet, seen, or not the
  // agent's last word any more, because it started a new turn.
  move:
    { kind: "awaited" } | { kind: "made"; from: ErrorMove } | { kind: "over" };
}

export interface StopHoldsDeps {
  agents: ReadonlyMap<string, ManagedAgent>;
  clock: Parameters<typeof afterStopShows>[0];
  isServerStopping: () => boolean;
  // officeState.updateAgent, with its events sent to the clients.
  updateAgent: (agentId: string, changes: Partial<AgentInfo>) => void;
  // Saves agents.json, when the office saves its state.
  save: () => void;
}

export function createStopHolds(deps: StopHoldsDeps) {
  const { agents, clock, isServerStopping } = deps;
  const heldDeaths = new Map<string, HeldDeath>();
  const endedBackgroundHolds = new Map<string, () => void>();
  let stopped = false;

  // For a timer callback: a throw there would end the server.
  function guarded(agentId: string, what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      console.error(`Agent ${agentId}: ${what} failed:`, errMessage(err));
    }
  }

  // Writes a death's chat line, `raw` in the engine's words, or holds it. A
  // death that no server stop causes writes its line at once.
  function writeUnlessServerStop(
    agentId: string,
    raw: string,
    write: () => void,
  ): void {
    if (!deathCouldBeServerStop(raw)) {
      write();
      return;
    }
    if (stopped) return;
    // The process guard's line says it already (processesStopped).
    const saidByGuard = () => {
      const at = agents.get(agentId)?.processesStoppedAt;
      return at !== undefined && Date.now() - at < PROCESS_STOP_DEATH_MS;
    };
    const dropped = () =>
      console.log(
        `Agent ${agentId}: ${isServerStopping() ? "the server stops" : "the process guard stopped it"}, so the chat shows no line for: ${raw}`,
      );
    if (isServerStopping() || saidByGuard()) {
      dropped();
      return;
    }
    const held = heldDeaths.get(agentId);
    if (held) {
      held.writes.push(write);
      if (held.move.kind === "over") held.move = { kind: "awaited" };
      return;
    }
    const death: HeldDeath = {
      writes: [write],
      move: { kind: "awaited" },
      cancel: afterStopShows(clock, () => {
        heldDeaths.delete(agentId);
        if (isServerStopping()) {
          dropped();
          return;
        }
        if (saidByGuard()) dropped();
        else if (agents.has(agentId))
          for (const w of death.writes)
            guarded(agentId, "the write of a held death line", w);
        // After the lines: the record says what the last of them says, or
        // what the process guard's line said.
        const managed = agents.get(agentId);
        const { move } = death;
        if (move.kind === "made" && managed?.info.state === "error")
          guarded(agentId, "the failure record of a death", () => {
            const failure = failureAfter(managed, "error", move.from);
            if (failure !== (managed.info.failure ?? null))
              deps.updateAgent(agentId, { failure });
          });
      }),
    };
    heldDeaths.set(agentId, death);
  }

  function dropHeldDeathLines(agentId: string): void {
    heldDeaths.get(agentId)?.cancel();
    heldDeaths.delete(agentId);
  }

  function failureAfter(
    managed: ManagedAgent,
    nextState: AgentState,
    from: ErrorMove,
  ) {
    return nextFailure({
      ...from,
      current: managed.info.failure ?? null,
      nextState,
      lastError: managed.lastErrorText ?? null,
      toldOnCard: managed.failureOnCard ?? null,
      now: Date.now(),
    });
  }

  // The failure record that goes with a move to `nextState`: set on entering
  // error, cleared at a real turn start (`ownedBusy`), else the same object.
  // A held death makes its record at the end of its wait, and in a server
  // that stops no error makes one.
  function failureOnMove(
    managed: ManagedAgent,
    nextState: AgentState,
    ownedBusy: boolean,
  ) {
    const current = managed.info.failure ?? null;
    const held = heldDeaths.get(managed.info.id);
    if (held && ownedBusy) held.move = { kind: "over" };
    // A turn the engine runs on its own is no new turn for the record.
    if (
      !ownedBusy &&
      (nextState === "thinking" || nextState === "tool_executing")
    )
      return current;
    const from: ErrorMove = {
      prevState: managed.info.state,
      turnMemberIds: managed.info.turnMemberIds,
    };
    if (nextState === "error") {
      if (isServerStopping()) return current;
      if (held && held.move.kind !== "over") {
        if (held.move.kind === "awaited") held.move = { kind: "made", from };
        return current;
      }
    }
    return failureAfter(managed, nextState, from);
  }

  // Follows a change of an agent's live background list into its saved copy,
  // and says whether the set of tasks changed, which the record must save: a
  // restart or a crash ends that work, and the wake after it names it.
  // A stop ends the work too, by a death or by the engine's own report just
  // before it dies. So a new task is saved at once, and a task that ends
  // leaves the saved copy only when no stop shows.
  function backgroundSetChanged(
    agentId: string,
    changes: Partial<AgentInfo>,
  ): boolean {
    if (!("backgroundTasks" in changes) || stopped || isServerStopping())
      return false;
    const managed = agents.get(agentId);
    if (!managed) return false;
    const live = changes.backgroundTasks ?? [];
    const ended = (managed.savedBackgroundTasks ?? []).filter(
      (s) => !live.some((t) => t.id === s.id),
    );
    if (ended.length === 0) {
      endedBackgroundHolds.get(agentId)?.();
      endedBackgroundHolds.delete(agentId);
    } else if (!endedBackgroundHolds.has(agentId))
      // What ends during a wait shares it: a death after the engine's report
      // starts no new one.
      endedBackgroundHolds.set(
        agentId,
        afterStopShows(clock, () => {
          endedBackgroundHolds.delete(agentId);
          const managed = agents.get(agentId);
          if (!managed || isServerStopping()) return;
          guarded(agentId, "the save of its background work", () => {
            if (saveBackground(managed, managed.info.backgroundTasks ?? []))
              deps.save();
          });
        }),
      );
    return saveBackground(managed, [...live, ...ended]);
  }

  // True when the set of tasks changed.
  function saveBackground(
    managed: ManagedAgent,
    tasks: BackgroundTask[],
  ): boolean {
    const ids = (list: BackgroundTask[]) =>
      list
        .map((t) => t.id)
        .sort()
        .join("\n");
    const before = ids(managed.savedBackgroundTasks ?? []);
    managed.savedBackgroundTasks = tasks.length > 0 ? tasks : null;
    return ids(tasks) !== before;
  }

  // The manager stopped (agent-manager's stop()): what is held goes, and
  // nothing is held after it.
  function stopHolds(): void {
    stopped = true;
    for (const { cancel } of heldDeaths.values()) cancel();
    heldDeaths.clear();
    for (const cancel of endedBackgroundHolds.values()) cancel();
    endedBackgroundHolds.clear();
  }

  return {
    writeUnlessServerStop,
    dropHeldDeathLines,
    failureOnMove,
    backgroundSetChanged,
    stopHolds,
  };
}
