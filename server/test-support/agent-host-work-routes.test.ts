// An agent's work on its host while it moves to a manager whose agents run
// as another OS user (server/agent-host-work.ts, agent-host-move.ts;
// internal-docs/member-os-user-design.md 2.4), through the real server: its
// routes, sockets, agent manager and move. Alice has her own OS user
// (member-host-fixture.ts); the owner's agents run on the office's host. Each
// case runs in both directions unless it says why not.
//
// Stand-ins: the processes of the two hosts (Shell and Run below: the test
// says when each ends), the engine (FakeBackend) and the copy of the files,
// which waits until the test lets it finish or fail.
//
// The rule: from the start of the move no work starts for the agent, and
// what ran before has ENDED when the copy starts. A move that fails gives the
// old manager the agent as it was.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localAgentFs, type AgentHost } from "../agent-host.ts";
import {
  agentHostMoving,
  setAgentHostMoveDeps,
  type AgentHostMoveDeps,
} from "../agent-host-move.ts";
import { setHostWorkLimitsForTests } from "../agent-host-work.ts";
import { setMarkedProcessDepsForTests } from "../marked-process-end.ts";
import { setProcessSessionDepsForTests } from "../process-session-end.ts";
import { msg } from "../../shared/i18n/log-message.ts";
import type { OneShotOptions } from "../backends/types.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { hostForEnv } from "../member-hosts.ts";
import type { MemberMovePlan, StagedMove } from "../member-move.ts";
import type { MoveOutResult } from "../member-move-out.ts";
import { loadSessionSummaryState } from "../persistence.ts";
import { getUserByName } from "../users.ts";
import type { AgentInfo, AppRecord, AskEntry } from "../../shared/types.ts";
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
  type Res,
  type Run,
  type Shell,
  type Where,
} from "./host-work-stand-ins.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const DIRECTIONS = ["to a member", "back to the office"] as const;
type Direction = (typeof DIRECTIONS)[number];

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
// Lets a copy and each held file call go on, so no request outlives a test.
const unblock: (() => void)[] = [];
const folders: string[] = [];

async function closeWorld(): Promise<void> {
  for (const go of unblock.splice(0)) go();
  await server?.stop();
  server = null;
  iso?.dispose();
  iso = null;
}

