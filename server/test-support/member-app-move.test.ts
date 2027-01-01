// A member's apps when their OS user changes (member-app-move.ts, slice 3b
// of task b94dfd25), through the real router and the member's real
// supervisor on a fake runner. The properties:
// - enable: the office's teardown, then her host's install with a new
//   token; an app runs again only when it ran;
// - disable: her host's teardown, then the office's install, and the office
//   never reads a file back from her host;
// - a host that cannot run apps: the app stays stopped and its token goes;
// - a teardown that fails puts back what left and stops the move;
// - an app whose teardown fails comes back too: at once when its host
//   answers, else its record keeps that it ran, for the next pass
//   (putBackMovedApps, task 0e1af477);
// - a slow stop is tried again;
// - an app whose owner may not run apps any more is not started on the new
//   host (task 009f2031);
// - a public app is private before the first teardown, and leaves its sandbox
//   only after its own (task b7fb422c);
// - a disable that keeps the files gives the apps up: each one is stopped, by
//   her runner or by root, or the answer names those that may still run (task
//   0b07e33e);
// - the first enable after an office move needs no runner to tear them down,
//   and runs each app that is meant to run (task 4b58a914).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freezeAppHostDomain } from "../app-domain.ts";
import { APP_STILL_STOPPING, AppSupervisorError } from "../app-supervisor.ts";
import {
  createAppSupervisorRouter,
  type AppOwnerTarget,
} from "../app-supervisor-router.ts";
import {
  appsArrive,
  appsGiveUp,
  appsLeave,
  madePrivateLine,
  setMemberAppMoveDeps,
} from "../member-app-move.ts";
import { POLICY_ENGINE_ERROR } from "../policy/core.ts";
import { FolderRulesFailedError } from "../policy/folders.ts";
import { createFakeAppSupervisor } from "./fake-app-supervisor.ts";
import { createFakeMemberRunner } from "./fake-member-runner.ts";
import type { AppRecord } from "../../shared/types.ts";

beforeAll(() => {
  freezeAppHostDomain();
});
// The office's data folders (an office install makes the app's folder).
const DATA = mkdtempSync(join(tmpdir(), "member-app-move-"));
afterEach(() => {
  setMemberAppMoveDeps(null);
});
afterAll(() => rmSync(DATA, { recursive: true, force: true }));

const ALICE = "u-alice";
const HOME = "/home/isomux-alice";
const AGENT_ROOT = join(HOME, ".isomux-agent");

const record = (name: string): AppRecord => ({
  name,
  hostLabel: name,
  hostGen: 1,
  port: 21000 + name.length,
  command: "bun run serve.ts",
  cwd: HOME,
  dataDir: join(DATA, name),
  userId: ALICE,
  username: "Alice",
  createdBy: "AppBot",
  createdAt: 1,
});

function setup(start: "office" | "member") {
  const apps = [record("hello"), record("idle")];
  const office = createFakeAppSupervisor();
  const runner = createFakeMemberRunner({
    uid: 4711,
    home: HOME,
    agentRoot: AGENT_ROOT,
  });
  let where: "office" | "member" | "away" | "never" = start;
  let key: object = {};
  const barred = new Set<string>();
  // The folder rules made no choice for these.
  const unchecked = new Set<string>();
  const router = createAppSupervisorRouter({
    office,
    officeAppUid: () => 1000,
    owners: (names) =>
      new Map(
        apps
          .filter((a) => names.includes(a.name))
          .map((a) => [a.name, a.userId]),
      ),
    anyIsolated: () => true,
    target: (): AppOwnerTarget =>
      where === "office"
        ? { kind: "office" }
        : where === "away"
          ? { kind: "not_ready" }
          : where === "never"
            ? { kind: "never_on" }
            : {
                kind: "member",
                key,
                uid: 4711,
                socketPath: "/run/alice.sock",
                home: HOME,
                agentRoot: AGENT_ROOT,
                runtimeBinDir: "/share/alice/runtime/current",
              },
    memberName: () => "Alice",
    startRefusal: (name) =>
      barred.has(name)
        ? new AppSupervisorError("owner_pack_no_apps", "barred")
        : unchecked.has(name)
          ? new FolderRulesFailedError(POLICY_ENGINE_ERROR)
          : null,
    memberHostCall: () => runner.call,
    log: () => {},
  });
  // A token store: the hash is the token itself, enough to tell old from new.
  const hashes = new Map<string, string>();
  let minted = 0;
  const log: string[] = [];
  const order: string[] = [];
  // The sandbox side, as office-apps.ts wires it: `sandbox` has the busy apps
  // and the ones whose record cannot be written.
  const sandbox = { busy: new Set<string>(), stuck: new Set<string>() };
  const notWanted: string[] = [];
  // Each write of the note, and why a write fails, by app.
  const noted: [string, boolean | null][] = [];
  const noteFails = new Map<string, "set" | "remove">();
  const flag = (name: string, patch: Partial<AppRecord>): AppRecord => {
    const at = apps.findIndex((app) => app.name === name);
    return (apps[at] = { ...apps[at]!, ...patch });
  };
  setMemberAppMoveDeps({
    apps: () => apps,
    supervisor: router,
    provisionToken: (app) => {
      const token = `tok-${++minted}`;
      hashes.set(app.name, token);
      router.provisionToken(app.name, token);
      order.push(`token:${app.name}`);
      return true;
    },
    revokeToken: (name) => void hashes.delete(name),
    notWanted: (name) => void notWanted.push(name),
    // As the registry: null removes the key.
    noteRan: (name, ran) => {
      if (noteFails.get(name) === (ran === null ? "remove" : "set"))
        throw new Error("the disk is full");
      noted.push([name, ran]);
      flag(name, { ranBeforeMove: ran ?? undefined });
    },
    // The end of a move, which these tests do not run.
    putBack: () => {},
    syncSecrets: () => void order.push("secrets"),
    sandbox: {
      busy: (name) => sandbox.busy.has(name),
      close: (name) => {
        const app = apps.find((one) => one.name === name);
        if (app?.public !== true) return null;
        if (sandbox.stuck.has(name)) throw new Error("the disk is full");
        order.push(`close:${name}`);
        return flag(name, { public: undefined });
      },
      left: (name) => {
        order.push(`left:${name}`);
        flag(name, { isolated: undefined });
      },
    },
    sleep: async () => {},
    log: (line) => void log.push(line),
  });
  return {
    apps,
    office,
    runner,
    router,
    hashes,
    log,
    order,
    sandbox,
    notWanted,
    noted,
    noteFails,
    flag,
    barred,
    unchecked,
    // "away": her runner is not connected. "never": she came with an office
    // move, and her OS user was never set up here.
    moveTo: (next: "office" | "member" | "away" | "never") => {
      where = next;
      key = {};
    },
  };
}

