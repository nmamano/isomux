// The event messages_changed: the member's message log or the state of their
// sources changed, so an open Messages page reads them again. It carries
// nothing. The first change of a member goes out at once, then at most one
// event each MESSAGES_CHANGED_MS, with a last one after a burst.

export const MESSAGES_CHANGED_MS = 1_000;

export interface MessagesChangedDeps {
  emit(userId: string): void;
  clock: {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

export interface MessagesChanged {
  // Never throws.
  changed(userId: string): void;
  // The server stops: no event after it.
  stop(): void;
}

export function createMessagesChanged(
  deps: MessagesChangedDeps,
): MessagesChanged {
  const { clock } = deps;
  // When each member's last event went out, and the timer of the next one.
  const members = new Map<string, { sentAt: number; timer?: unknown }>();
  let stopped = false;

  function send(userId: string): void {
    members.set(userId, { sentAt: clock.now() });
    try {
      deps.emit(userId);
    } catch (err) {
      console.error("[messages] messages_changed was not sent:", err);
    }
  }

  return {
    changed(userId) {
      if (stopped) return;
      const member = members.get(userId);
      if (member?.timer !== undefined) return;
      const wait = member
        ? member.sentAt + MESSAGES_CHANGED_MS - clock.now()
        : 0;
      if (member && wait > 0)
        member.timer = clock.setTimeout(() => send(userId), wait);
      else send(userId);
    },

    stop() {
      stopped = true;
      for (const { timer } of members.values())
        if (timer !== undefined) clock.clearTimeout(timer);
      members.clear();
    },
  };
}
