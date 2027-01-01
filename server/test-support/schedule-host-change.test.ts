// The schedules of an agent that moves to a manager whose agents run as
// another OS user, and of a member whose own OS user is switched on or off
// (server/agent-host-move.ts, server/member-user-admin.ts,
// server/cronjob-host-hold.ts; internal-docs/member-os-user-design.md 2.2 to
// 2.4), through the real server: the manager route or the verbs, the agent
// manager and the schedule manager. The agent's own work is in
// agent-host-work-routes.test.ts and member-switch-work.test.ts; the steps
// inside one run's start are in schedule-host-hold.di.test.ts.
//
// Stand-ins: the processes of the two hosts (host-work-stand-ins.ts), the
// engine (FakeBackend), who owns or can enter a folder, and the copy of the
// files (a switch: the stop of the apps), which waits until the test lets it
// go on. What a test sees there is the state after the hold.
//
// The maker is a privileged agent: the limits of an ordinary maker refuse
// some of these runs for another reason, which would hide a missing rule.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  setAgentHostMoveDeps,
  type AgentHostMoveDeps,
} from "../agent-host-move.ts";
import { setHostWorkLimitsForTests } from "../agent-host-work.ts";
import {
  connectMemberHost,
  forgetMemberHost,
  hostForEnv,
} from "../member-hosts.ts";
import { forgetMemberOsUser } from "../member-os-users.ts";
import {
  handleMemberUserAdmin,
  setMemberUserAdminDeps,
} from "../member-user-admin.ts";
import type { MemberMovePlan, StagedMove } from "../member-move.ts";
import type { MoveOutResult } from "../member-move-out.ts";
import {
  loadCronjobHistory,
  saveCronjobHistory,
} from "../cronjob-persistence.ts";
import { getUserByName } from "../users.ts";
import { grantAt } from "../../shared/agent-access.ts";
import { failedEditText } from "../../shared/failed-edit.ts";
import {
  cronjobRunStreamId,
  type AgentInfo,
  type Cronjob,
} from "../../shared/types.ts";
import { setMarkedProcessDepsForTests } from "../marked-process-end.ts";
import { setProcessSessionDepsForTests } from "../process-session-end.ts";
import { FakeBackend, type FakeBackendConfig } from "./fake-backend.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import {
  call,
  equipHost,
  Programs,
  until,
  type Auth,
  type Run,
  type Shell,
  type Where,
} from "./host-work-stand-ins.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const MOVES = ["agent to a member", "agent to the office"] as const;
const CHANGES = [...MOVES, "OS user on", "OS user off"] as const;
type Change = (typeof CHANGES)[number];

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
// Lets every wait of a test go on, so no request outlives it.
const unblock: (() => void)[] = [];
const running = new Set<Promise<unknown>>();
const folders: string[] = [];

afterEach(async () => {
  for (const go of unblock.splice(0)) go();
  await Promise.allSettled(running);
  await server?.stop();
  server = null;
  setAgentHostMoveDeps(null);
  setMemberUserAdminDeps(null);
  iso?.dispose();
  iso = null;
  setHostWorkLimitsForTests(null);
  setProcessSessionDepsForTests(null);
  setMarkedProcessDepsForTests(null);
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const newFolder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "schedule-host-")));
  folders.push(dir);
  return dir;
};

type AddInput = Parameters<TestServer["cronjobManager"]["addCronjob"]>[0];

