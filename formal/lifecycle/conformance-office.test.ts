// The conformance block of Lifecycle.tla against the server, part 2: the
// facts with no function to call, driven through an office.
//
// SCHEDULE_MAKER: whether a run start checks the limits of the agent that
// made the schedule (office-managers.ts limitRefusal), for a live or killed,
// ordinary or privileged maker. Seen as a run that fails at its start with a
// limit refusal, after the maker was made stricter than the job.
//
// FIT_EVENTS and FIT_SILENT: the changes after which every messaging route
// to the agent is checked at once. The agent changes are read at the agent
// manager's onAgentFitChanged hook; the changes the office makes outside the
// agent manager (a room grant, the owner role) and a move are driven through
// the real server, with the route rows on disk.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, CronjobRun } from "../../shared/types.ts";
import type { DiscordRoute } from "../../shared/discord.ts";
import type { WhatsAppRoute } from "../../shared/whatsapp.ts";
import { createAgentManager } from "../../server/agent-manager.ts";
import { mintAgentToken } from "../../server/identity/tokens.ts";
import { discordRoutes, whatsappRoutes } from "../../server/office-managers.ts";
import {
  createMember,
  deleteUserById,
  getUserByName,
  setUserRoleById,
  updateUserById,
} from "../../server/users.ts";
import { writeLink } from "../../server/whatsapp/store.ts";
import { readRoutes, writeRoutes } from "../../server/whatsapp/routes-store.ts";
import {
  readDiscordRoutes,
  writeDiscordRoutes,
} from "../../server/discord/store.ts";
import { FakeBackend } from "../../server/test-support/fake-backend.ts";
import {
  startTestServer,
  type TestServer,
} from "../../server/test-support/harness.ts";
import {
  parseConformanceBlock,
  strings,
  type TlaValue,
} from "../tla-literal.ts";

