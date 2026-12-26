// The OpenCode server of a member whose own OS user is switched on or off
// (task 9666533c): one server serves one host. No supervisor is made while
// the switch runs, one of the host before is closed and replaced at its next
// use, and an env of the host before starts nothing on the new one.
// The hold that ends the members' calls is in member-switch-work.test.ts.
//
// The hosts are the stand-ins of member-host-fixture.ts, and both run the
// helper here, so a server is a real process of this test's user.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  localAgentHost,
  tagMemberEnv,
  type AgentHost,
  type RunOptions,
} from "../../agent-host.ts";
import {
  AgentMovingError,
  setMemberSwitchPhase,
} from "../../agent-host-work.ts";
import {
  connectMemberHost,
  forgetMemberHost,
  hostFor,
} from "../../member-hosts.ts";
import {
  forgetMemberOsUser,
  recordMemberOsUser,
} from "../../member-os-users.ts";
import { profileKeyForOwner } from "../../opencode-profile-keys.ts";
import {
  isolateMember,
  type IsolatedMember,
} from "../../test-support/member-host-fixture.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import { alive } from "../../test-support/opencode-server-process.ts";
import * as serverStop from "../../server-stop.ts";
import { createMember, deleteUserById } from "../../users.ts";
import { openCodeProfileKey } from "./access.ts";
import { createOpenCodeBackend } from "./adapter.ts";
import { openCodeProfilePaths } from "./profile-paths.ts";
import {
  awaitOpenCodeServerSettings,
  OpenCodeSupervisor,
  openCodeSupervisorForEnvironment,
  OpenCodeSupervisorClosedError,
  reloadOpenCodeServer,
  stopOpenCodeServers,
  updateOpenCodeSupervisorSettings,
} from "./supervisor.ts";
import {
  NO_GEMINI,
  root,
  stopSupervisors,
  within,
} from "./supervisor-fixture.ts";

let iso: IsolatedMember;
let alice: string;
let keys: string[];
let binary: string;
let launchMarker: string;
let made = 0;
// The servers leaveServer started.
const left: number[] = [];

// The stand-ins' processes run here, without the tag a local host refuses.
const runHere = (argv: string[], options: RunOptions = {}) =>
  localAgentHost.run(argv, {
    ...options,
    env: tagMemberEnv({ ...options.env }, undefined as never),
  });

beforeEach(async () => {
  const user = createMember(`HostChangeAlice${made++}`, { role: "member" });
  if (!user.ok) throw new Error(user.error);
  alice = user.user.id;
  iso = await isolateMember(alice);
  ({ binary, launchMarker } = await makeHealthOnlyBinary(await root()));
  for (const { host } of [iso.office, iso.member])
    Object.assign(host, {
      run: runHere,
      openCodeBin: () => binary,
      openCodeHelperArgv: () => localAgentHost.openCodeHelperArgv(),
    });
  const key = profileKeyForOwner(alice);
  keys = [key, openCodeProfileKey(key, "chat")];
});

afterEach(async () => {
  setMemberSwitchPhase(alice, null);
  await stopOpenCodeServers(keys);
  await stopSupervisors();
  for (const pid of left.splice(0))
    if (alive(pid)) process.kill(pid, "SIGKILL");
  switchOff();
  for (const key of keys)
    rmSync(openCodeProfilePaths(key).profileDir, {
      recursive: true,
      force: true,
    });
  iso.dispose();
  deleteUserById(alice);
});

function switchOff(): void {
  forgetMemberHost(alice);
  forgetMemberOsUser(alice);
}
async function switchOn(): Promise<void> {
  recordMemberOsUser(alice, {
    name: "isomux-test-member",
    uid: process.getuid!(),
  });
  expect(await connectMemberHost(alice)).toBeTruthy();
}

// The env env-loader.ts gives for the member now.
const envNow = (extra: Record<string, string> = {}) => {
  const env = { ...NO_GEMINI, ...extra };
  const { member } = hostFor(alice);
  return member === undefined ? env : tagMemberEnv(env, member);
};
const lookup = (key: string, env = envNow(), revision = "rev") =>
  openCodeSupervisorForEnvironment(key, env, revision);
