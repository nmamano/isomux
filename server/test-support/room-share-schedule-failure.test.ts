// A failure of the policy core on the room-folder sharers, the pack folder
// and the schedule limits (task 00d83732 slice 14b), through the real
// server: a route answers a 500 with the failure code and writes nothing
// (agents.move, a room's folder, a member's spawn and folder edit, an
// agent's schedule, a webhook on its schedule); a schedule run is skipped
// with its own reason, with no folder in it. Each failure is planted as the
// facts-invalid policy of its family, so only that family fails. With the
// rules back, each request gets its old answer (the enabling condition).

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { expectWordedText } from "./worded.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { Cronjob } from "../../shared/types.ts";

// Protocol values.
const FACTS_INVALID = "policy_facts_invalid";
const PACK_SETS_NO_FOLDER = "pack_sets_no_folder";

let server: TestServer | null = null;
let planted = false;
const folders: string[] = [];
afterEach(async () => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "share-failure-"));
  folders.push(dir);
  return dir;
}

// Every decision of the families whose facts-invalid ids are given is a
// facts-invalid deny from here on.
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

interface Res {
  status: number;
  body: unknown;
}
type Caller = { rawSessionId?: string; bearer?: string };
const codeOf = (res: Res) =>
  ((res.body as { error?: { code?: string } } | null)?.error?.code ?? null) as
    string | null;
// A failure answer: 500 with the code, and none of the given paths in it.
const failureOf = (res: Res, ...paths: string[]) => ({
  status: res.status,
  code: codeOf(res),
  leaksPath: paths.some((p) => JSON.stringify(res.body ?? "").includes(p)),
});
const FAILED = { status: 500, code: FACTS_INVALID, leaksPath: false };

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

