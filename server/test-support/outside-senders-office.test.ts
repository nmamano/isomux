// Row 16 on a real office (task 00d83732 slice 16): target.reach and
// target.job against the frozen TS with the office's own lookups (row 4's
// fit answer, the owner's rooms, a room-limited caller), the route's room
// answer as the real server wires it (a route acts with its member's reach,
// Isomux PM 2026-12-06), and a failure of the policy core at the office's
// sites: a route update, the route list, a schedule's agent target at its
// create and at its run, and a webhook's agent target. The unit grids are
// server/policy/outside-senders.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  frozenAgentTargetReachable,
  frozenOwnerMayRunCronjob,
  frozenOwnerReachesAgent,
  type FrozenTargetReachDeps,
} from "./targets-frozen.ts";
import { expectWordedText } from "./worded.ts";
import {
  agentTargetReachable,
  ownerMayRunCronjob,
  ownerReachesAgent,
  type TargetReachDeps,
} from "../identity/target-reach.ts";
import { identityFitsAgent } from "../identity/agent-fit.ts";
import { tokenRooms, type Identity } from "../identity/index.ts";
import { withMemberPack } from "../identity/member-pack.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { isSafeScopeId } from "../memory-store.ts";
import { readDiscordRoutes, writeDiscordRoutes } from "../discord/store.ts";
import {
  readRoutes as readTelegramRoutes,
  writeRoutes as writeTelegramRoutes,
} from "../telegram/store.ts";
import { getUserById, getUserByName, updateUserById } from "../users.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";
import { onDecision, type PolicyRequest } from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import type { DiscordRoute } from "../../shared/discord.ts";
import type { TelegramRoute } from "../../shared/telegram.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { Cronjob, UserRecord } from "../../shared/types.ts";

// Protocol values.
const FACTS_INVALID = "policy_facts_invalid";

let planted = false;
function plant(...ids: string[]): void {
  let text = shippedPolicyText();
  for (const id of ids) {
    const at = text.indexOf(`@id("${id}")`);
    const unless = text.indexOf("unless {", at);
    const end = text.indexOf("};", unless);
    expect([id, at > 0, unless > at, end > unless]).toEqual([
      id,
      true,
      true,
      true,
    ]);
    text = `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`;
  }
  planted = true;
  setCedarPoliciesForTest(text);
}
function restoreRules(): void {
  restoreShippedCedarPolicies();
  planted = false;
}
afterEach(() => {
  if (planted) restoreRules();
});

// The events since the plant: facts-invalid of the planted actions only,
// and at least one.
function takeFailures(actions: RegExp): void {
  const events = takePolicyEvents().map((e) => `${String(e.kind)} ${e.action}`);
  expect(events.length).toBeGreaterThan(0);
  expect(
    events.filter(
      (e) => !(e.startsWith("facts-invalid ") && actions.test(e.slice(14))),
    ),
  ).toEqual([]);
}

// ------------------------------------------------------------ the grid

