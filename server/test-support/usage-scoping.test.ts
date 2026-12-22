// /isomux-usage room scoping (task 091d0f6e).
//
// The report is a read surface over room-scoped data, so it follows the same
// ACCESS gate as the other read surfaces (roomAllowedForSession / the visible
// room projection): an office OWNER sees the whole office; a MEMBER sees only
// the rooms they can access - agent rows, room rows, and the total - with cron
// jobs (which carry no room) owner-only.
//
// Direct-call seam against the preload's temp STATE_ROOT, per the
// fork-usage.test.ts idiom: seed sessions.json + agent-history.json by hand,
// hand the report a minimal agents map, assert on its data (and once on the
// rendered markdown).
// Zero LLM calls.

import {
  describe,
  it,
  expect,
  beforeEach,
  afterAll,
  afterEach,
} from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { removeStateDir } from "./temp-state.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  buildUsageReportData,
  renderUsageReport,
  usageAudienceForUser,
  type UsageAudience,
} from "../usage-report.ts";
import { registerProductionCronjobManagerForModuleReads } from "../cronjob-manager.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import type { CronjobManager } from "../cronjob-manager.ts";
import type { ManagedAgent } from "../internal-types.ts";
import type { RoomWire } from "../../shared/types.ts";
import type { UsageReportWire } from "../../shared/contract-shapes.ts";
import { getUserByName, updateUserById } from "../users.ts";

import { LOBBY_ROOM_ID, LOBBY_ROOM } from "../../shared/types.ts";

const ROOM_A = "aaaaaaaa";
const ROOM_B = "bbbbbbbb";

const ROOMS: RoomWire[] = [
  { id: ROOM_A, name: "Room A", prompt: null, canCloseWhenEmpty: false },
  { id: ROOM_B, name: "Room B", prompt: null, canCloseWhenEmpty: true },
];

// The report reads cron jobs through the module-read bridge, which throws when
// no production manager is registered. Register a stub with one cron job that
// has real spend, so "owner sees it / member doesn't" is an assertion about
// scoping rather than about an empty office.
const CRONJOB_COST = 7;
function stubCronjobManager(): void {
  registerProductionCronjobManagerForModuleReads({
    listCronjobs: () => [{ id: "cron-1", name: "Nightly" }],
    readCronjobLifetimeUsage: () => ({
      totalIn: 1000,
      cacheRead: 900,
      cacheCreation: 100,
      totalOut: 200,
      costUSD: CRONJOB_COST,
    }),
  } as unknown as CronjobManager);
}

afterAll(() => {
  // Shared Bun process: don't leak the stub into other test files.
  registerProductionCronjobManagerForModuleReads(null);
});

beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  stubCronjobManager();
});

// Seed one agent's on-disk usage: a single session whose cost is `costUSD`.
// Both the session and lifetime buckets read from this entry.
function seedUsage(agentId: string, costUSD: number): void {
  const dir = join(STATE_ROOT, "logs", agentId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "sessions.json"),
    JSON.stringify({
      s1: {
        topic: null,
        lastModified: 0,
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cacheReadInputTokens: 900,
          cacheCreationInputTokens: 100,
          costUSD,
        },
      },
    }),
  );
}

function seedAgentHistory(
  entries: Record<string, { lastRoomId: string; lastRoomName: string }>,
): void {
  writeFileSync(
    join(STATE_ROOT, "agent-history.json"),
    JSON.stringify(entries),
  );
}

// Only the fields renderUsageReport reads. The cast keeps the fixture honest
// about that (a full ManagedAgent would need a live session + backend).
function liveAgent(id: string, name: string, roomId: string): ManagedAgent {
  return {
    info: { id, name, roomId },
    sessionManager: { sessionId: "s1" },
  } as unknown as ManagedAgent;
}

const OWNER: UsageAudience = { kind: "owner" };
const MEMBER_OF_A: UsageAudience = {
  kind: "member",
  roomIds: new Set([ROOM_A]),
};

// Two live agents, one per room, plus a killed agent that last lived in Room B
// and one with no history entry at all (an "unknown room" bucket).
function seedOffice(): Map<string, ManagedAgent> {
  seedUsage("agent-live-a", 1);
  seedUsage("agent-live-b", 2);
  seedUsage("agent-killed-b", 4);
  seedUsage("agent-killed-unknown", 8);
  seedAgentHistory({
    "agent-killed-b": { lastRoomId: ROOM_B, lastRoomName: "Room B" },
  });
  return new Map([
    ["agent-live-a", liveAgent("agent-live-a", "Alpha", ROOM_A)],
    ["agent-live-b", liveAgent("agent-live-b", "Beta", ROOM_B)],
  ]);
}

