// The kills under way, by agent. A kill is under way from the step that takes
// the agent out of the live map until its old session has ended, the browsers
// have heard of the kill and its key files are gone. A revive waits for it
// (formal/lifecycle/Seats.tla, JOIN_WAITS). Bounded: 15 s for the session
// (CONSUMER_DRAIN_TIMEOUT_MS), then 60 s for the files when a member's runner
// does not answer (FS_TIMEOUT_MS).

export function createEndingKills() {
  const ending = new Map<string, Promise<void>>();
  return {
    // Marks a kill as under way. The caller calls what this returns on every
    // path: the kill is over when `last` is settled.
    begin(agentId: string): (last?: Promise<unknown>) => void {
      const over = Promise.withResolvers<void>();
      ending.set(agentId, over.promise);
      return (last) => {
        void Promise.allSettled([last]).then(() => {
          ending.delete(agentId);
          over.resolve();
        });
      };
    },
    // The end of the agent's kill, while one is under way.
    of: (agentId: string): Promise<void> | undefined => ending.get(agentId),
  };
}