afterEach(async () => {
  await closeWorld();
  setAgentHostMoveDeps(null);
  setHostWorkLimitsForTests(null);
  setProcessSessionDepsForTests(null);
  setMarkedProcessDepsForTests(null);
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const isTopicCall = (prompt: string) => prompt.includes("topic label");

interface WorldOptions {
  backend?: FakeBackendConfig;
  // How the terminals that start end.
  stubborn?: "until forced" | "always";
  reportsLate?: boolean;
}

async function world(direction: Direction, o: WorldOptions = {}) {
  const onSend: NonNullable<FakeBackendConfig["session"]>["onSend"] = (
    _text,
    _attachments,
    session,
  ) => session.completeTurn({ text: "ok" });
  server = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      ...o.backend,
      session: { onSend, ...o.backend?.session },
    }),
  });
  const srv = server;
  const am = srv.agentManager;
  const [room] = am.getRooms();
  const person = (seeded: SeededIdentity) => ({
    id: getUserByName(seeded.username)!.id,
    username: seeded.username,
    auth: { rawSessionId: seeded.rawSessionId } satisfies Auth,
  });
  const owner = person(await srv.seedOwner("WorkOlga"));
  const alice = person(await srv.seedMember("WorkAlice"));
  const access = await call(
    srv,
    "PUT",
    `/api/users/${alice.username}/access`,
    owner.auth,
    { allowedRooms: [room.id] },
  );
  expect(access.status).toBe(200);
  iso = await isolateMember(alice.id);
  const member = iso;

  // The processes of the terminals and Runs, on the two hosts.
  const shells: Shell[] = [];
  const runs: Run[] = [];
  const programs = new Programs();
  programs.install();
  const { stubborn, reportsLate } = o;
  const equip = (host: AgentHost, where: Where) =>
    equipHost(host, where, { shells, runs, programs, stubborn, reportsLate });
  equip(member.office.host, "office");
  equip(member.member.host, "member");

  const back = direction === "back to the office";
  const [from, to] = back ? [alice, owner] : [owner, alice];
  const [oldHost, newHost]: Where[] = back
    ? ["member", "office"]
    : ["office", "member"];
  const newFolder = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "host-work-")));
    folders.push(dir);
    return dir;
  };
  const folder = newFolder();
  const info = (await am.spawn(
    "Mover",
    folder,
    "default",
    undefined,
    undefined,
    room.id,
    undefined,
    undefined,
    undefined,
    from.username,
    "claude",
    undefined,
    from.id,
  )) as AgentInfo | null;
  if (!info) throw new Error("the agent did not spawn");
  const id = info.id;

  // The copy of the files.
  let copying = false;
  const copied = Promise.withResolvers<void>();
  copied.promise.catch(() => {});
  unblock.push(() => copied.resolve());
  const copy = async () => {
    copying = true;
    await copied.promise;
  };
  const deps = (over: Partial<AgentHostMoveDeps> = {}) =>
    setAgentHostMoveDeps({
      cwdProblem: async () => null,
      officeFolder: () => "fits",
      planIn: () => ({}) as MemberMovePlan,
      planOut: () => ({}) as never,
      stageIn: async () => {
        await copy();
        return {
          pins: [],
          left: [],
          undo: async () => {},
          done: async () => {},
          deleteOfficeCopies: () => {},
        } satisfies StagedMove;
      },
      transferOut: async () => {
        await copy();
        return {
          pins: [],
          left: [],
          undo: () => {},
          done: () => {},
          removeMemberCopy: async () => {},
        } as unknown as MoveOutResult;
      },
      applyPins: () => {},
      appsLeave: async (_userId, names) =>
        names.map((name) => ({ name, running: true })),
      appsArrive: () => {},
      removeShareFiles: () => {},
      ...over,
    });
  deps();

  // What of the agent runs on a host.
  const aliveOn = (where: Where) => [
    ...shells.filter((s) => s.alive && s.where === where).map(() => "shell"),
    ...runs.filter((r) => r.alive && r.where === where).map(() => "run"),
    ...srv.fakeBackend.sessions
      .filter(
        (s) =>
          s.opts.agentId === id &&
          s.processRunning &&
          (hostForEnv(s.opts.env).member === undefined) ===
            (where === "office"),
      )
      .map(() => "session"),
    ...programs.left(where),
  ];
  return {
    srv,
    am,
    id,
    folder,
    newFolder,
    owner,
    from,
    to,
    oldHost,
    newHost,
    member,
    shells,
    runs,
    programs,
    deps,
    agent: () => am.getAgent(id)!,
    copying: () => copying,
    copyStarts: () => until(() => copying, "the copy starts"),
    copyEnds: () => copied.resolve(),
    copyFails: () => copied.reject(new Error("the files did not copy")),
    // On the host the agent leaves.
    alive: () => aliveOn(oldHost),
    move: () =>
      call(srv, "PUT", `/api/agents/${id}/manager`, owner.auth, {
        userId: to.id,
      }),
    say: async (text: string) => {
      const sent = srv.fakeBackend.sessions
        .filter((s) => s.opts.agentId === id)
        .flatMap((s) => s.sent).length;
      am.enqueueMessage(id, {
        sender: { kind: "user", username: owner.username },
        text,
      });
      await until(
        () =>
          srv.fakeBackend.sessions
            .filter((s) => s.opts.agentId === id)
            .flatMap((s) => s.sent)
            .slice(sent)
            .some((m) => m.text.includes(text)) &&
          am.getAgent(id)!.state === "waiting_for_response",
        `the agent answered ${text}`,
      );
    },
    ask: async (command: string) => {
      const opened = await call(
        srv,
        "POST",
        `/api/agents/${id}/asks`,
        { bearer: getAgentTokenRaw(id)! },
        { text: "Run it?", commands: [command], member: from.username },
      );
      expect(opened.status).toBe(201);
      const askId = (opened.body as AskEntry).id;
      return {
        tap: () =>
          call(srv, "POST", `/api/asks/${askId}/run`, from.auth, { command }),
        entry: async () =>
          (
            (await call(srv, "GET", "/api/asks", from.auth)).body as AskEntry[]
          ).find((entry) => entry.id === askId),
      };
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

// The answer of a move that must stop before the copy, which would wait.
const stopped = (w: World): Promise<Res> =>
  Promise.race([
    w.move(),
    w.copyStarts().then(() => {
      throw new Error("the copy started");
    }),
  ]);

const typesOf = (ws: TestSocket, id: string, from = 0) =>
  (
    ws.messages as {
      type: string;
      agentId?: string;
      data?: string;
      reason?: unknown;
      // The output so far, for a socket that opens the terminal.
      replay?: boolean;
    }[]
  )
    .slice(from)
    .filter((m) => m.agentId === id && m.type.startsWith("terminal_"));
// The live output: it goes to every socket that sees the agent.
const outputOf = (ws: TestSocket, id: string) =>
  typesOf(ws, id)
    .filter((m) => m.type === "terminal_output" && !m.replay)
    .map((m) => m.data)
    .join("");

for (const direction of DIRECTIONS)
  describe(`an agent that moves ${direction}`, () => {
    it("starts nothing while the files are copied; then its terminal is a new one, on the new host", async () => {
      const w = await world(direction);
      await w.say("FIRST");
      const first = w.am.getCurrentSessionId(w.id)!;
      await w.am.newConversation(w.id);
      await w.say("SECOND");
      const ask = await w.ask("make check");
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      const moved = w.move();
      await w.copyStarts();
      expect(w.alive()).toEqual([]);
      const sessions = w.srv.fakeBackend.sessions.length;
      const oneShots = w.srv.fakeBackend.oneShotCount;
      // The enabling condition: this agent's topics are asked for.
      expect(oneShots).toBeGreaterThan(0);

      for (const type of ["terminal_open", "terminal_restart"]) {
        const seen = old.messages.length;
        old.send({ type, agentId: w.id });
        await until(
          () =>
            typesOf(old, w.id, seen).some((m) => m.type === "terminal_exit"),
          `the panel hears that ${type} started nothing`,
        );
        expect(
          typesOf(old, w.id, seen).find((m) => m.type === "terminal_exit"),
        ).toMatchObject({ reason: msg("systemEntries.hostMove.moving") });
      }
      expect(answered(await ask.tap())).toEqual(MOVING);
      const lines = w.am.getAgentLogs(w.id).length;
      expect(
        (
          await call(w.srv, "POST", `/api/agents/${w.id}/resume`, w.from.auth, {
            sessionId: first,
          })
        ).status,
      ).toBe(204);
      await until(
        () => w.am.getAgentLogs(w.id).length > lines,
        "the chat says that the conversation did not open",
      );
      expect(w.agent().state).not.toBe("error");
      await call(w.srv, "DELETE", `/api/agents/${w.id}/topic`, w.from.auth);
      // Long enough for a start that was not refused.
      await Bun.sleep(50);
      expect([w.shells.length, w.runs.length]).toEqual([0, 0]);
      expect(w.srv.fakeBackend.sessions.length).toBe(sessions);
      expect(w.srv.fakeBackend.oneShotCount).toBe(oneShots);
      expect(w.agent().topicState).not.toBe("failed");
      expect(w.agent().userId).toBe(w.from.id);

      w.copyEnds();
      expect((await moved).status).toBe(200);
      expect([w.agent().userId, w.alive()]).toEqual([w.to.id, []]);
      const next = await w.srv.connectWs(w.to.auth.rawSessionId);
      next.send({ type: "terminal_open", agentId: w.id });
      next.send({ type: "terminal_input", agentId: w.id, data: "typed\r" });
      await until(
        () => w.shells.some((s) => s.typed.length > 0),
        "the new manager's input arrived",
      );
      expect(w.shells.map((s) => [s.where, s.typed])).toEqual([
        [w.newHost, ["typed\r"]],
      ]);
    }, 30_000);

    it("ends a joined terminal: the panel hears it, late output and input go nowhere, and the copy waits for the end", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20 });
      const w = await world(direction, { stubborn: "always" });
      // The owner sees the agent's terminal under both managers.
      const joined = await w.srv.connectWs(w.owner.auth.rawSessionId);
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      old.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 1, "the terminal started");
      const [shell] = w.shells;
      expect(shell.where).toBe(w.oldHost);
      shell.say("EARLY-OUTPUT");
      await until(
        () => outputOf(old, w.id).includes("EARLY-OUTPUT"),
        "the first output",
      );
      joined.send({ type: "terminal_open", agentId: w.id });
      await until(
        () => typesOf(joined, w.id).some((m) => m.replay),
        "the socket is joined: it got the output so far",
      );

      const moved = w.move();
      await until(() => shell.askedToEnd, "the terminal is asked to end");
      // It still runs, and still writes.
      expect([shell.alive, w.copying()]).toEqual([true, false]);
      shell.say("LATE-OUTPUT");
      joined.send({ type: "terminal_input", agentId: w.id, data: "late\r" });
      await until(
        () => typesOf(joined, w.id).some((m) => m.type === "terminal_exit"),
        "the panel hears the end",
      );
      await until(() => shell.forced, "the terminal is forced to end");
      // Long enough for a copy that does not wait for the end.
      await Bun.sleep(50);
      expect([shell.alive, w.copying()]).toEqual([true, false]);
      shell.exit();
      await w.copyStarts();
      expect(w.alive()).toEqual([]);
      w.copyEnds();
      expect((await moved).status).toBe(200);

      expect(shell.typed).toEqual([]);
      expect(outputOf(joined, w.id)).toBe("EARLY-OUTPUT");
      const next = await w.srv.connectWs(w.to.auth.rawSessionId);
      next.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 2, "the new manager's terminal");
      expect(w.shells[1].where).toBe(w.newHost);
      expect(w.am.getTerminalBuffer(w.id)).toBe("");
      expect(
        typesOf(next, w.id).filter((m) => m.type === "terminal_output"),
      ).toEqual([]);
    }, 30_000);

    it("ends a Run with all of its processes before the copy, and the Run reports its end", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 30, runnerGraceMs: 20 });
      const w = await world(direction);
      const ask = await w.ask("sleep 600");
      expect((await ask.tap()).status).toBe(202);
      expect(w.runs.map((r) => [r.where, r.alive])).toEqual([
        [w.oldHost, true],
      ]);
      const moved = w.move();
      await w.copyStarts();
      expect(w.alive()).toEqual([]);
      await until(
        async () =>
          (await ask.entry())?.runs?.some(
            (run) => run.state !== "running" && !!run.signal,
          ) ?? false,
        "the Run's end is on the card",
      );
      w.copyEnds();
      expect((await moved).status).toBe(200);
    }, 30_000);

    it("ends what a closed terminal and an ended Run left running, before the copy; without a move nothing touches it", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20 });
      const w = await world(direction, {
        stubborn: "until forced",
        reportsLate: true,
      });
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      old.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 1, "the terminal started");
      const [shell] = w.shells;
      w.programs.leave(shell.leader, "nohup-job");
      w.programs.leave(shell.leader, "polite-job", "none");
      old.send({ type: "terminal_close", agentId: w.id });
      await until(() => shell.askedToEnd, "the terminal is closed");
      // The line about the shell comes after the panel let go of it. A move
      // before that line would ask the terminal itself, not what it left.
      await shell.exitThenReport();
      const ask = await w.ask("nohup server &");
      expect((await ask.tap()).status).toBe(202);
      w.programs.leave(w.runs[0].leader, "run-server");
      // A Run that fails: its ask stays open, with the result.
      w.runs[0].finish(3);
      await until(
        async () =>
          (await ask.entry())?.runs?.some((run) => run.exitCode === 3) ?? false,
        "the member has the Run's result",
      );
      const all = ["nohup-job", "polite-job", "run-server"];
      // The agent itself may answer the news of the Run.
      const left = () => w.programs.left(w.oldHost);
      expect(left()).toEqual(all);
      expect(w.programs.signals).toEqual([]);

      const atForce: { left: string[]; copying: boolean }[] = [];
      w.programs.beforeForce = () =>
        atForce.push({ left: left(), copying: w.copying() });
      const moved = w.move();
      await w.copyStarts();
      expect(w.alive()).toEqual([]);
      // One ended at the request.
      expect(atForce[0]?.left).toEqual(["nohup-job", "run-server"]);
      expect(atForce.map((at) => at.copying)).toEqual([false, false]);
      const reached = (signal: string) =>
        w.programs.signals
          .filter((s) => s.signal === signal)
          .map((s) => s.name)
          .sort();
      expect([reached("SIGTERM"), reached("SIGKILL")]).toEqual([
        all,
        ["nohup-job", "run-server"],
      ]);
      expect([...new Set(w.programs.signals.map((s) => s.by))]).toEqual([
        w.oldHost,
      ]);
      w.copyEnds();
      expect((await moved).status).toBe(200);
    }, 30_000);

    it("gives a program time after the hang-up of its terminal, then ends it before the copy", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 100 });
      for (const saves of [true, false]) {
        const w = await world(direction);
        const old = await w.srv.connectWs(w.from.auth.rawSessionId);
        old.send({ type: "terminal_open", agentId: w.id });
        await until(() => w.shells.length === 1, "the terminal started");
        const editor = w.programs.leave(w.shells[0].leader, "editor");
        const seen: unknown[] = [];
        const look = () =>
          seen.push([w.alive(), [...w.programs.signals], w.copying()]);
        if (saves)
          // This timer is due before the limit, also after a stall.
          void w.shells[0].exited.then(() =>
            setTimeout(() => {
              look();
              w.programs.end(editor);
            }, 20),
          );
        else w.programs.beforeForce = look;
        const moved = w.move();
        await w.copyStarts();
        expect(w.alive()).toEqual([]);
        expect(seen).toEqual([[["editor"], [], false]]);
        expect(w.programs.signals).toEqual(
          saves ? [] : [{ by: w.oldHost, signal: "SIGKILL", name: "editor" }],
        );
        w.copyEnds();
        expect((await moved).status).toBe(200);
        await closeWorld();
      }
    }, 30_000);

    it("fails while a program that no signal ends is left, names it, and goes on once it ended", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20, failAfterMs: 300 });
      const w = await world(direction);
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      old.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 1, "the terminal started");
      const { leader } = w.shells[0];
      const roots = w.programs.leave(leader, "roots\u001b-job", "all");
      const failed = await stopped(w);
      expect(answered(failed)).toEqual([500, "host_move_failed"]);
      expect(w.copying()).toBe(false);
      const said = JSON.stringify(failed.body);
      expect(said).toContain("roots");
      expect(said).not.toContain("\\u001b");
      expect(w.agent().userId).toBe(w.from.id);
      w.programs.end(roots);
      const moved = w.move();
      await w.copyStarts();
      w.copyEnds();
      expect((await moved).status).toBe(200);
    }, 30_000);

    it("a kill of the agent ends what its closed terminal left", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20 });
      const w = await world(direction);
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      old.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 1, "the terminal started");
      w.programs.leave(w.shells[0].leader, "nohup-job");
      old.send({ type: "terminal_close", agentId: w.id });
      await until(() => !w.shells[0].alive, "the terminal ended");
      expect(w.alive()).toEqual(["nohup-job"]);
      await w.am.kill(w.id);
      await until(() => w.alive().length === 0, "the program ended");
    }, 30_000);

    it("ends what the finished commands of its sessions left running, before the copy, and nothing of others", async () => {
      const w = await world(direction);
      await w.say("FIRST");
      w.programs.leaveMarked(w.oldHost, "first-job", w.id);
      // A later conversation; and the agent sleeps, so nothing else runs.
      await w.am.newConversation(w.id);
      w.programs.leaveMarked(w.oldHost, "second-job", w.id, "TERM");
      w.programs.leaveMarked(w.oldHost, "other-agent", "agent-1-other");
      w.programs.leaveMarked(w.oldHost, "no-marker", null);
      const moved = w.move();
      await w.copyStarts();
      expect(w.programs.left(w.oldHost)).toEqual(["other-agent", "no-marker"]);
      expect([...new Set(w.programs.signals.map((s) => s.by))]).toEqual([
        w.oldHost,
      ]);
      w.copyEnds();
      expect((await moved).status).toBe(200);
    }, 30_000);

    it("ends what a command left that its session finished while the move waited for the session", async () => {
      const w = await world(direction, {
        backend: { session: { processOutlivesStream: true } },
      });
      await w.say("HELLO");
      const [live] = w.srv.fakeBackend.sessions;
      const moved = w.move();
      await until(() => live.closed, "the session is closed");
      await Bun.sleep(50);
      w.programs.leaveMarked(w.oldHost, "late-job", w.id);
      live.endProcess();
      await w.copyStarts();
      expect(w.alive()).toEqual([]);
      w.copyEnds();
      expect((await moved).status).toBe(200);
    }, 30_000);

    it("fails while a program of an earlier command goes on, names it, and moves once it ended", async () => {
      const w = await world(direction);
      const roots = w.programs.leaveMarked(
        w.oldHost,
        "roots\u001b-job",
        w.id,
        "all",
      );
      const failed = await stopped(w);
      expect(answered(failed)).toEqual([500, "host_move_failed"]);
      const said = JSON.stringify(failed.body);
      expect(said).toContain("roots");
      expect(said).not.toContain("\\u001b");
      expect(w.agent().userId).toBe(w.from.id);
      w.programs.end(roots);
      const moved = w.move();
      await w.copyStarts();
      w.copyEnds();
      expect((await moved).status).toBe(200);
    }, 30_000);

    it("a kill ends what its commands left, and nothing of the agent that is revived meanwhile", async () => {
      const w = await world(direction, {
        backend: { session: { processOutlivesStream: true } },
      });
      await w.say("HELLO");
      const [live] = w.srv.fakeBackend.sessions;
      w.programs.leaveMarked(w.oldHost, "old-job", w.id);
      await w.am.kill(w.id);
      const revived = await call(
        w.srv,
        "POST",
        `/api/agents/${w.id}/revive`,
        w.owner.auth,
        { roomId: w.am.getRooms()[0].id, desk: 7 },
      );
      expect(revived.status).toBeLessThan(300);
      // After the clock tick of the kill.
      await Bun.sleep(50);
      w.programs.leaveMarked(w.oldHost, "new-job", w.id);
      // The kill waits for the old session's process, and looks after it.
      expect(live.processRunning).toBe(true);
      expect(w.programs.left(w.oldHost)).toEqual(["old-job", "new-job"]);
      live.endProcess();
      await until(
        () => !w.programs.left(w.oldHost).includes("old-job"),
        "the old program ended",
      );
      await Bun.sleep(50);
      expect(w.programs.left(w.oldHost)).toEqual(["new-job"]);
    }, 30_000);

    it("waits for the process of a session, not only for its stream", async () => {
      const rows: FakeBackendConfig["session"][] = [
        { processOutlivesStream: true },
        // The stream never ends: the bounded wait for it passes first.
        { hangOnClose: true },
      ];
      for (const session of rows) {
        const w = await world(direction, { backend: { session } });
        w.am._testSetConsumerDrainTimeout(20);
        await w.say("HELLO");
        const [live] = w.srv.fakeBackend.sessions;
        const moved = w.move();
        await until(() => live.closed, "the session is closed");
        await Bun.sleep(150);
        expect([session, live.processRunning, w.copying()]).toEqual([
          session,
          true,
          false,
        ]);
        live.endStream();
        live.endProcess();
        await w.copyStarts();
        expect(w.alive()).toEqual([]);
        w.copyEnds();
        expect((await moved).status).toBe(200);
        await closeWorld();
      }
    }, 30_000);

    it("fails when something of the agent does not end, and gives the old manager the agent back", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20, failAfterMs: 200 });
      const rows = ["terminal", "session"] as const;
      for (const stuck of rows) {
        const w = await world(direction, {
          ...(stuck === "terminal" ? { stubborn: "always" } : {}),
          backend: {
            session: { processOutlivesStream: stuck === "session" },
          },
        });
        const old = await w.srv.connectWs(w.from.auth.rawSessionId);
        if (stuck === "terminal") {
          old.send({ type: "terminal_open", agentId: w.id });
          await until(() => w.shells.length === 1, "the terminal started");
        } else await w.say("HELLO");
        const r = await Promise.race([
          w.move().then(answered),
          w.copyStarts().then(() => "the copy started"),
        ]);
        expect([stuck, r]).toEqual([stuck, [500, "host_move_failed"]]);
        expect([stuck, w.copying(), agentHostMoving(w.id)]).toEqual([
          stuck,
          false,
          false,
        ]);
        await expectUsable(w, old);
        await closeWorld();
      }
    }, 30_000);

    it("a copy that fails gives the old manager the agent back, also after a refused resume", async () => {
      const w = await world(direction);
      await w.say("FIRST");
      const first = w.am.getCurrentSessionId(w.id)!;
      await w.am.newConversation(w.id);
      await w.say("SECOND");
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      const moved = w.move();
      await w.copyStarts();
      const lines = w.am.getAgentLogs(w.id).length;
      await call(w.srv, "POST", `/api/agents/${w.id}/resume`, w.from.auth, {
        sessionId: first,
      });
      await until(
        () => w.am.getAgentLogs(w.id).length > lines,
        "the resume was refused",
      );
      w.copyFails();
      expect(answered(await moved)).toEqual([500, "host_move_failed"]);
      await expectUsable(w, old);
    }, 30_000);

    it("installs no session that another change built before the hold", async () => {
      // Two setting changes wait for one another when the move starts. The
      // first ends with nothing installed; the second built its session
      // already, and would install it after the hold saw neither a change
      // nor a session.
      const w = await world(direction, {
        backend: { session: { hangOnClose: true } },
      });
      await w.say("HELLO");
      const { sessions } = w.srv.fakeBackend;
      const change = (modelFamily: string) =>
        call(w.srv, "PATCH", `/api/agents/${w.id}`, w.from.auth, {
          modelFamily,
        });
      const current = w.agent().modelFamily;
      const [one, two] = ["haiku", "sonnet", "opus"].filter(
        (family) => family !== current,
      );
      const a = change(one);
      await until(() => sessions.length === 2, "the first change built");
      // The first change's session is on an old token now: it is built again
      // at the install, which fails.
      await w.am.setAccess(w.id, { access: "privileged" });
      const moved = w.move();
      await until(() => agentHostMoving(w.id), "the move started");
      await Bun.sleep(30);
      const b = change(two);
      await until(() => sessions.length === 3, "the second change built");
      w.srv.fakeBackend.setSessionResumableError(
        w.am.getCurrentSessionId(w.id)!,
        "gone",
      );
      for (const session of sessions.slice(0, 2)) session.endStream();
      await until(() => sessions[2].closed, "the waiting session is closed");
      expect([sessions[2].processRunning, w.copying()]).toEqual([true, false]);
      sessions[2].endStream();
      await w.copyStarts();
      await Bun.sleep(50);
      expect([w.alive(), w.agent().dormant]).toEqual([[], true]);
      w.copyEnds();
      expect((await moved).status).toBe(200);
      await Promise.all([a, b]);
      expect(w.alive()).toEqual([]);
    }, 30_000);

    it("stops a topic call that runs, waits for its process, and counts it as no failure", async () => {
      const calls: OneShotOptions[] = [];
      const gone = Promise.withResolvers<void>();
      const w = await world(direction, {
        backend: {
          oneShot: async (prompt, opts) => {
            if (!isTopicCall(prompt)) return "a paragraph";
            calls.push(opts);
            await new Promise<void>((resolve) =>
              opts.signal?.addEventListener("abort", () => resolve()),
            );
            await gone.promise;
            throw new Error("the call was stopped");
          },
        },
      });
      unblock.push(() => gone.resolve());
      await w.say("HELLO");
      await until(() => calls.length === 1, "the topic call runs");
      const moved = w.move();
      await until(() => calls[0].signal?.aborted === true, "it is stopped");
      await Bun.sleep(50);
      expect(w.copying()).toBe(false);
      gone.resolve();
      await w.copyStarts();
      w.copyFails();
      expect((await moved).status).toBe(500);
      expect(w.agent().topicState ?? null).toBeNull();
      // No wait before the next try either: a message asks again.
      await w.say("AGAIN");
      await until(() => calls.length === 2, "the topic is asked again");
    }, 30_000);

    it("still writes the summary of the conversation that the change ended, on the new host", async () => {
      const summaries: { signedAs: string | undefined }[] = [];
      const w = await world(direction, {
        backend: {
          oneShot: (prompt, opts) => {
            if (isTopicCall(prompt)) return "a label";
            if (!prompt.includes("MOVED-TALK")) return "another talk";
            summaries.push({ signedAs: hostForEnv(opts.env).member });
            return "a paragraph";
          },
        },
      });
      for (const n of [1, 2, 3]) await w.say(`MOVED-TALK-${n}`);
      const talk = w.am.getCurrentSessionId(w.id)!;
      const moved = w.move();
      await w.copyStarts();
      const before = summaries.length;
      w.copyEnds();
      expect((await moved).status).toBe(200);
      await until(
        () => loadSessionSummaryState(w.id, talk)?.summary === "a paragraph",
        "the summary is stored",
      );
      expect(summaries.slice(before)).toEqual([
        { signedAs: w.newHost === "member" ? w.to.id : undefined },
      ]);
    }, 30_000);

    it("refuses each app change from the first folder check on, and moves only the apps it judged", async () => {
      const w = await world(direction);
      const bearer = { bearer: getAgentTokenRaw(w.id)! };
      const appBody = (name: string, cwd = w.folder) => ({
        name,
        command: "bun run serve.ts",
        cwd,
        memoryMb: 256,
        cpus: 0.5,
      });
      const made = await call(
        w.srv,
        "POST",
        "/api/apps",
        bearer,
        appBody("judged-app"),
      );
      expect(made.status).toBe(201);
      const { createdAt } = made.body as AppRecord;
      expect(
        (
          await call(
            w.srv,
            "POST",
            "/api/apps",
            w.owner.auth,
            appBody("plain-app"),
          )
        ).status,
      ).toBe(201);
      // The folder check waits, as a slow host makes it.
      let judging = false;
      const judge = Promise.withResolvers<void>();
      unblock.push(() => judge.resolve());
      w.deps({
        cwdProblem: async () => {
          judging = true;
          await judge.promise;
          return null;
        },
      });
      const other = w.newFolder();
      const changes: [string, string, unknown?][] = [
        ["POST", "/api/apps", appBody("late-app")],
        ["PATCH", "/api/apps/judged-app", { cwd: other }],
        ["PATCH", "/api/apps/judged-app", { command: "bun run other.ts" }],
        ["POST", "/api/apps/judged-app/start"],
        ["POST", "/api/apps/judged-app/restart"],
        ["POST", "/api/apps/judged-app/publish", { createdAt }],
        ["POST", "/api/apps/judged-app/unpublish"],
        // An app of the owner that no agent made.
        ["PATCH", "/api/apps/plain-app", { createdByAgentId: w.id }],
      ];
      const moved = w.move();
      await until(() => judging, "the folders are judged");
      const calls = () =>
        w.srv.appSupervisor.calls.filter((c) => /-app$/.test(c)).length;
      for (const at of ["judging", "copying"]) {
        const seen = calls();
        for (const [method, path, body] of changes)
          expect([
            at,
            method,
            path,
            ...answered(
              await call(
                w.srv,
                method,
                path,
                path === "/api/apps" ? bearer : w.owner.auth,
                body,
              ),
            ),
          ]).toEqual([at, method, path, ...MOVING]);
        expect([at, calls()]).toEqual([at, seen]);
        if (at === "judging") {
          judge.resolve();
          await w.copyStarts();
        }
      }
      w.copyEnds();
      expect((await moved).status).toBe(200);
      const apps = (await call(w.srv, "GET", "/api/apps", w.owner.auth))
        .body as { name: string; userId: string; cwd: string }[];
      expect(
        apps.map((a) => ({ name: a.name, userId: a.userId, cwd: a.cwd })),
      ).toEqual([
        { name: "judged-app", userId: w.to.id, cwd: w.folder },
        { name: "plain-app", userId: w.owner.id, cwd: w.folder },
      ]);
      const unpublished = await call(
        w.srv,
        "POST",
        "/api/apps/judged-app/unpublish",
        w.owner.auth,
      );
      expect(unpublished.status).toBe(200);
    }, 30_000);
  });

