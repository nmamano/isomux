// The page that an ask from the office itself sends its member to, as an ask
// link (shared/office-links.ts). Derived from the ask's source and page key
// on the wire (ask-wire.ts), never stored: isAskEntry refuses a stored link on
// an ask with no agent, and an older release sets the whole asks file aside
// for one.

import type { AskEntry } from "../shared/types.ts";
import { BACKUPS_OFFICE } from "./backup-space-page.ts";
import { DISK_SPACE_OFFICE } from "./disk-space-warning.ts";
import { CLAUDE_SIGN_IN_OFFICE } from "./claude-sign-in-end.ts";
import {
  COMPANY_SIGN_IN_OFFICE,
  SEATS_CARD_KEY,
} from "./company-sign-in/card-keys.ts";
import { MCP_SIGN_IN_OFFICE } from "./mcp-sign-in-lost.ts";
import { OPENCODE_KEY_OFFICE } from "./opencode-outages.ts";
import {
  MAIL_FAILURE_PAGE_KEY,
  MAIL_OFFICE,
} from "./mail/mail-failure-page.ts";

/** The link of an office ask, or null when its text names no page. */
export function officeAskLink({
  office,
  page,
}: Pick<AskEntry, "office" | "page">): string | null {
  switch (office?.feature) {
    case "webhooks":
      return "/automations/webhooks";
    case "schedules":
      return "/automations/runs";
    case "whatsapp":
    case "discord":
    case "telegram":
      return "/integrations/messages";
    case BACKUPS_OFFICE.feature:
    case DISK_SPACE_OFFICE.feature:
      return "/settings/storage";
    case CLAUDE_SIGN_IN_OFFICE.feature:
      return "/integrations/providers";
    case MCP_SIGN_IN_OFFICE.feature:
      return "/integrations/mcp";
    case OPENCODE_KEY_OFFICE.feature:
      return "/integrations/variables";
    case COMPANY_SIGN_IN_OFFICE.feature:
      return page?.key === SEATS_CARD_KEY
        ? "/settings/enterprise"
        : "/settings/sign-in";
    // The daily limit ask of the same source names no page.
    case MAIL_OFFICE.feature:
      return page?.key === MAIL_FAILURE_PAGE_KEY ? "/settings/mail" : null;
    default:
      return null;
  }
}
