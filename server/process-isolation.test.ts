// The PID-namespace probe and status (server/process-isolation.ts). The probe
// runs through a host `run`; here that is the local host, with bwrap swapped
// for a script where a case needs bwrap to fail, to be missing or to skip the
// namespace. Cases that need a working bwrap skip where this host cannot make
// a PID namespace: they check that independently, never through the probe.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { release, tmpdir } from "os";
import { basename, join } from "path";
import {
  localAgentHost,
  type RunOptions,
  type RunResult,
} from "./agent-host.ts";
import {
  APPARMOR_CANARY,
  effectiveTaskCap,
  hiddenSystemdSocket,
  ISOLATION_SETUP_FAILED,
  isolatedArgv,
  probeProcessIsolation,
  processIsolationStatus,
  type ProcessIsolationProbe,
} from "./process-isolation.ts";
import {
  bwrapMakesPidNamespace,
  killMarked,
  pidsWith,
  waitFor,
} from "./test-support/process-markers.ts";

const pidNamespaces = bwrapMakesPidNamespace();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "process-isolation-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function script(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

// A run with isolate as the host does it: the argv in bwrap, and a rejection
// when bwrap itself fails. `run` gets the wrapped argv.
async function runWrapped(
  argv: string[],
  options: RunOptions | undefined,
  run: (argv: string[], options?: RunOptions) => Promise<RunResult>,
): Promise<RunResult> {
  if (!options?.isolate) return run(argv, options);
  const { isolate: _isolate, processCap, ...rest } = options;
  const result = await run(
    isolatedArgv(argv, {
      dieWithParent: true,
      hidePath: hiddenSystemdSocket(rest.env ?? process.env, existsSync),
      taskCap: processCap ?? null,
    }),
    rest,
  );
  if (result.exitCode !== 0 && result.stderr.startsWith("bwrap:"))
    throw Object.assign(new Error(result.stderr.trim()), {
      code: ISOLATION_SETUP_FAILED,
    });
  return result;
}

// The local host's run, with every run of bwrap sent to `bwrap` instead (a
// script, or a path that does not exist). Records the argv of each run.
function hostWithBwrap(bwrap: string) {
  const runs: string[][] = [];
  return {
    runs,
    deps: {
      platform: "linux" as NodeJS.Platform,
      env: process.env,
      run: (given: string[], givenOptions?: RunOptions) =>
        runWrapped(given, givenOptions, (argv, options) => {
          runs.push(argv);
          const swapped =
            basename(argv[0]) === "bwrap" ? [bwrap, ...argv.slice(1)] : argv;
          return localAgentHost.run(swapped, options);
        }),
    },
  };
}