describe("target.reach and target.job on a real office", () => {
  let srv: TestServer;
  const ids: Record<string, string> = {};
  let roomA = "";
  let roomB = "";
  // A pack whose ceiling is the office stop: its member fits an agent at
  // office and no agent above it. No full-access write area (schedules,
  // webhooks), or the pack would not count and its member would fit every
  // agent.
  const PACK: MemberPack = {
    areas: { agents: "write" },
    agentCeiling: "office",
  };
  const GONE = "u-removed";

  beforeAll(async () => {
    srv = await startTestServer();
    await srv.seedOwner("Morgan");
    roomA = srv.agentManager.getRooms()[0].id;
    roomB = srv.agentManager.createRoom("Room B");
    for (const name of ["Mia", "Nora", "Pia"]) await srv.seedMember(name);
    for (const name of ["Morgan", "Mia", "Nora", "Pia"])
      ids[name] = getUserByName(name)!.id;
    expect(updateUserById(ids.Mia, { allowedRooms: [roomA] }).ok).toBe(true);
    expect(updateUserById(ids.Nora, { allowedRooms: [] }).ok).toBe(true);
    expect(
      updateUserById(ids.Pia, { allowedRooms: [roomA], pack: PACK }).ok,
    ).toBe(true);
    const spawn = async (name: string, roomId: string) => {
      const a = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        roomId,
        undefined,
        undefined,
        undefined,
        "Mia",
        "claude",
        undefined,
        ids.Mia,
      );
      if (!a) throw new Error(`spawn ${name} returned null`);
      return a.id;
    };
    ids.inA = await spawn("In A", roomA);
    ids.inB = await spawn("In B", roomB);
    ids.officeInA = await spawn("Office A", roomA);
    await srv.agentManager.setAccess(ids.officeInA, { access: "office" });
    ids.dead = await spawn("Gone", roomA);
    await srv.agentManager.kill(ids.dead);
    expect(srv.agentManager.getAgent(ids.officeInA)?.access).toBe("office");
  }, 60_000);

  afterAll(async () => {
    await srv?.stop();
  });

  const accessibleRoomIdsFor = (user: UserRecord) =>
    user.role === "owner"
      ? new Set(srv.agentManager.getOrdinaryRooms().map((r) => r.id))
      : new Set(user.allowedRooms);
  const deps = (): TargetReachDeps => ({
    userById: (id) => getUserById(id) ?? null,
    agentRoomId: (id) => srv.agentManager.getAgent(id)?.roomId ?? null,
    inAccessibleRooms: (user, roomId) => accessibleRoomIdsFor(user).has(roomId),
    guardDeps: () => srv.guardDeps,
  });
  const frozenDeps = (): FrozenTargetReachDeps => ({
    ...deps(),
    accessibleRoomIdsFor,
    isSafeScopeId,
    tokenRooms,
    ownerFits: (owner, agentId) =>
      identityFitsAgent(
        withMemberPack(
          {
            scope: "user",
            userId: owner.id,
            role: owner.role,
            capabilities: [],
          },
          (id) => getUserById(id),
        ),
        agentId,
        srv.guardDeps,
      ),
  });
  const OWNERS = () => [ids.Morgan, ids.Mia, ids.Nora, ids.Pia, GONE, null];
  const AGENTS = () => [
    ids.inA,
    ids.inB,
    ids.officeInA,
    ids.dead,
    "nope",
    "../x",
  ];
  // The writer: an unlimited session, and tokens limited to room A or B.
  const callers = (): [string, Identity][] => {
    const base = { userId: ids.Morgan, role: "owner", capabilities: [] };
    return [
      ["session", { ...base, scope: "user" } as unknown as Identity],
      [
        "token on A",
        {
          ...base,
          scope: "api",
          apiTokenLimits: { rooms: [roomA] },
        } as unknown as Identity,
      ],
      [
        "token on B",
        {
          ...base,
          scope: "api",
          apiTokenLimits: { rooms: [roomB] },
        } as unknown as Identity,
      ],
    ];
  };

  function seen<T>(
    action: string,
    fn: () => T,
  ): { value: T; requests: PolicyRequest[] } {
    const requests: PolicyRequest[] = [];
    const off = onDecision((req) => {
      if (req.action === action) requests.push(req);
    });
    try {
      return { value: fn(), requests };
    } finally {
      off();
    }
  }
  const reach = (req: PolicyRequest, reached: Set<string>) => {
    for (const [k, v] of Object.entries(req.principal))
      reached.add(`principal.${k}=${String(v)}`);
    for (const [k, v] of Object.entries(req.resource))
      reached.add(`resource.${k}=${String(v)}`);
  };

  // MUTANT: in the rules, drop the room, fit or caller condition; in the
  // loader, ask the owner's room through the caller, read the fit before
  // the room, or read an unsafe id's owner; in the map, call an unsafe id
  // unavailable (each dies on the list).
  test("ownerReachesAgent and agentTargetReachable answer as the frozen rule on every owner, agent and writer", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<string>();
    // The cell the fit condition alone decides: the owner reaches the room
    // and does not fit the agent (Pia's pack and the agent at Standard).
    let roomNoFit = 0;
    for (const owner of OWNERS())
      for (const agentId of AGENTS()) {
        const ts = frozenOwnerReachesAgent(owner, agentId, frozenDeps());
        const { value: live, requests } = seen("target.reach", () =>
          ownerReachesAgent(owner, agentId, deps()),
        );
        for (const r of requests) reach(r, reached);
        for (const { resource } of requests) {
          const { roomAccess, fits } = resource as Record<string, unknown>;
          if (roomAccess === true && fits === false) roomNoFit++;
        }
        answers.add(ts);
        if (requests.length !== 1)
          wrong.push(
            `dispatch ${owner} ${agentId}: ${requests.length} decisions`,
          );
        if (live !== ts)
          wrong.push(
            `dispatch ${owner} ${agentId}: frozen ${ts}, live ${JSON.stringify(live)}`,
          );
        for (const [name, identity] of callers()) {
          const tsWrite = frozenAgentTargetReachable(
            identity,
            owner,
            agentId,
            frozenDeps(),
          );
          const { value: liveWrite, requests: writes } = seen(
            "target.reach",
            () => agentTargetReachable(identity, owner, agentId, deps()),
          );
          for (const r of writes) reach(r, reached);
          // A refusal keeps the owner part's kind (an unsafe id is invalid_id).
          const want = tsWrite
            ? "ok"
            : ts === "invalid_id"
              ? "invalid_id"
              : "unavailable";
          if (writes.length !== 1)
            wrong.push(
              `write ${name} ${owner} ${agentId}: ${writes.length} decisions`,
            );
          if (liveWrite !== want)
            wrong.push(
              `write ${name} ${owner} ${agentId}: want ${want}, live ${JSON.stringify(liveWrite)}`,
            );
        }
      }
    expect(roomNoFit).toBeGreaterThan(0);
    expect([...answers].sort()).toEqual(["invalid_id", "ok", "unavailable"]);
    expect([...reached].sort()).toEqual(
      [
        "resource.use=dispatch",
        "resource.use=write",
        ...["known", "callerLimited"].flatMap((k) => [
          `principal.${k}=false`,
          `principal.${k}=true`,
        ]),
        ...[
          "validId",
          "placed",
          "roomAccess",
          "fits",
          "callerRoomAccess",
        ].flatMap((k) => [`resource.${k}=false`, `resource.${k}=true`]),
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // MUTANT: an office owner who must own the job, a member who runs any
  // job, or a removed member who runs the job it made (each dies on the
  // list).
  test("ownerMayRunCronjob answers as the frozen rule on every owner and job", () => {
    const jobs = [
      { id: "j-mia", userId: ids.Mia },
      { id: "j-none", userId: null },
      { id: "j-gone", userId: GONE },
    ];
    const jobDeps = {
      userById: (id: string) => getUserById(id) ?? null,
      listCronjobs: () => jobs,
    };
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const owner of OWNERS())
      for (const jobId of ["j-mia", "j-none", "j-gone", "j-missing"]) {
        const ts = frozenOwnerMayRunCronjob(owner, jobId, jobDeps);
        const { value: live, requests } = seen("target.job", () =>
          ownerMayRunCronjob(owner, jobId, jobDeps),
        );
        for (const r of requests) reach(r, reached);
        if (requests.length !== 1)
          wrong.push(`${owner} ${jobId}: ${requests.length} decisions`);
        if (live !== ts)
          wrong.push(
            `${owner} ${jobId}: frozen ${ts}, live ${JSON.stringify(live)}`,
          );
      }
    expect([...reached].sort()).toEqual(
      [
        ...["known", "isOfficeOwner"].flatMap((k) => [
          `principal.${k}=false`,
          `principal.${k}=true`,
        ]),
        ...["jobExists", "ownsJob"].flatMap((k) => [
          `resource.${k}=false`,
          `resource.${k}=true`,
        ]),
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ the office's sites

interface Res {
  status: number;
  body: unknown;
}
type Caller = { rawSessionId?: string; bearer?: string };
const codeOf = (res: Res) =>
  (res.body as { error?: { code?: string } } | null)?.error?.code ?? null;

async function api(
  srv: TestServer,
  method: string,
  path: string,
  caller: Caller,
  body?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (caller.bearer) headers.Authorization = `Bearer ${caller.bearer}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method,
    headers,
    rawSessionId: caller.rawSessionId,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

describe("row 16 at the office's sites", () => {
  let server: TestServer | null = null;
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  const BOT = "1100000000000000001";
  const route = (id: string, agentId: string): DiscordRoute => ({
    id,
    botId: BOT,
    guildId: "1200000000000000001",
    scope: "channel",
    targetId: "1300000000000000001",
    name: id,
    agentId,
    trigger: "all",
    replyMode: "ask",
    createdAt: 1,
  });

  // Alice reaches room A only; her agents sit in A and in B.
  async function office() {
    const srv = (server = await startTestServer());
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const aliceId = getUserByName("Alice")!.id;
    const roomA = srv.agentManager.getRooms()[0].id;
    const roomB = srv.agentManager.createRoom("Beta");
    expect(updateUserById(aliceId, { allowedRooms: [roomA] }).ok).toBe(true);
    const spawn = async (name: string, roomId: string) => {
      const a = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        roomId,
        undefined,
        undefined,
        undefined,
        "Alice",
        "claude",
        undefined,
        aliceId,
      );
      if (!a) throw new Error(`spawn ${name} returned null`);
      return a;
    };
    const inA = await spawn("Helper", roomA);
    const inB = await spawn("Far", roomB);
    return {
      srv,
      owner: { rawSessionId: owner.rawSessionId } as Caller,
      alice: { rawSessionId: alice.rawSessionId } as Caller,
      aliceId,
      inA,
      inB,
      bot: { bearer: mintAgentToken(inA.id, aliceId) } as Caller,
    };
  }
  const deadOf = (o: Awaited<ReturnType<typeof office>>) =>
    readDiscordRoutes(o.srv.stateRoot, o.aliceId).map((r) => [
      r.id,
      r.dead ?? null,
    ]);
  // Telegram's routes take the same check (task efd4f9dd).
  const tgRoute = (
    id: string,
    chat: string,
    agentId: string,
  ): TelegramRoute => ({
    id,
    chat,
    name: id,
    agentId,
    createdAt: 1,
    replyMode: "ask",
  });
  const tgDeadOf = (o: Awaited<ReturnType<typeof office>>) =>
    readTelegramRoutes(o.srv.stateRoot, o.aliceId).map((r) => [
      r.id,
      r.dead ?? null,
    ]);

  // R1b: the room answer is the one a direct message from the member gets.
  // MUTANT: the wiring that answers true for every room, or asks the room of
  // the route's member through accessibleRoomIdsFor of another member (dies
  // on the list).
  it("a member's route feeds its own agent in a room it reaches, and marks the one in another room out of rooms, on Discord and Telegram", async () => {
    const o = await office();
    writeDiscordRoutes(o.srv.stateRoot, o.aliceId, [
      route("d_a", o.inA.id),
      route("d_b", o.inB.id),
    ]);
    writeTelegramRoutes(o.srv.stateRoot, o.aliceId, [
      tgRoute("t_a", "-1001", o.inA.id),
      tgRoute("t_b", "-1002", o.inB.id),
    ]);
    expect(
      (await api(o.srv, "GET", "/api/discord/routes", o.alice)).status,
    ).toBe(200);
    expect(
      (await api(o.srv, "GET", "/api/telegram/routes", o.alice)).status,
    ).toBe(200);
    expect(deadOf(o)).toEqual([
      ["d_a", null],
      ["d_b", "agent_out_of_rooms"],
    ]);
    expect(tgDeadOf(o)).toEqual([
      ["t_a", null],
      ["t_b", "agent_out_of_rooms"],
    ]);
    // The same two agents for a direct message from Alice: room A passes,
    // room B does not.
    const direct = async (agentId: string) =>
      (
        await api(o.srv, "POST", `/api/agents/${agentId}/messages`, o.alice, {
          text: "hi",
        })
      ).status;
    expect([(await direct(o.inA.id)) < 300, await direct(o.inB.id)]).toEqual([
      true,
      403,
    ]);
  });

  // D1: a failure writes no dead mark; an update answers 500 with the code.
  // MUTANT: check marks the failure as a dead kind, or the update reads it
  // as an allow or as the 400 (dies on the list).
  it("a failure of the route check: the list marks nothing dead and an update answers 500 with the code, on Discord and Telegram", async () => {
    const o = await office();
    writeDiscordRoutes(o.srv.stateRoot, o.aliceId, [route("d_a", o.inA.id)]);
    plant("sender-facts-invalid");
    expect(
      (await api(o.srv, "GET", "/api/discord/routes", o.alice)).status,
    ).toBe(200);
    expect(deadOf(o)).toEqual([["d_a", null]]);
    const updated = await api(
      o.srv,
      "PATCH",
      "/api/discord/routes/d_a",
      o.alice,
      { name: "renamed" },
    );
    expect([updated.status, codeOf(updated)]).toEqual([500, FACTS_INVALID]);
    expect(
      readDiscordRoutes(o.srv.stateRoot, o.aliceId).map((r) => r.name),
    ).toEqual(["d_a"]);
    // Telegram's list and PATCH answer the same.
    writeTelegramRoutes(o.srv.stateRoot, o.aliceId, [
      tgRoute("t_a", "-1001", o.inA.id),
    ]);
    expect(
      (await api(o.srv, "GET", "/api/telegram/routes", o.alice)).status,
    ).toBe(200);
    expect(tgDeadOf(o)).toEqual([["t_a", null]]);
    const tgUpdated = await api(
      o.srv,
      "PATCH",
      "/api/telegram/routes/t_a",
      o.alice,
      { name: "renamed" },
    );
    expect([tgUpdated.status, codeOf(tgUpdated)]).toEqual([500, FACTS_INVALID]);
    expect(
      readTelegramRoutes(o.srv.stateRoot, o.aliceId).map((r) => r.name),
    ).toEqual(["t_a"]);
    takeFailures(/^sender\.route$/);
    // The enabling condition: with the rules back, the updates pass.
    restoreRules();
    expect(
      (
        await api(o.srv, "PATCH", "/api/discord/routes/d_a", o.alice, {
          name: "renamed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api(o.srv, "PATCH", "/api/telegram/routes/t_a", o.alice, {
          name: "renamed",
        })
      ).status,
    ).toBe(200);
  });

  // D6: a schedule or a webhook with an agent target answers 500 with the
  // code at its create, and nothing is made. MUTANT: the cron or webhook
  // route reads the failure as an allow, or as its 404 or 403 (dies on the
  // list).
  it("a failure of the target check: a schedule and a webhook with an agent target answer 500 and are not made", async () => {
    const o = await office();
    const jobBody = {
      name: "Ping",
      schedule: { type: "interval", minutes: 60 },
      prompt: "ping",
      target: { kind: "agent", agentId: o.inA.id },
    };
    const hookBody = {
      name: "hook",
      scheme: "github-hmac-sha256",
      rules: [{ event: "pull_request" }],
      target: { kind: "agent", agentId: o.inA.id },
    };
    const jobs = () => o.srv.cronjobManager.listCronjobs().length;
    const hooks = async () =>
      ((await api(o.srv, "GET", "/api/webhooks", o.owner)).body as unknown[])
        .length;
    const start = { jobs: jobs(), hooks: await hooks() };
    plant("target-facts-invalid");
    const created = await api(o.srv, "POST", "/api/cronjobs", o.alice, jobBody);
    const hooked = await api(o.srv, "POST", "/api/webhooks", o.alice, hookBody);
    expect([
      created.status,
      codeOf(created),
      hooked.status,
      codeOf(hooked),
    ]).toEqual([500, FACTS_INVALID, 500, FACTS_INVALID]);
    expect({ jobs: jobs(), hooks: await hooks() }).toEqual(start);
    takeFailures(/^target\.reach$/);
    // The enabling condition: with the rules back, both are made.
    restoreRules();
    expect([
      (await api(o.srv, "POST", "/api/cronjobs", o.alice, jobBody)).status,
      (await api(o.srv, "POST", "/api/webhooks", o.alice, hookBody)).status,
    ]).toEqual([201, 201]);
  });

  // D6: a run of a schedule with an agent target is skipped with its own
  // reason, never agentUnreachable. MUTANT: the delivery reads the failure
  // as "ok" (dies: the agent gets the message) or as unreachable (dies on
  // the reason).
  it("a failure of the target check: a run of a schedule with an agent target is skipped with its own reason", async () => {
    const o = await office();
    const made = await api(o.srv, "POST", "/api/cronjobs", o.alice, {
      name: "Ping",
      schedule: { type: "interval", minutes: 60 },
      prompt: "ping",
      target: { kind: "agent", agentId: o.inA.id },
    });
    expect(made.status).toBe(201);
    const job = made.body as Cronjob;
    const queued = () => o.srv.agentManager.getAgentLogs(o.inA.id).length;
    const before = queued();
    plant("target-facts-invalid");
    const seenRuns = new Set(
      o.srv.cronjobManager.getRunsForCronjob(job.id).map((r) => r.id),
    );
    expect(
      (await api(o.srv, "POST", `/api/cronjobs/${job.id}/runs`, o.owner, {}))
        .status,
    ).toBeLessThan(300);
    const fresh = () =>
      o.srv.cronjobManager
        .getRunsForCronjob(job.id)
        .find((r) => !seenRuns.has(r.id));
    await waitUntil(
      () => fresh() !== undefined && fresh()!.status !== "running",
      "the run ended",
    );
    const run = fresh()!;
    expect(run.status).toBe("failed");
    expectWordedText(
      run.errorReason ?? undefined,
      run.errorReasonMessage,
      "systemEntries.scheduleRun.agentUnchecked",
    );
    expect(queued()).toBe(before);
    takeFailures(/^target\.reach$/);
  });

  // D6b: the second read, after prepareEnqueue, fails alone: the run is
  // still skipped with agentUnchecked. MUTANT: drop the failure check on
  // the second read (dies on the reason: agentUnreachable).
  it("a failure of the target check after prepareEnqueue only: the run is skipped with its own reason", async () => {
    const o = await office();
    const made = await api(o.srv, "POST", "/api/cronjobs", o.alice, {
      name: "Ping",
      schedule: { type: "interval", minutes: 60 },
      prompt: "ping",
      target: { kind: "agent", agentId: o.inA.id },
    });
    expect(made.status).toBe(201);
    const job = made.body as Cronjob;
    const queued = () => o.srv.agentManager.getAgentLogs(o.inA.id).length;
    const before = queued();
    // The first read passes; the rules break inside prepareEnqueue, so only
    // the read after it fails.
    const reads: boolean[] = [];
    const off = onDecision((req, decision) => {
      if (req.action === "target.reach") reads.push(decision.allow);
    });
    const prepare = o.srv.agentManager.prepareEnqueue;
    const spy = spyOn(o.srv.agentManager, "prepareEnqueue").mockImplementation(
      async (agentId: string) => {
        plant("target-facts-invalid");
        return prepare(agentId);
      },
    );
    try {
      const seenRuns = new Set(
        o.srv.cronjobManager.getRunsForCronjob(job.id).map((r) => r.id),
      );
      expect(
        (await api(o.srv, "POST", `/api/cronjobs/${job.id}/runs`, o.owner, {}))
          .status,
      ).toBeLessThan(300);
      const fresh = () =>
        o.srv.cronjobManager
          .getRunsForCronjob(job.id)
          .find((r) => !seenRuns.has(r.id));
      await waitUntil(
        () => fresh() !== undefined && fresh()!.status !== "running",
        "the run ended",
      );
      const run = fresh()!;
      // The enabling state: one passing read before prepareEnqueue, one
      // failing read after it.
      expect(spy).toHaveBeenCalledTimes(1);
      expect(reads).toEqual([true, false]);
      expect(run.status).toBe("failed");
      expectWordedText(
        run.errorReason ?? undefined,
        run.errorReasonMessage,
        "systemEntries.scheduleRun.agentUnchecked",
      );
      expect(queued()).toBe(before);
      takeFailures(/^target\.reach$/);
    } finally {
      spy.mockRestore();
      off();
    }
  });
});
