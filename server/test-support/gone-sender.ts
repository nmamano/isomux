// A test that enqueues from an agent it never spawned stands for a killed
// agent: this writes the record kill() leaves in the agent history (at
// Standard, with no manager). The pack rule refuses an agent sender with
// neither a live token nor such a record (message-queue.ts
// agentSendDoesNotFit). Call it after the state root is reset.
import { loadAgentHistory, saveAgentHistory } from "../persistence.ts";

export function recordGoneSender(agentId: string, name = agentId): void {
  saveAgentHistory({
    ...loadAgentHistory(),
    [agentId]: { name, lastRoomId: "", lastRoomName: "", killedAt: 0 },
  });
}
