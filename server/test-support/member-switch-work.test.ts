// The work of a member's agents while the member's own OS user is switched on
// or off (server/member-user-admin.ts; server/agent-host-work.ts;
// internal-docs/member-os-user-design.md 2.2 to 2.4), through the real verbs,
// server, routes, sockets and agent manager. The move of one agent is in
// agent-host-work-routes.test.ts.
//
// Stand-ins: the processes of the two hosts (host-work-stand-ins.ts), the
// engine (FakeBackend), the copy of the files, and the stop of the member's
// apps, which waits until the test lets it go on: what a test sees there is
// the state after the hold and before the host changes.
//
// The rule: from the start of the switch no work starts for an agent of the
// member, and what ran before has ENDED when the switch goes on. A switch
// that fails leaves the agents as they were.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markedEnv } from "../agent-host.ts";
import { PROCESS_MARKER_ENV } from "../process-guard.ts";
import {
  AgentMovingError,
  memberSwitchRunning,
  setHostWorkLimitsForTests,
} from "../agent-host-work.ts";
import { setMarkedProcessDepsForTests } from "../marked-process-end.ts";
import { setProcessSessionDepsForTests } from "../process-session-end.ts";
import {
  officeIsolationHost,
  setIsolationHost,
} from "../app-isolation-host.ts";
import { getBackend } from "../backends/index.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { appsLeave } from "../member-app-move.ts";
import {
  connectMemberHost,
  forgetMemberHost,
  hostForEnv,
} from "../member-hosts.ts";
import { forgetMemberOsUser, memberOsUserState } from "../member-os-users.ts";
import {
  handleMemberUserAdmin,
  setMemberUserAdminDeps,
  type MemberUserAdminDeps,
} from "../member-user-admin.ts";
import { switchAppIsolation } from "../office-apps.ts";
import { getUserById, getUserByName } from "../users.ts";
import type { AgentInfo, AppRecord, AskEntry } from "../../shared/types.ts";
import { anySandbox } from "./app-host-test-kit.ts";
import { FakeBackend, type FakeBackendConfig } from "./fake-backend.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
  type TestSocket,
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

// "off, files kept": disable with keepFiles, which moves no file and gives the
// apps up.
const SWITCHES = ["on", "off", "off, files kept"] as const;
type Switch = (typeof SWITCHES)[number];

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
// Lets every wait of a test go on, so no request outlives it.
const unblock: (() => void)[] = [];
// The verbs that run: they use the deps to their end.
const verbs = new Set<Promise<unknown>>();
const folders: string[] = [];

async function closeWorld(): Promise<void> {
  for (const go of unblock.splice(0)) go();
  await Promise.allSettled(verbs);
  await server?.stop();
  server = null;
  setMemberUserAdminDeps(null);
  iso?.dispose();
  iso = null;
}

afterEach(async () => {
  setHostWorkLimitsForTests(null);
  await closeWorld();
  setProcessSessionDepsForTests(null);
  setMarkedProcessDepsForTests(null);
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const newFolder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "switch-work-")));
  folders.push(dir);
  return dir;
};

interface WorldOptions {
  session?: FakeBackendConfig["session"];
  // How the terminals that start end.
  stubborn?: "until forced" | "always";
  // The member whose OS user is switched: Alice, a member, or the owner.
  switched?: "alice" | "owner";
  startServer?: NonNullable<
    Parameters<typeof startTestServer>[0]
  >["startServer"];
}

