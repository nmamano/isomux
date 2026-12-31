// The time a member's removal takes (task 8c96f4bc). The removal waits several
// times (agent transfers, the WhatsApp logout, the bots, the sign-outs) while
// the member's browser and agents still work, and a request from before it can
// end after it. Nothing may be left owned by the member who went, and nothing
// that passed to the heir may be switched on by a late write.
//
// The waits are held with a spy on the function the wait is for, so each case
// names the exact step its request lands on.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import * as agentFolder from "../agent-folder.ts";
import * as auth from "../auth.ts";
import * as cronAgentLimits from "../cron-agent-limits.ts";
import * as managers from "../office-managers.ts";
import * as users from "../users.ts";
import {
  getUserById,
  getUserByName,
  listUsers,
  setUserRoleById,
  updateUserById,
} from "../users.ts";
import { appRegistry } from "../app-registry.ts";
import { getAgentTokenRaw, getRunTokenRaw } from "../identity/tokens.ts";
import { memberUsageCap } from "../member-usage-cap.ts";
import {
  MEMBER_BEING_REMOVED,
  MemberClosedError,
  REMOVAL_IN_PROGRESS,
} from "../member-removal.ts";
import { createSecretStore } from "../secret-store.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import { failedEditText } from "../../shared/failed-edit.ts";
import type { AgentInfo } from "../../shared/types.ts";

let server: TestServer | null = null;
const restores: (() => void)[] = [];
afterEach(async () => {
  try {
    await server?.stop();
  } finally {
    server = null;
    for (const restore of restores.splice(0)) restore();
  }
});

interface Res {
  status: number;
  body: unknown;
}
type As = { session?: string; bearer?: string };

