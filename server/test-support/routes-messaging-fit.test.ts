// Task d6e8b37e, through the real server: a WhatsApp row and a Discord route
// are marked dead at once when their agent stops fitting (a kill, a manager
// change, a move to Chat stop, the member losing the office owner role), so
// when the agent comes back (a revive, a move back, a stop up, the role
// back) the route stays dead until the member saves it again. Before, the
// mark came only from a check at use, so the outcome depended on whether a
// message or a look at the Integrations page came in between.
//
// The rows are read from disk and through forChat/forPlace, never through
// the routes list: the list runs the check itself and would hide a missing
// wiring.
//
// Seam: startTestServer(). The rows are written to disk after boot; no
// bridge and no bot run.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName, setUserRoleById } from "../users.ts";
import { discordRoutes, whatsappRoutes } from "../office-managers.ts";
import { writeLink } from "../whatsapp/store.ts";
import { readRoutes, writeRoutes } from "../whatsapp/routes-store.ts";
import { readDiscordRoutes, writeDiscordRoutes } from "../discord/store.ts";
import type { AgentInfo } from "../../shared/types.ts";
import { agentAccessOf } from "../../shared/agent-access.ts";
import type { WhatsAppRoute } from "../../shared/whatsapp.ts";
import type { DiscordRoute } from "../../shared/discord.ts";

let server: TestServer | null = null;
const folders: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

const PHONE = "447700900111";
const CHAT = "447700900123@s.whatsapp.net";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const CHANNEL = "1300000000000000002";

// Morgan owns the office; Casey is a member with its first room.
async function office() {
  const srv = await startTestServer();
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const casey = await srv.seedMember("Casey");
  const room = srv.agentManager.getRooms()[0].id;
  const o = {
    srv,
    room,
    morgan: morgan.rawSessionId,
    morganId: getUserByName(morgan.username)!.id,
    caseyName: casey.username,
    caseyId: getUserByName(casey.username)!.id,
  };
  const access = await asOwner(o, "PUT", `/api/users/${o.caseyName}/access`, {
    allowedRooms: [room],
  });
  expect(access.status).toBe(200);
  return o;
}
type Office = Awaited<ReturnType<typeof office>>;