// The single "| **Total** |" row's lifetime dollar cell (last column).
function lifetimeTotalUsd(report: string): string {
  const row = report.split("\n").find((l) => l.startsWith("| **Total** |"));
  if (!row) throw new Error("no total row in report");
  const cells = row.split("|").map((c) => c.trim());
  return cells[cells.length - 2];
}

describe("usageAudienceForUser", () => {
  it("fails closed on an unresolved user", () => {
    const audience = usageAudienceForUser(undefined);
    expect(audience.kind).toBe("member");
    expect(audience.kind === "member" && audience.roomIds.size).toBe(0);
  });
});

describe("renderUsageReport room scoping", () => {
  it("counts receptionist spend for owners and lists it for members without room grants", () => {
    seedUsage("receptionist", 3);
    seedUsage("hidden", 11);
    const agents = new Map([
      [
        "receptionist",
        liveAgent("receptionist", "Isomux Receptionist", LOBBY_ROOM_ID),
      ],
      ["hidden", liveAgent("hidden", "Hidden", ROOM_B)],
    ]);
    const owner = buildUsageReportData(agents, [...ROOMS, LOBBY_ROOM], OWNER);
    expect(owner.total.session.costUSD).toBe(14);
    expect(owner.total.lifetime.costUSD).toBe(14 + CRONJOB_COST);
    const member = buildUsageReportData(agents, [...ROOMS, LOBBY_ROOM], {
      kind: "member",
      roomIds: new Set(),
    });
    expect(
      member.agents.map((a) => [a.id, a.roomId, a.lifetime.costUSD]),
    ).toEqual([["receptionist", LOBBY_ROOM_ID, 3]]);
    expect(
      member.rooms.map((r) => [r.id, r.deleted, r.lifetime.costUSD]),
    ).toEqual([[LOBBY_ROOM_ID, false, 3]]);
    expect(member.total.lifetime.costUSD).toBe(3);
    expect(ROOMS.some((r) => r.id === LOBBY_ROOM_ID)).toBe(false);
  });

  it("shows an owner every room, every agent, and schedules", () => {
    const data = buildUsageReportData(seedOffice(), ROOMS, OWNER);
    expect(data.scoped).toBe(false);
    expect(data.agents.map((a) => a.id).sort()).toEqual([
      "agent-live-a",
      "agent-live-b",
    ]);
    // The killed agent with no history lands in a bucket of its own.
    expect(data.rooms.map((r) => [r.id, r.deleted]).sort()).toEqual([
      ["__unknown__", true],
      [ROOM_A, false],
      [ROOM_B, false],
    ]);
    expect(data.cronjobs?.map((c) => c.id)).toEqual(["cron-1"]);
    // 1 + 2 + 4 + 8 agents + 7 cron = 22.
    expect(data.total.lifetime.costUSD).toBe(22);
  });

  it("hides agents, rooms, and their spend outside a member's access", () => {
    const report = renderUsageReport(seedOffice(), ROOMS, MEMBER_OF_A);
    expect(report).toContain("| Alpha | Room A |");
    expect(report).not.toContain("Beta");
    expect(report).toContain("| Room A |");
    expect(report).not.toContain("Room B");
    // Killed agents in a room the member can't reach, and the unknown-room
    // bucket, are owner-only - including their spend, and the schedules'.
    expect(lifetimeTotalUsd(report)).toBe("$1.00");
    const data = buildUsageReportData(seedOffice(), ROOMS, MEMBER_OF_A);
    expect(data.rooms.map((r) => r.id)).toEqual([ROOM_A]);
  });
});

describe("buildUsageReportData parity", () => {
  it("includes accessible killed-agent lifetime spend without exposing an agent row", () => {
    const data = buildUsageReportData(seedOffice(), ROOMS, {
      kind: "member",
      roomIds: new Set([ROOM_B]),
    });
    expect(data.agents.map((a) => a.name)).toEqual(["Beta"]);
    expect(data.rooms.map((r) => r.name)).toEqual(["Room B"]);
    expect(data.rooms[0].session.costUSD).toBe(2);
    expect(data.rooms[0].lifetime.costUSD).toBe(6);
    expect(data.total.lifetime.costUSD).toBe(6);
    expect(data.cronjobs).toBeUndefined();
  });
});