async function world(
  change: Change,
  session: FakeBackendConfig["session"] = {},
) {
  server = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: {
        // A turn whose text says STAY goes on.
        onSend: (text, _attachments, s) => {
          if (!text.includes("STAY")) s.completeTurn({ text: "ok" });
        },
        ...session,
      },
    }),
  });
  const srv = server;
  const am = srv.agentManager;
  const cm = srv.cronjobManager;
  const [room] = am.getRooms();
  const person = (seeded: SeededIdentity) => ({
    id: getUserByName(seeded.username)!.id,
    username: seeded.username,
    auth: { rawSessionId: seeded.rawSessionId } satisfies Auth,
  });
  const owner = person(await srv.seedOwner("SchedOlga"));
  const inRoom = async (name: string) => {
    const one = person(await srv.seedMember(name));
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
  const alice = await inRoom("SchedAlice");
  const bob = await inRoom("SchedBob");
  iso = await isolateMember(alice.id);
  const { office, member } = iso;
  if (change === "OS user on") {
    // Her runner is up, and nothing is recorded yet.
    forgetMemberHost(alice.id);
    forgetMemberOsUser(alice.id);
  }
  const shells: Shell[] = [];
  const runs: Run[] = [];
  const programs = new Programs();
  programs.install();
  equipHost(office.host, "office", { shells, runs, programs });
  equipHost(member.host, "member", { shells, runs, programs });

  const from = change === "agent to a member" ? owner : alice;
  const to = change === "agent to the office" ? owner : alice;
  const [oldHost, newHost]: Where[] =
    change === "agent to a member" || change === "OS user on"
      ? ["office", "member"]
      : ["member", "office"];

  // A folder of the old manager that the new one must not use.
  const theirs = newFolder();
  const agentFolder = newFolder();
  const spawn = async (name: string, manager: typeof owner, cwd: string) => {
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
      manager.username,
      "claude",
      undefined,
      manager.id,
    )) as AgentInfo | null;
    if (!made) throw new Error(`${name} did not spawn`);
    return made.id;
  };
  const id = await spawn("Maker", from, agentFolder);
  await am.setAccess(id, grantAt("privileged"));
  // Gets the messages of the schedules. Its host does not change.
  const target = await spawn("Target", owner, newFolder());

  let paused = false;
  const pause = Promise.withResolvers<void>();
  unblock.push(() => pause.resolve());
  const wait = async () => {
    paused = true;
    await pause.promise;
  };
  const files = {
    pins: [],
    left: [],
    undo: () => {},
    removeMemberCopy: async () => {},
    done: () => {},
  } as unknown as MoveOutResult;
  const isTheirs = (path: string) =>
    path === theirs || path.startsWith(`${theirs}/`);
  setAgentHostMoveDeps({
    // To the office: a part of the path belongs to a member's OS user. To a
    // member: their host cannot enter it.
    officeFolder: (path) =>
      change === "agent to the office" && isTheirs(path) ? "foreign" : "fits",
    cwdProblem: async (path) =>
      change === "agent to a member" && isTheirs(path)
        ? { kind: "inaccessible", path }
        : null,
    planIn: () => ({}) as MemberMovePlan,
    planOut: () => ({}) as never,
    stageIn: async () => {
      await wait();
      return {
        pins: [],
        left: [],
        undo: async () => {},
        done: async () => {},
        deleteOfficeCopies: () => {},
      } satisfies StagedMove;
    },
    transferOut: async () => {
      await wait();
      return files;
    },
    applyPins: () => {},
    removeShareFiles: () => {},
  } satisfies Partial<AgentHostMoveDeps>);
  const uid = process.getuid!();
  setMemberUserAdminDeps({
    support: { ok: true, shape: "installer" },
    officeUid: uid + 1,
    lookupUser: () => ({ uid, gid: 4242, groups: [4242] }),
    connect: connectMemberHost,
    connectWaitMs: 2_000,
    connectPollMs: 20,
    planMove: (userId) => ({ userId, trees: [], codex: [], claude: [] }),
    planMoveOut: (userId) => ({ userId, sources: [], personal: [] }),
    transferOut: async () => files,
    applyPins: () => {},
    appsLeave: async () => {
      await wait();
      return [];
    },
    appsArrive: () => {},
  });
  const verb = async (name: string, body: Record<string, unknown>) => {
    const res = await handleMemberUserAdmin(`/admin/member-user/${name}`, body);
    return ((await res.json()) as { ok?: boolean }).ok === true;
  };
  const start = async (): Promise<boolean> => {
    if (change === "OS user on")
      return verb("go-on", {
        member: alice.id,
        osUser: "isomux-test-member",
        uid,
      });
    if (change === "OS user off") return verb("disable", { member: alice.id });
    const moved = await call(
      srv,
      "PUT",
      `/api/agents/${id}/manager`,
      owner.auth,
      { userId: to.id },
    );
    return moved.status === 200;
  };

  const job = (jobId: string) =>
    cm.listCronjobs().find((one) => one.id === jobId);
  const hostOf = (env: Parameters<typeof hostForEnv>[0]): Where =>
    hostForEnv(env).member === undefined ? "office" : "member";
  const sessionsOf = (runId: string) =>
    srv.fakeBackend.sessions.filter(
      (s) => s.opts.agentId === cronjobRunStreamId(runId),
    );
  return {
    srv,
    am,
    cm,
    id,
    target,
    owner,
    alice,
    bob,
    from,
    to,
    theirs,
    agentFolder,
    oldHost,
    newHost,
    runs,
    job,
    sessionsOf,
    add: (name: string, over: Partial<AddInput> = {}): Cronjob =>
      cm.addCronjob({
        name,
        schedule: { type: "interval", minutes: 60 },
        prompt: "do the thing",
        cwd: newFolder(),
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: from.username,
        userId: from.id,
        createdByAgentId: id,
        ...over,
      }),
    commandFor: (command: string): Partial<AddInput> => ({
      command,
      target: { kind: "agent", agentId: target },
    }),
    messageOnly: (): Partial<AddInput> => ({
      target: { kind: "agent", agentId: target },
    }),
    change: () => {
      const answer = start();
      running.add(answer);
      const end = () => running.delete(answer);
      answer.then(end, end);
      return answer;
    },
    paused: () => paused,
    held: () => until(() => paused, "the hold ended"),
    goOn: () => pause.resolve(),
    row: (jobId: string, runId: string) => cm.findRun(jobId, runId)!,
    ended: (jobId: string, runId: string) =>
      until(
        () => cm.findRun(jobId, runId)?.status !== "running",
        "the run ended",
      ),
    // Where a run's process started: its host and its folder.
    startedAt: async (jobId: string, runId: string) => {
      await until(
        () =>
          sessionsOf(runId).length > 0 ||
          cm.findRun(jobId, runId)?.status !== "running",
        "the run started or was refused",
      );
      return sessionsOf(runId).map((s) => [hostOf(s.opts.env), s.opts.cwd]);
    },
    programs,
    // What the runs of schedules have alive on a host.
    alive: (where: Where) => [
      ...programs.left(where),
      ...runs.filter((r) => r.alive && r.where === where).map(() => "command"),
      ...srv.fakeBackend.sessions
        .filter(
          (s) =>
            s.processRunning &&
            s.opts.agentId.startsWith("cron") &&
            hostOf(s.opts.env) === where,
        )
        .map(() => "session"),
    ],
    engines: () =>
      srv.fakeBackend.sessions.filter((s) => s.opts.agentId.startsWith("cron"))
        .length,
    // The messages that the target got.
    told: (text: string) =>
      srv.fakeBackend.sessions
        .filter((s) => s.opts.agentId === target)
        .flatMap((s) => s.sent)
        .filter((m) => m.text.includes(text)),
    lastError: (jobId: string, runId: string) =>
      cm
        .getRunTranscript(jobId, runId)
        .entries.filter((e) => e.kind === "error")
        .at(-1),
  };
}
type World = Awaited<ReturnType<typeof world>>;

