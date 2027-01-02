// Whether the signed-in member may use an area at a level (task 134b8f77): an
// owner and a member with no permission pack may use every area; a pack holder
// only the areas the pack gives at that level or above. UI only: the server
// enforces the pack on every route and push.

import type {
  ApiTokenAccess,
  ApiTokenArea,
} from "../../shared/api-token-limits.ts";
import type { AgentReach, UserRecord } from "../../shared/types.ts";
import { useAppState } from "../store.tsx";
import { useSelfUser } from "./useSelfUser.ts";

export function canUse(
  self: Pick<UserRecord, "role" | "pack"> | null,
  area: ApiTokenArea,
  level: ApiTokenAccess,
): boolean {
  const pack = self?.role === "member" ? self.pack : undefined;
  if (!pack) return true;
  const own = pack.areas[area];
  return own === "write" || (own === "read" && level === "read");
}

export function useCan(area: ApiTokenArea, level: ApiTokenAccess): boolean {
  return canUse(useSelfUser(), area, level);
}

// Whether the signed-in member has a permission pack.
export function useHasPack(): boolean {
  const self = useSelfUser();
  const { sessionContext } = useAppState();
  return sessionContext?.role === "member" && !!self?.pack;
}

// Whether the signed-in member may create a room: anyone but a member with a
// permission pack, whatever areas the pack gives (rooms.create refuses every
// pack). Every door that creates a room reads this.
export function createsRooms(
  self: Pick<UserRecord, "role" | "pack"> | null,
): boolean {
  return !(self?.role === "member" && self.pack);
}

export function useCreatesRooms(): boolean {
  return createsRooms(useSelfUser());
}

// What the signed-in member may send an agent: everything; only a reply (a
// message, a stop, a waiting message taken back); nothing, because the agent
// is outside their access; or nothing to any agent.
export type AgentWrite = "all" | "reply" | "outside" | "off";

// `mayWrite`: the member may write to agents at all. No answer of the server
// for the agent counts as "all", so nothing is off while it loads.
export function agentWriteOf(
  mayWrite: boolean,
  reach: AgentReach,
  agentId: string,
): AgentWrite {
  if (!mayWrite) return "off";
  const answer = reach[agentId];
  if (answer === undefined) return "all";
  return answer === "reply" ? "reply" : "outside";
}

export function useAgentWrite(agentId: string): AgentWrite {
  const mayWrite = useCan("agents", "write");
  return agentWriteOf(mayWrite, useAppState().agentReach, agentId);
}

// Whether a message reaches the agent.
export function takesMessage(write: AgentWrite): boolean {
  return write === "all" || write === "reply";
}