// What the record says of the app during a move (AppRecord.ranBeforeMove).
const noteOf = (s: ReturnType<typeof setup>, name: string) =>
  s.apps.find((app) => app.name === name)?.ranBeforeMove;

const readsOfAppFiles = (runner: ReturnType<typeof createFakeMemberRunner>) =>
  runner.requests.filter(
    (r) =>
      r.op === "fs" &&
      r.call === "readText" &&
      (r.path.endsWith("/hello.env") || r.path.endsWith("/idle.env")),
  ).length;

describe("enable moves her apps onto her host", () => {
  // MUTANTS: appsArrive installs every app (dies on idle's state); it only
  // writes the files of an app that was stopped (dies on idle's enable link:
  // started later, the app would not come back after a reboot of the box).
  it("tears them down on the office, then installs them on her host with new tokens; only the running one starts", async () => {
    const s = setup("office");
    s.office.install(s.apps[0]!);
    s.office.install(s.apps[1]!);
    s.office.stop("idle");
    s.hashes.set("hello", "old-hello");
    const left = await appsLeave(ALICE);
    expect(s.office.calls.filter((c) => c.startsWith("teardown:"))).toEqual([
      "teardown:hello",
      "teardown:idle",
    ]);
    s.moveTo("member");
    appsArrive(ALICE, left);
    const states = s.router.states(["hello", "idle"]);
    expect([states.get("hello")?.state, states.get("idle")?.state]).toEqual([
      "running",
      "stopped",
    ]);
    // The old host's teardown disabled both.
    const enabled = (name: string) =>
      s.runner.appFiles(name).some((path) => path.includes(".wants/"));
    expect([enabled("hello"), enabled("idle")]).toEqual([true, true]);
    // A new token, delivered into her agent space; the old hash is gone.
    const tokenFile = s.runner.fs.get(
      join(AGENT_ROOT, "apps", "units", "hello.env"),
    );
    expect([
      s.hashes.get("hello"),
      tokenFile?.kind === "file" &&
        tokenFile.text.includes(s.hashes.get("hello")!),
    ]).toEqual(["tok-1", true]);
    // The secrets are written before the first start.
    expect(s.order).toEqual(["token:hello", "token:idle", "secrets"]);
  });
});

// Task abdb452b: an agent's host move takes only the apps it made.
describe("an agent's host move", () => {
  // MUTANT: names ignored (dies on idle's teardown).
  it("tears down only the named apps, and the others keep running", async () => {
    const s = setup("office");
    s.office.install(s.apps[0]!);
    s.office.install(s.apps[1]!);
    const left = await appsLeave(ALICE, ["hello"]);
    expect(s.office.calls.filter((c) => c.startsWith("teardown:"))).toEqual([
      "teardown:hello",
    ]);
    expect(left).toEqual([{ name: "hello", running: true }]);
    expect(s.router.states(["idle"]).get("idle")?.state).toBe("running");
  });

  // MUTANT: theirApps by "" for a null owner (dies on the teardown: the
  // app keeps running while its record goes to the new member).
  it("takes the apps of an agent with no manager, on the office's host", async () => {
    const s = setup("office");
    const legacy = { ...s.apps[0]!, userId: null, username: null };
    s.apps.splice(0, 1, legacy);
    s.office.install(legacy);
    const left = await appsLeave(null, ["hello"]);
    expect(s.office.calls.filter((c) => c.startsWith("teardown:"))).toEqual([
      "teardown:hello",
    ]);
    expect(left).toEqual([{ name: "hello", running: true }]);
    appsArrive(null, left);
    expect(s.router.states(["hello"]).get("hello")?.state).toBe("running");
  });
});

describe("disable moves her apps back to the office", () => {
  // B5: no read of an app file through her host, and the office's token is
  // not her copy.
  it("tears them down on her host and installs them on the office, reading nothing back from her host", async () => {
    const s = setup("member");
    s.router.install(s.apps[0]!);
    s.router.provisionToken("hello", "her-copy");
    const reads = readsOfAppFiles(s.runner);
    const left = await appsLeave(ALICE);
    expect(s.runner.appFiles("hello")).toEqual([]);
    s.moveTo("office");
    appsArrive(ALICE, left);
    expect([
      readsOfAppFiles(s.runner) - reads,
      s.office.calls.includes("install:hello"),
      s.office.tokenFiles.get("hello") === "her-copy",
    ]).toEqual([0, true, false]);
  });
});

