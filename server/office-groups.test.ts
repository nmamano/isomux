// The split of the office's unit in "office" and "agents"
// (server/office-groups.ts), against a fake cgroup tree that refuses what the
// kernel refuses. The real kernel and systemd are checked on a throwaway box.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawn } from "child_process";
import { once } from "events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Readable } from "stream";
import { localAgentHost, startLocalProcessGuard } from "./agent-host.ts";
import {
  OFFICE_GROUPS_ENV,
  SERVER_MOST_BYTES,
  splitOfficeGroups,
  type GroupFiles,
  type OfficeGroups,
} from "./office-groups.ts";
import { createGuardHost } from "./process-guard-host.ts";
import { GUARD_FULL_READ_MS, GUARD_TICK_MS } from "./process-guard.ts";
import { waitFor } from "./test-support/process-markers.ts";

const UNIT_PATH = "/system.slice/isomux.service";
const UNIT = `/sys/fs/cgroup${UNIT_PATH}`;
const OFFICE = `${UNIT}/office`;
const AGENTS = `${UNIT}/agents`;
const SERVER = 500;
const WRAPPER = 499;
const TARGET = { dir: UNIT, keep: [SERVER, WRAPPER] };
const ENV = { [OFFICE_GROUPS_ENV]: "1" };
const UNIT_MAX = 6_000_000_000;
const AGENTS_MAX = 4_800_000_000;
const SWAP_MAX = 6_442_450_944;

let groups: Map<string, Set<number>>;
let values: Map<string, string>;
// Each write that was done, in order.
let writes: { path: string; text: string }[];
let reads: string[];
// The error code of a write, a read or a mkdir, or null.
let refuse: (path: string, text: string) => string | null;
// A later read or write waits for this.
let hold: (path: string) => Promise<void> | null;
// The most of them at once, for the files of one name.
let open: Map<string, number>;
let most: Map<string, number>;
let lines: string[];
let clock: number;

const fail = (code: string) => Object.assign(new Error(code), { code });
const fileOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

function mkdir(path: string): void {
  const code = refuse(path, "");
  if (code) throw fail(code);
  if (!groups.has(path)) groups.set(path, new Set());
}

function read(path: string): string {
  reads.push(path);
  if (fileOf(path) === "cgroup.procs") {
    const pids = groups.get(dirOf(path));
    if (!pids) throw fail("ENOENT");
    return [...pids].map((pid) => `${pid}\n`).join("");
  }
  const value = values.get(path);
  if (value === undefined) throw fail("ENOENT");
  return `${value}\n`;
}

function write(path: string, text: string): void {
  const code = refuse(path, text.trim());
  if (code) throw fail(code);
  const split = values.get(`${UNIT}/cgroup.subtree_control`) !== "";
  if (fileOf(path) === "cgroup.procs") {
    const into = groups.get(dirOf(path));
    if (!into) throw fail("ENOENT");
    // One pid for each write.
    if (!/^\d+$/.test(text.trim())) throw fail("EINVAL");
    const pid = Number(text);
    const from = [...groups.values()].find((pids) => pids.has(pid));
    if (!from) throw fail("ESRCH");
    if (into === groups.get(UNIT) && split) throw fail("EBUSY");
    from.delete(pid);
    into.add(pid);
  } else if (path === `${UNIT}/cgroup.subtree_control`) {
    if (text.trim() !== "+memory") throw fail("EINVAL");
    // No processes beside groups that a controller divides.
    if (groups.get(UNIT)!.size > 0) throw fail("EBUSY");
    values.set(path, "memory");
    for (const dir of [OFFICE, AGENTS])
      for (const name of ["memory.max", "memory.swap.max"])
        if (groups.has(dir)) values.set(`${dir}/${name}`, "max");
  } else {
    if (!values.has(path)) throw fail("ENOENT");
    if (!/^(max|\d+)$/.test(text.trim())) throw fail("EINVAL");
    values.set(path, text.trim());
  }
  writes.push({ path, text: text.trim() });
}

async function later<T>(path: string, run: () => T): Promise<T> {
  const name = path.slice(UNIT.length);
  const now = (open.get(name) ?? 0) + 1;
  open.set(name, now);
  most.set(name, Math.max(most.get(name) ?? 0, now));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    await hold(path);
    return run();
  } finally {
    open.set(name, open.get(name)! - 1);
  }
}