const startOf = async (key: string) => {
  const lease = await lookup(key).acquire();
  lease.release();
  return lease.pid;
};
const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
};
async function gone(pid: number): Promise<boolean> {
  const deadline = Date.now() + 8_000;
  while (alive(pid) && Date.now() < deadline) await Bun.sleep(10);
  return !alive(pid);
}

const DIRECTIONS = [
  ["on", switchOff, switchOn, "member"],
  ["off", async () => {}, async () => switchOff(), "office"],
] as const;

describe.skipIf(process.platform !== "linux")(
  "a server that a switch missed",
  () => {
    // MUTANTS: supervisorOf that returns what the map has; leaveHost with no
    // record written back (the profile's files moved with the member).
    it("on: ends at the next use, also when its record moved away, and the new server is the member's", async () => {
      switchOff();
      for (const key of keys) {
        const old = lookup(key);
        const oldPid = await startOf(key);
        expect(alive(oldPid)).toBe(true);
        rmSync(old.recordPath);
        await switchOn();
        const next = lookup(key);
        const nextPid = await startOf(key);
        expect([next === old, next.hostMember, await gone(oldPid)]).toEqual([
          false,
          alice,
          true,
        ]);
        expect([
          next.profileDir.startsWith(`${iso.home}/`),
          alive(nextPid),
        ]).toEqual([true, true]);
        await stopOpenCodeServers([key]);
        switchOff();
      }
    }, 40_000);

    // MUTANT: stopOpenCodeServers that closes it as one of this host.
    it("on: ends at the stop of the next switch, with no use between", async () => {
      switchOff();
      const [key] = keys;
      const old = lookup(key);
      const pid = await startOf(key);
      rmSync(old.recordPath);
      await switchOn();
      await stopOpenCodeServers([key]);
      expect(await gone(pid)).toBe(true);
    }, 20_000);
  },
);

