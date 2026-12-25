// The metadata of the chat entry that shows a member's typed command.

import type { LogEntryMetadata } from "../shared/types.ts";

// The office answers the command itself, or refuses it: no turn starts.
// attemptId: the clientMessageId of the send.
export function officeAnsweredMeta(
  username?: string,
  device?: string,
  attemptId?: string,
): LogEntryMetadata {
  return {
    ...(username ? { username } : {}),
    ...(device ? { device } : {}),
    ...(attemptId ? { clientMessageId: attemptId } : {}),
    starts: "nothing",
  };
}
