// What a copy of the office (task 63490736; design:
// internal-docs/office-move-design.md "The copy") does with each kind of
// credential. A copy is made from a backup, so none of these is in it.
//
// Each id of BACKUP_EXCLUSIONS, BACKEND_CREDENTIAL_PATHS and
// QUARANTINED_FILES has an answer here, and office-copy-units.test.ts fails
// for an id with none:
// - row: what the page "Finish the copy" asks for in its place, or null with
//   the reason.
// - keepFresh: whether the new office keeps its own files of the unit when
//   the copy goes in. True only for what a person entered there before the
//   copy; a file that the server writes for itself goes aside with the rest
//   of the fresh state root.

import type { CopyRowKind } from "../shared/office-copy.ts";

export interface CopyUnit {
  row: CopyRowKind | null;
  /** Why there is no row. Required when row is null. */
  why?: string;
  keepFresh: boolean;
}

const entered = (row: CopyRowKind): CopyUnit => ({ row, keepFresh: true });
const none = (why: string): CopyUnit => ({ row: null, why, keepFresh: false });

export const COPY_UNITS: Readonly<Record<string, CopyUnit>> = {
  // BACKUP_EXCLUSIONS
  "app-runtime-credentials": none("The office makes them again at the start."),
  "container-app-tokens": none("The office makes them again at the start."),
  "personal-environment": entered("variable"),
  "office-environment": entered("variable"),
  "engine-sessions": none(
    "Second names of conversations that are in the copy.",
  ),
  "secret-store": entered("secret"),
  "mail-account": entered("mail"),
  "company-sign-in-secrets": entered("company-sign-in"),
  "unknown-email-key": none("The office makes a new one."),
  "removed-members": none(
    "What a removed member entered. Their restore asks for it again.",
  ),
  "mcp-server-registrations": entered("mcp-server"),
  "codex-shell-snapshots": none("Codex makes them again."),
  "office-move": none("The files of the move itself."),
  "webhook-secrets": { row: "webhook", keepFresh: false },
  "whatsapp-sessions": entered("whatsapp"),
  "discord-bots": entered("discord-bot"),
  "telegram-bots": entered("telegram-bot"),
  "gmail-accounts": none("Each member connects their Gmail again."),
  "pager-discord-webhooks": entered("pager-webhook"),
  "web-push": none("Each device turns its notifications on again."),
  "legacy-tls-key": none("A new office has its own certificate."),
  // BACKEND_CREDENTIAL_PATHS
  "browser-profile": none("Agents sign in again in their own browser."),
  "claude-login": entered("provider"),
  "codex-login": entered("provider"),
  "provider-api-key": entered("provider"),
  "opencode-login": entered("provider"),
  "opencode-mcp-login": entered("mcp-server"),
  // In the copy, without its sign-ins (COPY_CLEAN_UNITS).
  "opencode-database": { row: "provider", keepFresh: false },
  "opencode-database-temp": none("The work file of a start or a backup."),
  "opencode-isomux-config": none("The office writes it again."),
  "opencode-server-record": none("The record of a server that runs."),
  // QUARANTINED_FILES
  "sessions.json": none("Each member signs in to the new office."),
  "api-tokens.json": { row: "api-token", keepFresh: false },
  "invites.json": none("An owner makes new sign-in links."),
  "browser-connections.json": { row: "browser", keepFresh: false },
  "computers.json": { row: "computer", keepFresh: false },
  "company-sign-in/client-secret": entered("company-sign-in"),
  "company-sign-in/refresh-tokens.json": none(
    "Each member signs in with their company account again.",
  ),
};
