// The gate of the six terminal frames of an office socket (terminal_open,
// terminal_input, terminal_resize, terminal_close, terminal_restart,
// terminal_status_request; member-reach.ts WS_REACH): the member of the
// socket, read live, has no pack, reaches the agent's room, and passes the
// agent row of the reach table (an isolated member reaches only their own
// agents). The formal terminals model copies this decision
// (formal/terminals/README.md), and its conformance test calls it.

import type { UserRecord } from "../shared/types.ts";
import type { Identity } from "./identity/index.ts";
import type { GuardDeps } from "./identity/guards.ts";
import { agentReachRefusal } from "./identity/member-reach.ts";

export interface TerminalAccessDeps {
  guard: GuardDeps;
  getUser: (userId: string) => UserRecord | undefined;
}

// An agent that does not exist has no room, so every frame for it is
// refused; the terminal functions do nothing for an unknown agent either.
export function terminalAllowed(
  userId: string,
  agentId: string,
  deps: TerminalAccessDeps,
): boolean {
  const user = deps.getUser(userId);
  if (!user || user.pack) return false;
  const identity: Identity = {
    scope: "user",
    userId,
    role: user.role,
    capabilities: [],
  };
  const roomId = deps.guard.roomIdForAgent(agentId);
  if (roomId === null || !deps.guard.hasRoomAccess(identity, roomId))
    return false;
  return agentReachRefusal(identity, agentId, deps.guard) === null;
}