// The catalog key of a stored line.
const keyOf = (parts: unknown): string | undefined =>
  (parts as { key?: string }[] | undefined)?.[0]?.key;
const HOLD = "systemEntries.scheduleRun.hostMoving";
const OLD_HOST = "systemEntries.scheduleRun.oldHost";

// The test says when the command's process group ends.
function endsOnlyByHand(run: Run): () => void {
  const signal = run.signalGroup.bind(run);
  run.signalGroup = () => {};
  const end = () => signal("SIGKILL");
  unblock.push(end);
  return end;
}

async function finishedRun(w: World, job: Cronjob) {
  const run = w.cm.runCronjobNow(job.id, w.from.username)!;
  await w.ended(job.id, run.id);
  expect(w.row(job.id, run.id).status).toBe("completed");
  return run;
}

for (const change of CHANGES)
  describe(`the schedules held by a change: ${change}`, () => {
    it("goes on only when each of their processes has ended, also of a deleted schedule, and each run says why it ended", async () => {
      setHostWorkLimitsForTests({ runnerGraceMs: 20 });
      const w = await world(change, { processOutlivesStream: true });
      const live = w.add("Live session", { prompt: "STAY" });
      const again = w.add("Followed up");
      const command = w.add("Live command", w.commandFor("sleep 600"));
      const deleted = w.add("Deleted command", w.commandFor("sleep 700"));
      const old = await finishedRun(w, again);
      for (const s of w.sessionsOf(old.id)) s.endProcess();
      expect(
        await w.cm.sendRunMessage(again.id, old.id, "STAY", w.from.username),
      ).toMatchObject({ ok: true });
      const first = w.cm.runCronjobNow(live.id, w.from.username)!;
      const second = w.cm.runCronjobNow(command.id, w.from.username)!;
      w.cm.runCronjobNow(deleted.id, w.from.username);
      await until(
        () => w.runs.length === 2 && w.sessionsOf(first.id).length === 1,
        "all of them run",
      );
      const endCommands = w.runs.map(endsOnlyByHand);
      expect(w.alive(w.oldHost)).toHaveLength(4);
      expect(w.cm.deleteCronjob(deleted.id)).toBe(true);

      const over = w.change();
      const engines = [...w.sessionsOf(first.id), ...w.sessionsOf(old.id)];
      await until(
        () => engines.every((s) => s.closed),
        "the sessions are asked to end",
      );
      for (const end of [
        () => engines.forEach((s) => s.endProcess()),
        ...endCommands,
      ]) {
        await Bun.sleep(40);
        expect(w.paused()).toBe(false);
        end();
      }
      await w.held();
      expect(w.alive(w.oldHost)).toEqual([]);
      for (const [jobId, runId] of [
        [live.id, first.id],
        [again.id, old.id],
        [command.id, second.id],
      ]) {
        await w.ended(jobId, runId);
        const row = w.row(jobId, runId);
        expect([row.status, keyOf(row.errorReasonMessage)]).toEqual([
          "failed",
          HOLD,
        ]);
      }
      // The target hears once that the command did not finish.
      await until(() => w.told("Live command").length > 0, "it is told");
      w.goOn();
      expect(await over).toBe(true);
      expect(w.told("Live command")).toHaveLength(1);
    }, 30_000);

    it("ends what a finished command left running; the delete of its schedule does not", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20 });
      const w = await world(change);
      const command = w.add("Command", w.commandFor("nohup server &"));
      const run = w.cm.runCronjobNow(command.id, w.from.username)!;
      await until(() => w.runs.length === 1, "the command runs");
      w.programs.leave(w.runs[0].leader, "nohup-job");
      w.runs[0].finish(0);
      await w.ended(command.id, run.id);
      expect(w.cm.deleteCronjob(command.id)).toBe(true);
      // Long enough for a signal and for the force after it.
      await Bun.sleep(100);
      expect([w.alive(w.oldHost), w.programs.signals]).toEqual([
        ["nohup-job"],
        [],
      ]);

      const over = w.change();
      await w.held();
      expect(w.alive(w.oldHost)).toEqual([]);
      w.goOn();
      expect(await over).toBe(true);
    }, 30_000);

    it("ends what the commands of the engines of their finished runs left, also of an earlier run, and nothing of others", async () => {
      const w = await world(change);
      const hers = w.add("Hers");
      const bobs = w.add("Bobs", {
        userId: w.bob.id,
        username: w.bob.username,
        createdByAgentId: undefined,
      });
      for (const [name, job] of [
        ["first-job", hers],
        ["second-job", hers],
        ["bobs-job", bobs],
      ] as const) {
        const run = await finishedRun(w, job);
        w.programs.leaveMarked(
          w.oldHost,
          name,
          cronjobRunStreamId(run.id),
          "TERM",
        );
      }
      const over = w.change();
      await w.held();
      expect(w.programs.left(w.oldHost)).toEqual(["bobs-job"]);
      w.goOn();
      expect(await over).toBe(true);
    }, 30_000);

    it("ends what the engines of a deleted schedule's runs left, also of one deleted while the hold waits, and nothing of a schedule that is not in the change", async () => {
      const w = await world(change);
      await w.am.setAccess(w.target, grantAt("privileged"));
      const slow = w.add("Holds the change", w.commandFor("sleep 600"));
      w.cm.runCronjobNow(slow.id, w.from.username);
      await until(() => w.runs.length === 1, "the command runs");
      const endCommand = endsOnlyByHand(w.runs[0]);
      const schedules = {
        before: w.add("Deleted before"),
        meanwhile: w.add("Deleted meanwhile"),
        otherMaker: w.add("Of another agent", { createdByAgentId: w.target }),
        otherMember: w.add("Of another member", {
          userId: w.bob.id,
          username: w.bob.username,
        }),
        noOwner: w.add("Deleted before the update"),
      };
      for (const [name, job] of Object.entries(schedules)) {
        const run = await finishedRun(w, job);
        w.programs.leaveMarked(
          w.oldHost,
          name,
          cronjobRunStreamId(run.id),
          "TERM",
        );
      }
      const { meanwhile, ...first } = schedules;
      for (const job of Object.values(first))
        expect(w.cm.deleteCronjob(job.id)).toBe(true);
      // The row that an older office wrote at the delete.
      const { lastName } = loadCronjobHistory()[first.noOwner.id];
      saveCronjobHistory({
        ...loadCronjobHistory(),
        [first.noOwner.id]: { lastName },
      });
      // The delete itself ends none of them.
      await Bun.sleep(50);
      expect(w.programs.left(w.oldHost)).toEqual(Object.keys(schedules));

      const over = w.change();
      await until(async () => {
        const { id } = w.cm.runCronjobNow(meanwhile.id, w.from.username)!;
        await w.ended(meanwhile.id, id);
        return keyOf(w.row(meanwhile.id, id).errorReasonMessage) === HOLD;
      }, "the hold began");
      expect(w.paused()).toBe(false);
      expect(w.cm.deleteCronjob(meanwhile.id)).toBe(true);
      endCommand();
      await w.held();
      // A switch changes the host of all that is hers, whoever made it.
      expect(w.programs.left(w.oldHost)).toEqual([
        ...((MOVES as readonly string[]).includes(change)
          ? ["otherMaker"]
          : []),
        "otherMember",
        "noOwner",
      ]);
      w.goOn();
      expect(await over).toBe(true);
    }, 30_000);

    it("starts none of their runs until it ends, and runs of others go on; then each starts on the new host", async () => {
      const w = await world(change);
      const session = w.add("Session");
      const command = w.add("Command", w.commandFor("make check"));
      const message = w.add("Message", w.messageOnly());
      const others = w.add("Of another member", {
        userId: w.bob.id,
        username: w.bob.username,
        createdByAgentId: undefined,
      });
      const old = await finishedRun(w, session);
      const over = w.change();
      await w.held();
      const engines = w.engines();
      const late = w.add("Made meanwhile");
      const refused = [
        ...[session, command, late].map(
          (job) =>
            [job.id, w.cm.runCronjobNow(job.id, w.from.username)!.id] as const,
        ),
        [
          session.id,
          w.cm.runCronjobFromWebhook(
            session.id,
            { webhookId: "hook-1", webhookName: "Hook" } as never,
            "data",
          )!.id,
        ] as const,
      ];
      for (const [jobId, runId] of refused) {
        await w.ended(jobId, runId);
        const row = w.row(jobId, runId);
        expect([row.status, keyOf(row.errorReasonMessage)]).toEqual([
          "failed",
          HOLD,
        ]);
      }
      expect(
        await w.cm.sendRunMessage(session.id, old.id, "again", w.from.username),
      ).toMatchObject({ ok: false });
      expect(keyOf(w.lastError(session.id, old.id)?.message)).toBe(HOLD);
      await w.cm.editRunMessage(
        session.id,
        old.id,
        "any-entry",
        "KEEP-THIS",
        w.from.username,
      );
      const edit = w.lastError(session.id, old.id);
      expect([keyOf(edit?.message), failedEditText(edit?.metadata)]).toEqual([
        HOLD,
        "KEEP-THIS",
      ]);
      expect([w.engines(), w.runs.length]).toEqual([engines, 0]);
      // One that only messages an agent has no process.
      const sent = w.cm.runCronjobNow(message.id, w.from.username)!;
      await w.ended(message.id, sent.id);
      expect(w.row(message.id, sent.id).status).toBe("completed");
      await finishedRun(w, others);

      w.goOn();
      expect(await over).toBe(true);
      const next = w.cm.runCronjobNow(session.id, w.to.username)!;
      expect(await w.startedAt(session.id, next.id)).toEqual([
        [w.newHost, session.cwd],
      ]);
      w.cm.runCronjobNow(command.id, w.to.username);
      await until(() => w.runs.length === 1, "the command runs");
      expect(w.runs[0].where).toBe(w.newHost);
    }, 30_000);

    it("fails when a process does not end, and the schedules stay as they were", async () => {
      setHostWorkLimitsForTests({ forceAfterMs: 20, failAfterMs: 200 });
      const w = await world(change);
      const command = w.add("Stuck", w.commandFor("sleep 600"));
      w.cm.runCronjobNow(command.id, w.from.username);
      await until(() => w.runs.length === 1, "the command runs");
      endsOnlyByHand(w.runs[0]);
      const session = w.add("Session", { cwd: w.theirs });
      const before = structuredClone(w.job(session.id));
      // A change that goes on would wait for the test.
      expect(
        await Promise.race([w.change(), w.held().then(() => "went on")]),
      ).toBe(false);
      expect(w.job(session.id)).toEqual(before);
      const run = w.cm.runCronjobNow(session.id, w.from.username)!;
      expect(await w.startedAt(session.id, run.id)).toEqual([
        [w.oldHost, w.theirs],
      ]);
    }, 30_000);
  });