async function world(kind: Switch, o: WorldOptions = {}) {
  server = await startTestServer({
    ...(o.startServer ? { startServer: o.startServer } : {}),
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: {
        onSend: (_text, _attachments, session) =>
          session.completeTurn({ text: "ok" }),
        ...o.session,
      },
    }),
  });
  const srv = server;
  const am = srv.agentManager;
  const [room] = am.getRooms();
  const person = async (seeded: SeededIdentity) => ({
    id: getUserByName(seeded.username)!.id,
    username: seeded.username,
    auth: { rawSessionId: seeded.rawSessionId } satisfies Auth,
  });
  const owner = await person(await srv.seedOwner("SwitchOlga"));
  const inRoom = async (name: string) => {
    const one = await person(await srv.seedMember(name));
    const access = await call(
      srv,
      "PUT",
      `/api/users/${one.username}/access`,
      owner.auth,
      { allowedRooms: [room.id] },
    );
    expect(access.status).toBe(200);
    return one;
  };
  const alice = await inRoom("SwitchAlice");
  const switched = o.switched === "owner" ? owner : alice;
  iso = await isolateMember(switched.id);
  const { office, member } = iso;
  if (kind === "on") {
    // Their runner is up, and nothing is recorded yet.
    forgetMemberHost(switched.id);
    forgetMemberOsUser(switched.id);
  }
  const shells: Shell[] = [];
  const runs: Run[] = [];
  const programs = new Programs();
  programs.install();
  const list = { shells, runs, programs, stubborn: o.stubborn };
  equipHost(office.host, "office", list);
  equipHost(member.host, "member", list);

  const spawn = async (name: string, manager = switched) => {
    const made = (await am.spawn(
      name,
      newFolder(),
      "default",
      undefined,
      undefined,
      room.id,
      undefined,
      undefined,
      undefined,
      manager.username,
      "claude",
      undefined,
      manager.id,
    )) as AgentInfo | null;
    if (!made) throw new Error(`${name} did not spawn`);
    return made.id;
  };
  const id = await spawn("Hers");

  // The stop of the apps, right after the hold.
  let leaving = false;
  const left = Promise.withResolvers<void>();
  unblock.push(() => left.resolve());
  const uid = process.getuid!();
  const deps = (over: Partial<MemberUserAdminDeps> = {}) =>
    setMemberUserAdminDeps({
      support: { ok: true, shape: "installer" },
      officeUid: uid + 1,
      lookupUser: () => ({ uid, gid: 4242, groups: [4242] }),
      connect: connectMemberHost,
      connectWaitMs: 2_000,
      connectPollMs: 20,
      planMove: (userId) => ({ userId, trees: [], codex: [], claude: [] }),
      planMoveOut: (userId) => ({ userId, sources: [], personal: [] }),
      transferOut: async () => ({
        pins: [],
        left: [],
        undo: () => {},
        removeMemberCopy: async () => {},
        done: () => {},
      }),
      applyPins: () => {},
      appsLeave: async () => {
        leaving = true;
        await left.promise;
        return [];
      },
      appsArrive: () => {},
      appsGiveUp: async () => {
        leaving = true;
        await left.promise;
        return { left: [] };
      },
      ...over,
    });
  deps();
  const verb = async (name: string, body: Record<string, unknown>) => {
    const running = handleMemberUserAdmin(`/admin/member-user/${name}`, body);
    verbs.add(running);
    const res = await running.finally(() => verbs.delete(running));
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
    };
  };
  const goOn = (userId: string) =>
    verb("go-on", { member: userId, osUser: "isomux-test-member", uid });

  const [oldHost, newHost] =
    kind === "on"
      ? (["office", "member"] as const)
      : (["member", "office"] as const);
  const sessionsOf = (agentId: string) =>
    srv.fakeBackend.sessions.filter((s) => s.opts.agentId === agentId);
  const recordKind = () => memberOsUserState(switched.id).kind;
  const kindBefore = recordKind();
  const socket = await srv.connectWs(owner.auth.rawSessionId);
  return {
    srv,
    am,
    id,
    room,
    owner,
    alice,
    switched,
    inRoom,
    spawn,
    shells,
    runs,
    programs,
    deps,
    goOn,
    socket,
    oldHost,
    newHost,
    recordKind,
    kindBefore,
    leaving: () => leaving,
    appsLeft: () => left.resolve(),
    held: () => until(() => leaving, "the hold ended"),
    switchOver: () =>
      kind === "on"
        ? goOn(switched.id)
        : verb("disable", {
            member: switched.id,
            ...(kind === "off" ? {} : { keepFiles: true }),
          }),
    // What runs on the host that the agents leave.
    alive: () => [
      ...shells
        .filter((s) => s.alive && s.where === oldHost)
        .map(() => "shell"),
      ...runs.filter((r) => r.alive && r.where === oldHost).map(() => "run"),
      ...srv.fakeBackend.sessions
        .filter(
          (s) =>
            s.processRunning &&
            // A killed agent was theirs.
            (am.getAgent(s.opts.agentId)?.userId ?? switched.id) ===
              switched.id &&
            (hostForEnv(s.opts.env).member === undefined) ===
              (oldHost === "office"),
        )
        .map(() => "session"),
      ...programs.left(oldHost),
    ],
    sessionsOf,
    // Queued for the agent, and answered.
    say: async (text: string, agentId = id) => {
      am.enqueueMessage(agentId, {
        sender: { kind: "user", username: owner.username },
        text,
      });
      await until(
        () =>
          sessionsOf(agentId)
            .flatMap((s) => s.sent)
            .some((m) => m.text.includes(text)) &&
          am.getAgent(agentId)!.state === "waiting_for_response",
        `the agent answered ${text}`,
      );
    },
    ask: async (command: string) => {
      const opened = await call(
        srv,
        "POST",
        `/api/agents/${id}/asks`,
        { bearer: getAgentTokenRaw(id)! },
        { text: "Run it?", commands: [command], member: switched.username },
      );
      expect(opened.status).toBe(201);
      const askId = (opened.body as AskEntry).id;
      return () =>
        call(srv, "POST", `/api/asks/${askId}/run`, switched.auth, {
          command,
        });
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

const exits = (ws: TestSocket, agentId: string) =>
  (ws.messages as { type: string; agentId?: string }[]).filter(
    (m) => m.type === "terminal_exit" && m.agentId === agentId,
  ).length;

async function refusedTerminal(w: World, agentId: string): Promise<void> {
  for (const type of ["terminal_open", "terminal_restart"]) {
    const seen = exits(w.socket, agentId);
    w.socket.send({ type, agentId });
    await until(
      () => exits(w.socket, agentId) > seen,
      `the panel hears that ${type} started nothing`,
    );
  }
}

async function expectTerminalOn(
  w: World,
  where: "office" | "member",
  agentId = w.id,
): Promise<void> {
  const before = w.shells.length;
  w.socket.send({ type: "terminal_open", agentId });
  w.socket.send({ type: "terminal_input", agentId, data: "typed\r" });
  await until(
    () => w.shells[before]?.typed.length > 0,
    "a new terminal got the input",
  );
  expect([w.shells.length - before, w.shells[before].where]).toEqual([
    1,
    where,
  ]);
}

describe("while a member's own OS user is switched", () => {
  for (const kind of SWITCHES)
    it(`${kind}: nothing starts for their agents and nothing changes them; then work starts on the new host`, async () => {
      const w = await world(kind);
      const other = await w.inRoom("SwitchBob");
      const others = await w.spawn("Others", w.owner);
      const killed = await w.spawn("Killed");
      await w.say("BEFORE-THE-KILL", killed);
      const talk = w.am.getCurrentSessionId(killed)!;
      await w.am.kill(killed);
      const revive = () =>
        call(w.srv, "POST", `/api/agents/${killed}/revive`, w.owner.auth, {
          roomId: w.room.id,
          desk: 7,
        });
      await w.say("FIRST");
      const first = w.am.getCurrentSessionId(w.id)!;
      await w.am.newConversation(w.id);
      await w.say("SECOND");
      const tap = await w.ask("make check");
      const bearer = { bearer: getAgentTokenRaw(w.id)! };
      const app = (name: string) => ({
        name,
        command: "bun run serve.ts",
        cwd: w.am.getAgent(w.id)!.cwd,
        memoryMb: 256,
        cpus: 0.5,
      });
      const made = await call(
        w.srv,
        "POST",
        "/api/apps",
        bearer,
        app("her-app"),
      );
      expect(made.status).toBe(201);
      const { createdAt } = made.body as AppRecord;
      expect(
        (await call(w.srv, "POST", "/api/apps", w.owner.auth, app("his-app")))
          .status,
      ).toBe(201);
      const supervised = () =>
        w.srv.appSupervisor.calls.filter((c) => /-app$/.test(c));

      const over = w.switchOver();
      await w.held();
      expect(w.alive()).toEqual([]);
      const sessions = w.srv.fakeBackend.sessions.length;
      const calls = supervised();
      // An agent that becomes hers now.
      const joined = await w.spawn("Joined");
      for (const agentId of [w.id, joined]) await refusedTerminal(w, agentId);
      w.am.enqueueMessage(joined, {
        sender: { kind: "user", username: w.owner.username },
        text: "HELLO-JOINED",
      });
      const lines = w.am.getAgentLogs(w.id).length;
      expect(
        (
          await call(
            w.srv,
            "POST",
            `/api/agents/${w.id}/resume`,
            w.alice.auth,
            {
              sessionId: first,
            },
          )
        ).status,
      ).toBe(204);
      await until(
        () => w.am.getAgentLogs(w.id).length > lines,
        "the chat says that the conversation did not open",
      );
      expect(w.am.getAgent(w.id)!.state).not.toBe("error");
      const agent = `/api/agents/${w.id}`;
      const refused: [string, string, Auth, unknown?][] = [
        ["PATCH", agent, w.alice.auth, { cwd: newFolder() }],
        ["DELETE", agent, w.alice.auth],
        ["PUT", `${agent}/privileged`, w.owner.auth, { privileged: true }],
        ["PUT", `${agent}/manager`, w.owner.auth, { userId: other.id }],
        [
          "PUT",
          `/api/agents/${others}/manager`,
          w.owner.auth,
          { userId: w.alice.id },
        ],
        ["DELETE", `/api/users/${w.alice.username}`, w.owner.auth],
        ["POST", "/api/apps", bearer, app("late-app")],
        ["POST", "/api/apps", w.alice.auth, app("late-app")],
        ["PATCH", "/api/apps/her-app", w.alice.auth, { command: "sleep 1" }],
        ["POST", "/api/apps/her-app/start", w.alice.auth],
        ["POST", "/api/apps/her-app/restart", w.alice.auth],
        ["POST", "/api/apps/her-app/publish", w.owner.auth, { createdAt }],
        ["POST", "/api/apps/her-app/unpublish", w.owner.auth],
        [
          "PATCH",
          "/api/apps/his-app",
          w.owner.auth,
          { createdByAgentId: w.id },
        ],
      ];
      expect(answered(await tap())).toEqual(MOVING);
      for (const [method, path, auth, body] of refused)
        expect([
          method,
          path,
          ...answered(await call(w.srv, method, path, auth, body)),
        ]).toEqual([method, path, ...MOVING]);
      // Its conversation could not start now, and would be lost.
      expect((await revive()).status).toBeGreaterThanOrEqual(400);
      expect(w.am.getAgent(killed)).toBeUndefined();
      expect(supervised()).toEqual(calls);
      // Another member's agent works meanwhile.
      await w.say("HELLO-OTHERS", others);
      expect([w.shells.length, w.runs.length]).toEqual([0, 0]);
      expect(w.srv.fakeBackend.sessions.length).toBe(sessions + 1);
      expect(w.sessionsOf(joined)).toEqual([]);

      w.appsLeft();
      expect((await over).body).toMatchObject({ ok: true });
      expect([w.recordKind(), w.alive()]).toEqual([
        kind === "on" ? "isolated" : "none",
        [],
      ]);
      expect([
        w.am.getAgent(w.id)!.userId,
        w.am.getAgent(others)!.userId,
      ]).toEqual([w.alice.id, w.owner.id]);
      await expectTerminalOn(w, w.newHost);
      await until(
        () =>
          w
            .sessionsOf(joined)
            .flatMap((s) => s.sent)
            .some((m) => m.text.includes("HELLO-JOINED")),
        "the waiting message is delivered",
      );
      expect(
        w.sessionsOf(joined).map((s) => !!hostForEnv(s.opts.env).member),
      ).toEqual([w.newHost === "member"]);
      expect((await revive()).status).toBe(200);
      expect(w.am.getCurrentSessionId(killed)).toBe(talk);
      await w.say("AFTER-THE-REVIVE", killed);
      expect(w.am.getCurrentSessionId(killed)).toBe(talk);
      expect(
        (await call(w.srv, "POST", "/api/apps/her-app/unpublish", w.owner.auth))
          .status,
      ).toBe(200);
    }, 30_000);

  for (const kind of SWITCHES) {
    it(`${kind}: goes on only when the terminal, the Run and the engine of their agents have ended`, async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 200, runnerGraceMs: 20 });
      const w = await world(kind, {
        stubborn: "until forced",
        session: { processOutlivesStream: true },
      });
      await w.say("HELLO");
      const [engine] = w.sessionsOf(w.id);
      w.socket.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 1, "the terminal started");
      expect((await (await w.ask("sleep 600"))()).status).toBe(202);
      expect(w.alive().sort()).toEqual(["run", "session", "shell"]);

      const over = w.switchOver();
      await until(
        () => w.alive().length === 1,
        "the terminal and the Run ended",
      );
      await Bun.sleep(50);
      // The engine runs still: nothing changed yet.
      expect([w.alive(), w.leaving(), w.recordKind()]).toEqual([
        ["session"],
        false,
        w.kindBefore,
      ]);
      w.socket.send({ type: "terminal_input", agentId: w.id, data: "late\r" });
      engine.endProcess();
      w.appsLeft();
      expect((await over).body).toMatchObject({ ok: true });
      expect([w.alive(), w.shells[0].typed]).toEqual([[], []]);
      await expectTerminalOn(w, w.newHost);
    }, 30_000);

    it(`${kind}: fails when something does not end, also of a killed agent, and their agents work as before`, async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20, failAfterMs: 150 });
      for (const whose of ["live", "killed"]) {
        const w = await world(kind, { stubborn: "always" });
        const stuck = whose === "live" ? w.id : await w.spawn("Killed");
        w.socket.send({ type: "terminal_open", agentId: stuck });
        await until(() => w.shells.length === 1, "the terminal started");
        if (whose === "killed") await w.am.kill(stuck);
        const { body } = await w.switchOver();
        expect([whose, body.ok, w.leaving(), w.recordKind()]).toEqual([
          whose,
          false,
          false,
          w.kindBefore,
        ]);
        expect(String(body.reason)).toContain("the terminal");
        await expectTerminalOn(w, w.oldHost);
        await w.say("STILL-HERE");
        await closeWorld();
      }
    }, 30_000);
  }

  // A program that ignores a hang-up, left by a closed terminal.
  const withLeft = async (kind: Switch) => {
    const w = await world(kind);
    w.socket.send({ type: "terminal_open", agentId: w.id });
    await until(() => w.shells.length === 1, "the terminal started");
    w.programs.leave(w.shells[0].leader, "nohup-job");
    w.socket.send({ type: "terminal_close", agentId: w.id });
    await until(() => !w.shells[0].alive, "the terminal ended");
    expect(w.alive()).toEqual(["nohup-job"]);
    return w;
  };

  for (const kind of SWITCHES)
    it(`${kind}: ends what a closed terminal of their agents left`, async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20 });
      const w = await withLeft(kind);
      w.appsLeft();
      expect((await w.switchOver()).body).toMatchObject({ ok: true });
      expect(w.alive()).toEqual([]);
    }, 30_000);

  for (const kind of SWITCHES)
    it(`${kind}: ends what the finished commands of their agents left, also of one that sleeps`, async () => {
      const w = await world(kind);
      const sleeper = await w.spawn("Sleeper");
      const others = await w.spawn("Others", w.owner);
      // The enabling condition: nothing runs for the one that sleeps.
      expect(w.alive()).toEqual([]);
      for (const [name, agentId] of [
        ["her-job", w.id],
        ["sleepers-job", sleeper],
        ["others-job", others],
      ])
        w.programs.leaveMarked(w.oldHost, name, agentId, "TERM");
      w.appsLeft();
      expect((await w.switchOver()).body).toMatchObject({ ok: true });
      expect(w.alive()).toEqual(["others-job"]);
    }, 30_000);

  it("off: ends what a killed agent left when the step at the kill failed", async () => {
    setHostWorkLimitsForTests({ forceAfterMs: 20 });
    const w = await world("off");
    const killed = await w.spawn("Killed");
    w.programs.leaveMarked("member", "nohup-job", killed);
    let asked = 0;
    w.programs.runner = () => {
      asked++;
      return "fails";
    };
    await w.am.kill(killed);
    await until(() => asked > 0, "the kill asked the runner");
    expect(w.alive()).toEqual(["nohup-job"]);
    w.programs.runner = () => "answers";
    w.appsLeft();
    expect((await w.switchOver()).body).toMatchObject({ ok: true });
    expect(w.alive()).toEqual([]);
  }, 30_000);

  // The owner gives up the files because the runner cannot run. A runner that
  // starts again is no lost one: a program of the member can end it.
  for (const [runner, lostCalls, ok] of [
    ["is gone", Infinity, true],
    ["comes back", 1, true],
    ["fails", 0, false],
  ] as const)
    it(`off, files kept: ${ok ? "goes on" : "stops"} with a left program when the member's runner ${runner}`, async () => {
      setHostWorkLimitsForTests({
        forceAfterMs: 20,
        // Longer than the ends that give up on a runner that is gone.
        failAfterMs: ok ? 10_000 : 2_500,
      });
      const w = await withLeft("off, files kept");
      let calls = 0;
      w.programs.runner = () =>
        runner === "fails"
          ? "fails"
          : ++calls <= lostCalls
            ? "lost"
            : "answers";
      w.appsLeft();
      const { body } = await w.switchOver();
      expect(body.ok).toBe(ok);
      if (!ok) expect(String(body.reason)).toContain("nohup-job");
      expect(w.alive()).toEqual(runner === "comes back" ? [] : ["nohup-job"]);
      expect(w.recordKind()).toBe(ok ? "none" : w.kindBefore);
    }, 30_000);

  for (const [kind, step] of [
    ["on", "connect"],
    ["off", "appsArrive"],
  ] as const)
    it(`${kind}: a throw at ${step} leaves none of their agents held`, async () => {
      const w = await world(kind);
      w.deps({
        appsLeave: async () => [],
        [step]: () => {
          throw new Error(`${step} threw`);
        },
      });
      await expect(w.switchOver()).rejects.toThrow(`${step} threw`);
      expect(memberSwitchRunning(w.alice.id)).toBe(false);
      // The switch on can run again; the switch off was done.
      if (kind === "on") {
        w.deps({ appsLeave: async () => [] });
        expect((await w.switchOver()).body).toMatchObject({ ok: true });
      }
      await expectTerminalOn(w, w.newHost);
      await w.say("AFTER");
    }, 30_000);
});

