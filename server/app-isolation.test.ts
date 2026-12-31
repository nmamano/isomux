// Isolated apps: who may be isolated, the switch, and the boot pass. The switch
// runs against a small model of the office and systemd (World), so each case
// states what is true of the app, not which calls were made:
//   - a plain process never runs under a record that says isolated;
//   - an isolated app never has a token;
//   - a switch that fails puts everything back.
// Each step of the switch is made to fail, and to be the last one before a
// crash.

import { describe, expect, it } from "bun:test";
import {
  folderRefusal,
  ISOLATION_WATCH_MS,
  isIsolated,
  isolationChanging,
  isolationPrecheck,
  isolationRefusal,
  reconcileAppIsolation,
  setAppIsolated,
  type IsolationHost,
  type OfficeFolders,
  type SetIsolatedDeps,
} from "./app-isolation.ts";
import { folderResolver } from "./app-isolation-host.ts";
import { SANDBOX_PROGRAMS } from "./app-sandbox/spec.ts";
import type { AppRuntime } from "./app-supervisor.ts";
import type { AppRecord } from "../shared/types.ts";

const HOME = "/home/u";
const STATE = `${HOME}/.isomux`;

const record = (over: Partial<AppRecord> = {}): AppRecord => ({
  name: "hello",
  hostLabel: "hello",
  hostGen: 1,
  port: 21000,
  command: "bun run serve.ts",
  cwd: `${HOME}/site`,
  dataDir: `${STATE}/apps/data/hello`,
  userId: "u1",
  username: "Alice",
  createdBy: "AppBot",
  createdAt: 1,
  ...over,
});

it("app-isolation: only an absent or false value is plain", () => {
  for (const app of [{}, { isolated: undefined }, { isolated: false }])
    expect(isIsolated(app)).toBe(false);
  for (const isolated of [true, "yes", "false", 1, 0, null, {}, ""])
    expect([isolated, isIsolated({ isolated })]).toEqual([isolated, true]);
});

// --- who may be isolated ----------------------------------------------------

const office = (over: Partial<OfficeFolders> = {}): OfficeFolders => ({
  home: HOME,
  stateRoot: STATE,
  agentFolders: [],
  apps: [],
  ...over,
});
const other = (cwd: string, dataDir = `${STATE}/apps/data/other`) => ({
  name: "other",
  cwd,
  dataDir,
});
const same = (path: string) => path;

describe("app-isolation: the app's folder and the rest of the office", () => {
  const ask = (
    folders: Partial<OfficeFolders>,
    app: Partial<AppRecord> = {},
    realPath: (path: string) => string | null = same,
  ) => folderRefusal(record(app), office(folders), realPath);

  it("allows the app's own folder, its agent's, and neighbours", () => {
    expect(
      ask({
        agentFolders: [`${HOME}/site`, HOME, `${HOME}/site-two`],
        apps: [other(`${HOME}/site-three`)],
      }),
    ).toBeNull();
  });

  it("refuses a folder that holds another agent's or another app's", () => {
    expect(ask({ agentFolders: [`${HOME}/site/tools/bot`] })).toBeString();
    expect(ask({ apps: [other(`${HOME}/site/admin`)] })).toBeString();
    expect(
      ask({ apps: [other(`${HOME}/elsewhere`, `${HOME}/site/data`)] }),
    ).toBeString();
  });

  it("refuses a folder in or around any app's data folder, its own too", () => {
    expect(ask({}, { dataDir: `${HOME}/site/data` })).toBeString();
    expect(ask({}, { dataDir: `${HOME}/site` })).toBeString();
    expect(
      ask(
        { apps: [other(`${HOME}/elsewhere`, `${HOME}/store`)] },
        { cwd: `${HOME}/store/code` },
      ),
    ).toBeString();
  });

  // MUTANT: compares the stored paths. A link then hides what is inside.
  it("judges real paths, the app's and the others'", () => {
    const links =
      (map: Record<string, string>) =>
      (path: string): string | null =>
        map[path] ?? path;
    expect(
      ask({}, {}, links({ [`${HOME}/site`]: `${HOME}/.ssh` })),
    ).toBeString();
    expect(
      ask(
        { apps: [other(`${HOME}/link`)] },
        {},
        links({ [`${HOME}/link`]: `${HOME}/site/admin` }),
      ),
    ).toBeString();
    expect(ask({}, {}, () => null)).toBeString();
  });

  it("keeps the static rule: below home, away from the state root", () => {
    expect(ask({}, { cwd: HOME })).toBeString();
    expect(ask({}, { cwd: `${STATE}/apps` })).toBeString();
    expect(ask({}, { cwd: "/srv/site" })).toBeString();
  });
});