async function asOwner(
  o: Pick<Office, "srv" | "morgan">,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await o.srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    rawSessionId: o.morgan,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function spawnCaseys(o: Office): Promise<AgentInfo> {
  const cwd = mkdtempSync(join(tmpdir(), "t-d6e8b37e-fit-"));
  folders.push(cwd);
  const agent = await o.srv.agentManager.spawn(
    "Helper",
    cwd,
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    undefined,
    undefined,
    o.caseyName,
    "claude",
    undefined,
    o.caseyId,
  );
  if (!agent) throw new Error("spawn failed");
  return agent;
}

const waRow = (agentId: string): WhatsAppRoute => ({
  id: "r1",
  chat: CHAT,
  group: false,
  name: "Mom",
  agentId,
  createdAt: 1,
});

const dcRoute = (agentId: string): DiscordRoute => ({
  id: "d1",
  botId: BOT,
  guildId: GUILD,
  scope: "channel",
  targetId: CHANNEL,
  name: "general",
  agentId,
  trigger: "mention",
  replyMode: "ask",
  createdAt: 1,
});

const PLACE = {
  botId: BOT,
  guildId: GUILD,
  channelId: CHANNEL,
  categoryId: null,
};

// The member's row and route to the agent, written to disk.
function routeTo(o: Office, userId: string, agentId: string) {
  writeLink(o.srv.stateRoot, userId, { phone: PHONE, linkedAt: Date.now() });
  writeRoutes(o.srv.stateRoot, userId, {
    phone: PHONE,
    routes: [waRow(agentId)],
  });
  writeDiscordRoutes(o.srv.stateRoot, userId, [dcRoute(agentId)]);
  // The enabling condition: both deliver now.
  expect(whatsappRoutes.forChat(userId, CHAT)?.id).toBe("r1");
  expect(discordRoutes.forPlace(userId, PLACE)?.id).toBe("d1");
}

// The marks on disk, and whether a message would be delivered.
interface RouteState {
  whatsapp: string | null;
  discord: string | null;
  chatDelivers: boolean;
  placeDelivers: boolean;
}

function state(o: Office, userId: string): RouteState {
  return {
    whatsapp: readRoutes(o.srv.stateRoot, userId).routes[0]?.dead ?? null,
    discord: readDiscordRoutes(o.srv.stateRoot, userId)[0]?.dead ?? null,
    chatDelivers: whatsappRoutes.forChat(userId, CHAT) !== null,
    placeDelivers: discordRoutes.forPlace(userId, PLACE) !== null,
  };
}

const deadFor = (reason: string): RouteState => ({
  whatsapp: reason,
  discord: reason,
  chatDelivers: false,
  placeDelivers: false,
});
const live: RouteState = {
  whatsapp: null,
  discord: null,
  chatDelivers: true,
  placeDelivers: true,
};

describe("messaging routes stay dead when their agent comes back", () => {
  it("kill and revive: the manager's and an owner's routes are dead, with no check in between", async () => {
    const o = await office();
    const agent = await spawnCaseys(o);
    routeTo(o, o.caseyId, agent.id);
    routeTo(o, o.morganId, agent.id);

    const killed = await asOwner(o, "DELETE", `/api/agents/${agent.id}`);
    expect(killed.status).toBeLessThan(300);
    const revived = await asOwner(o, "POST", `/api/agents/${agent.id}/revive`, {
      roomId: o.room,
    });
    expect(revived.status).toBe(200);
    expect(o.srv.agentManager.getAgent(agent.id)?.userId).toBe(o.caseyId);

    expect(state(o, o.caseyId)).toEqual(deadFor("agent_gone"));
    expect(state(o, o.morganId)).toEqual(deadFor("agent_gone"));
  });

  it("a manager change away and back: the old manager's routes are dead; an owner's still fit and stay live", async () => {
    const o = await office();
    const agent = await spawnCaseys(o);
    routeTo(o, o.caseyId, agent.id);
    routeTo(o, o.morganId, agent.id);

    const away = await asOwner(o, "PUT", `/api/agents/${agent.id}/manager`, {
      userId: o.morganId,
    });
    expect(away.status).toBe(200);
    const back = await asOwner(o, "PUT", `/api/agents/${agent.id}/manager`, {
      userId: o.caseyId,
    });
    expect(back.status).toBe(200);
    expect(o.srv.agentManager.getAgent(agent.id)?.userId).toBe(o.caseyId);

    expect(state(o, o.caseyId)).toEqual(deadFor("agent_not_yours"));
    expect(state(o, o.morganId)).toEqual(live);
  });

  it("Chat stop and back: the routes are dead", async () => {
    const o = await office();
    const agent = await spawnCaseys(o);
    routeTo(o, o.caseyId, agent.id);
    const before = agentAccessOf(o.srv.agentManager.getAgent(agent.id)!);

    for (const access of ["chat", before]) {
      const res = await asOwner(o, "PUT", `/api/agents/${agent.id}/access`, {
        access,
      });
      expect({ access, status: res.status }).toEqual({ access, status: 200 });
    }
    expect(agentAccessOf(o.srv.agentManager.getAgent(agent.id)!)).toBe(before);
    expect(before).not.toBe("chat");

    expect(state(o, o.caseyId)).toEqual(deadFor("agent_chat_only"));
  });

  it("an owner who loses the role and gets it back: the routes to an agent they do not manage are dead", async () => {
    const o = await office();
    const agent = await spawnCaseys(o);
    const riley = await o.srv.seedMember("Riley");
    const rileyId = getUserByName(riley.username)!.id;
    expect(setUserRoleById(rileyId, "owner")).toBe(true);
    routeTo(o, rileyId, agent.id);

    expect(setUserRoleById(rileyId, "member")).toBe(true);
    expect(setUserRoleById(rileyId, "owner")).toBe(true);

    expect(state(o, rileyId)).toEqual(deadFor("agent_not_yours"));
  });
});