for (const move of MOVES)
  describe(`the folders of the schedules of an ${move}`, () => {
    it("a schedule whose folder the new manager must not use gets the agent's folder and is off, whatever starts it; the chat names it", async () => {
      const w = await world(move);
      const { theirs, agentFolder } = w;
      const kept = newFolder();
      const fits = w.add("Fits", { cwd: kept });
      const session = w.add("Unfit session", { cwd: theirs });
      const command = w.add("Unfit command", {
        cwd: join(theirs, "sub"),
        ...w.commandFor("make check"),
      });
      const wasOff = w.add("Unfit and off", { cwd: theirs });
      w.cm.updateCronjob(wasOff.id, { enabled: false });
      const message = w.add("Unfit message", {
        cwd: theirs,
        ...w.messageOnly(),
      });
      const edited = w.add("Edited meanwhile", { cwd: kept });
      // Not the old manager's, or not made by the agent.
      const thirds = w.add("Of a third member", {
        cwd: theirs,
        userId: w.bob.id,
        username: w.bob.username,
      });
      const own = w.add("Made by the manager", {
        cwd: theirs,
        createdByAgentId: undefined,
      });
      const old = await finishedRun(w, session);
      const untouched = structuredClone([thirds, own]);

      const over = w.change();
      await w.held();
      w.cm.updateCronjob(edited.id, { cwd: theirs });
      const made = w.add("Made meanwhile", { cwd: theirs });
      w.goOn();
      expect(await over).toBe(true);

      const seen = (job: Cronjob) => {
        const now = w.job(job.id)!;
        return [now.name, now.userId, now.username, now.cwd, now.enabled];
      };
      const theNew = [w.to.id, w.to.username];
      expect(
        [fits, session, command, wasOff, message, edited, made].map(seen),
      ).toEqual([
        ["Fits", ...theNew, kept, true],
        ["Unfit session", ...theNew, agentFolder, false],
        ["Unfit command", ...theNew, agentFolder, false],
        ["Unfit and off", ...theNew, agentFolder, false],
        ["Unfit message", ...theNew, agentFolder, true],
        ["Edited meanwhile", ...theNew, agentFolder, false],
        ["Made meanwhile", ...theNew, agentFolder, false],
      ]);
      expect([w.job(thirds.id), w.job(own.id)] as unknown).toEqual(untouched);

      const lines = w.am
        .getAgentLogs(w.id)
        .filter(
          (e) => keyOf(e.message) === "systemEntries.hostMove.schedulesOff",
        );
      expect(lines).toHaveLength(1);
      for (const [name, named] of [
        ["Unfit session", true],
        ["Unfit command", true],
        ["Unfit and off", true],
        ["Edited meanwhile", true],
        ["Made meanwhile", true],
        [agentFolder, true],
        ["Fits", false],
        ["Unfit message", false],
      ] as const)
        expect([name, lines[0].content.includes(name)]).toEqual([name, named]);

      // Run now and a webhook start it also while it is off.
      const starts = [
        w.cm.runCronjobNow(session.id, w.to.username)!,
        w.cm.runCronjobFromWebhook(
          session.id,
          { webhookId: "hook-1", webhookName: "Hook" } as never,
          "data",
        )!,
      ];
      for (const run of starts)
        expect(await w.startedAt(session.id, run.id)).toEqual([
          [w.newHost, agentFolder],
        ]);
      const commandRun = w.cm.runCronjobNow(command.id, w.to.username)!;
      expect(w.row(command.id, commandRun.id).cwdSnapshot).toBe(agentFolder);
      await until(() => w.runs.length === 1, "the command runs");
      expect(w.runs[0].where).toBe(w.newHost);

      // A run from before the change is closed; a new one is not.
      const engines = w.sessionsOf(old.id).length;
      const refused = async (runId: string) => {
        expect(
          await w.cm.sendRunMessage(session.id, runId, "again", w.to.username),
        ).toMatchObject({ ok: false });
        const said = w.lastError(session.id, runId);
        await w.cm.editRunMessage(session.id, runId, "any-entry", "KEEP-THIS");
        const edit = w.lastError(session.id, runId);
        expect([
          keyOf(said?.message),
          keyOf(edit?.message),
          failedEditText(edit?.metadata),
          w.sessionsOf(old.id).length,
        ]).toEqual([OLD_HOST, OLD_HOST, "KEEP-THIS", engines]);
      };
      await refused(old.id);
      await w.ended(session.id, starts[0].id);
      expect(
        await w.cm.sendRunMessage(
          session.id,
          starts[0].id,
          "again",
          w.to.username,
        ),
      ).toMatchObject({ ok: true });
      await w.ended(session.id, starts[0].id);

      expect(w.cm.deleteCronjob(session.id)).toBe(true);
      await refused(old.id);
    }, 30_000);

    it("a schedule gets the home of the new manager when the agent does too", async () => {
      const w = await world(move);
      const changed = await call(
        w.srv,
        "PATCH",
        `/api/agents/${w.id}`,
        w.owner.auth,
        { cwd: w.theirs },
      );
      expect(changed.status).toBe(200);
      const session = w.add("Unfit session", { cwd: w.theirs });
      const over = w.change();
      await w.held();
      w.goOn();
      expect(await over).toBe(true);
      const folder = w.am.getAgent(w.id)!.cwd;
      // The enabling condition: the agent's folder changed.
      expect(folder).not.toBe(w.theirs);
      expect([w.job(session.id)!.cwd, w.job(session.id)!.enabled]).toEqual([
        folder,
        false,
      ]);
    }, 30_000);
  });