// The direct-call tests above pin the report; this one pins the WIRING - that
// the /isomux-usage handler resolves the AUTHENTICATED CALLER to an audience.
// A regression that dropped the caller (e.g. always passing the owner audience)
// would leave every assertion above green.
// GitHub #109 (task fd6aaeff): /isomux-usage shows the split as the usage
// view does, a row per agent with a split in each of the two tables.
describe("renderUsageReport usage split", () => {
  const starter = (inT: number, out: number) => ({
    in: inT,
    out,
    costUSD: 0,
  });
  // Alpha gets a usage split: 37 office calls, 11 of them messages.
  function seedAlphaSplit(): void {
    const dir = join(STATE_ROOT, "logs", "agent-live-a");
    writeFileSync(
      join(dir, "sessions.json"),
      JSON.stringify({
        s1: {
          topic: null,
          lastModified: 0,
          usage: {
            inputTokens: 10,
            outputTokens: 20,
            cacheReadInputTokens: 900,
            cacheCreationInputTokens: 100,
            costUSD: 1,
          },
          split: {
            startedBy: {
              member: starter(1_010, 20),
              agent: starter(0, 0),
              schedule: starter(0, 0),
              outside: starter(0, 0),
              office: starter(0, 0),
            },
            officeCalls: 37,
            agentMessageCalls: 11,
            office: { in: 505, out: 10 },
            agentMessages: { in: 101, out: 2 },
            context: { officeChars: 4_000, messageChars: 400 },
          },
        },
      }),
    );
  }
  const rowsOf = (report: string, name: string) =>
    report.split("\n").filter((l) => l.startsWith(`| ${name} |`));

  it("adds the agent to both split tables only when it has a split", () => {
    const agents = seedOffice();
    const plain = renderUsageReport(agents, ROOMS, OWNER);
    expect(rowsOf(plain, "Alpha").length).toBe(1);

    seedAlphaSplit();
    const split = renderUsageReport(agents, ROOMS, OWNER);
    const alpha = rowsOf(split, "Alpha");
    expect(alpha.length).toBe(3);
    expect(alpha.some((l) => l.includes("37") && l.includes("11"))).toBe(true);
    // Beta has no split: its agents row only.
    expect(rowsOf(split, "Beta").length).toBe(1);
  });

  // Nil at sign-off (task 3aa6a9bb): the most aggregate table first, and more
  // detail further down, in the same order as Settings > Usage. Each table is
  // found by a row only it has.
  it("orders the tables from the office total down to who started the turns", () => {
    const agents = seedOffice();
    seedAlphaSplit();
    const lines = renderUsageReport(agents, ROOMS, OWNER).split("\n");
    const alpha = "| Alpha | Room A |";
    const at = (match: (l: string) => boolean) => lines.findIndex(match);
    const order = [
      // The office total has dollars; the split total row has none.
      at((l) => l.startsWith("| **Total** |") && l.includes("$")),
      at((l) => l.startsWith("| Room A |")),
      at((l) => l.startsWith("| Nightly |")),
      at((l) => l.startsWith(alpha) && l.includes("$")),
      at((l) => l.startsWith(`${alpha} 37 | 11 |`)),
      at(
        (l) => l.startsWith(alpha) && !l.includes("$") && !l.includes("| 37 |"),
      ),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });
});

// Task fd6aaeff: a schedule's usage split rolls into an owner's office total,
// as its lifetime does; a member's total has no schedules.
describe("buildUsageReportData usage split of schedules", () => {
  it("adds each schedule's split to an owner's total, and not to a member's", () => {
    const agents = seedOffice();
    const startedBy = (schedule: number) => ({
      member: { in: 0, out: 0, costUSD: 0 },
      agent: { in: 0, out: 0, costUSD: 0 },
      schedule: { in: schedule, out: 0, costUSD: 0 },
      outside: { in: 0, out: 0, costUSD: 0 },
      office: { in: 0, out: 0, costUSD: 0 },
    });
    registerProductionCronjobManagerForModuleReads({
      listCronjobs: () => [{ id: "cron-1", name: "Nightly" }],
      readCronjobLifetimeUsage: () => ({
        totalIn: 1000,
        cacheRead: 900,
        cacheCreation: 100,
        totalOut: 0,
        costUSD: CRONJOB_COST,
        split: {
          startedBy: startedBy(1000),
          officeCalls: 7,
          agentMessageCalls: 2,
          office: { in: 300, out: 0 },
          agentMessages: { in: 100, out: 0 },
        },
      }),
    } as unknown as CronjobManager);
    const owner = buildUsageReportData(agents, ROOMS, OWNER).total.split;
    expect(owner?.officeCalls).toBe(7);
    expect(owner?.agentMessageCalls).toBe(2);
    expect(owner?.startedBy.schedule.in).toBe(1000);
    expect(
      buildUsageReportData(agents, ROOMS, MEMBER_OF_A).total.split,
    ).toBeUndefined();
  });
});

describe("/isomux-usage end to end (caller -> audience)", () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  // The command's report is the `system` entry after the last /isomux-usage
  // in the agent's log. Read the live log rather than the JSONL: a freshly
  // spawned agent has no session yet (the command is answered locally, without
  // waking the backend), so nothing is persisted - which is exactly the state a
  // member typing /isomux-usage first thing is in.
  function lastReport(srv: TestServer, agentId: string): string {
    const logs = srv.agentManager.getAgentLogs(agentId);
    const asked = logs.findLastIndex(
      (e) => e.kind === "user_message" && e.content === "/isomux-usage",
    );
    const report = logs[asked + 1];
    if (asked < 0 || report?.kind !== "system")
      throw new Error("no usage report in the agent's log");
    return report.content;
  }

  it("scopes the report to the caller, in the same conversation", async () => {
    const srv = await startTestServer();
    server = srv;
    const roomA = srv.agentManager.getRooms()[0].id;
    const roomB = srv.agentManager.createRoom("Room B");
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    await srv.http(`/api/users/${encodeURIComponent(member.username)}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowedRooms: [roomB] }),
      rawSessionId: owner.rawSessionId,
    });

    const alpha = await srv.agentManager.spawn(
      "Alpha",
      srv.workDir,
      "default",
      0,
      undefined,
      roomA,
    );
    const beta = await srv.agentManager.spawn(
      "Beta",
      srv.workDir,
      "default",
      1,
      undefined,
      roomB,
    );
    if (!alpha || !beta) throw new Error("spawn failed");

    // Both users run the command in the SAME agent's conversation (Beta, in the
    // member's only room), so the only variable is who is asking.
    await srv.agentManager.sendMessage(
      beta.id,
      "/isomux-usage",
      member.username,
    );
    const memberReport = lastReport(srv, beta.id);
    expect(memberReport).toContain("Beta");
    expect(memberReport).toContain("Room B");
    expect(memberReport).not.toContain("Alpha");

    await srv.agentManager.sendMessage(
      beta.id,
      "/isomux-usage",
      owner.username,
    );
    const ownerReport = lastReport(srv, beta.id);
    expect(ownerReport).toContain("Alpha");
    expect(ownerReport).toContain("Beta");
  });
});

describe("GET /api/usage caller scoping", () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it("returns the shared owner and member projections", async () => {
    const srv = await startTestServer();
    server = srv;
    const roomA = srv.agentManager.getRooms()[0].id;
    const roomB = srv.agentManager.createRoom("Room B");
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    await srv.http(`/api/users/${encodeURIComponent(member.username)}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowedRooms: [roomB] }),
      rawSessionId: owner.rawSessionId,
    });
    await srv.agentManager.spawn(
      "Alpha",
      srv.workDir,
      "default",
      0,
      undefined,
      roomA,
    );
    await srv.agentManager.spawn(
      "Beta",
      srv.workDir,
      "default",
      1,
      undefined,
      roomB,
    );

    const memberRes = await srv.http("/api/usage", {
      rawSessionId: member.rawSessionId,
    });
    expect(memberRes.status).toBe(200);
    const memberBody = (await memberRes.json()) as {
      scoped: boolean;
      agents: { name: string; roomId: string }[];
      rooms: { id: string }[];
      cronjobs?: unknown;
    };
    expect(memberBody.scoped).toBe(true);
    expect(memberBody.agents.map((a) => a.name)).toEqual(["Beta"]);
    expect(memberBody.agents.every((a) => a.roomId === roomB)).toBe(true);
    expect(memberBody.rooms.map((r) => r.id)).toEqual([roomB]);
    expect(memberBody.cronjobs).toBeUndefined();

    const ownerRes = await srv.http("/api/usage", {
      rawSessionId: owner.rawSessionId,
    });
    expect(ownerRes.status).toBe(200);
    const ownerBody = (await ownerRes.json()) as {
      scoped: boolean;
      agents: { name: string }[];
      rooms: { id: string }[];
      cronjobs: unknown[];
    };
    expect(ownerBody.scoped).toBe(false);
    expect(ownerBody.agents.map((a) => a.name).sort()).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(ownerBody.rooms.map((r) => r.id).sort()).toEqual(
      [roomA, roomB].sort(),
    );
    expect(Array.isArray(ownerBody.cronjobs)).toBe(true);

    const plain = await srv.agentManager.spawn(
      "Plain",
      srv.workDir,
      "default",
      2,
      undefined,
      roomB,
      undefined,
      undefined,
      undefined,
      member.username,
      "claude",
    );
    const privileged = await srv.agentManager.spawn(
      "Privileged",
      srv.workDir,
      "default",
      3,
      undefined,
      roomB,
      undefined,
      undefined,
      undefined,
      member.username,
      "claude",
    );
    if (!plain || !privileged) throw new Error("agent spawn failed");

    const plainRes = await srv.http("/api/usage", {
      headers: { Authorization: `Bearer ${getAgentTokenRaw(plain.id)!}` },
    });
    expect(plainRes.status).toBe(403);

    await srv.agentManager.setPrivileged(privileged.id, true);
    const privilegedRes = await srv.http("/api/usage", {
      headers: {
        Authorization: `Bearer ${getAgentTokenRaw(privileged.id)!}`,
      },
    });
    expect(privilegedRes.status).toBe(200);
    const privilegedBody = (await privilegedRes.json()) as {
      scoped: boolean;
      agents: { name: string; roomId: string }[];
      rooms: { id: string }[];
      cronjobs?: unknown;
    };
    expect(privilegedBody.scoped).toBe(true);
    expect(privilegedBody.agents.some((a) => a.name === "Alpha")).toBe(false);
    expect(privilegedBody.agents.every((a) => a.roomId === roomB)).toBe(true);
    expect(privilegedBody.rooms.map((r) => r.id)).toEqual([roomB]);
    expect(privilegedBody.cronjobs).toBeUndefined();

    expect((await srv.http("/api/usage")).status).toBe(401);
  });
});

