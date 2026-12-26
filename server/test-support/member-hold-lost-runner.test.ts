// A disable of a member whose runner does not run (server/member-user-admin.ts;
// internal-docs/member-os-user-design.md 2.3), through the real verb, the real
// hold (agent-manager holdMember) and a real runner on its socket
// (agent-runner/runner.ts). The member connected before the runner went, so
// the office has only what a call answers now. Task ba3a613d.
//
// The rule: a disable that keeps the files goes on when nobody can ask the
// runner, and says so where a server may go on; a runner that answers and
// cannot stop a server still stops the disable.
//
// Stand-ins: the member is this test's user (member-host-fixture.ts), the
// OpenCode binary only answers its health check, and the wait between two
// tries is a hook of the test.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OfficeState } from "../../shared/office-state.ts";
import { localAgentHost, tagMemberEnv, type AgentFs } from "../agent-host.ts";
import { createAgentManager } from "../agent-manager.ts";
import { RunnerAgentHost } from "../agent-runner/client.ts";
import { startRunner } from "../agent-runner/runner.ts";
import {
  openCodeSupervisorForEnvironment,
  stopOpenCodeServers,
} from "../backends/opencode/supervisor.ts";
import {
  NO_GEMINI,
  root,
  stopSupervisors,
} from "../backends/opencode/supervisor-fixture.ts";
import { setMarkedProcessDepsForTests } from "../marked-process-end.ts";
import { forgetMemberHost, memberHostConnected } from "../member-hosts.ts";
import { memberOsUserState, recordMemberOsUser } from "../member-os-users.ts";
import {
  handleMemberUserAdmin,
  setMemberUserAdminDeps,
  type MemberHeld,
} from "../member-user-admin.ts";
import { profileKeyForOwner } from "../opencode-profile-keys.ts";
import { createMember, deleteUserById } from "../users.ts";
import { FakeBackend } from "./fake-backend.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { makeHealthOnlyBinary } from "./opencode-fake-binary.ts";
import { alive } from "./opencode-server-process.ts";

let dir: string;
let socketPath: string;
let iso: IsolatedMember;
let alice: string;
let key: string;
let made = 0;
let runner: { stop(): void } | null = null;
let closing: Server | null = null;
// What each hold answered.
let held: MemberHeld[];
let holds: number;
// The waits between two tries, and what the test does in one.
let waits: number;
let onWait: (wait: number) => void;
const servers: number[] = [];
let errors: ReturnType<typeof spyOn>;

const startOne = () => {
  runner = startRunner({
    socketPath,
    serverUid: process.getuid!(),
    readPeerUid: () => process.getuid!(),
    killGraceMs: 300,
  });
};
const stopRunner = () => {
  runner?.stop();
  runner = null;
};

