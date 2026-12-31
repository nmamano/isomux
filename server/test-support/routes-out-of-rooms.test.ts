// Task 00d83732 slice 17, through the real server: a member's WhatsApp row,
// Discord route and Telegram route (task efd4f9dd) to their own agent are
// marked agent_out_of_rooms at once
// when the agent moves to a room the member cannot access, or the member
// loses the grant to its room, and at the boot for a route whose agent
// stopped fitting while the server was down. The mark stays when the reason
// goes (task d6e8b37e: sticky until the member saves the route).
//
// The rows are read from disk and through forChat/forPlace, never through
// the routes list: the list runs the check itself and would hide a missing
// trigger. A Telegram route's delivery check is in routes-telegram.test.ts.
//
// Seam: startTestServer() and restart(). The rows are written to disk; no
// bridge and no bot run, and the Telegram loops a restart starts poll a fake
// API.

import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName } from "../users.ts";
import { discordRoutes, whatsappRoutes } from "../office-managers.ts";
import { listMemberDirs, memberDir, writeLink } from "../whatsapp/store.ts";
import { readRoutes, writeRoutes } from "../whatsapp/routes-store.ts";
import {
  discordMemberDir,
  listDiscordMembers,
  readDiscordRoutes,
  writeDiscordRoutes,
} from "../discord/store.ts";
import type { AgentInfo } from "../../shared/types.ts";
import type { WhatsAppRoute } from "../../shared/whatsapp.ts";
import type { DiscordRoute } from "../../shared/discord.ts";
import type { TelegramRoute } from "../../shared/telegram.ts";
import {
  listBotMembers,
  readRoutes as readTelegramRoutes,
  telegramMemberDir,
  writeBot,
  writeRoutes as writeTelegramRoutes,
} from "../telegram/store.ts";
import { fakeTelegramApi, type FakeTelegramApi } from "./telegram-fake-api.ts";

