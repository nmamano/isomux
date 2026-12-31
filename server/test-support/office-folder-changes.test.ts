// The folder rule of the office user (server/office-folder-rule.ts,
// internal-docs/member-os-user-design.md 2.3, 2.4 and 3.2) at each change that
// leaves an agent, an app or a schedule on the office's host, or puts it
// there: a manager change on one host, the end of a member's OS user, a
// revive, a removal and a restore, the resume of an old conversation, and a
// follow-up or an edit into an old run of a schedule.
// Through the real server: the routes, the disable verb and the managers.
// The verdict itself is in office-folder-rule.test.ts, and the move between
// two hosts in agent-host-move.test.ts.
//
// Alice had an OS user of her own, which is off; its uid is tied to her. Bob
// gets one in the tests that switch it off. Everyone else is on the office's
// host.
//
// Stand-ins: who owns a folder (a test cannot chown), the engine
// (FakeBackend), systemd (the fake app supervisor), the processes of the
// hosts (host-work-stand-ins.ts) and, for Bob, the copy of his files.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { officeAgentHost } from "../agent-host.ts";
import { appRegistry } from "../app-registry.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { memberUsageCap } from "../member-usage-cap.ts";
import { applyMemberMovePins, type PinChange } from "../member-move.ts";
import type { MoveOutResult } from "../member-move-out.ts";
import {
  forgetMemberOsUser,
  hasMemberOsUser,
  MEMBER_OS_UID_TIES_FILE,
  recordMemberOsUser,
} from "../member-os-users.ts";
import {
  handleMemberUserAdmin,
  setMemberUserAdminDeps,
  type MemberUserAdminDeps,
} from "../member-user-admin.ts";
import { leaveOfficeFolders } from "../office-folder-leave.ts";
import { setFolderOwnersForTest } from "../office-folder-rule.ts";
import { setMarkedProcessDepsForTests } from "../marked-process-end.ts";
import { setProcessSessionDepsForTests } from "../process-session-end.ts";
import { getSessionCwd } from "../persistence.ts";
import { getUserByName } from "../users.ts";
import { grantAt } from "../../shared/agent-access.ts";
import { failedEditText } from "../../shared/failed-edit.ts";
import type { AgentInfo, Cronjob } from "../../shared/types.ts";
import { FakeBackend } from "./fake-backend.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import {
  answered,
  call,
  equipHost,
  MOVING,
  Programs,
  until,
  type Auth,
  type Run,
  type Shell,
} from "./host-work-stand-ins.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const ALICE_UID = 2001;
const HOME = homedir();

let server: TestServer | null = null;
const isolated: IsolatedMember[] = [];
const folders: string[] = [];
const spies: { mockRestore: () => void }[] = [];

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await server?.stop();
  server = null;
  setMemberUserAdminDeps(null);
  setFolderOwnersForTest(null);
  setProcessSessionDepsForTests(null);
  setMarkedProcessDepsForTests(null);
  for (const iso of isolated.splice(0)) iso.dispose();
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

interface Person {
  id: string;
  name: string;
  auth: Auth;
}

const newFolder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "office-folder-")));
  folders.push(dir);
  return dir;
};

