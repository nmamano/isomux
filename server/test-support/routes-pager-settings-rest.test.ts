// Pager settings routes (opIds pagerSettings.*) and Discord delivery through
// the real route table and server.
//
// Pins: the member and their own API token read and change their settings;
// an office owner, the owner's API token and privileged agent change any
// member's, and a member's privileged agent its member's (task 7a3b4114, the
// secrets gate); no ordinary agent token does (the guard, identity by
// identity, is walked in routes-table-env.test.ts); a member whose permission
// pack reads pager chooses what rings from their own session, and changes no
// Discord field (task e721e228); only Discord webhook URLs save;
// the URL leaves the server only in its masked form (responses, socket
// events, the agent's env); a raised page reaches the webhook with the
// mention and a link to the page; ack stops it.
//
// Seam: startTestServer() with a stub pagerFetch. Zero LLM, no Discord.

import { describe, it, expect, afterEach } from "bun:test";
import { readFileSync, statSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { MEMBER_PACK_PRESETS, type MemberPack } from "../../shared/pack-fit.ts";
import type { PagerEntry } from "../../shared/types.ts";
import type {
  ApiTokenCreateRes,
  PagerSettingsRes,
} from "../../shared/contract-shapes.ts";

const TOKEN = "SeCrEt_WeBhOoK-tOkEn9876";
const URL_ = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;
const DISCORD_ID = "112233445566778899";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

interface Res {
  status: number;
  body: unknown;
  text: string;
}
async function api(
  srv: TestServer,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    rawSessionId?: string;
    bearer?: string;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    headers,
    rawSessionId: init.rawSessionId,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: res.status, body, text };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Sent {
  url: string;
  body: {
    content: string;
    allowed_mentions: unknown;
    embeds?: Array<{ url: string }>;
  };
}

async function office() {
  const sent: Sent[] = [];
  const srv = await startTestServer({
    startServer: {
      pagerFetch: async (url, init) => {
        sent.push({ url, body: JSON.parse(init.body as string) });
        return new Response(null, { status: 204 });
      },
    },
  });
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const mia = await srv.seedMember("Mia");
  const roomA = srv.agentManager.getRooms()[0].id;
  const morganId = getUserByName("Morgan")!.id;
  const agent = await srv.agentManager.spawn(
    "Bot",
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomA,
    undefined,
    undefined,
    undefined,
    "Morgan",
    "claude",
    undefined,
    morganId,
  );
  if (!agent) throw new Error("spawn returned null");
  const botToken = mintAgentToken(agent.id, morganId);
  const settingsPath = `/api/users/${morgan.username}/pager-settings`;
  return { srv, morgan, mia, agent, botToken, sent, settingsPath };
}

describe("pager settings REST: access", () => {
  it("the member reads defaults and saves; responses carry only the mask", async () => {
    const { srv, morgan, settingsPath } = await office();
    const first = await api(srv, settingsPath, {
      rawSessionId: morgan.rawSessionId,
    });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      webhookUrlMasked: null,
      discordUserId: null,
      repeatMinutes: 5,
      pagesRing: true,
      askRings: "once",
      messageRings: "every",
      answerRings: "every",
    });
    const saved = await api(srv, settingsPath, {
      method: "PATCH",
      rawSessionId: morgan.rawSessionId,
      body: { webhookUrl: URL_, discordUserId: DISCORD_ID },
    });
    expect(saved.status).toBe(200);
    const res = saved.body as PagerSettingsRes;
    expect(res.webhookUrlMasked).not.toBeNull();
    expect(res.discordUserId).toBe(DISCORD_ID);
    expect(saved.text).not.toContain(TOKEN);
    const read = await api(srv, settingsPath, {
      rawSessionId: morgan.rawSessionId,
    });
    expect(read.body).toEqual(res);
    expect(read.text).not.toContain(TOKEN);
    // A partial save keeps the URL.
    const interval = await api(srv, settingsPath, {
      method: "PATCH",
      rawSessionId: morgan.rawSessionId,
      body: { repeatMinutes: null },
    });
    expect(interval.body).toEqual({ ...res, repeatMinutes: null });
    // Its own 0600 file, and not the env injected into agents.
    const file = join(srv.stateRoot, "pager-settings.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(TOKEN);
    const env = await api(srv, `/api/users/${morgan.username}/env`, {
      rawSessionId: morgan.rawSessionId,
    });
    expect(env.status).toBe(200);
    expect(env.text).not.toContain(TOKEN);
  });

  it("the member's own API token reaches the settings", async () => {
    const { srv, morgan, settingsPath } = await office();
    const minted = await srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Laptop", expiresInDays: 30 }),
      rawSessionId: morgan.rawSessionId,
    });
    const { token } = (await minted.json()) as ApiTokenCreateRes;
    const r = await api(srv, settingsPath, { bearer: token });
    expect(r.status).toBe(200);
  });

  it("no ordinary agent token reaches the settings, not even the manager's own", async () => {
    const { srv, botToken, settingsPath, sent } = await office();
    for (const [method, path, body] of [
      ["GET", settingsPath, undefined],
      ["PATCH", settingsPath, { webhookUrl: URL_ }],
      ["POST", `${settingsPath}/test`, {}],
    ] as const) {
      const r = await api(srv, path, { method, bearer: botToken, body });
      expect(r.status).toBe(403);
    }
    expect(sent).toHaveLength(0);
  });

  it("refuses a URL that is not a Discord webhook", async () => {
    const { srv, morgan, settingsPath } = await office();
    for (const webhookUrl of [
      "https://example.com/api/webhooks/1/x",
      URL_.replace("https:", "http:"),
      "http://127.0.0.1:4000/api/pager",
    ]) {
      const r = await api(srv, settingsPath, {
        method: "PATCH",
        rawSessionId: morgan.rawSessionId,
        body: { webhookUrl },
      });
      expect(r.status).toBe(422);
    }
  });
});