let server: TestServer | null = null;
const folders: string[] = [];
const locked: string[] = [];
let telegramApi: FakeTelegramApi | null = null;
afterEach(async () => {
  for (const dir of locked.splice(0)) chmodSync(dir, 0o700);
  await server?.stop();
  server = null;
  telegramApi?.restore();
  telegramApi = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

const PHONE = "447700900111";
const CHAT = "447700900123@s.whatsapp.net";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const CHANNEL = "1300000000000000002";
const PLACE = {
  botId: BOT,
  guildId: GUILD,
  channelId: CHANNEL,
  categoryId: null,
};

// Morgan owns the office; Casey is a member granted room A only. Room B
// exists and Casey cannot access it.
async function office() {
  const srv = await startTestServer();
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const casey = await srv.seedMember("Casey");
  const roomA = srv.agentManager.getRooms()[0].id;
  const roomB = srv.agentManager.createRoom("Beta");
  const o = {
    srv,
    roomA,
    roomB,
    morgan: morgan.rawSessionId,
    morganId: getUserByName(morgan.username)!.id,
    caseyName: casey.username,
    caseyId: getUserByName(casey.username)!.id,
  };
  expect(await grant(o, [roomA])).toBe(200);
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

const grantTo = async (
  o: Pick<Office, "srv" | "morgan">,
  username: string,
  allowedRooms: string[],
) =>
  (await asOwner(o, "PUT", `/api/users/${username}/access`, { allowedRooms }))
    .status;
const grant = (
  o: Pick<Office, "srv" | "morgan" | "caseyName">,
  allowedRooms: string[],
) => grantTo(o, o.caseyName, allowedRooms);

const move = async (o: Office, agentId: string, targetRoomId: string) => {
  const res = await asOwner(o, "POST", `/api/agents/${agentId}/move`, {
    targetRoomId,
  });
  expect(res.status).toBe(200);
  expect(o.srv.agentManager.getAgent(agentId)?.roomId).toBe(targetRoomId);
};

async function spawnFor(
  o: Office,
  manager: { name: string; id: string },
  roomId: string,
  name = "Helper",
): Promise<AgentInfo> {
  const cwd = mkdtempSync(join(tmpdir(), "t-00d83732-rooms-"));
  folders.push(cwd);
  const agent = await o.srv.agentManager.spawn(
    name,
    cwd,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    manager.name,
    "claude",
    undefined,
    manager.id,
  );
  if (!agent) throw new Error("spawn failed");
  return agent;
}
const spawnCaseys = (o: Office, roomId: string) =>
  spawnFor(o, { name: o.caseyName, id: o.caseyId }, roomId);

// A member granted room A only.
async function memberInA(o: Office, name: string) {
  const m = await o.srv.seedMember(name);
  expect(await grantTo(o, m.username, [o.roomA])).toBe(200);
  return { name: m.username, id: getUserByName(m.username)!.id };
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

const tgRoute = (agentId: string): TelegramRoute => ({
  id: "t1",
  chat: "-1001234567890",
  name: "Family",
  agentId,
  createdAt: 1,
  replyMode: "ask",
});

// The member's row and routes to the agent, written to disk; the Telegram
// sweeps read only members with a stored bot.
function writeRoutesOf(stateRoot: string, userId: string, agentId: string) {
  writeLink(stateRoot, userId, { phone: PHONE, linkedAt: Date.now() });
  writeRoutes(stateRoot, userId, { phone: PHONE, routes: [waRow(agentId)] });
  writeDiscordRoutes(stateRoot, userId, [dcRoute(agentId)]);
  writeBot(stateRoot, userId, {
    id: "555000111",
    username: "office_bot",
    name: "Office",
    token: "555000111:AAHtelegram-test-token-value-long-enough",
    addedAt: 1,
  });
  writeTelegramRoutes(stateRoot, userId, [tgRoute(agentId)]);
}

// The marks on disk, and whether a message would be delivered.
interface RouteState {
  whatsapp: string | null;
  discord: string | null;
  telegram: string | null;
  chatDelivers: boolean;
  placeDelivers: boolean;
}

function state(o: Office, userId: string): RouteState {
  return {
    whatsapp: readRoutes(o.srv.stateRoot, userId).routes[0]?.dead ?? null,
    discord: readDiscordRoutes(o.srv.stateRoot, userId)[0]?.dead ?? null,
    telegram: readTelegramRoutes(o.srv.stateRoot, userId)[0]?.dead ?? null,
    chatDelivers: whatsappRoutes.forChat(userId, CHAT) !== null,
    placeDelivers: discordRoutes.forPlace(userId, PLACE) !== null,
  };
}
const deadFor = (reason: string): RouteState => ({
  whatsapp: reason,
  discord: reason,
  telegram: reason,
  chatDelivers: false,
  placeDelivers: false,
});
const live: RouteState = {
  whatsapp: null,
  discord: null,
  telegram: null,
  chatDelivers: true,
  placeDelivers: true,
};

describe("a member's route to their own agent outside their rooms is dead at once", () => {
  // MUTANT: onAgentFitChanged without the roomId term (dies on the first
  // dead state); the room term for an office owner (dies on Morgan's live
  // state after the move).
  it("the agent moves to a room the member cannot access, and back: the member's route is dead; an owner's stays live", async () => {
    const o = await office();
    const agent = await spawnCaseys(o, o.roomA);
    writeRoutesOf(o.srv.stateRoot, o.caseyId, agent.id);
    writeRoutesOf(o.srv.stateRoot, o.morganId, agent.id);
    expect(state(o, o.caseyId)).toEqual(live);
    expect(state(o, o.morganId)).toEqual(live);

    await move(o, agent.id, o.roomB);
    expect(state(o, o.caseyId)).toEqual(deadFor("agent_out_of_rooms"));
    expect(state(o, o.morganId)).toEqual(live);

    await move(o, agent.id, o.roomA);
    expect(state(o, o.caseyId)).toEqual(deadFor("agent_out_of_rooms"));
    expect(state(o, o.morganId)).toEqual(live);
  });

  // MUTANT: setOnUserAccessChanged without the allowedRooms term (dies on
  // the first dead state).
  it("the member loses the grant to the agent's room, and gets it back: the route is dead", async () => {
    const o = await office();
    const agent = await spawnCaseys(o, o.roomA);
    writeRoutesOf(o.srv.stateRoot, o.caseyId, agent.id);
    expect(state(o, o.caseyId)).toEqual(live);

    expect(await grant(o, [])).toBe(200);
    expect(state(o, o.caseyId)).toEqual(deadFor("agent_out_of_rooms"));

    expect(await grant(o, [o.roomA])).toBe(200);
    expect(state(o, o.caseyId)).toEqual(deadFor("agent_out_of_rooms"));
  });
});

describe("the boot sweep", () => {
  // The routes are written after the change, so no trigger saw them: only
  // the sweep at the start can mark them. MUTANT: no sweep (dies on the
  // dead states); the sweep before restoreAgents (dies on the live state:
  // every agent reads as gone).
  it("a member's route to their own agent outside their rooms, or to a killed agent, is dead after a restart; a live route stays live", async () => {
    let o = await office();
    const dana = await memberInA(o, "Dana");
    const erin = await memberInA(o, "Erin");
    const home = await spawnCaseys(o, o.roomA);
    // Dana cannot spawn in room B: the owner moves it there.
    const far = await spawnFor(o, dana, o.roomA, "Far");
    await move(o, far.id, o.roomB);
    const gone = await spawnFor(o, erin, o.roomA, "Gone");
    const killed = await asOwner(o, "DELETE", `/api/agents/${gone.id}`);
    expect(killed.status).toBeLessThan(300);
    writeRoutesOf(o.srv.stateRoot, o.caseyId, home.id);
    writeRoutesOf(o.srv.stateRoot, dana.id, far.id);
    writeRoutesOf(o.srv.stateRoot, erin.id, gone.id);
    // The enabling state: nothing marked yet. Erin's route to the killed
    // agent delivers nothing, but carries no mark.
    expect(state(o, o.caseyId)).toEqual(live);
    expect(state(o, dana.id)).toEqual(live);
    expect([
      readRoutes(o.srv.stateRoot, erin.id).routes[0]?.dead ?? null,
      readDiscordRoutes(o.srv.stateRoot, erin.id)[0]?.dead ?? null,
      readTelegramRoutes(o.srv.stateRoot, erin.id)[0]?.dead ?? null,
    ]).toEqual([null, null, null]);

    telegramApi = fakeTelegramApi();
    server = await o.srv.restart();
    o = { ...o, srv: server };
    expect(o.srv.agentManager.getAgent(home.id)?.roomId).toBe(o.roomA);
    expect(o.srv.agentManager.getAgent(far.id)?.roomId).toBe(o.roomB);
    expect(o.srv.agentManager.getAgent(gone.id)).toBeFalsy();
    // The loops the boot started poll the fake, not Telegram.
    const deadline = Date.now() + 2000;
    while (telegramApi.polls() === 0 && Date.now() < deadline)
      await Bun.sleep(10);
    expect(telegramApi.polls()).toBeGreaterThan(0);

    expect(state(o, o.caseyId)).toEqual(live);
    expect(state(o, dana.id)).toEqual(deadFor("agent_out_of_rooms"));
    expect(state(o, erin.id)).toEqual(deadFor("agent_gone"));
  });

  // Task 7c111bba: a promotion keeps the member's list of rooms, and the next
  // boot clears it (migrateOwnersToRuleBasedAccess) before the agents are
  // back. That access change checks the member's routes, and no agent is
  // there yet. The second start in one process also proves that the flag of
  // the first one does not count. MUTANT, per app: its routes module made
  // without agentsRestored (dies on that app's mark in the last state).
  it("a member made an owner keeps their live routes over the restart that clears their list of rooms", async () => {
    let o = await office();
    const agent = await spawnCaseys(o, o.roomA);
    writeRoutesOf(o.srv.stateRoot, o.caseyId, agent.id);
    const promoted = await asOwner(o, "PATCH", `/api/users/${o.caseyName}`, {
      role: "owner",
    });
    expect(promoted.status).toBe(200);
    // The enabling state: an owner with a list of rooms, and live routes.
    const casey = () => {
      const user = getUserByName(o.caseyName)!;
      return { role: user.role, allowedRooms: user.allowedRooms };
    };
    expect(casey()).toEqual({ role: "owner", allowedRooms: [o.roomA] });
    expect(state(o, o.caseyId)).toEqual(live);

    telegramApi = fakeTelegramApi();
    server = await o.srv.restart();
    o = { ...o, srv: server };
    // The boot did clear the list, and the agent is there.
    expect(casey()).toEqual({ role: "owner", allowedRooms: [] });
    expect(o.srv.agentManager.getAgent(agent.id)?.roomId).toBe(o.roomA);
    expect(state(o, o.caseyId)).toEqual(live);
  });

  // One member whose file cannot be written does not stop the sweep of the
  // others or the boot. The member that comes first in the sweep's order
  // gets a read-only folder. MUTANT: no catch per member (the second member
  // is never checked: dies on its state); no catch at the call site either
  // (the restart fails).
  it("a member whose routes cannot be written is skipped; the next member is still marked", async () => {
    let o = await office();
    const agent = await spawnCaseys(o, o.roomA);
    // Files of two ids with no member record: each route is another
    // member's agent, so the sweep must write agent_not_yours for both.
    for (const id of ["u-sweep-1", "u-sweep-2"])
      writeRoutesOf(o.srv.stateRoot, id, agent.id);
    const order = (ids: string[]) =>
      ids.filter((id) => id.startsWith("u-sweep-"));
    const waOrder = order(listMemberDirs(o.srv.stateRoot).map((m) => m.userId));
    const dcOrder = order(listDiscordMembers(o.srv.stateRoot));
    const tgOrder = order(listBotMembers(o.srv.stateRoot));
    expect([waOrder.length, dcOrder.length, tgOrder.length]).toEqual([2, 2, 2]);
    const lock = (dir: string) => {
      chmodSync(dir, 0o500);
      locked.push(dir);
    };
    lock(memberDir(o.srv.stateRoot, waOrder[0]));
    lock(discordMemberDir(o.srv.stateRoot, dcOrder[0]));
    lock(telegramMemberDir(o.srv.stateRoot, tgOrder[0]));

    telegramApi = fakeTelegramApi();
    server = await o.srv.restart();
    o = { ...o, srv: server };
    expect(o.srv.agentManager.getAgent(agent.id)).toBeTruthy();
    expect([
      readRoutes(o.srv.stateRoot, waOrder[0]).routes[0]?.dead ?? null,
      readDiscordRoutes(o.srv.stateRoot, dcOrder[0])[0]?.dead ?? null,
      readTelegramRoutes(o.srv.stateRoot, tgOrder[0])[0]?.dead ?? null,
    ]).toEqual([null, null, null]);
    expect([
      readRoutes(o.srv.stateRoot, waOrder[1]).routes[0]?.dead ?? null,
      readDiscordRoutes(o.srv.stateRoot, dcOrder[1])[0]?.dead ?? null,
      readTelegramRoutes(o.srv.stateRoot, tgOrder[1])[0]?.dead ?? null,
    ]).toEqual(["agent_not_yours", "agent_not_yours", "agent_not_yours"]);
  });
});
