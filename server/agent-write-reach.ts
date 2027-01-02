// Which agents take the writes of a member with a permission pack, for that
// member's pages: the answers that the send and Send now routes would give.
// It goes out with full_state, and again as agent_reach when it changed.

import type { ServerWebSocket } from "bun";
import type {
  AgentReach,
  AgentWriteReach,
  ServerMessage,
  UserRecord,
} from "../shared/types.ts";
import { agentWriteRefusal } from "./identity/agent-fit.ts";
import type { GuardDeps } from "./identity/guards.ts";
import type { Identity } from "./identity/index.ts";
import { withMemberPack } from "./identity/member-pack.ts";
import type { AgentEvent } from "./internal-types.ts";
import type { OfficeWsData } from "./isomux-office.ts";
import { API_ROUTES } from "./routes/table.ts";
import type { WsPushKind } from "./ws-push-area.ts";

function routeOf(opId: string) {
  const route = API_ROUTES.find((r) => r.opId === opId);
  if (!route) throw new Error(`${opId} is missing from API_ROUTES`);
  return route;
}

// Empty for an identity with no pack, and for one that may write to no agent.
export function agentReachOf(
  identity: Identity,
  agentIds: Iterable<string>,
  deps: GuardDeps,
): AgentReach {
  if (identity.memberPack?.pack.areas.agents !== "write") return {};
  // Send now takes no reply; a send does (RouteTokenArea.reply).
  const full = routeOf("agents.sendNow");
  const reply = routeOf("agents.sendMessage");
  const reach: Record<string, AgentWriteReach> = {};
  for (const id of agentIds) {
    const takes = (route: typeof full) =>
      agentWriteRefusal(identity, route, { id }, null, deps) === null;
    if (!takes(full)) reach[id] = takes(reply) ? "reply" : "none";
  }
  return reach;
}

// Whether the event can change what an agent takes, or who sees it.
export function movesAgentReach(event: AgentEvent): boolean {
  if (event.type === "agent_added" || event.type === "agent_removed")
    return true;
  return (
    event.type === "agent_updated" &&
    ("access" in event.changes ||
      "userId" in event.changes ||
      "roomId" in event.changes)
  );
}

export interface AgentReachPushDeps {
  browsers: ReadonlySet<ServerWebSocket<OfficeWsData>>;
  guardDeps: () => GuardDeps;
  userById: (userId: string) => UserRecord | undefined;
  // The agents in the rooms that the session's member sees.
  visibleAgentIds: (session: OfficeWsData["session"]) => string[];
  // The member may reply to the agent from now on (agent-manager.ts).
  recordMemberHeardFrom: (userId: string, agentId: string) => void;
  officeSend: (
    ws: ServerWebSocket<OfficeWsData>,
    kind: WsPushKind,
    data: string,
  ) => void;
}

export function createAgentReachPush(deps: AgentReachPushDeps) {
  // What each socket got last, as JSON.
  const sent = new WeakMap<ServerWebSocket<OfficeWsData>, string>();
  // The members to look at again, or every member.
  let waiting: Set<string> | "all" | null = null;

  function reachFor(
    { userId }: OfficeWsData["session"],
    agentIds: () => Iterable<string>,
  ): AgentReach {
    const user = deps.userById(userId);
    if (!user) return {};
    const identity = withMemberPack(
      { scope: "user", userId, role: user.role, capabilities: [] },
      deps.userById,
    );
    return identity.memberPack
      ? agentReachOf(identity, agentIds(), deps.guardDeps())
      : {};
  }

  // The map for a full_state that goes to `ws` now.
  function forFullState(
    ws: ServerWebSocket<OfficeWsData>,
    agentIds: string[],
  ): { agentReach?: AgentReach } {
    const reach = reachFor(ws.data.session, () => agentIds);
    sent.set(ws, JSON.stringify(reach));
    return Object.keys(reach).length > 0 ? { agentReach: reach } : {};
  }

  function push(members: Set<string> | "all"): void {
    const byMember = new Map<string, { json: string; frame: string }>();
    for (const ws of deps.browsers) {
      const { session } = ws.data;
      const last = sent.get(ws);
      // No full_state yet: it will have the map.
      if (last === undefined) continue;
      if (members !== "all" && !members.has(session.userId)) continue;
      let now = byMember.get(session.userId);
      if (!now) {
        const reach = reachFor(session, () => deps.visibleAgentIds(session));
        now = {
          json: JSON.stringify(reach),
          frame: JSON.stringify({
            type: "agent_reach",
            reach,
          } satisfies ServerMessage),
        };
        byMember.set(session.userId, now);
      }
      if (now.json === last) continue;
      sent.set(ws, now.json);
      deps.officeSend(ws, "agent_reach", now.frame);
    }
  }

  // Something the rule reads changed, for this member or for all: one look
  // after the current step, so its own frames go first.
  function refresh(userId?: string): void {
    const scheduled = waiting !== null;
    if (userId === undefined || waiting === "all") waiting = "all";
    else waiting = (waiting ?? new Set<string>()).add(userId);
    if (scheduled) return;
    queueMicrotask(() => {
      const members = waiting;
      waiting = null;
      try {
        if (members) push(members);
      } catch (err) {
        console.error("[agent-reach] the pages were not told:", err);
      }
    });
  }

  // The agent opened an ask to the member.
  function recordHeardFrom(userId: string, agentId: string): void {
    deps.recordMemberHeardFrom(userId, agentId);
    refresh(userId);
  }

  return { forFullState, refresh, recordHeardFrom };
}
