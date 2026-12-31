// The app work of the office start has one limit (task 5b6c710b): the updater
// waits 90 s for GET /readyz, and the first start after an old release restarts
// every running app.
//
// The real supervisor and host run over a fake `systemctl` on PATH
// (fake-systemctl.ts), through the real office start. The one statement at the
// end of each case: every app that should run holds the environment (address,
// token, secrets) that its files have now, and no other app runs.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { officeAppCallsClosed } from "../app-call-limit.ts";
import { appRegistry } from "../app-registry.ts";
import { appSecretsDir } from "../app-secrets.ts";
import { createAppSupervisor, type AppSupervisor } from "../app-supervisor.ts";
import { appTokens } from "../app-tokens.ts";
import { STATE_ROOT } from "../config.ts";
import { LOCKDOWN_APPS_FILE, LOCKDOWN_WAITING_APPS_FILE } from "../lockdown.ts";
import { APP_BOOT_TIMING, type AppBootTiming } from "../office-apps.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { registerApp, anAgentToken } from "./app-host-test-kit.ts";
import { installFakeSystemctl, type FakeSystemctl } from "./fake-systemctl.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { waitFor } from "./process-markers.ts";

let server: TestServer | null = null;
let systemd: FakeSystemctl;
beforeEach(() => {
  systemd = installFakeSystemctl();
});
afterEach(async () => {
  systemd.resume();
  await server?.stop();
  server = null;
  systemd.dispose();
});

const SOON = { firstMs: 100, askMs: 100, stuckMs: [200] };
// The boot's own limits, with the later pass soon after the port opens.
const LONG: AppBootTiming = { ...APP_BOOT_TIMING, later: SOON };
const SHORT: AppBootTiming = {
  limitMs: 1_500,
  stopWaitMs: 1_000,
  laterLimitMs: 10_000,
  later: SOON,
};

// Each boot has a supervisor of its own, as each office process does.
const newSupervisor = () => createAppSupervisor();
let supervisor: AppSupervisor;
const unit = (name: string) => supervisor.unitName(name);

async function officeWith(names: readonly string[], timing: AppBootTiming) {
  const startServer = {
    appSupervisor: (supervisor = newSupervisor()),
    appBootTiming: timing,
  };
  const first = (server = await startTestServer({ startServer }));
  const { rawSessionId } = await first.seedOwner("Morgan");
  const token = await anAgentToken(first);
  for (const name of names) await registerApp(first, token, name);
  for (const name of names) expect(systemd.starts(unit(name))).toBe(1);
  return {
    rawSessionId,
    // Stops the office, runs `meanwhile`, and starts it again.
    async restart(meanwhile: () => void) {
      const beforeBoot = () => {
        startServer.appSupervisor = supervisor = newSupervisor();
        meanwhile();
      };
      return (server = await server!.restart({ beforeBoot }));
    },
  };
}

// The apps have no secrets files, and their processes started without them.
function noSecretsYet() {
  rmSync(appSecretsDir(STATE_ROOT), { recursive: true, force: true });
  for (const { name } of appRegistry.list())
    systemd.olderThan(unit(name), "ISOMUX_APP_PROXY_SECRET=");
}

// The files of a release from before the apps' secrets files and their run
// intent, with one app whose token file is wrong and one whose unit has an
// address that the office does not have.
function oldRelease(over: { token?: string; address?: string } = {}) {
  noSecretsYet();
  editApps((app) => delete app.shouldRun);
  if (over.token)
    writeFileSync(
      join(STATE_ROOT, "apps", "units", `${over.token}.env`),
      "ISOMUX_APP_TOKEN=wrong\n",
    );
  if (over.address) {
    const path = join(systemd.unitDir, unit(over.address));
    const old = readFileSync(path, "utf8");
    writeFileSync(
      path,
      old.replace(
        "[Service]\n",
        '[Service]\nEnvironment="ISOMUX_APP_URL=https://old.example"\n',
      ),
    );
    expect(readFileSync(path, "utf8")).not.toBe(old);
  }
}

