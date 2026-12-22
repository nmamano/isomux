// An app's memory and CPU limits in its unit, and the sign that it reached its
// memory limit (task 74638432), against a fake host. What systemd and the
// kernel do with them is in app-supervisor.live.test.ts.
//
// The kernel's counters are not kills: at its limit an app often only gets
// very slow, so the slow sign reads the cgroup's files. Each threshold has its
// own case below, one step under it.

import { describe, expect, it } from "bun:test";
import {
  createAppSupervisor,
  type RunResult,
  type SupervisorHost,
} from "./app-supervisor.ts";
import { defaultMemoryMb, serverResources } from "./app-resources.ts";
import type { AppRecord } from "../shared/types.ts";

const MIB = 1024 * 1024;

const record = (over: Partial<AppRecord> = {}): AppRecord => ({
  name: "hello",
  hostLabel: "hello",
  hostGen: 1,
  port: 21000,
  command: "bun run serve.ts",
  cwd: "/srv/hello",
  dataDir: "/state/apps/data/hello",
  userId: "u1",
  username: "Alice",
  createdBy: "AppBot",
  createdAt: 1,
  memoryMb: 2048,
  cpus: 1.5,
  ...over,
});
// Registered before apps stated their limits.
const oldRecord = (): AppRecord => {
  const { memoryMb: _m, cpus: _c, ...old } = record();
  return old;
};

const UNIT = "/units/isomux-app-hello.service";
const MARKER = "/launchers/hello.oom";
const cgroupOf = (name: string) => `/app.slice/isomux-app-${name}.service`;

interface Unit {
  state?: string;
  restarts?: number;
  controlGroup?: string;
}

function setup(units: Record<string, Unit> = {}) {
  const files = new Map<string, string>();
  const cgroup = new Map<string, string>();
  const runs: string[][] = [];
  let readCgroup = (path: string): string | null => cgroup.get(path) ?? null;
  const cgroupReads: string[] = [];
  let showFails = false;
  const host: SupervisorHost = {
    unitDir: "/units",
    launcherDir: "/launchers",
    writeFile: (path, contents) => void files.set(path, contents),
    readFile: (path) => files.get(path) ?? null,
    removeFile: (path) => void files.delete(path),
    readCgroupFile: (path) => {
      cgroupReads.push(path);
      return readCgroup(path);
    },
    run: (argv): RunResult => {
      runs.push(argv);
      if (argv[0] === "journalctl")
        return { code: 0, stdout: "first\nsecond\n", stderr: "" };
      if (argv[2] !== "show") return { code: 0, stdout: "", stderr: "" };
      if (showFails) throw new Error("the runner did not answer");
      // As systemctl does: only the properties asked for.
      const asked = argv
        .filter((a) => a.startsWith("--property="))
        .flatMap((a) => a.slice("--property=".length).split(","));
      const blocks = argv
        .slice(3)
        .filter((a) => !a.startsWith("--"))
        .map((id) => {
          const name = id.slice("isomux-app-".length, -".service".length);
          const unit = units[name];
          const props: Record<string, string> = {
            Id: id,
            LoadState: unit ? "loaded" : "not-found",
            ActiveState: unit?.state ?? (unit ? "active" : "inactive"),
            SubState: "x",
            NRestarts: String(unit?.restarts ?? 0),
            ControlGroup: unit ? (unit.controlGroup ?? cgroupOf(name)) : "",
          };
          return Object.entries(props)
            .filter(([key]) => asked.includes(key))
            .map(([key, value]) => `${key}=${value}\n`)
            .join("");
        });
      return { code: 0, stdout: blocks.join("\n"), stderr: "" };
    },
  };
  const supervisor = createAppSupervisor({
    host,
    unitPrefix: "isomux-app-",
    runtimeBinDir: "/rt/bin",
    cacheMs: 0,
    appHostDomain: () => null,
  });
  // The cgroup files of an app that crawls at a 100 MB limit, with `over`.
  const crawl = (
    name: string,
    over: Partial<
      Record<
        "memory.max" | "memory.peak" | "memory.events" | "memory.pressure",
        string | null
      >
    > = {},
  ) => {
    const dir = `/sys/fs/cgroup${cgroupOf(name)}`;
    const all = {
      "memory.max": `${100 * MIB}\n`,
      "memory.peak": `${100 * MIB}\n`,
      "memory.events": eventsOf(1553),
      "memory.pressure": pressureOf(12_000_000),
      ...over,
    };
    for (const [file, text] of Object.entries(all))
      if (text !== null) cgroup.set(`${dir}/${file}`, text);
  };
  return {
    files,
    runs,
    cgroupReads,
    supervisor,
    crawl,
    failShow: () => {
      showFails = true;
    },
    failCgroupReads: (matching: string) => {
      readCgroup = (path) => {
        if (path.includes(matching)) throw new Error("EIO");
        return cgroup.get(path) ?? null;
      };
    },
    hit: (name = "hello") =>
      supervisor.states([name]).get(name)!.memoryLimitHit,
  };
}