// Task 009f2031. The move waits for the files, and in that time an office
// owner can take the right to run apps from her.
describe("an app whose owner lost the right to run apps during the move", () => {
  // MUTANT: the gate left out of install (dies on hello's state).
  it.each([
    ["on", "office", "member"],
    ["off", "member", "office"],
  ] as const)(
    "her OS user switched %s: the app is on the new host, stopped, and a Start runs it when the right is back",
    async (_switch, from, to) => {
      const s = setup(from);
      s.router.install(s.apps[0]!);
      const left = await appsLeave(ALICE, ["hello"]);
      expect(left).toEqual([{ name: "hello", running: true }]);
      s.barred.add("hello");
      s.moveTo(to);
      appsArrive(ALICE, left);
      const state = () => s.router.states(["hello"]).get("hello")?.state;
      expect(state()).not.toBe("running");
      expect(s.router.readUnitFile("hello")).not.toBeNull();
      // The refusal is final: no later pass starts it when the right is back.
      expect(noteOf(s, "hello")).toBeUndefined();
      s.barred.clear();
      s.router.start("hello");
      expect(state()).toBe("running");
      // Its token came with the move, so it needs no other repair.
      expect(s.router.readToken("hello")).toBe(s.hashes.get("hello")!);
    },
  );
});

describe("an app that the folder rules could not check at the arrival", () => {
  // MUTANT: each refused start is final (dies on the note).
  it("keeps its note, so a later pass starts it", async () => {
    const s = setup("office");
    s.router.install(s.apps[0]!);
    const left = await appsLeave(ALICE, ["hello"]);
    s.unchecked.add("hello");
    s.moveTo("member");
    appsArrive(ALICE, left);
    expect(s.router.states(["hello"]).get("hello")?.state).toBe("stopped");
    expect(noteOf(s, "hello")).toBe(true);
  });
});

describe("a host that cannot run apps", () => {
  it("leaves the app registered and stopped, with its token revoked and a log line", async () => {
    const s = setup("office");
    s.office.install(s.apps[0]!);
    s.hashes.set("hello", "old");
    const left = await appsLeave(ALICE);
    s.runner.setManager("down");
    s.moveTo("member");
    appsArrive(ALICE, left);
    expect([
      s.hashes.has("hello"),
      s.runner.appFiles("hello"),
      s.log.some((l) => l.includes("hello")),
    ]).toEqual([false, [], true]);
  });
});