// The app's folder is on the host of its owner's OS user, the office's folders
// are on the office's (task b7fb422c).
describe("app-isolation: the real paths of two OS users", () => {
  const OWN = "/home/own";
  // Each host: its links, and each call it got.
  const pathHost = (links: Record<string, string>, down = false) => {
    const calls: string[][] = [];
    return {
      calls,
      realPaths: (paths: readonly string[]) => {
        calls.push([...paths]);
        return down
          ? null
          : paths.map((path) => (path in links ? links[path] : null));
      },
    };
  };
  const paths = {
    own: [`${OWN}/site`, `${OWN}/link`, `${OWN}/gone`],
    office: [`${HOME}/bot`],
  };

  it("asks each of the two hosts once, for its own paths", () => {
    const own = pathHost({
      [`${OWN}/site`]: `${OWN}/site`,
      [`${OWN}/link`]: `${OWN}/site/bot`,
      // It says so of a path that it was not asked for.
      [`${HOME}/bot`]: "/a/lie",
    });
    const office = pathHost({ [`${HOME}/bot`]: `${HOME}/real-bot` });
    const real = folderResolver(paths, { own, office });
    for (let i = 0; i < 2; i++)
      expect(
        [...paths.own, ...paths.office, "/home/third/bot"].map(real),
      ).toEqual([
        `${OWN}/site`,
        `${OWN}/site/bot`,
        null,
        `${HOME}/real-bot`,
        // A third member's runner is not asked: the path is judged by name.
        null,
      ]);
    expect([own.calls, office.calls]).toEqual([[paths.own], [paths.office]]);
  });

  it("an owner's host that does not answer refuses the app", () => {
    const real = folderResolver(paths, {
      own: pathHost({}, true),
      office: pathHost({ [`${HOME}/bot`]: `${HOME}/bot` }),
    });
    expect(real(`${HOME}/bot`)).toBe(`${HOME}/bot`);
    expect(
      folderRefusal(
        record({ cwd: `${OWN}/site`, dataDir: `${OWN}/.space/data` }),
        office({ home: OWN, stateRoot: `${OWN}/.space` }),
        real,
      ),
    ).toBeString();
  });

  it("finds an agent's folder behind a link of the owner's own", () => {
    const ask = (link: string) =>
      folderRefusal(
        record({ cwd: `${OWN}/site`, dataDir: `${OWN}/.space/data` }),
        office({
          home: OWN,
          stateRoot: `${OWN}/.space`,
          agentFolders: [`${OWN}/link`],
        }),
        folderResolver(paths, {
          own: pathHost({
            [`${OWN}/site`]: `${OWN}/site`,
            [`${OWN}/link`]: link,
          }),
          office: pathHost({}),
        }),
      );
    expect(ask(`${OWN}/site/bot`)).toBeString();
    expect(ask(`${OWN}/bot`)).toBeNull();
  });
});

const host = (over: Partial<IsolationHost> = {}): IsolationHost => ({
  platform: "linux",
  inContainer: false,
  program: (name) => `/usr/bin/${name}`,
  bwrapVersion: () => "0.9.0",
  office: () => ({ ...office(), realPath: same }),
  probe: () => Promise.resolve(null),
  ...over,
});