const eventsOf = (max: number) =>
  `low 0\nhigh 0\nmax ${max}\noom 0\noom_kill 0\noom_group_kill 0\n`;
const pressureOf = (someTotal: number) =>
  `some avg10=8.69 avg60=2.45 avg300=0.60 total=${someTotal}\n` +
  // The other line: it must not be the one that counts.
  `full avg10=0.00 avg60=0.00 avg300=0.00 total=99000000\n`;

const limitLines = (unit: string | undefined): string[] =>
  (unit ?? "")
    .split("\n")
    .filter((l) => l.startsWith("MemoryMax=") || l.startsWith("CPUQuota="));

describe("the limits in an app's unit", () => {
  it("are the ones its record states", () => {
    const t = setup();
    t.supervisor.install(record());
    expect(limitLines(t.files.get(UNIT))).toEqual([
      "MemoryMax=2048M",
      "CPUQuota=150%",
    ]);
  });

  it("state the CPU as a whole percent", () => {
    // 0.07 * 100 is 7.000000000000001, which systemd refuses: the app would
    // then have no CPU limit at all.
    const t = setup();
    t.supervisor.install(record({ cpus: 0.07 }));
    expect(limitLines(t.files.get(UNIT))[1]).toBe("CPUQuota=7%");
  });

  it("of an old record: no CPU limit, and memory that follows the server", () => {
    const t = setup();
    t.supervisor.install(oldRecord());
    expect(limitLines(t.files.get(UNIT))).toEqual([
      `MemoryMax=${defaultMemoryMb(serverResources())}M`,
    ]);
  });
});

describe("whether an installed unit holds the current limits", () => {
  it("is yes for a unit this release wrote, and when there is none", () => {
    for (const app of [record(), oldRecord()]) {
      const t = setup();
      expect(t.supervisor.unitLimitsCurrent(app)).toBe(true); // no unit
      t.supervisor.install(app);
      expect(t.supervisor.unitLimitsCurrent(app)).toBe(true);
    }
  });

  it("is no when either limit differs, and for the old fixed limits", () => {
    const t = setup();
    t.supervisor.install(record());
    expect([
      t.supervisor.unitLimitsCurrent(record({ memoryMb: 204 })),
      t.supervisor.unitLimitsCurrent(record({ cpus: 1 })),
      t.supervisor.unitLimitsCurrent(oldRecord()),
    ]).toEqual([false, false, false]);
    // The unit every released version wrote. A comment that names the right
    // limits is not a limit.
    t.files.set(
      UNIT,
      t.files
        .get(UNIT)!
        .replace("MemoryMax=2048M", "# MemoryMax=2048M\nMemoryMax=512M")
        .replace("CPUQuota=150%", "# CPUQuota=150%\nCPUQuota=100%"),
    );
    expect([
      t.supervisor.unitLimitsCurrent(record()),
      t.supervisor.unitLimitsCurrent(oldRecord()),
    ]).toEqual([false, false]);
  });

  it("regenerateFiles brings it in line and leaves systemd alone", () => {
    const t = setup({ hello: {} });
    t.supervisor.install(record());
    t.runs.length = 0;
    t.supervisor.regenerateFiles(record({ memoryMb: 3000 }));
    expect(limitLines(t.files.get(UNIT))[0]).toBe("MemoryMax=3000M");
    expect(t.runs).toEqual([]);
  });
});