beforeEach(async () => {
  errors = spyOn(console, "error").mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), "lost-runner-"));
  socketPath = join(dir, "runner.sock");
  startOne();
  const user = createMember(`LostRunner${made++}`, { role: "member" });
  if (!user.ok) throw new Error(user.error);
  alice = user.user.id;
  key = profileKeyForOwner(alice);
  iso = await isolateMember(alice);
  // The member's host asks the runner on the socket for all its work.
  const uid = process.getuid!();
  const { host } = await RunnerAgentHost.connectMember(socketPath, {
    userId: alice,
    uid,
    share: dir,
    readPeerUid: () => uid,
  });
  const { binary } = await makeHealthOnlyBinary(await root());
  const env = iso.member.host.baseEnv();
  Object.assign(iso.member.host, {
    // With the member's tag, as a real runner host gives it.
    baseEnv: () => tagMemberEnv({ ...env }, alice),
    fs: host.fs,
    fsWithin: host.fsWithin.bind(host),
    run: host.run.bind(host),
    runEntry: host.runEntry.bind(host),
    openCodeBin: () => binary,
    openCodeHelperArgv: () => localAgentHost.openCodeHelperArgv(),
  });

  waits = 0;
  onWait = () => {};
  setMarkedProcessDepsForTests({ sleep: async () => onWait(++waits) });

  const roomId = `room-lost-${crypto.randomUUID()}`;
  const mgr = createAgentManager({
    resolveBackend: () => new FakeBackend(),
    officeState: new OfficeState({
      rooms: [{ id: roomId, name: roomId, prompt: null }],
    }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  held = [];
  holds = 0;
  setMemberUserAdminDeps({
    support: { ok: true, shape: "installer" },
    holdMember: async (userId) => {
      holds++;
      const answer = await mgr.holdMember(userId);
      held.push(answer);
      return answer;
    },
    releaseMember: mgr.releaseMember,
    memberAgents: () => [],
    appsGiveUp: async () => ({ left: [] }),
  });
});

afterEach(async () => {
  stopRunner();
  closing?.close();
  closing = null;
  for (const pid of servers.splice(0))
    if (alive(pid)) process.kill(pid, "SIGKILL");
  setMemberUserAdminDeps(null);
  iso.dispose();
  // The supervisor of the host that is gone leaves here.
  await stopOpenCodeServers([key]);
  await stopSupervisors();
  setMarkedProcessDepsForTests(null);
  deleteUserById(alice);
  rmSync(dir, { recursive: true, force: true });
  errors.mockRestore();
});

// An OpenCode server of the member, which this office started.
async function startServer(): Promise<number> {
  const env = tagMemberEnv({ ...NO_GEMINI }, alice);
  const lease = await openCodeSupervisorForEnvironment(
    key,
    env,
    "rev",
  ).acquire();
  lease.release();
  servers.push(lease.pid);
  expect(alive(lease.pid)).toBe(true);
  return lease.pid;
}

// A user the member had before (enable --existing-user): root ends none of
// its processes.
function adopt(): void {
  const state = memberOsUserState(alice);
  if (state.kind !== "isolated") throw new Error("not isolated");
  recordMemberOsUser(alice, state.osUser, { adopted: true });
}

async function disable(body: Record<string, unknown> = { keepFiles: true }) {
  const response = await handleMemberUserAdmin("/admin/member-user/disable", {
    member: alice,
    ...body,
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const GONE: Record<string, () => Promise<void>> = {
  stopped: async () => stopRunner(),
  // The unit removes its runtime folder at its stop.
  "stopped, with no socket": async () => {
    stopRunner();
    rmSync(socketPath, { force: true });
  },
  "closing each connection": async () => {
    stopRunner();
    rmSync(socketPath, { force: true });
    closing = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => closing!.listen(socketPath, resolve));
  },
};

describe.skipIf(process.platform !== "linux")(
  "a disable of a member whose runner is gone",
  () => {
    // MUTANT: the hold asks only whether the member connected once.
    for (const [how, go] of Object.entries(GONE))
      it(`keeps the files and gives the member up: the runner is ${how}`, async () => {
        await go();
        expect(memberHostConnected(alice)).toBe(true);
        expect((await disable()).body).toEqual({ ok: true, kept: true });
        expect(held).toEqual([{ serversLeft: true }]);
        expect(memberOsUserState(alice).kind).toBe("none");
      });

    it("goes on with a server that this office started, and says it for a user that goes on", async () => {
      adopt();
      const pid = await startServer();
      stopRunner();
      const { body } = await disable();
      expect(body).toEqual({
        ok: true,
        kept: true,
        warnings: [expect.any(String)],
      });
      expect(alive(pid)).toBe(true);
      expect(memberOsUserState(alice).kind).toBe("none");
    }, 20_000);

    // systemd starts it again, and a program of the member can end it.
    // MUTANTS: one try; two tries.
    for (const back of [1, 2])
      it(`ends the server when the runner is back at wait ${back}, and warns of nothing`, async () => {
        adopt();
        const pid = await startServer();
        stopRunner();
        onWait = (wait) => {
          if (wait === back) startOne();
        };
        expect((await disable()).body).toEqual({ ok: true, kept: true });
        expect([waits, held, alive(pid)]).toEqual([
          back,
          [{ serversLeft: false }],
          false,
        ]);
      }, 20_000);

    // No call asked anything: the host is not ready (stopOpenCodeServers).
    it("says it at once for a runner that never connected", async () => {
      adopt();
      forgetMemberHost(alice);
      expect((await disable()).body).toEqual({
        ok: true,
        kept: true,
        warnings: [expect.any(String)],
      });
      expect([held, waits]).toEqual([[{ serversLeft: true }], 0]);
    });

    // The move back needs the runner. The answer names the other way before
    // anything of the member is stopped.
    it("with no keepFiles, is refused and holds nothing", async () => {
      stopRunner();
      expect(memberHostConnected(alice)).toBe(true);
      const { status, body } = await disable({});
      expect([status, body.error, holds]).toEqual([409, "not_connected", 0]);
      expect(memberOsUserState(alice).kind).toBe("isolated");
    });
  },
);

describe.skipIf(process.platform !== "linux")(
  "a disable of a member whose runner answers",
  () => {
    it("ends the server and warns of nothing", async () => {
      adopt();
      const pid = await startServer();
      expect((await disable()).body).toEqual({ ok: true, kept: true });
      expect([held, waits, alive(pid)]).toEqual([
        [{ serversLeft: false }],
        0,
        false,
      ]);
    }, 20_000);

    // Task efa580bc. MUTANT: each failed stop is a runner that is gone.
    it("stops at a server that does not end, at the first try", async () => {
      const pid = await startServer();
      Object.assign(iso.member.host, {
        run: async () => ({ exitCode: 1, stdout: "", stderr: "failed" }),
      });
      const { body } = await disable();
      expect(body).toMatchObject({ ok: false, ready: false });
      expect(String(body.reason)).toContain(String(pid));
      expect([waits, alive(pid)]).toEqual([0, true]);
      expect(memberOsUserState(alice).kind).toBe("isolated");
    }, 20_000);

    // An error that the runner sent, and a runner that hangs (runnerFs). Both
    // run. MUTANT: each failed call is a runner that is gone.
    for (const code of ["EACCES", "ETIMEDOUT"])
      it(`stops at a call that fails with ${code}`, async () => {
        const fails = () =>
          Promise.reject(Object.assign(new Error(`it said ${code}`), { code }));
        Object.assign(iso.member.host, {
          fs: new Proxy({} as AgentFs, { get: () => fails }),
        });
        const { body } = await disable();
        expect(body).toMatchObject({ ok: false, ready: false });
        expect(String(body.reason)).toContain(`it said ${code}`);
        expect(waits).toBe(0);
        expect(memberOsUserState(alice).kind).toBe("isolated");
      });
  },
);