// One manager change of an agent runs at a time: it waits for the agent's
// conversation to end, and then passes on what the agent made.
describe("a manager change while an earlier one of the agent waits", () => {
  const REFUSED = { status: 409, code: "move_in_progress" };

  async function firstChangeWaits(wait: "conversation" | "access") {
    const w = await world("agent to a member", { hangOnClose: true });
    const cleo = await w.srv.seedMember("SchedCleo");
    if (wait === "access") {
      // Bob's agents sit lower than this one: it moves down before it is his.
      const pack = await call(
        w.srv,
        "PUT",
        `/api/users/${w.bob.username}/access`,
        w.owner.auth,
        {
          allowedRooms: [w.am.getRooms()[0].id],
          pack: { areas: { agents: "write" }, agentCeiling: "office" },
        },
      );
      expect(pack.status).toBe(200);
    }
    const live = w.add("Live session", { prompt: "STAY" });
    const run = w.cm.runCronjobNow(live.id, w.from.username)!;
    await until(() => w.sessionsOf(run.id).length === 1, "the run runs");

    const sessions = () =>
      w.srv.fakeBackend.sessions.filter((s) => s.opts.agentId === w.id);
    const sent = await call(
      w.srv,
      "POST",
      `/api/agents/${w.id}/messages`,
      w.owner.auth,
      { text: "hi" },
    );
    expect(sent.status).toBeLessThan(300);
    await until(
      () =>
        sessions().some((s) => s.sent.length > 0) &&
        w.am.getAgent(w.id)?.state === "waiting_for_response",
      "the agent has a conversation and is idle",
    );

    const give = async (userId: string) => {
      const res = await call(
        w.srv,
        "PUT",
        `/api/agents/${w.id}/manager`,
        w.owner.auth,
        { userId },
      );
      const { agent, error } = (res.body ?? {}) as {
        agent?: { userId: string };
        error?: { code: string };
      };
      return {
        status: res.status,
        ...(error ? { code: error.code } : {}),
        ...(agent ? { manager: agent.userId } : {}),
      };
    };
    let ended = false;
    const first = give(w.bob.id).finally(() => (ended = true));
    running.add(first);
    await until(() => sessions().some((s) => s.closed), "the first waits");
    // From here each closed session of the agent and of the run ends.
    const letGo = () => {
      const timer = setInterval(() => {
        for (const s of [...sessions(), ...w.sessionsOf(run.id)])
          if (s.closed) s.endStream();
      }, 5);
      unblock.push(() => clearInterval(timer));
    };
    unblock.push(letGo);
    return {
      w,
      cleoId: getUserByName(cleo.username)!.id,
      live,
      run,
      first,
      ended: () => ended,
      give,
      letGo,
    };
  }

  for (const wait of ["conversation", "access"] as const)
    it(`is refused to every other manager until the first has ended (it waits for the ${wait === "access" ? "move down of the access" : "end of the conversation"}); then a change to another host ends the run`, async () => {
      const { w, cleoId, live, run, first, ended, give, letGo } =
        await firstChangeWaits(wait);
      // The enabling condition: the first change is in this wait.
      const now = wait === "access" ? w.owner.id : w.bob.id;
      const other = wait === "access" ? w.bob.id : w.owner.id;
      const state = () => ({
        manager: w.am.getAgent(w.id)?.userId,
        schedule: w.job(live.id)?.userId,
        run: w.row(live.id, run.id).status,
        firstEnded: ended(),
      });
      const waiting = {
        manager: now,
        schedule: w.owner.id,
        run: "running" as const,
        firstEnded: false,
      };
      expect(state()).toEqual(waiting);

      // To the member with an own OS user, to a third one, and to the other
      // manager of the first change. A request for the manager that the agent
      // has already changes nothing and is no error. One that is let through
      // waits like the first.
      const answers: unknown[] = [];
      for (const userId of [w.alice.id, cleoId, other, now]) {
        const answer = give(userId);
        running.add(answer);
        answers.push(
          await Promise.race([
            answer,
            Bun.sleep(1_000).then(() => "let through"),
          ]),
        );
      }
      expect(answers).toEqual([
        REFUSED,
        REFUSED,
        REFUSED,
        { status: 200, manager: now },
      ]);
      // It refuses only a manager change: the agent gets another folder, and
      // the answer waits for the conversation too.
      const cwd = newFolder();
      let refused = false;
      const edit = call(w.srv, "PATCH", `/api/agents/${w.id}`, w.owner.auth, {
        cwd,
      });
      running.add(edit);
      void edit.then((res) => (refused = res.status !== 200));
      await until(
        () => refused || w.am.getAgent(w.id)?.cwd === cwd,
        "the edit is taken or refused",
      );
      expect(refused).toBe(false);
      expect(state()).toEqual(waiting);

      letGo();
      expect((await edit).status).toBe(200);
      expect(await first).toEqual({ status: 200, manager: w.bob.id });
      expect(w.job(live.id)?.userId).toBe(w.bob.id);

      const over = w.change();
      await w.held();
      expect(w.alive("office")).toEqual([]);
      w.goOn();
      expect(await over).toBe(true);
      expect(w.job(live.id)?.userId).toBe(w.alice.id);
      expect(w.row(live.id, run.id).status).toBe("failed");
    }, 30_000);
});