describe("the supervisor of a member's key", () => {
  for (const [kind, before, change, host] of DIRECTIONS) {
    it(`${kind}: is another one after the change, on the ${host}'s host and in its folder`, async () => {
      await before();
      const old = keys.map((key) => lookup(key));
      await change();
      const next = keys.map((key) => lookup(key));
      next.forEach((supervisor, i) => {
        expect(supervisor).not.toBe(old[i]);
        expect([
          supervisor.hostMember,
          supervisor.profileDir.startsWith(`${iso.home}/`),
        ]).toEqual([host === "member" ? alice : undefined, host === "member"]);
        // One per key: a second use keeps it.
        expect(lookup(keys[i])).toBe(supervisor);
      });
      for (const supervisor of old)
        await expect(supervisor.acquire()).rejects.toBeInstanceOf(
          OpenCodeSupervisorClosedError,
        );
    });

    // MUTANTS: no check in openCodeSupervisorForEnvironment; the member found
    // by openCodeProfileOwner, which knows nobody before the record exists.
    it(`${kind}: is not made while the switch runs, before and after the host changed`, async () => {
      await before();
      for (const phase of ["moving", "held"] as const) {
        setMemberSwitchPhase(alice, phase);
        for (const key of keys)
          expect([phase, thrown(() => lookup(key))]).toEqual([
            phase,
            expect.any(AgentMovingError),
          ]);
      }
      await change();
      for (const key of keys)
        expect(thrown(() => lookup(key))).toBeInstanceOf(AgentMovingError);
      // Another member's starts meanwhile.
      const other = profileKeyForOwner("somebody-else");
      expect(thrown(() => lookup(other, { ...NO_GEMINI }))).toBeNull();
      await stopOpenCodeServers([other]);
      setMemberSwitchPhase(alice, null);
      for (const key of keys) expect(thrown(() => lookup(key))).toBeNull();
    });

    // A caller can build its env, wait, and use it after the switch.
    it(`${kind}: an env of the host before is refused and leaves the new one as it is`, async () => {
      await before();
      const stale = envNow({ STALE: "yes" });
      await change();
      for (const key of keys) {
        // With none made yet, too.
        expect(thrown(() => lookup(key, stale, "stale"))).toBeInstanceOf(
          AgentMovingError,
        );
        const good = lookup(key);
        expect(thrown(() => lookup(key, stale, "stale"))).toBeInstanceOf(
          AgentMovingError,
        );
        updateOpenCodeSupervisorSettings(key, stale, "stale", [
          { name: "stale-server" } as never,
        ]);
        await awaitOpenCodeServerSettings(key, stale, "stale", [
          { name: "stale-server" } as never,
        ]);
        expect(lookup(key)).toBe(good);
        expect([good.hostMember, good.mcpServers, good.isClosed]).toEqual([
          host === "member" ? alice : undefined,
          [],
          false,
        ]);
      }
    });
  }

  it("the one that runs still serves in the first step of the switch, and is gone at the stop", async () => {
    const [key] = keys;
    const old = lookup(key);
    setMemberSwitchPhase(alice, "moving");
    expect(lookup(key)).toBe(old);
    setMemberSwitchPhase(alice, "held");
    await stopOpenCodeServers(keys);
    expect(old.isClosed).toBe(true);
    expect(thrown(() => lookup(key))).toBeInstanceOf(AgentMovingError);
  });

  it("a saved setting during the switch throws nothing and makes none", async () => {
    setMemberSwitchPhase(alice, "held");
    for (const key of keys) {
      updateOpenCodeSupervisorSettings(key, envNow(), "saved", []);
      await awaitOpenCodeServerSettings(key, envNow(), "saved", []);
      expect(thrown(() => lookup(key))).toBeInstanceOf(AgentMovingError);
    }
  });

  // The change that a turn must not start without (awaitOpenCodeServerSettings).
  it("a waited setting ends only when the server of the host before has ended", async () => {
    switchOff();
    const [key] = keys;
    const pid = await startOf(key);
    const stop = Promise.withResolvers<void>();
    let stopping = false;
    Object.assign(iso.office.host, {
      run: async (argv: string[], options: RunOptions = {}) => {
        if (options.env?.OPENCODE_SERVER_ACTION === "stop") {
          stopping = true;
          await stop.promise;
        }
        return runHere(argv, options);
      },
    });
    await switchOn();
    let done = false;
    const waited = awaitOpenCodeServerSettings(key, envNow(), "saved", []).then(
      () => (done = true),
    );
    try {
      await Bun.sleep(100);
      expect([stopping, done, alive(pid)]).toEqual([true, false, true]);
    } finally {
      stop.resolve();
    }
    await waited;
    expect(alive(pid)).toBe(false);
  }, 20_000);

  // The files are copied next, and the server would write in them. So also at
  // the next try of the switch, which must still know the server.
  // A lookup between opens the same one again: a second one beside it would
  // share the server, and the idle timer of the first could stop it in use.
  // MUTANTS: a stop that trusts its helper; a stop that forgets the server
  // before it ended; a lookup that makes a second one.
  for (const between of ["no call", "a lookup", "a turn"] as const)
    it(`a stop whose helper fails while the server lives rejects, and the next one stops it (${between} between)`, async () => {
      switchOff();
      const [key] = keys;
      const old = lookup(key);
      const pid = await startOf(key);
      const failing = async () => {
        Object.assign(iso.office.host, {
          run: async () => ({ exitCode: 1, stdout: "", stderr: "failed" }),
        });
        try {
          await expect(stopOpenCodeServers([key])).rejects.toThrow(String(pid));
          expect(alive(pid)).toBe(true);
        } finally {
          Object.assign(iso.office.host, { run: runHere });
        }
      };
      await failing();
      const pids = [pid];
      if (between === "no call") await failing();
      else {
        expect(lookup(key) === old).toBe(true);
        expect(old.isClosed).toBe(false);
        if (between === "a turn") pids.push(await startOf(key));
      }
      await stopOpenCodeServers([key]);
      expect(await Promise.all(pids.map(gone))).toEqual(pids.map(() => true));
    }, 20_000);

  it("a reload after the change marks the profile of the new host only", async () => {
    switchOff();
    const [key] = keys;
    const old = lookup(key);
    await switchOn();
    expect(await reloadOpenCodeServer(key)).toBe("reloaded");
    expect(old.isClosed).toBe(true);
    expect(existsSync(join(old.profileDir, "server.replace"))).toBe(false);
  });

  // The server itself cannot be stopped then: its host is gone.
  it("a server on a member host that is gone is reported, and the office's takes its place", async () => {
    const [key] = keys;
    const pid = await startOf(key);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      switchOff();
      const office = lookup(key);
      await stopOpenCodeServers([]);
      expect(office.hostMember).toBeUndefined();
      expect(errors).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  }, 20_000);

  it("a member whose host is not ready gets that host's own reason, not the switch's", async () => {
    forgetMemberHost(alice);
    const failed = await lookup(keys[0])
      .acquire()
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(AgentMovingError);
    expect(failed).not.toBeInstanceOf(OpenCodeSupervisorClosedError);
    // Ready again: the member's real folder, not the one of no host.
    expect(await connectMemberHost(alice)).toBeTruthy();
    expect(lookup(keys[0]).profileDir.startsWith(`${iso.home}/`)).toBe(true);
  });
});

