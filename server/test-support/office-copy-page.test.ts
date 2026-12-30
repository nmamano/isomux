// The page "Finish the copy" over a real office (task 63490736): each row of
// the list is open while this office has nothing in its place, and closes when
// a member makes the thing the way the page or its links do. The rules of the
// rows: office-copy-rows.test.ts; who sees what: office-copy-page.test.ts.

import { afterEach, expect, it } from "bun:test";
import { mkdirSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appRegistry } from "../app-registry.ts";
import { STATE_ROOT } from "../config.ts";
import { writeBots } from "../discord/store.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { createMcpServerSources } from "../mcp-servers.ts";
import {
  forgetMemberOsUser,
  recordCopiedMember,
  recordMemberOsUser,
} from "../member-os-users.ts";
import { COPY_SETUP_FILE, type CopySetupFile } from "../office-copy-pause.ts";
import { readCopySetup } from "../office-copy-setup.ts";
import * as managers from "../office-managers.ts";
import { saveProviderApiKey } from "../provider-api-keys.ts";
import { activatePersonalProvider } from "../provider-homes.ts";
import { createSecretStore } from "../secret-store.ts";
import { getUserByName } from "../users.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import { writeLink } from "../whatsapp/store.ts";
import type { CopyOwner, CopySetupRes } from "../../shared/office-copy.ts";
import {
  apiToken,
  asAnna,
  COMPUTER,
  EXTENSION,
  ok,
  pairing,
  schedule,
  stopTheApp,
  telegramGroup,
  theApp,
  webhook,
} from "./access-makers.ts";
import { grantMemberAppRoom } from "./app-host-test-kit.ts";
import {
  liveOffice,
  putEnabled,
  resetCompanyFixture,
} from "./company-sign-in-fixture.ts";
import { api } from "./email-sign-in-fixture.ts";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
  await stopTheApp();
  await resetCompanyFixture();
});

