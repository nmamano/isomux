// A member's apps when their OS user changes (member-app-move.ts, slice 3b
// of task b94dfd25), through the real router and the member's real
// supervisor on a fake runner. The properties:
// - enable: the office's teardown, then her host's install with a new
//   token; an app runs again only when it ran;
// - disable: her host's teardown, then the office's install, and the office
//   never reads a file back from her host;
// - a host that cannot run apps: the app stays stopped and its token goes;
// - a teardown that fails puts back what left and stops the move;
// - a slow stop is tried again;
// - an app whose owner may not run apps any more is not started on the new
//   host (task 009f2031);
// - a public app is private before the first teardown, and leaves its sandbox
//   only after its own (task b7fb422c);
// - a disable that keeps the files gives the apps up: each one is stopped, by
//   her runner or by root, or the answer names those that may still run (task
//   0b07e33e).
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
  let where: "office" | "member" | "away" = start;
  let key: object = {};
  const barred = new Set<string>();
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
    barred,
    // "away": her runner is not connected.
    moveTo: (next: "office" | "member" | "away") => {
      where = next;
      key = {};
    },
  };
}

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
      s.barred.clear();
      s.router.start("hello");
      expect(state()).toBe("running");
      // Its token came with the move, so it needs no other repair.
      expect(s.router.readToken("hello")).toBe(s.hashes.get("hello")!);
    },
  );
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
