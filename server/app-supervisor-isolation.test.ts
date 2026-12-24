// The supervisor and isolated apps: the unit of one, the refusals, and the
// proof that the process running now is sandboxed. Against a fake host, as
// app-supervisor.test.ts; the sandbox itself is app-sandbox/sandbox.live.test.ts.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createAppSecrets } from "./app-secrets.ts";
import {
  parseSpec,
  readyFilePath,
  SANDBOX_PROGRAMS,
  SANDBOX_REFUSED_EXIT,
  type SandboxSpec,
} from "./app-sandbox/spec.ts";
import {
  createAppSupervisor,
  type RunResult,
  type SandboxPlace,
  type SupervisorHost,
} from "./app-supervisor.ts";
import { reconcileAppTokens } from "./app-token-reconcile.ts";
import { STATE_ROOT } from "./config.ts";
import { memberSandboxRunner } from "./member-runtime.ts";
import type { AppRecord } from "../shared/types.ts";

const UNIT = "isomux-app-hello.service";
const UNIT_PATH = `/units/${UNIT}`;
const LAUNCHER = "/launchers/hello.sh";
const READY = () => readyFilePath(LAUNCHER);

let dir = "";
// Every character that systemd's quoting or a JSON argument could change.
let cwd = "";
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "isomux-iso-unit-")));
  cwd = join(dir, `my "site" $HOME 100% \\n`);
  mkdirSync(cwd);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const record = (over: Partial<AppRecord> = {}): AppRecord => ({
  name: "hello",
  hostLabel: "hello",
  hostGen: 1,
  port: 21000,
  command: "bun run serve.ts",
  cwd,
  dataDir: "/state/apps/data/hello",
  userId: null,
  username: null,
  createdBy: "AppBot",
  createdAt: 1,
  memoryMb: 512,
  isolated: true,
  ...over,
});

interface Rig {
  files: Map<string, string>;
  // Every path written, also with the same bytes.
  writes: string[];
  runs: string[][];
  // What `systemctl show` says of the unit.
  show: { props: string; code: number };
  supervisor: ReturnType<typeof createAppSupervisor>;
}

function rig(
  app: AppRecord,
  options: {
    refusal?: string | null;
    without?: string;
    isolation?: false;
    place?: SandboxPlace;
  } = {},
): Rig {
  const files = new Map<string, string>();
  const writes: string[] = [];
  const runs: string[][] = [];
  const show = {
    props: `Id=${UNIT}\nLoadState=loaded\nActiveState=inactive\nNRestarts=0\n`,
    code: 0,
  };
  const host: SupervisorHost = {
    unitDir: "/units",
    launcherDir: "/launchers",
    writeFile: (path, contents) => {
      writes.push(path);
      files.set(path, contents);
    },
    readFile: (path) => files.get(path) ?? null,
    removeFile: (path) => void files.delete(path),
    run: (argv): RunResult => {
      runs.push(argv);
      if (argv.includes("--property=NeedDaemonReload"))
        return { code: 0, stdout: "no\n", stderr: "" };
      return argv[2] === "show"
        ? { code: show.code, stdout: show.props, stderr: "" }
        : { code: 0, stdout: "", stderr: "" };
    },
  };
  const supervisor = createAppSupervisor({
    host,
    unitPrefix: "isomux-app-",
    runtimeBinDir: "/rt/bin",
    now: () => 0,
    appHostDomain: () => "office.example",
    ...(options.isolation === false
      ? {}
      : {
          isolation: {
            record: (name) => (name === app.name ? app : null),
            refusal: () => options.refusal ?? null,
            program: (name) =>
              name === options.without ? null : `/usr/bin/${name}`,
            ...(options.place ? { place: options.place } : {}),
          },
        }),
  });
  return { files, writes, runs, show, supervisor };
}

const lines = (unit: string): string[] =>
  unit
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
const value = (unit: string, key: string): string | undefined =>
  lines(unit)
    .find((l) => l.startsWith(`${key}=`))
    ?.slice(key.length + 1);

