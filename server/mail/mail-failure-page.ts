// The owners' page when 3 mails in a row failed (task 3be8a01f): an office
// page with no agent, like the sign-in link renewal page. One open page per
// owner; a repeat streak rings nobody again while it is open.

import type { AskStore } from "../asks.ts";
import { listUsers } from "../users.ts";

export const MAIL_OFFICE = { feature: "mail", name: "Mail" } as const;
export const MAIL_FAILURE_PAGE_KEY = "mail:failures";

// Never throws: a failed page must not break the send that reported it.
export function openMailFailurePage(
  store: AskStore | undefined,
  lastError: string,
): void {
  if (!store) return;
  const prompt =
    `Isomux could not send mail\n\n` +
    `The last 3 mails failed, so sign-in emails do not arrive. ` +
    `Check the mail account in Settings > Office > Mail.\n\n` +
    `Last error: ${lastError}`;
  for (const owner of listUsers().filter((u) => u.role === "owner")) {
    try {
      const source = {
        kind: "office" as const,
        feature: MAIL_OFFICE.feature,
        memberUserId: owner.id,
      };
      if (store.openPaged(source, MAIL_FAILURE_PAGE_KEY)) continue;
      const made = store.create({
        agentId: "",
        memberUserId: owner.id,
        office: { ...MAIL_OFFICE },
        prompt,
        priority: "P1",
        page: { recipients: [owner.id], key: MAIL_FAILURE_PAGE_KEY },
      });
      if (!made.ok)
        console.error(`[mail] failed-mail page not opened: ${made.code}`);
    } catch {
      console.error("[mail] failed-mail page could not be opened");
    }
  }
}