// What starts an engine for a member and names no agent (task 9666533c): a
// model list, onboarding's test prompt, a personal sign-in. Each is a stand-in
// process: asked to end by the call's signal or the client's close, and gone
// when the test says so.
interface MemberCall {
  what: "list" | "prompt" | "sign-in";
  where: "office" | "member";
  asked: boolean;
  gone: boolean;
  end(): void;
}

async function memberCalls(kind: Switch) {
  const calls: MemberCall[] = [];
  const start = (what: MemberCall["what"], env: object | undefined) => {
    const over = Promise.withResolvers<void>();
    const one: MemberCall = {
      what,
      where: hostForEnv(env).member === undefined ? "office" : "member",
      asked: false,
      gone: false,
      end: () => {
        one.gone = true;
        over.resolve();
      },
    };
    calls.push(one);
    unblock.push(one.end);
    return { one, over: over.promise };
  };
  const engineCall = (
    what: MemberCall["what"],
    opts: { env?: object; signal?: AbortSignal },
  ) => {
    const { one, over } = start(what, opts.env);
    opts.signal?.addEventListener("abort", () => (one.asked = true));
    return over.then(() => opts.signal?.throwIfAborted());
  };
  // The dir of a personal scope names the member.
  const personal = (env: Record<string, string | undefined> | undefined) =>
    /provider-homes/.test(env?.CODEX_HOME ?? "");
  const w = await world(kind, {
    startServer: {
      createCodexAccountClient: (env) => {
        const wait = Promise.withResolvers<never>();
        wait.promise.catch(() => {});
        const process = Promise.withResolvers<void>();
        let one: MemberCall | null = null;
        return {
          // A check ends at its close; a sign-in, when the test says so.
          start: async () => {},
          read: async () => ({ connected: false }),
          login: async () => {
            const started = start("sign-in", env);
            one = started.one;
            void started.over.then(process.resolve);
            return { loginId: "login", authUrl: "https://auth.example.test/" };
          },
          waitForCompletion: () => wait.promise,
          cancel: async () => {},
          logout: async () => {
            if (personal(env)) start("sign-in", env);
          },
          close: async () => {
            wait.reject(new Error("closed"));
            if (one) one.asked = true;
            else process.resolve();
          },
          processEnded: () => process.promise,
        } as never;
      },
    },
  });
  // The models route lists with the engine itself, not the office's fake.
  const listing = spyOn(getBackend("claude"), "listModels").mockImplementation(
    async (opts) => {
      await engineCall("list", opts);
      return [
        { id: "fake", label: "Fake", supportedEfforts: [], isDefault: true },
      ];
    },
  );
  unblock.push(() => listing.mockRestore());
  w.srv.fakeBackend.oneShotPrompt = async (_prompt, opts) => {
    await engineCall("prompt", opts);
    return "fine";
  };
  const cwd = w.am.getAgent(w.id)!.cwd;
  const login = (what: "login" | "disconnect") =>
    call(
      w.srv,
      "POST",
      `/api/me/provider-accounts/codex/${what}`,
      w.alice.auth,
      { scope: "personal", ...(what === "login" ? { method: "browser" } : {}) },
    );
  const list = () =>
    call(w.srv, "POST", "/api/backends/claude/models", w.alice.auth, { cwd });
  const prompt = () =>
    w.am.oneShotForUser(w.alice.id, "claude", "fake", "Say hello").then(
      (text) => text,
      (error: unknown) => error,
    );
  const startAll = async () => {
    const from = calls.length;
    const listed = list();
    const prompted = prompt();
    const signedIn = await login("login");
    expect([signedIn.status, signedIn.body]).toMatchObject([200, {}]);
    await until(() => calls.length === from + 3, "the three calls run");
    return { mine: calls.slice(from), listed, prompted };
  };
  return { w, calls, login, list, prompt, startAll };
}

