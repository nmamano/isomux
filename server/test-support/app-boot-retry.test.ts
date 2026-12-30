// The retries of failed apps after a boot of the machine (task f9b2ea68),
// through the real office boot and stop.
//
// systemd starts the enabled apps before the network works, and gives up on
// one that needs it. The supervisor is the harness's fake, carried across the
// office's restart: the machine rebooted, systemd gave up on some apps, and
// then the office started. The clock is the office's own seam.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setAgentMovePhase } from "../agent-host-work.ts";
import type { AppBootRetrySeams } from "../app-boot-retry.ts";
import { isolationChanging, setAppIsolated } from "../app-isolation.ts";
import { appRegistry } from "../app-registry.ts";
import { appReloadRequestedAt } from "../app-revision.ts";
import { lockOfficeNow, resetOfficeLockGate } from "../office-lock-gate.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AppState } from "../../shared/contract-shapes.ts";
import { anAgentToken, registerApp } from "./app-host-test-kit.ts";
import type { FakeAppSupervisor } from "./fake-app-supervisor.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const MINUTE = 60_000;

let server: TestServer | null = null;
let movingAgent: string | null = null;
afterEach(async () => {
  resetOfficeLockGate();
  if (movingAgent) setAgentMovePhase(movingAgent, null);
  movingAgent = null;
  await server?.stop();
  server = null;
});

// A clock that moves only when a test moves it. `at` counts from the start of
// the office.
class Clock implements AppBootRetrySeams {
  at = 0;
  private timers = new Set<{ due: number; run: () => void }>();
  constructor(public uptime = 0) {}
  uptimeMs = () => this.uptime;
  after = (ms: number, run: () => void) => {
    const timer = { due: this.at + ms, run };
    this.timers.add(timer);
    return () => void this.timers.delete(timer);
  };
  goTo(at: number): void {
    for (;;) {
      const next = [...this.timers]
        .filter((t) => t.due <= at)
        .sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      this.timers.delete(next);
      this.at = next.due;
      next.run();
    }
    this.at = at;
  }
}

const set = (sup: FakeAppSupervisor, name: string, state: AppState) =>
  sup.setRuntime(name, { state, restartCount: 0 });
const stateOf = (sup: FakeAppSupervisor, name: string) =>
  sup.states([name]).get(name)?.state;

// The apps that something started since the last call, in a fixed order.
function started(sup: FakeAppSupervisor): string[] {
  const names = sup.calls
    .filter((c) => /^(?:install|reinstall|start|restart):/.test(c))
    .map((c) => c.split(":")[1]!);
  sup.calls.length = 0;
  return names.sort();
}

// An office with these apps, each running.
async function officeWith(names: readonly string[], clock: Clock) {
  const srv = (server = await startTestServer({
    startServer: { appBootRetry: clock },
  }));
  const { rawSessionId } = await srv.seedOwner("Morgan");
  const token = await anAgentToken(srv);
  for (const name of names) await registerApp(srv, token, name);
  return { srv, rawSessionId, sup: srv.appSupervisor };
}

const stop = async (srv: TestServer, rawSessionId: string, name: string) => {
  const res = await srv.http(`/api/apps/${name}/stop`, {
    method: "POST",
    headers: { Origin: srv.baseUrl },
    rawSessionId,
  });
  expect(res.status).toBe(200);
};