type Run = AgentHost["run"];
const recordOf = (key: string) =>
  join(openCodeProfilePaths(key).profileDir, "server.lock");
const recordedPid = (key: string) =>
  (JSON.parse(readFileSync(recordOf(key), "utf8")) as { pid: number }).pid;
// The pid of each server start of this test, in order.
const launches = () =>
  readFileSync(launchMarker, "utf8").split("\n").filter(Boolean).map(Number);
const hostNow = () =>
  hostFor(alice).member === undefined ? iso.office.host : iso.member.host;

async function withRun<T>(run: Run, work: () => Promise<T>): Promise<T> {
  const host = hostNow();
  Object.assign(host, { run });
  try {
    return await work();
  } finally {
    Object.assign(host, { run: runHere });
  }
}

// Stop helpers that end no server. The real one empties the record also
// when the process outlives its SIGKILL.
const HELPERS: Record<string, Run> = {
  "does not run": async () => ({ exitCode: 1, stdout: "", stderr: "no" }),
  "empties the record": async (_argv, options) => {
    writeFileSync(options!.env!.OPENCODE_SERVER_RECORD!, "");
    return { exitCode: 0, stdout: "", stderr: "" };
  },
};

// A server that an office before this one started: its process and its record
// are there, and no supervisor of this office knows it.
describe.skipIf(process.platform !== "linux")(
  "a server that no supervisor knows",
  () => {
    // Another revision than the one lookup() uses: no start adopts it.
    async function leaveServer(key: string): Promise<number> {
      const supervisor = new OpenCodeSupervisor({
        profileDir: openCodeProfilePaths(key).profileDir,
        launchEnv: envNow(),
        environmentRevision: "the office before",
        idleScheduler: {
          setTimeout: () => 1 as unknown as ReturnType<typeof setTimeout>,
          clearTimeout: () => {},
        },
      });
      const lease = await supervisor.acquire();
      lease.release();
      left.push(lease.pid);
      expect(alive(lease.pid)).toBe(true);
      return lease.pid;
    }

    for (const [kind, before] of DIRECTIONS)
      it(`${kind}: ends before the stop resolves, for both keys`, async () => {
        await before();
        const pids = [];
        for (const key of keys) pids.push(await leaveServer(key));
        setMemberSwitchPhase(alice, "held");
        await stopOpenCodeServers(keys);
        expect(pids.map(alive)).toEqual([false, false]);
      }, 20_000);

    // What the map of this office has for the key.
    const KNOWN = {
      "no supervisor": async () => {},
      "a supervisor with no server": async (key: string) => void lookup(key),
      // leaveServer replaces it, so the supervisor names a dead process.
      "a supervisor of a server that ended": async (key: string) =>
        void (await startOf(key)),
    };
    // MUTANTS: a check of the supervisor's own record only; of the file's
    // only when it has none; a failed stop that leaves the record empty.
    for (const [known, prepare] of Object.entries(KNOWN))
      for (const [how, run] of Object.entries(HELPERS))
        it(`${known}: a stop whose helper ${how} rejects until one ends it`, async () => {
          const [key] = keys;
          await prepare(key);
          const pid = await leaveServer(key);
          await withRun(run, async () => {
            for (const attempt of [1, 2]) {
              const failed = await stopOpenCodeServers([key]).then(
                () => "resolved",
                (error: Error) => error.message,
              );
              expect(failed, `attempt ${attempt}`).toContain(String(pid));
            }
          });
          expect(alive(pid)).toBe(true);
          await stopOpenCodeServers([key]);
          expect(alive(pid)).toBe(false);
        }, 20_000);

    // The helper then finds nothing to stop, and says so with no error.
    // MUTANT: a check of the file's record only.
    it("a server whose record file is gone rejects the stop, and the next one ends it", async () => {
      const [key] = keys;
      const pid = await startOf(key);
      rmSync(recordOf(key));
      await expect(stopOpenCodeServers([key])).rejects.toThrow(String(pid));
      expect(recordedPid(key)).toBe(pid);
      await stopOpenCodeServers([key]);
      expect(alive(pid)).toBe(false);
    }, 20_000);

    // The clock stands still, so a slow box cannot end the wait first.
    // MUTANT: no wait after the helper's answer.
    it("a server that ends just after its helper answered is a stop that worked", async () => {
      const [key] = keys;
      const pid = await leaveServer(key);
      const clock = spyOn(performance, "now").mockReturnValue(0);
      let late: Promise<unknown> | undefined;
      try {
        await withRun(
          async (argv, options) => {
            late = runHere(argv, options);
            return { exitCode: 0, stdout: "", stderr: "" };
          },
          () => stopOpenCodeServers([key]),
        );
      } finally {
        clock.mockRestore();
        await late;
      }
      expect(alive(pid)).toBe(false);
    }, 20_000);

    // The switch ends when the stop rejects, and the next start would adopt a
    // server that the other stop still ends.
    it("one failed stop rejects only after the stop of the other key has ended", async () => {
      const [failing, slow] = keys;
      const failingPid = await leaveServer(failing);
      const slowPid = await leaveServer(slow);
      const slowDir = openCodeProfilePaths(slow).profileDir;
      const reached = Promise.withResolvers<void>();
      const open = Promise.withResolvers<void>();
      await withRun(
        async (argv, options) => {
          if (options?.env?.OPENCODE_PROFILE_DIR !== slowDir)
            return HELPERS["empties the record"](argv, options);
          reached.resolve();
          await open.promise;
          return runHere(argv, options);
        },
        async () => {
          let settled = false;
          const stopped = stopOpenCodeServers(keys).then(
            () => "resolved",
            (error: Error) => error.message,
          );
          void stopped.then(() => (settled = true));
          try {
            expect(await within(reached.promise, 3_000)).toBeUndefined();
            // The failed stop writes its record back as its last step.
            const filed = () => readFileSync(recordOf(failing), "utf8");
            while (filed() !== "") await Bun.sleep(1);
            while (filed() === "") await Bun.sleep(5);
            await Bun.sleep(50);
            expect(settled).toBe(false);
          } finally {
            open.resolve();
          }
          const message = await stopped;
          expect(message).toContain(String(failingPid));
          expect(message).not.toContain(String(slowPid));
        },
      );
      expect([alive(failingPid), alive(slowPid)]).toEqual([true, false]);
    }, 20_000);

    it("with no profile folder or no record nothing runs and nothing is made", async () => {
      let runs = 0;
      await withRun(
        async (argv, options) => {
          runs++;
          return runHere(argv, options);
        },
        async () => {
          const [none, empty] = keys.map(
            (key) => openCodeProfilePaths(key).profileDir,
          );
          mkdirSync(empty, { recursive: true });
          await stopOpenCodeServers(keys);
          expect(existsSync(none)).toBe(false);
          expect(readdirSync(empty)).toEqual([]);
          expect(runs).toBe(0);
          // The same stop with a record there does run.
          writeFileSync(recordOf(keys[1]), "");
          await stopOpenCodeServers(keys);
          expect(runs).toBe(1);
        },
      );
    });

    // A go-on that did not finish has such a host, and its rerun must pass.
    it("a host that is not ready is left alone, and the stop after it ends the server", async () => {
      const [key] = keys;
      const pid = await leaveServer(key);
      forgetMemberHost(alice);
      await stopOpenCodeServers([key]);
      expect(alive(pid)).toBe(true);
      expect(await connectMemberHost(alice)).toBeTruthy();
      await stopOpenCodeServers([key]);
      expect(alive(pid)).toBe(false);
    }, 20_000);

    // holdMember decides what a runner that is gone means.
    it("a runner that is gone rejects the stop", async () => {
      const [key] = keys;
      await leaveServer(key);
      const { host } = iso.member;
      const { fs } = host;
      const lost = () => Promise.reject(new Error("runner gone"));
      Object.assign(host, {
        fs: { ...fs, exists: lost, readText: lost, mkdir: lost },
      });
      try {
        await withRun(lost, () =>
          expect(stopOpenCodeServers([key])).rejects.toThrow("runner gone"),
        );
      } finally {
        Object.assign(host, { fs });
      }
    }, 20_000);

    // Two servers on one profile write one database, and the record names only
    // the second. MUTANT: a start helper that does not look after its stop.
    it("a start whose helper cannot end it is refused, and the record still names it", async () => {
      const [key] = keys;
      const pid = await leaveServer(key);
      const preload = join(await root(), "no-signals.ts");
      writeFileSync(
        preload,
        `const kill = process.kill.bind(process);
process.kill = (pid, signal) =>
  signal === 0 || Math.abs(pid) !== ${pid} ? kill(pid, signal) : true;
`,
      );
      await withRun(
        (argv, options) =>
          runHere(
            argv.flatMap((arg) =>
              /\/start-server\.[jt]s$/.test(arg)
                ? ["--preload", preload, arg]
                : [arg],
            ),
            {
              ...options,
              env: {
                ...options?.env,
                ISOMUX_TEST_OPENCODE_STOP_GRACE_MS: "50",
              },
            },
          ),
        () =>
          expect(lookup(key).acquire()).rejects.toThrow(`Process ${pid} is`),
      );
      expect([alive(pid), recordedPid(key), launches()]).toEqual([
        true,
        pid,
        [pid],
      ]);
      const next = await startOf(key);
      expect([alive(pid), alive(next), launches()]).toEqual([
        false,
        true,
        [pid, next],
      ]);
    }, 20_000);

    // The record is in the member's own space, and its pid goes into a path
    // that the office reads. Each of these reaches a live process.
    it("a record with a malformed pid or port names no process", async () => {
      const [key] = keys;
      const pid = await leaveServer(key);
      const good = JSON.parse(readFileSync(recordOf(key), "utf8")) as object;
      await withRun(HELPERS["does not run"], async () => {
        for (const bad of [
          { pid: String(pid) },
          { pid: `../proc/${pid}` },
          { port: 0 },
          { port: "80" },
        ]) {
          writeFileSync(recordOf(key), JSON.stringify({ ...good, ...bad }));
          const result = await stopOpenCodeServers([key]).then(
            () => "resolved",
            (error: Error) => error.message,
          );
          expect([bad, result]).toEqual([bad, "resolved"]);
        }
        // The same record, well formed.
        writeFileSync(recordOf(key), JSON.stringify(good));
        await expect(stopOpenCodeServers([key])).rejects.toThrow(String(pid));
      });
    }, 20_000);
  },
);