describe("process isolation probe", () => {
  it("is not available off Linux, and runs nothing there", async () => {
    const { runs, deps } = hostWithBwrap("/bin/false");
    const probe = await probeProcessIsolation({ ...deps, platform: "darwin" });
    expect(probe).toMatchObject({ available: false, reason: "needs_linux" });
    expect(runs).toEqual([]);
  });

  it("reports no bwrap when bwrap cannot start", async () => {
    const { runs, deps } = hostWithBwrap(join(dir, "no-such-bwrap"));
    const probe = await probeProcessIsolation(deps);
    expect(probe).toMatchObject({ available: false, reason: "no_bwrap" });
    // The enabling condition: the probe did try bwrap.
    expect(runs.some((argv) => basename(argv[0]) === "bwrap")).toBe(true);
  });

  it("reports a denial with bwrap's own message as the detail", async () => {
    const denial =
      "bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces.";
    const { deps } = hostWithBwrap(
      script("bwrap", `echo "${denial}" >&2\nexit 1`),
    );
    const probe = await probeProcessIsolation(deps);
    expect(probe).toMatchObject({ available: false, reason: "denied" });
    expect((probe as { detail: string }).detail).toContain(denial);
  });

  it("does not take a bwrap that exits 0 and shows nothing as available", async () => {
    const { deps } = hostWithBwrap(script("bwrap", "exit 0"));
    expect((await probeProcessIsolation(deps)).available).toBe(false);
  });

  // Task 5b6c710b: a probe that hangs held the port of the office shut. What
  // bwrap's command prints decides which second check runs outside.
  // MUTANTS: a limit for each run (dies on the second one's time); a time-out
  // of a second check read as its answer (dies on timedOut: "available", or
  // "apparmor" for good).
  describe("under a limit", () => {
    const line = (over: Record<string, string>) =>
      Object.entries({
        ...{ self: "2", pids: "3", systemctl: "0", apparmor: "", canary: "" },
        ...{ uid: "1000", kernel: "6.8.0", userns: "user:[2]", prlimit: "1" },
        ...over,
      })
        .map(([key, value]) => `${key}=${value}\n`)
        .join("");
    const late = () =>
      Promise.reject(Object.assign(new Error("late"), { code: "ETIMEDOUT" }));
    // The first run takes 100 ms; every run after it does not end.
    async function probeWith(stdout: string | null) {
      const limits: (number | undefined)[] = [];
      const probe = await probeProcessIsolation(
        {
          platform: "linux",
          env: {},
          async run(_argv, options) {
            limits.push(options?.timeoutMs);
            if (stdout === null || limits.length > 1) return late();
            await Bun.sleep(100);
            return { exitCode: 0, stdout, stderr: "" };
          },
        },
        5_000,
      );
      return { limits, probe };
    }

    it("a bwrap that does not end is a time-out, and no answer of the host", async () => {
      const { probe, limits } = await probeWith(null);
      expect(limits).toEqual([5_000]);
      expect(probe).toMatchObject({
        available: false,
        reason: "denied",
        timedOut: true,
      });
    });

    it.each([
      ["systemctl outside", line({ systemctl: "1" })],
      ["the AppArmor label outside", line({ apparmor: "bwrap (enforce)" })],
      ["the user namespace outside", line({ prlimit: "0" })],
    ])(
      "%s has only the time that is left, and its time-out is one of the probe",
      async (_what, stdout) => {
        const { probe, limits } = await probeWith(stdout);
        expect(limits.length).toBe(2);
        expect(limits[1]).toBeGreaterThan(0);
        expect(limits[1]).toBeLessThanOrEqual(4_910);
        expect(probe).toMatchObject({
          available: false,
          reason: "denied",
          timedOut: true,
        });
      },
    );

    it("an answer in time has no mark of a time-out", async () => {
      const { deps } = hostWithBwrap(script("bwrap", "echo no >&2; exit 1"));
      const probe = await probeProcessIsolation(deps, 5_000);
      expect(probe).toMatchObject({ available: false, reason: "denied" });
      expect(probe).not.toHaveProperty("timedOut");
    });
  });

  // Linux counts tasks per user namespace from 5.14, and only there can a
  // session have a limit of its own.
  it.skipIf(!pidNamespaces)(
    "finds that a session can have its own task limit where the kernel counts per namespace",
    async () => {
      const probe = await probeProcessIsolation({
        platform: "linux",
        env: process.env,
        run: (argv, options) => localAgentHost.run(argv, options),
      });
      if (!probe.available) {
        expect(probe.reason).toBe("apparmor");
        return;
      }
      const [major, minor] = release().split(".").map(Number);
      expect(probe.taskLimit === true).toBe(
        major > 5 || (major === 5 && minor >= 14),
      );
    },
  );

  // Isolation itself stays on: only the kernel limit is not a session's own.
  it.each([
    ["the first kernel that counts per user namespace", {}, true],
    ["a later kernel", { kernel: "6.8.0-155-generic" }, true],
    ["an older 5.x kernel", { kernel: "5.4.0-200-generic" }, false],
    ["the last kernel before it", { kernel: "5.13.0" }, false],
    ["an older major with a high minor", { kernel: "4.18.0-553.el8" }, false],
    ["root, which has no limit", { uid: "0" }, false],
    ["no prlimit", { prlimit: "127" }, false],
    ["no user namespace", { userns: "user:[1]" }, false],
    ["a namespace that cannot be read", { userns: "" }, false],
    ["one outside that cannot be read", { outside: "" }, false],
  ])("finds a task limit per session on %s: %p", async (_name, seen, limit) => {
    const { outside, ...inside } = {
      ...{ self: "2", pids: "3", systemctl: "0", apparmor: "", canary: "" },
      ...{ uid: "1000", kernel: "5.14.0", userns: "user:[2]", prlimit: "0" },
      outside: "user:[1]",
      ...seen,
    };
    const probe = await probeProcessIsolation({
      platform: "linux",
      env: {},
      run: async (_argv, options) => ({
        exitCode: options?.isolate || outside ? 0 : 1,
        stdout: options?.isolate
          ? Object.entries(inside)
              .map(([key, value]) => `${key}=${value}\n`)
              .join("")
          : `${outside}\n`,
        stderr: "",
      }),
    });
    expect(probe).toEqual(
      limit ? { available: true, taskLimit: true } : { available: true },
    );
  });

  // The same real bwrap with its PID namespace taken out: the command runs and
  // sees every process on the host. Only a probe that reads what the command
  // sees can tell this from a working namespace.
  it.skipIf(!pidNamespaces)(
    "does not take a bwrap that runs the command without a PID namespace as available",
    async () => {
      const real = Bun.which("bwrap")!;
      const noNamespace = script(
        "bwrap",
        `args=(); skip=0
for a in "$@"; do
  if [ $skip = 1 ]; then skip=0; continue; fi
  case "$a" in --unshare-pid) ;; --proc) skip=1 ;; *) args+=("$a") ;; esac
done
exec ${real} "\${args[@]}"`,
      );
      // The reason, not only "not available": on a host with AppArmor the
      // label step would turn this off too.
      const { deps } = hostWithBwrap(noNamespace);
      expect(await probeProcessIsolation(deps)).toMatchObject({
        available: false,
        reason: "denied",
      });
      // The control: the real bwrap through the same swap passes the PID step.
      // On a host with AppArmor, the label step after it says apparmor.
      const { deps: realDeps } = hostWithBwrap(real);
      const control = await probeProcessIsolation(realDeps);
      expect(control.available || control.reason === "apparmor").toBe(true);
    },
  );
});