describe("a teardown that fails", () => {
  // MUTANT: appsLeave rethrows without putting back (dies on hello's state).
  it("puts back the apps that left and stops the move", async () => {
    const s = setup("office");
    s.office.install(s.apps[0]!);
    s.office.install(s.apps[1]!);
    let calls = 0;
    const teardown = s.office.teardown.bind(s.office);
    s.office.teardown = (name) => {
      calls++;
      if (name === "idle")
        throw new AppSupervisorError("supervisor_failed", "nope");
      teardown(name);
    };
    const error = await appsLeave(ALICE).then(
      () => null,
      (e: Error) => e.message,
    );
    expect([error?.includes("idle"), calls]).toEqual([true, 2]);
    expect(s.office.calls.filter((c) => c === "install:hello").length).toBe(2);
  });

  const NAMES = ["hello", "idle", "later"];
  // On her host: hello and later run, idle is stopped.
  function three() {
    const s = setup("member");
    s.apps.push(record("later"));
    for (const app of s.apps) {
      s.router.install(app);
      s.router.provisionToken(app.name, `old-${app.name}`);
      s.hashes.set(app.name, `old-${app.name}`);
    }
    s.router.stop("idle");
    expect(statesOf(s)).toEqual(["running", "stopped", "running"]);
    s.runner.requests.length = 0;
    return s;
  }
  const statesOf = (s: ReturnType<typeof setup>) => {
    const states = s.router.states(NAMES);
    return NAMES.map((name) => states.get(name)!.state);
  };
  const notes = (s: ReturnType<typeof setup>) =>
    NAMES.map((name) => noteOf(s, name));
  const failOn = (
    s: ReturnType<typeof setup>,
    name: string,
    fail: () => void,
  ) => {
    const teardown = s.router.teardown;
    s.router.teardown = (one) => {
      if (one === name) fail();
      teardown(one);
    };
  };
  const nope = () => {
    throw new AppSupervisorError("supervisor_failed", "nope");
  };
  const reasonOf = () =>
    appsLeave(ALICE).then(
      () => "",
      (e: Error) => e.message,
    );
  // The index of the last write of the app's token file, and of the last
  // systemctl restart of it; -1: none.
  const lastRequest = (s: ReturnType<typeof setup>, name: string) => ({
    token: s.runner.requests.findLastIndex(
      (r) =>
        r.op === "fs" &&
        r.call === "writeText" &&
        r.path.endsWith(`/${name}.env`),
    ),
    restart: s.runner.requests.findLastIndex(
      (r) =>
        r.op === "spawn" &&
        r.argv.includes("restart") &&
        r.argv.some((arg) => arg.endsWith(`-${name}.service`)),
    ),
  });

  // Its old process may still run, with the token that this replaces.
  // MUTANTS: the failed app not put back (dies on the token); a start and no
  // restart (dies on the restart); the restart before the token (dies on the
  // order); the app that was not reached gets a new token (dies on later's).
  it("while its host answers, restarts the app on a new token", async () => {
    const s = three();
    failOn(s, "hello", nope);
    expect(await reasonOf()).toContain("hello");
    expect(statesOf(s)).toEqual(["running", "stopped", "running"]);
    const token = s.router.readToken("hello");
    expect(token).not.toBe("old-hello");
    expect(token).toBe(s.hashes.get("hello")!);
    const last = lastRequest(s, "hello");
    expect(last.token).toBeGreaterThan(-1);
    expect(last.restart).toBeGreaterThan(last.token);
    expect([s.hashes.get("later"), lastRequest(s, "later").restart]).toEqual([
      "old-later",
      -1,
    ]);
    expect(notes(s)).toEqual([undefined, undefined, undefined]);
  });

  // MUTANT: every failed app restarted (dies on the state).
  it("while its host answers, an app that was stopped stays stopped", async () => {
    const s = three();
    failOn(s, "idle", nope);
    expect(await reasonOf()).toContain("idle");
    expect(statesOf(s)).toEqual(["running", "stopped", "running"]);
    expect(lastRequest(s, "idle").restart).toBe(-1);
    expect(notes(s)).toEqual([undefined, undefined, undefined]);
  });

  // Task 2eccccac. The first boot after a reboot can write shouldRun: false
  // for an app that systemd starts a moment later (seedRunIntent), so an app
  // that runs keeps its start at a reboot, whatever its record says.
  // MUTANTS: the record alone decides (dies on later); every unit enabled
  // (dies on idle).
  it("an app that runs starts at a reboot after it, and one that a person stopped does not", async () => {
    const s = three();
    for (const name of NAMES) s.flag(name, { shouldRun: false });
    failOn(s, "later", nope);
    expect(await reasonOf()).toContain("later");
    expect(statesOf(s)).toEqual(["running", "stopped", "running"]);
    expect(
      NAMES.map((name) =>
        s.runner.appFiles(name).some((path) => path.includes(".wants/")),
      ),
    ).toEqual([true, false, true]);
  });

  // The runner is gone, so nothing can start now: the records tell the pass at
  // its connect. later has a note from a move that failed before.
  // MUTANTS: the failed app has no note (dies on the first of row 1); a note
  // left on an app that the move did not reach (dies on idle in row 1: it
  // would start after it ended by itself); an older note lost (dies on later).
  it.each([
    ["the first", "hello", [true, undefined, true]],
    ["the second", "idle", [true, false, true]],
  ] as const)(
    "when her runner stops at %s app, the records keep what ran",
    async (_which, name, expected) => {
      const s = three();
      s.flag("later", { ranBeforeMove: true });
      failOn(s, name, () => {
        s.moveTo("away");
        throw new AppSupervisorError("member_os_user", "not ready");
      });
      expect(await reasonOf()).toContain(name);
      expect(notes(s)).toEqual([...expected]);
    },
  );

  // Both wait since a move that failed before. A Stop or an archive during this
  // one takes the note away, as in the registry.
  // MUTANT: each app that the move did not reach gets its older note back (dies
  // on the notes, and the next move would start later).
  it("an app that a person stopped while another one stopped slowly gets no older note back", async () => {
    const s = three();
    for (const name of ["idle", "later"]) {
      s.router.stop(name);
      s.flag(name, { ranBeforeMove: true });
    }
    let tries = 0;
    failOn(s, "hello", () => {
      if (++tries === 1)
        throw new AppSupervisorError("supervisor_failed", APP_STILL_STOPPING);
      s.flag("later", { shouldRun: false, ranBeforeMove: undefined });
      throw new AppSupervisorError("supervisor_failed", "nope");
    });
    expect(await reasonOf()).toContain("hello");
    expect(tries).toBe(2);
    expect(notes(s)).toEqual([undefined, true, undefined]);
  });

  // MUTANT: an app whose state nobody knows is put back as a stopped one (dies
  // on the token: the running process keeps the old one).
  it("an app whose state is not known is left alone", async () => {
    const s = three();
    s.router.states = () => {
      throw new Error("systemd did not answer");
    };
    failOn(s, "hello", nope);
    expect(await reasonOf()).toContain("hello");
    expect(s.router.readToken("hello")).toBe("old-hello");
    expect(s.hashes.get("hello")).toBe("old-hello");
    expect(lastRequest(s, "hello")).toEqual({ token: -1, restart: -1 });
    expect(notes(s)).toEqual([undefined, undefined, undefined]);
  });

  // A publish has it now. MUTANT: put back all the same (dies on the token).
  it("an app that got busy during its slow stop is not put back, and keeps its note", async () => {
    const s = three();
    failOn(s, "hello", () => {
      s.sandbox.busy.add("hello");
      throw new AppSupervisorError("supervisor_failed", APP_STILL_STOPPING);
    });
    expect(await reasonOf()).toContain("hello");
    expect(s.hashes.get("hello")).toBe("old-hello");
    expect(notes(s)).toEqual([true, undefined, undefined]);
  });

  // MUTANTS: the note written after the teardown (dies on the units); the
  // notes written before the failure stay (dies on hello's).
  it("a note that cannot be written stops the move before any teardown", async () => {
    const s = three();
    s.noteFails.set("later", "set");
    expect(await reasonOf()).toContain("later");
    expect(s.runner.appFiles("hello")).not.toEqual([]);
    expect(s.hashes.get("hello")).toBe("old-hello");
    expect(statesOf(s)).toEqual(["running", "stopped", "running"]);
    expect(notes(s)).toEqual([undefined, undefined, undefined]);
    // The enabling condition: a note was there before the failure.
    expect(s.noted).toContainEqual(["hello", true]);
  });

  // MUTANT: the state alone (dies on hello: it is down since the first try).
  it("a second try brings back the app that the first one left down, and no note stays", async () => {
    const s = three();
    s.router.stop("hello");
    s.flag("hello", { ranBeforeMove: true });
    const left = await appsLeave(ALICE);
    s.moveTo("office");
    appsArrive(ALICE, left);
    const states = s.router.states(NAMES);
    expect(states.get("hello")?.state).toBe("running");
    expect(states.get("idle")?.state).not.toBe("running");
    expect(states.get("later")?.state).toBe("running");
    expect(notes(s)).toEqual([undefined, undefined, undefined]);
  });

  // MUTANT: no catch around the removal (dies: appsArrive throws).
  it("a note that cannot be removed stops no other app from arriving", async () => {
    const s = three();
    const left = await appsLeave(ALICE);
    s.moveTo("office");
    s.noteFails.set("hello", "remove");
    appsArrive(ALICE, left);
    expect(s.router.states(["later"]).get("later")?.state).toBe("running");
    expect(notes(s)).toEqual([true, undefined, undefined]);
    expect(s.log.some((line) => line.includes("hello"))).toBe(true);
  });

  it("tries a slow stop again until it ends", async () => {
    const s = setup("office");
    s.office.install(s.apps[0]!);
    let tries = 0;
    s.office.teardown = () => {
      tries++;
      if (tries < 3)
        throw new AppSupervisorError("supervisor_failed", APP_STILL_STOPPING);
    };
    const left = await appsLeave(ALICE);
    // hello three times, then idle once.
    expect([tries, left.map((a) => a.name)]).toEqual([4, ["hello", "idle"]]);
  });
});