describe("a supervisor whose stop failed", () => {
  async function failedStop(key: string): Promise<OpenCodeSupervisor> {
    const supervisor = lookup(key);
    await startOf(key);
    Object.assign(iso.member.host, {
      run: async () => ({ exitCode: 1, stdout: "", stderr: "failed" }),
    });
    try {
      await expect(stopOpenCodeServers([key])).rejects.toThrow();
    } finally {
      Object.assign(iso.member.host, { run: runHere });
    }
    expect(supervisor.isClosed).toBe(true);
    return supervisor;
  }

  it("stays closed while the switch runs, and takes a saved setting after it", async () => {
    const [key] = keys;
    const supervisor = await failedStop(key);
    const saved = [{ name: "saved-server" } as never];
    setMemberSwitchPhase(alice, "held");
    updateOpenCodeSupervisorSettings(key, envNow(), "rev", saved);
    expect(thrown(() => lookup(key))).toBeInstanceOf(AgentMovingError);
    expect([supervisor.isClosed, supervisor.mcpServers]).toEqual([true, []]);
    setMemberSwitchPhase(alice, null);
    updateOpenCodeSupervisorSettings(key, envNow(), "rev", saved);
    expect(supervisor.mcpServers).toEqual(saved);
    expect(lookup(key) === supervisor).toBe(true);
    const lease = await supervisor.acquire();
    lease.release();
  }, 20_000);

  // The stop of an idle server, and the one that a new revision asks for: the
  // supervisor stays open, and a server it lost would live through the switch.
  // MUTANT: a check of a stop for good only.
  const STOPS = {
    "an idle stop": (supervisor: OpenCodeSupervisor) => supervisor.shutdown(),
    "a replacement": (_: OpenCodeSupervisor, key: string) =>
      lookup(key, envNow(), "next").acquire(),
  };
  for (const [name, stop] of Object.entries(STOPS))
    it(`${name} whose helper empties the record writes it back and starts nothing beside`, async () => {
      const [key] = keys;
      const supervisor = lookup(key);
      const pid = await startOf(key);
      await withRun(
        (argv, options) =>
          options?.env?.OPENCODE_SERVER_ACTION === "stop"
            ? HELPERS["empties the record"](argv, options)
            : runHere(argv, options),
        () => expect(stop(supervisor, key)).rejects.toThrow(String(pid)),
      );
      expect([alive(pid), recordedPid(key), launches()]).toEqual([
        true,
        pid,
        [pid],
      ]);
      await stopOpenCodeServers([key]);
      expect(alive(pid)).toBe(false);
    }, 20_000);

  // MUTANT: stopInFlight that passes the stop's error on.
  it("an acquire during an idle stop that fails gets a server, and the only one", async () => {
    const [key] = keys;
    const supervisor = lookup(key);
    const pid = await startOf(key);
    const reached = Promise.withResolvers<void>();
    const open = Promise.withResolvers<void>();
    await withRun(
      async (argv, options) => {
        if (options?.env?.OPENCODE_SERVER_ACTION !== "stop")
          return runHere(argv, options);
        reached.resolve();
        await open.promise;
        return HELPERS["does not run"](argv, options);
      },
      async () => {
        const stopped = supervisor.shutdown().then(
          () => "resolved",
          (error: Error) => error.message,
        );
        await reached.promise;
        const acquired = supervisor.acquire();
        open.resolve();
        const lease = await acquired;
        // The start helper adopts the server or replaces it: not asserted,
        // since a changed network address of the box alone replaces it.
        expect(launches().filter(alive)).toEqual([lease.pid]);
        lease.release();
        expect(await stopped).toContain(String(pid));
      },
    );
  }, 20_000);

  // What starts now would outlive the office.
  it("is not opened again while the office stops, and none is made", async () => {
    const [closed, other] = keys;
    const supervisor = await failedStop(closed);
    const stopping = spyOn(serverStop, "serverStopping").mockReturnValue(true);
    try {
      for (const key of [closed, other])
        expect(thrown(() => lookup(key))).toBeInstanceOf(
          OpenCodeSupervisorClosedError,
        );
      expect(supervisor.isClosed).toBe(true);
      stopping.mockReturnValue(false);
      const open = lookup(other);
      stopping.mockReturnValue(true);
      expect(lookup(other) === open).toBe(true);
    } finally {
      stopping.mockRestore();
    }
  }, 20_000);
});

