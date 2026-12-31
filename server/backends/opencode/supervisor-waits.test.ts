// Who waits for the shared OpenCode server (task 20832b49). A caller of
// waitUntilCurrent needs the server with its new key, so new turns must not
// overtake it, or it waits for ever. And the queue watchdog's look at the
// server: describe() and replace(). Real server processes, no provider.

import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { localAgentHost, setOfficeAgentHost } from "../../agent-host.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import {
  alive,
  manualIdleScheduler,
} from "../../test-support/opencode-server-process.ts";
import { settle } from "../../test-support/settle.ts";
import {
  OpenCodeSupervisor,
  type OpenCodeLease,
  type OpenCodeTurnEntry,
} from "./supervisor.ts";
import {
  gateServerRuns,
  root,
  stopSupervisors,
  supervisors,
} from "./supervisor-fixture.ts";

afterEach(async () => {
  setOfficeAgentHost(localAgentHost);
  await stopSupervisors();
});

async function setup() {
  const path = await root();
  const { binary } = await makeHealthOnlyBinary(path);
  const env = (key: string) => ({
    OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
    S4_ENV_CANARY: key,
  });
  const supervisor = new OpenCodeSupervisor({
    profileDir: join(path, "profile"),
    serverCwd: path,
    config: { share: "disabled" },
    launchEnv: env("member-key"),
    // The server stops only where a case stops it.
    idleScheduler: manualIdleScheduler().scheduler,
    binary,
  });
  supervisors.push(supervisor);
  // The key changes, as at a move to the office sign-in.
  let keys = 0;
  const changeKey = () =>
    supervisor.updateSettings(env(`key-${++keys}`), `revision-${keys}`, []);
  const running = async (entry?: OpenCodeTurnEntry) => {
    const lease = await supervisor.acquire();
    await lease.beginTurn(entry);
    return lease;
  };
  return { supervisor, changeKey, running };
}

// What a promise did so far, read after everything that could settle it ran.
function watch(promise: Promise<unknown>) {
  const w = { state: "waiting" as "waiting" | "done" | "failed", promise };
  promise.then(
    () => (w.state = "done"),
    () => (w.state = "failed"),
  );
  return w;
}

const end = (lease: OpenCodeLease) => {
  lease.endTurn();
  lease.release();
};

describe("a caller that waits for the server with its new key", () => {
  // The cause of GitHub #134 as far as the code shows it: turns that overlap
  // keep the old server busy without a gap.
  it("is not overtaken by new turns: they wait with it, then run on the new server", async () => {
    const { supervisor, changeKey, running } = await setup();
    const first = await running();
    const oldPid = first.pid;
    changeKey();
    const waiter = watch(supervisor.waitUntilCurrent());

    const lease = await supervisor.acquire();
    const waits: boolean[] = [];
    const turn = watch(lease.beginTurn({ onWait: (on) => waits.push(on) }));
    await settle();
    expect(turn.state, "the new turn waits").toBe("waiting");
    expect(waits).toEqual([true]);
    expect(waiter.state).toBe("waiting");
    expect(alive(oldPid), "the running turn is not cut").toBe(true);

    first.endTurn();
    await waiter.promise;
    await turn.promise;
    expect(waits).toEqual([true, false]);
    expect(alive(oldPid)).toBe(false);
    expect(lease.pid).not.toBe(oldPid);
    expect(lease.replacementPending).toBe(false);
    first.release();
    end(lease);
  }, 20_000);

  it("is not waited for by a turn the engine runs already", async () => {
    const { supervisor, changeKey, running } = await setup();
    const first = await running();
    changeKey();
    const waiter = watch(supervisor.waitUntilCurrent());
    const engine = await supervisor.acquire();
    await engine.beginTurn({ running: true });
    expect(engine.pid).toBe(first.pid);
    expect(waiter.state).toBe("waiting");
    end(engine);
    end(first);
    await waiter.promise;
  }, 20_000);

  it("frees the server of a new turn whose wait is aborted: the turn does not count", async () => {
    const { supervisor, changeKey, running } = await setup();
    const first = await running();
    changeKey();
    const waiter = watch(supervisor.waitUntilCurrent());
    const lease = await supervisor.acquire();
    const stop = new AbortController();
    const turn = watch(lease.beginTurn({ signal: stop.signal }));
    await settle();
    expect(turn.state).toBe("waiting");
    stop.abort();
    await expectRejection(turn.promise, /./);
    // Neither a turn nor a hold of it is left, so the last turn's end
    // replaces the server.
    expect(supervisor.describe()).toMatchObject({ holds: 0 });
    expect(supervisor.describe().turns).toHaveLength(1);
    first.endTurn();
    await waiter.promise;
    lease.release();
    first.release();
  }, 20_000);

  it("holds nobody once it is gone: the turns that wait with it go on at once, on the old server", async () => {
    const { supervisor, changeKey, running } = await setup();
    const first = await running();
    changeKey();
    const gone = new AbortController();
    const stays = new AbortController();
    const waiters = [gone, stays].map(({ signal }) =>
      watch(supervisor.waitUntilCurrent({ signal }).catch(() => {})),
    );
    const lease = await supervisor.acquire();
    const turn = watch(lease.beginTurn());
    await settle();
    gone.abort();
    await waiters[0].promise;
    await settle();
    expect(turn.state, "another caller still waits").toBe("waiting");
    stays.abort();
    await waiters[1].promise;
    await turn.promise;
    expect(lease.pid).toBe(first.pid);
    end(lease);
    end(first);
  }, 20_000);
});