describe("app-isolation: where an app can be isolated", () => {
  it("passes on a server that has everything", () => {
    expect(isolationPrecheck(record(), host())).toBeNull();
  });

  it("refuses where it cannot work", () => {
    const cases: Record<string, Partial<IsolationHost>> = {
      "not Linux": { platform: "darwin" },
      "in a container": { inContainer: true },
      "bad folder": {
        office: () => ({ ...office({ home: "/home/other" }), realPath: same }),
      },
      "folder gone": { office: () => ({ ...office(), realPath: () => null }) },
    };
    for (const [what, over] of Object.entries(cases))
      expect([what, isolationPrecheck(record(), host(over))]).toEqual([
        what,
        expect.any(String),
      ]);
  });

  it("names each missing program", () => {
    for (const missing of SANDBOX_PROGRAMS)
      expect(
        isolationPrecheck(
          record(),
          host({ program: (n) => (n === missing ? null : `/usr/bin/${n}`) }),
        ),
      ).toContain(missing === "bwrap" ? "bubblewrap" : missing);
  });

  // --disable-userns came with 0.8. MUTANT: versions compared as text, which
  // puts 0.11 before 0.8.
  it("needs bubblewrap 0.8", () => {
    const at = (version: string | null) =>
      isolationPrecheck(record(), host({ bwrapVersion: () => version }));
    for (const version of ["0.8.0", "0.9.0", "0.11.0", "1.0.0"])
      expect([version, at(version)]).toEqual([version, null]);
    for (const version of ["0.7.9", "0.4.1", "", "new", null])
      expect([version, at(version)]).toEqual([version, expect.any(String)]);
  });

  it("asks the live probe last, and a probe that breaks is a refusal", async () => {
    let probes = 0;
    const ask = (
      answer: () => Promise<string | null>,
      over: Partial<IsolationHost> = {},
    ) =>
      isolationRefusal(
        record(),
        host({
          probe: () => {
            probes++;
            return answer();
          },
          ...over,
        }),
      );
    expect(await ask(() => Promise.resolve(null))).toBeNull();
    expect(await ask(() => Promise.resolve("the port answered"))).toContain(
      "the port answered",
    );
    expect(await ask(() => Promise.reject(new Error("broken")))).toBeString();
    expect(probes).toBe(3);
    expect(
      await ask(() => Promise.resolve(null), { inContainer: true }),
    ).toBeString();
    expect(probes).toBe(3);
  });
});

// --- the switch -------------------------------------------------------------

type Kind = "plain" | "isolated";
class Crash extends Error {}
// The model's own reading, apart from the code under test.
const asIsolated = (app: { isolated?: unknown }): Kind =>
  app.isolated !== undefined && app.isolated !== false ? "isolated" : "plain";

// The office's facts about one app, and systemd's.
class World {
  record: AppRecord;
  unit: Kind;
  running: Kind | null;
  hash: string | null = null;
  tokenFile: string | null = null;
  clock = 0;
  startedAt = -60_000;
  restarts = 0;
  // The mutating calls that took effect, in order.
  steps: string[] = [];
  // Rules broken at any moment of the run.
  broken: string[] = [];
  // Runs before each step; it may throw.
  before: (step: string, index: number) => void = () => {};
  // How the next isolated process behaves.
  readyAfterMs = 300;
  onTick: () => void = () => {};
  stopWorks = true;
  // On a member's host a stop is only queued, and the app needs this long.
  stopTakesMs = 0;
  private stopsAt: number | null = null;
  // The app's owner may run apps.
  mayRun = true;
  private minted = 0;
  private dead = false;

  constructor(kind: Kind, running = true) {
    this.record = record(kind === "isolated" ? { isolated: true } : {});
    this.unit = kind;
    this.running = running ? kind : null;
    if (kind === "plain") this.hash = this.tokenFile = "token-0";
  }

