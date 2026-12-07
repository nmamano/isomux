// The dedupe keys of a receiver's queue (ManagedAgent.queueDedupe, saved in
// message-queues.json). A caller's clientMessageId is prefixed with its
// sender, so one sender's key never blocks another sender's send, and no
// caller can name a key of the timers below (internal-docs/
// scheduled-messages-design.md, decision 1).

// A timer's key lives as long as the timer may send again: a scheduled
// message is retried for 24 h past its time (DELIVERY_DEADLINE_MS), and a
// failed save is retried while the process lives.
export const TIMER_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;

export function agentSendKey(senderAgentId: string, key: string): string {
  return `agent:${senderAgentId}:${key}`;
}

export function cronSendKey(cronjobId: string, key: string): string {
  return `cron:${cronjobId}:${key}`;
}

export function scheduledKey(entryId: string): string {
  return `scheduled:${entryId}`;
}

export function limitResumeKey(agentId: string, dueAt: number): string {
  return `limit-resume:${agentId}:${dueAt}`;
}