describe("a member's calls that name no agent, while their OS user is switched", () => {
  for (const kind of SWITCHES) {
    // MUTANTS: holdMember without memberHostWork.endAll; an endAll awaited
    // before the queues are held (dies on the queued message); run() without
    // assertMayStart; openClient without its check or its track.
    it(`${kind}: have ended before the switch goes on, none starts in it, and then they run on the new host`, async () => {
      const { w, calls, login, list, prompt, startAll } =
        await memberCalls(kind);
      const { mine, listed, prompted } = await startAll();
      expect(mine.map((c) => [c.what, c.where]).sort()).toEqual([
        ["list", w.oldHost],
        ["prompt", w.oldHost],
        ["sign-in", w.oldHost],
      ]);

      const over = w.switchOver();
      await until(() => mine.every((c) => c.asked), "each is asked to end");
      // The switch waits for the last process, not for the ask.
      w.am.enqueueMessage(w.id, {
        sender: { kind: "user", username: w.owner.username },
        text: "WHILE-IT-WAITS",
      });
      for (const one of mine) {
        await Bun.sleep(40);
        expect([w.leaving(), w.recordKind(), one.gone]).toEqual([
          false,
          w.kindBefore,
          false,
        ]);
        one.end();
      }
      await w.held();
      expect(await prompted).toBeInstanceOf(AgentMovingError);
      expect((await listed).body).toMatchObject({ models: [] });
      expect((await listed).body).toHaveProperty("error");

      const seen = calls.length;
      // One reason for the list that the switch cut and for one in it.
      expect((await list()).body).toEqual((await listed).body);
      expect(await prompt()).toBeInstanceOf(AgentMovingError);
      for (const what of ["login", "disconnect"] as const)
        expect([what, ...answered(await login(what))]).toEqual([
          what,
          ...MOVING,
        ]);
      expect(calls.length).toBe(seen);
      expect(w.sessionsOf(w.id).flatMap((s) => s.sent)).toEqual([]);
      w.appsLeft();
      expect((await over).body).toMatchObject({ ok: true });
      await until(
        () => w.sessionsOf(w.id).some((s) => s.sent.length > 0),
        "the queued message is delivered",
      );
      expect(
        w
          .sessionsOf(w.id)
          .filter((s) => s.sent.length > 0)
          .map((s) => hostForEnv(s.opts.env).member !== undefined),
      ).toEqual([w.newHost === "member"]);
      const after = await startAll();
      expect(after.mine.map((c) => c.where)).toEqual(
        after.mine.map(() => w.newHost),
      );
      for (const one of after.mine) one.end();
      expect(await after.prompted).toBe("fine");
      expect((await after.listed).body).toMatchObject({
        models: [{ id: "fake" }],
      });
    }, 30_000);
  }

  for (const kind of ["on", "off"] as const)
    it(`${kind}: one that does not end fails the switch, and then they run as before`, async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20, failAfterMs: 200 });
      const { w, calls, startAll } = await memberCalls(kind);
      const { mine } = await startAll();
      const signIn = mine.find((c) => c.what === "sign-in")!;
      for (const one of mine) if (one !== signIn) one.end();
      const { body } = await w.switchOver();
      expect([body.ok, w.leaving(), w.recordKind()]).toEqual([
        false,
        false,
        w.kindBefore,
      ]);
      expect(String(body.reason)).toContain("a sign-in");
      signIn.end();
      await until(
        () => !memberSwitchRunning(w.alice.id),
        "the member is released",
      );
      const after = await startAll();
      expect(after.mine.map((c) => c.where)).toEqual(
        after.mine.map(() => w.oldHost),
      );
      expect(calls.length).toBe(6);
    }, 30_000);
});

