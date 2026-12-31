// What POST /admin/revoke ends in the office beside the sign-ins (task
// f473c7f2): the devices with notifications, the page webhook and the chat
// bridges of the member. Their webhooks and schedules stay, and the answer
// counts the webhooks. The sign-ins themselves are in
// admin-socket-operator.test.ts; what each bridge does at its end is in the
// tests of the three supervisors.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { browserDevice, phoneDevice } from "./web-push-receiver.ts";
import { validateSession } from "../auth.ts";
import { STATE_ROOT } from "../config.ts";
import {
  discordMemberDir,
  readBots,
  writeBots,
  writeDiscordRoutes,
} from "../discord/store.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import * as managers from "../office-managers.ts";
import {
  readBot,
  telegramMemberDir,
  writeBot,
  writeRoutes as writeTelegramRoutes,
} from "../telegram/store.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import { memberDir, readLink, writeLink } from "../whatsapp/store.ts";

let server: TestServer | null = null;
const restores: (() => void)[] = [];
afterEach(async () => {
  for (const restore of restores.splice(0)) restore();
  await server?.stop();
  server = null;
});

// Root writes in a folder whose mode forbids it.
const root = process.getuid?.() === 0;
const idOf = (name: string) => getUserByName(name)!.id;
const pageUrl = (name: string) =>
  `https://discord.com/api/webhooks/123456789012345678/${name}-fake-token`;
// Snowflakes, one range for each member.
const BOTS = {
  Casey: ["1100000000000000001", "1100000000000000002"],
  Dana: ["1100000000000000003", "1100000000000000004"],
};
const ROUTE = {
  id: "t_1",
  chat: "-1001234567890",
  name: "Family",
  agentId: "agent-1",
  createdAt: 1,
  replyMode: "ask" as const,
};

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(5);
  }
}