it("asks for each thing that this office does not have, and closes its row when a member makes it", async () => {
  const { srv, owner } = await liveOffice();
  const anna = await srv.seedMember("Anna");
  await srv.seedMember("Carol");
  const id = (name: string) => getUserByName(name)!.id;
  grantMemberAppRoom(srv, "Anna");
  const [ANNA, CAROL] = [id("Anna"), id("Carol")];
  const o = { srv, sessions: { Anna: anna.rawSessionId } };
  const annas: CopyOwner = { kind: "user", userId: ANNA };
  const office: CopyOwner = { kind: "office" };

  // What the copy brought: work that is off, secrets with no value, an agent
  // whose folder is not here, and a member whose OS user is not set up.
  const site = join(srv.workDir, "site");
  mkdirSync(site);
  const agent = (await srv.agentManager.spawn(
    "Helper",
    site,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
    undefined,
    ANNA,
  ))!;
  rmdirSync(site);
  const job = schedule(o, ANNA);
  managers.cronjobManager.updateCronjob(job.id, { enabled: false });
  await webhook(o, agent.id);
  const hook = webhookRegistry.list()[0];
  await ok(asAnna(o, "PATCH", `/api/webhooks/${hook.id}`, { enabled: false }));
  await theApp(o);
  appRegistry.update("hello", { shouldRun: false });
  expect((await putEnabled(srv, owner, false)).status).toBe(200);
  undo.push(() => forgetMemberOsUser(CAROL));
  recordCopiedMember(CAROL, { name: "isomux-carol", uid: 65_123 });
  const shape = (name: string) => ({
    name,
    hosts: ["mcp.example.com"],
    form: { kind: "authorization" as const },
    createdAt: 1,
    updatedAt: 1,
  });
  const secrets = [
    { owner: office, shapes: [shape("OFFICE_TOKEN")] },
    { owner: annas, shapes: [shape("ANNA_TOKEN")] },
  ];
  for (const { owner: of, shapes } of secrets)
    createSecretStore().importScopeShapes(of, shapes);
  const bot = (app: "discord" | "telegram" | "whatsapp", name: string) => ({
    userId: ANNA,
    app,
    name,
    routes: [],
  });
  const file: CopySetupFile = {
    version: 1,
    copiedAt: 1,
    setup: {
      ...readCopySetup({}),
      secrets,
      variables: [
        { owner: office, names: ["OFFICE_VAR"] },
        { owner: annas, names: ["ANNA_VAR"] },
      ],
      mcpServers: [
        {
          owner: annas,
          servers: [
            {
              name: "tracker",
              origin: "https://mcp.example.com",
              secret: "ANNA_TOKEN",
            },
          ],
        },
      ],
      providers: [
        { owner: office, ids: ["claude"] },
        { owner: annas, ids: ["claude"] },
      ],
      bots: [bot("discord", "D"), bot("telegram", "T"), bot("whatsapp", "W")],
      companySignIn: true,
      pagerWebhooks: [ANNA],
      apiTokens: [{ userId: ANNA, names: ["CI"] }],
      browsers: [{ userId: ANNA, names: ["Chrome"] }],
      computers: [{ userId: ANNA, names: ["Laptop"] }],
    },
    paused: {
      schedules: [{ id: job.id, name: job.name }],
      apps: [{ name: "hello", createdAt: appRegistry.get("hello")!.createdAt }],
      webhooks: [{ id: hook.id, name: hook.name }],
      setAside: [],
    },
    closed: [],
  };
  writeFileSync(join(STATE_ROOT, COPY_SETUP_FILE), JSON.stringify(file));

  const read = async (session: string) => {
    const r = await api(srv, "/api/copy-setup", { session });
    expect(r.status).toBe(200);
    const res = r.body as unknown as CopySetupRes;
    return { ...res, rows: res.rows.map((row) => row.id) };
  };
  const ownerOf = async (session: string, row: string) => {
    const { body } = await api(srv, "/api/copy-setup", { session });
    return (body as unknown as CopySetupRes).rows.find((r) => r.id === row)
      ?.owner;
  };
  const officeRows = [
    "secret:office:OFFICE_TOKEN",
    "variable:office:OFFICE_VAR",
    "provider:office:claude",
    "company-sign-in:office:",
    "app:hello",
    `os-user:office:${CAROL}`,
  ];
  const annasRows = [
    `secret:${ANNA}:ANNA_TOKEN`,
    `variable:${ANNA}:ANNA_VAR`,
    `mcp-server:${ANNA}:tracker`,
    `provider:${ANNA}:claude`,
    `discord-bot:${ANNA}:D`,
    `telegram-bot:${ANNA}:T`,
    `whatsapp:${ANNA}:W`,
    `pager-webhook:${ANNA}:`,
    `api-token:${ANNA}:`,
    `browser:${ANNA}:`,
    `computer:${ANNA}:`,
    `schedule:${job.id}`,
    `webhook:${hook.id}`,
    `folder:${ANNA}:${site}`,
  ];
  expect((await read(owner.rawSessionId)).rows).toEqual(officeRows);
  expect((await read(owner.rawSessionId)).members).toEqual([
    { userId: ANNA, left: annasRows.length },
  ]);
  expect((await read(anna.rawSessionId)).rows).toEqual(annasRows);
  // The app is the owner's own, not one of nobody.
  expect(await ownerOf(owner.rawSessionId, "app:hello")).toEqual({
    kind: "user",
    userId: id("Morgan"),
  });

  // Her agents: a privileged one reads her rows, a standard one none.
  const asAgent = async () => {
    const res = await srv.http("/api/copy-setup", {
      headers: { Authorization: `Bearer ${getAgentTokenRaw(agent.id)}` },
    });
    const body = (await res.json()) as Partial<CopySetupRes>;
    return [res.status, body.rows?.length ?? null];
  };
  expect(await asAgent()).toEqual([403, null]);
  await srv.agentManager.setPrivileged(agent.id, true);
  expect(await asAgent()).toEqual([200, annasRows.length]);

  // Each thing, made as the page and the forms that it links to make it.
  const byOwner = (method: string, path: string, body?: unknown) =>
    ok(api(srv, path, { method, session: owner.rawSessionId, body }));
  const value = { value: "typed-in-1234" };
  await byOwner("PUT", "/api/office/secrets/OFFICE_TOKEN/value", value);
  await byOwner("PUT", "/api/office/env/OFFICE_VAR", value);
  await ok(asAnna(o, "PUT", "/api/users/Anna/secrets/ANNA_TOKEN/value", value));
  await ok(asAnna(o, "PUT", "/api/users/Anna/env/ANNA_VAR", value));
  expect(
    createMcpServerSources().servers.create(annas, {
      name: "tracker",
      url: "https://mcp.example.com/sse",
      secret: "ANNA_TOKEN",
    }),
  ).toMatchObject({ ok: true });
  saveProviderApiKey("claude", { office: true }, "sk-ant-office");
  saveProviderApiKey("claude", { userId: ANNA }, "sk-ant-anna");
  activatePersonalProvider(ANNA, "claude", "api_key");
  expect((await putEnabled(srv, owner, true)).status).toBe(200);
  recordMemberOsUser(CAROL, { name: "isomux-carol", uid: 65_124 });
  writeBots(STATE_ROOT, ANNA, [
    { id: "11", name: "New", token: "discord-token", addedAt: 1 },
  ]);
  undo.push(telegramGroup(o, ANNA, agent.id).restore);
  writeLink(STATE_ROOT, ANNA, { phone: "447700900111", linkedAt: 1 });
  managers.pagerSettings.update(ANNA, {
    webhookUrl: `https://discord.com/api/webhooks/${"1".repeat(18)}/abc`,
    repeatMinutes: null,
  });
  await apiToken(o);
  await pairing(o, EXTENSION);
  await pairing(o, COMPUTER);
  await ok(asAnna(o, "PATCH", `/api/cronjobs/${job.id}`, { enabled: true }));
  await ok(asAnna(o, "PATCH", `/api/webhooks/${hook.id}`, { enabled: true }));
  await byOwner("POST", "/api/apps/hello/start", {});
  mkdirSync(site);

  expect((await read(anna.rawSessionId)).rows).toEqual([]);
  expect(await read(owner.rawSessionId)).toEqual({
    rows: [],
    members: [],
    setAside: [],
    cut: [],
  });
}, 60_000);
