// Finds turn ends in the agent event stream for the turn-end push: the same
// rule as the browser's Unread badge and turn-end sound (ui/store-reducer.ts,
// shared/turn-end.ts). A state change from working to an attention state
// notifies the members who started the turn.
//
// A permission wait is not a turn end here: it rings as an ask does
// (server/ask-rings.ts), so onPermissionWait tells of it.
//
// LEAF: the agent lookup and the hand-off are injected.

import type { AgentEvent } from "./internal-types.ts";
import type { PermissionWait } from "./ask-rings.ts";
import type { PendingPromptKind } from "../shared/types.ts";
import { turnEndMembers } from "../shared/turn-end.ts";

export interface TurnEndAgent {
  id: string;
  name: string;
  roomId: string | null;
}

export function createTurnEndWatch(deps: {
  // The agent as it is now, or null when it is gone.
  agent: (agentId: string) =>
    | (TurnEndAgent & {
        turnMemberIds?: readonly string[];
        pendingPrompt?: PendingPromptKind | null;
      })
    | null;
  onTurnEnd: (agent: TurnEndAgent & { memberIds: readonly string[] }) => void;
  // The agent began to wait for a permission answer, waits for another one,
  // or (null) waits for none.
  onPermissionWait?: (agentId: string, wait: PermissionWait | null) => void;
}) {
  // The last state seen per agent. An agent not seen yet has no turn to end.
  const last = new Map<string, string>();
  // The open permission card per agent.
  const cards = new Map<string, string>();

  const tellWait = (agentId: string) => {
    if (!deps.onPermissionWait) return;
    const agent = deps.agent(agentId);
    deps.onPermissionWait(
      agentId,
      agent?.pendingPrompt === "permission"
        ? {
            agentName: agent.name,
            roomId: agent.roomId,
            interactionId: cards.get(agentId) ?? null,
            memberIds: [...(agent.turnMemberIds ?? [])],
          }
        : null,
    );
  };

  return {
    observe(event: AgentEvent): void {
      if (event.type === "agent_removed") {
        last.delete(event.agentId);
        cards.delete(event.agentId);
        deps.onPermissionWait?.(event.agentId, null);
        return;
      }
      if (event.type === "interaction_added") {
        const { id, agentId, kind } = event.interaction;
        if (kind !== "permission") return;
        cards.set(agentId, id);
        tellWait(agentId);
        return;
      }
      if (event.type === "interaction_removed") {
        if (cards.get(event.agentId) !== event.interactionId) return;
        cards.delete(event.agentId);
        tellWait(event.agentId);
        return;
      }
      if (event.type !== "agent_updated") return;
      if (event.changes.pendingPrompt !== undefined) tellWait(event.agentId);
      const next = event.changes.state;
      if (next === undefined) return;
      const prevState = last.get(event.agentId);
      last.set(event.agentId, next);
      if (prevState === undefined) return;
      const agent = deps.agent(event.agentId);
      if (!agent) return;
      // updateState (server/agent-manager.ts) sets pendingPrompt before the
      // state, so at a permission wait the live agent already carries it.
      if (
        next === "waiting_for_response" &&
        agent.pendingPrompt === "permission"
      )
        return;
      // The update changed only the state, so the agent's members are the
      // ones it had before.
      const prev = { state: prevState, turnMemberIds: agent.turnMemberIds };
      const memberIds = turnEndMembers(prev, next);
      if (memberIds.length === 0) return;
      deps.onTurnEnd({
        id: agent.id,
        name: agent.name,
        roomId: agent.roomId,
        memberIds,
      });
    },
  };
}