function editApps(edit: (app: Record<string, unknown>) => void) {
  const path = join(STATE_ROOT, "apps", "apps.json");
  const file = JSON.parse(readFileSync(path, "utf8")) as {
    apps: Record<string, unknown>[];
  };
  file.apps.forEach(edit);
  writeFileSync(path, JSON.stringify(file));
}

const readyz = async () => (await server!.http("/readyz")).status;

async function states(rawSessionId: string): Promise<Record<string, string>> {
  const res = await server!.http("/api/apps", { rawSessionId });
  expect(res.status).toBe(200);
  const apps = (await res.json()) as { name: string; state: string }[];
  return Object.fromEntries(apps.map((app) => [app.name, app.state]));
}

const press = (rawSessionId: string, name: string, verb: string) =>
  server!.http(`/api/apps/${name}/${verb}`, {
    method: "POST",
    headers: { Origin: server!.baseUrl },
    rawSessionId,
  });

const active = (names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, systemd.active(unit(name))]));
const all = (names: readonly string[], state: string) =>
  Object.fromEntries(names.map((name) => [name, state]));

// Runs, with the environment that its files have now: a secrets file with the
// proxy secret, and a token that verifies.
function current(name: string): boolean {
  const held = systemd.held(unit(name));
  const token = supervisor.readToken(name);
  return (
    systemd.active(unit(name)) === "active" &&
    held === systemd.wanted(unit(name)) &&
    held.includes("ISOMUX_APP_PROXY_SECRET=") &&
    !held.includes("https://old.example") &&
    token !== null &&
    held.includes(token) &&
    appTokens.matches(name, token)
  );
}
async function expectCurrent(names: readonly string[], ms = 20_000) {
  await waitFor(() => names.every(current), ms);
  expect(names.filter((name) => !current(name))).toEqual([]);
}

const isAsk = (call: string) =>
  /^--user show .*Version/.test(call) && !call.includes("isomux-app");

describe("the first start after an old release", () => {
  const NAMES = ["one", "two", "three", "four", "five"];

  // MUTANTS: a restart that waits (dies: no old process is left when the port
  // opens); a queued restart that reads "stopped" (dies: two or three holds an
  // old address or token, or a run intent is false).
  it("opens the port before apps that ignore SIGTERM have stopped, and each one then holds its new environment", async () => {
    const o = await officeWith(NAMES, LONG);
    await o.restart(() => {
      oldRelease({ token: "two", address: "three" });
      for (const name of NAMES) systemd.slowStop(unit(name), 6);
    });

    // Their old processes are still there, asked to stop.
    expect(active(NAMES)).toEqual(all(NAMES, "deactivating"));
    expect(NAMES.map((name) => systemd.starts(unit(name)))).toEqual(
      NAMES.map(() => 1),
    );
    expect(await readyz()).toBe(200);
    expect(await states(o.rawSessionId)).toEqual(all(NAMES, "starting"));

    await expectCurrent(NAMES);
    expect(NAMES.map((name) => appRegistry.get(name)?.shouldRun)).toEqual(
      NAMES.map(() => true),
    );
    // Nothing was cut: no later pass, so no second restart.
    expect(NAMES.map((name) => systemd.starts(unit(name)))).toEqual(
      NAMES.map(() => 2),
    );
  }, 60_000);
});

