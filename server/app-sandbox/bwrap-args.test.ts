// The bubblewrap arguments, read back as a list of operations. The live test
// proves what the sandbox shows; this runs everywhere, and catches a mount that
// gives away more than the app's own files.

import { describe, expect, it } from "bun:test";
import { hostname } from "node:os";
import { bwrapArgs, type BwrapInput } from "./bwrap-args.ts";
import { SANDBOX_PROGRAMS, type SandboxSpec } from "./spec.ts";

// How many values each option takes (bwrap(1)); an unknown option fails.
const ARITY: Record<string, number> = {
  "--unshare-all": 0,
  "--unshare-user": 0,
  "--disable-userns": 0,
  "--die-with-parent": 0,
  "--new-session": 0,
  "--clearenv": 0,
  "--hostname": 1,
  "--uid": 1,
  "--gid": 1,
  "--chdir": 1,
  "--cap-drop": 1,
  "--proc": 1,
  "--dev": 1,
  "--tmpfs": 1,
  "--dir": 1,
  "--perms": 1,
  "--size": 1,
  "--remount-ro": 1,
  "--info-fd": 1,
  "--json-status-fd": 1,
  "--seccomp": 1,
  "--unsetenv": 1,
  "--setenv": 2,
  "--bind": 2,
  "--ro-bind": 2,
  "--ro-bind-try": 2,
  "--symlink": 2,
  "--file": 2,
  "--bind-data": 2,
  "--ro-bind-data": 2,
};

interface Op {
  name: string;
  values: string[];
}
function parse(args: string[]): Op[] {
  const ops: Op[] = [];
  let i = 0;
  while (i < args.length && args[i].startsWith("--") && args[i] !== "--") {
    const name = args[i];
    const arity = ARITY[name];
    if (arity === undefined) throw new Error(`unknown option ${name}`);
    ops.push({ name, values: args.slice(i + 1, i + 1 + arity) });
    i += 1 + arity;
  }
  return ops;
}

const HOME = "/home/u";
const STATE = `${HOME}/.isomux`;
const spec: SandboxSpec = {
  name: "hello",
  port: 21000,
  cwd: `${HOME}/site`,
  dataDir: `${STATE}/apps/data/hello`,
  launcher: `${STATE}/apps/units/hello.sh`,
  secretsFile: `${STATE}/secrets/apps/hello.env`,
  readyFile: `${STATE}/apps/units/hello.ready`,
  home: HOME,
  stateRoot: STATE,
  bun: `${HOME}/.bun/bin/bun`,
  programs: Object.fromEntries(
    SANDBOX_PROGRAMS.map((name) => [name, `/usr/bin/${name}`]),
  ) as SandboxSpec["programs"],
  memoryMb: 512,
};
const ENV = { PORT: "21000", PATH: "/usr/bin", SECRET: "--bind", EMPTY: "" };
const input: BwrapInput = {
  spec,
  scan: {
    coverDirs: [`${HOME}/site/.git`, `${HOME}/site/packages/a/.claude`],
    coverFiles: [`${HOME}/site/.mcp.json`],
  },
  env: ENV,
  fds: { info: 3, gate: 4, seccomp: 5, data: { "/etc/resolv.conf": 6 } },
  exists: () => true,
};

const ops = () => parse(bwrapArgs(input));
const named = (list: Op[], name: string) => list.filter((o) => o.name === name);
const HOST_BINDS = ["--bind", "--ro-bind", "--ro-bind-try"];
// Where an operation mounts something, or null.
const target = (op: Op): string | null =>
  [...HOST_BINDS, "--bind-data", "--ro-bind-data", "--file"].includes(op.name)
    ? op.values[1]
    : ["--tmpfs", "--dir", "--proc", "--dev"].includes(op.name)
      ? op.values[0]
      : null;
const holds = (outer: string, inner: string) =>
  outer === inner || inner.startsWith(outer === "/" ? "/" : `${outer}/`);