// A Stop is not refused while the app is part of a move, and the registry then
// removes the note (app-registry.test.ts).
describe("a Stop during the move", () => {
  // MUTANT: the arrival reads only the state from before the move (dies on
  // hello's).
  it("the app arrives stopped", async () => {
    const s = setup("office");
    s.office.install(s.apps[0]!);
    s.office.install(s.apps[1]!);
    const left = await appsLeave(ALICE);
    expect(noteOf(s, "hello")).toBe(true);
    s.flag("hello", { shouldRun: false, ranBeforeMove: undefined });
    s.moveTo("member");
    appsArrive(ALICE, left);
    const states = s.router.states(["hello", "idle"]);
    expect([states.get("hello")?.state, states.get("idle")?.state]).toEqual([
      "stopped",
      "running",
    ]);
  });

  // Task 53b98a7d. Her host does not take the Stop, and the record then says
  // that the app did not run. Its process can still be there.
  describe("that her host does not take", () => {
    const STOPPED = { shouldRun: false, ranBeforeMove: false } as const;
    const NAMES = ["hello", "idle", "later"];
    // All three run on her host.
    function three() {
      const s = setup("member");
      s.apps.push(record("later"));
      for (const app of s.apps) s.router.install(app);
      return s;
    }
    const stateOf = (s: ReturnType<typeof setup>, name: string) =>
      s.router.states([name]).get(name)?.state;
    // The teardown of `name` is slow once, then fails. `between` runs while the
    // move waits for it.
    async function failsAt(
      s: ReturnType<typeof setup>,
      name: string,
      between: () => void,
    ) {
      const teardown = s.router.teardown;
      let tries = 0;
      s.router.teardown = (one) => {
        if (one !== name) return teardown(one);
        if (++tries === 1)
          throw new AppSupervisorError("supervisor_failed", APP_STILL_STOPPING);
        between();
        throw new AppSupervisorError("supervisor_failed", "nope");
      };
      const reason = await appsLeave(ALICE).then(
        () => "",
        (e: Error) => e.message,
      );
      expect([reason.includes(name), tries]).toEqual([true, 2]);
    }

    // MUTANTS: only a removed note is left alone (dies on both: later loses it
    // and goes on, and idle starts at the next put-back).
    it("the failed move gives an app that it did not reach no older note back", async () => {
      const s = three();
      s.router.stop("idle");
      s.flag("idle", { ranBeforeMove: true });
      await failsAt(s, "hello", () => {
        s.flag("idle", STOPPED);
        s.flag("later", STOPPED);
      });
      // The enabling conditions: the move wrote other notes.
      expect(s.noted).toContainEqual(["idle", true]);
      expect(s.noted).toContainEqual(["later", true]);
      expect(NAMES.map((name) => noteOf(s, name))).toEqual([
        undefined,
        false,
        false,
      ]);
    });

    // MUTANTS: the arrival starts nothing and leaves the old process (dies on
    // the state); the note goes although the stop failed (dies on the second
    // row's note).
    it.each([
      ["stops it at the arrival", false, "stopped", undefined],
      ["keeps its note when that stop fails too", true, "running", false],
    ] as const)(
      "an app whose own teardown fails: the move %s",
      async (_what, refuses, state, note) => {
        const s = three();
        await failsAt(s, "hello", () => {
          s.flag("hello", STOPPED);
          if (!refuses) return;
          const stop = s.router.stop;
          s.router.stop = (name, options) => {
            if (name === "hello")
              throw new AppSupervisorError("supervisor_failed", "nope");
            stop(name, options);
          };
        });
        expect([stateOf(s, "hello"), noteOf(s, "hello")]).toEqual([
          state,
          note,
        ]);
        expect([stateOf(s, "idle"), stateOf(s, "later")]).toEqual([
          "running",
          "running",
        ]);
      },
    );

    // MUTANT: the state of the process wins over the note (dies on the state).
    it("the next move does not start it, also when its old process still runs", async () => {
      const s = three();
      s.flag("later", STOPPED);
      const left = await appsLeave(ALICE);
      s.moveTo("office");
      appsArrive(ALICE, left);
      expect([
        stateOf(s, "hello"),
        stateOf(s, "later") === "running",
        noteOf(s, "later"),
      ]).toEqual(["running", false, undefined]);
    });
  });
});