// What rings is the member's own phone; the Discord address sends office
// content to another service (Nil, 2027-01-01).
describe("pager settings REST: a member with a permission pack", () => {
  const RINGS = [
    { pagesRing: false },
    { repeatMinutes: 60 },
    { repeatMinutes: null },
    { askRings: "urgent" },
    { messageRings: "off" },
    { answerRings: "once" },
    {
      pagesRing: true,
      repeatMinutes: 15,
      askRings: "every",
      messageRings: "once",
      answerRings: "every",
    },
  ];
  const OTHER_URL = URL_.replace(TOKEN, "another-token-0000");
  const LOCKED: unknown[] = [
    { webhookUrl: OTHER_URL },
    { webhookUrl: null },
    { discordUserId: "998877665544332211" },
    { discordUserId: null },
    { askRings: "off", webhookUrl: null },
    { discordUserId: null, pagesRing: false },
    // Only the listed fields are open, so a new one starts locked.
    { askRings: "off", notASetting: 1 },
    [],
    null,
    undefined,
  ];

  async function packed() {
    const o = await office();
    const { srv, morgan, mia } = o;
    const path = `/api/users/${mia.username}/pager-settings`;
    const session = { rawSessionId: mia.rawSessionId };
    const patch = (who: object, body: unknown, at = path) =>
      api(srv, at, { ...who, method: "PATCH", body });
    const stored = async () => (await api(srv, path, session)).body;
    const setPack = async (pack: MemberPack | null) => {
      const res = await api(srv, `/api/users/${mia.username}/access`, {
        method: "PUT",
        rawSessionId: morgan.rawSessionId,
        body: { allowedRooms: [], pack },
      });
      expect(res.status).toBe(200);
    };
    const mint = async (limits?: unknown) => {
      const res = await api(srv, "/api/me/api-tokens", {
        method: "POST",
        ...session,
        body: { name: "Phone", expiresInDays: 30, limits },
      });
      expect(res.status).toBe(201);
      return { bearer: (res.body as ApiTokenCreateRes).token };
    };
    // An owner sets the member's address beside a ring, in one request.
    const set = await patch(
      { rawSessionId: morgan.rawSessionId },
      { webhookUrl: URL_, discordUserId: DISCORD_ID, askRings: "once" },
    );
    expect(set.status).toBe(200);
    expect(await stored()).toMatchObject({ discordUserId: DISCORD_ID });
    return { ...o, path, session, patch, stored, setPack, mint };
  }

  it("at each built-in level they save every ring field, and a request with anything else saves nothing", async () => {
    const { srv, path, session, patch, stored, setPack, sent } = await packed();
    for (const [name, pack] of Object.entries(MEMBER_PACK_PRESETS)) {
      await setPack(pack);
      let now = (await stored()) as PagerSettingsRes;
      for (const body of RINGS) {
        const res = await patch(session, body);
        now = { ...now, ...body } as PagerSettingsRes;
        expect([name, body, res.status]).toEqual([name, body, 200]);
        expect(res.body).toEqual(now);
        expect(await stored()).toEqual(now);
      }
      for (const body of LOCKED) {
        const res = await patch(session, body);
        expect([name, body, res.status]).toEqual([name, body, 403]);
        expect((res.body as { error: unknown }).error).toMatchObject({
          area: "pager",
          level: "write",
        });
        // What to grant, and nothing else of the route.
        expect(res.text).not.toContain("session");
        expect([name, body, await stored()]).toEqual([name, body, now]);
      }
      // The level passes; the setting itself is not valid.
      for (const body of [{}, { askRings: "loud" }])
        expect((await patch(session, body)).status).toBe(422);
      const tested = await api(srv, `${path}/test`, {
        method: "POST",
        ...session,
      });
      expect([name, tested.status]).toEqual([name, 403]);
    }
    expect(sent).toHaveLength(0);
  });

  it("their API token, another member's settings and a pack with no pager stay closed; a pack at pager write opens all", async () => {
    const { morgan, session, patch, stored, setPack, mint, settingsPath, srv } =
      await packed();
    const ring = { askRings: "off" };
    const full = await mint();
    const reads = await mint({ areas: { pager: "read" } });
    const before = await stored();

    // No pack: the token's own limits still count.
    expect((await patch(reads, ring)).status).toBe(403);
    for (const pack of Object.values(MEMBER_PACK_PRESETS)) {
      await setPack(pack);
      for (const token of [full, reads])
        expect((await patch(token, ring)).status).toBe(403);
      expect((await patch(session, ring, settingsPath)).status).toBe(403);
    }
    expect(
      (await api(srv, settingsPath, { rawSessionId: morgan.rawSessionId }))
        .body,
    ).toMatchObject({ askRings: "once" });
    await setPack({ areas: { tasks: "read" }, agentCeiling: "chat" });
    expect((await patch(session, ring)).status).toBe(403);

    await setPack({
      areas: { pager: "write" },
      agentCeiling: "chat",
    });
    expect(await stored()).toEqual(before);
    for (const who of [session, full]) {
      const body = { askRings: "every", discordUserId: null };
      expect((await patch(who, body)).body).toMatchObject(body);
      await patch(who, { askRings: "once", discordUserId: DISCORD_ID });
    }
  });
});

