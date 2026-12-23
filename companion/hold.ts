// Which agent has this computer: one agent at a time, for the whole computer
// (internal-docs/computer-use.md, One agent at a time). In memory only, so a
// restart of the companion ends the hold.
import type { ComputerAgent, ComputerCall } from "../shared/computer-protocol";

// An agent has the computer while one of its calls runs, and for this long
// after its last call ended: it thinks between two actions.
export const HOLD_IDLE_MS = 60_000;

export interface Hold {
  // Another agent has the computer: its name, and the time until it can be
  // free. Undefined when this agent can take it.
  busy(agent: ComputerAgent): { name: string; freeInMs: number } | undefined;
  // This call's agent has the computer now; only when busy() is undefined.
  // True when the last one was another agent.
  take(call: ComputerCall): boolean;
  // The call ended. A call that never took the computer changes nothing.
  end(call: ComputerCall): void;
}

export function createHold(now: () => number = () => performance.now()): Hold {
  // The last agent that took the computer, its calls that run now, and when
  // the last of them ended.
  let last:
    | { agent: ComputerAgent; running: Set<ComputerCall>; endedAt: number }
    | undefined;
  return {
    busy(agent) {
      if (!last || last.agent.id === agent.id) return undefined;
      const freeInMs = last.running.size
        ? HOLD_IDLE_MS
        : last.endedAt + HOLD_IDLE_MS - now();
      return freeInMs > 0 ? { name: last.agent.name, freeInMs } : undefined;
    },
    take(call) {
      const { id, name } = call.agent;
      const handover = last !== undefined && last.agent.id !== id;
      if (!last || handover)
        last = { agent: { id, name }, running: new Set(), endedAt: now() };
      last.agent.name = name;
      last.running.add(call);
      return handover;
    },
    end(call) {
      if (last?.running.delete(call)) last.endedAt = now();
    },
  };
}