it("a switch stops at an app that moves into its sandbox, and starts nothing", async () => {
  const w = await world("on");
  const made = await call(
    w.srv,
    "POST",
    "/api/apps",
    { bearer: getAgentTokenRaw(w.id)! },
    {
      name: "busy-app",
      command: "bun run serve.ts",
      cwd: w.am.getAgent(w.id)!.cwd,
      memoryMb: 256,
      cpus: 0.5,
    },
  );
  expect(made.status).toBe(201);
  const probe = Promise.withResolvers<string | null>();
  unblock.push(() => probe.resolve("the test ended"));
  const isolation = officeIsolationHost();
  anySandbox(w.srv);
  setIsolationHost({ ...officeIsolationHost()!, probe: () => probe.promise });
  try {
    // All but the reads.
    const calls = () =>
      w.srv.appSupervisor.calls.filter((c) => /^(?!states:).*-app$/.test(c));
    const before = calls();
    // What publish does first.
    const sandboxed = switchAppIsolation("busy-app", true);
    w.deps({ appsLeave });
    const { body } = await w.switchOver();
    expect([body.ok, w.recordKind()]).toEqual([false, "none"]);
    expect(String(body.reason)).toContain("busy-app");
    expect(calls()).toEqual(before);
    probe.resolve("no sandbox here");
    expect((await sandboxed).ok).toBe(false);
    await expectTerminalOn(w, "office");
  } finally {
    if (isolation) setIsolationHost(isolation);
  }
}, 30_000);

