// The names of what an agent may do in a chat, on the Messages page and on the
// ask cards that route a chat.

import type { PlainMessageKey } from "../shared/i18n/translate.ts";
import type { MessagingRight } from "../shared/messaging.ts";

export const RIGHT_LABEL: Record<MessagingRight, PlainMessageKey> = {
  read: "integrations.messages.right.read",
  draft: "integrations.messages.right.draft",
  auto: "integrations.messages.right.auto",
};
