// The OpenCode server of a member whose own OS user is switched on or off
// (task 9666533c): one server serves one host. No supervisor is made while
// the switch runs, one of the host before is closed and replaced at its next
// use, and an env of the host before starts nothing on the new one.
// The hold that ends the members' calls is in member-switch-work.test.ts.
//
// The hosts are the stand-ins of member-host-fixture.ts, and both run the
// helper here, so a server is a real process of this test's user.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  localAgentHost,
  tagMemberEnv,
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
import { createMember, deleteUserById } from "../../users.ts";
import { openCodeProfileKey } from "./access.ts";
import { createOpenCodeBackend } from "./adapter.ts";
import { openCodeProfilePaths } from "./profile-paths.ts";
import {
  awaitOpenCodeServerSettings,
  openCodeSupervisorForEnvironment,
  OpenCodeSupervisorClosedError,
  reloadOpenCodeServer,
  stopOpenCodeServers,
  updateOpenCodeSupervisorSettings,
} from "./supervisor.ts";
import { NO_GEMINI, root, stopSupervisors } from "./supervisor-fixture.ts";

let iso: IsolatedMember;
let alice: string;
let keys: string[];
let binary: string;
let made = 0;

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
  ({ binary } = await makeHealthOnlyBinary(await root()));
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
  // MUTANTS: a stop that trusts its helper; a stop that forgets the server
  // before it ended; a lookup that gives the one that waits for its stop.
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
        expect(lookup(key)).not.toBe(old);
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