it("a killed agent's Run ends with all of its processes", async () => {
  setHostWorkLimitsForTests({ forceAfterMs: 20 });
  const w = await world("on");
  expect((await (await w.ask("sleep 600"))()).status).toBe(202);
  expect(w.alive()).toEqual(["run"]);
  expect(
    (await call(w.srv, "DELETE", `/api/agents/${w.id}`, w.alice.auth)).status,
  ).toBe(204);
  await until(() => w.alive().length === 0, "the Run ended");
}, 30_000);

// The oldest owner gets a removed member's agents.
describe("the removal of a member", () => {
  it("is refused while the OS user of the owner who gets their agents is switched", async () => {
    const w = await world("on", { switched: "owner" });
    const bobs = await w.spawn("Bobs", w.alice);
    const remove = () =>
      call(w.srv, "DELETE", `/api/users/${w.alice.username}`, w.owner.auth);
    const over = w.switchOver();
    await w.held();
    expect(answered(await remove())).toEqual(MOVING);
    expect(w.am.getAgent(bobs)!.userId).toBe(w.alice.id);
    w.appsLeft();
    expect((await over).body).toMatchObject({ ok: true });
  }, 30_000);

  it("lets no switch of either one start until it ended", async () => {
    const w = await world("on", { session: { hangOnClose: true } });
    w.am._testSetConsumerDrainTimeout(20_000);
    await w.say("HELLO");
    const removed = call(
      w.srv,
      "DELETE",
      `/api/users/${w.alice.username}`,
      w.owner.auth,
    );
    const [engine] = w.sessionsOf(w.id);
    // The enabling condition: the removal waits for the agent's engine.
    await until(() => engine.closed, "the removal closed the engine");
    for (const { id } of [w.alice, w.owner]) {
      const { status, body } = await w.goOn(id);
      expect([status, body.error]).toEqual(MOVING);
    }
    // Every session of the agent hangs at its close.
    const end = setInterval(() => {
      for (const s of w.sessionsOf(w.id)) if (s.closed) s.endStream();
    }, 5);
    unblock.push(() => clearInterval(end));
    expect((await removed).status).toBe(204);
    expect([getUserById(w.alice.id), w.am.getAgent(w.id)!.userId]).toEqual([
      undefined,
      w.owner.id,
    ]);
    unblock.push(() => {
      forgetMemberHost(w.owner.id);
      forgetMemberOsUser(w.owner.id);
    });
    const freed = w.goOn(w.owner.id);
    w.appsLeft();
    expect((await freed).body).toMatchObject({ ok: true });
  }, 30_000);

  it("stops when an agent cannot pass, and leaves the member with it", async () => {
    // The owner has their own OS user, and its runner is not connected.
    const w = await world("off", { switched: "owner" });
    const hers = await w.spawn("Hers2", w.alice);
    forgetMemberHost(w.owner.id);
    expect(
      answered(
        await call(
          w.srv,
          "DELETE",
          `/api/users/${w.alice.username}`,
          w.owner.auth,
        ),
      ),
    ).toEqual([409, "member_os_user"]);
    expect([getUserById(w.alice.id)?.id, w.am.getAgent(hers)!.userId]).toEqual([
      w.alice.id,
      w.alice.id,
    ]);
  }, 30_000);
});