describe("a systemctl that hangs and ignores SIGTERM", () => {
  const NAMES = ["one", "two", "three"];

  // MUTANTS: SIGTERM at the end of a call's time (dies: the start takes as long
  // as the hang); a call after the end (dies on the calls); no later pass (dies
  // on the environment); a pass that keeps the calls closed (dies on the stop).
  it("costs the start its limit at most, holds no request, and the work is done when it answers", async () => {
    const o = await officeWith(NAMES, SHORT);
    let from = 0;
    await o.restart(() => {
      oldRelease({ token: "two", address: "three" });
      systemd.hang();
      from = performance.now();
    });
    expect(performance.now() - from).toBeLessThan(15_000);
    expect(await readyz()).toBe(200);
    expect(officeAppCallsClosed()).toBe(true);

    // Only the question that holds nobody is asked now.
    const before = systemd.calls().length;
    expect(await states(o.rawSessionId)).toEqual(all(NAMES, "unknown"));
    expect((await press(o.rawSessionId, "one", "stop")).ok).toBe(false);
    await waitFor(() => systemd.calls().length > before, 10_000);
    const since = systemd.calls().slice(before);
    expect(since.length).toBeGreaterThan(0);
    expect(since.filter((call) => !isAsk(call))).toEqual([]);
    expect(NAMES.map((name) => systemd.starts(unit(name)))).toEqual([1, 1, 1]);

    systemd.resume();
    await expectCurrent(NAMES);
    // The last work of a pass, after the restarts.
    const intents = () => NAMES.map((name) => appRegistry.get(name)?.shouldRun);
    await waitFor(() => intents().every(Boolean), 10_000);
    expect(intents()).toEqual([true, true, true]);
    expect((await press(o.rawSessionId, "one", "stop")).status).toBe(200);
    expect(systemd.active(unit("one"))).toBe("inactive");
  }, 60_000);

  // The files are written, and then no restart answers: the next look at the
  // files finds nothing to do.
  // MUTANTS: the later pass forgets what ran (dies: one, two and three hold the
  // old secrets); it restarts what ran with no look at the record (dies: given
  // starts again); it starts what did not run (dies: rests).
  it("that starts at the first restart leaves no app with old secrets", async () => {
    // Time for all the files before the first restart.
    const timing = { ...SHORT, limitMs: 3_000 };
    const o = await officeWith([...NAMES, "given", "rests"], timing);
    // It ended by itself: its record still says that it should run.
    supervisor.stop("rests");
    expect(appRegistry.get("rests")?.shouldRun).toBe(true);
    await o.restart(() => {
      noSecretsYet();
      systemd.hang("restart");
    });
    // The enabling condition: the new files are there, the old processes too.
    expect(systemd.wanted(unit("one"))).toContain("ISOMUX_APP_PROXY_SECRET=");
    expect(NAMES.map((name) => systemd.starts(unit(name)))).toEqual([1, 1, 1]);
    expect(NAMES.filter(current)).toEqual([]);
    appRegistry.update("given", { shouldRun: false });

    systemd.resume();
    await expectCurrent(NAMES);
    expect(systemd.starts(unit("given"))).toBe(1);
    expect([systemd.starts(unit("rests")), active(["rests"])]).toEqual([
      1,
      { rests: "inactive" },
    ]);
  }, 60_000);

  // MUTANT: a start that the limit refused is dropped as one that failed.
  it("does not lose the apps that a lock stopped", async () => {
    const o = await officeWith(NAMES, SHORT);
    for (const name of NAMES) supervisor.stop(name);
    await o.restart(() => {
      writeFileSync(
        join(STATE_ROOT, LOCKDOWN_APPS_FILE),
        JSON.stringify(NAMES),
      );
      systemd.hang("start");
    });
    expect(await readyz()).toBe(200);
    expect(active(NAMES)).toEqual(all(NAMES, "inactive"));

    systemd.resume();
    await expectCurrent(NAMES);
    for (const file of [LOCKDOWN_APPS_FILE, LOCKDOWN_WAITING_APPS_FILE])
      expect(existsSync(join(STATE_ROOT, file))).toBe(false);
  }, 60_000);

  // MUTANT: stop() leaves the later pass (dies: calls after the stop), or the
  // closed state (dies: the next office of this process is refused).
  it("ends with the office", async () => {
    const o = await officeWith(["one"], SHORT);
    await o.restart(() => systemd.hang());
    expect(officeAppCallsClosed()).toBe(true);
    await server!.stop();
    server = null;
    expect(officeAppCallsClosed()).toBe(false);
    // A question that was on its way is written down, and still hangs.
    await Bun.sleep(300);
    const before = systemd.calls().length;
    systemd.resume();
    await Bun.sleep(1_000);
    expect(systemd.calls().slice(before)).toEqual([]);
  }, 60_000);
});