async function office() {
  const srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const roomA = srv.agentManager.getRooms()[0].id;
  const roomB = srv.agentManager.createRoom("Beta");
  const alice = await srv.seedMember("Alice");
  const aliceId = getUserByName("Alice")!.id;
  expect(updateUserById(aliceId, { allowedRooms: [roomA, roomB] }).ok).toBe(
    true,
  );
  const home = freshFolder();
  mkdirSync(join(home, "sub"));
  const info = await srv.agentManager.spawn(
    "Bot",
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
  if (!info) throw new Error("spawn Bot returned null");
  return {
    srv,
    owner: { rawSessionId: owner.rawSessionId } as Caller,
    alice: { rawSessionId: alice.rawSessionId } as Caller,
    aliceId,
    roomA,
    roomB,
    home,
    bot: { info, as: { bearer: mintAgentToken(info.id, aliceId) } as Caller },
  };
}

const jobBody = (cwd: string) => ({
  name: "Nightly",
  schedule: { type: "interval", minutes: 60 },
  prompt: "do the thing",
  cwd,
  agentType: "claude",
  modelFamily: "opus",
  effort: "medium",
  permissionMode: "bypassPermissions",
});

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

describe("the room-folder sharers", () => {
  // MUTANT: agents.move or the room handler reads the failure as an allow
  // (2xx) or as a refusal (4xx) (dies on its row).
  it("a move to another room and a room folder change answer a 500 and change nothing", async () => {
    const o = await office();
    const roomCwd = () =>
      o.srv.agentManager.getRooms().find((r) => r.id === o.roomA)?.cwd ?? null;
    const before = { room: o.bot.info.roomId, roomCwd: roomCwd() };
    plant("share-facts-invalid");
    const next = freshFolder();
    const moved = await api(
      o.srv,
      "POST",
      `/api/agents/${o.bot.info.id}/move`,
      o.owner,
      { targetRoomId: o.roomB },
    );
    const changed = await api(
      o.srv,
      "PATCH",
      `/api/rooms/${o.roomA}`,
      o.owner,
      { cwd: next },
    );
    expect({
      moved: failureOf(moved),
      changed: failureOf(changed, next),
    }).toEqual({ moved: FAILED, changed: FAILED });
    expect({
      room: o.srv.agentManager.getAgent(o.bot.info.id)?.roomId,
      roomCwd: roomCwd(),
    }).toEqual(before);
    takeFailures(/^folder\.(moveShare|roomChange)$/);
    // Enabling condition: with the rules back, both go through.
    restoreRules();
    const after = [
      (
        await api(o.srv, "POST", `/api/agents/${o.bot.info.id}/move`, o.owner, {
          targetRoomId: o.roomB,
        })
      ).status,
      (
        await api(o.srv, "PATCH", `/api/rooms/${o.roomA}`, o.owner, {
          cwd: next,
        })
      ).status,
    ];
    expect(after.every((s) => s < 300)).toBe(true);
  });
});

describe("the pack folder", () => {
  const PACK: MemberPack = {
    areas: {
      agents: "write",
      agentManagement: "write",
      tasks: "write",
      asks: "write",
      membersChat: "read",
    },
    agentCeiling: "office",
  };
  // MUTANT: a pack site that reads the failure as an allow (dies: the agent
  // is made or moved) or as its 403 (dies on the status).
  it("a member with a pack: a spawn and a folder edit answer a 500, not the 403, and write nothing", async () => {
    const o = await office();
    expect(
      (
        await api(o.srv, "PUT", "/api/users/Alice/access", o.owner, {
          allowedRooms: [o.roomA, o.roomB],
          pack: PACK,
        })
      ).status,
    ).toBe(200);
    const other = freshFolder();
    const count = () => o.srv.agentManager.getAllAgents().length;
    const start = {
      agents: count(),
      botCwd: o.srv.agentManager.getAgent(o.bot.info.id)?.cwd,
    };
    // At the ceiling, so only the folder decides.
    const spawnBody = {
      name: "Newcomer",
      cwd: other,
      roomId: o.roomA,
      agentType: "claude",
      access: "office",
    };
    plant("pack-facts-invalid");
    const spawned = await api(o.srv, "POST", "/api/agents", o.alice, spawnBody);
    const edited = await api(
      o.srv,
      "PATCH",
      `/api/agents/${o.bot.info.id}`,
      o.alice,
      { cwd: other },
    );
    expect({
      spawned: failureOf(spawned, other),
      edited: failureOf(edited, other),
    }).toEqual({
      spawned: FAILED,
      edited: FAILED,
    });
    expect({
      agents: count(),
      botCwd: o.srv.agentManager.getAgent(o.bot.info.id)?.cwd,
    }).toEqual(start);
    takeFailures(/^folder\.packSet$/);
    // Enabling condition: with the rules back, both get the 403.
    restoreRules();
    expect([
      codeOf(await api(o.srv, "POST", "/api/agents", o.alice, spawnBody)),
      codeOf(
        await api(o.srv, "PATCH", `/api/agents/${o.bot.info.id}`, o.alice, {
          cwd: other,
        }),
      ),
    ]).toEqual([PACK_SETS_NO_FOLDER, PACK_SETS_NO_FOLDER]);
  });
});

describe("the schedule limits", () => {
  // MUTANT: the cron or webhook route reads the failure as an allow or as
  // its 403 (dies on its row).
  it("an agent's schedule and a webhook on it answer a 500 and write nothing", async () => {
    const o = await office();
    const made = await api(
      o.srv,
      "POST",
      "/api/cronjobs",
      o.bot.as,
      jobBody(join(o.home, "sub")),
    );
    expect(made.status).toBe(201);
    const job = made.body as Cronjob;
    const hookBody = (name: string) => ({
      name,
      scheme: "github-hmac-sha256",
      rules: [{ event: "pull_request" }],
      target: { kind: "cronjob", cronjobId: job.id },
    });
    const jobs = () => o.srv.cronjobManager.listCronjobs().length;
    const hooks = async () =>
      ((await api(o.srv, "GET", "/api/webhooks", o.owner)).body as unknown[])
        .length;
    const start = { jobs: jobs(), hooks: await hooks() };
    plant("schedule-facts-invalid");
    const created = await api(
      o.srv,
      "POST",
      "/api/cronjobs",
      o.bot.as,
      jobBody(o.home),
    );
    const hooked = await api(
      o.srv,
      "POST",
      "/api/webhooks",
      o.bot.as,
      hookBody("during"),
    );
    expect({
      created: failureOf(created, o.home),
      hooked: failureOf(hooked, o.home),
    }).toEqual({
      created: FAILED,
      hooked: FAILED,
    });
    expect({ jobs: jobs(), hooks: await hooks() }).toEqual(start);
    takeFailures(/^schedule\.(limit|maker)$/);
    // Enabling condition: with the rules back, both are made.
    restoreRules();
    expect([
      (await api(o.srv, "POST", "/api/cronjobs", o.bot.as, jobBody(o.home)))
        .status,
      (await api(o.srv, "POST", "/api/webhooks", o.bot.as, hookBody("after")))
        .status,
    ]).toEqual([201, 201]);
  });

  // F-a: the run start skips with its own reason, which names the agent and
  // no folder. MUTANT: the run start reads the failure as within the limits
  // (dies: a session starts) or as a breach (dies on the entry).
  it("a run of an agent's schedule is skipped with its own reason", async () => {
    const o = await office();
    const made = await api(
      o.srv,
      "POST",
      "/api/cronjobs",
      o.bot.as,
      jobBody(join(o.home, "sub")),
    );
    expect(made.status).toBe(201);
    const job = made.body as Cronjob;
    const sessions = o.srv.fakeBackend.createSessionCount;
    plant("schedule-facts-invalid");
    const seen = new Set(
      o.srv.cronjobManager.getRunsForCronjob(job.id).map((r) => r.id),
    );
    // A member's Run now: the route's agent check never sees it, so only the
    // run start can refuse it.
    expect(
      (await api(o.srv, "POST", `/api/cronjobs/${job.id}/runs`, o.alice, {}))
        .status,
    ).toBeLessThan(300);
    const fresh = () =>
      o.srv.cronjobManager
        .getRunsForCronjob(job.id)
        .find((r) => !seen.has(r.id));
    await waitUntil(
      () => fresh() !== undefined && fresh()!.status !== "running",
      "the run ended",
    );
    const run = fresh()!;
    expect(run.status).toBe("failed");
    expect(o.srv.fakeBackend.createSessionCount).toBe(sessions);
    expectWordedText(
      run.errorReason ?? undefined,
      run.errorReasonMessage,
      "systemEntries.scheduleRun.limit.unchecked",
      {
        agent: "Bot",
      },
    );
    expect(
      JSON.stringify([run.errorReason, run.errorReasonMessage]).includes(
        o.home,
      ),
    ).toBe(false);
    takeFailures(/^schedule\.limit$/);
  });
});
