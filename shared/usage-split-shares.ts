// The percentages the usage view and /isomux-usage show for a usage split
// (server/usage-split.ts). Each is a share of the split's own totals (the
// tokens of the turns it counted), not of the lifetime usage: turns before the
// split existed have none. An estimate over 100 shows as 100. Null: nothing
// to share.
import type { TurnStarter, UsageSplitWire } from "./contract-shapes.ts";

export const TURN_STARTER_ORDER: readonly TurnStarter[] = [
  "member",
  "agent",
  "schedule",
  "outside",
  "office",
];

export interface UsageSplitShares {
  officeIn: number | null;
  officeOut: number | null;
  messagesIn: number | null;
  messagesOut: number | null;
  // Of the tokens, in and out.
  startedBy: Record<TurnStarter, number | null>;
}

function share(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((part / whole) * 100)));
}

export function usageSplitShares(split: UsageSplitWire): UsageSplitShares {
  let totalIn = 0;
  let totalOut = 0;
  for (const s of TURN_STARTER_ORDER) {
    totalIn += split.startedBy[s].in;
    totalOut += split.startedBy[s].out;
  }
  const startedBy = {} as UsageSplitShares["startedBy"];
  for (const s of TURN_STARTER_ORDER) {
    const by = split.startedBy[s];
    startedBy[s] = share(by.in + by.out, totalIn + totalOut);
  }
  return {
    officeIn: share(split.office.in, totalIn),
    officeOut: share(split.office.out, totalOut),
    messagesIn: share(split.agentMessages.in, totalIn),
    messagesOut: share(split.agentMessages.out, totalOut),
    startedBy,
  };
}