// Morgan is the owner. Casey and Dana each have two devices with
// notifications, a page webhook, a Telegram bot, two Discord bots, a WhatsApp
// link, two webhooks that are on and one that is off, and a schedule. The
// bridges are the files of a member who connected them; no process runs for
// them, so nothing here reaches an outside service.
async function office() {
  const dir = mkdtempSync(join(tmpdir(), "admin-revoke-"));
  restores.push(() => rmSync(dir, { recursive: true, force: true }));
  const socketPath = join(dir, "admin.sock");
  const paged: string[] = [];
  const pushed: string[] = [];
  const srv = (server = await startTestServer({
    startServer: {
      adminSocket: { socketPath, readPeerUid: () => 0 },
      pagerFetch: async (url) => {
        paged.push(url);
        return new Response(null, { status: 204 });
      },
      webPushFetch: async (url) => {
        pushed.push(url);
        return new Response(null, { status: 201 });
      },
    },
  }));
  await waitUntil(() => existsSync(socketPath), "the admin socket starts");
  await srv.seedOwner("Morgan");
  const members = {
    Casey: await srv.seedMember("Casey"),
    Dana: await srv.seedMember("Dana"),
  };
  const agents: Record<string, string> = {};
  const roomId = srv.agentManager.getRooms()[0].id;
  let n = 0;
  for (const name of ["Casey", "Dana"] as const) {
    const id = idOf(name);
    updateUserById(id, { allowedRooms: [roomId] });
    for (const _ of [1, 2])
      await managers.webPushStore.upsert(id, (await browserDevice(++n)).input);
    managers.pagerSettings.update(id, {
      webhookUrl: pageUrl(name),
      discordUserId: "112233445566778899",
      repeatMinutes: 15,
    });
    writeBot(STATE_ROOT, id, {
      id: `55${n}`,
      username: "office_bot",
      name: "Office",
      token: "fake-telegram-token",
      addedAt: 1,
    });
    writeTelegramRoutes(STATE_ROOT, id, [ROUTE]);
    writeBots(
      STATE_ROOT,
      id,
      BOTS[name].map((bot) => ({
        id: bot,
        name: "Office Bot",
        token: "fake-discord-token",
        addedAt: 1,
      })),
    );
    writeDiscordRoutes(STATE_ROOT, id, []);
    writeLink(STATE_ROOT, id, { phone: "447700900123", linkedAt: 1 });
    const job = srv.cronjobManager.addCronjob({
      name: `${name}'s schedule`,
      prompt: "Check the build.",
      cwd: srv.workDir,
      schedule: { type: "interval", minutes: 60 },
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      username: name,
      userId: id,
    });
    for (const [i, enabled] of [true, true, false].entries())
      webhookRegistry.create({
        fields: {
          name: `${name.toLowerCase()}-${i}`,
          scheme: "github-hmac-sha256",
          signatureHeader: null,
          eventHeader: null,
          deliveryHeader: null,
          rules: [{ event: "push" }],
          target: { kind: "cronjob", cronjobId: job.id },
          enabled,
        },
        userId: id,
        username: name,
        createdBy: name,
      });
    const agent = await srv.agentManager.spawn(
      `${name}'s agent`,
      srv.workDir,
      "default",
      undefined,
      undefined,
      roomId,
      undefined,
      undefined,
      undefined,
      name,
      "claude",
      undefined,
      id,
    );
    if (!agent) throw new Error("spawn failed");
    agents[name] = agent.id;
  }
  const revoke = async (name: string) => {
    const res = await fetch("http://localhost/admin/revoke", {
      unix: socketPath,
      method: "POST",
      body: JSON.stringify({ name }),
    });
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
    };
  };
  // The agent pages its manager.
  const page = async (name: string) => {
    const res = await srv.http("/api/pager", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getAgentTokenRaw(agents[name])}`,
      },
      body: JSON.stringify({ title: `Page for ${name}` }),
    });
    expect(res.status).toBeLessThan(300);
  };
  return { srv, members, revoke, page, paged, pushed };
}

// What a member still has.
const left = (srv: TestServer, name: string) => {
  const id = idOf(name);
  const { webhookUrl, discordUserId, repeatMinutes } =
    managers.pagerSettings.get(id);
  return {
    devices: managers.webPushStore.list(id).length,
    pageWebhook: webhookUrl ?? null,
    pageMention: discordUserId ?? null,
    repeatMinutes,
    telegram: readBot(STATE_ROOT, id) !== null,
    telegramFiles: existsSync(telegramMemberDir(STATE_ROOT, id)),
    discord: readBots(STATE_ROOT, id).length,
    discordFiles: existsSync(discordMemberDir(STATE_ROOT, id)),
    whatsapp: readLink(STATE_ROOT, id) !== null,
    webhooks: webhookRegistry
      .list()
      .filter((hook) => hook.userId === id)
      .map((hook) => hook.enabled),
    schedules: srv.cronjobManager
      .listCronjobs()
      .filter((job) => job.userId === id)
      .map((job) => job.enabled),
  };
};
const STAYS = {
  repeatMinutes: 15,
  webhooks: [true, true, false],
  schedules: [true],
};
const ALL = (name: string) => ({
  ...STAYS,
  devices: 2,
  pageWebhook: pageUrl(name),
  pageMention: "112233445566778899",
  telegram: true,
  telegramFiles: true,
  discord: 2,
  discordFiles: true,
  whatsapp: true,
});
const NONE = {
  ...STAYS,
  devices: 0,
  pageWebhook: null,
  pageMention: null,
  telegram: false,
  telegramFiles: false,
  discord: 0,
  discordFiles: false,
  whatsapp: false,
};
const COUNTS = {
  notificationDevices: 2,
  pageWebhook: true,
  chatBridges: 4,
  webhooks: 2,
};

describe("POST /admin/revoke: notifications and chat bridges", () => {
  it("ends the member's and counts them; their webhooks and schedules stay on, and nobody else's change", async () => {
    const { srv, members, revoke } = await office();
    expect(left(srv, "Casey")).toEqual(ALL("Casey"));

    const res = await revoke("Casey");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sessions: 1, ...COUNTS });
    expect(left(srv, "Casey")).toEqual(NONE);
    expect(managers.telegramSupervisor.status(idOf("Casey"))).toBeNull();
    expect(left(srv, "Dana")).toEqual(ALL("Dana"));
    expect(validateSession(members.Dana.rawSessionId)).not.toBeNull();

    // Nothing is left to end.
    const again = await revoke("Casey");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      ok: true,
      notificationDevices: 0,
      pageWebhook: false,
      chatBridges: 0,
      webhooks: 2,
    });
  });

  it("a page to the member after it reaches no device and no webhook", async () => {
    const { revoke, page, paged, pushed } = await office();
    await page("Casey");
    await waitUntil(
      () => paged.length === 1 && pushed.length === 2,
      "the page before it goes out",
    );
    expect(paged).toEqual([pageUrl("Casey")]);
    expect((await revoke("Casey")).status).toBe(200);
    paged.length = pushed.length = 0;

    await page("Casey");
    // Dana's page goes the same way after it and arrives.
    await page("Dana");
    await waitUntil(
      () => paged.length > 0 && pushed.length > 1,
      "Dana's page goes out",
    );
    expect(paged).toEqual([pageUrl("Dana")]);
    expect(pushed).toHaveLength(2);
  });

  it("takes the phones of our app too, and one whose address is dead cannot come back with a new one", async () => {
    const { srv, revoke } = await office();
    const store = managers.webPushStore;
    const id = idOf("Casey");
    await store.upsert(id, (await phoneDevice(1)).input);
    const dead = await store.upsert(id, (await phoneDevice(2)).input);
    store.end(dead.id);
    expect(store.listAll(id)).toHaveLength(4);

    const res = await revoke("Casey");
    expect(res.status).toBe(200);
    // The ended one counted as removed before.
    expect(res.body).toMatchObject({ ok: true, notificationDevices: 3 });
    expect(store.listAll(id)).toEqual([]);
    expect(left(srv, "Casey")).toEqual(NONE);
    expect(
      await store
        .upsert(id, { ...(await phoneDevice(3)).input, replaces: dead.id })
        .then(
          () => "saved",
          () => "refused",
        ),
    ).toBe("refused");
    expect(left(srv, "Dana")).toEqual(ALL("Dana"));
  });

  // The file or folder of one step cannot be written or removed.
  const blocked = (path: () => string) => () => {
    mkdirSync(path());
    return () => rmSync(path(), { recursive: true, force: true });
  };
  const locked = (path: () => string) => () => {
    chmodSync(path(), 0o500);
    return () => {
      if (existsSync(path())) chmodSync(path(), 0o700);
    };
  };
  const FAULTS = [
    {
      what: "the devices",
      fail: blocked(() => join(STATE_ROOT, "web-push.json.tmp")),
      kept: { devices: 2 },
    },
    {
      what: "the page webhook",
      fail: blocked(() => join(STATE_ROOT, "pager-settings.json.tmp")),
      kept: {
        pageWebhook: pageUrl("Casey"),
        pageMention: "112233445566778899",
      },
    },
    {
      what: "the Telegram bot",
      fail: locked(() => telegramMemberDir(STATE_ROOT, idOf("Casey"))),
      kept: { telegram: true, telegramFiles: true },
    },
    {
      what: "the Discord bots",
      fail: locked(() => discordMemberDir(STATE_ROOT, idOf("Casey"))),
      kept: { discord: 2, discordFiles: true },
    },
    {
      what: "the WhatsApp link",
      fail: locked(() => memberDir(STATE_ROOT, idOf("Casey"))),
      kept: { whatsapp: true },
    },
  ];
  for (const { what, fail, kept } of FAULTS)
    it.skipIf(root)(
      `answers 500 when ${what} cannot be removed, still ends all the rest, and ends it when it runs again`,
      async () => {
        const { srv, members, revoke } = await office();
        const repair = fail();
        restores.push(repair);
        const errors = spyOn(console, "error").mockImplementation(() => {});
        let res: Awaited<ReturnType<typeof revoke>>;
        try {
          res = await revoke("Casey");
        } finally {
          errors.mockRestore();
        }
        expect(res.status).toBe(500);
        // The counts are in this answer too, as for the other steps.
        expect(Object.keys(res.body)).toEqual(
          expect.arrayContaining(Object.keys(COUNTS)),
        );
        expect(res.body).toMatchObject({ ok: false, sessions: 1, webhooks: 2 });
        expect(validateSession(members.Casey.rawSessionId)).toBeNull();
        expect(left(srv, "Casey")).toEqual({ ...NONE, ...kept });

        repair();
        const again = await revoke("Casey");
        expect(again.status).toBe(200);
        expect(left(srv, "Casey")).toEqual(NONE);
      },
    );

  it("webhooks that cannot be read are null in the answer, and everything still ends", async () => {
    const { srv, revoke } = await office();
    const list = spyOn(webhookRegistry, "list").mockImplementation(() => {
      throw new Error("simulated read failure");
    });
    restores.push(() => list.mockRestore());
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const res = await revoke("Casey");
    errors.mockRestore();
    list.mockRestore();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, ...COUNTS, webhooks: null });
    expect(left(srv, "Casey")).toEqual(NONE);
  });
});