async function office() {
  // The Claude folder of an agent with no variables of its own is in the
  // host's home: here the one of this test run, never the real one.
  const home = newFolder();
  symlinkSync(process.env.CLAUDE_CONFIG_DIR!, join(home, ".claude"));
  spies.push(spyOn(officeAgentHost(), "home").mockReturnValue(home));
  const srv = (server = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: {
        // A turn whose text says STAY goes on.
        onSend: (text, _attachments, s) => {
          if (!text.includes("STAY")) s.completeTurn({ text: "ok" });
        },
      },
    }),
  }));
  const am = srv.agentManager;
  const cm = srv.cronjobManager;
  const apps = srv.appSupervisor;
  const [room] = am.getRooms();
  const person = (seeded: SeededIdentity): Person => ({
    id: getUserByName(seeded.username)!.id,
    name: seeded.username,
    auth: { rawSessionId: seeded.rawSessionId },
  });
  // The heir of a removed member: the only office owner.
  const olga = person(await srv.seedOwner("FolderOlga"));
  const inRoom = async (name: string) => {
    const one = person(await srv.seedMember(name));
    const access = await call(
      srv,
      "PUT",
      `/api/users/${one.name}/access`,
      olga.auth,
      { allowedRooms: [room.id] },
    );
    expect(access.status).toBe(200);
    return one;
  };
  const alice = await inRoom("FolderAlice");
  const bob = await inRoom("FolderBob");
  const carol = await inRoom("FolderCarol");

  // Alice's OS user owns it; a part of the path cannot be read; the
  // office's.
  const hers = newFolder();
  const locked = newFolder();
  const fine = newFolder();
  const inside = (path: string, dir: string) =>
    path === dir || path.startsWith(`${dir}/`);
  const owners = (path: string) => ({
    uids: inside(path, hers) ? [0, ALICE_UID] : [0],
    complete: !inside(path, locked),
  });
  setFolderOwnersForTest(owners);
  // On and off again: only the tie is left.
  recordMemberOsUser(alice.id, { name: "os-alice", uid: ALICE_UID });
  forgetMemberOsUser(alice.id);

  // What the owner's browser hears. A hand-off clears the chat, so a line is
  // read here and not from the chat as it is at the end.
  const ws = await srv.connectWs(olga.auth.rawSessionId!);
  type Heard = {
    type: string;
    agentId?: string;
    changes?: { cwd?: string };
    entry?: { id: string; agentId: string; content: string; message?: unknown };
  };
  let marks = 0;
  // All that was sent before this call.
  const heard = async (id: string): Promise<Heard[]> => {
    const mark = `MARK-${++marks}`;
    am.addSystemNote(id, mark);
    const all = () => ws.messages as Heard[];
    await until(
      () => all().some((m) => m.entry?.content === mark),
      "the browser heard all",
    );
    return all();
  };
  const agent = (id: string) => am.getAgent(id)!;
  const sessionsOf = (id: string) =>
    srv.fakeBackend.sessions.filter((s) => s.opts.agentId === id);
  const w = {
    srv,
    am,
    cm,
    apps,
    olga,
    alice,
    bob,
    carol,
    hers,
    locked,
    fine,
    owners,
    agent,
    sessionsOf,
    spawn: async (
      name: string,
      manager: Person,
      cwd: string,
      engine: "claude" | "codex" = "claude",
    ): Promise<string> => {
      const made = (await am.spawn(
        name,
        cwd,
        "bypassPermissions",
        undefined,
        undefined,
        room.id,
        undefined,
        undefined,
        undefined,
        manager.name,
        engine,
        undefined,
        manager.id,
      )) as AgentInfo | null;
      if (!made) throw new Error(`${name} did not spawn`);
      return made.id;
    },
    // The conversation that answered.
    say: async (id: string, text: string): Promise<string> => {
      am.enqueueMessage(id, {
        sender: { kind: "user", username: olga.name },
        text,
      });
      await until(
        () =>
          sessionsOf(id).some((s) =>
            s.sent.some((m) => m.text.includes(text)),
          ) && agent(id).state === "waiting_for_response",
        `the agent answered ${text}`,
      );
      return am.getCurrentSessionId(id)!;
    },
    // The app runs, and `as` registered it: a person, or an agent.
    app: async (name: string, cwd: string, as: Person | string) => {
      const made = await call(
        srv,
        "POST",
        "/api/apps",
        typeof as === "string"
          ? { bearer: getAgentTokenRaw(as)! }
          : (as as Person).auth,
        { name, command: "bun run serve.ts", memoryMb: 256, cpus: 0.5, cwd },
      );
      expect([name, made.status, w.runs(name)]).toEqual([name, 201, true]);
    },
    runs: (name: string) => apps.states([name]).get(name)?.state === "running",
    // The record, and the folder that its unit starts it in.
    appSeen: (name: string) => {
      const app = appRegistry.get(name)!;
      return {
        owner: app.userId,
        cwd: app.cwd,
        unit: apps.installed.get(name)?.cwd,
        runs: w.runs(name),
        wanted: app.shouldRun !== false,
      };
    },
    schedule: (
      name: string,
      owner: Person,
      cwd: string,
      over: Partial<Parameters<typeof cm.addCronjob>[0]> = {},
    ): Cronjob =>
      cm.addCronjob({
        name,
        schedule: { type: "interval", minutes: 60 },
        prompt: "do the thing",
        cwd,
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: owner.name,
        userId: owner.id,
        ...over,
      }),
    // A changed `hostChanges` closes the runs from before the change.
    jobSeen: (id: string) => {
      const job = cm.listCronjobs().find((one) => one.id === id)!;
      return {
        owner: job.userId,
        cwd: job.cwd,
        enabled: job.enabled,
        changes: job.hostChanges ?? 0,
      };
    },
    // The lines of the agent's chat that have the catalog text `key`, also
    // inside another one.
    lines: async (id: string, key: string) => [
      ...new Map(
        (await heard(id)).flatMap(({ entry }) =>
          entry?.agentId === id &&
          JSON.stringify(entry.message ?? null).includes(`"${key}"`)
            ? [[entry.id, entry] as const]
            : [],
        ),
      ).values(),
    ],
    // Each folder that the agent got, in order.
    foldersHeard: async (id: string) =>
      (await heard(id)).flatMap((m) =>
        m.type === "agent_updated" && m.agentId === id && m.changes?.cwd
          ? [m.changes.cwd]
          : [],
      ),
    setManager: (id: string, to: Person) =>
      call(srv, "PUT", `/api/agents/${id}/manager`, olga.auth, {
        userId: to.id,
      }),
    setFolder: async (id: string, cwd: string) =>
      expect(
        (await call(srv, "PATCH", `/api/agents/${id}`, olga.auth, { cwd }))
          .status,
      ).toBe(200),
    remove: async (who: Person) =>
      expect(
        (await call(srv, "DELETE", `/api/users/${who.name}`, olga.auth)).status,
      ).toBe(204),
    // Bob gets an OS user of his own, with a runner.
    isolateBob: async () => {
      const iso = await isolateMember(bob.id);
      isolated.push(iso);
      return iso;
    },
    breakTies: () =>
      writeFileSync(join(STATE_ROOT, MEMBER_OS_UID_TIES_FILE), "{ not json"),
  };
  return w;
}
type Office = Awaited<ReturnType<typeof office>>;

// Catalog keys (shared/i18n/en.ts).
const FOREIGN = "systemEntries.officeFolder.foreign";
const UNCHECKED = "systemEntries.officeFolder.unchecked";
const counts = (w: Office, ids: string[], keys: string[]) =>
  Promise.all(
    ids.map((id) =>
      Promise.all(keys.map(async (key) => (await w.lines(id, key)).length)),
    ),
  );
const MADE_OFF = "systemEntries.officeFolder.madeOff";
const MADE_OFF_UNCHECKED = "systemEntries.officeFolder.madeOffUnchecked";
const REFUSED = "systemEntries.resumeFolderNotAllowed";
const OLD_RUN = "systemEntries.scheduleRun.oldHost";

