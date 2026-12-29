import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AccountUsageRowWire,
  BackupStatusWire,
  CompanyAccountRes,
  CompanySignInWire,
  CompanyWaitingRes,
  StorageUsageWire,
  UsageBucketWire,
  UsageReportWire,
  MemoryReadRes,
  OfficeSettingsRes,
} from "../shared/contract-shapes.ts";
import type {
  AgentInfo,
  AskMemberWire,
  CronjobListWire,
  CronjobRun,
  LogEntry,
  MembersChatMessage,
  RoomWire,
  TaskItem,
  UserRecord,
} from "../shared/types.ts";
import { isBackSeat } from "../shared/desks.ts";
import type { AppWire, PresenceInfo, ServerMessage } from "../shared/types.ts";
import {
  cronjobRunStreamId,
  LOBBY_ROOM_ID,
  ordinaryRooms,
} from "../shared/types.ts";
import { IN_ROOT_ORDER, OUT_OF_ROOT_ORDER } from "../shared/storage-labels.ts";
import { injectedMemorySize } from "../shared/memory-size.ts";
import { MEMORY_CAPS } from "../shared/memory-caps.ts";
import { _testSetCompanySignInReady } from "../shared/company-sign-in.ts";
import {
  DEMO_ROOM_NAMES,
  DEMO_USERNAME,
  demoApi,
  sendInitialState,
  setDemoFloors,
  setDemoStill,
} from "./demo-server.ts";
import type { Floor } from "../shared/floors.ts";
import { demoAppMockContent } from "./demo-app.ts";
import { addRawListener, removeRawListener } from "./ws.ts";
import { isomuxRequestForToolCall } from "./log-view/tool-call-groups.ts";

function sumBucket(rows: UsageBucketWire[]): UsageBucketWire {
  return rows.reduce(
    (sum, row) => ({
      totalIn: sum.totalIn + row.totalIn,
      cacheRead: sum.cacheRead + row.cacheRead,
      cacheCreation: sum.cacheCreation + row.cacheCreation,
      totalOut: sum.totalOut + row.totalOut,
      costUSD: Number((sum.costUSD + row.costUSD).toFixed(2)),
    }),
    { totalIn: 0, cacheRead: 0, cacheCreation: 0, totalOut: 0, costUSD: 0 },
  );
}

type DemoModule = typeof import("./demo-server.ts");

// The loaded modules under ui/demo/.
const demoAreas = (): string[] =>
  Object.keys(require.cache).filter((key) =>
    key.startsWith(join(import.meta.dir, "demo/")),
  );

function dropDemo(): void {
  for (const key of [...demoAreas(), join(import.meta.dir, "demo-server.ts")])
    delete require.cache[key];
}

// A fresh copy of the demo, which seeds once per copy. Its state is in the
// modules of ui/demo/, so all of them load again. The copy leaves the cache at
// once: a later test file in this process must not get it.
async function freshDemo(): Promise<DemoModule> {
  dropDemo();
  try {
    const demo = await import("./demo-server.ts");
    if (demoAreas().length === 0)
      throw new Error("no module of ui/demo/ was loaded: copies share state");
    return demo;
  } finally {
    dropDemo();
  }
}

// What sendInitialState sends: the office, the board, the schedules and the
// members (the demo sends full user records, with their room access). The
// ghost is held still for the read, so no read here starts the cycle timer
// that the ghost tests below start under fake timers.
function demoSnapshot(
  mod: Pick<DemoModule, "sendInitialState" | "setDemoStill"> = {
    sendInitialState,
    setDemoStill,
  },
) {
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  try {
    mod.setDemoStill(true);
    mod.sendInitialState();
  } finally {
    mod.setDemoStill(false);
    removeRawListener(listen);
  }
  const full = seen.find((m) => m.type === "full_state");
  const tasks = seen.find((m) => m.type === "tasks");
  const cron = seen.find((m) => m.type === "cronjobs_state");
  const users = seen.find((m) => m.type === "users_list");
  if (
    full?.type !== "full_state" ||
    tasks?.type !== "tasks" ||
    cron?.type !== "cronjobs_state" ||
    users?.type !== "users_list"
  )
    throw new Error("sendInitialState sent an incomplete snapshot");
  return {
    agents: full.agents as AgentInfo[],
    rooms: full.rooms as RoomWire[],
    tasks: tasks.tasks as TaskItem[],
    cronjobs: cron.cronjobs as CronjobListWire[],
    users: users.users as UserRecord[],
  };
}