// The office reads the processes of a member's host itself, where it can: an
// answer of their runner alone is no proof that nothing is left.
describe("a program left on a member's host", () => {
  const rows = [
    // The office does not see their processes: the runner's answer counts.
    { sees: false, runner: "answers", moves: true },
    { sees: false, runner: "fails", moves: false },
    { sees: true, runner: "fails", moves: false },
    // A program of the member can stop the step that runs as the member.
    { sees: true, runner: "lies", moves: false },
  ] as const;
  for (const { sees, runner, moves } of rows)
    it(`${moves ? "is ended before" : "stops"} the move when the office ${sees ? "sees" : "does not see"} it and their runner ${runner}`, async () => {
      setHostWorkLimitsForTests({
        forceAfterMs: 20,
        failAfterMs: moves ? 10_000 : 300,
      });
      const w = await world("back to the office");
      w.programs.officeSeesMembers = sees;
      w.programs.runner = () => runner;
      const old = await w.srv.connectWs(w.from.auth.rawSessionId);
      old.send({ type: "terminal_open", agentId: w.id });
      await until(() => w.shells.length === 1, "the terminal started");
      w.programs.leave(w.shells[0].leader, "nohup-job");
      if (moves) {
        const moved = w.move();
        await w.copyStarts();
        expect(w.alive()).toEqual([]);
        w.copyEnds();
        expect((await moved).status).toBe(200);
      } else {
        expect(answered(await stopped(w))).toEqual([500, "host_move_failed"]);
        expect([w.copying(), w.alive()]).toEqual([false, ["nohup-job"]]);
      }
      // Never a signal of the office to a process of another OS user.
      expect(w.programs.signals.filter((s) => s.by === "office")).toEqual([]);
    }, 30_000);

  // One that a finished command of the engine left: only their runner can
  // read whose it is, so one that says nothing is believed
  // (left-commands.ts). A lost runner cannot end it: the way out stays open.
  const marked = [
    { sees: false, runner: "answers", moves: true, left: [] },
    { sees: true, runner: "answers", moves: true, left: [] },
    { sees: true, runner: "lies", moves: false, left: ["nohup-job"] },
    { sees: false, runner: "fails", moves: false, left: ["nohup-job"] },
    { sees: true, runner: "lost", moves: true, left: ["nohup-job"] },
  ] as const;
  for (const { sees, runner, moves, left } of marked)
    it(`of a finished engine command ${moves ? "lets the move go on" : "stops the move"} when the office ${sees ? "sees" : "does not see"} it and their runner ${runner}`, async () => {
      const w = await world("back to the office");
      w.programs.officeSeesMembers = sees;
      w.programs.runner = () => runner;
      w.programs.leaveMarked("member", "nohup-job", w.id);
      if (moves) {
        const moved = w.move();
        await w.copyStarts();
        w.copyEnds();
        expect((await moved).status).toBe(200);
      } else {
        expect(answered(await stopped(w))).toEqual([500, "host_move_failed"]);
      }
      expect(w.programs.left("member")).toEqual([...left]);
      expect(w.programs.signals.filter((s) => s.by === "office")).toEqual([]);
    }, 30_000);
});