// Follow-ups and edits into old runs of schedules, and each step that the
// engine takes for one, with its folder.
function oldRuns(w: Office) {
  const { cm } = w;
  const engine = w.srv.fakeBackend;
  const steps: string[] = [];
  // Called once, while the named step runs.
  let during: { step: string; then: () => void } | null = null;
  const labels = new Map([
    [w.hers, "hers"],
    [w.locked, "locked"],
    [w.fine, "fine"],
  ]);
  const step = (name: string, cwd?: string) => {
    steps.push(cwd === undefined ? name : `${name} in ${labels.get(cwd)}`);
    if (during?.step !== name) return;
    const { then } = during;
    during = null;
    then();
  };
  const resume = engine.resumeSession.bind(engine);
  let forks = 0;
  spies.push(
    spyOn(engine, "getSessionMessages").mockImplementation(async (_id, cwd) => {
      step("read", cwd);
      return [];
    }),
    spyOn(engine, "forkSessionBeforeMessage").mockImplementation(
      async (id, _target, access) => {
        step("fork", access!.cwd);
        return {
          kind: "fork",
          sessionId: `old-run-fork-${++forks}`,
          forkedFromSessionId: id,
        };
      },
    ),
    spyOn(engine, "resumeSession").mockImplementation((id, opts) => {
      step("turn", opts.cwd);
      return resume(id, opts);
    }),
  );
  type OldRun = { job: string; id: string; first: string };
  const ended = (job: string, id: string) =>
    until(() => cm.findRun(job, id)?.status !== "running", "the turn ended");
  const entries = (run: Pick<OldRun, "job" | "id">) =>
    cm.getRunTranscript(run.job, run.id).entries;
  // The engine's steps of one follow-up or edit, and why it was refused.
  const seen = async (run: OldRun, act: () => Promise<unknown>) => {
    const had = new Set(entries(run).map((e) => e.id));
    const from = steps.length;
    await act();
    await ended(run.job, run.id);
    const errors = entries(run).filter(
      (e) => e.kind === "error" && !had.has(e.id),
    );
    return {
      steps: steps.slice(from),
      refused: errors.map(
        (e) => (e.message as { key?: string }[] | undefined)?.[0]?.key,
      ),
      kept: errors.flatMap((e) => failedEditText(e.metadata) ?? []),
    };
  };
  const send = (run: OldRun, by: Person) =>
    seen(run, () => cm.sendRunMessage(run.job, run.id, "AGAIN", by.name));
  // The edit of the first follow-up: before any other one is sent.
  const edit = (run: OldRun, by: Person) =>
    seen(run, () =>
      cm.editRunMessage(run.job, run.id, run.first, "EDITED", by.name),
    );
  return {
    send,
    edit,
    both: async (run: OldRun, by: Person) => ({
      edit: await edit(run, by),
      send: await send(run, by),
    }),
    // A run that ended, with one follow-up in it.
    make: async (job: Cronjob, by: Person): Promise<OldRun> => {
      // A run needs the full access of the agent that made its schedule.
      const maker = job.createdByAgentId;
      if (maker) await w.am.setAccess(maker, grantAt("privileged"));
      const { id } = cm.runCronjobNow(job.id, by.name)!;
      await ended(job.id, id);
      const run = { job: job.id, id, first: "" };
      expect(cm.findRun(job.id, id)?.status).toBe("completed");
      await cm.sendRunMessage(job.id, id, "FIRST", by.name);
      await ended(job.id, id);
      const first = entries(run).find((e) => e.kind === "user_message");
      expect(first?.content).toBe("FIRST");
      return { ...run, first: first!.id };
    },
    during: (name: string, then: () => void) => {
      during = { step: name, then };
    },
    // The usage check before a turn asks its reader, and has room.
    capAsks: () =>
      spies.push(
        spyOn(memberUsageCap(), "isEnabled").mockReturnValue(true),
        spyOn(memberUsageCap(), "admit").mockImplementation(async () => {
          step("cap");
          return { kind: "admitted" };
        }),
      ),
  };
}
const refusedAll = {
  edit: { steps: [], refused: [OLD_RUN], kept: ["EDITED"] },
  send: { steps: [], refused: [OLD_RUN], kept: [] },
};
const goesOnIn = (folder: string) => ({
  edit: {
    steps: ["read", "fork", "turn"].map((name) => `${name} in ${folder}`),
    refused: [],
    kept: [],
  },
  send: { steps: [`turn in ${folder}`], refused: [], kept: [] },
});