// Task b7fb422c. The new host, or the new owner, may not be one that can have a
// public app, and nobody proved its sandbox there.
describe("a public app that moves", () => {
  const PUBLIC = { public: true, isolated: true } as const;
  function publicSetup(start: "office" | "member" = "office") {
    const s = setup(start);
    s.apps[0] = { ...s.apps[0]!, ...PUBLIC };
    s.apps[1] = { ...s.apps[1]!, ...PUBLIC };
    s.office.install(s.apps[0]!);
    s.office.install(s.apps[1]!);
    const teardown = s.office.teardown.bind(s.office);
    // What the records said at each teardown.
    s.office.teardown = (name) => {
      s.order.push(
        `teardown:${name} ${s.apps.map((a) => `${a.public === true}/${a.isolated === true}`).join(" ")}`,
      );
      teardown(name);
    };
    return s;
  }
  const flags = (s: ReturnType<typeof setup>) =>
    s.apps.map((a) => [a.name, a.public === true, a.isolated === true]);
  const errorOf = (run: Promise<unknown>) =>
    run.then(
      () => "",
      (e: Error) => e.message,
    );

  // MUTANT: each app closed in its own turn (dies: idle is public while
  // hello stops); `left` before the teardown (dies on the flags there).
  it("is private before the first teardown, and leaves the sandbox after its own", async () => {
    const s = publicSetup();
    const left = await appsLeave(ALICE);
    expect(s.order).toEqual([
      "close:hello",
      "close:idle",
      "teardown:hello false/true false/true",
      "left:hello",
      "teardown:idle false/false false/true",
      "left:idle",
    ]);
    expect(left).toEqual([
      { name: "hello", running: true, madePrivate: true },
      { name: "idle", running: true, madePrivate: true },
    ]);
    s.moveTo("member");
    appsArrive(ALICE, left);
    // Plain apps on the new host: they run, each with a token.
    expect(s.router.states(["hello"]).get("hello")?.state).toBe("running");
    expect(s.runner.appFiles("hello")).toContain(
      join(AGENT_ROOT, "apps", "units", "hello.env"),
    );
    expect(flags(s)).toEqual([
      ["hello", false, false],
      ["idle", false, false],
    ]);
  });

  it("only the apps that move are touched, and a private one is not named", async () => {
    const s = publicSetup();
    s.apps[0] = { ...s.apps[0]!, public: undefined, isolated: undefined };
    const left = await appsLeave(ALICE, ["hello"]);
    expect(left).toEqual([{ name: "hello", running: true }]);
    expect(madePrivateLine(left)).toBeNull();
    expect(flags(s)[1]).toEqual(["idle", true, true]);
  });

  it("a private app still in its sandbox leaves it too", async () => {
    const s = publicSetup();
    s.apps[0] = { ...s.apps[0]!, public: undefined };
    const left = await appsLeave(ALICE, ["hello"]);
    expect(flags(s)[0]).toEqual(["hello", false, false]);
    expect(left[0]).not.toHaveProperty("madePrivate");
  });

  it("a busy app stops the move before anything changes", async () => {
    const s = publicSetup();
    s.sandbox.busy.add("idle");
    expect(await errorOf(appsLeave(ALICE))).toContain("idle");
    expect(s.order).toEqual([]);
    expect(flags(s).every(([, pub, iso]) => pub && iso)).toBe(true);
  });

  // MUTANT: busy asked once at the start. A publish starts while another app
  // stops slowly.
  it("an app that gets busy while another stops is not torn down, and the reason names what is private now", async () => {
    const s = publicSetup();
    const teardown = s.office.teardown;
    let tries = 0;
    s.office.teardown = (name) => {
      if (name === "hello" && ++tries === 1) {
        s.sandbox.busy.add("idle");
        throw new AppSupervisorError("supervisor_failed", APP_STILL_STOPPING);
      }
      teardown(name);
    };
    const reason = await errorOf(appsLeave(ALICE));
    expect(reason).toContain("hello");
    expect(reason).toContain("idle");
    expect(s.order.filter((step) => step.startsWith("teardown:idle"))).toEqual(
      [],
    );
    // hello is back where it was, as a private app.
    expect(s.office.calls.filter((c) => c === "install:hello")).toHaveLength(2);
    expect(flags(s)[0]).toEqual(["hello", false, false]);
  });

  it("a record that cannot be written stops the move before any teardown", async () => {
    const s = publicSetup();
    s.sandbox.stuck.add("idle");
    const reason = await errorOf(appsLeave(ALICE));
    // hello was closed first, and stays private.
    expect(reason).toContain("hello");
    expect(reason).toContain("idle");
    expect(s.order).toEqual(["close:hello"]);
  });

  // An app may run outside its sandbox only when the old process is gone.
  it("a teardown that fails leaves the app in its sandbox", async () => {
    const s = publicSetup();
    s.office.teardown = () => {
      throw new AppSupervisorError("supervisor_failed", "nope");
    };
    const reason = await errorOf(appsLeave(ALICE));
    expect(reason).toContain("hello");
    expect(reason).toContain("idle");
    expect(flags(s)).toEqual([
      ["hello", false, true],
      ["idle", false, true],
    ]);
  });
});