const files: GroupFiles = {
  ...{ mkdir, read, write },
  readLater: (path) => later(path, () => read(path)),
  writeLater: (path, text) => later(path, () => write(path, text)),
};

const split = (over: Partial<Parameters<typeof splitOfficeGroups>[0]> = {}) =>
  splitOfficeGroups({
    ...{ env: { ...ENV }, target: TARGET, files, now: () => clock },
    log: (line) => lines.push(line),
    ...over,
  });

function splitNow(): OfficeGroups {
  const made = split();
  expect(lines).toEqual([]);
  return made!;
}

// What is in the background goes on until nothing moves.
async function settle(): Promise<void> {
  for (let i = 0; i < 60; i++)
    await new Promise((resolve) => setImmediate(resolve));
}

async function ticks(made: OfficeGroups, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += GUARD_TICK_MS) {
    made.tick();
    await settle();
    clock += GUARD_TICK_MS;
  }
}

// A held file, and what lets it go.
function holding(path: string): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  hold = (each) => (each === path ? gate : null);
  return () => {
    hold = () => null;
    release();
  };
}

const pidsOf = (dir: string) => [...(groups.get(dir) ?? [])].sort();
const starts = (...pids: number[]) =>
  pids.forEach((pid) => groups.get(OFFICE)!.add(pid));
const limits = () => ({
  max: values.get(`${AGENTS}/memory.max`),
  swap: values.get(`${AGENTS}/memory.swap.max`),
});
const limitWrites = () =>
  writes.filter(
    ({ path }) => dirOf(path) === AGENTS && fileOf(path) !== "cgroup.procs",
  );

beforeEach(() => {
  groups = new Map([[UNIT, new Set([WRAPPER, SERVER])]]);
  values = new Map([
    [`${UNIT}/memory.max`, String(UNIT_MAX)],
    [`${UNIT}/memory.swap.max`, String(SWAP_MAX)],
    [`${UNIT}/cgroup.subtree_control`, ""],
  ]);
  writes = [];
  reads = [];
  refuse = () => null;
  hold = () => null;
  open = new Map();
  most = new Map();
  lines = [];
  clock = 1_000_000;
});

describe("the split at the start of the office", () => {
  it("puts the server in one group and a limit below the unit's on the other", () => {
    const made = splitNow();
    expect(made.agentsPath).toBe(`${UNIT_PATH}/agents`);
    expect(pidsOf(UNIT)).toEqual([]);
    expect(pidsOf(OFFICE)).toEqual([WRAPPER, SERVER]);
    expect(pidsOf(AGENTS)).toEqual([]);
    expect(limits()).toEqual({
      max: String(AGENTS_MAX),
      swap: String(SWAP_MAX),
    });
    expect(values.get(`${OFFICE}/memory.max`)).toBe("max");
  });

  it("works beside a process that outlived the last stop", () => {
    // systemd turned the split off, and the folders are still there.
    groups.set(OFFICE, new Set()).set(AGENTS, new Set([77]));
    expect(splitNow()).not.toBeNull();
    expect(pidsOf(AGENTS)).toEqual([77]);
    expect(pidsOf(OFFICE)).toEqual([WRAPPER, SERVER]);
    expect(limits().max).toBe(String(AGENTS_MAX));
  });

  it("goes on when a process of the unit ends or starts another before its move", () => {
    groups.get(UNIT)!.add(88);
    refuse = (path, text) => {
      if (text !== "88") return null;
      groups.get(UNIT)!.delete(88);
      groups.get(UNIT)!.add(89);
      return "ESRCH";
    };
    splitNow();
    expect(pidsOf(OFFICE)).toEqual([WRAPPER, SERVER, 89].sort());
    expect(limits().max).toBe(String(AGENTS_MAX));
  });

  // The server's share stops growing on a large box.
  it.each([
    ["1000000001", 800_000_000],
    [String(20 * 2 ** 30), 20 * 2 ** 30 - SERVER_MOST_BYTES],
  ])("leaves of %s bytes this for the agents", (unitMax, most) => {
    values.set(`${UNIT}/memory.max`, unitMax);
    splitNow();
    const { max } = limits();
    expect(max).toMatch(/^\d+$/);
    expect(Math.abs(Number(max) - most)).toBeLessThanOrEqual(1);
  });

  it("has no limit where the unit has none", () => {
    values.set(`${UNIT}/memory.max`, "max");
    values.set(`${UNIT}/memory.swap.max`, "max");
    splitNow();
    expect(limits()).toEqual({ max: "max", swap: "max" });
  });

  it.each([
    ["the unit has no cap of ours", { env: {} }],
    // An agent's shell can have the variable.
    ["this is not the unit's own office", { target: null }],
  ])("touches nothing when %s", (_name, over) => {
    expect(split(over)).toBeNull();
    expect({ writes, lines, made: [...groups.keys()] }).toEqual({
      ...{ writes: [], lines: [], made: [UNIT] },
    });
  });

  it.each<[string, (path: string, text: string) => string | null]>([
    ["a folder", (path) => (path === AGENTS ? "EACCES" : null)],
    ["a move", (path, text) => (text === `${SERVER}` ? "EACCES" : null)],
    ["the controller", (_path, text) => (text === "+memory" ? "EBUSY" : null)],
    ["the limit", (path) => (path === `${AGENTS}/memory.max` ? "EIO" : null)],
    [
      "the swap limit",
      (path) => (path === `${AGENTS}/memory.swap.max` ? "EIO" : null),
    ],
    [
      "a unit that is never empty",
      (_path, text) => {
        // Each process that is moved leaves a new one behind.
        if (/^\d+$/.test(text) && Number(text) < 1e6)
          groups.get(UNIT)!.add(Number(text) + 1_000);
        return null;
      },
    ],
  ])("is given up with one line when the kernel refuses %s", (_name, rule) => {
    refuse = rule;
    expect(split()).toBeNull();
    expect(lines).toHaveLength(1);
    expect(pidsOf(AGENTS)).toEqual([]);
  });
});