describe("a manager change on the office's host", () => {
  it("moves the agent out of a folder of another member's OS user, and ends its terminal", async () => {
    const w = await office();
    const shells: Shell[] = [];
    const runs: Run[] = [];
    const programs = new Programs();
    programs.install();
    equipHost((await w.isolateBob()).office.host, "office", {
      shells,
      runs,
      programs,
    });
    const id = await w.spawn("Mover", w.carol, w.hers);
    const stays = await w.spawn("Stays", w.carol, w.fine);
    const ws = await w.srv.connectWs(w.carol.auth.rawSessionId!);
    for (const agentId of [id, stays]) {
      await w.say(agentId, "FIRST");
      ws.send({ type: "terminal_open", agentId });
    }
    await until(() => shells.length === 2, "the terminals started");
    const before = w.sessionsOf(id).length;

    expect((await w.setManager(id, w.olga)).status).toBe(200);
    expect(w.agent(id)).toMatchObject({ userId: w.olga.id, cwd: HOME });
    expect(shells.map((s) => s.alive)).toEqual([false, true]);
    expect(await w.lines(id, "systemEntries.hostMove.folder")).toHaveLength(1);
    await w.say(id, "SECOND");
    const after = w.sessionsOf(id).slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((s) => s.opts.cwd !== HOME)).toEqual([]);

    // Nothing to take: the change is as before, also for its terminal.
    expect((await w.setManager(stays, w.olga)).status).toBe(200);
    expect(w.agent(stays)).toMatchObject({ userId: w.olga.id, cwd: w.fine });
    expect(shells[1].alive).toBe(true);
  }, 30_000);

  it("judges the folder of each app and schedule it made, and touches no other one", async () => {
    const w = await office();
    // The agent's own folder is fine: what it made is enough.
    const id = await w.spawn("Maker", w.carol, w.fine);
    const gone = join(w.fine, "gone");
    mkdirSync(gone);
    await w.app("hers-app", w.hers, id);
    await w.app("fine-app", w.fine, id);
    await w.app("gone-app", gone, id);
    await w.app("locked-app", w.locked, id);
    const made = { createdByAgentId: id };
    const hers = w.schedule("Hers", w.carol, w.hers, made);
    const fine = w.schedule("Fine", w.carol, w.fine, made);
    const missing = w.schedule("Missing", w.carol, gone, made);
    const locked = w.schedule("Locked", w.carol, w.locked, made);
    rmSync(gone, { recursive: true });
    const calls = w.apps.calls.length;

    expect((await w.setManager(id, w.olga)).status).toBe(200);
    expect(w.agent(id)).toMatchObject({ userId: w.olga.id, cwd: w.fine });
    const app = (owner: Person, cwd: string) => ({
      owner: owner.id,
      cwd,
      unit: cwd,
      runs: true,
      wanted: true,
    });
    // A folder that is missing or cannot be read is no reason here: the host
    // did not change.
    expect({
      hers: w.appSeen("hers-app"),
      fine: w.appSeen("fine-app"),
      gone: w.appSeen("gone-app"),
      locked: w.appSeen("locked-app"),
    }).toEqual({
      hers: app(w.carol, w.hers),
      fine: app(w.olga, w.fine),
      gone: app(w.olga, gone),
      locked: app(w.olga, w.locked),
    });
    // The apps run on: no app was taken down or stopped.
    expect(
      w.apps.calls.slice(calls).filter((c) => /^(teardown|stop):/.test(c)),
    ).toEqual([]);
    const job = (cwd: string) => ({
      owner: w.olga.id,
      cwd,
      enabled: true,
      changes: 0,
    });
    expect({
      hers: w.jobSeen(hers.id),
      fine: w.jobSeen(fine.id),
      missing: w.jobSeen(missing.id),
      locked: w.jobSeen(locked.id),
    }).toEqual({
      hers: { owner: w.olga.id, cwd: w.fine, enabled: false, changes: 1 },
      fine: job(w.fine),
      missing: job(gone),
      locked: job(w.locked),
    });
  }, 30_000);

  it("leaves what works in the office's home alone when the ties cannot be read", async () => {
    const w = await office();
    const id = await w.spawn("Homely", w.carol, HOME);
    await w.app("home-app", w.fine, id);
    await w.app("fine-app", w.fine, id);
    appRegistry.update("home-app", { cwd: HOME });
    const made = { createdByAgentId: id };
    const job = w.schedule("Home job", w.carol, HOME, made);
    w.breakTies();
    expect((await w.setManager(id, w.olga)).status).toBe(200);
    expect(w.agent(id)).toMatchObject({ userId: w.olga.id, cwd: HOME });
    expect(await w.lines(id, "systemEntries.hostMove.folder")).toEqual([]);
    expect(w.appSeen("home-app")).toMatchObject({
      owner: w.olga.id,
      runs: true,
    });
    expect(w.jobSeen(job.id)).toEqual({
      owner: w.olga.id,
      cwd: HOME,
      enabled: true,
      changes: 0,
    });
    // The ties cannot be read, so any other folder goes.
    expect(w.appSeen("fine-app").owner).toBe(w.carol.id);
  }, 30_000);

  it("changes nothing when the folder becomes one while the change runs", async () => {
    const w = await office();
    const id = await w.spawn("Raced", w.carol, w.hers);
    let asked = 0;
    setFolderOwnersForTest((path) =>
      path === w.hers && asked++ === 0
        ? { uids: [0], complete: true }
        : w.owners(path),
    );
    expect(answered(await w.setManager(id, w.olga))).toEqual(MOVING);
    expect(w.agent(id)).toMatchObject({ userId: w.carol.id, cwd: w.hers });
    // The next try sees it from the start.
    expect((await w.setManager(id, w.olga)).status).toBe(200);
    expect(w.agent(id)).toMatchObject({ userId: w.olga.id, cwd: HOME });
  });
});