// Task 4b58a914. She came with an office move: no app of hers ever ran on this
// machine, so its state says nothing about what ran before.
describe("the first enable after an office move", () => {
  const RUNS = { shouldRun: true } as const;
  function came(apps: Record<string, Partial<AppRecord>>) {
    const s = setup("office");
    s.apps.splice(0);
    for (const [name, over] of Object.entries(apps))
      s.apps.push({ ...record(name), ...over });
    s.moveTo("never");
    return s;
  }
  const running = (s: ReturnType<typeof setup>) =>
    s.apps
      .map((app) => app.name)
      .filter((name) => s.router.states([name]).get(name)?.state === "running");

  // MUTANTS: the note from the state (dies: wanted stays down); every app
  // noted as one that ran (dies on halted); the archive not looked at; the
  // note of an earlier move written over (dies on ended).
  it("runs each app that is meant to run, and leaves the others stopped with their files", async () => {
    const s = came({
      wanted: RUNS,
      halted: { shouldRun: false },
      filed: { ...RUNS, archived: true },
      // An earlier move on the old machine found it stopped.
      ended: { ...RUNS, ranBeforeMove: false },
    });
    const left = await appsLeave(ALICE);
    expect(s.runner.requests).toEqual([]);
    s.moveTo("member");
    appsArrive(ALICE, left);
    expect(running(s)).toEqual(["wanted"]);
    for (const { name, ranBeforeMove } of s.apps) {
      expect(s.runner.appFiles(name).length).toBeGreaterThan(0);
      expect([name, ranBeforeMove]).toEqual([name, undefined]);
    }
    expect(s.hashes.get("wanted")).toBeDefined();
  });

  // MUTANT: the note dropped when nothing could be installed (dies on the
  // last line: the second enable starts nothing).
  it("an enable that fails starts nothing, and the next one starts them, but not one that a person stopped meanwhile", async () => {
    const s = came({ wanted: RUNS, halted: RUNS });
    const first = await appsLeave(ALICE);
    appsArrive(ALICE, first);
    expect([
      s.runner.requests,
      s.office.calls.filter((c) => c.startsWith("install:")),
      noteOf(s, "wanted"),
      noteOf(s, "halted"),
    ]).toEqual([[], [], true, true]);
    // What the Stop route writes.
    s.flag("halted", { shouldRun: false, ranBeforeMove: undefined });
    const second = await appsLeave(ALICE);
    s.moveTo("member");
    appsArrive(ALICE, second);
    expect(running(s)).toEqual(["wanted"]);
  });

  // MUTANT: the skip of the teardown skips the sandbox too.
  it("a public app is private and out of its sandbox before it runs", async () => {
    const s = came({ hello: { ...RUNS, public: true, isolated: true } });
    const left = await appsLeave(ALICE);
    expect(left).toEqual([{ name: "hello", running: true, madePrivate: true }]);
    expect(s.order).toEqual(["close:hello", "left:hello"]);
    s.moveTo("member");
    appsArrive(ALICE, left);
    expect(running(s)).toEqual(["hello"]);
    expect([s.apps[0]!.public, s.apps[0]!.isolated]).toEqual([
      undefined,
      undefined,
    ]);
  });

  // An owner gives up her moved home. MUTANTS: it asks root to stop them (dies
  // on left); the run intent stays (dies on notWanted: the next boot starts
  // them as the office user, with no data).
  it("a give-up needs nobody to stop them, and leaves them private, with no token and not meant to run", async () => {
    const s = came({
      hello: { ...RUNS, public: true, isolated: true },
      idle: RUNS,
    });
    s.hashes.set("hello", "old-hello");
    const answer = await appsGiveUp(ALICE, []);
    expect("left" in answer && answer.left).toEqual([
      { name: "hello", running: false, madePrivate: true },
      { name: "idle", running: false },
    ]);
    expect([
      s.notWanted.toSorted(),
      [...s.hashes.keys()],
      s.apps[0]!.public,
      s.apps[0]!.isolated,
      s.office.calls.filter((c) => c.startsWith("install:")),
    ]).toEqual([["hello", "idle"], [], undefined, undefined, []]);
  });
});

