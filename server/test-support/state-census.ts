// What each entry of the state root gives access to. access-ends.test.ts
// compares the list with what a lock and a backup do to each entry, and fails
// when its office, which holds every kind of access, wrote an entry that has no
// name here: say which kind it holds (server/access-ends.ts), or null for none.
// The tests of other features do not check it.

import { readdirSync } from "node:fs";
import type { AccessKind } from "../access-ends.ts";

export const STATE_ENTRIES: Record<string, readonly AccessKind[] | null> = {
  // Ways into the office.
  "sessions.json": ["session"],
  "app-sessions.json": ["app-session"],
  "invites.json": [
    "sign-in-link",
    "link-for-another",
    "device-link",
    "confirm-link",
    "email-code",
  ],
  "api-tokens.json": ["api-token"],
  "browser-connections.json": ["pairing"],
  "computers.json": ["pairing"],
  "office-move.json": ["move-code"],
  "setup-key": ["setup-key"],
  mail: ["sign-in-email"],
  "company-sign-in": ["company-account"],
  apps: ["app", "app-token", "public-app"],
  "container-runtime": ["app-token"],
  // Work that goes on with nobody there.
  cronjobs: ["schedule"],
  "scheduled-messages.json": ["scheduled-message"],
  webhooks: ["webhook"],
  whatsapp: ["chat-bridge", "chat-route"],
  discord: ["chat-bridge", "chat-route"],
  telegram: ["chat-bridge", "chat-route"],
  gmail: ["chat-bridge", "chat-route"],
  "web-push.json": ["push"],
  "pager-settings.json": ["page-webhook"],
  // What agents use outside the office.
  secrets: ["secret", "mcp-sign-in"],
  "user-env": ["variable"],
  "office-env": ["variable"],
  "mcp-servers": ["secret"],
  "removed-members": ["variable"],
  "browser-profiles": ["secret"],
  "provider-homes": ["engine-sign-in"],
  "provider-keys": ["engine-sign-in"],
  "codex-home": ["engine-sign-in"],
  opencode: ["engine-sign-in", "opencode-sign-in"],
  "member-os-users.json": ["os-user"],

  // No access: records, content, settings, marks. Those that the office of
  // access-ends.test.ts writes.
  "users.json": null,
  ".pre-userid-migration-applied": null,
  "agent-history.json": null,
  "agent-reference-usage.jsonl": null,
  "agents-summary.json": null,
  "agents.json": null,
  "asks.json": null,
  "clean-stop.json": null,
  "copy-setup.json": null,
  "editor-rev-generation": null,
  logs: null,
  "member-skills": null,
  "message-queues.json": null,
  "move-pull": null,
  "office-config.json": null,
  "office-id": null,
  "office.sqlite": null,
  "office.sqlite-shm": null,
  "office.sqlite-wal": null,
  "provider-fallback.json": null,
  "removed-members.json": null,
  "turns-in-flight.json": null,
};

// A write's temp file, and a damaged file put aside: as the file itself.
const ofFile = (entry: string) =>
  entry.replace(/(?:\.tmp|\.corrupt-.*|\.unavailable-.*)$/, "");
// What a lock or a first start of a backup put aside: nothing reads it.
const PUT_ASIDE = /^(?:lockdown|restored)-/;

// The entries that have no name.
export const unnamedState = (stateRoot: string): string[] =>
  readdirSync(stateRoot).filter(
    (entry) =>
      !Object.hasOwn(STATE_ENTRIES, ofFile(entry)) && !PUT_ASIDE.test(entry),
  );