// Both managers' agents run on the office's host, so no file moves.
describe("a manager change on one host", () => {
  // MUTANTS: a claim of one manager only (dies on the other one's go-on); a
  // release before the made records pass (dies on the same, or on the owner).
  it("lets no switch of either manager start until what the agent made has passed too", async () => {
    const w = await world("on", { session: { hangOnClose: true } });
    w.am._testSetConsumerDrainTimeout(20_000);
    // A switch that does start fails soon, at its hold or right after it.
    setHostWorkLimitsForTests({ forceAfterMs: 20, failAfterMs: 300 });
    w.deps({
      appsLeave: async () => {
        throw new Error("stand-in: the switch started");
      },
    });
    const bob = await w.inRoom("SwitchBob");
    const job = w.srv.cronjobManager.addCronjob({
      name: "Made",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      cwd: newFolder(),
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      username: w.alice.username,
      userId: w.alice.id,
      createdByAgentId: w.id,
    });
    const madeOf = () =>
      w.srv.cronjobManager.listCronjobs().find((one) => one.id === job.id)!
        .userId;
    await w.say("HELLO");
    const [engine] = w.sessionsOf(w.id);
    const changed = call(
      w.srv,
      "PUT",
      `/api/agents/${w.id}/manager`,
      w.owner.auth,
      { userId: bob.id },
    );
    // The enabling condition: the agent is Bob's, its schedule is not, and
    // the change waits for the engine.
    await until(() => engine.closed, "the change closed the engine");
    expect([w.am.getAgent(w.id)!.userId, madeOf()]).toEqual([
      bob.id,
      w.alice.id,
    ]);
    for (const { id } of [w.alice, bob]) {
      const { status, body } = await w.goOn(id);
      expect([status, body.error]).toEqual(MOVING);
    }
    // Every session of the agent hangs at its close.
    const end = setInterval(() => {
      for (const s of w.sessionsOf(w.id)) if (s.closed) s.endStream();
    }, 5);
    unblock.push(() => clearInterval(end));
    expect((await changed).status).toBe(200);
    expect(madeOf()).toBe(bob.id);
    w.deps();
    const freed = w.goOn(w.alice.id);
    w.appsLeft();
    expect((await freed).body).toMatchObject({ ok: true });
  }, 30_000);

  // MUTANT: a release only after a change that worked (dies on the go-on).
  it("that fails lets a switch start again", async () => {
    const w = await world("on");
    const bob = await w.inRoom("SwitchBob");
    const write = spyOn(w.am, "setManager").mockImplementation(async () => {
      throw new Error("stand-in: the write failed");
    });
    try {
      const { status } = await call(
        w.srv,
        "PUT",
        `/api/agents/${w.id}/manager`,
        w.owner.auth,
        { userId: bob.id },
      );
      expect([status, write.mock.calls.length]).toEqual([500, 1]);
    } finally {
      write.mockRestore();
    }
    expect(w.am.getAgent(w.id)!.userId).toBe(w.alice.id);
    const freed = w.goOn(w.alice.id);
    w.appsLeft();
    expect((await freed).body).toMatchObject({ ok: true });
  }, 30_000);
});

// Task 3bb87129. The member connects while their files move, when the
// listeners of the member connects hear nothing, and no connect follows.
describe("a member whose own OS user was switched on", () => {
  it("gets the chat line of a stop that their runner reports, once, with no restart of the office", async () => {
    const w = await world("on");
    const lines = () =>
      w.am.getAgentLogs(w.id).filter((e) => e.kind === "error").length;
    expect(lines()).toBe(0);
    const switched = w.switchOver();
    w.appsLeft();
    expect((await switched).body).toMatchObject({ ok: true, ready: true });
    expect(w.recordKind()).toBe("isolated");
    const noEnv: Record<string, string | undefined> = {};
    iso!.member.tellStop({
      stopId: "stop-1",
      marker: markedEnv(noEnv, w.id)[PROCESS_MARKER_ENV]!,
      processes: 1_234,
      threads: 5_678,
      reason: "processes",
      scope: "command",
    });
    expect(lines()).toBe(1);
  }, 30_000);
});