// Task 609eb394: rooms rank by spend. Rooms with equal spend, such as every
// room at $0, follow the caller's own room order.
describe("rooms with equal spend", () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it("follow the caller's room order behind the ranked ones, in the view and the command", async () => {
    const srv = await startTestServer();
    server = srv;
    const first = srv.agentManager.getRooms()[0];
    srv.agentManager.ensureLobby();
    const cedar = srv.agentManager.createRoom("Cedar");
    const birch = srv.agentManager.createRoom("Birch");
    const aspen = srv.agentManager.createRoom("Aspen");
    const owner = await srv.seedOwner("Morgan");
    const teller = await srv.agentManager.spawn(
      "Teller",
      srv.workDir,
      "default",
      0,
      undefined,
      first.id,
    );
    if (!teller) throw new Error("spawn failed");
    // The one room with spend: a killed agent's.
    seedUsage("agent-killed", 5);
    seedAgentHistory({
      "agent-killed": { lastRoomId: aspen, lastRoomName: "Aspen" },
    });
    expect(
      updateUserById(getUserByName(owner.username)!.id, {
        order: [birch, first.id, cedar],
      }).ok,
    ).toBe(true);

    const res = await srv.http("/api/usage", {
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const report = (await res.json()) as UsageReportWire;
    expect(report.rooms.map((r) => [r.id, r.lifetime.costUSD])).toEqual([
      [aspen, 5],
      [LOBBY_ROOM_ID, 0],
      [birch, 0],
      [first.id, 0],
      [cedar, 0],
    ]);

    await srv.agentManager.sendMessage(
      teller.id,
      "/isomux-usage",
      owner.username,
    );
    const lines = srv.agentManager
      .getAgentLogs(teller.id)
      .findLast((e) => e.kind === "system")!
      .content.split("\n");
    const names = ["Aspen", LOBBY_ROOM.name, "Birch", first.name, "Cedar"];
    const at = names.map((name) =>
      lines.findIndex((l) => l.startsWith(`| ${name} |`)),
    );
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });
});
