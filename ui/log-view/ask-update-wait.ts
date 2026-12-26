// How an ask card waits for the agent's edit, and the scroll to its banner.

import type { AgentState } from "../../shared/types.ts";

// A card that waits for the agent's edit in place (a rewrite, or the rule at
// the rule stage) shows "Updating" and is frozen. A minute after the request,
// while the asking agent is not thinking or running a tool, the wait is
// stalled: the banner says the update has not come and the card is unfrozen;
// the banner keeps Undo and Don't save, the member's way out. The agent may
// still wait for something, such as another agent's answer, or the update may
// never land. An agent the store does not have counts as not thinking or
// running a tool; nothing is stalled while the store is disconnected.
export const UPDATE_STALL_MS = 60_000;
type UpdateWait = "none" | "updating" | "stalled";
export function updateWait(
  waiting: boolean,
  pastMark: boolean,
  agentState: AgentState | undefined,
  connected: boolean,
): UpdateWait {
  if (!waiting) return "none";
  const working = agentState === "thinking" || agentState === "tool_executing";
  return pastMark && connected && !working ? "stalled" : "updating";
}

// The member's own Rewrite or answer with automate, sent from the bottom of
// a long card, brings the banner at its top: the banner is scrolled into view
// once (task d6f3d315). Not for a banner another device or tab brought. The
// arm is kept by ask id, not in the card: the card that draws the banner may
// not be the one that sent (the Inbox's pin closed while its answer was
// held). An arm older than the stall mark is dropped.
const bannerArms = new Map<string, number>();
export function armBannerFor(askId: string) {
  bannerArms.set(askId, Date.now());
}
export function takeBannerArm(askId: string): boolean {
  const at = bannerArms.get(askId);
  if (at === undefined) return false;
  bannerArms.delete(askId);
  return Date.now() - at <= UPDATE_STALL_MS;
}
