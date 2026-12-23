// The process stops of every host of this office (AgentHost.watchProcessStops)
// to the chats they belong to.

import { officeAgentHost } from "./agent-host.ts";
import {
  hostFor,
  onMemberConnected,
  onMemberHostForgotten,
} from "./member-hosts.ts";
import type { ProcessStop } from "./process-guard.ts";

// `member`: whose runner reports it; undefined for the office's own host. A
// member controls their runner, so its word counts for their agents only.
type OnStop = (stop: ProcessStop, member: string | undefined) => void;

const watches = new Map<string, () => void>();
onMemberHostForgotten((userId) => {
  watches.get(userId)?.();
  watches.delete(userId);
});

export function watchProcessStops(onStop: OnStop): () => void {
  const told: OnStop = (stop, member) => {
    try {
      onStop(stop, member);
    } catch (error) {
      console.error("[process-guard] a stop could not be told:", error);
    }
  };
  const office = officeAgentHost().watchProcessStops((stop) =>
    told(stop, undefined),
  );
  const members = onMemberConnected((userId) => {
    // A new connect has a new host.
    watches.get(userId)?.();
    watches.set(
      userId,
      hostFor(userId).watchProcessStops((stop) => told(stop, userId)),
    );
  });
  return () => {
    office();
    members();
    for (const end of watches.values()) end();
    watches.clear();
  };
}