// AppArmor (task ffb7007c): on Ubuntu, bwrap's children run under a profile
// that stacks onto any program with its own profile, and in that stack Chrome
// and other browsers cannot open a network socket. The probe leaves isolation
// off when the command inside the namespace has a confining label that it
// does not have outside.
describe("process isolation probe and AppArmor", () => {
  const LABEL_PATH = "/proc/self/attr/apparmor/current";

  // The probe as it runs, with the label it reads from LABEL_PATH taken from
  // a file: `inside` for the run in the namespace, `outside` for every other
  // run (null: no such file, as on a host without AppArmor). bwrap is a script
  // that runs the probe's command without a namespace and rewrites only its
  // pid and systemctl lines, so the rest of the probe's own output is real.
  // The canary (deploy/bwrap-apparmor.sh) is a script that prints `canary`
  // and leaves a mark when it runs (null: not installed).
  function hostWithLabels(
    inside: string | null,
    outside: string | null,
    canary: string | null = null,
  ) {
    const file = (name: string, label: string | null) => {
      const path = join(dir, name);
      if (label !== null) writeFileSync(path, label);
      return path;
    };
    const insidePath = file("inside-label", inside);
    const outsidePath = file("outside-label", outside);
    const canaryMark = join(dir, "canary-ran");
    const canaryPath =
      canary === null
        ? join(dir, "no-canary")
        : script(
            "canary",
            `touch ${canaryMark}\ncat ${file("canary-label", canary)}`,
          );
    const bwrap = script(
      "bwrap",
      `while [ "$1" != "--" ]; do shift; done; shift
"$@" | sed -E 's/^self=[0-9]+$/self=2/; s/^pids=[0-9]+$/pids=3/; s/^systemctl=[0-9]+$/systemctl=0/'
exit \${PIPESTATUS[0]}`,
    );
    const runs: string[][] = [];
    return {
      canaryRan: () => existsSync(canaryMark),
      wrappedRuns: () => runs.filter((argv) => basename(argv[0]) === "bwrap"),
      // The runs other than the one in the namespace that read the label.
      outsideReads: () =>
        runs.filter(
          (argv) =>
            basename(argv[0]) !== "bwrap" &&
            argv.some((arg) => arg.includes(LABEL_PATH)),
        ),
      insideReads: () =>
        runs.filter(
          (argv) =>
            basename(argv[0]) === "bwrap" &&
            argv.some((arg) => arg.includes(LABEL_PATH)),
        ),
      deps: {
        platform: "linux" as NodeJS.Platform,
        env: process.env,
        run: (given: string[], givenOptions?: RunOptions) =>
          runWrapped(given, givenOptions, (argv, options) => {
            runs.push(argv);
            const wrapped = basename(argv[0]) === "bwrap";
            const label = wrapped ? insidePath : outsidePath;
            const swapped = argv.map((arg) =>
              arg
                .replaceAll(LABEL_PATH, label)
                .replaceAll(APPARMOR_CANARY, canaryPath),
            );
            if (wrapped) swapped[0] = bwrap;
            return localAgentHost.run(swapped, options);
          }),
      },
    };
  }

  // The kernel ends the label with a newline.
  const UNPRIV = "bwrap//&unpriv_bwrap (enforce)\n";

  it.each([
    ["enforce", UNPRIV],
    ["complain", "bwrap//&unpriv_bwrap (complain)\n"],
    ["mixed", "bwrap//&chrome//&unpriv_bwrap (mixed)\n"],
  ])(
    "is not available when the namespace adds a confining label (%s)",
    async (_mode, inside) => {
      const host = hostWithLabels(inside, "unconfined\n");
      const probe = await probeProcessIsolation(host.deps);
      // The enabling condition: both reads went to the files above.
      expect(host.insideReads().length).toBe(1);
      expect(host.outsideReads().length).toBe(1);
      expect(probe).toMatchObject({ available: false, reason: "apparmor" });
      expect((probe as { detail: string }).detail).toContain(inside.trim());
    },
  );

  // A failed read must not turn isolation on.
  it("is not available when the label outside cannot be read", async () => {
    const host = hostWithLabels(UNPRIV, null);
    const probe = await probeProcessIsolation(host.deps);
    expect(host.outsideReads().length).toBe(1);
    expect(probe).toMatchObject({ available: false, reason: "apparmor" });
  });

  // deploy/bwrap-apparmor.sh's rule is live: the canary, a program with its
  // own profile, keeps the namespace's label instead of stacking its profile.
  it("is available when the canary in the namespace keeps the namespace's label", async () => {
    const host = hostWithLabels(UNPRIV, "unconfined\n", UNPRIV);
    expect(await probeProcessIsolation(host.deps)).toEqual({
      available: true,
    });
    expect(host.canaryRan()).toBe(true);
  });

  // The rule is not live, or the canary is not there.
  it.each([
    [
      "stacks its own profile",
      "bwrap//&isomux-apparmor-canary//&unpriv_bwrap (mixed)\n",
    ],
    ["prints nothing", ""],
    ["has the label outside the namespace", "unconfined\n"],
    ["is not installed", null],
  ])("is not available when the canary %s", async (_case, canary) => {
    const host = hostWithLabels(UNPRIV, "unconfined\n", canary);
    const probe = await probeProcessIsolation(host.deps);
    // The enabling condition: the canary ran wherever it exists.
    expect(host.canaryRan()).toBe(canary !== null);
    expect(probe).toMatchObject({ available: false, reason: "apparmor" });
  });

  // The detail tells an owner whether the step never ran or its rule is not
  // live.
  it("names a missing canary differently from one that stacks its own profile", async () => {
    const detail = async (canary: string | null) =>
      (
        (await probeProcessIsolation(
          hostWithLabels(UNPRIV, "unconfined\n", canary).deps,
        )) as { detail: string }
      ).detail;
    const missing = await detail(null);
    const stacked = await detail(
      "bwrap//&isomux-apparmor-canary//&unpriv_bwrap (mixed)\n",
    );
    expect(missing).not.toBe(stacked);
  });

  // bwrap's first exec takes the bwrap profile's own transition, so a canary
  // run as bwrap's command always keeps the pair label: it must run from the
  // probe's shell.
  it("runs the canary from the shell in the namespace, never as bwrap's command", async () => {
    const host = hostWithLabels(UNPRIV, "unconfined\n", UNPRIV);
    await probeProcessIsolation(host.deps);
    const wrapped = host.wrappedRuns();
    expect(wrapped.length).toBeGreaterThan(0);
    for (const argv of wrapped) {
      const command = argv.slice(argv.indexOf("--") + 1);
      expect(command.slice(0, 2)).toEqual(["sh", "-c"]);
      expect(command.filter((arg) => arg === APPARMOR_CANARY)).toEqual([]);
    }
    expect(wrapped.some((argv) => argv.at(-1)!.includes(APPARMOR_CANARY))).toBe(
      true,
    );
  });

  // A server that runs confined itself: bwrap adds nothing.
  it("is available when the label is the same inside and outside", async () => {
    const label = "snap.isomux.server (enforce)\n";
    const host = hostWithLabels(label, label);
    expect(await probeProcessIsolation(host.deps)).toEqual({
      available: true,
    });
    expect(host.outsideReads().length).toBe(1);
  });

  // No AppArmor, or no confinement inside: nothing to compare, so the probe
  // starts no second run.
  it.each([
    ["no label file", null],
    ["an empty label", ""],
    ["unconfined", "unconfined\n"],
    ["a profile in unconfined mode", "bwrap (unconfined)\n"],
  ])(
    "is available with %s inside, without a read outside",
    async (_case, inside) => {
      const host = hostWithLabels(inside, UNPRIV);
      expect(await probeProcessIsolation(host.deps)).toEqual({
        available: true,
      });
      expect(host.insideReads().length).toBe(1);
      expect(host.outsideReads()).toEqual([]);
    },
  );
});