// Task 0b07e33e. Alice and Bob run as one OS user, each with apps on its user
// manager. The office may forget her record only when each app of hers is
// stopped: afterwards the office reads them as its own, with no unit.
describe("a disable that keeps the files gives her apps up", () => {
  const PUBLIC = { public: true, isolated: true } as const;
  // Its state on her host. (The fake office names units in its own way.)
  const unit = (s: ReturnType<typeof setup>, name: string) =>
    [...s.runner.units].find(([id]) => id.endsWith(`-${name}.service`))?.[1];
  // hello and idle are hers and run; shared is Bob's and runs.
  function shared(over: Partial<AppRecord> = {}) {
    const s = setup("member");
    s.apps.push({ ...record("shared"), userId: "u-bob", username: "Bob" });
    for (const app of s.apps) {
      s.router.install(app);
      s.hashes.set(app.name, `old-${app.name}`);
    }
    expect(s.apps.map((app) => unit(s, app.name))).toEqual([
      "active",
      "active",
      "active",
    ]);
    // After the start: the fake host has no sandbox to start one in.
    s.apps[0] = { ...s.apps[0]!, ...over };
    return s;
  }
  const expectGivenUp = (
    s: ReturnType<typeof setup>,
    answer: Awaited<ReturnType<typeof appsGiveUp>>,
  ) => {
    expect("left" in answer && answer.left.map((app) => app.name)).toEqual([
      "hello",
      "idle",
    ]);
    // No token of hers works, and no boot starts her apps in the office.
    expect([...s.hashes.keys()]).toEqual(["shared"]);
    expect(s.notWanted.toSorted()).toEqual(["hello", "idle"]);
    // Nothing runs in the office in their place.
    expect(s.office.calls.filter((c) => c.startsWith("install:"))).toEqual([]);
    expect(unit(s, "shared")).toBe("active");
    expect(s.runner.appFiles("shared")).not.toEqual([]);
  };
  // She keeps her record: each app may run, and nothing of it was given up.
  const expectKept = (
    s: ReturnType<typeof setup>,
    answer: Awaited<ReturnType<typeof appsGiveUp>>,
  ) => {
    if (!("mayRun" in answer)) throw new Error("the apps were given up");
    expect(answer.mayRun).toEqual(
      ["hello", "idle"].map((name) => ({
        name,
        unit: s.router.unitName(name),
      })),
    );
    expect(answer.reason).not.toBe("");
    expect([...s.hashes.keys()].toSorted()).toEqual([
      "hello",
      "idle",
      "shared",
    ]);
    expect(s.notWanted).toEqual([]);
    return answer;
  };

  // MUTANTS: no teardown (dies on the units); every app on the runner (dies
  // on shared); the tokens kept (dies on the hashes); the run intent kept
  // (dies on notWanted: the next boot of the office starts them there).
  it("stops them through her runner, and no app of the other member", async () => {
    const s = shared();
    expectGivenUp(s, await appsGiveUp(ALICE, []));
    expect([unit(s, "hello"), unit(s, "idle")]).toEqual([
      "inactive",
      "inactive",
    ]);
    expect([s.runner.appFiles("hello"), s.runner.appFiles("idle")]).toEqual([
      [],
      [],
    ]);
  });

  // MUTANTS: a runner that is not ready counts as "nothing runs"; the apps
  // are given up when root stopped only some.
  it.each([
    ["none", []],
    ["only some", ["hello"]],
    ["only another member's", ["shared"]],
  ])(
    "names them all while her runner is not ready and root stopped %s",
    async (_which, stopped) => {
      const s = shared();
      s.moveTo("away");
      expectKept(s, await appsGiveUp(ALICE, stopped));
    },
  );

  // MUTANT: the public app keeps its flags (the office would show it as its
  // own public app, with no sandbox proved).
  it("gives them up when root stopped each one, and a public app is private", async () => {
    const s = shared(PUBLIC);
    s.moveTo("away");
    const answer = await appsGiveUp(ALICE, ["idle", "hello"]);
    expectGivenUp(s, answer);
    expect("left" in answer && madePrivateLine(answer.left)).toContain("hello");
    expect([s.apps[0]!.public === true, s.apps[0]!.isolated === true]).toEqual([
      false,
      false,
    ]);
  });

  // Her runner connects after root stopped them, and its connect starts an
  // app that has no unit (office-apps.ts). MUTANT: the names of root are
  // taken as proof while her runner answers.
  it("stops an app that her runner started again after root stopped it", async () => {
    const s = shared();
    expectGivenUp(s, await appsGiveUp(ALICE, ["hello", "idle"]));
    expect([unit(s, "hello"), unit(s, "idle")]).toEqual([
      "inactive",
      "inactive",
    ]);
  });

  // A runner that is connected and does not work must not hold the disable:
  // root stops the units again after the record is gone.
  it("gives them up when root stopped each one and her runner fails", async () => {
    const s = shared();
    s.runner.setManager("busFails");
    expectGivenUp(s, await appsGiveUp(ALICE, ["hello", "idle"]));
  });

  // MUTANT: a stop that fails counts as stopped.
  it("names them all when her runner cannot stop one, with the app that is private now", async () => {
    const s = shared(PUBLIC);
    s.runner.setManager("busFails");
    const answer = expectKept(s, await appsGiveUp(ALICE, []));
    expect(answer.madePrivate).toContain("hello");
    expect(answer.reason).toContain("hello");
  });

  // A sandbox move in flight can start the app after root's stop.
  it("keeps the record while an app moves into or out of its sandbox, also when root stopped it", async () => {
    const s = shared();
    s.moveTo("away");
    s.sandbox.busy.add("idle");
    expectKept(s, await appsGiveUp(ALICE, ["hello", "idle"]));
  });

  // MUTANT: a member with no app must have a runner that is ready (a broken
  // record could never be forgotten).
  it("has nothing to stop for a member with no app", async () => {
    const s = shared();
    s.moveTo("away");
    expect(await appsGiveUp("u-carol", [])).toEqual({ left: [] });
  });
});
