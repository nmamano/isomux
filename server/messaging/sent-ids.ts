// The ids of what went out through a messaging app, per member: the reply
// drafts whose reply went out, and WhatsApp's own message ids. They are on
// disk, in the member's sent ring. A message that went out is sent, also when
// that write fails (task e7402e43): the ids then wait in memory, so a second
// Send still posts nothing, and the next add saves them. A restart loses the
// ids that wait; an ask then still has its messaging.mayHaveGoneOut mark.

import type { IdRing } from "../whatsapp/routes-store.ts";

export interface SentIds {
  // The member's sent ids as they are now: on disk, or waiting in memory. A
  // ring that cannot be opened throws from has(): never "not sent".
  of(userId: string): Pick<IdRing, "has">;
  // Never throws: the message went out.
  add(userId: string, ids: readonly string[]): void;
}

export function createSentIds(
  app: string,
  open: (userId: string) => IdRing,
): SentIds {
  // The ids whose write failed, by member.
  const waiting = new Map<string, Set<string>>();

  return {
    of(userId) {
      let ring: IdRing | undefined;
      return {
        has: (id) =>
          waiting.get(userId)?.has(id) === true ||
          (ring ??= open(userId)).has(id),
      };
    },
    add(userId, ids) {
      const unsaved = new Set([...(waiting.get(userId) ?? []), ...ids]);
      try {
        // Opened now: a ring from before the send can lack another Send's id.
        const ring = open(userId);
        for (const id of unsaved) ring.add(id);
        waiting.delete(userId);
      } catch (error) {
        waiting.set(userId, unsaved);
        // The code only: the error's message can hold a path or an id.
        const code = (error as NodeJS.ErrnoException | null)?.code;
        console.error(
          `[${app}] a sent message was not saved in the sent list (${code ?? "error"})`,
        );
      }
    },
  };
}