describe("the end of a member's OS user", () => {
  // Bob's agents, apps and schedules in the three folders. The apps run on
  // the office's supervisor, which stands in for his own.
  async function bobsWorld() {
    const w = await office();
    const { hers } = w;
    const maker = await w.spawn("Maker", w.bob, hers);
    const codex = await w.spawn("Codex", w.bob, w.hers, "codex");
    const locked = await w.spawn("Locked", w.bob, w.locked);
    const fine = await w.spawn("Fine", w.bob, w.fine);
    await w.app("hers-app", w.hers, maker);
    await w.app("locked-app", w.locked, maker);
    await w.app("fine-app", w.fine, maker);
    const made = { createdByAgentId: maker };
    const hersJob = w.schedule("Hers job", w.bob, w.hers, made);
    const lockedJob = w.schedule("Locked job", w.bob, w.locked, made);
    const fineJob = w.schedule("Fine job", w.bob, w.fine, made);
    const names = ["hers-app", "locked-app", "fine-app"];
    const ids = [maker, codex, locked, fine];

    // What each agent, app and schedule has when leaveFolders gives the
    // step back: before anything it waits for.
    let step: unknown = null;
    const folders = () => ({
      agents: ids.map((id) => w.agent(id).cwd),
      apps: names.map((name) => appRegistry.get(name)!.cwd),
      schedules: [hersJob, lockedJob, fineJob].map((j) => w.jobSeen(j.id).cwd),
    });
    const pins: PinChange[] = [];
    const files = {
      pins,
      left: [],
      undo: () => {},
      removeMemberCopy: async () => {},
      done: () => {},
    } as unknown as MoveOutResult;
    const deps = (over: Partial<MemberUserAdminDeps> = {}) =>
      setMemberUserAdminDeps({
        support: { ok: true, shape: "installer" },
        planMoveOut: (userId) => ({ userId, sources: [], personal: [] }),
        transferOut: async () => files,
        applyPins: applyMemberMovePins,
        appsLeave: async () => {
          // As the real one: each record says first that its app ran.
          for (const name of names)
            appRegistry.update(name, { ranBeforeMove: true });
          for (const name of names) w.apps.teardown(name);
          return names.map((name) => ({ name, running: true }));
        },
        leaveFolders: (userId) => {
          const left = leaveOfficeFolders(userId);
          step = { isolated: hasMemberOsUser(userId), ...folders() };
          return left;
        },
        ...over,
      });
    deps();
    return {
      ...w,
      maker,
      codex,
      ids,
      names,
      hersJob,
      lockedJob,
      fineJob,
      deps,
      step: () => step,
      // A Claude conversation of Bob in Alice's folder: the switch-off brings
      // its file to the office, and its pin with it.
      comesBack: (agentId: string, session: string) => {
        const path = transcript(hers, session);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "{}\n");
        pins.push({
          agentId,
          sessionId: session,
          root: process.env.CLAUDE_CONFIG_DIR!,
        });
      },
      disable: async (body: Record<string, unknown> = {}) => {
        const res = await handleMemberUserAdmin("/admin/member-user/disable", {
          member: w.bob.id,
          ...body,
        });
        return (await res.json()) as {
          ok: boolean;
          reason?: string;
          warnings?: string[];
        };
      },
    };
  }
  type Bobs = Awaited<ReturnType<typeof bobsWorld>>;

  const transcript = (cwd: string, session: string) =>
    join(claudeProjectDir(cwd, process.env), `${session}.jsonl`);
  // The cwd of every session that started for the agent since `before`.
  const startedIn = (w: Bobs, id: string, before: number) =>
    w
      .sessionsOf(id)
      .slice(before)
      .map((s) => s.opts.cwd);

  it("gives the office's home to what is in a folder of another member's OS user, in the step that ends it; the rest stays", async () => {
    const w = await bobsWorld();
    await w.isolateBob();
    const talk = await w.say(w.maker, "MAKER-FIRST");
    const old = await w.say(w.codex, "CODEX-FIRST");
    w.comesBack(w.maker, talk);
    // It runs in no folder: it only messages the agent.
    const note = w.schedule("Note job", w.bob, w.hers, {
      createdByAgentId: w.maker,
      target: { kind: "agent", agentId: w.maker },
    });
    const before = [w.maker, w.codex].map((id) => w.sessionsOf(id).length);

    const answer = await w.disable();
    expect(answer.ok).toBe(true);
    // A stop of the server right there leaves nothing in the folder.
    expect(w.step()).toEqual({
      isolated: false,
      agents: [HOME, HOME, w.locked, w.fine],
      apps: [HOME, w.locked, w.fine],
      schedules: [HOME, w.locked, w.fine],
    });
    const own = { owner: w.bob.id };
    const on = { ...own, runs: true, wanted: true };
    expect(w.names.map(w.appSeen)).toEqual([
      { ...own, cwd: HOME, unit: HOME, runs: false, wanted: false },
      { ...on, cwd: w.locked, unit: w.locked },
      { ...on, cwd: w.fine, unit: w.fine },
    ]);
    expect(
      [w.hersJob, w.lockedJob, w.fineJob].map((j) => w.jobSeen(j.id)),
    ).toEqual([
      { ...own, cwd: HOME, enabled: false, changes: 1 },
      { ...own, cwd: w.locked, enabled: true, changes: 0 },
      { ...own, cwd: w.fine, enabled: true, changes: 0 },
    ]);

    expect(w.jobSeen(note.id)).toMatchObject({ cwd: HOME, enabled: true });

    // Claude's conversation follows; the one of Codex hands off.
    expect(w.am.getCurrentSessionId(w.maker)).toBe(talk);
    expect(getSessionCwd(w.maker, talk)).toBe(HOME);
    expect(
      [w.hers, HOME].map((cwd) => existsSync(transcript(cwd, talk))),
    ).toEqual([false, true]);
    await w.say(w.maker, "MAKER-SECOND");
    expect(w.am.getCurrentSessionId(w.maker)).toBe(talk);
    // The agent hears which folder it left.
    expect(w.sessionsOf(w.maker).at(-1)!.sent.at(-1)!.text).toContain(w.hers);
    expect(await w.say(w.codex, "CODEX-SECOND")).not.toBe(old);
    for (const [i, id] of [w.maker, w.codex].entries()) {
      const started = startedIn(w, id, before[i]);
      expect(started.length).toBeGreaterThan(0);
      expect(started.filter((cwd) => cwd !== HOME)).toEqual([]);
    }

    // Who is told: each agent that moved, the maker of what is off, and the
    // person who ran the command.
    expect(await counts(w, w.ids, [FOREIGN, UNCHECKED, MADE_OFF])).toEqual([
      [1, 0, 1],
      [1, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]);
    const [off] = await w.lines(w.maker, MADE_OFF);
    const warned = (answer.warnings ?? []).join("\n");
    for (const [name, named] of [
      ["hers-app", true],
      ["Hers job", true],
      ["locked-app", false],
      ["Fine job", false],
    ] as const)
      expect([name, off.content.includes(name), warned.includes(name)]).toEqual(
        [name, named, named],
      );
    expect(off.content).not.toContain("Note job");
    for (const text of ["Maker", "Codex", "Note job", HOME])
      expect(warned).toContain(text);
  }, 30_000);

  it("never gives an agent the old folder back when its conversation cannot follow", async () => {
    const w = await bobsWorld();
    await w.isolateBob();
    const talk = await w.say(w.maker, "MAKER-FIRST");
    w.comesBack(w.maker, talk);
    // A file where the folder of the home's conversations goes.
    const blocked = claudeProjectDir(HOME, process.env);
    rmSync(blocked, { recursive: true, force: true });
    mkdirSync(dirname(blocked), { recursive: true });
    writeFileSync(blocked, "");
    folders.push(blocked);
    const before = w.sessionsOf(w.maker).length;
    expect((await w.disable()).ok).toBe(true);
    expect(w.agent(w.maker).cwd).toBe(HOME);
    expect(await w.say(w.maker, "MAKER-SECOND")).not.toBe(talk);
    expect(startedIn(w, w.maker, before).filter((cwd) => cwd !== HOME)).toEqual(
      [],
    );
    expect(await w.foldersHeard(w.maker)).toEqual([HOME]);
    expect(await w.lines(w.maker, FOREIGN)).toHaveLength(1);
  }, 30_000);

  it("goes on past an app that fails, leaves it off, and names it", async () => {
    const w = await bobsWorld();
    await w.app("again-app", w.hers, w.bob);
    w.names.push("again-app");
    await w.isolateBob();
    const update = appRegistry.update.bind(appRegistry);
    spies.push(
      spyOn(appRegistry, "update").mockImplementation((name, patch) => {
        if (name === "hers-app" && "cwd" in patch)
          throw new Error("the registry is full");
        return update(name, patch);
      }),
    );
    const answer = await w.disable();
    expect(answer.ok).toBe(true);
    expect(w.runs("hers-app")).toBe(false);
    expect((answer.warnings ?? []).join("\n")).toContain(
      "the registry is full",
    );
    expect(w.appSeen("again-app")).toMatchObject({ cwd: HOME, runs: false });
    expect(w.agent(w.maker).cwd).toBe(HOME);
    expect(w.jobSeen(w.hersJob.id)).toMatchObject({
      cwd: HOME,
      enabled: false,
    });
    expect(w.runs("fine-app")).toBe(true);
  }, 30_000);

  it("with the files kept, changes the apps' records alone; and takes every folder when the ties cannot be read", async () => {
    const w = await bobsWorld();
    await w.isolateBob();
    w.breakTies();
    const calls = w.apps.calls.length;
    const answer = await w.disable({ keepFiles: true, appsStopped: w.names });
    expect(answer.ok).toBe(true);
    expect(w.step()).toEqual({
      isolated: false,
      agents: [HOME, HOME, HOME, HOME],
      apps: [HOME, HOME, HOME],
      schedules: [HOME, HOME, HOME],
    });
    // The data of the apps stays in Bob's home (task 0b07e33e).
    expect(
      w.apps.calls
        .slice(calls)
        .filter((c) => /^(install|reinstall|regenerate\w*|start):/.test(c)),
    ).toEqual([]);
    expect(w.names.map((name) => w.appSeen(name).wanted)).toEqual([
      false,
      false,
      false,
    ]);
    // Nobody is told that another member owns a folder.
    expect(
      await counts(w, w.ids, [
        FOREIGN,
        MADE_OFF,
        UNCHECKED,
        MADE_OFF_UNCHECKED,
      ]),
    ).toEqual([
      [0, 0, 1, 1],
      [0, 0, 1, 0],
      [0, 0, 1, 0],
      [0, 0, 1, 0],
    ]);
  }, 30_000);

  it("asks the folder rule for the old runs of the schedules", async () => {
    const w = await bobsWorld();
    await w.isolateBob();
    const runs = oldRuns(w);
    const hers = await runs.make(w.hersJob, w.bob);
    const fine = await runs.make(w.fineJob, w.bob);
    w.cm.updateCronjob(w.hersJob.id, { cwd: w.fine });
    w.cm.updateCronjob(w.fineJob.id, { cwd: newFolder() });
    // His own OS user may share a folder with her.
    expect(await runs.send(hers, w.bob)).toEqual(goesOnIn("hers").send);

    expect((await w.disable()).ok).toBe(true);
    // The folder of now is fine, so the schedule did not change.
    expect(w.jobSeen(w.hersJob.id)).toEqual({
      owner: w.bob.id,
      cwd: w.fine,
      enabled: true,
      changes: 0,
    });
    expect(await runs.both(hers, w.bob)).toEqual(refusedAll);
    expect(await runs.both(fine, w.bob)).toEqual(goesOnIn("fine"));
  }, 30_000);

  it("holds for a member whose moved home is deleted too", async () => {
    const w = await bobsWorld();
    // His record came with an office move; there is no runner here.
    recordMemberOsUser(
      w.bob.id,
      { name: "os-bob", uid: 1501 },
      { movedIn: { home: "/home/os-bob" } },
    );
    let freed: string | null = null;
    w.deps({
      releaseMember: (userId) => {
        freed = userId;
        w.am.releaseMember(userId);
      },
    });
    expect((await w.disable({ deleteMovedHome: true })).ok).toBe(true);
    expect(w.step()).toEqual({
      isolated: false,
      agents: [HOME, HOME, w.locked, w.fine],
      apps: [HOME, w.locked, w.fine],
      schedules: [HOME, w.locked, w.fine],
    });
    expect(freed as string | null).toBe(w.bob.id);
    // They work again.
    await w.say(w.maker, "MAKER-SECOND");
    expect(w.sessionsOf(w.maker).at(-1)!.opts.cwd).toBe(HOME);
  }, 30_000);
});