// Task 3c21a724: the demo is an office of several projects and members. Every
// reference the seeds make by agent id or name resolves in the seeded office,
// and every agent has a manager who reaches its room. A rename that misses one
// reference leaves an ask, route or task pointing at nobody, with no error.
// First in the file: later tests spawn agents and add rooms.
describe("demo office fixture", () => {
  it("resolves every agent, member and cronjob reference the seeds make", async () => {
    const snap = demoSnapshot();
    const live = new Map(snap.agents.map((a) => [a.id, a]));
    const agentNames = new Set(snap.agents.map((a) => a.name));
    const usersById = new Map(snap.users.map((u) => [u.id, u]));
    const memberNames = new Set(snap.users.map((u) => u.name));
    const cronIds = new Set(snap.cronjobs.map((j) => j.id));
    const roomIds = new Set(snap.rooms.map((r) => r.id));
    const ordinary = ordinaryRooms(snap.rooms);

    // The office has the shape the task asks for: several project and life
    // rooms, several members, more than one of them managing agents, and room
    // access that differs between members.
    expect(ordinary.length).toBeGreaterThanOrEqual(3);
    expect(snap.users.length).toBeGreaterThanOrEqual(3);
    const managers = new Set(
      snap.agents.flatMap((a) => (a.userId ? [a.userId] : [])),
    );
    expect(managers.size).toBeGreaterThanOrEqual(2);
    expect(
      snap.users.some((u) =>
        ordinary.some((r) => !u.allowedRooms.includes(r.id)),
      ),
    ).toBe(true);

    // Every room agent has a manager: the member's id and name agree, and the
    // member reaches the agent's room.
    for (const agent of snap.agents.filter((a) =>
      ordinary.some((r) => r.id === a.roomId),
    )) {
      const owner = usersById.get(agent.userId ?? "");
      expect({ agent: agent.name, owner: owner?.name ?? null }).toEqual({
        agent: agent.name,
        owner: agent.manager,
      });
      expect(owner?.allowedRooms ?? []).toContain(agent.roomId);
    }

    // Asks: each names a live agent, except office asks (agentId "").
    const asks = (await demoApi("GET", "/api/asks")) as {
      id: string;
      agentId: string;
    }[];
    expect(asks.length).toBeGreaterThan(0);
    for (const ask of asks)
      if (ask.agentId !== "")
        expect({ ask: ask.id, live: live.has(ask.agentId) }).toEqual({
          ask: ask.id,
          live: true,
        });
    const others = (await demoApi("GET", "/api/asks/others")) as {
      id: string;
      agentId: string;
      memberUserId: string;
      member: string | null;
    }[];
    expect(others.length).toBeGreaterThan(0);
    for (const ask of others) {
      expect(live.has(ask.agentId)).toBe(true);
      expect(usersById.get(ask.memberUserId)?.name).toBe(ask.member!);
    }

    // Webhooks, chat routes and apps.
    const hooks = (await demoApi("GET", "/api/webhooks")) as {
      name: string;
      target:
        | { kind: "agent"; agentId: string }
        | { kind: "cronjob"; cronjobId: string };
    }[];
    expect(hooks.some((h) => h.target.kind === "agent")).toBe(true);
    for (const hook of hooks)
      if (hook.target.kind === "agent")
        expect(live.has(hook.target.agentId)).toBe(true);
      else expect(cronIds.has(hook.target.cronjobId)).toBe(true);
    const routes = [
      ...((await demoApi("GET", "/api/discord/routes")) as {
        agentId: string;
      }[]),
      ...((await demoApi("GET", "/api/telegram/routes")) as {
        agentId: string;
      }[]),
    ];
    expect(routes.length).toBeGreaterThanOrEqual(2);
    for (const route of routes) expect(live.has(route.agentId)).toBe(true);
    const apps = (await demoApi("GET", "/api/apps")) as AppWire[];
    expect(apps.some((app) => app.createdByAgentId)).toBe(true);
    for (const app of apps)
      if (app.createdByAgentId)
        expect(live.get(app.createdByAgentId)?.name).toBe(app.createdBy!);
      // An app whose creator was killed keeps the name only: no live agent
      // carries it.
      else expect(agentNames.has(app.createdBy ?? "")).toBe(false);

    // Board tasks: an assignee is a live agent; the author is an agent or a
    // member; the room is a room.
    expect(snap.tasks.length).toBeGreaterThan(0);
    for (const task of snap.tasks) {
      if (task.assignee) expect(agentNames).toContain(task.assignee);
      expect(
        agentNames.has(task.createdBy) || memberNames.has(task.createdBy),
      ).toBe(true);
      if (task.roomId) expect(roomIds).toContain(task.roomId);
    }

    // Schedules: the author is an agent or a member, and every run belongs to
    // a listed schedule.
    for (const job of snap.cronjobs)
      expect(
        agentNames.has(job.createdBy) || memberNames.has(job.createdBy),
      ).toBe(true);
    const runs = (await demoApi("GET", "/api/cron-runs")) as {
      jobs: { cronjobId: string }[];
    };
    for (const job of runs.jobs) expect(cronIds).toContain(job.cronjobId);
  });

  // The landing page embeds the demo with only its first room. That room alone
  // still shows a back room and an agent with an open ask, and no ask, route
  // or app of the embed points at an agent the embed left out.
  it("keeps the embed's one room complete and its references resolved", async () => {
    const embed = await freshDemo();
    embed.setEmbedMode();
    const snap = demoSnapshot(embed);
    const ordinary = ordinaryRooms(snap.rooms);
    expect(ordinary.map((r) => r.name)).toEqual([DEMO_ROOM_NAMES[0]]);
    const live = new Map(snap.agents.map((a) => [a.id, a]));
    expect(snap.agents.some((a) => isBackSeat(a.desk))).toBe(true);

    const asks = (await embed.demoApi("GET", "/api/asks")) as {
      agentId: string;
    }[];
    expect(asks.some((a) => live.has(a.agentId))).toBe(true);
    const refs = [
      ...asks,
      ...((await embed.demoApi("GET", "/api/asks/others")) as {
        agentId: string;
      }[]),
      ...((await embed.demoApi("GET", "/api/discord/routes")) as {
        agentId: string;
      }[]),
    ].map((r) => r.agentId);
    for (const app of (await embed.demoApi("GET", "/api/apps")) as AppWire[])
      if (app.createdByAgentId) refs.push(app.createdByAgentId);
    for (const hook of (await embed.demoApi("GET", "/api/webhooks")) as {
      target: { kind: string; agentId?: string };
    }[])
      if (hook.target.kind === "agent") refs.push(hook.target.agentId ?? "");
    const missing = refs.filter((id) => id !== "" && !live.has(id));
    expect(missing).toEqual([]);
  });
});