// The agent as before a move that failed: its terminal opens on the old
// host, for the old manager, and a message is answered.
async function expectUsable(w: World, old: TestSocket): Promise<void> {
  expect(w.agent().userId).toBe(w.from.id);
  const started = w.shells.length;
  old.send({ type: "terminal_open", agentId: w.id });
  await until(() => w.shells.length === started + 1, "the terminal opens");
  expect(w.shells.at(-1)!.where).toBe(w.oldHost);
  old.send({ type: "terminal_input", agentId: w.id, data: "back\r" });
  await until(() => w.shells.at(-1)!.typed.length > 0, "the input arrives");
  await w.say("STILL-HERE");
}

// Only the check of a member's folder waits for another process (their
// runner); the office checks its own in the same step.
describe("a change whose folder check outlasts the start of the way back", () => {
  it("is refused at its write: the agent, the app and a new app stay as the move judged them", async () => {
    const w = await world("back to the office");
    const bearer = { bearer: getAgentTokenRaw(w.id)! };
    const app = (name: string, cwd: string) => ({
      name,
      command: "bun run serve.ts",
      cwd,
      memoryMb: 256,
      cpus: 0.5,
    });
    expect(
      (await call(w.srv, "POST", "/api/apps", bearer, app("app-one", w.folder)))
        .status,
    ).toBe(201);
    const other = w.newFolder();
    let checks = 0;
    const slow = Promise.withResolvers<void>();
    unblock.push(() => slow.resolve());
    (w.member.member.host as { fs: AgentHost["fs"] }).fs = {
      ...localAgentFs,
      stat: async (path) => {
        if (path === other) {
          checks++;
          await slow.promise;
        }
        return localAgentFs.stat(path);
      },
    };
    const late = [
      call(w.srv, "PATCH", `/api/agents/${w.id}`, w.from.auth, { cwd: other }),
      call(w.srv, "PATCH", "/api/apps/app-one", w.from.auth, { cwd: other }),
      call(w.srv, "POST", "/api/apps", bearer, app("app-two", other)),
    ];
    // The enabling condition: all three passed their first check.
    await until(() => checks === 3, "the three checks wait");
    const moved = w.move();
    await w.copyStarts();
    slow.resolve();
    expect((await Promise.all(late)).map(answered)).toEqual([
      MOVING,
      MOVING,
      MOVING,
    ]);
    w.copyEnds();
    expect((await moved).status).toBe(200);
    expect([w.agent().userId, w.agent().cwd]).toEqual([w.owner.id, w.folder]);
    const apps = (await call(w.srv, "GET", "/api/apps", w.owner.auth)).body as {
      name: string;
      userId: string;
      cwd: string;
    }[];
    expect(apps.map((a) => [a.name, a.userId, a.cwd])).toEqual([
      ["app-one", w.owner.id, w.folder],
    ]);
  }, 30_000);
});
