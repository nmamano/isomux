// What the chat and the agent read after the process guard stopped a session
// (process-guard.ts), and who hears of it.

import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import { parseProcessMarker, type ProcessStop } from "./process-guard.ts";

// The engine dies with its session, a moment after the stop: its own death
// lines in this time say nothing more.
export const PROCESS_STOP_DEATH_MS = 30_000;

export function processStopLine({
  scope,
  processes,
  threads,
}: ProcessStop): LogMessage {
  return msg(`systemEntries.processLimit.${scope}`, { processes, threads });
}

// Before the agent's next message, once: it does not see the chat's line, and
// a resumed agent would start the same work again.
export function processStopNote({ processes, threads }: ProcessStop): string {
  return `[Isomux: Isomux stopped the processes of your session because there were too many at once: ${processes} processes with ${threads} threads. A tool call cut short may have done partial work: check its effects before you continue. Do not start the same work again unchanged: find what started so many processes, or run fewer at once.]`;
}

// The agents and runs whose chat gets the line. A shared server names no
// owner of its own but the key that its sessions registered under.
export function processStopOwners(
  stop: ProcessStop,
  sessionsOnServer: (key: string) => string[],
): string[] {
  const marker = parseProcessMarker(stop.marker);
  if (!marker?.owner) return [];
  return marker.kind === "server"
    ? sessionsOnServer(marker.owner)
    : [marker.owner];
}