  private step(name: string, act: () => void): void {
    if (this.dead) throw new Crash();
    try {
      this.before(name, this.steps.length);
    } catch (err) {
      this.dead = err instanceof Crash;
      throw err;
    }
    this.steps.push(name);
    act();
    if (asIsolated(this.record) === "isolated" && this.running === "plain")
      this.broken.push(`after ${name}: a plain process, record isolated`);
    if (this.running === "isolated" && (this.hash || this.tokenFile))
      this.broken.push(`after ${name}: an isolated process has a token`);
  }

  private begin(): void {
    this.stopsAt = null;
    this.running = this.unit;
    this.startedAt = this.clock;
    this.restarts = 0;
  }

  restart(): void {
    this.step("restart", () => this.begin());
  }

  // The office comes back after a crash.
  reboot(): void {
    this.dead = false;
    this.before = () => {};
  }

  readonly deps: SetIsolatedDeps = {
    registry: {
      get: (name) => (name === this.record.name ? { ...this.record } : null),
      update: (name, patch) => {
        if (name !== this.record.name) return null;
        this.step("update", () => {
          const { isolated: old, ...rest } = this.record;
          const next = patch.isolated ?? old;
          this.record = next ? { ...rest, isolated: next } : rest;
        });
        return { ...this.record };
      },
    },
    tokens: {
      mint: () => {
        this.step("mint", () => void (this.hash = `token-${++this.minted}`));
        return this.hash!;
      },
      revoke: () => this.step("revoke", () => void (this.hash = null)),
    },
    supervisor: {
      stop: () =>
        this.step("stop", () => {
          if (!this.stopWorks || this.running === null) return;
          if (this.stopTakesMs === 0) this.running = null;
          else this.stopsAt = this.clock + this.stopTakesMs;
        }),
      // As systemd: it takes the place of a queued stop, and the process that
      // still runs goes on.
      start: () =>
        this.step("start", () => {
          this.stopsAt = null;
          if (this.running === null) this.begin();
        }),
      regenerate: (app) =>
        this.step("regenerate", () => void (this.unit = asIsolated(app))),
      states: (names) =>
        new Map<string, AppRuntime>(
          names.map((name) => [
            name,
            {
              state: this.running ? "running" : "stopped",
              restartCount: this.restarts,
            },
          ]),
        ),
      provablyNotRunning: () => this.running === null,
      provisionToken: (_name, raw) =>
        this.step("provision", () => void (this.tokenFile = raw)),
      removeToken: () =>
        this.step("removeToken", () => void (this.tokenFile = null)),
      isolationActive: () =>
        this.running === "isolated" &&
        this.clock - this.startedAt >= this.readyAfterMs,
    },
    refusal: () => Promise.resolve(null),
    refuseStart: () => {
      if (!this.mayRun) throw new Error("the owner is gone");
    },
    sleep: (ms) => {
      this.clock += Math.max(1, ms);
      if (this.stopsAt !== null && this.clock >= this.stopsAt)
        this.running = this.stopsAt = null;
      this.onTick();
      return Promise.resolve();
    },
    now: () => this.clock,
  };

  // Everything the switch may change, without the token's value.
  facts() {
    const none = this.hash === null && this.tokenFile === null;
    return {
      record: asIsolated(this.record),
      unit: this.unit,
      running: this.running,
      token: none ? "none" : this.hash === this.tokenFile ? "good" : "half",
    };
  }
}

const settled = (kind: Kind, running: boolean) => ({
  record: kind,
  unit: kind,
  running: running ? kind : null,
  token: kind === "plain" ? "good" : "none",
});