describe("a revive on the office's host", () => {
  it("takes a folder of another member's OS user from the agent, and says why; any other one stays", async () => {
    const w = await office();
    const [room] = w.am.getRooms();
    let made = 0;
    const revived = async (
      cwd: string,
      change = () => {},
      engine: "claude" | "codex" = "claude",
    ) => {
      const id = await w.spawn(`Killed ${++made}`, w.carol, cwd, engine);
      await w.say(id, "FIRST");
      const old = w.sessionsOf(id).length;
      await w.am.kill(id);
      change();
      const back = await call(
        w.srv,
        "POST",
        `/api/agents/${id}/revive`,
        w.olga.auth,
        { roomId: room.id },
      );
      expect(back.status).toBeLessThan(300);
      const before = w.sessionsOf(id).length;
      const seen = {
        cwd: w.agent(id).cwd,
        lines: (await counts(w, [id], [FOREIGN, UNCHECKED]))[0],
      };
      await w.say(id, "SECOND");
      expect(before).toBeGreaterThan(0);
      expect(w.sessionsOf(id).at(-1)!.opts.cwd).toBe(seen.cwd);
      if (engine === "claude") return seen;
      // A conversation of Codex works in its first folder for good, whatever
      // folder its resume names.
      const resumed = w
        .sessionsOf(id)
        .slice(old)
        .some((s) => s.isResume);
      return { ...seen, resumed };
    };
    expect({
      hers: await revived(w.hers),
      locked: await revived(w.locked),
      fine: await revived(w.fine),
      codexHers: await revived(w.hers, undefined, "codex"),
      codexFine: await revived(w.fine, undefined, "codex"),
      unchecked: await revived(w.fine, w.breakTies),
    }).toEqual({
      hers: { cwd: HOME, lines: [1, 0] },
      locked: { cwd: w.locked, lines: [0, 0] },
      fine: { cwd: w.fine, lines: [0, 0] },
      codexHers: { cwd: HOME, lines: [1, 0], resumed: false },
      codexFine: { cwd: w.fine, lines: [0, 0], resumed: true },
      unchecked: { cwd: HOME, lines: [0, 1] },
    });
  }, 30_000);
});

