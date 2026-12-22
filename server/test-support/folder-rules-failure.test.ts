// A failure of the policy core on the folder rules (task 00d83732 slice 14,
// Q3), through the real server: a route answers a 500 with the failure code
// and no folder text, and writes nothing; every start refuses (a session, an
// app, a schedule run); no caller writes because of the failure (a pack save
// moves no agent at a folder stop; a manager change and a revive are
// refused), but the app stop sweep fails closed: it stops the app and logs
// the failure (task 8a1ad81d). The failure is planted as a folder-facts-invalid
// that always fires, so only the folder decisions fail. The pure parts are
// in member-ceiling.test.ts (3a, 3b, 3e), lockdown.test.ts (4a) and
// agent-host-move.test.ts (3c, between hosts).

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { expectWordedText } from "./worded.ts";
import { getUserByName } from "../users.ts";
import { STATE_ROOT } from "../config.ts";
import { LOCKDOWN_APPS_FILE, LOCKDOWN_WAITING_APPS_FILE } from "../lockdown.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { AgentInfo, Cronjob } from "../../shared/types.ts";

// Protocol values: the failure code, and the refusal code of a folder.
const FACTS_INVALID = "policy_facts_invalid";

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
  const dir = mkdtempSync(join(tmpdir(), "folder-failure-"));
  folders.push(dir);
  return dir;
}

