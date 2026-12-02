// When the office releases an idle agent's engine process (agent-manager's
// sweepIdleAgents). The system prompt names both times to agents.
// prepareRelease serves every release that closes a live session.

import type { ManagedAgent } from "./internal-types.ts";
import type { ReleaseReason } from "./session-manager.ts";

// 1 h: the Claude prompt cache lasts at most 1 h, so a session idle longer
// pays a full prompt read on its next message, live or not. A resume costs
// little on top: over 21 days of logs (2026-11-05), the first output after
// a wake from eviction came a median 6.1 s after the message, against 5.7 s
// for a live session idle 65-115 min. The sweep runs every minute
// (isomux-office.ts), so an agent goes 60-61 min after its last activity.
export const IDLE_EVICT_MS = 60 * 60_000;

// A session that runs background work (AgentInfo.backgroundTasks: agents,
// commands, Monitors, workflows) keeps its process up to 6 h after its last
// activity, so a build or a watcher outlives the 1 h release. Past that it
// goes like any idle session: a task whose end never arrives does not pin the
// process for ever. Background events stamp no activity, so they cannot
// extend the hold; only a turn can. One exception: on Claude, the end of a
// task with no owned turn stamps it, since a turn of the engine's own follows.
export const BACKGROUND_HOLD_MS = 6 * 60 * 60_000;

// A turn the engine runs on its own, with no isomux-owned turn: Claude starts
// one when background work ends. Only turn activity opens it (assistant text,
// thinking, tool calls and results, file views), never a background
// subagent's events. openTools holds the tool calls with no result yet.
export interface EngineTurn {
  lastEventAt: number;
  openTools: Set<string>;
}

// Whether an engine turn keeps its process from a release (the idle sweep,
// an environment change). An open tool call holds it up to
// BACKGROUND_HOLD_MS after the turn's last event, so a call whose result
// never comes cannot pin the process for ever; with no open call it holds
// no longer than ordinary idleness.
export function engineTurnHoldsRelease(
  turn: EngineTurn | null,
  now: number,
): boolean {
  if (!turn) return false;
  const holdMs = turn.openTools.size > 0 ? BACKGROUND_HOLD_MS : IDLE_EVICT_MS;
  return now - turn.lastEventAt < holdMs;
}

// Call right before a release closes a live session (the idle sweep, an
// environment change, an account switch). Returns the release reason to hand
// the close: an environment change the process still waited on wins over
// `reason`, so the wake after it says so. It also names the background work
// the close ends; read it here, because the close clears the list.
export function prepareRelease(
  managed: Pick<
    ManagedAgent,
    | "sessionManager"
    | "releasedBackgroundTasks"
    | "info"
    | "engineTurn"
    | "releaseCutTool"
  >,
  reason: "idle" | "env",
): ReleaseReason {
  if ((managed.engineTurn?.openTools.size ?? 0) > 0)
    managed.releaseCutTool = true;
  managed.releasedBackgroundTasks = managed.info.backgroundTasks?.length
    ? managed.info.backgroundTasks
    : null;
  return managed.sessionManager.envStale ? "env" : reason;
}
