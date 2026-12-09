// OpenCode's free usage limit, office-wide. OpenCode keeps that limit per
// network, so one refusal on any agent, a topic one-shot or the boot check
// stands for the whole office. The Model providers tab reads it
// (GET /api/me/opencode). In memory only, like each agent's own mark.

import type { AgentInfo } from "../shared/types.ts";
import { OPENCODE_FALLBACK_RETRY_MS } from "./provider-fallback.ts";

export interface OpenCodeFreeLimit {
  // A free-limit refusal now.
  record(): void;
  // The latest refusal while it is younger than OPENCODE_FALLBACK_RETRY_MS,
  // else null.
  since(): number | null;
}

export function createOpenCodeFreeLimit(clock: {
  now(): number;
}): OpenCodeFreeLimit {
  let latest: number | null = null;
  return {
    record() {
      const now = clock.now();
      if (latest === null || now > latest) latest = now;
    },
    since() {
      if (latest === null) return null;
      return clock.now() - latest < OPENCODE_FALLBACK_RETRY_MS ? latest : null;
    },
  };
}

// The cards under a free-limit notice or a failed turn on an agent the office
// seeded on a free model (the Receptionist, the Free Welcome Agent): its owner
// switches it to Claude or Codex, or signs in to one first.
export function freeModelSignInCards(
  info: Pick<AgentInfo, "agentType" | "officeFreeModel"> | undefined,
): { providerLogins?: ("claude" | "codex")[] } {
  return info?.agentType === "opencode" && info.officeFreeModel !== undefined
    ? { providerLogins: ["claude", "codex"] }
    : {};
}