describe("an app that was stopped at its memory limit", () => {
  const stopped = { limitMb: 512, stopped: true } as const;

  it("says so, with the limit of that stop, after its restart or as failed", () => {
    for (const unit of [
      { state: "active", restarts: 1 },
      { state: "activating", restarts: 2 },
      { state: "failed", restarts: 0 },
    ]) {
      const t = setup({ hello: unit });
      t.files.set(MARKER, "512\n");
      expect([unit, t.hit()]).toEqual([unit, stopped]);
    }
  });

  it("does not say so after a start that somebody asked for", () => {
    // systemd counts restarts from the last asked start, so an old marker
    // describes an earlier run.
    const t = setup({ hello: { state: "active", restarts: 0 } });
    t.files.set(MARKER, "512\n");
    expect(t.supervisor.states(["hello"]).get("hello")).toEqual({
      state: "running",
      restartCount: 0,
    });
  });

  it("does not say so for a restart with another cause", () => {
    const t = setup({ hello: { state: "active", restarts: 3 } });
    expect(t.supervisor.states(["hello"]).get("hello")).toEqual({
      state: "running",
      restartCount: 3,
    });
  });

  it("ignores a marker that is not a limit: a member's app can write its own", () => {
    for (const text of ["", "512 MB", "-5", "0", "1e3", "9".repeat(30)]) {
      const t = setup({ hello: { state: "failed" } });
      t.files.set(MARKER, text);
      expect([text, t.supervisor.states(["hello"]).get("hello")]).toEqual([
        text,
        { state: "failed", restartCount: 0 },
      ]);
    }
  });

  it("takes its marker with it when it is deleted", () => {
    // Otherwise the next app of this name starts with its fault.
    for (const remove of ["teardown", "removeFiles"] as const) {
      const t = setup();
      t.files.set(MARKER, "512\n");
      t.files.set(UNIT, "x");
      t.supervisor[remove]!("hello");
      expect([remove, [...t.files.keys()]]).toEqual([remove, []]);
    }
  });
});

describe("an app that is slow at its memory limit", () => {
  const slow = { limitMb: 100, stopped: false, stalledSeconds: 12 } as const;

  it("says so, with the limit and the time it waited for memory", () => {
    const t = setup({ hello: {} });
    t.crawl("hello");
    expect(t.supervisor.states(["hello"]).get("hello")).toEqual({
      state: "running",
      restartCount: 0,
      memoryLimitHit: slow,
    });
  });

  it("counts from ten seconds of waiting and 95% of the limit", () => {
    const t = setup({ hello: {} });
    t.crawl("hello", {
      "memory.pressure": pressureOf(10_000_000),
      "memory.peak": `${95 * MIB}\n`,
    });
    expect(t.hit()).toEqual({ ...slow, stalledSeconds: 10 });
  });

  // Each row takes away one part of the sign.
  const quiet: [string, Parameters<ReturnType<typeof setup>["crawl"]>[1]][] = [
    // A harmless reader of large files waits a little at each read.
    ["it waited less", { "memory.pressure": pressureOf(9_999_999) }],
    // The whole server was short of memory, not this app.
    ["it never reached its limit", { "memory.events": eventsOf(0) }],
    // The counters are from before its limit was raised.
    [
      "it stayed under the limit it has now",
      { "memory.peak": `${94 * MIB}\n` },
    ],
    ["it has no limit", { "memory.max": "max\n" }],
    ["the kernel gives no peak", { "memory.peak": null }],
    ["the kernel gives no pressure", { "memory.pressure": null }],
  ];
  for (const [why, over] of quiet)
    it(`does not say so when ${why}`, () => {
      const t = setup({ hello: {} });
      t.crawl("hello", over);
      expect(t.supervisor.states(["hello"]).get("hello")).toEqual({
        state: "running",
        restartCount: 0,
      });
    });

  it("a cgroup that cannot be read costs that app its sign, and no app its state", () => {
    const t = setup({ broken: {}, hello: {} });
    t.crawl("broken");
    t.crawl("hello");
    t.failCgroupReads("broken");
    expect(
      Object.fromEntries(t.supervisor.states(["broken", "hello"])),
    ).toEqual({
      broken: { state: "running", restartCount: 0 },
      hello: { state: "running", restartCount: 0, memoryLimitHit: slow },
    });
  });

  it("reads nothing outside the cgroup tree, whatever a member's systemctl answers", () => {
    for (const controlGroup of [
      "/app.slice/../../../../etc",
      "/..",
      "app.slice/x.service",
      "",
    ]) {
      const t = setup({ hello: { controlGroup } });
      expect([
        controlGroup,
        t.supervisor.states(["hello"]).get("hello")?.state,
        t.cgroupReads,
      ]).toEqual([controlGroup, "running", []]);
    }
  });

  it("adds one line with the limit to its log, and nothing to another app's", () => {
    const t = setup({ hello: {}, calm: {} });
    t.crawl("hello");
    const lines = t.supervisor.logs("hello", 50);
    expect(lines.slice(0, -1)).toEqual(["first", "second"]);
    expect(lines.at(-1)).toContain("100");
    expect(t.supervisor.logs("calm", 50)).toEqual(["first", "second"]);
  });

  it("keeps the log when the sign cannot be asked for", () => {
    // A member's host throws when their runner stops answering, and the lines
    // are already there by then.
    const t = setup({ hello: {} });
    t.failShow();
    expect(t.supervisor.logs("hello", 50)).toEqual(["first", "second"]);
  });
});