describe("process isolation status", () => {
  const available: ProcessIsolationProbe = { available: true };
  const denied: ProcessIsolationProbe = {
    available: false,
    reason: "denied",
    detail: "bwrap: ...",
  };

  it("is on only when the probe passed and the owner's switch is on", () => {
    expect(processIsolationStatus(available, true)).toEqual({ state: "on" });
    expect(processIsolationStatus(available, false)).toEqual({
      state: "off",
      reason: "turned_off",
    });
  });

  // Turning the switch on would not help, so the status says why.
  it("names the probe's reason when this host cannot run it, switch on or off", () => {
    expect(processIsolationStatus(denied, true)).toEqual({
      state: "off",
      reason: "denied",
    });
    expect(processIsolationStatus(denied, false)).toEqual({
      state: "off",
      reason: "denied",
    });
  });
});

// The OpenCode server outlives the helper that starts it, so its wrap has no
// --die-with-parent; an agent session's wrap has it.
describe.skipIf(!pidNamespaces)("isolated argv and the parent's death", () => {
  async function innerSurvivesOuterKill(
    dieWithParent: boolean,
  ): Promise<boolean> {
    const marker = `iso-dwp-${process.pid}-${Date.now()}-${dieWithParent}`;
    // The marker is in the script, not in argv: the outer bwrap and the
    // namespace init carry argv in their command lines too.
    const sleeper = script(
      `sleeper-${dieWithParent}`,
      `exec -a ${marker} sleep 300`,
    );
    const argv = isolatedArgv([sleeper], { dieWithParent });
    const outer = spawn(argv[0], argv.slice(1), {
      stdio: "ignore",
      detached: true,
    });
    try {
      expect(await waitFor(() => pidsWith(marker).length === 1)).toBe(true);
      process.kill(outer.pid!, "SIGKILL");
      await Bun.sleep(300);
      return pidsWith(marker).length > 0;
    } finally {
      killMarked(marker);
    }
  }

  it("ends the inner tree with the outer bwrap only for a session", async () => {
    expect(await innerSurvivesOuterKill(true)).toBe(false);
    expect(await innerSurvivesOuterKill(false)).toBe(true);
  });
});

describe("the user manager's socket to hide", () => {
  const folder = "/run/user/7";
  const socket = `${folder}/systemd/private`;
  const bus = `${folder}/bus`;
  it.each([
    ["both sockets", folder, [socket, bus], socket],
    ["no session bus to use instead", folder, [socket], null],
    ["no user manager", folder, [bus], null],
    ["no runtime folder in the environment", undefined, [socket, bus], null],
    ["an empty runtime folder", "", ["/systemd/private", "/bus"], null],
  ])("with %s", (_name, runtimeDir, there, hidden) => {
    expect(
      hiddenSystemdSocket({ XDG_RUNTIME_DIR: runtimeDir }, (path) =>
        there.includes(path),
      ),
    ).toBe(hidden);
  });
});

describe("the task cap of a session", () => {
  it.each([
    [2_048, 95_973, 2_048],
    [2_048, 2_048, 2_048],
    // No hard limit.
    [2_048, null, 2_048],
    // prlimit cannot raise a hard limit; the session keeps the lower one.
    [2_048, 1_024, null],
    [null, 95_973, null],
  ])("cap %p at hard limit %p is %p", (cap, hardLimit, expected) => {
    expect(effectiveTaskCap(cap, hardLimit)).toBe(expected);
  });
});