describe("pager settings REST: an owner sets a member's", () => {
  // Nil, 2026-11-01: an owner sets every Integrations setting of another
  // member. The URL stays masked in every answer, the owner's own settings
  // stay as they were, and Test sends to the member's webhook.
  it("an owner by cookie, API token or privileged agent saves the member's settings, not their own", async () => {
    const { srv, morgan, mia, sent } = await office();
    const morganId = getUserByName("Morgan")!.id;
    const minted = await srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Laptop", expiresInDays: 30 }),
      rawSessionId: morgan.rawSessionId,
    });
    const { token: ownerApi } = (await minted.json()) as ApiTokenCreateRes;
    const privileged = mintAgentToken("pager-privileged", morganId, true);
    const miaPath = `/api/users/${mia.username}/pager-settings`;

    const saved = await api(srv, miaPath, {
      method: "PATCH",
      rawSessionId: morgan.rawSessionId,
      body: { webhookUrl: URL_, discordUserId: DISCORD_ID },
    });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(TOKEN);
    const byToken = await api(srv, miaPath, {
      method: "PATCH",
      bearer: ownerApi,
      body: { repeatMinutes: 15 },
    });
    expect(byToken.status).toBe(200);
    const byAgent = await api(srv, miaPath, {
      method: "PATCH",
      bearer: privileged,
      body: { repeatMinutes: 30 },
    });
    expect(byAgent.status).toBe(200);
    expect(byAgent.text).not.toContain(TOKEN);

    // The member reads what was set for them.
    const theirs = await api(srv, miaPath, { rawSessionId: mia.rawSessionId });
    expect(theirs.body).toMatchObject({
      discordUserId: DISCORD_ID,
      repeatMinutes: 30,
    });
    expect((theirs.body as PagerSettingsRes).webhookUrlMasked).not.toBeNull();
    for (const bearer of [ownerApi, privileged]) {
      const read = await api(srv, miaPath, { bearer });
      expect(read.status).toBe(200);
      expect(read.body).toEqual(theirs.body);
      expect(read.text).not.toContain(TOKEN);
    }
    // The owner's own settings are untouched.
    const own = await api(srv, `/api/users/${morgan.username}/pager-settings`, {
      rawSessionId: morgan.rawSessionId,
    });
    expect(own.body).toEqual({
      webhookUrlMasked: null,
      discordUserId: null,
      repeatMinutes: 5,
      pagesRing: true,
      askRings: "once",
      messageRings: "every",
      answerRings: "every",
    });

    // Test sends to the member's webhook with the member's mention.
    const tested = await api(srv, `${miaPath}/test`, {
      method: "POST",
      bearer: privileged,
    });
    expect(tested.body).toEqual({ delivered: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(URL_);
    expect(sent[0].body.allowed_mentions).toEqual({
      parse: [],
      users: [DISCORD_ID],
    });
  });

  it("a member's privileged agent reaches its member's settings", async () => {
    const { srv, mia } = await office();
    const miaAgent = mintAgentToken(
      "pager-mia-privileged",
      getUserByName(mia.username)!.id,
      true,
    );
    const r = await api(srv, `/api/users/${mia.username}/pager-settings`, {
      method: "PATCH",
      bearer: miaAgent,
      body: { discordUserId: DISCORD_ID },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ discordUserId: DISCORD_ID });
  });

  it("refuses another member and their privileged agent, and answers 404 for nobody", async () => {
    const { srv, morgan, mia, sent } = await office();
    const olly = await srv.seedMember("Olly");
    const ollyAgent = mintAgentToken(
      "pager-olly-privileged",
      getUserByName(olly.username)!.id,
      true,
    );
    const miaPath = `/api/users/${mia.username}/pager-settings`;
    for (const auth of [
      { rawSessionId: olly.rawSessionId },
      { bearer: ollyAgent },
    ]) {
      for (const [method, path, body] of [
        ["GET", miaPath, undefined],
        ["PATCH", miaPath, { webhookUrl: URL_ }],
        ["POST", `${miaPath}/test`, {}],
      ] as const) {
        const r = await api(srv, path, { ...auth, method, body });
        expect({ method, status: r.status }).toEqual({ method, status: 403 });
      }
    }
    const theirs = await api(srv, miaPath, { rawSessionId: mia.rawSessionId });
    expect(theirs.body).toMatchObject({ webhookUrlMasked: null });
    expect(sent).toHaveLength(0);
    for (const [method, body] of [
      ["GET", undefined],
      ["PATCH", { discordUserId: DISCORD_ID }],
    ] as const) {
      const r = await api(srv, "/api/users/nobody-here/pager-settings", {
        method,
        body,
        rawSessionId: morgan.rawSessionId,
      });
      expect({ method, status: r.status }).toEqual({ method, status: 404 });
    }
  });
});