for (const on of [true, false]) {
  const from: Kind = on ? "plain" : "isolated";
  const to: Kind = on ? "isolated" : "plain";
  // The steps of a switch that works, to walk over below.
  const stepsOf = async () => {
    const world = new World(from);
    await setAppIsolated(world.deps, "hello", on);
    expect(world.steps.length).toBeGreaterThan(4);
    return world.steps;
  };

  describe(`app-isolation: a switch to ${to}`, () => {
    // MUTANT: a queued stop is taken for a done one, or for a failed one.
    it("changes the record, the unit, the process and the token, also when the stop is only queued", async () => {
      for (const stopTakesMs of [0, 9_000]) {
        const world = new World(from);
        world.stopTakesMs = stopTakesMs;
        const result = await setAppIsolated(world.deps, "hello", on);
        expect(result).toEqual({ ok: true, app: world.record });
        expect(world.facts()).toEqual(settled(to, true));
        expect(world.broken).toEqual([]);
      }
    });

    it("leaves a stopped app stopped", async () => {
      const world = new World(from, false);
      const result = await setAppIsolated(world.deps, "hello", on);
      expect(result.ok).toBe(true);
      expect(world.facts()).toEqual(settled(to, false));
      expect(world.steps).not.toContain("start");
    });

    // MUTANTS: no check before the start of the switch, or of the way back.
    it("starts nothing when the app may not run, and says so", async () => {
      const world = new World(from);
      world.mayRun = false;
      const result = await setAppIsolated(world.deps, "hello", on);
      expect(result).toEqual({
        ok: false,
        restored: false,
        error: expect.stringContaining("the owner is gone"),
      });
      expect(world.steps).not.toContain("start");
      expect(world.broken).toEqual([]);
      expect(world.facts()).toEqual(settled(from, false));
      expect(isolationChanging("hello")).toBe(false);
    });

    it("puts everything back when any one step fails", async () => {
      const steps = await stepsOf();
      for (let at = 0; at < steps.length * 2; at++) {
        const world = new World(from);
        // Each step with a stop that ends at once, then with a queued one.
        world.stopTakesMs = at < steps.length ? 0 : 2_000;
        const failAt = at % steps.length;
        world.before = (_step, index) => {
          if (index !== failAt) return;
          world.before = () => {};
          throw new Error("the disk is full");
        };
        const result = await setAppIsolated(world.deps, "hello", on);
        const label = `step ${failAt} (${steps[failAt]}), stop ${world.stopTakesMs}`;
        expect([label, world.broken]).toEqual([label, []]);
        // A step whose failure the switch can live with ends it done, not half.
        expect([label, world.facts()]).toEqual([
          label,
          settled(result.ok ? to : from, true),
        ]);
        if (!result.ok) {
          expect(result.restored).toBe(true);
          expect(result.error).toContain("the disk is full");
        }
        expect(isolationChanging("hello")).toBe(false);
      }
    });

    it("stays closed when a step never works, also while it puts back", async () => {
      for (const verb of new Set(await stepsOf())) {
        const world = new World(from);
        world.before = (step) => {
          if (step === verb) throw new Error(`${verb} never works`);
        };
        const result = await setAppIsolated(world.deps, "hello", on);
        expect([verb, world.broken]).toEqual([verb, []]);
        // An answer that claims an end state has it.
        const claimed = result.ok ? to : result.restored ? from : null;
        if (claimed)
          expect([verb, world.facts()]).toEqual([verb, settled(claimed, true)]);
      }
    });

    it("a crash after any step leaves nothing that boot cannot repair", async () => {
      const steps = await stepsOf();
      for (let at = 0; at <= steps.length; at++) {
        const world = new World(from);
        world.before = (_step, index) => {
          if (index === at) throw new Crash();
        };
        await setAppIsolated(world.deps, "hello", on).catch(() => {});
        const label = `crash at step ${at} (${steps[at] ?? "end"})`;
        expect([label, world.broken]).toEqual([label, []]);
        // Off: a plain unit under an isolated record starts by itself when the
        // server restarts, before the office can compare the two.
        const crashed = world.facts();
        if (!on)
          expect([label, crashed.record, crashed.unit]).not.toEqual([
            label,
            "isolated",
            "plain",
          ]);
        world.reboot();
        reconcileAppIsolation(bootDeps([world]));
        const facts = world.facts();
        expect([label, facts.unit]).toEqual([label, facts.record]);
        if (facts.record === "isolated")
          expect([label, facts.token]).toEqual([label, "none"]);
        expect([label, world.broken]).toEqual([label, []]);
      }
    });
  });
}