describe("who goes to the agents' group", () => {
  it("is everyone but the server and what started it", async () => {
    const made = splitNow();
    starts(1_001, 1_002);
    await ticks(made, GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([1_001, 1_002]);
    expect(pidsOf(OFFICE)).toEqual([WRAPPER, SERVER]);
    expect(lines).toEqual([]);
  });

  it("is moved by one pass at a time, and by a later one when it came during a pass", async () => {
    const made = splitNow();
    starts(1_001);
    const release = holding(`${AGENTS}/cgroup.procs`);
    made.tick();
    await settle();
    starts(1_002);
    await ticks(made, 3 * GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([]);
    expect(open.get("/agents/cgroup.procs")).toBe(1);
    release();
    await settle();
    expect(pidsOf(AGENTS)).toContain(1_001);
    await ticks(made, GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([1_001, 1_002]);
    expect(most.get("/agents/cgroup.procs")).toBe(1);
    expect(most.get("/office/cgroup.procs")).toBe(1);
  });

  it("does not wait for one that cannot be moved, tells it once, and moves it when it can", async () => {
    const made = splitNow();
    starts(1_001, 1_002, 1_003);
    refuse = (_path, text) =>
      text === "1001" ? "ENOMEM" : text === "1002" ? "ESRCH" : null;
    await ticks(made, 5 * GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([1_003]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("1001");
    refuse = () => null;
    await ticks(made, GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([1_001, 1_002, 1_003]);
  });

  it("is not lost when the list cannot be read once", async () => {
    const made = splitNow();
    starts(1_001);
    let broken = true;
    hold = (path) =>
      broken && path === `${OFFICE}/cgroup.procs`
        ? Promise.reject(fail("EIO"))
        : null;
    await ticks(made, GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([]);
    broken = false;
    await ticks(made, GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([1_001]);
  });
});

describe("the agents' limit while the office runs", () => {
  const LONG = 2 * GUARD_FULL_READ_MS;

  it("follows the unit's, and is written only when that changed", async () => {
    const made = splitNow();
    writes = [];
    reads = [];
    await ticks(made, LONG);
    expect(limitWrites()).toEqual([]);
    const seen = reads.filter((path) => path === `${UNIT}/memory.max`).length;
    expect(seen).toBeGreaterThan(0);
    expect(seen).toBeLessThanOrEqual(LONG / GUARD_FULL_READ_MS + 1);
    values.set(`${UNIT}/memory.max`, "1000000000");
    values.set(`${UNIT}/memory.swap.max`, "5000");
    await ticks(made, LONG);
    expect(limits()).toEqual({ max: "800000000", swap: "5000" });
    // The drop-in is gone.
    values.set(`${UNIT}/memory.max`, "max");
    values.set(`${UNIT}/memory.swap.max`, "max");
    await ticks(made, LONG);
    expect(limits()).toEqual({ max: "max", swap: "max" });
    expect(limitWrites()).toHaveLength(4);
  });

  it("holds up no move while the kernel takes long for a lower one, and the last value wins", async () => {
    const made = splitNow();
    const release = holding(`${AGENTS}/memory.max`);
    values.set(`${UNIT}/memory.max`, "1000000000");
    await ticks(made, LONG);
    expect(open.get("/agents/memory.max")).toBe(1);
    starts(1_001);
    await ticks(made, GUARD_TICK_MS);
    expect(pidsOf(AGENTS)).toEqual([1_001]);
    values.set(`${UNIT}/memory.max`, "2000000000");
    await ticks(made, LONG);
    expect(most.get("/agents/memory.max")).toBe(1);
    release();
    await ticks(made, LONG);
    expect(limits().max).toBe("1600000000");
  });

  // systemd turns the controller off for the groups when the unit has no limit
  // after a reload, and does not turn it on again.
  it("is gone with the drop-in, and comes back with it", async () => {
    const made = splitNow();
    const set = (max: string, swap: string) =>
      values
        .set(`${UNIT}/memory.max`, max)
        .set(`${UNIT}/memory.swap.max`, swap);
    set("max", "max").set(`${UNIT}/cgroup.subtree_control`, "");
    for (const name of ["memory.max", "memory.swap.max"])
      for (const group of [OFFICE, AGENTS]) values.delete(`${group}/${name}`);
    starts(1_001);
    await ticks(made, LONG);
    expect(limits()).toEqual({ max: undefined, swap: undefined });
    expect(pidsOf(AGENTS)).toEqual([1_001]);
    // Nothing is wrong, so nothing is told as wrong.
    expect(lines.join("\n")).not.toContain("ENOENT");
    // The same values as before: they must be written all the same.
    set(String(UNIT_MAX), String(SWAP_MAX));
    refuse = (_path, text) => (text === "+memory" ? "EBUSY" : null);
    await ticks(made, LONG);
    expect(limits()).toEqual({ max: undefined, swap: undefined });
    refuse = () => null;
    await ticks(made, LONG);
    expect(limits()).toEqual({
      max: String(AGENTS_MAX),
      swap: String(SWAP_MAX),
    });
  });

  it("is written again after the kernel refused it", async () => {
    const made = splitNow();
    values.set(`${UNIT}/memory.max`, "1000000000");
    refuse = (path) => (path === `${AGENTS}/memory.max` ? "EIO" : null);
    await ticks(made, LONG);
    expect(limits().max).toBe(String(AGENTS_MAX));
    refuse = () => null;
    await ticks(made, LONG);
    expect(limits().max).toBe("800000000");
  });
});

// A real shell; a folder with plain files stands in for the unit's.
describe("a program that starts in the agents' group", () => {
  let dir: string;
  let procs: string;
  let made: OfficeGroups;
  const env = { PATH: "/usr/bin:/bin" };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "office-groups-"));
    writeFileSync(join(dir, "cgroup.procs"), "");
    writeFileSync(join(dir, "memory.max"), "max\n");
    writeFileSync(join(dir, "memory.swap.max"), "max\n");
    // As a unit where a process outlived the last stop.
    mkdirSync(join(dir, "agents"));
    procs = join(dir, "agents", "cgroup.procs");
    const target = { dir, keep: [SERVER] };
    made = splitOfficeGroups({ env: ENV, target })!;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function start(argv: string[], over: Record<string, string> = {}) {
    const childEnv = { ...env, ...over };
    const [file, ...args] = made.startThere(argv, { env: childEnv });
    const child = spawn(file, args, {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    const text = async (stream: unknown) =>
      Buffer.concat(await (stream as Readable).toArray()).toString();
    child.stdin!.end("from the office\n");
    const [out, err, status, [code]] = await Promise.all([
      ...[text(child.stdout), text(child.stderr), text(child.stdio[3])],
      once(child, "exit"),
    ]);
    return { pid: child.pid, out, err, status, code };
  }

  const script =
    'read -r line; printf "[%s]" "$$" "$line" "$MANY" "$@"; echo three >&3; exit 7';
  const program = ["/bin/sh", "-c", script, "name", "a  b", "", `"$x' \\`, "*"];
  const said = (pid: number | undefined) =>
    `[${pid}][from the office][1\n 2][a  b][]["$x' \\][*]`;

  it("moves itself there first, and is then what the office asked for, with the pid that the office knows", async () => {
    const ran = await start(program, { MANY: "1\n 2" });
    expect(ran).toMatchObject({ out: said(ran.pid), err: "", code: 7 });
    expect(ran.status).toBe("three\n");
    expect(readFileSync(procs, "utf8")).toBe(`${ran.pid}\n`);
  });

  it("starts all the same when it cannot move", async () => {
    mkdirSync(procs);
    const ran = await start(program, { MANY: "1\n 2" });
    expect(ran).toMatchObject({ out: said(ran.pid), err: "", code: 7 });
  });

  // The error of the start must name the program, not the shell.
  it("is started as it is when that start fails", () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "engine"), "#!/bin/sh\n");
    writeFileSync(join(bin, "no-program"), "");
    chmodSync(join(bin, "engine"), 0o755);
    const own = { env: { PATH: bin }, cwd: dir };
    const cases: [string[], Parameters<OfficeGroups["startThere"]>[1]][] = [
      // Found: by the child's PATH, not the office's, and from its folder.
      [["engine", "a"], own],
      [["./bin/engine"], { env, cwd: dir }],
      [[join(bin, "engine")], { env: {} }],
      // Not found, or not to be run.
      [["engine"], { env }],
      [["./bin/engine"], { env, cwd: bin }],
      [["no-program"], own],
      [[join(bin, "engine")], { env, cwd: join(dir, "gone") }],
    ];
    const same = cases.map(([argv, options]) => {
      const got = made.startThere(argv, options);
      expect(got.slice(-argv.length)).toEqual(argv);
      return got.length === argv.length;
    });
    expect(same).toEqual([false, false, false, true, true, true, true]);
  });
});

describe.if(process.platform === "linux")("the office's children", () => {
  const ARGV = ["/bin/echo", "hello"];
  let dir: string;
  let log: string;
  let asked: { argv: string[]; cwd?: string; path?: string }[];
  let ticked: number;
  // Starts a program of its own in place of each.
  const fake = (): OfficeGroups => ({
    agentsPath: `${UNIT_PATH}/agents`,
    startThere: (argv, { env, cwd }) => {
      asked.push({ argv, cwd, path: env.PATH });
      return ["/bin/sh", "-c", 'echo started >>"$0"', log];
    },
    tick: () => {
      ticked++;
      throw new Error("a failure of the groups");
    },
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "office-groups-"));
    log = join(dir, "log");
    asked = [];
    ticked = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const env = { PATH: "/usr/bin:/bin:/child" };
  const own = { cwd: tmpdir(), path: env.PATH };
  const office = { cwd: undefined, path: process.env.PATH };
  it.each<[string, () => unknown, typeof own | typeof office]>([
    [
      "an engine",
      () => localAgentHost.spawnChild(ARGV, { env, cwd: tmpdir() }),
      own,
    ],
    [
      "an isolated engine",
      () =>
        localAgentHost
          .spawnChild(ARGV, {
            ...{ env, cwd: tmpdir(), isolate: true, probe: true },
          })
          // No bwrap ran, so it reports a failed setup.
          .on("error", () => {}),
      own,
    ],
    ["a run", () => localAgentHost.run(ARGV, { env, cwd: tmpdir() }), own],
    ["the helper of a terminal", () => localAgentHost.spawnPipe(ARGV), office],
  ])("%s starts in the agents' group", async (name, begin, want) => {
    const stop = startLocalProcessGuard({ groups: fake() });
    try {
      begin();
      const said = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
      await waitFor(() => said() !== "", 5_000);
      expect(said()).toBe("started\n");
      expect(asked).toHaveLength(1);
      const [{ argv, ...options }] = asked;
      expect(options).toEqual(want);
      expect(argv.slice(-ARGV.length)).toEqual(ARGV);
      // The wrapper goes there too, not only what is in it.
      expect(argv[0]).toBe(name === "an isolated engine" ? "bwrap" : ARGV[0]);
    } finally {
      stop();
    }
  });

  it("start as they are in a unit that is not split, and the groups' tick needs no child", () => {
    const host = createGuardHost();
    expect(host.argvFor(ARGV, { env })).toEqual(ARGV);
    const stop = host.start({ groups: fake() });
    try {
      // The first tick is at the start.
      expect(ticked).toBe(1);
      expect(host.argvFor(ARGV, { env })).not.toEqual(ARGV);
    } finally {
      stop();
    }
    expect(host.argvFor(ARGV, { env })).toEqual(ARGV);
  });
});