describe("after a boot of the machine", () => {
  // MUTANTS: the series not wired (dies: nothing is started); no shouldRun,
  // archived or ranBeforeMove check (dies: resting, shelved, moved);
  // shouldRun must be true (dies: early is not started); any state, or also
  // starting or stopped (dies: live, looping, done); one try only, or the
  // failed apps read once for all tries (dies at 3 min); no process mark
  // (dies: the reload request).
  it("a failed app that should run is started again after 1, 3 and 10 minutes, and no other app", async () => {
    const clock = new Clock();
    const names = [
      "net",
      "broken",
      "given-up",
      "early",
      "resting",
      "shelved",
      "moved",
      "live",
      "looping",
      "done",
    ];
    const o = await officeWith(names, clock);
    await stop(o.srv, o.rawSessionId, "resting");
    // Its record is from before Archive cleared the run intent.
    appRegistry.update("shelved", { archived: true });

    // The machine boots. A command that is really broken fails at each start.
    const failed = ["net", "broken", "given-up", "resting", "shelved"];
    for (const name of failed) set(o.sup, name, "failed");
    set(o.sup, "looping", "starting");
    set(o.sup, "done", "stopped");
    // systemd does not answer for it yet, so the boot cannot give its old
    // record a run intent.
    set(o.sup, "early", "unknown");
    const restart = o.sup.restart;
    o.sup.restart = (name) => {
      restart(name);
      if (name === "broken" || name === "given-up") set(o.sup, name, "failed");
    };
    started(o.sup);
    const srv = (server = await o.srv.restart({
      beforeBoot: () => {
        const file = join(o.srv.stateRoot, "apps", "apps.json");
        const raw = JSON.parse(readFileSync(file, "utf8")) as {
          apps: { name: string; shouldRun?: boolean }[];
        };
        delete raw.apps.find((app) => app.name === "early")!.shouldRun;
        writeFileSync(file, JSON.stringify(raw));
      },
    }));
    set(o.sup, "early", "failed");
    set(o.sup, "moved", "failed");
    appRegistry.update("moved", { ranBeforeMove: true });

    // The enabling conditions: the boot itself started none of them.
    expect(started(o.sup)).toEqual([]);
    expect(failed.map((name) => stateOf(o.sup, name))).toEqual(
      failed.map(() => "failed"),
    );
    expect(appRegistry.get("early")!.shouldRun).toBeUndefined();
    expect(appRegistry.get("resting")!.shouldRun).toBe(false);
    expect(appRegistry.get("shelved")!.shouldRun).toBe(true);
    const reloadBefore = appReloadRequestedAt("net") ?? 0;

    clock.goTo(MINUTE - 1);
    expect(started(o.sup)).toEqual([]);
    clock.goTo(MINUTE);
    expect(started(o.sup)).toEqual(["broken", "early", "given-up", "net"]);
    expect(stateOf(o.sup, "net")).toBe("running");
    // An open widget of the app loads the new process.
    expect(appReloadRequestedAt("net") ?? 0).toBeGreaterThan(reloadBefore);

    // A member stops one between two tries. systemd keeps a failed unit
    // failed after a stop.
    await stop(srv, o.rawSessionId, "given-up");
    set(o.sup, "given-up", "failed");
    clock.goTo(3 * MINUTE - 1);
    expect(started(o.sup)).toEqual([]);
    clock.goTo(3 * MINUTE);
    expect(started(o.sup)).toEqual(["broken"]);
    clock.goTo(10 * MINUTE - 1);
    expect(started(o.sup)).toEqual([]);
    clock.goTo(10 * MINUTE);
    expect(started(o.sup)).toEqual(["broken"]);

    // It comes to rest.
    clock.goTo(24 * 60 * MINUTE);
    expect(started(o.sup)).toEqual([]);
    expect(stateOf(o.sup, "broken")).toBe("failed");
  });

  // MUTANTS: no lock check (dies on the first try); no move check, no switch
  // check (each dies on the second try, on its app). The owner has two layers,
  // the check of the restart and the gate of the supervisor: without the
  // first alone, this stays green.
  it("a try starts nothing in a locked office, and leaves out an app that may not run or that a move or a switch holds; the next try asks again", async () => {
    const clock = new Clock();
    const names = ["free", "barred", "moving", "switching"];
    const o = await officeWith(names, clock);
    await o.srv.seedMember("Max");
    const max = getUserByName("Max")!;
    appRegistry.update("barred", {
      owner: { userId: max.id, username: max.name },
    });
    // An agent of its own, so its move holds this app only.
    movingAgent = "agent-1790000000000-move";
    appRegistry.update("moving", {
      creator: { id: movingAgent, name: "Mover" },
    });
    server = await o.srv.restart();
    for (const name of names) set(o.sup, name, "failed");

    // Each app is held after the start of the office.
    const mayRunApps = (apps: "read" | "write") =>
      expect(
        updateUserById(max.id, {
          pack: { areas: { apps }, agentCeiling: "office" },
        }).ok,
      ).toBe(true);
    mayRunApps("read");
    setAgentMovePhase(movingAgent, "moving");
    let endSwitch = (_refusal: string) => {};
    const switched = setAppIsolated(
      {
        registry: appRegistry,
        refusal: () => new Promise((end) => (endSwitch = end)),
      } as unknown as Parameters<typeof setAppIsolated>[0],
      "switching",
      true,
    );
    try {
      expect(isolationChanging("switching")).toBe(true);
      started(o.sup);

      lockOfficeNow();
      clock.goTo(MINUTE);
      expect(started(o.sup)).toEqual([]);
      resetOfficeLockGate();

      clock.goTo(3 * MINUTE);
      expect(started(o.sup)).toEqual(["free"]);
    } finally {
      endSwitch("no sandbox here");
      await switched;
    }
    mayRunApps("write");
    setAgentMovePhase(movingAgent, null);
    clock.goTo(10 * MINUTE);
    expect(started(o.sup)).toEqual(["barred", "moving", "switching"]);
  });

  // MUTANT: the throw leaves the timer (dies on the first goTo; in production
  // it would end the office).
  it("a try that cannot read the apps' states starts nothing, and the next one does", async () => {
    const clock = new Clock();
    const o = await officeWith(["net"], clock);
    set(o.sup, "net", "failed");
    server = await o.srv.restart();
    started(o.sup);
    const states = o.sup.states;
    o.sup.states = () => {
      throw new Error("no bus");
    };
    clock.goTo(MINUTE);
    o.sup.states = states;
    expect(started(o.sup)).toEqual([]);
    clock.goTo(3 * MINUTE);
    expect(started(o.sup)).toEqual(["net"]);
  });
});

describe("the start and the stop of the office", () => {
  // MUTANTS: no uptime check, or `>` for `>=` (dies on the late office); the
  // stop does not cancel (dies after the stop, and with two starts per try).
  it("an office that starts 10 minutes after the boot leaves a failed app alone; an office that stops takes its tries with it", async () => {
    const clock = new Clock(10 * MINUTE);
    const o = await officeWith(["broken"], clock);
    set(o.sup, "broken", "failed");
    const restart = o.sup.restart;
    o.sup.restart = (name) => {
      restart(name);
      set(o.sup, name, "failed");
    };
    let srv = (server = await o.srv.restart());
    started(o.sup);
    clock.goTo(60 * MINUTE);
    expect(started(o.sup)).toEqual([]);

    // The last moment that counts as the boot of the machine; then the office
    // restarts, and its tries begin again.
    clock.uptime = 10 * MINUTE - 1;
    srv = server = await srv.restart();
    srv = server = await srv.restart();
    started(o.sup);
    const start = clock.at;
    clock.goTo(start + MINUTE);
    expect(started(o.sup)).toEqual(["broken"]);

    await srv.stop();
    server = null;
    started(o.sup);
    clock.goTo(start + 60 * MINUTE);
    expect(started(o.sup)).toEqual([]);
  });
});