async function api(
  srv: TestServer,
  method: string,
  path: string,
  as: As,
  body?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (as.bearer) headers["Authorization"] = `Bearer ${as.bearer}`;
  const res = await srv.http(path, {
    method,
    headers,
    rawSessionId: as.session,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? null : JSON.parse(text) };
}

const answer = (r: Res) => ({
  status: r.status,
  code: (r.body as { error?: { code?: string } } | null)?.error?.code,
});
const CLOSED = { status: 409, code: MEMBER_BEING_REMOVED };

const idOf = (name: string): string => {
  const user = getUserByName(name);
  if (!user) throw new Error(`no member ${name}`);
  return user.id;
};

// Morgan is the owner who removes, and the heir. Mia is the member who goes.
async function office(fakeBackend?: FakeBackend) {
  const srv = (server = await startTestServer(
    fakeBackend ? { fakeBackend } : {},
  ));
  const morgan = await srv.seedOwner("Morgan");
  const mia = await srv.seedMember("Mia");
  const miaId = idOf("Mia");
  const roomId = srv.agentManager.getRooms()[0].id;
  updateUserById(miaId, { allowedRooms: [roomId] });
  return {
    srv,
    morganId: idOf("Morgan"),
    miaId,
    roomId,
    asMorgan: { session: morgan.rawSessionId } as As,
    asMia: { session: mia.rawSessionId } as As,
  };
}
type Office = Awaited<ReturnType<typeof office>>;

// One more owner, younger than the others. createdAt orders the owners, and two
// made in one millisecond (or across a clock step) have no fixed order.
async function anotherOwner(srv: TestServer, name: string): Promise<As> {
  const seeded = await srv.seedMember(name);
  expect(setUserRoleById(idOf(name), "owner")).toBe(true);
  const owners = listUsers().filter((user) => user.role === "owner");
  getUserById(idOf(name))!.createdAt =
    Math.max(...owners.map((user) => user.createdAt)) + 1000;
  return { session: seeded.rawSessionId };
}

const remove = (srv: TestServer, as: As, name = "Mia") =>
  api(srv, "DELETE", `/api/users/${name}`, as);

const jobBody = (srv: TestServer, name: string) => ({
  name,
  prompt: "Check the build.",
  cwd: srv.workDir,
  schedule: { type: "interval", minutes: 60 },
  agentType: "claude",
  modelFamily: "opus",
  effort: "medium",
  permissionMode: "bypassPermissions",
});
const agentBody = (o: Office, name: string) => ({
  name,
  cwd: o.srv.workDir,
  roomId: o.roomId,
  permissionMode: "default",
});
const appBody = (srv: TestServer, name: string) => ({
  name,
  command: "bun run serve.ts",
  memoryMb: 256,
  cpus: 0.5,
  cwd: srv.workDir,
});
const hookBody = (name: string, target: unknown) => ({
  name,
  scheme: "github-hmac-sha256",
  rules: [{ event: "push" }],
  enabled: true,
  target,
});

function addJob(srv: TestServer, name: string, owner: string) {
  return srv.cronjobManager.addCronjob({
    ...jobBody(srv, name),
    username: owner,
    userId: idOf(owner),
  } as Parameters<typeof srv.cronjobManager.addCronjob>[0]);
}
const jobOf = (srv: TestServer, id: string) =>
  srv.cronjobManager.listCronjobs().find((job) => job.id === id);

async function spawn(
  srv: TestServer,
  name: string,
  manager: string,
  permissionMode: AgentInfo["permissionMode"] = "default",
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    permissionMode,
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    manager,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// The names of everything of each kind that belongs to a member.
const ownedBy = (srv: TestServer, userId: string) => ({
  schedules: srv.cronjobManager
    .listCronjobs()
    .filter((job) => job.userId === userId)
    .map((job) => job.name),
  webhooks: webhookRegistry
    .list()
    .filter((hook) => hook.userId === userId)
    .map((hook) => hook.name),
  agents: srv.agentManager
    .getAllAgents()
    .filter((agent) => agent.userId === userId)
    .map((agent) => agent.name),
  apps: appRegistry
    .list()
    .filter((app) => app.userId === userId)
    .map((app) => app.name),
});
const NOTHING = { schedules: [], webhooks: [], agents: [], apps: [] };

// A wait that a test ends: `reached` resolves when the code gets to it.
function wait() {
  const reached = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    end: () => ended.resolve(),
    async hold() {
      reached.resolve();
      await ended.promise;
    },
  };
}

// Runs `step` while the removal of `userId` waits for the WhatsApp logout:
// the member's things passed to the heir, and the record is still there.
function duringRemoval(userId: string, step: () => Promise<void>) {
  const supervisor = managers.whatsappSupervisor;
  const real = supervisor.removeMember;
  let ran = 0;
  supervisor.removeMember = async (id) => {
    if (id === userId) {
      ran++;
      expect(getUserById(userId)).toBeDefined();
      await step();
    }
    return real.call(supervisor, id);
  };
  restores.push(() => (supervisor.removeMember = real));
  return { ran: () => ran };
}

// Holds the folder check of the requests that name `cwd`'s folder: the wait a
// schedule and an agent have between their authorization and their write.
function holdFolderCheck() {
  const gate = wait();
  const real = agentFolder.validateAgentCwd;
  const spy = spyOn(agentFolder, "validateAgentCwd").mockImplementation(
    async (cwd, userId) => {
      await gate.hold();
      return real(cwd, userId);
    },
  );
  restores.push(() => spy.mockRestore());
  return { ...gate, calls: () => spy.mock.calls.length };
}

// Holds the check of an ordinary agent's own limits, after its verdict: the
// wait between the authorization and the effect of a request on a schedule.
function holdLimitsCheck() {
  const gate = wait();
  const real = cronAgentLimits.scheduleExceedsAgentFor;
  const spy = spyOn(
    cronAgentLimits,
    "scheduleExceedsAgentFor",
  ).mockImplementation(async (...args) => {
    const verdict = await real(...args);
    await gate.hold();
    return verdict;
  });
  restores.push(() => spy.mockRestore());
  return gate;
}

describe("a member who works on while their removal runs", () => {
  it("makes nothing from the browser: every write is refused, a read answers, and what they had before is the heir's", async () => {
    const o = await office();
    const { srv, asMia, asMorgan, miaId, morganId } = o;
    const target = addJob(srv, "Target", "Mia");
    const make = async (name: string) => ({
      schedule: await api(
        srv,
        "POST",
        "/api/cronjobs",
        asMia,
        jobBody(srv, name),
      ),
      webhook: await api(
        srv,
        "POST",
        "/api/webhooks",
        asMia,
        hookBody(name, { kind: "cronjob", cronjobId: target.id }),
      ),
      agent: await api(srv, "POST", "/api/agents", asMia, agentBody(o, name)),
      app: await api(srv, "POST", "/api/apps", asMia, appBody(srv, name)),
      secret: await api(srv, "POST", "/api/users/Mia/secrets", asMia, {
        name: `${name.toUpperCase()}_TOKEN`,
        value: "fake-late-value-removal-0001",
        hosts: ["mcp.example.com"],
        form: { kind: "authorization" },
      }),
      variable: await api(
        srv,
        "PUT",
        `/api/users/Mia/env/${name.toUpperCase()}_VAR`,
        asMia,
        { value: "fake-late-variable" },
      ),
    });
    for (const [kind, r] of Object.entries(await make("early")))
      expect({ kind, made: r.status < 300 }).toEqual({ kind, made: true });

    let late: Record<string, Res> = {};
    let read: Res | null = null;
    const window = duringRemoval(miaId, async () => {
      late = await make("late");
      read = await api(srv, "GET", "/api/cronjobs", asMia);
    });
    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(window.ran()).toBe(1);

    for (const [kind, r] of Object.entries(late))
      expect({ kind, ...answer(r) }).toEqual({ kind, ...CLOSED });
    expect(Object.keys(late)).toHaveLength(6);
    expect(read!.status).toBe(200);
    expect(ownedBy(srv, miaId)).toEqual(NOTHING);
    const heirs = ownedBy(srv, morganId);
    for (const names of Object.values(heirs)) {
      expect(names).toContain("early");
      expect(names).not.toContain("late");
    }
    expect(
      createSecretStore()
        .list({ kind: "user", userId: miaId })
        .map((secret) => secret.name),
    ).toEqual([]);
  });

  it("makes nothing through an agent that waits for its own transfer", async () => {
    const o = await office();
    const { srv, asMorgan, miaId } = o;
    const agents = [
      await spawn(srv, "First", "Mia"),
      await spawn(srv, "Second", "Mia"),
    ];
    for (const agent of agents)
      await srv.agentManager.setPrivileged(agent.id, true);

    const real = srv.agentManager.setManager;
    let late: Res | null = null;
    let read: Res | null = null;
    srv.agentManager.setManager = async (agentId, ...rest) => {
      if (!late) {
        const waiting = agents.find((agent) => agent.id !== agentId)!;
        expect(srv.agentManager.getAgent(waiting.id)?.userId).toBe(miaId);
        const as = { bearer: getAgentTokenRaw(waiting.id)! };
        late = await api(
          srv,
          "POST",
          "/api/cronjobs",
          as,
          jobBody(srv, "late"),
        );
        read = await api(srv, "GET", "/api/cronjobs", as);
      }
      return real.call(srv.agentManager, agentId, ...rest);
    };
    restores.push(() => (srv.agentManager.setManager = real));

    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(answer(late!)).toEqual(CLOSED);
    expect(read!.status).toBe(200);
    expect(srv.cronjobManager.listCronjobs().map((job) => job.name)).toEqual(
      [],
    );
    expect(ownedBy(srv, miaId)).toEqual(NOTHING);
  });

  it("can still sign out", async () => {
    const { srv, asMia, asMorgan, miaId } = await office();
    let out: Res | null = null;
    duringRemoval(miaId, async () => {
      out = await api(srv, "DELETE", "/api/sessions/current", asMia);
    });
    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(out!.status).toBeLessThan(300);
  });

  it("gets no agent from an owner who gives them one then: the agent stays where it was", async () => {
    const { srv, asMorgan, miaId, morganId } = await office();
    const agent = await spawn(srv, "Given", "Morgan");
    let given: Res | null = null;
    duringRemoval(miaId, async () => {
      given = await api(
        srv,
        "PUT",
        `/api/agents/${agent.id}/manager`,
        asMorgan,
        { userId: miaId },
      );
    });
    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(given!.status).toBeGreaterThanOrEqual(400);
    expect(given!.status).toBeLessThan(500);
    expect(srv.agentManager.getAgent(agent.id)?.userId).toBe(morganId);
  });
});

// The removal gives the member's agents to the heir one by one and stops when
// one is refused. A change that an owner begins meanwhile would make it stop
// with a part of them given away.
describe("an owner who gives away an agent of the member during the removal", () => {
  for (const [whom, to] of [
    ["a third member", "Cleo"],
    ["the heir", "Morgan"],
  ] as const)
    it(`is refused, and the removal ends whole: to ${whom}`, async () => {
      const { srv, asMorgan, miaId, morganId } = await office();
      await srv.seedMember("Cleo");
      const agents = [
        await spawn(srv, "First", "Mia"),
        await spawn(srv, "Second", "Mia"),
      ];
      const give = (agentId: string) =>
        api(srv, "PUT", `/api/agents/${agentId}/manager`, asMorgan, {
          userId: idOf(to),
        });

      // During the transfer of one, the other still waits for its own. A
      // change that is let through stays in its wait, as one whose
      // conversation does not end.
      const real = srv.agentManager.setManager;
      const late = wait();
      let given: Res | "let through" | null = null;
      let pending: Promise<Res> | null = null;
      srv.agentManager.setManager = async (agentId, ...rest) => {
        if (pending) {
          if (given === null) await late.hold();
          return real.call(srv.agentManager, agentId, ...rest);
        }
        const waiting = agents.find((agent) => agent.id !== agentId)!;
        expect(srv.agentManager.getAgent(waiting.id)?.userId).toBe(miaId);
        pending = give(waiting.id);
        given = await Promise.race([
          pending,
          late.reached.then(() => "let through" as const),
        ]);
        return real.call(srv.agentManager, agentId, ...rest);
      };
      restores.push(() => (srv.agentManager.setManager = real));

      const removed = await remove(srv, asMorgan);
      late.end();
      await pending;
      expect(given).not.toBe("let through");
      expect(answer(given as unknown as Res)).toEqual({
        status: 409,
        code: "move_in_progress",
      });
      expect(removed.status).toBe(204);
      expect(getUserById(miaId)).toBeUndefined();
      expect(ownedBy(srv, miaId)).toEqual(NOTHING);
      expect(ownedBy(srv, morganId).agents.sort()).toEqual(["First", "Second"]);
    });
});

describe("a request from before the removal that is still waiting", () => {
  for (const [kind, path, body] of [
    [
      "schedule",
      "/api/cronjobs",
      (o: Office) => jobBody(o.srv, "late") as unknown,
    ],
    ["agent", "/api/agents", (o: Office) => agentBody(o, "late") as unknown],
  ] as const)
    for (const lands of ["during the removal", "after it"] as const)
      it(`makes no ${kind} when it lands ${lands}`, async () => {
        const o = await office();
        const { srv, asMia, asMorgan, miaId } = o;
        const folder = holdFolderCheck();
        const pending = api(srv, "POST", path, asMia, body(o));
        await folder.reached;

        let late: Res | null = null;
        const land = async () => {
          folder.end();
          late = await pending;
        };
        if (lands === "during the removal") duringRemoval(miaId, land);
        expect((await remove(srv, asMorgan)).status).toBe(204);
        if (lands === "after it") {
          expect(getUserById(miaId)).toBeUndefined();
          await land();
        }
        expect(answer(late!)).toEqual(CLOSED);
        expect(ownedBy(srv, miaId)).toEqual(NOTHING);
      });

  // The schedule's owner is the heir by then, so a check of the owner alone
  // lets the write through.
  it("does not turn on, or rewrite, a schedule that passed to the heir", async () => {
    const { srv, asMia, asMorgan, morganId } = await office();
    const job = addJob(srv, "Nightly", "Mia");
    const folder = holdFolderCheck();
    const pending = api(srv, "PATCH", `/api/cronjobs/${job.id}`, asMia, {
      cwd: srv.workDir,
      prompt: "The removed member's prompt.",
      enabled: true,
    });
    await folder.reached;
    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(jobOf(srv, job.id)).toMatchObject({
      userId: morganId,
      enabled: false,
    });

    folder.end();
    const late = await pending;
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect(late.status).toBeLessThan(500);
    expect(jobOf(srv, job.id)).toMatchObject({
      userId: morganId,
      enabled: false,
      prompt: "Check the build.",
    });
  });

  // The removal can be refused after the schedule passed: the member is open
  // again, and only the right on the record still says no.
  it("does not turn on a passed schedule after a removal that was refused at its end", async () => {
    const { srv, asMia, miaId, morganId } = await office();
    const asZoe = await anotherOwner(srv, "Zoe");
    const job = addJob(srv, "Nightly", "Mia");
    const folder = holdFolderCheck();
    const pending = api(srv, "PATCH", `/api/cronjobs/${job.id}`, asMia, {
      cwd: srv.workDir,
      prompt: "The member's late prompt.",
      enabled: true,
    });
    await folder.reached;
    duringRemoval(miaId, async () => {
      expect(setUserRoleById(idOf("Zoe"), "member")).toBe(true);
    });
    expect((await remove(srv, asZoe)).status).toBe(403);
    expect(getUserById(miaId)).toBeDefined();
    expect(lateWrite(srv, miaId)().userId).toBe(miaId);

    folder.end();
    expect((await pending).status).toBe(403);
    expect(jobOf(srv, job.id)).toMatchObject({
      userId: morganId,
      enabled: false,
      prompt: "Check the build.",
    });
  });

  // An agent's schedule passes with the agent, with no second turn-off. The
  // member still owns it when the write lands, so a check of the right alone
  // lets the write through.
  it("does not turn on an agent's schedule between the turn-off and the agent's transfer", async () => {
    const { srv, asMia, asMorgan, morganId } = await office();
    const agent = await spawn(srv, "Maker", "Mia");
    await srv.agentManager.setPrivileged(agent.id, true);
    const made = await api(
      srv,
      "POST",
      "/api/cronjobs",
      { bearer: getAgentTokenRaw(agent.id)! },
      jobBody(srv, "by agent"),
    );
    expect(made.status).toBe(201);
    const jobId = (made.body as { id: string }).id;
    const folder = holdFolderCheck();
    const pending = api(srv, "PATCH", `/api/cronjobs/${jobId}`, asMia, {
      cwd: srv.workDir,
      prompt: "The removed member's prompt.",
      enabled: true,
    });
    await folder.reached;

    const real = srv.agentManager.setManager;
    let late: Res | null = null;
    srv.agentManager.setManager = async (...args) => {
      expect(jobOf(srv, jobId)).toMatchObject({ enabled: false });
      folder.end();
      late = await pending;
      return real.apply(srv.agentManager, args);
    };
    restores.push(() => (srv.agentManager.setManager = real));

    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(answer(late!)).toEqual(CLOSED);
    expect(jobOf(srv, jobId)).toMatchObject({
      userId: morganId,
      enabled: false,
      prompt: "Check the build.",
    });
  });

  it("does not turn on an agent's webhook that passed to the heir", async () => {
    const { srv, asMorgan, morganId } = await office();
    // Not privileged, so the target check reads the agent's own limits and
    // waits; with full permissions, so that it may make a schedule.
    const agent = await spawn(srv, "Maker", "Mia", "bypassPermissions");
    const as = { bearer: getAgentTokenRaw(agent.id)! };
    const job = await api(
      srv,
      "POST",
      "/api/cronjobs",
      as,
      jobBody(srv, "own"),
    );
    expect(job.status).toBe(201);
    const target = {
      kind: "cronjob",
      cronjobId: (job.body as { id: string }).id,
    };
    const hook = await api(
      srv,
      "POST",
      "/api/webhooks",
      as,
      hookBody("wake", target),
    );
    expect(hook.status).toBe(201);
    const hookId = (hook.body as { id: string }).id;

    const gate = holdLimitsCheck();
    const pending = api(srv, "PATCH", `/api/webhooks/${hookId}`, as, {
      enabled: true,
      target,
    });
    await gate.reached;
    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(webhookRegistry.get(hookId)).toMatchObject({
      userId: morganId,
      enabled: false,
    });

    gate.end();
    const late = await pending;
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect(late.status).toBeLessThan(500);
    expect(webhookRegistry.get(hookId)).toMatchObject({
      userId: morganId,
      enabled: false,
    });
  });
});

// The agent's token goes with the transfer, so a run asked before it must not
// start in the heir's environment.
describe("an agent's request on its own schedule that waits across the removal", () => {
  for (const [what, ask] of [
    [
      "starts no run",
      (_runId: string) => ({ method: "POST", path: "/runs", body: {} }),
    ],
    [
      "adds no message to a run",
      (runId: string) => ({
        method: "POST",
        path: `/runs/${runId}/messages`,
        body: { text: "Go on." },
      }),
    ],
    [
      "edits no message of a run",
      (runId: string) => ({
        method: "PATCH",
        path: `/runs/${runId}/messages/any-entry`,
        body: { newText: "Go on." },
      }),
    ],
  ] as const)
    it(what, async () => {
      const { srv, asMorgan, morganId } = await office();
      const agent = await spawn(srv, "Maker", "Mia", "bypassPermissions");
      const as = { bearer: getAgentTokenRaw(agent.id)! };
      const job = await api(
        srv,
        "POST",
        "/api/cronjobs",
        as,
        jobBody(srv, "own"),
      );
      expect(job.status).toBe(201);
      const jobId = (job.body as { id: string }).id;
      const runs = () => srv.cronjobManager.getRunsForCronjob(jobId);
      const first = await api(
        srv,
        "POST",
        `/api/cronjobs/${jobId}/runs`,
        as,
        {},
      );
      expect(first.status).toBe(200);
      const runId = (first.body as { runId: string }).runId;
      const deadline = Date.now() + 2000;
      while (runs()[0]?.status === "running" && Date.now() < deadline)
        await Bun.sleep(5);
      expect(runs().map((run) => run.status)).toEqual(["completed"]);

      const gate = holdLimitsCheck();
      const { method, path, body } = ask(runId);
      const pending = api(
        srv,
        method,
        `/api/cronjobs/${jobId}${path}`,
        as,
        body,
      );
      await gate.reached;
      expect((await remove(srv, asMorgan)).status).toBe(204);
      expect(jobOf(srv, jobId)?.userId).toBe(morganId);
      const turns = srv.fakeBackend.sessions.length;
      gate.end();
      // The agent's token went with the transfer.
      expect(answer(await pending)).toEqual({
        status: 401,
        code: "unauthenticated",
      });
      await Bun.sleep(20);
      expect(runs().map((run) => run.status)).toEqual(["completed"]);
      expect(srv.fakeBackend.sessions).toHaveLength(turns);
    });
});

// The manager waits again after the route's last check: a send for the usage
// admission, an edit also for the engine's fork.
describe("a member's message into a run that waits in the manager", () => {
  // The schedule passes with the agent that made it, so the transfer is the
  // step between "the member is closed" and "the schedule is the heir's".
  async function runWithMessage() {
    const o = await office();
    const { srv, asMia } = o;
    const cap = memberUsageCap();
    const enabled = spyOn(cap, "isEnabled").mockReturnValue(true);
    let admission = async () => {};
    const admit = spyOn(cap, "admit").mockImplementation(async () => {
      await admission();
      return { kind: "admitted" };
    });
    restores.push(() => {
      enabled.mockRestore();
      admit.mockRestore();
    });
    let fork = async () => {};
    let forks = 0;
    srv.fakeBackend.forkSessionBeforeMessage = async (leaf) => {
      await fork();
      return {
        kind: "fork",
        sessionId: `fork-${++forks}`,
        forkedFromSessionId: leaf,
      };
    };

    const agent = await spawn(srv, "Maker", "Mia");
    await srv.agentManager.setPrivileged(agent.id, true);
    const made = await api(
      srv,
      "POST",
      "/api/cronjobs",
      { bearer: getAgentTokenRaw(agent.id)! },
      jobBody(srv, "by agent"),
    );
    expect(made.status).toBe(201);
    const jobId = (made.body as { id: string }).id;
    const started = await api(
      srv,
      "POST",
      `/api/cronjobs/${jobId}/runs`,
      asMia,
      {},
    );
    expect(started.status).toBe(200);
    const runId = (started.body as { runId: string }).runId;
    const entries = () =>
      srv.cronjobManager.getRunTranscript(jobId, runId).entries;
    // The engine got the text, and its turn ended.
    const answered = async (text: string) => {
      const deadline = Date.now() + 2000;
      const done = () =>
        srv.fakeBackend.sessions.some((session) =>
          session.sent.some((sent) => sent.text.includes(text)),
        ) && srv.cronjobManager.findRun(jobId, runId)?.status === "completed";
      while (!done() && Date.now() < deadline) await Bun.sleep(5);
      expect(done()).toBe(true);
    };
    await answered("Check the build.");

    const path = `/api/cronjobs/${jobId}/runs/${runId}/messages`;
    const send = (text: string) => api(srv, "POST", path, asMia, { text });
    let last = "";
    const edit = (newText: string) =>
      api(srv, "PATCH", `${path}/${last}`, asMia, { newText });
    // Each lands while nobody removes the member.
    for (const [ask, text] of [
      [send, "An early message."],
      [edit, "An early edit."],
    ] as const) {
      const r = await ask(text);
      expect(r.status).toBe(200);
      last = (r.body as { messageId: string }).messageId;
      await answered(text);
    }
    return {
      ...o,
      jobId,
      entries,
      ask: { send, edit },
      hold: {
        send: (hold: () => Promise<void>) => (admission = hold),
        edit: (hold: () => Promise<void>) => (fork = hold),
      },
    };
  }

  for (const kind of ["send", "edit"] as const)
    for (const when of ["closed", "passed"] as const)
      it(`starts no turn: ${kind}, the ${when === "closed" ? "member is closed" : "schedule is the heir's"}`, async () => {
        const o = await runWithMessage();
        const { srv, asMorgan, miaId, morganId, jobId } = o;
        const gate = wait();
        o.hold[kind](gate.hold);
        const text = "The removed member's late text.";
        const before = o.entries().length;
        const turns = srv.fakeBackend.sessions.length;
        const pending = o.ask[kind](text);
        await gate.reached;

        let late: Res | null = null;
        const land = async (owner: string) => {
          expect(jobOf(srv, jobId)?.userId).toBe(owner);
          gate.end();
          late = await pending;
          // An edit has answered before its wait.
          await Bun.sleep(20);
        };
        const real = srv.agentManager.setManager;
        srv.agentManager.setManager = async (...args) => {
          if (when === "closed") await land(miaId);
          return real.apply(srv.agentManager, args);
        };
        restores.push(() => (srv.agentManager.setManager = real));
        expect((await remove(srv, asMorgan)).status).toBe(204);
        if (when === "passed") await land(morganId);

        if (kind === "send")
          expect(answer(late!)).toEqual(
            when === "closed" ? CLOSED : { status: 409, code: "run_changed" },
          );
        else expect(late!.status).toBe(200);
        expect(srv.fakeBackend.sessions).toHaveLength(turns);
        // The sender reads their lost edit while the run is still theirs. The
        // heir gets no line of it.
        const added = o.entries().slice(before);
        expect(added.map((e) => [e.kind, failedEditText(e.metadata)])).toEqual(
          kind === "edit" && when === "closed" ? [["error", text]] : [],
        );
      });
});

// A run carries a token with the member's reach until it ends.
describe("the member's schedule runs at the removal", () => {
  // Runs that never end on their own.
  const slowOffice = () =>
    office(new FakeBackend({ session: { onSend: () => {} } }));

  async function start(o: Office, jobId: string) {
    const res = await api(
      o.srv,
      "POST",
      `/api/cronjobs/${jobId}/runs`,
      o.asMorgan,
      {},
    );
    expect(res.status).toBeLessThan(300);
    const run = o.srv.cronjobManager
      .getRunsForCronjob(jobId)
      .find((r) => r.status === "running")!;
    const bearer = getRunTokenRaw(jobId, run.id)!;
    expect((await api(o.srv, "GET", "/agents", { bearer })).status).toBe(200);
    return { jobId, runId: run.id, bearer };
  }
  const after = async (o: Office, run: Awaited<ReturnType<typeof start>>) => ({
    run: o.srv.cronjobManager
      .getRunsForCronjob(run.jobId)
      .find((r) => r.id === run.runId)?.status,
    token: (await api(o.srv, "GET", "/agents", { bearer: run.bearer })).status,
    schedule: jobOf(o.srv, run.jobId)?.enabled,
    owner: jobOf(o.srv, run.jobId)?.userId,
  });

  it("end with it, also a run of a schedule that is off; another member's goes on", async () => {
    const o = await slowOffice();
    const on = addJob(o.srv, "On", "Mia");
    const off = addJob(o.srv, "Off", "Mia");
    o.srv.cronjobManager.updateCronjob(off.id, { enabled: false });
    const others = addJob(o.srv, "Others", "Morgan");
    const runs = [await start(o, on.id), await start(o, off.id)];
    const other = await start(o, others.id);

    expect((await remove(o.srv, o.asMorgan)).status).toBe(204);
    for (const run of runs)
      expect(await after(o, run)).toEqual({
        run: "failed",
        token: 401,
        schedule: false,
        owner: o.morganId,
      });
    expect(await after(o, other)).toEqual({
      run: "running",
      token: 200,
      schedule: true,
      owner: o.morganId,
    });
  });

  // An owner may press Run now until the record goes. The agent's schedule
  // passes to the heir with the agent, before the member's own do.
  it("end also when an owner started them while the member's agents passed on", async () => {
    const o = await slowOffice();
    const agent = await spawn(o.srv, "Maker", "Mia");
    await o.srv.agentManager.setPrivileged(agent.id, true);
    const made = await api(
      o.srv,
      "POST",
      "/api/cronjobs",
      { bearer: getAgentTokenRaw(agent.id)! },
      jobBody(o.srv, "by agent"),
    );
    expect(made.status).toBe(201);
    const byAgent = (made.body as { id: string }).id;
    const own = addJob(o.srv, "Own", "Mia");

    const real = o.srv.agentManager.setManager;
    const runs: Awaited<ReturnType<typeof start>>[] = [];
    o.srv.agentManager.setManager = async (...args) => {
      for (const id of [byAgent, own.id]) {
        expect(jobOf(o.srv, id)).toMatchObject({
          userId: o.miaId,
          enabled: false,
        });
        runs.push(await start(o, id));
      }
      return real.apply(o.srv.agentManager, args);
    };
    restores.push(() => (o.srv.agentManager.setManager = real));

    expect((await remove(o.srv, o.asMorgan)).status).toBe(204);
    expect(runs).toHaveLength(2);
    for (const run of runs)
      expect(await after(o, run)).toEqual({
        run: "failed",
        token: 401,
        schedule: false,
        owner: o.morganId,
      });
  });
});

describe("two removals at once", () => {
  it("a second removal of the member is refused while the first runs", async () => {
    const { srv, asMorgan, miaId } = await office();
    let second: Res | null = null;
    const window = duringRemoval(miaId, async () => {
      second = await remove(srv, asMorgan);
    });
    expect((await remove(srv, asMorgan)).status).toBe(204);
    expect(window.ran()).toBe(1);
    expect(answer(second!)).toEqual({ status: 409, code: REMOVAL_IN_PROGRESS });
    expect(getUserById(miaId)).toBeUndefined();
  });

  it("the owner who gets the member's things cannot be removed until they have them", async () => {
    const { srv, miaId, morganId } = await office();
    const asZoe = await anotherOwner(srv, "Zoe");
    const job = addJob(srv, "Nightly", "Mia");
    let heir: Res | null = null;
    duringRemoval(miaId, async () => {
      expect(jobOf(srv, job.id)?.userId).toBe(morganId);
      heir = await remove(srv, asZoe, "Morgan");
    });
    expect((await remove(srv, asZoe)).status).toBe(204);
    expect(answer(heir!)).toEqual({ status: 409, code: REMOVAL_IN_PROGRESS });
    expect(getUserById(morganId)).toBeDefined();

    // Free again after it, and everything goes on to the next owner.
    expect((await remove(srv, asZoe, "Morgan")).status).toBe(204);
    expect(jobOf(srv, job.id)?.userId).toBe(idOf("Zoe"));
  });

  it("an owner who is being removed gets nothing: the next owner is the heir", async () => {
    const { srv, morganId } = await office();
    const asZoe = await anotherOwner(srv, "Zoe");
    const asYan = await anotherOwner(srv, "Yan");
    const job = addJob(srv, "Nightly", "Mia");
    let mias: Res | null = null;
    duringRemoval(morganId, async () => {
      mias = await remove(srv, asYan);
    });
    // Morgan is the oldest owner.
    expect((await remove(srv, asZoe, "Morgan")).status).toBe(204);
    expect(mias!.status).toBe(204);
    expect(jobOf(srv, job.id)?.userId).toBe(idOf("Zoe"));
  });
});

// A write for the member, by the member's id, as a request that waited does.
const lateWrite = (srv: TestServer, userId: string) => () =>
  srv.cronjobManager.addCronjob({
    ...jobBody(srv, "late"),
    username: "Mia",
    userId,
  } as Parameters<typeof srv.cronjobManager.addCronjob>[0]);

describe("when the member is open again", () => {
  const restore = (srv: TestServer, as: As, id: string) =>
    api(srv, "POST", `/api/removed-members/${id}/restore`, as, {});

  it("a restore opens the member, also one that lands before the removal's last steps", async () => {
    for (const lands of ["after the removal", "in its last steps"]) {
      const { srv, asMorgan, miaId } = await office();
      const real = auth.evictSessionsForUserId;
      let restored: Res | null = null;
      const spy = spyOn(auth, "evictSessionsForUserId").mockImplementation(
        async (userId) => {
          if (lands === "in its last steps" && userId === miaId) {
            expect(getUserById(miaId)).toBeUndefined();
            restored = await restore(srv, asMorgan, miaId);
          }
          return real(userId);
        },
      );
      expect((await remove(srv, asMorgan)).status).toBe(204);
      spy.mockRestore();
      if (lands === "after the removal") {
        expect(lateWrite(srv, miaId)).toThrow(MemberClosedError);
        restored = await restore(srv, asMorgan, miaId);
      }
      expect(restored!.status).toBe(200);
      expect(getUserById(miaId)).toBeDefined();
      expect(lateWrite(srv, miaId)().userId).toBe(miaId);
      await srv.stop();
      server = null;
    }
  });

  it("a restore that is refused leaves the member closed", async () => {
    const { srv, asMorgan, miaId } = await office();
    expect((await remove(srv, asMorgan)).status).toBe(204);
    const spy = spyOn(users, "restoreUserRecord").mockReturnValue({
      ok: false,
      code: "name_taken",
      error: "taken",
    });
    restores.push(() => spy.mockRestore());
    const refused = await restore(srv, asMorgan, miaId);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(refused.status).toBe(409);
    expect(lateWrite(srv, miaId)).toThrow(MemberClosedError);
  });

  it("a removal that fails after the record went leaves the member closed", async () => {
    const { srv, asMorgan, miaId } = await office();
    const spy = spyOn(auth, "evictSessionsForUserId").mockRejectedValue(
      new Error("simulated write failure"),
    );
    restores.push(() => spy.mockRestore());
    expect((await remove(srv, asMorgan)).status).toBeGreaterThanOrEqual(500);
    expect(spy).toHaveBeenCalled();
    expect(getUserById(miaId)).toBeUndefined();
    expect(lateWrite(srv, miaId)).toThrow(MemberClosedError);
  });
});