describe("app-isolation: the watch after a switch on", () => {
  const failing = async (setup: (world: World) => void) => {
    const world = new World("plain");
    setup(world);
    const result = await setAppIsolated(world.deps, "hello", true);
    expect(world.broken).toEqual([]);
    expect(result).toMatchObject({ ok: false, restored: true });
    expect(world.facts()).toEqual(settled("plain", true));
    return world;
  };
  const ranFor = (world: World, ms: number) =>
    world.running === "isolated" && world.clock - world.startedAt > ms;

  // A program below home is not there in the sandbox: the app ends.
  it("puts back an app that ends late in the watch", async () => {
    await failing((world) => {
      world.onTick = () => {
        if (ranFor(world, ISOLATION_WATCH_MS - 1500)) world.running = null;
      };
    });
  });

  // MUTANT: only the state is read, and a crash loop is "running" between two
  // crashes.
  it("puts back an app that systemd restarted", async () => {
    await failing((world) => {
      world.onTick = () => {
        if (ranFor(world, 2000)) world.restarts = 1;
      };
    });
  });

  // MUTANT: trusts "running" without the proof.
  it("puts back an app whose walls are never proved, in bounded time", async () => {
    const world = await failing((w) => {
      w.readyAfterMs = Number.POSITIVE_INFINITY;
      // The way back waits for a queued stop too.
      w.stopTakesMs = 2_000;
    });
    expect(world.clock).toBeLessThan(120_000);
  });

  it("watches for the whole time", async () => {
    const world = new World("plain");
    expect((await setAppIsolated(world.deps, "hello", true)).ok).toBe(true);
    expect(world.clock - world.startedAt).toBeGreaterThanOrEqual(
      ISOLATION_WATCH_MS,
    );
  });
});

describe("app-isolation: a switch that does not begin", () => {
  it("touches nothing when the app cannot be isolated, and says why", async () => {
    const world = new World("plain");
    const result = await setAppIsolated(
      { ...world.deps, refusal: () => Promise.resolve("no nft here") },
      "hello",
      true,
    );
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining("no nft here"),
      restored: true,
    });
    expect(world.steps).toEqual([]);
  });

  // The way back must work on a server that lost a program.
  it("turns off without that check", async () => {
    const world = new World("isolated");
    const result = await setAppIsolated(
      { ...world.deps, refusal: () => Promise.resolve("no nft here") },
      "hello",
      false,
    );
    expect(result.ok).toBe(true);
    expect(world.facts()).toEqual(settled("plain", true));
  });

  it("refuses an app that does not exist", async () => {
    const world = new World("plain");
    expect((await setAppIsolated(world.deps, "gone", true)).ok).toBe(false);
    expect(world.steps).toEqual([]);
  });

  // systemd answered, and the process still runs.
  it("goes no further when the app does not stop", async () => {
    const world = new World("plain");
    world.stopWorks = false;
    const result = await setAppIsolated(world.deps, "hello", true);
    expect(result.ok).toBe(false);
    expect(world.broken).toEqual([]);
    expect(world.facts()).toEqual(settled("plain", true));
  });

  it("does one switch at a time, for each app", async () => {
    const world = new World("plain");
    let release = (_reason: string | null) => {};
    const first = setAppIsolated(
      { ...world.deps, refusal: () => new Promise((ok) => (release = ok)) },
      "hello",
      true,
    );
    expect(isolationChanging("hello")).toBe(true);
    expect(isolationChanging("other")).toBe(false);
    const second = await setAppIsolated(world.deps, "hello", true);
    expect(second.ok).toBe(false);
    expect(world.steps).toEqual([]);
    expect(isolationChanging("hello")).toBe(true);
    release(null);
    expect((await first).ok).toBe(true);
    expect(isolationChanging("hello")).toBe(false);
  });
});

// --- boot -------------------------------------------------------------------

type BootDeps = Parameters<typeof reconcileAppIsolation>[0];

