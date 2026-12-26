// A Discord reply's files through the real server (task cf48e9d0): the
// plain-text form's repeated ?file=, the office's own check and copy of each
// path (as an ask's read files), the draft card's read files, and the
// member's Send, which posts the copies' bytes to Discord as multipart. A
// credential store is refused before anything opens.
//
// Seam: startTestServer(). The bot is stored with no gateway child; the
// supervisor's guild reads and the bot's view are stubbed, as the gateway
// holds them in memory. Discord's REST API is a fetch stub that records each
// call; every other fetch goes through.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { join } from "path";
import { writeFileSync } from "fs";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName } from "../users.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { discordSupervisor } from "../office-managers.ts";
import { writeBots, writeDiscordRoutes } from "../discord/store.ts";
import { DISCORD_API_BASE } from "../discord/rest.ts";
import type { DiscordBotView } from "../discord/inbound.ts";
import type { AskEntry } from "../../shared/types.ts";
import type { DiscordGuildSeen } from "../../shared/discord.ts";

let server: TestServer | null = null;
const spies: { mockRestore(): void }[] = [];
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await server?.stop();
  server = null;
});

const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const GENERAL = "1300000000000000001";
const GUILDS: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "Akido HQ",
    channels: [{ id: GENERAL, name: "general", kind: "text", parentId: null }],
  },
];

function viewOf(userId: string): DiscordBotView {
  return {
    userId,
    botUserId: BOT,
    botName: "Bot",
    token: `token-${BOT}`,
    awaiting: () => false,
    roleIds: () => [],
    place: (guildId, channelId) =>
      guildId === GUILD && channelId === GENERAL
        ? {
            botId: BOT,
            guildId,
            channelId,
            categoryId: null,
            channelName: "general",
          }
        : null,
    kindOf: (guildId, channelId) =>
      guildId === GUILD && channelId === GENERAL ? "text" : null,
    textChannels: () => [GENERAL],
    threads: () => [],
    addThread: () => {},
  };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0, 255, 7]);

async function office() {
  const srv = (server = await startTestServer());
  const owner = await srv.seedOwner("Morgan");
  const userId = getUserByName(owner.username)!.id;
  const room = srv.agentManager.getRooms()[0].id;
  const agent = await srv.agentManager.spawn(
    "Helper",
    srv.workDir,
    "default",
    undefined,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    owner.username,
    "claude",
    undefined,
    userId,
  );
  if (!agent) throw new Error("spawn failed");
  writeBots(srv.stateRoot, userId, [
    { id: BOT, name: "Bot", token: `token-${BOT}`, addedAt: 1 },
  ]);
  writeDiscordRoutes(srv.stateRoot, userId, [
    {
      id: "d_1",
      botId: BOT,
      guildId: GUILD,
      scope: "channel",
      targetId: GENERAL,
      name: "general",
      agentId: agent.id,
      trigger: "mention",
      replyMode: "ask",
      createdAt: 1,
    },
  ]);
  // Discord's API: each call's URL and request, answered as a post.
  const discord: Request[] = [];
  const realFetch = globalThis.fetch;
  spies.push(
    spyOn(discordSupervisor, "guilds").mockImplementation((u: string) =>
      u === userId ? GUILDS : null,
    ),
    spyOn(discordSupervisor, "guildsOfBot").mockImplementation(() => GUILDS),
    spyOn(discordSupervisor, "view").mockImplementation((u: string) =>
      u === userId ? viewOf(userId) : null,
    ),
    spyOn(globalThis, "fetch").mockImplementation(((
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(DISCORD_API_BASE)) return realFetch(input, init);
      discord.push(new Request(url, init));
      return Promise.resolve(
        Response.json({ id: "1800000000000000001", channel_id: GENERAL }),
      );
    }) as typeof fetch),
  );
  const reply = (query: string, text: string) =>
    srv.http(`/api/messaging/routes/d_1/messages${query}`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Authorization: `Bearer ${mintAgentToken(agent.id, userId)}`,
      },
      body: text,
    });
  const asks = async () =>
    (
      (await (
        await srv.http("/api/asks", { rawSessionId: owner.rawSessionId })
      ).json()) as AskEntry[]
    ).filter((e) => e.messaging);
  const send = (askId: string) =>
    srv.http(`/api/asks/${askId}/reply`, {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Send" }),
    });
  return { srv, agent, discord, reply, asks, send };
}

describe("a Discord reply with files, through the server", () => {
  it("?file= repeats; the draft shows the copies, and Send posts their bytes as multipart even after the files change", async () => {
    const o = await office();
    writeFileSync(join(o.srv.workDir, "shot.png"), PNG);
    writeFileSync(join(o.srv.workDir, "notes.txt"), "first draft\n");

    const drafted = await o.reply(
      "?file=shot.png&file=notes.txt",
      "The office, as it looks now.",
    );
    expect(drafted.status).toBe(202);
    const { askId } = (await drafted.json()) as { askId: string };
    const [entry] = await o.asks();
    expect(entry.id).toBe(askId);
    expect((entry.readFiles ?? []).map((f) => f.originalName)).toEqual([
      "shot.png",
      "notes.txt",
    ]);
    expect(o.discord).toHaveLength(0);

    writeFileSync(join(o.srv.workDir, "shot.png"), "changed after the draft");
    writeFileSync(join(o.srv.workDir, "notes.txt"), "second draft\n");
    const sent = await o.send(askId);
    expect(sent.status).toBeLessThan(300);

    expect(o.discord.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      [
        "POST",
        new URL(`${DISCORD_API_BASE}/channels/${GENERAL}/messages`).pathname,
      ],
    ]);
    const post = o.discord[0];
    expect(post.headers.get("content-type") ?? "").toContain(
      "multipart/form-data",
    );
    const form = await post.formData();
    const payload = JSON.parse(String(form.get("payload_json"))) as {
      content?: string;
      attachments?: { id: number; filename: string }[];
    };
    expect(payload.content).toBe("The office, as it looks now.");
    expect(payload.attachments).toEqual([
      { id: 0, filename: "shot.png" },
      { id: 1, filename: "notes.txt" },
    ]);
    const bytes = async (key: string) => {
      const part = form.get(key);
      return part instanceof Blob
        ? Array.from(new Uint8Array(await part.arrayBuffer()))
        : null;
    };
    expect(await bytes("files[0]")).toEqual(Array.from(PNG));
    expect(await bytes("files[1]")).toEqual(
      Array.from(new TextEncoder().encode("first draft\n")),
    );
  });

  it("a credential store in ?file= is 403 forbidden_path, and no draft opens", async () => {
    const o = await office();
    writeFileSync(join(o.srv.workDir, "shot.png"), PNG);
    const secret = join(o.srv.stateRoot, "secrets", "github-token");
    const refused = await o.reply(
      `?file=shot.png&file=${encodeURIComponent(secret)}`,
      "hi",
    );
    expect(refused.status).toBe(403);
    expect(
      ((await refused.json()) as { error?: { code?: string } }).error?.code,
    ).toBe("forbidden_path");
    expect(await o.asks()).toEqual([]);
    expect(o.discord).toHaveLength(0);
  });
});
