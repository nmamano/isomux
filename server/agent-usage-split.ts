// An agent's usage split (server/usage-split.ts) on its sessions.json ledger.
import { accumulateSessionUsage, loadSessionsMap } from "./persistence.ts";
import type { NormalizedEvent, TokenUsage } from "./backends/types.ts";
import {
  splitTrackerFor,
  turnStarterOf,
  writeWithSplit,
  type SplitTracker,
} from "./usage-split.ts";

type Agent = {
  info: { id: string };
  sessionManager: { sessionId: string | null };
};

// The tracker of the session the agent runs now.
export function agentSplitTracker(managed: Agent): SplitTracker {
  const agentId = managed.info.id;
  return splitTrackerFor(
    managed,
    managed.sessionManager.sessionId,
    (sid) => loadSessionsMap(agentId)[sid]?.split?.context,
    agentId,
  );
}

// A usage report's ledger write (rule: session-usage.ts) for the agent's
// current session, with the split of the turn's starter.
export function accumulateAgentUsage(
  managed: Agent,
  tokens: TokenUsage,
  cost: number,
  accounting?: { costMode?: "turn"; usageId?: string },
): void {
  const agentId = managed.info.id;
  const sessionId = managed.sessionManager.sessionId;
  if (!sessionId) return;
  const tracker = agentSplitTracker(managed);
  writeWithSplit(tracker, agentId, turnStarterOf(managed), (split) =>
    accumulateSessionUsage(agentId, sessionId, tokens, cost, accounting, split),
  );
}

// The same for the usage a turn's end reports.
export function accumulateTurnUsage(
  managed: Agent,
  end: Extract<NormalizedEvent, { kind: "turn_completed" }>,
): void {
  if (!end.usage) return;
  accumulateAgentUsage(managed, end.usage, end.cost ?? 0, {
    costMode: end.costMode,
    usageId: end.usageId,
  });
}