// A new machine, where each app needs its unit, its enable and its start.
describe("more work than one limit holds", () => {
  const NAMES = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"];
  // Three installs at most in one limit, and only an install is slow: a limit
  // that cuts the files of a pass may restart an app that runs once more.
  const TIMING = { ...SHORT, limitMs: 2_400, laterLimitMs: 2_400 };
  const ENABLE_S = 0.7;

  // MUTANT: each pass begins again at the first app (dies: the last ones never
  // run).
  it("goes on in later passes until each app runs, and starts each one once", async () => {
    const o = await officeWith(NAMES, TIMING);
    await o.restart(() => {
      systemd.wipe();
      rmSync(join(STATE_ROOT, "apps", "units"), {
        recursive: true,
        force: true,
      });
      systemd.delay("enable", ENABLE_S);
    });
    expect(await readyz()).toBe(200);
    // The enabling conditions: work is left, and systemd did answer.
    expect(NAMES.filter(current).length).toBeLessThan(NAMES.length);
    expect(officeAppCallsClosed()).toBe(false);

    await expectCurrent(NAMES, 40_000);
    expect(NAMES.map((name) => systemd.starts(unit(name)))).toEqual(
      NAMES.map(() => 1),
    );
  }, 90_000);
});

// The passes of the boot are advisory: what they cannot read costs the apps,
// never the office.
describe("a boot that cannot read the apps", () => {
  // MUTANTS: a read of the boot, or its wait for the stops, has no catch.
  it("starts the office when the registry is corrupt", async () => {
    const o = await officeWith(["one"], SHORT);
    await o.restart(() =>
      writeFileSync(join(STATE_ROOT, "apps", "apps.json"), "{"),
    );
    expect(await readyz()).toBe(200);
    expect(systemd.starts(unit("one"))).toBe(1);
  }, 60_000);

  it("starts the office when the supervisor cannot say which apps run", async () => {
    const o = await officeWith(["one"], SHORT);
    let asked = 0;
    await o.restart(() => {
      supervisor.states = () => {
        asked++;
        throw new Error("no states");
      };
    });
    expect(asked).toBeGreaterThan(0);
    expect(await readyz()).toBe(200);
    expect(systemd.active(unit("one"))).toBe("active");
  }, 60_000);
});

describe("an app that may not run", () => {
  // A reboot of the machine started its enabled unit, after its owner lost the
  // right to run apps.
  async function barred(timing: AppBootTiming, meanwhile: () => void) {
    const o = await officeWith(["barred"], timing);
    await server!.seedMember("Max");
    appRegistry.update("barred", {
      owner: { userId: getUserByName("Max")!.id, username: "Max" },
    });
    const pack = { areas: { logs: "read" }, agentCeiling: "office" } as const;
    expect(updateUserById(getUserByName("Max")!.id, { pack }).ok).toBe(true);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      await o.restart(() => {
        errors.mockClear();
        meanwhile();
      });
      const named = errors.mock.calls.filter((line) =>
        line.map(String).join(" ").includes("barred"),
      );
      return named.length > 0;
    } finally {
      errors.mockRestore();
    }
  }

  // MUTANT: the port opens with its stop only queued.
  it("is at rest when the port opens, and no line names it", async () => {
    const named = await barred(LONG, () => systemd.slowStop(unit("barred"), 2));
    expect([systemd.active(unit("barred")), named]).toEqual([
      "inactive",
      false,
    ]);
  }, 60_000);

  // MUTANT: the wait ends with no line.
  it("does not hold the port for longer than the wait, and a line names it", async () => {
    const named = await barred(SHORT, () =>
      systemd.slowStop(unit("barred"), 8),
    );
    expect([systemd.active(unit("barred")), named]).toEqual([
      "deactivating",
      true,
    ]);
  }, 60_000);

  // MUTANTS: the cut has no line; the later pass leaves out the stops.
  it("is named when systemd does not answer, and stops when it does", async () => {
    const named = await barred(SHORT, () => systemd.hang());
    expect([systemd.active(unit("barred")), named]).toEqual(["active", true]);
    systemd.resume();
    await waitFor(() => systemd.active(unit("barred")) !== "active", 15_000);
    expect(systemd.active(unit("barred"))).toBe("inactive");
    expect(systemd.starts(unit("barred"))).toBe(1);
  }, 60_000);
});