describe("what a removed member had, with no agent", () => {
  const off = (owner: Person) => ({
    app: { owner: owner.id, cwd: HOME, unit: HOME, runs: false, wanted: false },
    job: { owner: owner.id, cwd: HOME, enabled: false },
  });

  it("goes to the heir out of a folder of another member's OS user; the rest keeps its folder", async () => {
    const w = await office();
    await w.app("hers-app", w.hers, w.carol);
    await w.app("fine-app", w.fine, w.carol);
    const hers = w.schedule("Hers", w.carol, w.hers, { prompt: "STAY" });
    const fine = w.schedule("Fine", w.carol, w.fine);
    const run = w.cm.runCronjobNow(hers.id, w.carol.name)!;
    await until(
      () =>
        w.srv.fakeBackend.sessions.some(
          (s) => s.opts.cwd === w.hers && s.sent.length > 0,
        ),
      "the run started",
    );

    await w.remove(w.carol);
    expect(w.appSeen("hers-app")).toEqual(off(w.olga).app);
    expect(w.jobSeen(hers.id)).toEqual({ ...off(w.olga).job, changes: 1 });
    await until(
      () => w.cm.findRun(hers.id, run.id)?.status !== "running",
      "the run in the old folder ended",
    );
    expect(w.appSeen("fine-app")).toEqual({
      ...off(w.olga).app,
      cwd: w.fine,
      unit: w.fine,
    });
    expect(w.jobSeen(fine.id)).toEqual({
      owner: w.olga.id,
      cwd: w.fine,
      enabled: false,
      changes: 0,
    });
  }, 30_000);

  it("comes back at a restore out of such a folder, also when the heir chose it", async () => {
    const w = await office();
    await w.app("hers-app", w.fine, w.carol);
    await w.app("fine-app", w.fine, w.carol);
    const hers = w.schedule("Hers", w.carol, w.fine);
    const fine = w.schedule("Fine", w.carol, w.fine);
    await w.remove(w.carol);
    // The heir chooses the folder by hand and turns them on.
    expect(
      (
        await call(w.srv, "PATCH", "/api/apps/hers-app", w.olga.auth, {
          cwd: w.hers,
        })
      ).status,
    ).toBe(200);
    w.cm.updateCronjob(hers.id, { cwd: w.hers, enabled: true });
    w.cm.updateCronjob(fine.id, { enabled: true });
    for (const name of ["hers-app", "fine-app"])
      expect(
        (await call(w.srv, "POST", `/api/apps/${name}/start`, w.olga.auth, {}))
          .status,
      ).toBe(200);

    const back = await call(
      w.srv,
      "POST",
      `/api/removed-members/${w.carol.id}/restore`,
      w.olga.auth,
      {},
    );
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({
      movedBack: {
        appNames: expect.arrayContaining(["hers-app", "fine-app"]),
        cronjobIds: expect.arrayContaining([hers.id, fine.id]),
      },
    });
    expect(w.appSeen("hers-app")).toEqual(off(w.carol).app);
    expect(w.jobSeen(hers.id)).toMatchObject(off(w.carol).job);
    expect(w.appSeen("fine-app")).toEqual({
      owner: w.carol.id,
      cwd: w.fine,
      unit: w.fine,
      runs: true,
      wanted: true,
    });
    expect(w.jobSeen(fine.id)).toMatchObject({
      owner: w.carol.id,
      cwd: w.fine,
      enabled: true,
    });
  }, 30_000);
});

describe("an app that cannot get its new unit", () => {
  it("stays with the heir at a restore, and its record and its unit name one folder", async () => {
    const w = await office();
    await w.app("hers-app", w.fine, w.carol);
    await w.remove(w.carol);
    const chosen = await call(
      w.srv,
      "PATCH",
      "/api/apps/hers-app",
      w.olga.auth,
      { cwd: w.hers },
    );
    expect(chosen.status).toBe(200);
    let failed = 0;
    spies.push(
      spyOn(w.apps, "regenerate").mockImplementation(() => {
        failed++;
        throw new Error("systemd does not answer");
      }),
    );
    const back = await call(
      w.srv,
      "POST",
      `/api/removed-members/${w.carol.id}/restore`,
      w.olga.auth,
      {},
    );
    expect(back.body).toMatchObject({ stayed: { appNames: ["hers-app"] } });
    expect(failed).toBeGreaterThan(0);
    const seen = w.appSeen("hers-app");
    expect(seen).toMatchObject({ owner: w.olga.id, runs: false });
    expect(seen.cwd).toBe(seen.unit!);
  }, 30_000);
});