// Every folder decision from here on is a facts-invalid deny.
function plantFolderFailure(): void {
  const text = shippedPolicyText();
  const at = text.indexOf('@id("folder-facts-invalid")');
  const unless = text.indexOf("unless {", at);
  expect([at > 0, unless > at]).toEqual([true, true]);
  planted = true;
  setCedarPoliciesForTest(
    `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
  );
}
function restoreRules(): void {
  restoreShippedCedarPolicies();
  planted = false;
}

// The policy events since the plant: each a facts-invalid of a folder
// decision, and at least one (the failure came from the folder rules).
function takeFolderFailures(): void {
  const events = takePolicyEvents().map((e) => `${String(e.kind)} ${e.action}`);
  expect(events.length).toBeGreaterThan(0);
  expect(
    events.filter(
      (e) => !/^facts-invalid folder\.(keep|overlap|state)$/.test(e),
    ),
  ).toEqual([]);
}

interface Res {
  status: number;
  body: unknown;
}
const errorOf = (res: Res) =>
  ((res.body as { error?: Record<string, unknown> } | null)?.error ??
    {}) as Record<string, unknown>;
// A failure answer: 500 with the failure code, and no folder path in it.
const failureOf = (res: Res, path: string) => ({
  status: res.status,
  code: errorOf(res).code,
  leaksPath: JSON.stringify(res.body ?? "").includes(path),
});
const FAILED = { status: 500, code: FACTS_INVALID, leaksPath: false };

async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Casey");
  const o = {
    srv,
    owner: owner.rawSessionId,
    ownerName: owner.username,
    ownerId: getUserByName(owner.username)!.id,
    casey: member.rawSessionId,
    caseyName: member.username,
    caseyId: getUserByName(member.username)!.id,
    room: srv.agentManager.getRooms()[0].id,
  };
  return o;
}
type Office = Awaited<ReturnType<typeof office>>;

async function asSession(
  o: Office,
  session: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await o.srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    rawSessionId: session,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const asOwner = (o: Office, method: string, path: string, body?: unknown) =>
  asSession(o, o.owner, method, path, body);

async function packCasey(o: Office, pack: MemberPack): Promise<Res> {
  return asOwner(o, "PUT", `/api/users/${o.caseyName}/access`, {
    allowedRooms: [o.room],
    pack,
  });
}

async function spawn(
  o: Office,
  name: string,
  manager: "Morgan" | "Casey",
  cwd: string,
): Promise<AgentInfo> {
  const agent = await o.srv.agentManager.spawn(
    name,
    cwd,
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    undefined,
    undefined,
    manager === "Morgan" ? o.ownerName : o.caseyName,
    "claude",
    undefined,
    manager === "Morgan" ? o.ownerId : o.caseyId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

async function lower(o: Office, agent: AgentInfo, access: "office" | "folder") {
  const res = await asOwner(o, "PUT", `/api/agents/${agent.id}/access`, {
    access,
  });
  expect({ agent: agent.name, status: res.status }).toEqual({
    agent: agent.name,
    status: 200,
  });
}

const agentOf = (o: Office, id: string): AgentInfo => {
  const agent = o.srv.agentManager.getAgent(id);
  if (!agent) throw new Error(`no live agent ${id}`);
  return agent;
};
const isLive = (o: Office, id: string) =>
  o.srv.agentManager.getAllAgents().some((a) => a.id === id);

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

async function setRoomFolder(o: Office): Promise<string> {
  const roomFolder = freshFolder();
  expect(
    (await asOwner(o, "PATCH", `/api/rooms/${o.room}`, { cwd: roomFolder }))
      .status,
  ).toBeLessThan(300);
  return roomFolder;
}

const FOLDER_PACK: MemberPack = {
  areas: {
    agents: "write",
    agentManagement: "write",
    apps: "write",
    tasks: "write",
    asks: "write",
    membersChat: "read",
  },
  agentCeiling: "folder",
};

// Every console line while `run` runs, each as one string.
async function consoleLines(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(" "));
  };
  const spies = [
    spyOn(console, "log").mockImplementation(keep),
    spyOn(console, "warn").mockImplementation(keep),
    spyOn(console, "error").mockImplementation(keep),
  ];
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines;
}

// The log record of a swept app: some line names the app and the failure
// code, and no line that names the app holds its folder.
const sweepLog = (lines: string[], app: string, cwd: string) => {
  const named = lines.filter((l) => l.includes(app));
  return {
    named: named.some((l) => l.includes(FACTS_INVALID)),
    leaksPath: named.some((l) => l.includes(cwd)),
  };
};

describe("the routes answer a failure with a 500 and write nothing", () => {
  // MUTANT: a route that reads the failure as an allow (2xx) or as a
  // refusal (403/422 with folder text) (dies on its row).
  it("spawn, an agent's folder and stop, a schedule, an app and a room folder", async () => {
    const o = await office();
    const keeper = await spawn(o, "Keeper", "Morgan", freshFolder());
    const other = await spawn(o, "Other", "Morgan", freshFolder());
    const job = {
      name: "Nightly",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      roomId: o.room,
    };
    const requests: [string, string, string, (cwd: string) => unknown][] = [
      [
        "spawn",
        "POST",
        "/api/agents",
        (cwd) => ({
          name: "Newcomer",
          cwd,
          roomId: o.room,
          agentType: "claude",
        }),
      ],
      [
        "an agent's folder",
        "PATCH",
        `/api/agents/${other.id}`,
        (cwd) => ({ cwd }),
      ],
      ["a schedule", "POST", "/api/cronjobs", (cwd) => ({ ...job, cwd })],
      [
        "an app",
        "POST",
        "/api/apps",
        (cwd) => ({
          name: "dash",
          command: "bun run serve.ts",
          memoryMb: 256,
          cpus: 0.5,
          cwd,
        }),
      ],
      ["a room folder", "PATCH", `/api/rooms/${o.room}`, (cwd) => ({ cwd })],
    ];
    const before = () => ({
      agents: o.srv.agentManager.getAllAgents().length,
      otherCwd: agentOf(o, other.id).cwd,
      keeperAccess: agentOf(o, keeper.id).access ?? "standard",
      jobs: o.srv.cronjobManager.listCronjobs().length,
      apps: o.srv.appSupervisor.calls.filter((c) => c.startsWith("install:"))
        .length,
      roomCwd: o.srv.agentManager.getRooms()[0].cwd ?? null,
    });
    const start = before();
    plantFolderFailure();
    const answers: Record<string, unknown> = {};
    for (const [name, method, path, body] of requests) {
      const cwd = freshFolder();
      answers[name] = failureOf(await asOwner(o, method, path, body(cwd)), cwd);
    }
    // An agent's stop: Folder is judged by folder.keep.
    answers["an agent's stop"] = failureOf(
      await asOwner(o, "PUT", `/api/agents/${keeper.id}/access`, {
        access: "folder",
      }),
      keeper.cwd,
    );
    expect(answers).toEqual(
      Object.fromEntries(
        [...requests.map((r) => r[0]), "an agent's stop"].map((n) => [
          n,
          FAILED,
        ]),
      ),
    );
    expect(before()).toEqual(start);
    takeFolderFailures();

    // Enabling condition: with the rules back, each goes through.
    restoreRules();
    const after: Record<string, number> = {};
    for (const [name, method, path, body] of requests)
      after[name] = (
        await asOwner(o, method, path, body(freshFolder()))
      ).status;
    after["an agent's stop"] = (
      await asOwner(o, "PUT", `/api/agents/${keeper.id}/access`, {
        access: "folder",
      })
    ).status;
    expect(Object.values(after).every((s) => s < 300)).toBe(true);
  });
});

describe("a failure starts nothing", () => {
  // The session gate: a failure refuses the session, ends in the send
  // path's catch (the error state), and throws nothing new. MUTANT: a gate
  // that reads the failure as an allow (dies: a session starts).
  it("an agent at Folder gets no session, and the error state", async () => {
    const o = await office();
    const agent = await spawn(o, "Keeper", "Morgan", freshFolder());
    await lower(o, agent, "folder");
    const sessionsOf = () =>
      o.srv.fakeBackend.sessions.filter((s) => s.opts.agentId === agent.id)
        .length;
    expect(sessionsOf()).toBe(0);
    plantFolderFailure();
    const sent = await asOwner(o, "POST", `/api/agents/${agent.id}/messages`, {
      text: "hello",
    });
    expect(sent.status).toBeLessThan(500);
    await waitUntil(
      () => agentOf(o, agent.id).state === "error",
      "the agent is in the error state",
    );
    expect(sessionsOf()).toBe(0);
    takeFolderFailures();
    // Enabling condition: with the rules back, it gets its session.
    restoreRules();
    await asOwner(o, "POST", `/api/agents/${agent.id}/messages`, {
      text: "again",
    });
    await waitUntil(() => sessionsOf() > 0, "the agent got a session");
  });

  // 4: an app start refuses. MUTANT: the start reads the failure as an
  // allow (dies on the calls).
  it("an app does not start", async () => {
    const o = await office();
    const cwd = freshFolder();
    expect(
      (
        await asOwner(o, "POST", "/api/apps", {
          name: "dash",
          command: "bun run serve.ts",
          memoryMb: 256,
          cpus: 0.5,
          cwd,
        })
      ).status,
    ).toBe(201);
    const calls = o.srv.appSupervisor.calls;
    const mark = calls.length;
    plantFolderFailure();
    const res = await asOwner(o, "POST", "/api/apps/dash/start", {});
    // The same answer as every route: the failure code, no folder text.
    expect(failureOf(res, cwd)).toEqual(FAILED);
    expect(calls.slice(mark)).not.toContain("start:dash");
    takeFolderFailures();
    restoreRules();
    expect(
      (await asOwner(o, "POST", "/api/apps/dash/start", {})).status,
    ).toBeLessThan(300);
    expect(calls.slice(mark)).toContain("start:dash");
  });

  // 6: a schedule run is skipped with the fixed entry, which has no path.
  // MUTANT: the run reads the failure as an allow (dies: a session starts),
  // or as the inside-state entry with the path (dies on the entry).
  it("a schedule run is skipped with its own reason, and no path", async () => {
    const o = await office();
    const cwd = freshFolder();
    const created = await asOwner(o, "POST", "/api/cronjobs", {
      name: "Nightly",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      cwd,
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      roomId: o.room,
    });
    expect(created.status).toBe(201);
    const job = created.body as Cronjob;
    const sessions = o.srv.fakeBackend.createSessionCount;
    plantFolderFailure();
    const seen = new Set(
      o.srv.cronjobManager.getRunsForCronjob(job.id).map((r) => r.id),
    );
    expect(
      (await asOwner(o, "POST", `/api/cronjobs/${job.id}/runs`, {})).status,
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
      "systemEntries.scheduleRun.startCwd.folderRulesUnchecked",
    );
    expect(
      JSON.stringify([run.errorReason, run.errorReasonMessage]).includes(cwd),
    ).toBe(false);
    takeFolderFailures();
  });
});

describe("a failure writes nothing", () => {
  // 3a: a pack save moves no agent at a folder stop. Stray keeps a folder
  // that is not its room's, which the rules refuse under a pack: with the
  // rules back, the next save moves it to Office (the enabling condition,
  // and the time the moves take). MUTANT: the ceiling reads the failure as
  // a refusal (dies: Stray moves at the first save).
  it("a pack save keeps the member's agents at Folder", async () => {
    const o = await office();
    const roomFolder = await setRoomFolder(o);
    const folded = await spawn(o, "Folded", "Casey", roomFolder);
    const stray = await spawn(o, "Stray", "Casey", freshFolder());
    await lower(o, folded, "folder");
    await lower(o, stray, "folder");
    const seen = () => ({
      folded: agentOf(o, folded.id).access,
      stray: agentOf(o, stray.id).access,
    });
    plantFolderFailure();
    expect((await packCasey(o, FOLDER_PACK)).status).toBe(200);
    // The moves run after the answer.
    await Bun.sleep(100);
    expect(seen()).toEqual({ folded: "folder", stray: "folder" });
    takeFolderFailures();
    restoreRules();
    expect(
      (
        await packCasey(o, {
          ...FOLDER_PACK,
          areas: { ...FOLDER_PACK.areas, tasks: "read" },
        })
      ).status,
    ).toBe(200);
    await waitUntil(
      () => agentOf(o, stray.id).access === "office",
      "Stray moved to Office",
    );
    expect(seen()).toEqual({ folded: "folder", stray: "office" });
  });

  // 3c: a manager change to a member with a pack is refused, and the
  // agent keeps its manager and stop. MUTANT: "unknown" read as "keep"
  // (dies: the manager changes).
  it("a manager change is refused with the failure", async () => {
    const o = await office();
    const roomFolder = await setRoomFolder(o);
    expect((await packCasey(o, FOLDER_PACK)).status).toBe(200);
    const agent = await spawn(o, "Given", "Morgan", roomFolder);
    await lower(o, agent, "folder");
    plantFolderFailure();
    const res = await asOwner(o, "PUT", `/api/agents/${agent.id}/manager`, {
      userId: o.caseyId,
    });
    expect(failureOf(res, roomFolder)).toEqual(FAILED);
    expect({
      manager: agentOf(o, agent.id).userId,
      access: agentOf(o, agent.id).access,
    }).toEqual({
      manager: o.ownerId,
      access: "folder",
    });
    takeFolderFailures();
    // Enabling condition: with the rules back, the change goes through.
    restoreRules();
    expect(
      (
        await asOwner(o, "PUT", `/api/agents/${agent.id}/manager`, {
          userId: o.caseyId,
        })
      ).status,
    ).toBe(200);
    await waitUntil(
      () => agentOf(o, agent.id).userId === o.caseyId,
      "the manager changed",
    );
  });

  // 3d: a revive is refused with the failure, never with a folder
  // refusal. MUTANT: the placement reads the failure as a refusal (dies on
  // the status) or as an allow (dies: the agent is live).
  it("a revive is refused with the failure, and the agent stays dead", async () => {
    const o = await office();
    const roomFolder = await setRoomFolder(o);
    const old = await spawn(o, "Old", "Casey", roomFolder);
    expect(
      (await asOwner(o, "DELETE", `/api/agents/${old.id}`)).status,
    ).toBeLessThan(300);
    expect((await packCasey(o, FOLDER_PACK)).status).toBe(200);
    plantFolderFailure();
    const res = await asOwner(o, "POST", `/api/agents/${old.id}/revive`, {
      roomId: o.room,
    });
    expect(failureOf(res, roomFolder)).toEqual(FAILED);
    expect(isLive(o, old.id)).toBe(false);
    takeFolderFailures();
    // Enabling condition: with the rules back, it comes back at the
    // ceiling stop.
    restoreRules();
    expect(
      (
        await asOwner(o, "POST", `/api/agents/${old.id}/revive`, {
          roomId: o.room,
        })
      ).status,
    ).toBe(200);
    expect(agentOf(o, old.id).access).toBe("folder");
  });
});

describe("the app stop sweep fails closed", () => {
  // 4 (task 8a1ad81d): a pack save that keeps apps write stops the
  // member's app when the folder rules fail, and logs the app with the
  // failure code (no folder). With the rules back, the same save stops
  // nothing: the stop came from the failure, not from the save. MUTANT:
  // the sweep skips a failure (dies on the stops), or logs no code (dies on
  // the log).
  it("a pack save stops the member's app and logs the failure", async () => {
    const o = await office();
    const cwd = freshFolder();
    const reg = await asSession(o, o.casey, "POST", "/api/apps", {
      name: "casey-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd,
    });
    expect(reg.status).toBe(201);
    const calls = o.srv.appSupervisor.calls;
    let mark = calls.length;
    const stops = () => calls.slice(mark).filter((c) => c.startsWith("stop:"));
    plantFolderFailure();
    const lines = await consoleLines(async () => {
      expect((await packCasey(o, FOLDER_PACK)).status).toBe(200);
    });
    expect({
      stops: stops(),
      log: sweepLog(lines, "casey-app", cwd),
    }).toEqual({
      stops: ["stop:casey-app"],
      log: { named: true, leaksPath: false },
    });
    takeFolderFailures();
    restoreRules();
    expect(
      (await asSession(o, o.casey, "POST", "/api/apps/casey-app/start", {}))
        .status,
    ).toBeLessThan(300);
    mark = calls.length;
    expect((await packCasey(o, FOLDER_PACK)).status).toBe(200);
    expect(stops()).toEqual([]);
  });

  // 4 and 4a at boot: the boot sweep stops a running app on a failure, and
  // an app the lock stopped stays stopped and keeps waiting for its start
  // (a failure is no refusal). With the rules back, the next boot starts
  // the waiting app. MUTANT: the boot sweep skips a failure (dies on
  // stop:dash), or the lock start reads the failure as a refusal (dies on
  // the waiting file: the app drops out of it).
  it("a boot stops a running app and keeps a lock-stopped app waiting", async () => {
    const o = await office();
    const dashCwd = freshFolder();
    for (const [name, cwd] of [
      ["dash", dashCwd],
      ["held", freshFolder()],
    ])
      expect(
        (
          await asOwner(o, "POST", "/api/apps", {
            name,
            command: "bun run serve.ts",
            memoryMb: 256,
            cpus: 0.5,
            cwd,
          })
        ).status,
      ).toBe(201);
    expect(
      (await asOwner(o, "POST", "/api/apps/held/stop", {})).status,
    ).toBeLessThan(300);
    writeFileSync(
      join(STATE_ROOT, LOCKDOWN_APPS_FILE),
      JSON.stringify(["held"]),
    );
    const waiting = join(STATE_ROOT, LOCKDOWN_WAITING_APPS_FILE);
    const waitingNames = () =>
      existsSync(waiting)
        ? (JSON.parse(readFileSync(waiting, "utf8")) as string[])
        : null;
    const calls = o.srv.appSupervisor.calls;
    let mark = calls.length;
    // What happened to dash (a stop) and to held (a start).
    const acts = () =>
      calls
        .slice(mark)
        .filter((c) => c === "stop:dash" || /^(start|restart):held$/.test(c));
    plantFolderFailure();
    let booted = o.srv;
    const lines = await consoleLines(async () => {
      booted = server = await o.srv.restart();
    });
    expect({
      acts: acts(),
      waiting: waitingNames(),
      log: sweepLog(lines, "dash", dashCwd),
    }).toEqual({
      acts: ["stop:dash"],
      waiting: ["held"],
      log: { named: true, leaksPath: false },
    });
    takeFolderFailures();
    restoreRules();
    mark = calls.length;
    server = await booted.restart();
    expect({ acts: acts(), waiting: waitingNames() }).toEqual({
      acts: ["start:held"],
      waiting: null,
    });
  });
});