// A session that closes while its turn still enters the server: nothing ends
// that turn later, and one that counted for ever kept the server from each
// replacement until the office restarted.
it("a lease released while its turn enters the server leaves no turn behind", async () => {
  const { supervisor, changeKey } = await setup();
  const lease = await supervisor.acquire();
  const oldPid = lease.pid;
  const turn = lease.beginTurn();
  end(lease);
  await turn;
  expect(supervisor.describe()).toMatchObject({ holds: 0, turns: [] });
  // A turn that only the counter holds is not in that list: the next caller
  // must still get a new server.
  changeKey();
  const next = await supervisor.acquire();
  expect(next.replacementPending).toBe(false);
  expect(next.pid).not.toBe(oldPid);
  next.release();
}, 20_000);

describe("a replacement that fails", () => {
  it("releases the turns that waited: each one tries for itself", async () => {
    const runs = gateServerRuns();
    const { supervisor, changeKey, running } = await setup();
    const first = await running();
    changeKey();
    const waiter = watch(supervisor.waitUntilCurrent());
    const lease = await supervisor.acquire();
    const turn = watch(lease.beginTurn());
    await settle();
    expect(turn.state).toBe("waiting");
    runs.failStarts();
    first.endTurn();
    await waiter.promise;
    // Its own start fails too, and says so; it does not wait again.
    await expectRejection(turn.promise, /./);
    lease.release();
    first.release();
  }, 20_000);
});

describe("the watchdog's look at the server", () => {
  it("describes the turns with their owner and progress, and who waits, and leaves a server alone while one of them makes progress", async () => {
    const { supervisor, changeKey, running } = await setup();
    const before = Date.now();
    const agent = await running({
      owner: { kind: "agent", id: "agent-1" },
      progressing: () => true,
    });
    const run = await running({
      owner: { kind: "schedule" },
      progressing: () => false,
    });
    expect(supervisor.describe()).toMatchObject({
      stale: false,
      waiters: 0,
      turns: [
        { owner: { kind: "agent", id: "agent-1" }, progressing: true },
        { owner: { kind: "schedule" }, progressing: false },
      ],
    });
    expect(supervisor.describe().startedAt).toBeGreaterThanOrEqual(before);
    expect(await supervisor.replace({ olderThan: Date.now() + 1 })).toBe(
      "in_use",
    );
    expect(alive(agent.pid)).toBe(true);
    changeKey();
    const waiter = supervisor.waitUntilCurrent();
    expect(supervisor.describe()).toMatchObject({ stale: true, waiters: 1 });
    end(run);
    end(agent);
    await waiter;
    expect(supervisor.describe()).toMatchObject({
      stale: false,
      waiters: 0,
      turns: [],
    });
  }, 20_000);

  it("replaces a server whose turns stand still, and wakes who waited for it", async () => {
    const { supervisor, changeKey, running } = await setup();
    const stuck = await running({ progressing: () => false });
    const oldPid = stuck.pid;
    changeKey();
    const waiter = watch(supervisor.waitUntilCurrent());
    const olderThan = Date.now();
    await Bun.sleep(2);
    expect(await supervisor.replace({ olderThan })).toBe("replaced");
    expect(alive(oldPid)).toBe(false);
    // The stuck turn never ends: only the replacement can wake the waiter.
    await waiter.promise;
    expect(supervisor.describe().startedAt).toBeGreaterThan(olderThan);

    // A second agent that got stuck at the same time finds it done.
    const newPid = stuck.pid;
    expect(newPid).not.toBe(oldPid);
    expect(await supervisor.replace({ olderThan })).toBe("newer");
    expect(alive(newPid)).toBe(true);
    end(stuck);
  }, 30_000);

  it("treats a server that an earlier office started as older than every attempt", async () => {
    const { supervisor, running } = await setup();
    const lease = await running();
    const adopter = new OpenCodeSupervisor({
      profileDir: supervisor.profileDir,
      serverCwd: join(supervisor.profileDir, ".."),
      config: { share: "disabled" },
      launchEnv: {
        OPENCODE_CONFIG_DIR: join(
          supervisor.profileDir,
          "..",
          "member-opencode",
        ),
        S4_ENV_CANARY: "member-key",
      },
      idleScheduler: manualIdleScheduler().scheduler,
      binary: join(supervisor.profileDir, "..", "health-only-opencode"),
    });
    supervisors.push(adopter);
    const adopted = await adopter.acquire();
    expect(adopted.pid, "the same process").toBe(lease.pid);
    expect(adopter.describe().startedAt).toBe(0);
    adopted.release();
    end(lease);
  }, 20_000);

  it("fails, and starts nothing, once the supervisor closed", async () => {
    const { supervisor, running } = await setup();
    const lease = await running();
    const { pid } = lease;
    end(lease);
    await supervisor.close();
    expect(await supervisor.replace({ olderThan: Date.now() + 1 })).toBe(
      "failed",
    );
    expect(alive(pid)).toBe(false);
    expect(supervisor.hasServer).toBe(false);
  }, 20_000);
});