function bootDeps(worlds: World[], over: Partial<BootDeps> = {}): BootDeps {
  const of = (name: string) => {
    const world = worlds.find((w) => w.record.name === name);
    if (!world) throw new Error(`no app ${name}`);
    return world;
  };
  return {
    list: () => worlds.map((w) => ({ ...w.record })),
    refusal: () => null,
    mayRun: () => true,
    tokens: {
      names: () =>
        worlds.filter((w) => w.hash !== null).map((w) => w.record.name),
      revoke: (name) => of(name).deps.tokens.revoke(name),
    },
    supervisor: {
      unitIsolationCurrent: (app) => of(app.name).unit === asIsolated(app),
      readToken: (name) => of(name).tokenFile,
      removeToken: (name) => of(name).deps.supervisor.removeToken(name),
      stop: (name) => of(name).deps.supervisor.stop(name),
      restart: (name) => of(name).restart(),
      regenerateFiles: (app) => of(app.name).deps.supervisor.regenerate(app),
      reloadUnits: () => true,
      states: (names) =>
        new Map(
          names.map((name) => [
            name,
            of(name).deps.supervisor.states([name]).get(name)!,
          ]),
        ),
    },
    ...over,
  };
}
const named = (name: string, world: World) => {
  world.record = { ...world.record, name };
  return world;
};
// A plain process, with its token, under a record that says isolated.
const openApp = (name: string) => {
  const world = named(name, new World("isolated"));
  world.unit = world.running = "plain";
  world.hash = world.tokenFile = "old";
  return world;
};