describe("a follow-up into a run whose schedule was deleted", () => {
  it("is refused when its owner had their own OS user, and works for an owner on the office's host", async () => {
    const w = await world("agent to the office");
    const hers = w.add("Hers");
    const his = w.add("His", {
      userId: w.owner.id,
      username: w.owner.username,
    });
    for (const [job, ok] of [
      [hers, false],
      [his, true],
    ] as const) {
      const run = await finishedRun(w, job);
      expect(w.cm.deleteCronjob(job.id)).toBe(true);
      const engines = w.sessionsOf(run.id).length;
      expect([
        job.name,
        (await w.cm.sendRunMessage(job.id, run.id, "again", w.owner.username))
          .ok,
        w.sessionsOf(run.id).length - engines,
      ]).toEqual([job.name, ok, ok ? 1 : 0]);
      if (ok) continue;
      await w.cm.editRunMessage(job.id, run.id, "any-entry", "KEEP-THIS");
      const edit = w.lastError(job.id, run.id);
      expect([keyOf(edit?.message), failedEditText(edit?.metadata)]).toEqual([
        OLD_HOST,
        "KEEP-THIS",
      ]);
    }
  }, 30_000);
});

for (const change of ["agent to a member", "OS user on"] as const)
  it(`a follow-up that runs for a deleted schedule ends with the change (${change}), and none starts until it is over`, async () => {
    const w = await world(change);
    const job = w.add("Deleted");
    const run = await finishedRun(w, job);
    expect(w.cm.deleteCronjob(job.id)).toBe(true);
    const send = async (text: string) =>
      (await w.cm.sendRunMessage(job.id, run.id, text, w.owner.username)).ok;
    expect(await send("STAY")).toBe(true);
    expect(w.alive(w.oldHost)).toEqual(["session"]);

    const over = w.change();
    await w.held();
    expect(w.alive(w.oldHost)).toEqual([]);
    await w.ended(job.id, run.id);
    const row = w.row(job.id, run.id);
    expect([row.status, keyOf(row.errorReasonMessage)]).toEqual([
      "failed",
      HOLD,
    ]);
    const engines = w.engines();
    expect(await send("too early")).toBe(false);
    expect([keyOf(w.lastError(job.id, run.id)?.message), w.engines()]).toEqual([
      HOLD,
      engines,
    ]);
    w.goOn();
    expect(await over).toBe(true);
    expect(await send("again")).toBe(true);
  }, 30_000);

it("the delete of a schedule ends its command with all of its processes", async () => {
  setHostWorkLimitsForTests({ forceAfterMs: 20 });
  const w = await world("agent to a member");
  const command = w.add("Command", w.commandFor("sleep 600"));
  w.cm.runCronjobNow(command.id, w.from.username);
  await until(() => w.runs.length === 1, "the command runs");
  expect(w.cm.deleteCronjob(command.id)).toBe(true);
  await until(() => !w.runs[0].alive, "its processes ended");
}, 30_000);