describe("app-sandbox: the bubblewrap arguments", () => {
  it("leaves every namespace of the server", () => {
    const names = ops().map((o) => o.name);
    for (const flag of [
      "--unshare-all",
      "--unshare-user",
      "--disable-userns",
      "--die-with-parent",
      "--new-session",
    ])
      expect(names).toContain(flag);
    expect(named(ops(), "--seccomp")).toEqual([
      { name: "--seccomp", values: ["5"] },
    ]);
  });

  it("mounts the data folder writable, and nothing else of the server", () => {
    expect(named(ops(), "--bind").map((o) => o.values)).toEqual([
      [spec.dataDir, spec.dataDir],
    ]);
  });

  it("shows nothing of the office, the home folder or the running system", () => {
    const list = ops();
    const sources = list
      .filter((o) => HOST_BINDS.includes(o.name))
      .map((o) => o.values[0]);
    const kept = [
      STATE,
      `${STATE}/apps`,
      `${STATE}/apps/units`,
      `${HOME}/.ssh`,
      spec.secretsFile,
      spec.readyFile,
      "/run/user/1000/bus",
      "/run/systemd",
      "/var/run/docker.sock",
      "/proc",
      "/sys",
      "/dev/kvm",
      "/etc/passwd",
      "/etc/hostname",
      "/etc/resolv.conf",
      "/etc/ssl/private",
      "/tmp",
      "/root",
    ];
    const shown = kept.flatMap((path) =>
      sources
        .filter((source) => holds(source, path))
        // /etc/ssl/private may come with /etc/ssl when a cover hides it.
        .filter(
          (source) =>
            !list.some(
              (o) =>
                target(o) === path &&
                list.indexOf(o) > list.findIndex((b) => b.values[0] === source),
            ),
        )
        .map((source) => `${source} shows ${path}`),
    );
    expect(shown).toEqual([]);
    // The enabling condition: the app's own folder is there, read-only.
    expect(named(list, "--ro-bind").map((o) => o.values)).toContainEqual([
      spec.cwd,
      spec.cwd,
    ]);
    expect(named(list, "--chdir")[0].values).toEqual([spec.cwd]);
  });

  // MUTANT: the covers come first, and the bind of the folder hides them.
  it("covers what the scan found, after the folder itself", () => {
    const list = ops();
    const folderAt = list.findIndex(
      (o) => o.name === "--ro-bind" && o.values[1] === spec.cwd,
    );
    expect(folderAt).toBeGreaterThan(-1);
    for (const path of [...input.scan.coverDirs, ...input.scan.coverFiles])
      expect([path, list.findLastIndex((o) => target(o) === path)]).toEqual([
        path,
        expect.toSatisfy((at: number) => at > folderAt),
      ]);
  });

  it("gives the app its environment and nothing of the runner's", () => {
    const list = ops();
    const set = named(list, "--setenv");
    expect(Object.fromEntries(set.map((o) => o.values))).toEqual(ENV);
    const cleared = list.findIndex((o) => o.name === "--clearenv");
    expect(cleared).toBeGreaterThan(-1);
    expect(cleared).toBeLessThan(list.indexOf(set[0]));
  });

  it("does not tell the app the server's name", () => {
    const given = named(ops(), "--hostname");
    expect(given).toHaveLength(1);
    expect(given[0].values[0]).not.toBe(hostname());
  });

  // A path that is not there is a refusal of bwrap, so an app on a server with
  // another certificate folder would not start.
  it("mounts only the system paths this server has", () => {
    const missing = new Set<string>();
    const list = parse(
      bwrapArgs({
        ...input,
        exists: (path) => {
          if (!path.startsWith("/etc/")) return true;
          missing.add(path);
          return false;
        },
      }),
    );
    expect(missing.size).toBeGreaterThan(0);
    expect(
      list
        .filter((o) => ["--bind", "--ro-bind"].includes(o.name))
        .filter((o) => o.values[0].startsWith("/etc/")),
    ).toEqual([]);
  });
});