const SPEC = readFileSync(join(import.meta.dir, "Lifecycle.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

function setOf(name: string): string[] {
  const v = def(name);
  if (v.kind !== "set") throw new Error(`${name} is not a set`);
  return v.items
    .map((item, i) =>
      item.kind === "string"
        ? item.value
        : strings(item, `${name}[${i}]`).join("|"),
    )
    .sort();
}

const tf = (b: boolean) => (b ? "T" : "F");

let server: TestServer | null = null;
const folders: string[] = [];
const users: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const id of users.splice(0)) deleteUserById(id);
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

// --- SCHEDULE_MAKER ----------------------------------------------------------

// Alice reaches room A. Her agents make schedules through their tokens.
async function scheduleOffice() {
  const srv = await startTestServer();
  server = srv;
  await srv.seedOwner("Morgan");
  const roomA = srv.agentManager.createRoom("Alpha");
  const alice = await srv.seedMember("Alice");
  const aliceId = getUserByName("Alice")!.id;
  expect(updateUserById(aliceId, { allowedRooms: [roomA] }).ok).toBe(true);
  const work = mkdtempSync(join(srv.workDir, "lifecycle-maker-"));

  async function http(
    path: string,
    init: { method: string; body?: unknown; bearer?: string },
  ) {
    const res = await srv.http(path, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
      },
      ...(init.bearer ? {} : { rawSessionId: alice.rawSessionId }),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  // An ordinary agent of Alice's in bypassPermissions, and a Claude
  // schedule it made in a folder inside its own.
  async function makerWithJob(name: string) {
    const home = join(work, name);
    mkdirSync(join(home, "job"), { recursive: true });
    const agent = await srv.agentManager.spawn(
      name,
      home,
      "bypassPermissions",
      undefined,
      undefined,
      roomA,
      undefined,
      undefined,
      undefined,
      "Alice",
      "claude",
      undefined,
      aliceId,
    );
    if (!agent) throw new Error(`spawn ${name} failed`);
    const made = await http("/api/cronjobs", {
      method: "POST",
      bearer: mintAgentToken(agent.id, aliceId),
      body: {
        name: `${name} job`,
        schedule: { type: "interval", minutes: 60 },
        prompt: "check",
        cwd: join(home, "job"),
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        roomId: roomA,
      },
    });
    expect(made.status).toBe(201);
    const jobId = (made.body as { id: string }).id;
    expect(
      srv.cronjobManager.listCronjobs().find((j) => j.id === jobId)
        ?.createdByAgentId,
    ).toBe(agent.id);
    return { agent, jobId };
  }

  // Alice's Run now; true when the start refused it by its maker's limits.
  async function refusedByMaker(jobId: string): Promise<boolean> {
    const res = await http(`/api/cronjobs/${jobId}/runs`, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(200);
    const runId = (res.body as { runId: string }).runId;
    const run = srv.cronjobManager
      .getRunsForCronjob(jobId)
      .find((r) => r.id === runId);
    if (!run) throw new Error(`no run ${runId}`);
    const limit = isLimitRefusal(run);
    // A failure at the start for any other reason is no answer.
    if (run.status === "failed" && !limit)
      throw new Error(`run failed: ${run.errorReason}`);
    return limit;
  }

  return { srv, makerWithJob, refusedByMaker };
}

// The reason of a limit refusal is a catalog message under
// systemEntries.scheduleRun.limit (office-managers.ts limitRunRefusal).
function isLimitRefusal(run: CronjobRun): boolean {
  return (
    run.status === "failed" &&
    (run.errorReasonMessage ?? []).some(
      (part) =>
        typeof part !== "string" &&
        String(part.key).startsWith("systemEntries.scheduleRun.limit."),
    )
  );
}

describe("Lifecycle conformance: SCHEDULE_MAKER", () => {
  it("a run start checks the limits of an ordinary maker, live or killed", async () => {
    const o = await scheduleOffice();
    const strict = (agent: AgentInfo) =>
      o.srv.agentManager.editAgent(agent.id, { permissionMode: "default" });
    const rows: string[] = [];

    // One maker goes live ordinary -> live privileged -> killed privileged.
    const a = await o.makerWithJob("Ada");
    // The enabling condition: the job is within its maker, so it starts.
    expect(await o.refusedByMaker(a.jobId)).toBe(false);
    await strict(a.agent);
    expect(o.srv.agentManager.getAgent(a.agent.id)?.permissionMode).toBe(
      "default",
    );
    rows.push(`live|F|${tf(await o.refusedByMaker(a.jobId))}`);
    expect(
      await o.srv.agentManager.setPrivileged(a.agent.id, true),
    ).toMatchObject({ privileged: true });
    rows.push(`live|T|${tf(await o.refusedByMaker(a.jobId))}`);
    await o.srv.agentManager.kill(a.agent.id);
    expect(o.srv.agentManager.getAgent(a.agent.id)).toBeFalsy();
    rows.push(`killed|T|${tf(await o.refusedByMaker(a.jobId))}`);

    // Another goes live ordinary, made stricter, then killed.
    const b = await o.makerWithJob("Bea");
    await strict(b.agent);
    // The enabling condition: live, it is refused.
    expect(await o.refusedByMaker(b.jobId)).toBe(true);
    await o.srv.agentManager.kill(b.agent.id);
    expect(o.srv.agentManager.getAgent(b.agent.id)).toBeFalsy();
    rows.push(`killed|F|${tf(await o.refusedByMaker(b.jobId))}`);

    expect(setOf("SCHEDULE_MAKER")).toEqual(rows.sort());
  });
});

// --- FIT_EVENTS and FIT_SILENT ----------------------------------------------

// The changes this file drives. The model's two sets must cover exactly
// these, so a change the model adds is a change this file must learn.
const AGENT_MANAGER_CHANGES = [
  "kill",
  "manager",
  "access",
  "spawn",
  "move",
  "rename",
  "revive",
] as const;
const OFFICE_CHANGES = ["rooms", "ownerRoleLost"] as const;

describe("Lifecycle conformance: FIT_EVENTS and FIT_SILENT", () => {
  it("the two sets are disjoint and cover every change this file drives", () => {
    const events = setOf("FIT_EVENTS");
    const silent = setOf("FIT_SILENT");
    expect(events.filter((e) => silent.includes(e))).toEqual([]);
    expect([...events, ...silent].sort()).toEqual(
      [...AGENT_MANAGER_CHANGES, ...OFFICE_CHANGES].sort(),
    );
  });

  function member(name: string): string {
    const made = createMember(name, { role: "member" });
    if (!made.ok) throw new Error(made.error);
    users.push(made.user.id);
    return made.user.id;
  }

  // The agent manager with the hook recorded, and one agent of Alice's in
  // room 1.
  async function managerWithHook() {
    const tag = Math.random().toString(36).slice(2, 8);
    const rooms = ["r1", "r2"].map((r) => `${r}-${tag}`);
    const alice = member(`LcAlice${tag}`);
    const bob = member(`LcBob${tag}`);
    const fired: string[] = [];
    const mgr = createAgentManager({
      resolveBackend: () =>
        new FakeBackend({
          session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
        }),
      officeState: new OfficeState({
        rooms: rooms.map((id) => ({ id, name: id, prompt: null })),
      }),
      initialRooms: [],
      onAgentFitChanged: (agentId) => fired.push(agentId),
    });
    mgr.configureAgentTurnDeps();
    const spawn = async (name: string) => {
      const cwd = mkdtempSync(join(tmpdir(), "t-0181fb86-lc-"));
      folders.push(cwd);
      const info = await mgr.spawn(
        name,
        cwd,
        "default",
        undefined,
        undefined,
        rooms[0],
        undefined,
        undefined,
        undefined,
        "Alice",
        "claude",
        undefined,
        alice,
      );
      if (!info) throw new Error(`spawn ${name} failed`);
      return info.id;
    };
    const id = await spawn(`Agent ${tag}`);
    return { mgr, fired, id, spawn, alice, bob, rooms, tag };
  }

  it("each agent change fires the hook exactly when the model lists it in FIT_EVENTS", async () => {
    const events = setOf("FIT_EVENTS");
    const seen: Record<string, boolean> = {};
    for (const change of AGENT_MANAGER_CHANGES) {
      const o = await managerWithHook();
      // The revive needs a killed agent first, which fires on its own.
      if (change === "revive") await o.mgr.kill(o.id);
      o.fired.length = 0;
      switch (change) {
        case "kill":
          await o.mgr.kill(o.id);
          expect(o.mgr.getAgent(o.id)).toBeFalsy();
          break;
        case "manager":
          await o.mgr.setManager(o.id, o.bob, "Bob", "Owner");
          expect(o.mgr.getAgent(o.id)?.userId).toBe(o.bob);
          break;
        case "access":
          await o.mgr.setAccess(o.id, { access: "chat" });
          expect(o.mgr.getAgent(o.id)?.access).toBe("chat");
          break;
        case "spawn": {
          const other = await o.spawn(`Other ${o.tag}`);
          expect(o.mgr.getAgent(other)).toBeTruthy();
          break;
        }
        case "move":
          expect(o.mgr.moveAgent(o.id, o.rooms[1])).toBe(true);
          expect(o.mgr.getAgent(o.id)?.roomId).toBe(o.rooms[1]);
          break;
        case "rename":
          await o.mgr.editAgent(o.id, { name: `Renamed ${o.tag}` });
          expect(o.mgr.getAgent(o.id)?.name).toBe(`Renamed ${o.tag}`);
          break;
        case "revive": {
          const back = await o.mgr.revive(o.id, o.rooms[0]);
          expect(back.ok).toBe(true);
          expect(o.mgr.getAgent(o.id)).toBeTruthy();
          break;
        }
      }
      seen[change] = o.fired.length > 0;
      // The positive control: the hook is wired in this manager.
      if (!seen[change] && o.mgr.getAgent(o.id)) {
        await o.mgr.setAccess(o.id, { access: "chat" });
        expect({ change, control: o.fired.length > 0 }).toEqual({
          change,
          control: true,
        });
      }
    }
    expect(seen).toEqual(
      Object.fromEntries(
        AGENT_MANAGER_CHANGES.map((c) => [c, events.includes(c)]),
      ),
    );
  });

  // Through the server: Casey (room 1 only) and owner Riley each hold a
  // WhatsApp row and a Discord route to Casey's agent in room 1.
  const PHONE = "447700900111";
  const CHAT = "447700900123@s.whatsapp.net";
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
    botId: "1100000000000000001",
    guildId: "1200000000000000001",
    scope: "channel",
    targetId: "1300000000000000002",
    name: "general",
    agentId,
    trigger: "mention",
    replyMode: "ask",
    createdAt: 1,
  });

  async function routeOffice() {
    const srv = await startTestServer();
    server = srv;
    const morgan = await srv.seedOwner("Morgan");
    const casey = await srv.seedMember("Casey");
    const riley = await srv.seedMember("Riley");
    const caseyId = getUserByName(casey.username)!.id;
    const rileyId = getUserByName(riley.username)!.id;
    const room1 = srv.agentManager.getRooms()[0].id;
    const room2 = srv.agentManager.createRoom("Second");
    const asOwner = async (method: string, path: string, body?: unknown) => {
      const res = await srv.http(path, {
        method,
        headers: { "Content-Type": "application/json" },
        rawSessionId: morgan.rawSessionId,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return res.status;
    };
    const grantCasey = (rooms: string[]) =>
      asOwner("PUT", `/api/users/${casey.username}/access`, {
        allowedRooms: rooms,
      });
    expect(await grantCasey([room1])).toBe(200);
    const cwd = mkdtempSync(join(tmpdir(), "t-0181fb86-lc-"));
    folders.push(cwd);
    const agent = await srv.agentManager.spawn(
      "Helper",
      cwd,
      "default",
      undefined,
      undefined,
      room1,
      undefined,
      undefined,
      undefined,
      casey.username,
      "claude",
      undefined,
      caseyId,
    );
    if (!agent) throw new Error("spawn failed");
    const routeTo = (userId: string) => {
      writeLink(srv.stateRoot, userId, { phone: PHONE, linkedAt: Date.now() });
      writeRoutes(srv.stateRoot, userId, {
        phone: PHONE,
        routes: [waRow(agent.id)],
      });
      writeDiscordRoutes(srv.stateRoot, userId, [dcRoute(agent.id)]);
    };
    // The dead marks on disk: read without a check, which would mark them.
    const marks = (userId: string) => [
      readRoutes(srv.stateRoot, userId).routes[0]?.dead ?? null,
      readDiscordRoutes(srv.stateRoot, userId)[0]?.dead ?? null,
    ];
    // Whether a check at use would find the route unfit now.
    const unfitNow = (userId: string) => {
      const wa = whatsappRoutes.check(
        userId,
        readRoutes(srv.stateRoot, userId).routes[0],
      );
      const dc = discordRoutes.check(
        userId,
        readDiscordRoutes(srv.stateRoot, userId)[0],
      );
      return [wa, dc];
    };
    return {
      srv,
      agent,
      caseyId,
      rileyId,
      room1,
      room2,
      asOwner,
      grantCasey,
      routeTo,
      marks,
      unfitNow,
    };
  }

  it("an office change away and back leaves the route marked exactly when the model lists it in FIT_EVENTS", async () => {
    const events = setOf("FIT_EVENTS");
    const seen: Record<string, boolean> = {};

    // rooms: Casey loses room 1, then gets it back.
    {
      const o = await routeOffice();
      o.routeTo(o.caseyId);
      expect(await o.grantCasey([o.room2])).toBe(200);
      expect(await o.grantCasey([o.room1])).toBe(200);
      seen.rooms = o.marks(o.caseyId).some((m) => m !== null);
      await o.srv.stop();
      server = null;
    }
    // ownerRoleLost: Riley loses the owner role, then gets it back.
    {
      const o = await routeOffice();
      expect(setUserRoleById(o.rileyId, "owner")).toBe(true);
      o.routeTo(o.rileyId);
      expect(setUserRoleById(o.rileyId, "member")).toBe(true);
      expect(setUserRoleById(o.rileyId, "owner")).toBe(true);
      seen.ownerRoleLost = o.marks(o.rileyId).some((m) => m !== null);
      await o.srv.stop();
      server = null;
    }
    expect(seen).toEqual(
      Object.fromEntries(OFFICE_CHANGES.map((c) => [c, events.includes(c)])),
    );
  });

  it("a route of a member who lost the agent's room, or whose agent moved out of it, does not fit, and is marked at once exactly when the model lists the change in FIT_EVENTS", async () => {
    // The enabling condition of the "rooms" and "move" rows: in the away
    // state the route does not fit, so the mark the model expects (or the
    // lack of one) is the change's own, not a fit.
    const events = setOf("FIT_EVENTS");
    const o = await routeOffice();
    o.routeTo(o.caseyId);
    expect(await o.grantCasey([o.room2])).toBe(200);
    expect(o.marks(o.caseyId).some((m) => m !== null)).toBe(
      events.includes("rooms"),
    );
    expect(o.unfitNow(o.caseyId)).toEqual([
      "agent_out_of_rooms",
      "agent_out_of_rooms",
    ]);
    expect(await o.grantCasey([o.room1])).toBe(200);

    // A move out of Casey's rooms through the move route, then back.
    o.routeTo(o.caseyId);
    const away = await o.asOwner("POST", `/api/agents/${o.agent.id}/move`, {
      targetRoomId: o.room2,
      desk: null,
    });
    expect(away).toBe(200);
    // Marked at once exactly when the model lists the move in FIT_EVENTS.
    expect(o.marks(o.caseyId).some((m) => m !== null)).toBe(
      events.includes("move"),
    );
    expect(o.unfitNow(o.caseyId)).toEqual([
      "agent_out_of_rooms",
      "agent_out_of_rooms",
    ]);
  });
});