// An Exec line, split as systemd does: double quotes, backslash escapes, then
// %% and $$ (systemd.service(5), "Command lines").
function execArgs(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === " ") {
      i++;
      continue;
    }
    let arg = "";
    const quoted = line[i] === '"';
    if (quoted) i++;
    while (i < line.length && line[i] !== (quoted ? '"' : " ")) {
      if (line[i] === "\\") {
        if (!'"\\'.includes(line[i + 1]))
          throw new Error(`escape \\${line[i + 1]} changes the text`);
        i++;
      }
      arg += line[i++];
    }
    if (quoted) i++;
    if (/(^|[^%])%([^%]|$)/.test(arg.replaceAll("%%", "")))
      throw new Error(`a bare % in ${arg}`);
    if (arg.replaceAll("$$", "").includes("$"))
      throw new Error(`a bare $ in ${arg}`);
    args.push(arg.replaceAll("%%", "%").replaceAll("$$", "$"));
  }
  return args;
}

const isolatedUnit = (app = record()): string => {
  const r = rig(app);
  r.supervisor.regenerate(app);
  return r.files.get(UNIT_PATH) ?? "";
};

describe("app-supervisor: the unit of an isolated app", () => {
  it("starts the runner with the whole spec, whatever the folder's name", () => {
    const args = execArgs(value(isolatedUnit(), "ExecStart") ?? "");
    const spec = parseSpec(args.at(-1)!);
    expect(spec).toEqual({
      name: "hello",
      port: 21000,
      cwd,
      dataDir: "/state/apps/data/hello",
      launcher: LAUNCHER,
      secretsFile: expect.stringMatching(/\/hello\.env$/),
      readyFile: READY(),
      home: realpathSync(homedir()),
      stateRoot: expect.any(String),
      bun: expect.stringMatching(/^\//),
      programs: Object.fromEntries(
        SANDBOX_PROGRAMS.map((name) => [name, `/usr/bin/${name}`]),
      ) as SandboxSpec["programs"],
      memoryMb: 512,
    });
    expect(realpathSync(spec.stateRoot)).toBe(realpathSync(STATE_ROOT));
    expect(args.some((a) => a.endsWith("/app-sandbox/run.ts"))).toBe(true);
    // Nothing of the app starts beside the runner.
    expect(args).not.toContain("/bin/sh");
  });

  // Bun reads .env and bunfig.toml (with its preload) from the folder it
  // starts in, and systemd puts an EnvironmentFile into the runner itself.
  it("gives the runner neither the app's folder nor its secrets", () => {
    const unit = isolatedUnit();
    expect(value(unit, "WorkingDirectory")).toBe("/");
    expect(value(unit, "EnvironmentFile")).toBeUndefined();
    // The boot passes read these here.
    expect(unit).toContain('Environment="PORT=21000"');
    expect(unit).toContain('Environment="ISOMUX_APP_NAME=hello"');
  });

  it("holds the app to limits a stranger cannot pass", () => {
    const unit = isolatedUnit();
    expect({
      MemoryMax: value(unit, "MemoryMax"),
      MemorySwapMax: value(unit, "MemorySwapMax"),
      LimitFSIZE: value(unit, "LimitFSIZE"),
      // 1, not 0: with 0 the kernel still hands the crash to the core program,
      // which runs as root outside the sandbox.
      LimitCORE: value(unit, "LimitCORE"),
      KillMode: value(unit, "KillMode"),
      RestartPreventExitStatus: value(unit, "RestartPreventExitStatus"),
      Restart: value(unit, "Restart"),
    }).toEqual({
      MemoryMax: "512M",
      MemorySwapMax: "0",
      LimitFSIZE: "2G",
      LimitCORE: "1",
      KillMode: "mixed",
      RestartPreventExitStatus: String(SANDBOX_REFUSED_EXIT),
      Restart: "on-failure",
    });
    expect(Number(value(unit, "TasksMax"))).toBeGreaterThan(64);
    expect(Number(value(unit, "LimitNOFILE"))).toBeGreaterThan(1000);
    expect(Number(value(unit, "OOMScoreAdjust"))).toBeGreaterThan(0);
  });

  it("limits the CPU also when nobody stated a limit", () => {
    expect(value(isolatedUnit(), "CPUQuota")).toMatch(/^[1-9]\d*%$/);
    expect(value(isolatedUnit(record({ cpus: 1.5 })), "CPUQuota")).toBe("150%");
  });
});

// An owner with their own OS user (task b7fb422c): the runner is the one file
// of their runtime, and every path of the spec is on their host.
describe("app-supervisor: the unit of an isolated app in its owner's own OS user", () => {
  const place: SandboxPlace = {
    runner: memberSandboxRunner("/rt/bin"),
    home: "/home/ann",
    stateRoot: "/home/ann/.space",
    // Only their host can say it: neither path is on this one.
    realPath: (path) => (path === "/home/ann/link" ? "/home/ann/site" : null),
  };
  const app = record({ cwd: "/home/ann/link", userId: "u-ann" });

  it("starts their runner with a spec of their own places", () => {
    const r = rig(app, { place });
    r.supervisor.regenerate(app);
    const args = execArgs(value(r.files.get(UNIT_PATH)!, "ExecStart") ?? "");
    expect(args.slice(1, -1)).toEqual(["/rt/bin/runner.js", "app-sandbox"]);
    const spec = parseSpec(args.at(-1)!);
    expect({
      cwd: spec.cwd,
      home: spec.home,
      stateRoot: spec.stateRoot,
      bun: [spec.bun, args[0]],
    }).toEqual({
      cwd: "/home/ann/site",
      home: "/home/ann",
      stateRoot: "/home/ann/.space",
      bun: ["/rt/bin/bun", "/rt/bin/bun"],
    });
    // The probe of the switch tests the same command.
    expect(r.supervisor.sandboxCommand!(app)).toEqual(args);
  });

  // MUTANT: isSandboxUnit knows the office's runner only.
  it("knows its unit as a sandboxed one: starts it, restores it, and finds it current", () => {
    const r = rig(app, { place });
    r.supervisor.regenerate(app);
    const unit = r.files.get(UNIT_PATH)!;
    expect(r.supervisor.unitIsolationCurrent(app)).toBe(true);
    expect(
      r.supervisor.unitIsolationCurrent({ ...app, isolated: undefined }),
    ).toBe(false);
    r.supervisor.start("hello");
    r.supervisor.restoreUnitFile("hello", unit);
    expect(r.runs.map((argv) => argv[2])).toContain("start");
  });

  it("takes no other unit for a sandboxed one, whatever it names", () => {
    for (const exec of [
      "/bin/sh /home/ann/.space/apps/units/hello.sh",
      `/rt/bin/bun /rt/bin/runner.js entry app-sandbox`,
      `"/bin/sh" "/home/ann/runner.js app-sandbox.sh"`,
    ]) {
      const r = rig(app, { place });
      r.files.set(UNIT_PATH, `[Service]\nExecStart=${exec}\n`);
      expect(() => r.supervisor.start("hello")).toThrow(/sandbox/);
      expect(r.runs.map((argv) => argv[2])).not.toContain("start");
    }
  });
});

describe("app-supervisor: an isolated app is isolated or refused", () => {
  const PLAIN = "[Service]\nExecStart=/bin/sh /launchers/hello.sh\n";
  const verbs: Record<string, (r: Rig, app: AppRecord) => void> = {
    install: (r, app) => r.supervisor.install(app),
    reinstall: (r, app) => r.supervisor.reinstall(app),
    regenerate: (r, app) => r.supervisor.regenerate(app),
    regenerateFiles: (r, app) => r.supervisor.regenerateFiles(app),
    restoreUnitFile: (r) => r.supervisor.restoreUnitFile("hello", PLAIN),
    start: (r) => r.supervisor.start("hello"),
    restart: (r) => r.supervisor.restart("hello"),
  };
  const activated = (r: Rig) =>
    r.runs
      .map((argv) => argv[2])
      .filter((verb) => ["enable", "start", "restart"].includes(verb));

  for (const [verb, act] of Object.entries(verbs)) {
    it(`${verb} throws the reason, writes no unit and starts nothing`, () => {
      const app = record();
      const r = rig(app, { refusal: "nft is not installed" });
      expect(() => act(r, app)).toThrow(/nft is not installed/);
      expect(r.files.has(UNIT_PATH)).toBe(false);
      expect(activated(r)).toEqual([]);
    });
  }

  // MUTANT: the start asks only whether the app may be isolated.
  it("does not start a plain unit under a record that says isolated", () => {
    for (const verb of ["start", "restart"]) {
      const app = record();
      const r = rig(app);
      r.files.set(UNIT_PATH, PLAIN);
      expect(() => verbs[verb](r, app)).toThrow();
      expect(activated(r)).toEqual([]);
      r.supervisor.regenerate(app);
      verbs[verb](r, app);
      expect(activated(r)).toEqual([verb]);
    }
  });

  // A member's own supervisor has no isolation at all.
  it("refuses with no isolation set up, and with a program gone", () => {
    for (const options of [{ isolation: false as const }, { without: "nft" }]) {
      const app = record();
      const r = rig(app, options);
      expect(() => r.supervisor.install(app)).toThrow();
      expect(r.files.has(UNIT_PATH)).toBe(false);
      expect(activated(r)).toEqual([]);
    }
  });

  it("reads a damaged flag as isolated", () => {
    const app = record({ isolated: "yes" as unknown as boolean });
    const r = rig(app, { refusal: "no" });
    expect(() => r.supervisor.regenerate(app)).toThrow();
    expect(r.files.has(UNIT_PATH)).toBe(false);
  });

  it("still stops a refused app", () => {
    const r = rig(record(), { refusal: "nft is not installed" });
    r.supervisor.stop("hello");
    expect(r.runs.map((argv) => argv[2])).toContain("stop");
  });

  it("restores a unit of an isolated app that is isolated", () => {
    const app = record();
    const r = rig(app);
    r.supervisor.regenerate(app);
    const unit = r.files.get(UNIT_PATH)!;
    r.files.delete(UNIT_PATH);
    r.supervisor.restoreUnitFile("hello", unit);
    expect(r.files.get(UNIT_PATH)).toBe(unit);
    expect(() => r.supervisor.restoreUnitFile("hello", PLAIN)).toThrow();
    expect(r.files.get(UNIT_PATH)).toBe(unit);
  });

  it("leaves a plain app as it was", () => {
    const app = record({ isolated: undefined });
    const with_ = rig(app, { refusal: "nft is not installed" });
    const without = rig(app, { isolation: false });
    with_.supervisor.install(app);
    without.supervisor.install(app);
    expect([...with_.files]).toEqual([...without.files]);
    expect(with_.runs).toEqual(without.runs);
    expect(value(with_.files.get(UNIT_PATH)!, "ExecStart")).toStartWith(
      "/bin/sh ",
    );
  });
});

describe("app-supervisor: the unit against its record", () => {
  it("tells a sandboxed unit from a plain one", () => {
    const walled = record();
    const plain = record({ isolated: undefined });
    for (const [written, app] of [
      [walled, walled],
      [walled, plain],
      [plain, plain],
      [plain, walled],
    ]) {
      const r = rig(written);
      r.supervisor.regenerate(written);
      expect(r.supervisor.unitIsolationCurrent(app)).toBe(written === app);
    }
    // An update that tells the runner something else: the old unit would hand
    // it a spec it refuses, and the app would stay down.
    const r = rig(walled);
    r.supervisor.regenerate(walled);
    expect(
      r.supervisor.unitIsolationCurrent({ ...walled, memoryMb: 1024 }),
    ).toBe(false);
    // No unit: nothing to repair.
    expect(rig(walled).supervisor.unitIsolationCurrent(walled)).toBe(true);
  });

  // The unit reads no token or secrets file, which the boot passes take for an
  // old unit: they would write it again, and restart apps, at every boot.
  it("a boot finds nothing to change in an isolated app", () => {
    const app = record();
    const r = rig(app);
    r.supervisor.install(app);
    r.show.props = `Id=${UNIT}\nLoadState=loaded\nActiveState=active\nNRestarts=0\nNeedDaemonReload=no\n`;
    const secretsDir = join(dir, "secrets");
    const boot = () => {
      reconcileAppTokens({
        ...r.supervisor,
        list: () => [app],
        tokens: {
          names: () => [],
          matches: () => false,
          lookup: () => null,
          revoke: () => {},
          mint: () => {
            throw new Error("an isolated app gets no token");
          },
        },
      });
      createAppSecrets({
        store: {
          scopes: () => [],
          readForProxy: () => [],
          pruneApps: () => {},
        } as never,
        apps: () => [app],
        supervisor: r.supervisor,
        dir: secretsDir,
        proxySecret: () => "p",
        log: (line) => {
          throw new Error(line);
        },
      }).syncNow({ boot: true });
    };
    boot(); // writes the secrets file for the first time
    r.writes.length = r.runs.length = 0;
    boot();
    expect(r.writes).toEqual([]);
    expect(
      r.runs.map((argv) => argv[2]).filter((verb) => verb !== "show"),
    ).toEqual([]);
  });
});

describe("app-supervisor: the proof that the running process is isolated", () => {
  const ID = "0123456789abcdef0123456789abcdef";
  const show = (active: string, id: string) =>
    `Id=${UNIT}\nLoadState=loaded\nActiveState=${active}\nSubState=x\nNRestarts=0\nNeedDaemonReload=no\nInvocationID=${id}\n`;
  const ask = (props: string, ready: string | null, code = 0): boolean => {
    const app = record();
    const r = rig(app);
    // The newest unit is the sandboxed one in every case: it proves nothing.
    r.supervisor.regenerate(app);
    if (ready !== null) r.files.set(READY(), ready);
    r.show.props = props;
    r.show.code = code;
    return r.supervisor.isolationActive("hello");
  };

  it("holds only for the run that wrote the ready file", () => {
    expect(ask(show("active", ID), ID)).toBe(true);
    expect(ask(show("active", ID), `${ID}\n`)).toBe(true);
    const doubts: [string, string, string | null, number?][] = [
      [
        "no ready file: a plain process under a new unit",
        show("active", ID),
        null,
      ],
      ["another run", show("active", ID), ID.replace("0", "f")],
      ["no id anywhere", show("active", ""), ""],
      ["a part of the id", show("active", ID), ID.slice(0, 8)],
      ["stopping", show("deactivating", ID), ID],
      ["starting", show("activating", ID), ID],
      ["failed", show("failed", ID), ID],
      ["no answer", "", ID],
      ["another unit", show("active", ID).replace(UNIT, "x.service"), ID],
      ["systemctl failed", show("active", ID), ID, 1],
    ];
    for (const [what, props, ready, code] of doubts)
      expect([what, ask(props, ready, code)]).toEqual([what, false]);
  });

  // MUTANT: answers from the state cache.
  it("asks each time", () => {
    const app = record();
    const r = rig(app);
    r.files.set(READY(), ID);
    r.show.props = show("active", ID);
    expect(r.supervisor.isolationActive("hello")).toBe(true);
    r.show.props = show("active", ID.replace("0", "e"));
    expect(r.supervisor.isolationActive("hello")).toBe(false);
  });
});
