// The link of each ask that the office itself sends (task aecb79f9): the page
// its text names, as an ask link, so the card draws a button. The link is on
// the member's wire only; an older release sets the whole asks file aside for
// a stored one. Seam: startTestServer(), the raisers the office hands its
// features, and GET /api/asks. What a link opens is in
// ui/App.office-ask-link.dom.test.tsx.

import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { apiTokenPageKey } from "../api-token-refusal-notice.ts";
import { backupSpaceNotice } from "../backup-space-page.ts";
import { CLAUDE_SIGN_IN_OFFICE } from "../claude-sign-in-end.ts";
import {
  COMPANY_SIGN_IN_OFFICE,
  PAUSED_CARD_KEY,
  SEATS_CARD_KEY,
  UNCHECKED_CARD_KEY,
} from "../company-sign-in/card-keys.ts";
import { DISK_SPACE_OFFICE, diskSpaceCardKey } from "../disk-space-warning.ts";
import { failurePageKey } from "../cronjob-failure-notice.ts";
import { openEmailCapPage } from "../mail/email-sign-in.ts";
import { openMailFailurePage } from "../mail/mail-failure-page.ts";
import * as managers from "../office-managers.ts";
import {
  MCP_SIGN_IN_CARD_KEY,
  MCP_SIGN_IN_OFFICE,
} from "../mcp-sign-in-lost.ts";
import {
  OPENCODE_KEY_OFFICE,
  OPENCODE_MODEL_OFFICE,
} from "../opencode-outages.ts";
import { SIGN_IN_LINKS_OFFICE } from "../sign-in-link-key.ts";
import { UNKNOWN_EMAIL_OFFICE } from "../unknown-email-key.ts";
import { getUserByName, listUsers } from "../users.ts";
import { webhookPageKey } from "../webhook-notice.ts";
import type { AskMemberWire } from "../../shared/types.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
});

it("each office ask that names a page links to it, on the wire and not in the file", async () => {
  server = await startTestServer({});
  const owner = await server.seedOwner("Nil");
  const id = getUserByName(owner.username)!.id;
  const store = managers.askStore!;
  const { officePager, officePagers } = managers;

  officePagers.webhooks.raise(id, webhookPageKey("wh_1"), "webhook", "");
  officePagers.schedules.raise(id, failurePageKey("job-1"), "schedule", "");
  officePagers.whatsapp.raise(id, `whatsapp:${id}:dead`, "whatsapp", "");
  officePagers.discord.raise(id, `discord:${id}:b1:token`, "discord", "");
  officePagers.apiTokens.raise(id, apiTokenPageKey("t1"), "api token", "");
  backupSpaceNotice(officePagers.backups, listUsers).refused(1, 2);
  const disk = officePager(store, DISK_SPACE_OFFICE);
  disk.raise(id, diskSpaceCardKey("low", "/"), "disk", "");
  openMailFailurePage(store, "refused");
  openEmailCapPage(store, 5);
  const claude = officePager(store, CLAUDE_SIGN_IN_OFFICE);
  claude.raise(id, "claude:1", "claude", "");
  const mcp = officePager(store, MCP_SIGN_IN_OFFICE, { ring: false });
  mcp.raise(id, MCP_SIGN_IN_CARD_KEY, "mcp", "");
  for (const office of [OPENCODE_KEY_OFFICE, OPENCODE_MODEL_OFFICE])
    officePager(store, office, { ring: false }).raise(
      id,
      office.feature,
      "opencode",
      "",
    );
  const company = officePager(store, COMPANY_SIGN_IN_OFFICE);
  company.raise(id, PAUSED_CARD_KEY, "paused", "");
  company.raise(id, UNCHECKED_CARD_KEY, "unchecked", "");
  company.raise(id, SEATS_CARD_KEY, "seats", "");
  officePager(store, SIGN_IN_LINKS_OFFICE).raise(id, "k1", "renew", "");
  officePager(store, UNKNOWN_EMAIL_OFFICE).raise(id, "k2", "email", "");
  // A feature of a later release, after a rollback.
  officePager(store, { feature: "later-feature", name: "?" }).raise(
    id,
    "k3",
    "later",
    "",
  );

  const res = await server.http("/api/asks", {
    rawSessionId: owner.rawSessionId,
  });
  expect(res.status).toBe(200);
  const listed = (await res.json()) as AskMemberWire[];
  const keyOf = (ask: AskMemberWire) => store.get(ask.id)!.page!.key;
  expect(
    Object.fromEntries(listed.map((ask) => [keyOf(ask), ask.link ?? null])),
  ).toEqual({
    [webhookPageKey("wh_1")]: "/automations/webhooks",
    [failurePageKey("job-1")]: "/automations/runs",
    [`whatsapp:${id}:dead`]: "/integrations/messages",
    [`discord:${id}:b1:token`]: "/integrations/messages",
    "backup:space": "/settings/storage",
    [diskSpaceCardKey("low", "/")]: "/settings/storage",
    "mail:failures": "/settings/mail",
    "claude:1": "/integrations/providers",
    [MCP_SIGN_IN_CARD_KEY]: "/integrations/mcp",
    [OPENCODE_KEY_OFFICE.feature]: "/integrations/variables",
    [PAUSED_CARD_KEY]: "/settings/sign-in",
    [UNCHECKED_CARD_KEY]: "/settings/sign-in",
    [SEATS_CARD_KEY]: "/settings/enterprise",
    // These name no page. A gone model: the fix is in each agent's chat.
    [OPENCODE_MODEL_OFFICE.feature]: null,
    "mail:email-cap": null,
    [apiTokenPageKey("t1")]: null,
    k1: null,
    k2: null,
    k3: null,
  });

  const stored = JSON.parse(
    readFileSync(join(server.stateRoot, "asks.json"), "utf-8"),
  ) as object[];
  expect(stored.length).toBe(listed.length);
  expect(stored.filter((ask) => "link" in ask)).toEqual([]);
});