describe("the resume of a conversation from a folder of another member's OS user", () => {
  // Two conversations: the first ran in Alice's folder, the agent works in a
  // fine one now.
  async function movedOut(w: Office, manager: Person) {
    const id = await w.spawn("Resumer", manager, w.hers);
    const first = await w.say(id, "FIRST");
    await w.am.newConversation(id);
    await w.setFolder(id, w.fine);
    await w.say(id, "SECOND");
    return { id, first };
  }
  const resume = async (w: Office, id: string, sessionId: string) => {
    const sessions = w.sessionsOf(id).length;
    const before = (await w.lines(id, REFUSED)).length;
    const refused = async () => (await w.lines(id, REFUSED)).length > before;
    const answer = await call(
      w.srv,
      "POST",
      `/api/agents/${id}/resume`,
      w.olga.auth,
      { sessionId },
    );
    expect(answer.status).toBe(204);
    await until(
      async () => (await refused()) || w.sessionsOf(id).length > sessions,
      "the resume was refused or ran",
    );
    return { cwd: w.agent(id).cwd, refused: await refused() };
  };

  it("is refused on the office's host, until a person chooses that folder", async () => {
    const w = await office();
    const { id, first } = await movedOut(w, w.carol);
    expect(await resume(w, id, first)).toEqual({ cwd: w.fine, refused: true });
    expect(w.am.getCurrentSessionId(id)).not.toBe(first);
    await w.am.newConversation(id);
    await w.setFolder(id, w.hers);
    expect(await resume(w, id, first)).toEqual({ cwd: w.hers, refused: false });
  }, 30_000);

  it("works for a member with their own OS user, who may share a folder with her", async () => {
    const w = await office();
    await w.isolateBob();
    const { id, first } = await movedOut(w, w.bob);
    expect(await resume(w, id, first)).toEqual({ cwd: w.hers, refused: false });
  }, 30_000);
});

describe("an old run of a schedule on the office's host", () => {
  it("follows the folder rule after a manager change", async () => {
    const w = await office();
    const runs = oldRuns(w);
    const id = await w.spawn("Maker", w.alice, w.fine);
    const jobs = {
      hers: w.schedule("Hers", w.alice, w.hers, { createdByAgentId: id }),
      locked: w.schedule("Locked", w.alice, w.locked, { createdByAgentId: id }),
      fine: w.schedule("Fine", w.alice, w.fine, { createdByAgentId: id }),
      stays: w.schedule("Stays", w.alice, w.hers),
    };
    const old = {
      hers: await runs.make(jobs.hers, w.alice),
      locked: await runs.make(jobs.locked, w.alice),
      fine: await runs.make(jobs.fine, w.alice),
      stays: await runs.make(jobs.stays, w.alice),
    };
    // Each schedule leaves the folder of its run.
    const next = newFolder();
    for (const job of Object.values(jobs))
      w.cm.updateCronjob(job.id, { cwd: next });
    expect((await w.setManager(id, w.carol)).status).toBe(200);
    for (const job of [jobs.hers, jobs.locked, jobs.fine])
      expect(w.jobSeen(job.id)).toEqual({
        owner: w.carol.id,
        cwd: next,
        enabled: true,
        changes: 0,
      });

    expect({
      hers: await runs.both(old.hers, w.carol),
      locked: await runs.both(old.locked, w.carol),
      fine: await runs.both(old.fine, w.carol),
      // Still hers, in the folder of her own former OS user.
      stays: await runs.both(old.stays, w.alice),
    }).toEqual({
      hers: refusedAll,
      locked: goesOnIn("locked"),
      fine: goesOnIn("fine"),
      stays: goesOnIn("hers"),
    });
    // A person chooses the folder for the schedule by hand.
    w.cm.updateCronjob(jobs.hers.id, { cwd: w.hers });
    expect(await runs.both(old.hers, w.carol)).toEqual(goesOnIn("hers"));
  }, 30_000);

  it("follows the folder rule after a delete of the schedule", async () => {
    const w = await office();
    const runs = oldRuns(w);
    const hers = w.schedule("Hers", w.alice, w.hers);
    const fine = w.schedule("Fine", w.alice, w.fine);
    const old = {
      hers: await runs.make(hers, w.alice),
      fine: await runs.make(fine, w.alice),
    };
    for (const job of [hers, fine])
      expect(w.cm.deleteCronjob(job.id)).toBe(true);
    // The turn runs for no member.
    expect({
      hers: await runs.both(old.hers, w.olga),
      fine: await runs.both(old.fine, w.olga),
    }).toEqual({ hers: refusedAll, fine: goesOnIn("fine") });
  }, 30_000);

  it("asks the folder rule before each step of a send and an edit", async () => {
    const w = await office();
    const runs = oldRuns(w);
    runs.capAsks();
    for (const [what, at, steps] of [
      ["send", "cap", ["cap"]],
      ["edit", "cap", ["cap"]],
      ["edit", "read", ["cap", "read in hers"]],
      ["edit", "fork", ["cap", "read in hers", "fork in hers"]],
    ] as const) {
      const job = w.schedule(`${what} ${at}`, w.alice, w.hers);
      const old = await runs.make(job, w.alice);
      w.cm.updateCronjob(job.id, { cwd: w.fine });
      runs.during(at, () => {
        w.cm.setCronjobOwner(job.id, w.carol.id, w.carol.name);
      });
      const seen = await runs[what](old, w.alice);
      expect([what, at, w.jobSeen(job.id), seen]).toEqual([
        what,
        at,
        { owner: w.carol.id, cwd: w.fine, enabled: true, changes: 0 },
        { ...refusedAll[what], steps: [...steps] },
      ]);
    }
  }, 30_000);
});