// The landing's hero (task d1d69693) names its rooms in the address of the live
// demo, without the company, and a name that matches no room draws no tile, with
// no error. The scene stands still until the page starts it; then the ghosts
// walk, and no envelope flies: nothing turns up that the picture does not hold.
describe("the landing's hero", () => {
  const seenBy = (body: (seen: ServerMessage[]) => void) => {
    const seen: ServerMessage[] = [];
    const listen = (data: string) => seen.push(JSON.parse(data));
    addRawListener(listen);
    try {
      body(seen);
    } finally {
      removeRawListener(listen);
    }
    return seen;
  };

  it("holds every room that the landing pages ask for", async () => {
    const hero = await freshDemo();
    hero.setHeroMode();
    const seen = seenBy(() => hero.sendInitialState());
    const full = seen.find((m) => m.type === "full_state");
    if (full?.type !== "full_state") throw new Error("no full_state sent");
    const rooms = ordinaryRooms(full.rooms).map((r) => r.name);
    const asked = ["", "es/", "ca/", "zh/"].flatMap((lang) =>
      [
        ...readFileSync(
          join(import.meta.dir, `../site/${lang}index.html`),
          "utf8",
        ).matchAll(/\/demo\?embed&(?:amp;)?rooms=([^"'&]+)/g),
      ].flatMap((m) => decodeURIComponent(m[1]).split(",")),
    );
    // The condition this test needs: a landing page asks for rooms.
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((name) => !rooms.includes(name))).toEqual([]);
  });

  it("stands still until it starts and while it is stopped; the ghosts go on from where they stood, and no envelope flies", async () => {
    const hero = await freshDemo();
    jest.useFakeTimers();
    try {
      hero.setHeroMode();
      const stops = (seen: ServerMessage[]) =>
        new Set(
          seen.flatMap((m) =>
            m.type === "presence_list"
              ? [m.entries.map((e) => e.focusedAgentId).join()]
              : [],
          ),
        );
      const held = seenBy(() => {
        hero.sendInitialState();
        jest.advanceTimersByTime(60_000);
      });
      expect(stops(held).size).toBe(1);
      const started = seenBy((seen) => {
        hero.startHero();
        // The first step the page sees is the one the picture holds.
        expect([...stops(seen)]).toEqual([...stops(held)]);
        jest.advanceTimersByTime(60_000);
      });
      expect(stops(started).size).toBeGreaterThan(1);
      const stopped = seenBy(() => {
        hero.stopHero();
        jest.advanceTimersByTime(60_000);
      });
      expect(stops(stopped).size).toBe(0);
      const again = seenBy((seen) => {
        hero.startHero();
        expect([...stops(seen)]).toEqual([...stops(started)].slice(-1));
        jest.advanceTimersByTime(60_000);
      });
      expect(stops(again).size).toBeGreaterThan(1);
      expect(
        [...started, ...stopped, ...again].filter(
          (m) => m.type === "agent_message_flight",
        ).length,
      ).toBe(0);
    } finally {
      hero.setDemoStill(true);
      jest.useRealTimers();
    }
  });
});

// Task f86ef1b6: a visitor reads each ask on its own. An ask offers options and
// starts its reply field on the agent's pick (the recommended option, or a lone
// option such as Done for a step the member does and reports), never on the
// card's plain "done". Each ask curl
// a seeded chat shows opens that same ask, so the chat card and the Inbox
// card agree. A fresh module: later tests in this file answer asks.
describe("demo asks", () => {
  type SeededAsk = {
    id: string;
    agentId: string;
    prompt: string;
    options?: string[];
    recommended?: string;
    office?: unknown;
  };

  async function demoWithAsks() {
    const mod = await freshDemo();
    const asks = [
      ...((await mod.demoApi("GET", "/api/asks")) as SeededAsk[]),
      ...((await mod.demoApi("GET", "/api/asks/others")) as SeededAsk[]),
    ];
    return { mod, asks };
  }

  // The office's own card has its buttons on the lines of the people.
  it("gives every ask of an agent options and a pick", async () => {
    const all = await demoWithAsks();
    const asks = all.asks.filter((ask) => !ask.office);
    // The condition this test needs: the demo seeds asks.
    expect(asks.length).toBeGreaterThan(0);
    const unpicked = asks
      .filter((a) => {
        const options = a.options ?? [];
        if (options.length === 1) return false;
        return a.recommended === undefined || !options.includes(a.recommended);
      })
      .map((a) => a.id);
    expect(unpicked).toEqual([]);
  });

  it("opens in each seeded chat the same ask the Inbox shows", async () => {
    const { mod, asks } = await demoWithAsks();
    const byId = new Map(asks.map((a) => [a.id, a]));
    const seen: ServerMessage[] = [];
    const listen = (data: string) => seen.push(JSON.parse(data));
    addRawListener(listen);
    try {
      mod.setDemoStill(true);
      mod.sendInitialState();
    } finally {
      mod.setDemoStill(false);
      removeRawListener(listen);
    }
    const entries = seen.flatMap((m) =>
      m.type === "log_entry" ? [m.entry as LogEntry] : [],
    );
    const results = new Map(
      entries
        .filter((e) => e.kind === "tool_result")
        .map((e) => [e.metadata?.toolUseId, e.content]),
    );
    const opened: { id: string; chat: Omit<SeededAsk, "id" | "agentId"> }[] =
      [];
    for (const e of entries) {
      if (e.kind !== "tool_call") continue;
      const req = isomuxRequestForToolCall(e.content, e.metadata?.input);
      if (
        req?.method !== "POST" ||
        !/^\/api\/agents\/[^/]+\/asks(\?|$)/.test(req.path)
      )
        continue;
      const query = new URLSearchParams(req.path.split("?")[1] ?? "");
      const options = query.getAll("option");
      const recommended = query.get("recommended");
      const result = JSON.parse(
        String(results.get(e.metadata?.toolId) ?? "{}"),
      ) as { id?: string };
      opened.push({
        id: result.id ?? "",
        chat: {
          prompt: req.bodyFields?.find((f) => f.key === "text")?.value ?? "",
          ...(options.length ? { options } : {}),
          ...(recommended !== null ? { recommended } : {}),
        },
      });
    }
    // The condition this test needs: the seeded chats open asks.
    expect(opened.length).toBeGreaterThan(0);
    const inInbox = opened.map(({ id }) => {
      const ask = byId.get(id);
      return {
        id,
        ask: ask && {
          prompt: ask.prompt,
          ...(ask.options?.length ? { options: ask.options } : {}),
          ...(ask.recommended !== undefined
            ? { recommended: ask.recommended }
            : {}),
        },
      };
    });
    expect(inInbox).toEqual(opened.map(({ id, chat }) => ({ id, ask: chat })));
  });
});

describe("demo fixture data", () => {
  it("loads canned memory for each editable demo scope", async () => {
    for (const scope of ["agent", "room", "office"] as const) {
      const memory = (await demoApi(
        "GET",
        `/api/memory?scope=${scope}&scopeId=demo`,
      )) as MemoryReadRes;
      expect(memory.text.length).toBeGreaterThan(0);
      expect(memory.version.length).toBeGreaterThan(0);
      expect(memory.size).toBe(injectedMemorySize(memory.text));
      expect(memory.cap).toBe(MEMORY_CAPS[scope]);
    }
  });

  it("persists edited agent memory in the demo fixture", async () => {
    const path = "/api/memory?scope=agent&scopeId=memory-test";
    const before = (await demoApi("GET", path)) as MemoryReadRes;
    const text = `${before.text}\nRemember the edited value.`;
    const saved = (await demoApi("PUT", "/api/memory", {
      scope: "agent",
      scopeId: "memory-test",
      text,
      version: before.version,
    })) as { version: string };
    const after = (await demoApi("GET", path)) as MemoryReadRes;
    expect(after.text).toBe(text);
    expect(after.version).toBe(saved.version);
  });

  it("reports every seeded agent and room with production-equivalent totals and ordering", async () => {
    const first = (await demoApi("GET", "/api/usage")) as UsageReportWire;
    const second = (await demoApi("GET", "/api/usage")) as UsageReportWire;

    expect(first).toEqual(second);
    expect(first.agents.map((agent) => agent.name).sort()).toEqual(
      demoSnapshot()
        .agents.map((agent) => agent.name)
        .sort(),
    );
    expect(first.rooms.map((room) => room.name).sort()).toEqual(
      [...DEMO_ROOM_NAMES, "Lobby"].sort(),
    );
    expect(first.agents.map((row) => row.lifetime.costUSD)).toEqual(
      [...first.agents]
        .map((row) => row.lifetime.costUSD)
        .sort((a, b) => b - a),
    );
    expect(first.rooms.map((row) => row.lifetime.costUSD)).toEqual(
      [...first.rooms].map((row) => row.lifetime.costUSD).sort((a, b) => b - a),
    );
    expect(first.cronjobs?.map((row) => row.lifetime.costUSD)).toEqual(
      [...(first.cronjobs ?? [])]
        .map((row) => row.lifetime.costUSD)
        .sort((a, b) => b - a),
    );
    expect(first.total.session).toEqual(
      sumBucket(first.agents.map((row) => row.session)),
    );
    expect(first.total.lifetime).toEqual(
      sumBucket([
        ...first.agents.map((row) => row.lifetime),
        ...(first.cronjobs ?? []).map((row) => row.lifetime),
      ]),
    );
  });

  it("reports all storage categories, an exact office-state subtotal, and coherent backup status", async () => {
    const storage = (await demoApi(
      "GET",
      "/api/storage/usage",
    )) as StorageUsageWire;
    const backup = (await demoApi(
      "GET",
      "/api/backup/status",
    )) as BackupStatusWire;
    const expectedIds = [...IN_ROOT_ORDER, ...OUT_OF_ROOT_ORDER];

    expect(storage.categories.map((category) => category.id)).toEqual(
      expectedIds,
    );
    expect(storage.stateRootBytes).toBe(
      storage.categories
        .filter((category) => IN_ROOT_ORDER.includes(category.id))
        .reduce((sum, category) => sum + category.bytes, 0),
    );
    const backupCategory = storage.categories.find(
      (category) => category.id === "backups",
    );
    expect(backupCategory).toMatchObject({
      available: true,
      path: backup.destDir,
    });
    expect(backup).toMatchObject({ ok: true, error: null, retention: 7 });
  });

  it("keeps the completed cron run coherent across list and transcript routes", async () => {
    const all = (await demoApi("GET", "/api/cron-runs")) as {
      jobs: { cronjobId: string; runs: CronjobRun[] }[];
    };
    const run = all.jobs[0].runs[0];
    const job = demoSnapshot().cronjobs.find((j) => j.id === run.cronjobId)!;
    const perJob = (await demoApi(
      "GET",
      `/api/cronjobs/${run.cronjobId}/runs`,
    )) as {
      runs: CronjobRun[];
    };
    const detail = (await demoApi(
      "GET",
      `/api/cronjobs/${run.cronjobId}/runs/${run.id}`,
    )) as { run: CronjobRun; entries: LogEntry[] };

    // The run's snapshot is of the schedule it belongs to.
    expect(run).toMatchObject({
      cronjobName: job.name,
      status: "completed",
      trigger: "scheduled",
      promptSnapshot: job.prompt,
      agentTypeSnapshot: job.agentType,
      modelFamilySnapshot: job.modelFamily,
      permissionModeSnapshot: job.permissionMode,
      cwdSnapshot: job.cwd,
    });
    expect(run.startedAt).toBeLessThan(run.endedAt!);
    expect(perJob.runs).toEqual([run]);
    expect(detail.run).toEqual(run);
    expect(detail.entries.length).toBeGreaterThan(0);
    expect(
      detail.entries.every(
        (entry) => entry.agentId === cronjobRunStreamId(run.id),
      ),
    ).toBe(true);
    expect(new Set(detail.entries.map((entry) => entry.id)).size).toBe(
      detail.entries.length,
    );
    expect(detail.entries.map((entry) => entry.timestamp)).toEqual(
      [...detail.entries].map((entry) => entry.timestamp).sort((a, b) => a - b),
    );
  });

  // As on the server, a new Claude agent starts in Bypass (task f49289bd).
  it("spawns a Claude agent with no mode in Bypass", async () => {
    const demoRoom = (await demoApi("POST", "/api/rooms", {
      name: "Claude defaults",
    })) as { room: { id: string } };
    const claude = (await demoApi("POST", "/api/agents", {
      name: "Claude Demo Default",
      cwd: "~/demo-claude",
      desk: 0,
      roomId: demoRoom.room.id,
      modelFamily: "opus",
      effort: "high",
      agentType: "claude",
    })) as { agent: { permissionMode: string; agentType: string } };
    expect(claude.agent.agentType).toBe("claude");
    expect(claude.agent.permissionMode).toBe("bypassPermissions");
  });

  // Claude and Codex report a plan allowance, OpenCode does not. A visitor
  // reads the 5h and WK bars in an agent's header and the same two numbers on
  // the engine's office account in the usage card (task 8fdbc022).
  it("gives every Claude and Codex agent, also a new one, its office account's 5h and WK usage", async () => {
    const { rows } = (await demoApi("GET", "/api/office/account-usage")) as {
      rows: AccountUsageRowWire[];
    };
    const account = (engine: string) => {
      const row = rows.find(
        (r) =>
          r.provider === engine && r.owners.some((o) => o.kind === "office"),
      );
      return ["5h", "WK"].map((tag) => {
        const window = row?.windows.find(
          (w) => w.shortLabel === tag && !w.modelFamily,
        );
        return `${tag} ${window?.usedPercent}%`;
      });
    };
    // The bars the header draws: the windows at shownIndexes.
    const bars = (agent: AgentInfo) => {
      const usage = agent.subscriptionUsage;
      return (usage?.shownIndexes ?? []).map((i) => {
        const window = usage!.windows[i];
        return `${window.shortLabel} ${window.usedPercent}%`;
      });
    };
    const { room } = (await demoApi("POST", "/api/rooms", {
      name: "Usage bars",
    })) as { room: { id: string } };
    const spawned: AgentInfo[] = [];
    for (const [desk, agentType] of ["claude", "codex", "opencode"].entries()) {
      const { agent } = (await demoApi("POST", "/api/agents", {
        name: `New ${agentType}`,
        cwd: "~/scratch",
        desk,
        roomId: room.id,
        agentType,
      })) as { agent: AgentInfo };
      spawned.push(agent);
    }
    const seeded = demoSnapshot().agents.filter(
      (agent) => agent.roomId !== room.id,
    );
    for (const engine of ["claude", "codex", "opencode"]) {
      const expected = engine === "opencode" ? [] : account(engine);
      const agents = [...seeded, ...spawned].filter(
        (agent) => agent.agentType === engine,
      );
      expect(agents.length).toBeGreaterThan(1);
      expect(
        agents.map((agent) => ({ name: agent.name, bars: bars(agent) })),
      ).toEqual(agents.map((agent) => ({ name: agent.name, bars: expected })));
    }
  });

  // The spawn dialog sends PUT /access after the spawn for a Privileged
  // agent, its default for an owner (task 9279a412). As on the server
  // (agent-manager applyAccess), the stop and the flag change together, and
  // a grant that does not parse, or one with a pack (task 82da687b), is a
  // 422.
  it("moves an agent between stops with PUT /api/agents/:id/access", async () => {
    const demoRoom = (await demoApi("POST", "/api/rooms", {
      name: "Access stops",
    })) as { room: { id: string } };
    const { agent } = (await demoApi("POST", "/api/agents", {
      name: "Access Demo",
      cwd: "~/demo-access",
      desk: 0,
      roomId: demoRoom.room.id,
      agentType: "claude",
    })) as { agent: { id: string } };
    const fields = (a: Record<string, unknown>) => ({
      access: a.access,
      pack: "pack" in a,
      privileged: a.privileged,
    });
    const put = async (body: unknown) =>
      fields(
        (
          (await demoApi("PUT", `/api/agents/${agent.id}/access`, body)) as {
            agent: Record<string, unknown>;
          }
        ).agent,
      );
    expect(await put({ access: "privileged" })).toEqual({
      access: "privileged",
      pack: false,
      privileged: true,
    });
    expect(await put({ access: "folder" })).toEqual({
      access: "folder",
      pack: false,
      privileged: false,
    });
    expect(await put({ access: "standard" })).toEqual({
      access: "standard",
      pack: false,
      privileged: false,
    });
    for (const body of [
      { access: "admin" },
      { access: "office", pack: { areas: { asks: "write" } } },
    ])
      await expect(
        demoApi("PUT", `/api/agents/${agent.id}/access`, body),
      ).rejects.toMatchObject({ status: 422 });
  });

  it("keeps usage stable across agent and cron fixture mutations", async () => {
    const initial = (await demoApi("GET", "/api/usage")) as UsageReportWire;
    const pm = initial.agents.find((agent) => agent.id === "demo-dev-pm")!;
    expect(pm.lifetime.costUSD).toBe(27.42);

    await demoApi("PATCH", "/api/agents/demo-dev-pm", { name: "Renamed" });
    const renamed = (await demoApi("GET", "/api/usage")) as UsageReportWire;
    expect(renamed.agents.find((agent) => agent.id === pm.id)).toMatchObject({
      name: "Renamed",
      session: pm.session,
      lifetime: pm.lifetime,
    });
    await demoApi("PATCH", "/api/agents/demo-dev-pm", { name: pm.name });

    const spawned = (await demoApi("POST", "/api/agents", {
      name: "Visitor",
      cwd: "~/scratch",
      permissionMode: "default",
      desk: 5,
      roomId: initial.rooms.find((room) => room.name === DEMO_ROOM_NAMES[0])!
        .id,
      instructions: "Answer questions about the demo.",
      outfit: {
        hat: "none",
        color: "#888888",
        hair: "#553322",
        hairStyle: "short",
        skin: "#FDEBD0",
        beard: "none",
        accessory: null,
      },
      modelFamily: "sonnet",
      effort: "high",
      agentType: "claude",
    })) as { agent: { id: string } };
    const afterSpawn = (await demoApi("GET", "/api/usage")) as UsageReportWire;
    expect(
      afterSpawn.agents.find((agent) => agent.id === spawned.agent.id),
    ).toMatchObject({
      name: "Visitor",
      session: {
        totalIn: 0,
        cacheRead: 0,
        cacheCreation: 0,
        totalOut: 0,
        costUSD: 0,
      },
      lifetime: {
        totalIn: 0,
        cacheRead: 0,
        cacheCreation: 0,
        totalOut: 0,
        costUSD: 0,
      },
    });

    const demoRoom = (await demoApi("POST", "/api/rooms", {
      name: "OpenCode defaults",
    })) as { room: { id: string } };
    const openCode = (await demoApi("POST", "/api/agents", {
      name: "OpenCode Demo Default",
      cwd: "~/demo-opencode",
      desk: 0,
      roomId: demoRoom.room.id,
      modelFamily: "opencode/muse-spark-1.2-contributor-free",
      effort: "high",
      agentType: "opencode",
    })) as { agent: { permissionMode: string } };
    expect(openCode.agent.permissionMode).toBe("bypassPermissions");

    const created = (await demoApi("POST", "/api/cronjobs", {
      name: "Party planning reminder",
      schedule: { type: "weekly", weekday: 5, hour: 16, minute: 0 },
      prompt: "Remind the committee to confirm the cake order.",
      cwd: "~/party-planning",
      agentType: "claude",
      modelFamily: "haiku",
      effort: "high",
      permissionMode: "bypassPermissions",
    })) as { id: string };
    const afterCreate = (await demoApi("GET", "/api/usage")) as UsageReportWire;
    expect(
      afterCreate.cronjobs?.find((job) => job.id === created.id)?.lifetime,
    ).toEqual({
      totalIn: 0,
      cacheRead: 0,
      cacheCreation: 0,
      totalOut: 0,
      costUSD: 0,
    });
    await demoApi("DELETE", `/api/cronjobs/${created.id}`);

    const beforeDelete = (await demoApi(
      "GET",
      "/api/usage",
    )) as UsageReportWire;
    const deleted = beforeDelete.cronjobs!.find(
      (job) => job.lifetime.costUSD > 0,
    )!;
    const survivors = new Map(
      beforeDelete
        .cronjobs!.filter((job) => job.id !== deleted.id)
        .map((job) => [job.id, job.lifetime]),
    );
    await demoApi("DELETE", `/api/cronjobs/${deleted.id}`);
    const afterDelete = (await demoApi("GET", "/api/usage")) as UsageReportWire;
    expect(
      new Map(afterDelete.cronjobs!.map((job) => [job.id, job.lifetime])),
    ).toEqual(survivors);
    expect(afterDelete.total.lifetime.costUSD).toBe(
      Number(
        (
          beforeDelete.total.lifetime.costUSD - deleted.lifetime.costUSD
        ).toFixed(2),
      ),
    );
  });

  // One fixture defines a demo app: the Apps tab's list and the page the
  // app opens on. The page content stays off the apps wire.
  it("opens every listed app on its own page and keeps page content off the wire", async () => {
    const apps = (await demoApi("GET", "/api/apps")) as AppWire[];
    expect(apps.length).toBeGreaterThan(0);
    const fallback = demoAppMockContent("");
    for (const app of apps) {
      expect(demoAppMockContent(app.name)).not.toEqual(fallback);
      expect(Object.keys(app)).not.toContain("page");
    }
  });

  // Task 69c5f413: an owner's switch saved in the demo stays saved, and a
  // save of one switch leaves the others as they were.
  it("keeps the office switches a settings save writes", async () => {
    const read = async () =>
      (await demoApi("GET", "/api/office/settings")) as OfficeSettingsRes;
    const before = await read();
    expect(typeof before.limitResume).toBe("boolean");
    expect(typeof before.processIsolation).toBe("boolean");
    await demoApi("PUT", "/api/office/settings", {
      version: before.version,
      limitResume: !before.limitResume,
    });
    const after = await read();
    expect(after).toEqual({
      ...before,
      version: after.version,
      limitResume: !before.limitResume,
    });
    await demoApi("PUT", "/api/office/settings", {
      version: after.version,
      limitResume: before.limitResume,
    });
  });
});

describe("demo Discord card", () => {
  // Task 386ec4d6: Discord cannot check a token from the demo.
  it("a connect is refused with a code the card words, and the bot list stays as it was", async () => {
    const before = (await demoApi("GET", "/api/discord")) as { id: string }[];
    await expect(
      demoApi("POST", "/api/discord/bots", { token: "x" }),
    ).rejects.toMatchObject({ status: 400, code: "check_failed" });
    const after = (await demoApi("GET", "/api/discord")) as { id: string }[];
    expect(after.map((b) => b.id)).toEqual(before.map((b) => b.id));
  });
});

describe("demo room chats", () => {
  it("keeps pin mutations and the served strip consistent", async () => {
    const message = (await demoApi("POST", "/api/rooms/lobby/chat", {
      text: "pin fixture",
    })) as MembersChatMessage;
    const path = `/api/rooms/lobby/chat/${message.id}/pin`;
    const pinned = (await demoApi("PUT", path, {
      active: true,
    })) as MembersChatMessage;
    expect(typeof pinned.pinnedAt).toBe("number");
    const repeated = (await demoApi("PUT", path, {
      active: true,
    })) as MembersChatMessage;
    expect(repeated.pinnedAt).toBe(pinned.pinnedAt);
    const page = (await demoApi("GET", "/api/rooms/lobby/chat")) as {
      pinned: MembersChatMessage[];
    };
    expect(page.pinned.some((pin) => pin.id === message.id)).toBe(true);
    const invalid = await Promise.allSettled([
      demoApi("PUT", path, { active: "yes" }),
      demoApi("PUT", "/api/rooms/lobby/chat/missing/pin", { active: true }),
    ]);
    expect(invalid.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    await demoApi("PUT", path, { active: false });
    const after = (await demoApi("GET", "/api/rooms/lobby/chat")) as {
      pinned: MembersChatMessage[];
    };
    expect(after.pinned.some((pin) => pin.id === message.id)).toBe(false);
  });

  it("serves a canned page and lands a post as the demo viewer", async () => {
    const page = (await demoApi("GET", "/api/rooms/lobby/chat")) as {
      messages: MembersChatMessage[];
      hasMore: boolean;
      unread: number;
    };
    expect(page.messages.length).toBeGreaterThan(0);
    expect(page.hasMore).toBe(false);
    expect(new Set(page.messages.map((m) => m.kind))).toEqual(
      new Set(["user", "api", "agent"]),
    );
    const posted = (await demoApi("POST", "/api/rooms/lobby/chat", {
      text: "hello from the demo",
    })) as MembersChatMessage;
    expect(posted.userName).toBe(DEMO_USERNAME);
    const reactionPath = `/api/rooms/lobby/chat/${posted.id}/thumbs-up`;
    const reacted = (await demoApi("PUT", reactionPath, {
      active: true,
    })) as MembersChatMessage;
    expect(reacted.thumbsUp).toEqual([
      { kind: "user", userId: posted.userId, userName: DEMO_USERNAME },
    ]);
    const repeated = (await demoApi("PUT", reactionPath, {
      active: true,
    })) as MembersChatMessage;
    expect(repeated.thumbsUp).toEqual(reacted.thumbsUp);
    const removed = (await demoApi("PUT", reactionPath, {
      active: false,
    })) as MembersChatMessage;
    expect(removed.thumbsUp).toEqual([]);

    const after = (await demoApi("GET", "/api/rooms/lobby/chat")) as {
      messages: MembersChatMessage[];
    };
    expect(after.messages.at(-1)?.id).toBe(posted.id);
    let threw = false;
    try {
      await demoApi("POST", "/api/rooms/lobby/chat", { text: "   " });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });

  // Task 5b055cf3: every room has its own chat; a new one starts empty.
  it("keeps each room's chat to itself", async () => {
    const { room } = (await demoApi("POST", "/api/rooms", {
      name: "Chat room",
    })) as { room: { id: string } };
    const path = `/api/rooms/${room.id}/chat`;
    const empty = (await demoApi("GET", path)) as {
      messages: MembersChatMessage[];
    };
    expect(empty.messages).toHaveLength(0);
    const posted = (await demoApi("POST", path, {
      text: "only in this room",
    })) as MembersChatMessage;
    const here = (await demoApi("GET", path)) as {
      messages: MembersChatMessage[];
    };
    const lobby = (await demoApi("GET", "/api/rooms/lobby/chat")) as {
      messages: MembersChatMessage[];
    };
    expect({
      here: here.messages.map((m) => m.id),
      inLobby: lobby.messages.some((m) => m.id === posted.id),
    }).toEqual({ here: [posted.id], inLobby: false });
  });
});

// Task 379ae5db: the UI reads and writes every instruction layer through
// GET/PUT .../instructions, so the demo serves them with the same version rule.
it("serves every instruction layer's read and version-guarded write", async () => {
  const { room } = (await demoApi("POST", "/api/rooms", {
    name: "Instructions room",
  })) as { room: { id: string } };
  const roomId = room.id;
  for (const path of [
    "/api/office/instructions",
    `/api/rooms/${roomId}/instructions`,
    "/api/agents/demo-dev-pm/instructions",
    `/api/users/${DEMO_USERNAME}/instructions`,
    "/api/cron-instructions",
  ]) {
    const before = (await demoApi("GET", path)) as {
      instructions: string | null;
      version: string;
    };
    expect([path, typeof before.version]).toEqual([path, "string"]);
    const text = `Demo text for ${path}`;
    await demoApi("PUT", path, { instructions: text, version: before.version });
    const stale = await demoApi("PUT", path, {
      instructions: "stale",
      version: before.version,
    }).catch((error: unknown) => error);
    expect([path, stale]).toMatchObject([
      path,
      { status: 409, code: "version_conflict" },
    ]);
    expect([path, await demoApi("GET", path)]).toMatchObject([
      path,
      { instructions: text },
    ]);
  }
});

it("shows demo task history and restores a deleted task once", async () => {
  const task = (await demoApi("POST", "/api/tasks", {
    title: "Demo audit task",
  })) as import("../shared/types.ts").TaskItem;
  await demoApi("DELETE", `/api/tasks/${task.id}`, undefined);
  const page = (await demoApi(
    "GET",
    `/api/audit-log?targetId=${task.id}`,
    undefined,
  )) as import("../shared/audit.ts").AuditPage;
  expect(page.items[0].deletedTask?.id).toBe(task.id);
  const restored = (await demoApi(
    "POST",
    `/api/tasks/${task.id}/restore`,
    undefined,
  )) as import("../shared/types.ts").TaskItem;
  expect(restored.id).toBe(task.id);
  const history = (await demoApi(
    "GET",
    `/api/tasks/${task.id}/history`,
    undefined,
  )) as import("../shared/audit.ts").TaskHistory;
  expect(history.items[0].operation).toBe("tasks.restore");
  await expect(
    demoApi("POST", `/api/tasks/${task.id}/restore`, undefined),
  ).rejects.toMatchObject({ status: 409 });
});

// Task c9cf3a4b: scripts/loading-check.mjs keeps the demo still, so no ghost
// can move between its snapshots and read as a layout jump. This test runs
// before the cycle test below: the cycle timers are module state.
it("keeps every ghost at one stop while the demo is still", () => {
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  jest.useFakeTimers();
  try {
    setDemoStill(true);
    sendInitialState();
    const full = seen.find((m) => m.type === "full_state");
    if (full?.type !== "full_state") throw new Error("no full_state sent");
    const roomIds = new Set(ordinaryRooms(full.rooms).map((r) => r.id));
    const stopCount = full.agents.filter((a) => roomIds.has(a.roomId)).length;
    // The condition this test needs: more than one stop, so a cycle would move.
    expect(stopCount).toBeGreaterThan(1);
    jest.advanceTimersByTime(30_000 * stopCount);
  } finally {
    setDemoStill(false);
    jest.useRealTimers();
    removeRawListener(listen);
  }
  const stops: PresenceInfo[] = seen.flatMap((m) =>
    m.type === "presence_list" ? m.entries : [],
  );
  expect(stops.length).toBeGreaterThan(0);
  const stopsOf = new Map<string, Set<string | null>>();
  for (const stop of stops) {
    const seenAt = stopsOf.get(stop.userId) ?? new Set();
    seenAt.add(stop.focusedAgentId);
    stopsOf.set(stop.userId, seenAt);
  }
  for (const seenAt of stopsOf.values()) expect(seenAt.size).toBe(1);
});

// Task d587f975: a member's ghost walks the office, so a visitor sees it
// reach the second room. Task 3c21a724: each ghost walks only the rooms its
// member reaches, so it never visits a room kept from them, nor the lobby.
it("walks each ghost through every agent in its member's rooms, and nowhere else", () => {
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  jest.useFakeTimers();
  const roomAgentsOf = new Map<string, { id: string; roomId: string }[]>();
  try {
    sendInitialState();
    const full = seen.find((m) => m.type === "full_state");
    const list = seen.find((m) => m.type === "users_list");
    const first = seen.find((m) => m.type === "presence_list");
    if (full?.type !== "full_state") throw new Error("no full_state sent");
    if (list?.type !== "users_list") throw new Error("no users_list sent");
    if (first?.type !== "presence_list") throw new Error("no ghost sent");
    const ordinary = ordinaryRooms(full.rooms);
    const allAgentsInRooms = full.agents.filter((a) =>
      ordinary.some((r) => r.id === a.roomId),
    );
    const seededRoomIds = ordinary
      .filter((r) => (DEMO_ROOM_NAMES as readonly string[]).includes(r.name))
      .map((r) => r.id);
    // The conditions this test needs: more than one ghost, one member
    // reaches agents in more than one room, every member is kept from an
    // agent in a seeded room (not only in a room an earlier test added), and
    // an agent sits outside every room (the lobby receptionist).
    expect(first.entries.length).toBeGreaterThan(1);
    for (const entry of first.entries) {
      const ghostUser = (list.users as UserRecord[]).find(
        (u) => u.id === entry.userId,
      )!;
      roomAgentsOf.set(
        entry.userId,
        allAgentsInRooms.filter((a) =>
          ghostUser.allowedRooms.includes(a.roomId),
        ),
      );
      expect(
        allAgentsInRooms.some(
          (a) =>
            seededRoomIds.includes(a.roomId) &&
            !ghostUser.allowedRooms.includes(a.roomId),
        ),
      ).toBe(true);
    }
    expect(
      [...roomAgentsOf.values()].some(
        (agents) => new Set(agents.map((a) => a.roomId)).size > 1,
      ),
    ).toBe(true);
    expect(full.agents.length).toBeGreaterThan(allAgentsInRooms.length);
    const most = Math.max(
      ...[...roomAgentsOf.values()].map((agents) => agents.length),
    );
    jest.advanceTimersByTime(30_000 * most);
  } finally {
    jest.useRealTimers();
    removeRawListener(listen);
  }
  const stops: PresenceInfo[] = seen.flatMap((m) =>
    m.type === "presence_list" ? m.entries : [],
  );
  for (const [userId, roomAgents] of roomAgentsOf) {
    const own = stops.filter((stop) => stop.userId === userId);
    const roomOf = new Map(roomAgents.map((a) => [a.id, a.roomId]));
    for (const stop of own)
      expect(stop.currentRoomId).toBe(roomOf.get(stop.focusedAgentId ?? "")!);
    expect([...new Set(own.map((s) => s.focusedAgentId))].sort()).toEqual(
      roomAgents.map((a) => a.id).sort(),
    );
  }
});

// Task 3c21a724: the demo flies envelopes between agents of one room, in
// every room, and only the envelope: no chat gains an entry, so the chats keep
// their seeded length however long the demo runs.
it("flies envelopes between agents of one room, in every room, and adds nothing to any chat", () => {
  // A fresh cycle under the fake clock: still stops the timers an earlier
  // test started.
  setDemoStill(true);
  setDemoStill(false);
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  jest.useFakeTimers();
  let agents: { id: string; roomId: string; desk: number }[] = [];
  let seededEntries = 0;
  try {
    sendInitialState();
    const full = seen.find((m) => m.type === "full_state");
    if (full?.type !== "full_state") throw new Error("no full_state sent");
    agents = full.agents;
    seededEntries = seen.filter((m) => m.type === "log_entry").length;
    // The condition this test needs: the seeded chats hold entries.
    expect(seededEntries).toBeGreaterThan(0);
    jest.advanceTimersByTime(10 * 60_000);
  } finally {
    jest.useRealTimers();
    removeRawListener(listen);
  }
  const flights = seen.flatMap((m) =>
    m.type === "agent_message_flight" ? [m] : [],
  );
  const byId = new Map(agents.map((a) => [a.id, a]));
  const rooms = new Set<string>();
  for (const f of flights) {
    const from = byId.get(f.fromAgentId);
    const to = byId.get(f.toAgentId);
    expect({ from: !!from, to: !!to }).toEqual({ from: true, to: true });
    expect(from!.roomId).toBe(to!.roomId);
    expect(isBackSeat(from!.desk)).toBe(isBackSeat(to!.desk));
    rooms.add(from!.roomId);
  }
  expect(rooms.size).toBe(DEMO_ROOM_NAMES.length);
  expect(seen.filter((m) => m.type === "log_entry").length).toBe(seededEntries);
});

// Task 7f66ff40: the server lists only ordinary rooms on GET /api/me/rooms
// (view.listRooms), so the demo's room pickers must not offer the lobby.
it("lists the ordinary rooms on GET /api/me/rooms, never the lobby", async () => {
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  try {
    sendInitialState();
  } finally {
    removeRawListener(listen);
  }
  const full = seen.find((m) => m.type === "full_state");
  if (full?.type !== "full_state") throw new Error("no full_state sent");
  // The condition this test needs: the demo state holds the lobby.
  expect(full.rooms.some((r) => r.id === LOBBY_ROOM_ID)).toBe(true);
  const { rooms } = (await demoApi("GET", "/api/me/rooms")) as {
    rooms: { id: string; name: string }[];
  };
  expect(rooms).toEqual(
    ordinaryRooms(full.rooms).map((r) => ({ id: r.id, name: r.name })),
  );
});

// Task 35596be5: an owner saves a member's Pinned list from that member's
// Settings page, so the demo serves the route the panel calls.
it("stores a member's Pinned list on PUT /api/users/:username/pinned and sends the record", async () => {
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  try {
    sendInitialState();
    const self = seen.find((m) => m.type === "session_context");
    if (self?.type !== "session_context") throw new Error("no session");
    // The condition: the demo's self is not the member we edit.
    expect(self.context?.username).not.toBe("Marco");
    seen.length = 0;

    await demoApi("PUT", "/api/users/Marco/pinned", {
      pinned: ["demo-receptionist", "demo-dev-pm"],
    });
    const admin = seen.filter((m) => m.type === "user_admin_updated");
    expect(admin.length).toBe(1);
    if (admin[0].type !== "user_admin_updated") throw new Error("unreachable");
    expect(admin[0].user.name).toBe("Marco");
    expect(admin[0].user.pinnedAgents).toEqual([
      "demo-receptionist",
      "demo-dev-pm",
    ]);
    // Another member's list does not reach the self record.
    expect(seen.filter((m) => m.type === "user_self_updated").length).toBe(0);

    // The demo's self: the self record follows too.
    seen.length = 0;
    await demoApi(
      "PUT",
      `/api/users/${encodeURIComponent(self.context!.username)}/pinned`,
      { pinned: ["demo-dev-pm"] },
    );
    const own = seen.filter((m) => m.type === "user_self_updated");
    expect(own.length).toBe(1);
    if (own[0].type !== "user_self_updated") throw new Error("unreachable");
    expect(own[0].user.pinnedAgents).toEqual(["demo-dev-pm"]);
  } finally {
    removeRawListener(listen);
  }
  await expect(
    demoApi("PUT", "/api/users/Nobody/pinned", { pinned: [] }),
  ).rejects.toMatchObject({ status: 404, code: "user_not_found" });
  await expect(
    demoApi("PUT", "/api/users/Marco/pinned", { pinned: "x" }),
  ).rejects.toMatchObject({ status: 422, code: "invalid_pinned" });
});

// Task 4cbcebd8: the demo visitor's theme is their preference. The record
// starts with none, so the site's own light and dark toggle still decides,
// and a pick must not be lost when another preference is saved.
it("starts the visitor with no theme, and keeps a picked one through the next preference", async () => {
  const seen: ServerMessage[] = [];
  const listen = (data: string) => seen.push(JSON.parse(data));
  addRawListener(listen);
  const own = (name: string) =>
    seen
      .flatMap((m) =>
        "users" in m && Array.isArray(m.users)
          ? (m.users as { name: string }[])
          : "user" in m && m.user
            ? [m.user as { name: string }]
            : [],
      )
      .filter((u) => u.name === name) as { theme?: string }[];
  try {
    sendInitialState();
    const session = seen.find((m) => m.type === "session_context");
    if (session?.type !== "session_context") throw new Error("no session");
    const me = session.context!.username;
    expect(own(me).length).toBeGreaterThan(0);
    expect(own(me).every((u) => u.theme === undefined)).toBe(true);
    seen.length = 0;
    await demoApi("PATCH", "/api/me/preferences", { theme: "nord" });
    await demoApi("PATCH", "/api/me/preferences", { voiceName: "Puck" });
    expect(own(me).map((u) => u.theme)).toEqual(["nord", "nord"]);
  } finally {
    removeRawListener(listen);
  }
});

// Task 6801e903: the loading check turns the demo elevator's floors on, so a
// check of the elevator dialog holds its rows' name lookups and then shows
// them. The shipped demo keeps none: a ride would send a visitor to a made-up
// address.
describe("demo floors", () => {
  const DESIGN = "https://design.example.com";
  const OPS = "https://ops.example.com";
  const nameOf = (url: string) =>
    demoApi("GET", `/api/floors/name?url=${encodeURIComponent(url)}`);
  const initialFloors = () => {
    const seen: ServerMessage[] = [];
    const listen = (data: string) => seen.push(JSON.parse(data));
    addRawListener(listen);
    try {
      sendInitialState();
    } finally {
      removeRawListener(listen);
    }
    const full = seen.find((m) => m.type === "full_state");
    if (full?.type !== "full_state") throw new Error("no full_state sent");
    return full.floors ?? [];
  };
  const urls = (floors: Floor[]) => floors.map((f) => f.url).sort();

  it("off (the shipped demo): no floors, and every address is unreachable", async () => {
    setDemoFloors(false);
    expect(initialFloors().length).toBe(0);
    const { floors } = (await demoApi("GET", "/api/floors")) as {
      floors: Floor[];
    };
    expect(floors.length).toBe(0);
    for (const url of [DESIGN, OPS, "https://other.example.com"])
      await expect(nameOf(url)).rejects.toMatchObject({
        code: "office_unreachable",
      });
  });

  it("on: two floors with names, removable, and reset by the next call", async () => {
    const seen: ServerMessage[] = [];
    const listen = (data: string) => seen.push(JSON.parse(data));
    try {
      setDemoFloors(true);
      expect(urls(initialFloors())).toEqual([DESIGN, OPS]);
      const { floors } = (await demoApi("GET", "/api/floors")) as {
        floors: Floor[];
      };
      expect(urls(floors)).toEqual([DESIGN, OPS]);
      // Each floor has its own id, so a remove names one.
      expect(new Set(floors.map((f) => f.id)).size).toBe(2);
      for (const url of [DESIGN, OPS]) {
        const { name } = (await nameOf(url)) as { name: string | null };
        expect(name).toBeTruthy();
      }
      await expect(nameOf("https://other.example.com")).rejects.toMatchObject({
        code: "office_unreachable",
      });
      // Adding a floor still needs another office to answer.
      await expect(
        demoApi("POST", "/api/floors", { url: "https://other.example.com" }),
      ).rejects.toMatchObject({ code: "office_unreachable" });

      const gone = floors.find((f) => f.url === DESIGN)!;
      addRawListener(listen);
      await demoApi("DELETE", `/api/floors/${gone.id}`);
      removeRawListener(listen);
      const updates = seen.flatMap((m) =>
        m.type === "floors_updated" ? [m.floors] : [],
      );
      expect(updates.length).toBe(1);
      expect(urls(updates[0]!)).toEqual([OPS]);
      const after = (await demoApi("GET", "/api/floors")) as {
        floors: Floor[];
      };
      expect(urls(after.floors)).toEqual([OPS]);
      await expect(
        demoApi("DELETE", `/api/floors/${gone.id}`),
      ).rejects.toMatchObject({ code: "floor_not_found" });

      // The next call starts again from both floors.
      setDemoFloors(true);
      expect(urls(initialFloors())).toEqual([DESIGN, OPS]);
    } finally {
      removeRawListener(listen);
      setDemoFloors(false);
    }
    // Off again: today's demo.
    expect(initialFloors().length).toBe(0);
  });
});

// Company sign-in (task ab6183d8) in the demo: the pages show an office that
// uses it, once the feature shows at all.
describe("demo company sign-in", () => {
  const heard: ServerMessage[] = [];
  const hear = (data: string) => void heard.push(JSON.parse(data));
  beforeEach(() => {
    _testSetCompanySignInReady(true);
    heard.length = 0;
    addRawListener(hear);
  });
  afterEach(() => {
    removeRawListener(hear);
    _testSetCompanySignInReady(null);
  });
  // What the member's session said last.
  const session = () =>
    heard
      .flatMap((m) => (m.type === "session_context" ? [m.context] : []))
      .at(-1)!;

  async function open() {
    const demo = await freshDemo();
    const { users } = demoSnapshot(demo);
    const read = <T>(path: string) => demo.demoApi("GET", path) as Promise<T>;
    const accountPath = (user: string) =>
      `/api/users/${encodeURIComponent(user)}/company-account`;
    return {
      ...demo,
      users,
      accountPath,
      account: (user: string) => read<CompanyAccountRes>(accountPath(user)),
      settings: () => read<CompanySignInWire>("/api/company-sign-in"),
      waiting: async () =>
        (await read<CompanyWaitingRes>("/api/company-sign-in/waiting")).people,
      cards: async () =>
        (await read<AskMemberWire[]>("/api/asks")).filter(
          (ask) => ask.companyWaitingCard,
        ),
    };
  }

  // The card in Settings and the page of each member say the same.
  async function expectOneStory(
    demo: Awaited<ReturnType<typeof open>>,
  ): Promise<void> {
    const { enabled, onlyCompany, withoutAccount, marked } =
      await demo.settings();
    const names = (list: { username: string }[]) =>
      list.map((m) => m.username).sort();
    const pages = await Promise.all(
      demo.users.map(async ({ name }) => ({
        name,
        page: await demo.account(name),
      })),
    );
    const where = (is: (page: CompanyAccountRes) => boolean) =>
      pages.flatMap(({ name, page }) => (is(page) ? [name] : [])).sort();
    expect(names(marked)).toEqual(where((page) => page.marked !== null));
    expect(names(withoutAccount)).toEqual(
      where((page) => page.marked === null && !page.connected),
    );
    expect(where((page) => page.connected && page.marked !== null)).toEqual([]);
    // A link opens nothing for a member with an account, and with "Only company
    // accounts" for nobody without the mark.
    expect(where((page) => page.linksOff)).toEqual(
      where(
        (page) =>
          enabled && page.marked === null && (page.connected || onlyCompany),
      ),
    );
    expect(session().companySignIn === true).toBe(enabled);
  }

  it("is on, with one member who has no account yet and waits for an owner", async () => {
    const demo = await open();
    const { live, withoutAccount, marked } = await demo.settings();
    expect(live).toBe(true);
    expect(marked.length).toBeGreaterThan(0);
    expect((await demo.account(DEMO_USERNAME)).connected).toBe(true);
    const people = await demo.waiting();
    expect(people).toHaveLength(1);
    expect(withoutAccount.map((m) => m.username)).toEqual([people[0].member!]);
    expect(await demo.cards()).toHaveLength(1);
    await expectOneStory(demo);
  });

  it("connects the person who waits, and then Only company accounts goes on", async () => {
    const demo = await open();
    const [card] = await demo.cards();
    const [{ id, why, member }] = await demo.waiting();
    expect(
      await demo.demoApi("POST", `/api/company-sign-in/waiting/${id}`, {
        do: "connect",
        why,
        member,
      }),
    ).toMatchObject({ people: [] });
    expect(await demo.waiting()).toEqual([]);
    expect(await demo.cards()).toEqual([]);
    // The open Inbox drops it too.
    expect(JSON.stringify(heard)).toContain(card.id);
    expect((await demo.account(member!)).connected).toBe(true);
    expect((await demo.settings()).withoutAccount).toEqual([]);
    await demo.demoApi("PUT", "/api/company-sign-in/only-company", {
      on: true,
    });
    expect((await demo.settings()).onlyCompany).toBe(true);
    await expectOneStory(demo);
  });

  it("takes a mark, its end, a disconnect and the switch as an office does", async () => {
    const demo = await open();
    const [{ username }] = (await demo.settings()).marked;
    await demo.demoApi("DELETE", `${demo.accountPath(username)}/mark`);
    expect((await demo.account(username)).marked).toBeNull();
    await expectOneStory(demo);
    await demo.demoApi("PUT", `${demo.accountPath(username)}/mark`);
    expect((await demo.account(username)).marked).not.toBeNull();
    await demo.demoApi("DELETE", demo.accountPath(DEMO_USERNAME));
    expect((await demo.account(DEMO_USERNAME)).connected).toBe(false);
    await expectOneStory(demo);
    // A mark takes the account away.
    const connected = demo.users.map(({ name }) => name);
    for (const name of connected)
      if ((await demo.account(name)).connected) {
        await demo.demoApi("PUT", `${demo.accountPath(name)}/mark`);
        expect((await demo.account(name)).marked).not.toBeNull();
        break;
      }
    await demo.demoApi("PUT", "/api/company-sign-in/only-company", {
      on: true,
    });
    await expectOneStory(demo);

    await demo.demoApi("PUT", "/api/company-sign-in/enabled", {
      enabled: false,
    });
    expect((await demo.settings()).enabled).toBe(false);
    await expectOneStory(demo);
    expect(await demo.waiting()).toEqual([]);
    expect(await demo.cards()).toEqual([]);
  });

  it("answers what opens the page of a provider with a sentence, and changes nothing", async () => {
    const demo = await open();
    const before = await demo.settings();
    for (const [method, path] of [
      ["PUT", "/api/company-sign-in"],
      ["POST", "/api/company-sign-in/test"],
      ["POST", `${demo.accountPath(DEMO_USERNAME)}/connect`],
    ] as const) {
      const said = await demo.demoApi(method, path, {}).then(
        () => "",
        (e: unknown) => e,
      );
      expect([path, (said as { name?: string }).name]).toEqual([
        path,
        "ApiError",
      ]);
      expect((said as Error).message).toContain(" ");
    }
    expect(await demo.settings()).toEqual(before);
  });
});
