// Queued stops and restarts of the app supervisor (task 5b6c710b), over a host
// that answers from a table: what is sent to systemd, and what an app reads as
// while its old process ends. That systemd does the queued work, and that a
// later stop takes its place, is app-supervisor.live.test.ts's to prove.
import { describe, expect, it } from "bun:test";
import { createAppSupervisor, type SupervisorHost } from "./app-supervisor.ts";

const UNIT = "isomux-app-hello.service";

function rig(options: Parameters<typeof createAppSupervisor>[0] = {}) {
  const runs: string[] = [];
  const files = new Map<string, string>();
  const at = { active: "active", load: "loaded", clock: 0, fail: "" };
  const host: SupervisorHost = {
    unitDir: "/units",
    launcherDir: "/launchers",
    writeFile: (path, text) => void files.set(path, text),
    readFile: (path) => files.get(path) ?? null,
    removeFile: (path) => void files.delete(path),
    run(argv) {
      const [, , verb] = argv;
      if (verb !== "show") runs.push(argv.slice(2).join(" "));
      if (verb === at.fail) return { code: 1, stdout: "", stderr: "no bus" };
      const stdout =
        verb === "show"
          ? `Id=${UNIT}\nLoadState=${at.load}\nActiveState=${at.active}\nSubState=x\nNRestarts=0\n`
          : "";
      return { code: 0, stdout, stderr: "" };
    },
  };
  const supervisor = createAppSupervisor({
    host,
    unitPrefix: "isomux-app-",
    runtimeBinDir: "/rt/bin",
    appHostDomain: () => null,
    now: () => at.clock,
    cacheMs: 0,
    ...options,
  });
  const state = (active: string) => {
    at.active = active;
    return supervisor.states(["hello"]).get("hello")!.state;
  };
  return { supervisor, runs, files, at, state };
}

describe("a queued stop or restart", () => {
  // MUTANT: queue for every caller (dies: a route no longer learns that its
  // start failed).
  it("does not wait for the app only when it is asked to", () => {
    const { supervisor, runs } = rig();
    const jobs = (act: () => void) => {
      runs.length = 0;
      act();
      return runs.filter((run) => /^(?:stop|restart)/.test(run));
    };
    expect([
      jobs(() => supervisor.restart("hello")),
      jobs(() => supervisor.stop("hello")),
      jobs(() => supervisor.restart("hello", { queue: true })),
      jobs(() => supervisor.stop("hello", { queue: true })),
    ]).toEqual([
      [`restart ${UNIT}`],
      [`stop ${UNIT}`],
      [`restart --no-block ${UNIT}`],
      [`stop --no-block ${UNIT}`],
    ]);
  });

  // Every reader of "stopped" would leave the app down, or on its old files.
  // MUTANTS: no note of the restart (dies on "starting"); the note replaces
  // what systemd says of any other state (dies on running or failed).
  it("reads as starting while the old process of a queued restart ends", () => {
    const { supervisor, state } = rig();
    expect(state("deactivating")).toBe("stopped");
    supervisor.restart("hello", { queue: true });
    // The job can be asked for before systemd works on it.
    expect(state("active")).toBe("running");
    expect(state("deactivating")).toBe("starting");
    expect(state("activating")).toBe("starting");
    expect(state("failed")).toBe("failed");
    expect(state("inactive")).toBe("stopped");
  });

  it("the same on a host that queues every job", () => {
    const { supervisor, state } = rig({ noBlock: true });
    supervisor.restart("hello");
    expect(state("deactivating")).toBe("starting");
  });

  // MUTANT: provablyNotRunning reads the note, or "starting" as at rest.
  it("is no proof that nothing runs", () => {
    const { supervisor, state } = rig();
    supervisor.restart("hello", { queue: true });
    expect(state("deactivating")).toBe("starting");
    expect(supervisor.provablyNotRunning("hello")).toBe(false);
  });

  // MUTANT: each verb that ends the app leaves the note.
  it("no longer reads as starting after a verb that ends the app", () => {
    for (const end of ["stop", "queued stop", "teardown", "removeFiles"]) {
      const { supervisor, state, at } = rig();
      supervisor.restart("hello", { queue: true });
      expect(state("deactivating")).toBe("starting");
      if (end === "stop") supervisor.stop("hello");
      if (end === "queued stop") supervisor.stop("hello", { queue: true });
      if (end === "removeFiles") supervisor.removeFiles!("hello");
      if (end === "teardown") {
        at.active = "inactive";
        supervisor.teardown("hello");
      }
      expect([end, state("deactivating")]).toEqual([end, "stopped"]);
    }
  });

  // MUTANTS: the note stays for good (dies at a minute); a refused restart
  // leaves one.
  it("ends with the time that systemd gives a stop, and a refused restart leaves nothing", () => {
    const { supervisor, state, at } = rig();
    supervisor.restart("hello", { queue: true });
    at.clock += 10_000;
    expect(state("deactivating")).toBe("starting");
    at.clock += 50_000;
    expect(state("deactivating")).toBe("stopped");

    at.fail = "restart";
    expect(() => supervisor.restart("hello", { queue: true })).toThrow();
    expect(state("deactivating")).toBe("stopped");
  });
});

// The address pass puts several units back, then reloads once.
it("restoreUnitFile writes with no reload only when it is asked to", () => {
  const { supervisor, runs, files } = rig();
  supervisor.restoreUnitFile("hello", "[Service]\nA\n", { reload: false });
  expect([files.get(`/units/${UNIT}`), runs]).toEqual(["[Service]\nA\n", []]);
  supervisor.restoreUnitFile("hello", "[Service]\nB\n");
  expect([files.get(`/units/${UNIT}`), runs]).toEqual([
    "[Service]\nB\n",
    ["daemon-reload"],
  ]);
});