it("a conversation read after the change asks for the server of the new host", async () => {
  switchOff();
  // The member's runner says that their profile holds the session.
  const { runEntry } = iso.member.host;
  Object.assign(iso.member.host, {
    runEntry: async (name: string, input: unknown) =>
      name === "opencode-inspect" ? "durable" : runEntry(name, input),
  });
  const asked: (string | undefined)[] = [];
  const backend = createOpenCodeBackend({
    supervisorForEnvironment: (key, env, revision) => {
      const supervisor = openCodeSupervisorForEnvironment(key, env, revision);
      asked.push(supervisor.hostMember);
      // It answers no read, and says which one was asked.
      Object.assign(supervisor, {
        acquire: async () => {
          throw new Error(
            supervisor.isClosed ? "closed" : `of ${supervisor.hostMember}`,
          );
        },
      });
      return supervisor;
    },
  });
  const read = () =>
    backend
      .getSessionMessages("ses_kept", iso.home, {
        cwd: iso.home,
        modelFamily: "fake/m",
        environmentKey: keys[0],
        environmentRevision: "rev",
        env: envNow(),
      } as never)
      .then(
        () => "read",
        (error: Error) => error.message,
      );
  expect(await read()).toBe("of undefined");
  await switchOn();
  // The member's host holds the profile; the switch closed the old server.
  await stopOpenCodeServers(keys);
  // MUTANT: bindSession that returns any binding it has ("closed").
  expect(await read()).toBe(`of ${alice}`);
  expect(asked).toEqual([undefined, alice]);
});