describe("pager settings REST: delivery", () => {
  it("the test button sends one message to the saved webhook", async () => {
    const { srv, morgan, settingsPath, sent } = await office();
    const none = await api(srv, `${settingsPath}/test`, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
    });
    expect(none.body).toEqual({ delivered: false, failure: "no_webhook" });
    expect(sent).toHaveLength(0);
    await api(srv, settingsPath, {
      method: "PATCH",
      rawSessionId: morgan.rawSessionId,
      body: { webhookUrl: URL_, discordUserId: DISCORD_ID },
    });
    const r = await api(srv, `${settingsPath}/test`, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
    });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ delivered: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(URL_);
    expect(sent[0].body.allowed_mentions).toEqual({
      parse: [],
      users: [DISCORD_ID],
    });
  });

  it("a raised page reaches the webhook once with the mention and the link; the URL stays server-side", async () => {
    const { srv, morgan, botToken, settingsPath, sent } = await office();
    const ws = await srv.connectWs(morgan.rawSessionId);
    await api(srv, settingsPath, {
      method: "PATCH",
      rawSessionId: morgan.rawSessionId,
      body: { webhookUrl: URL_, discordUserId: DISCORD_ID },
    });
    const raised = await api(srv, "/api/pager", {
      method: "POST",
      bearer: botToken,
      body: { title: "Disk full" },
    });
    expect(raised.status).toBe(201);
    const page = raised.body as PagerEntry;
    await sleep(50);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.content).toContain(`<@${DISCORD_ID}>`);
    expect(sent[0].body.embeds![0].url).toMatch(
      // A page is a paged ask (task 74e8fc07): the link opens the ask.
      new RegExp(`^https?://[^/]+/inbox/asks/${page.askId}$`),
    );
    const got = await api(srv, `/api/pager/${page.id}`, { bearer: botToken });
    expect((got.body as PagerEntry).delivery).toMatchObject({
      state: "delivered",
      sends: 1,
    });
    const ack = await api(srv, `/api/pager/${page.id}/ack`, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
    });
    expect(ack.status).toBe(200);
    await sleep(50);
    expect(JSON.stringify(ws.messages)).not.toContain(TOKEN);
    expect(raised.text + got.text + ack.text).not.toContain(TOKEN);
    expect(
      readFileSync(join(srv.stateRoot, "asks.json"), "utf8"),
    ).not.toContain(TOKEN);
  });

  // A page the member acked before any webhook existed: the resolve is the
  // first request to the webhook, so nothing waits for the send spacing.
  it("a resolve sends the resolved message in the member's language", async () => {
    const { srv, morgan, botToken, settingsPath, sent } = await office();
    updateUserById(getUserByName("Morgan")!.id, { language: "es" });
    const page = (
      await api(srv, "/api/pager", {
        method: "POST",
        bearer: botToken,
        body: { title: "Disk full" },
      })
    ).body as PagerEntry;
    await api(srv, `/api/pager/${page.id}/ack`, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
    });
    await api(srv, settingsPath, {
      method: "PATCH",
      rawSessionId: morgan.rawSessionId,
      body: { webhookUrl: URL_, discordUserId: DISCORD_ID },
    });
    expect(sent).toHaveLength(0);
    const resolved = await api(srv, `/api/pager/${page.id}/resolve`, {
      method: "POST",
      bearer: botToken,
    });
    expect(resolved.status).toBe(200);
    await sleep(50);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.content).toBe(
      translatorFor("es").t("pager.discord.resolved", { title: "Disk full" }),
    );
    expect(sent[0].body.allowed_mentions).toEqual({ parse: [] });
  });
});
