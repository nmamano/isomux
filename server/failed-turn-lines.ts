// The chat lines of a failed turn, and the second try after it
// (agent-manager.ts recoverQueueAfterFailedTurn). When the second try fails
// the same way, the member reads each line once: a line that the first try
// wrote is hidden, as long as nothing new came into the chat since the second
// try began. Its first copy shows at once, before the second try starts.
import type { LogText } from "../shared/i18n/log-message.ts";
import type { ManagedAgent } from "./internal-types.ts";

// One chat line about a failed turn: its error, or a hint about it.
export interface FailureLine {
  kind: "error" | "system";
  text: LogText;
  metadata?: Record<string, unknown>;
}

// The second try of a failure streak. "none": not used yet; a completed turn
// or an incoming message that claims the recovery goes back to it. "running":
// `told` is what the first try's failure lines say, `chatEnd` the last chat
// entry when the second try began. "used": it ended, or it is not wanted.
export type FailedTurnRecovery =
  | { kind: "none" }
  | { kind: "running"; told: readonly string[]; chatEnd: string | null }
  | { kind: "used" };

export interface FailedTurnLinesDeps {
  agents: ReadonlyMap<string, ManagedAgent>;
  // stop-holds.ts: writes now, or after the wait in which a server stop shows.
  writeUnlessServerStop: (
    agentId: string,
    raw: string,
    write: () => void,
  ) => void;
  addLogEntry: (
    agentId: string,
    kind: FailureLine["kind"],
    text: LogText,
    metadata?: Record<string, unknown>,
  ) => void;
  lastEntryId: (agentId: string) => string | null;
  // What the office keeps about a turn's failure besides its chat line.
  noteFailure: (managed: ManagedAgent, line: FailureLine) => void;
}

const saidBy = (line: FailureLine): string =>
  JSON.stringify([line.kind, line.text, line.metadata ?? null]);

export function createFailedTurnLines(deps: FailedTurnLinesDeps) {
  // Every failure line of a turn goes through here. `raw`: the failure in the
  // engine's words. A line can be held and written after its turn, so the turn
  // and the second try are those of the call.
  function writeFailureLine(
    agentId: string,
    raw: string,
    line: FailureLine,
  ): void {
    const managed = deps.agents.get(agentId);
    const said = saidBy(line);
    const ofTurn = managed?.turnFlags.failureLines;
    const recovery = managed?.failedTurnRecovery;
    deps.writeUnlessServerStop(agentId, raw, () => {
      ofTurn?.push(said);
      if (
        managed &&
        recovery?.kind === "running" &&
        recovery.chatEnd === deps.lastEntryId(agentId) &&
        recovery.told.includes(said)
      ) {
        console.log(
          `[resume] agent ${agentId}: the second try ended as the first one did; the chat has its line already`,
        );
        deps.noteFailure(managed, line);
        return;
      }
      deps.addLogEntry(agentId, line.kind, line.text, line.metadata);
    });
  }

  return { writeFailureLine };
}

// The state of a second try that begins now, after the turn that failed.
export function secondTry(
  managed: ManagedAgent,
  chatEnd: string | null,
): FailedTurnRecovery {
  return {
    kind: "running",
    told: [...managed.turnFlags.failureLines],
    chatEnd,
  };
}

// The second try `recovery` ended; no-op when that is not the agent's running
// one. The flush that runs it calls this when it ends: a failed turn hands in
// its lines before the flush that waits for it goes on, and the flush's own
// catch hands in the last one. A line handed in later (a refused free model,
// which first looks for another one) shows: twice is better than silence.
export function endSecondTry(
  managed: ManagedAgent,
  recovery: FailedTurnRecovery | undefined,
): void {
  if (recovery?.kind === "running" && managed.failedTurnRecovery === recovery)
    managed.failedTurnRecovery = { kind: "used" };
}