describe("app-isolation: boot", () => {
  it("repairs each app whose unit and record disagree, and only once", () => {
    const open = openApp("open");
    // The other way round, at rest.
    const shut = named("shut", new World("plain", false));
    shut.unit = "isolated";
    // Right as they are.
    const fine = named("fine", new World("isolated"));
    const plain = named("plain", new World("plain"));
    const worlds = [open, shut, fine, plain];

    const report = reconcileAppIsolation(bootDeps(worlds));
    expect(report.fixed.sort()).toEqual(["open", "shut"]);
    expect(report.failed).toEqual([]);
    expect(open.facts()).toEqual(settled("isolated", true));
    expect(open.steps.indexOf("stop")).toBeLessThan(
      open.steps.indexOf("regenerate"),
    );
    expect(shut.facts()).toMatchObject({ unit: "plain", running: null });
    expect([...fine.steps, ...plain.steps]).toEqual([]);

    for (const world of worlds) world.steps = [];
    expect(reconcileAppIsolation(bootDeps(worlds))).toEqual({
      fixed: [],
      failed: [],
    });
    expect(worlds.flatMap((w) => w.steps)).toEqual([]);
  });

  // MUTANT: start in place of restart. On a member's host it replaces the
  // queued stop, and the open process goes on under a record that says isolated.
  it("ends the old process also when its stop is only queued", async () => {
    const open = openApp("open");
    open.stopTakesMs = 2_000;
    expect(reconcileAppIsolation(bootDeps([open])).fixed).toEqual(["open"]);
    await open.deps.sleep(5_000);
    expect(open.facts()).toEqual(settled("isolated", true));
  });

  // A crash in the middle of a switch leaves the app stopped, and nobody
  // asked for that. One that a member stopped stays so.
  it("starts an app that a cut switch had stopped", () => {
    const cut = named("cut", new World("isolated", false));
    cut.unit = "plain";
    cut.record.shouldRun = true;
    const off = named("off", new World("isolated", false));
    off.unit = "plain";
    off.record.shouldRun = false;
    reconcileAppIsolation(bootDeps([cut, off]));
    expect(cut.facts()).toMatchObject(settled("isolated", true));
    expect(off.facts()).toMatchObject(settled("isolated", false));
  });

  // Task 009f2031: the owner lost the right to run apps, which stops the app
  // and leaves its run mark. Its unit still gets the new sandbox settings.
  // MUTANTS: the restart looks only at the mark or the state (dies: barred
  // runs); a barred app skipped (dies: its unit stays plain); it is reported
  // as failed.
  it("gives an app that may not run its new unit, and does not start it", () => {
    const stopped = named("stopped", new World("isolated", false));
    stopped.unit = "plain";
    stopped.record.shouldRun = true;
    // After a reboot of the box, systemd started it.
    const up = openApp("up");
    const allowed = named("allowed", new World("isolated", false));
    allowed.unit = "plain";
    allowed.record.shouldRun = true;
    const report = reconcileAppIsolation(
      bootDeps([stopped, up, allowed], {
        mayRun: (app) => app.name === "allowed",
      }),
    );
    expect(report).toEqual({ fixed: ["stopped", "up", "allowed"], failed: [] });
    expect(stopped.facts()).toMatchObject(settled("isolated", false));
    expect(up.facts()).toMatchObject(settled("isolated", false));
    expect(allowed.facts()).toMatchObject(settled("isolated", true));
    expect([...stopped.steps, ...up.steps]).not.toContain("restart");
  });

  it("drops a token that an isolated app still has", () => {
    const app = new World("isolated");
    app.hash = app.tokenFile = "left over";
    reconcileAppIsolation(bootDeps([app]));
    expect(app.facts().token).toBe("none");
  });

  // Another agent's folder is now inside the app's, or a program is gone.
  it("stops an isolated app that may not run now, and leaves the plain ones", () => {
    const bad = named("bad", new World("isolated"));
    const plain = named("plain", new World("plain"));
    const report = reconcileAppIsolation(
      bootDeps([bad, plain], { refusal: () => "nft is missing" }),
    );
    expect(report.failed).toEqual(["bad"]);
    expect(bad.running).toBeNull();
    expect(plain.facts()).toEqual(settled("plain", true));
    expect(plain.steps).toEqual([]);
  });

  it("leaves an app stopped when its unit cannot be written, and goes on", () => {
    const bad = openApp("bad");
    bad.before = (step) => {
      if (step === "regenerate") throw new Error("read-only disk");
    };
    const next = openApp("next");
    const report = reconcileAppIsolation(bootDeps([bad, next]));
    expect(report).toEqual({ fixed: ["next"], failed: ["bad"] });
    expect(bad.running).toBeNull();
    expect(next.running).toBe("isolated");
  });

  // An update can change what every sandboxed unit must say (task 5b6c710b).
  // MUTANTS: a reload for each app; a restart before the reload (dies: the
  // process starts from the old unit).
  it("reloads once for all the units it wrote, before any app starts", () => {
    const worlds = [openApp("a"), openApp("b"), openApp("c")];
    const deps = bootDeps(worlds);
    let reloads = 0;
    const report = reconcileAppIsolation({
      ...deps,
      supervisor: {
        ...deps.supervisor,
        reloadUnits: () => {
          reloads++;
          expect(worlds.map((w) => [w.unit, w.running])).toEqual(
            worlds.map(() => ["isolated", null]),
          );
          return true;
        },
      },
    });
    expect([reloads, report.fixed.sort()]).toEqual([1, ["a", "b", "c"]]);
    for (const world of worlds)
      expect(world.facts()).toEqual(settled("isolated", true));
  });

  // MUTANT: the apps start on the unit that systemd still holds (dies: an open
  // process under a record that says isolated).
  it("starts no app when systemd does not load the new units", () => {
    const open = openApp("open");
    const deps = bootDeps([open]);
    const report = reconcileAppIsolation({
      ...deps,
      supervisor: {
        ...deps.supervisor,
        reloadUnits: () => {
          throw new Error("systemd refused");
        },
      },
    });
    expect(report).toEqual({ fixed: [], failed: ["open"] });
    expect([open.running, open.steps.includes("restart")]).toEqual([
      null,
      false,
    ]);
  });

  it("does not touch an app whose host is not ready", () => {
    const away = openApp("away");
    const report = reconcileAppIsolation(
      bootDeps([away], { skip: (app) => app.name === "away" }),
    );
    expect(report).toEqual({ fixed: [], failed: [] });
    expect(away.steps).toEqual([]);
  });
});
