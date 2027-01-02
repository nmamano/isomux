import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUN_TEST_BUDGET_S,
  BUN_TEST_CEILING_MS,
  bunTestBudgetLines,
  ceilingFor,
  ciVerdict,
  hasDocker,
  killStage,
  printSummary,
  runPipeline,
  stages,
} from "./ci";
import { HEAP_WARN_RATIO } from "./heap-report";
import {
  MAX_WORKERS,
  STALL_LINE,
  WAITING_FILES,
  stallLine,
  waitingCpuLines,
  waitingPlaces,
  workerCount,
} from "./test-shards";

const roots: string[] = [];
const descendants: string[] = [];
const CI = new URL("./ci.ts", import.meta.url).pathname;

function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const file of descendants.splice(0)) {
    if (!existsSync(file)) continue;
    const pid = Number(readFileSync(file, "utf8").trim());
    // alive() is a reading from a moment ago: a descendant that exits between
    // the check and the signal makes kill() throw ESRCH, which failed the test
    // that happened to be running (full CI, 2026-09-12). A process that is
    // already gone is what this hook wanted.
    if (!alive(pid)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      if ((err as { code?: string }).code !== "ESRCH") throw err;
    }
  }
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

async function fakeStep(
  command: string[],
  ceiling?: number,
  missingExit = false,
  fastTimers = false,
  stage = "bun test",
) {
  const root = mkdtempSync(join(tmpdir(), "isomux-ci-test-"));
  roots.push(root);
  const log = join(root, "step.log");
  const source = `
    import { runStage } from ${JSON.stringify(CI)};
    if (${fastTimers}) {
      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (callback, delay, ...args) => realSetTimeout(callback, Math.min(delay, 600), ...args);
    }
    const result = await runStage(${JSON.stringify(stage)}, ${JSON.stringify(command)}, ${JSON.stringify(log)}, ${ceiling}${missingExit ? ", () => new Promise(() => {})" : ""});
    console.log("RESULT=" + JSON.stringify(result));
  `;
  const proc = Bun.spawn([process.execPath, "-e", source], {
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  // An independent deadline also catches a removed ceiling or an uncleared timer.
  const timer = setTimeout(() => killStage(proc, "SIGKILL"), 3_000);
  try {
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    const line = out.split("\n").find((entry) => entry.startsWith("RESULT="));
    expect(line).toBeDefined();
    return { result: JSON.parse(line!.slice(7)), out };
  } finally {
    clearTimeout(timer);
    killStage(proc, "SIGKILL");
  }
}

it("fails a slow step, reports its last line, and kills its grandchild", async () => {
  const root = mkdtempSync(join(tmpdir(), "isomux-ci-grandchild-"));
  roots.push(root);
  const pidFile = join(root, "pid");
  descendants.push(pidFile);
  const { result, out } = await fakeStep(
    [
      "sh",
      "-c",
      'sleep 60 & echo $! > "$1"; echo earlier; echo LAST_TEST_LINE >&2; wait',
      "sh",
      pidFile,
    ],
    600,
  );
  expect(result.status).toBe("failed");
  expect(result.exitCode).not.toBe(0);
  expect(result.reason).toBe(
    "wall-clock limit 600ms exceeded; last test line: LAST_TEST_LINE",
  );
  expect(out).toContain(`✗ bun test failed (${result.reason})`);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(pid).toBeGreaterThan(0);
  // Signal delivery can lag the runner's return; observe death within a bound.
  const deadline = performance.now() + 5_000;
  while (alive(pid) && performance.now() < deadline) await Bun.sleep(10);
  // A killed orphan can be a zombie until PID 1 reaps it; it must not be running.
  expect(alive(pid)).toBe(false);
}, 15_000);

it("preserves fast success and failure and clears the long ceiling timer", async () => {
  for (const code of [0, 7]) {
    const { result } = await fakeStep(["sh", "-c", `exit ${code}`], 60_000);
    expect(result.exitCode).toBe(code);
    expect(result.status).toBe(code === 0 ? "passed" : "failed");
    expect(result.reason).toBeUndefined();
  }
}, 15_000);

it("falls back to the child when it does not own its process group", async () => {
  const child = Bun.spawn(["sleep", "60"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    child.kill("SIGKILL");
  }, 1_000);
  try {
    killStage(child, "SIGKILL");
    expect(await child.exited).not.toBe(0);
    expect(expired).toBe(false);
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
}, 10_000);

it("returns 124 and reports an empty log even when the child exit notification never arrives", async () => {
  const { result, out } = await fakeStep(["sleep", "60"], 600, true);
  expect(result.exitCode).toBe(124);
  expect(result.status).toBe("failed");
  expect(result.reason).toBe(
    "wall-clock limit 600ms exceeded; last test line: (no output)",
  );
  // Printed by the stage, not only in the RESULT line this test adds.
  const printed = out
    .split("\n")
    .filter((line) => !line.startsWith("RESULT="))
    .join("\n");
  expect(printed).toContain(result.reason);
}, 15_000);

// Task 95430591: a ceiling kill is a SIGKILL that leaves no cause and is not
// retried. run.sh stops its own step at a deadline below the ceiling, so a
// stalled apt download gets its network cause and the stage's retry.
it("gives the install smoke run a deadline of its own below the stage ceiling", () => {
  const smoke = stages.find((stage) => stage.name === "install smoke");
  const deadlines = (smoke?.command ?? [])
    .map((arg) => /^SMOKE_DEADLINE_SECONDS=(\d+)$/.exec(arg)?.[1])
    .filter((value) => value !== undefined)
    .map(Number);
  expect(deadlines).toHaveLength(1);
  expect(deadlines[0]).toBeGreaterThan(0);
  expect(deadlines[0]! * 1_000).toBeLessThan(ceilingFor("install smoke")!);
  // The setting reaches run.sh as an environment word of env(1), before it.
  const command = smoke?.command ?? [];
  expect(command[0]).toBe("env");
  expect(
    command.findIndex((arg) => arg.startsWith("SMOKE_DEADLINE_SECONDS=")),
  ).toBeLessThan(command.indexOf("scripts/install-smoke/run.sh"));
  expect(command).toContain("scripts/install-smoke/run.sh");
});

it("selects real ceilings only for the test stages and applies them by default", async () => {
  expect(ceilingFor("bun test")).toBe(BUN_TEST_CEILING_MS);
  // A hung OpenCode server must not hold a merge without a limit.
  const openCodeCeiling = ceilingFor("opencode live");
  expect(openCodeCeiling).toBeGreaterThan(0);
  expect(openCodeCeiling).toBeLessThan(BUN_TEST_CEILING_MS);
  // A stalled download in the installer must fail the stage, not hold the
  // whole run to the remote's limit.
  expect(ceilingFor("install smoke")).toBeGreaterThan(0);
  // The audit asks the npm registry: no answer must not hold CI open.
  expect(ceilingFor("audit")).toBeGreaterThan(0);
  // ShellCheck downloads its binary on a fresh machine.
  expect(ceilingFor("shellcheck")).toBeGreaterThan(0);
  // A site test that hangs must not hold CI open.
  expect(ceilingFor("site image")).toBeGreaterThan(0);
  expect(ceilingFor("lint")).toBeUndefined();
  const root = mkdtempSync(join(tmpdir(), "isomux-ci-default-"));
  roots.push(root);
  const pidFile = join(root, "pid");
  descendants.push(pidFile);
  // Compress the clock in the isolated runner, keeping the real default argument.
  const { result } = await fakeStep(
    ["sh", "-c", 'echo $$ > "$1"; exec sleep 60', "sh", pidFile],
    undefined,
    false,
    true,
  );
  expect(result.exitCode).toBe(124);
  expect(result.status).toBe("failed");
  expect(result.reason).toBe(
    `wall-clock limit ${BUN_TEST_CEILING_MS}ms exceeded; last test line: (no output)`,
  );
}, 15_000);

it("overlaps independent CI stages and keeps later checks after a failure", async () => {
  const calls: string[] = [];
  let active = 0;
  let concurrent = false;
  let buildComplete = false;
  let testsComplete = false;
  let completed = 0;
  const results = await runPipeline(
    async (name) => {
      if (name === "bun test") expect(buildComplete).toBe(true);
      else if (name === "opencode live") {
        // Beside bun test, not after it: after the build settles, while bun
        // test still runs.
        expect(buildComplete).toBe(true);
        expect(testsComplete).toBe(false);
      } else expect(completed).toBe(0);
      active += 1;
      if (active > 1) concurrent = true;
      calls.push(name);
      await Bun.sleep(1);
      active -= 1;
      completed += 1;
      if (name === "build:ui") buildComplete = true;
      if (name === "bun test") testsComplete = true;
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: name === "lint" ? "failed" : "passed",
        exitCode: name === "lint" ? 1 : 0,
      };
    },
    () => "unused.log",
    true,
  );

  // These start with the independent stages (no stage had completed when they
  // started); their place among them is not pinned.
  const unpinned = ["install smoke", "audit", "shellcheck", "site image"];
  expect(calls.filter((name) => !unpinned.includes(name))).toEqual([
    "format:check",
    "lint",
    "tsc",
    "build:ui",
    "ci:web",
    "container",
    "bun test",
    "opencode live",
  ]);
  expect(calls).toEqual(expect.arrayContaining(unpinned));
  // A stage that starts and is not in the results cannot fail CI.
  expect(results.map((result) => String(result.name)).sort()).toEqual(
    [...calls, "policy proofs"].sort(),
  );
  expect(concurrent).toBe(true);
  expect(results.find((result) => result.name === "lint")?.status).toBe(
    "failed",
  );
});

it("skips bun test, not the OpenCode live tier, when the UI build fails", async () => {
  const calls: string[] = [];
  const results = await runPipeline(
    async (name) => {
      calls.push(name);
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: name === "build:ui" ? "failed" : "passed",
        exitCode: name === "build:ui" ? 1 : 0,
      };
    },
    (name) => `${name}.skipped.log`,
    false,
  );

  // These need neither the UI build nor Docker.
  const unpinned = ["audit", "shellcheck", "site image"];
  expect(calls.filter((name) => !unpinned.includes(name))).toEqual([
    "format:check",
    "lint",
    "tsc",
    "build:ui",
    "ci:web",
    "opencode live",
  ]);
  expect(calls).toEqual(expect.arrayContaining(unpinned));
  expect(results.find((result) => result.name === "bun test")).toEqual({
    name: "bun test",
    log: "bun test.skipped.log",
    seconds: 0,
    status: "skipped",
    reason: "build:ui failed",
  });
  // The live tier reads no UI build: it reports its own verdict.
  expect(results.find((result) => result.name === "opencode live")).toEqual({
    name: "opencode live",
    log: "opencode live.log",
    seconds: 0,
    status: "passed",
    exitCode: 0,
  });
});

it("runs the OpenCode live tier, with its own verdict, when bun test fails", async () => {
  const calls: string[] = [];
  const results = await runPipeline(
    async (name) => {
      calls.push(name);
      const failed = name === "bun test" || name === "opencode live";
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: failed ? "failed" : "passed",
        exitCode: failed ? 1 : 0,
      };
    },
    (name) => `${name}.skipped.log`,
    false,
  );

  expect(calls).toContain("bun test");
  expect(calls).toContain("opencode live");
  // Both reds count: the live tier's failure is not hidden behind bun test's.
  expect(
    results
      .filter((result) => result.status === "failed")
      .map((result) => result.name)
      .sort(),
  ).toEqual(["bun test", "opencode live"]);
  expect(results.find((result) => result.name === "opencode live")?.log).toBe(
    "opencode live.log",
  );
});

it("waits for a running container stage and reports its failure", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const others = new Set<string>();
  const pipeline = runPipeline(
    async (name) => {
      if (name === "container") await held;
      else others.add(name);
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: name === "container" ? "failed" : "passed",
        exitCode: name === "container" ? 1 : 0,
      };
    },
    () => "unused.log",
    true,
  );
  let settled = false;
  void pipeline.then(() => (settled = true));
  while (others.size < 6) await Bun.sleep(1);
  await Bun.sleep(5);
  expect(settled).toBe(false);

  release();
  const results = await pipeline;
  expect(results.find((result) => result.name === "container")?.status).toBe(
    "failed",
  );
});

it("skips the container stage, without failing, when Docker is absent", async () => {
  const calls: string[] = [];
  const results = await runPipeline(
    async (name) => {
      calls.push(name);
      return { name, log: `${name}.log`, seconds: 0, status: "passed" };
    },
    (name) => `${name}.skipped.log`,
    false,
  );

  expect(calls).not.toContain("container");
  expect(calls).toContain("bun test");
  const container = results.find((result) => result.name === "container");
  expect(container?.status).toBe("skipped");
  expect(container?.log).toBe("container.skipped.log");
  expect(results.filter((result) => result.status === "failed")).toEqual([]);
});

it("reports a failed install smoke as a failed stage", async () => {
  const results = await runPipeline(
    async (name) => {
      const failed = name === "install smoke";
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: failed ? "failed" : "passed",
        exitCode: failed ? 1 : 0,
      };
    },
    () => "unused.log",
    true,
  );
  expect(
    results
      .filter((result) => result.status === "failed")
      .map((result) => result.name),
  ).toEqual(["install smoke"]);
});

// Task 01ad00bb: a page that fails the site tests only with versions in its
// addresses passed CI, and then stopped the deploy of the website.
it("reports a failed site image stage, which works on a copy, as a failed stage", async () => {
  const results = await runPipeline(
    async (name) => {
      const failed = name === "site image";
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: failed ? "failed" : "passed",
        exitCode: failed ? 1 : 0,
      };
    },
    () => "unused.log",
    false,
  );
  expect(ciVerdict(results).failed.map((result) => result.name)).toEqual([
    "site image",
  ]);
  const command = stages.find((stage) => stage.name === "site image")?.command;
  expect(command).toBeDefined();
  // The other stages read the checkout that --in-place writes to.
  expect(command).not.toContain("--in-place");
});

it("skips the install smoke, without failing, when Docker is absent", async () => {
  const calls: string[] = [];
  const results = await runPipeline(
    async (name) => {
      calls.push(name);
      return { name, log: `${name}.log`, seconds: 0, status: "passed" };
    },
    (name) => `${name}.skipped.log`,
    false,
  );

  expect(calls).not.toContain("install smoke");
  expect(calls).toContain("bun test");
  const smoke = results.find((result) => result.name === "install smoke");
  expect(smoke?.status).toBe("skipped");
  expect(smoke?.log).toBe("install smoke.skipped.log");
  expect(results.filter((result) => result.status === "failed")).toEqual([]);
});

it("counts Docker as present only when its CLI reaches the daemon", () => {
  // A docker stand-in whose `docker version` exits with STATUS.
  const stub = (status: number) => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-ci-docker-"));
    roots.push(dir);
    const docker = join(dir, "docker");
    writeFileSync(
      docker,
      `#!/bin/sh\n[ "$1" = version ] && exit ${status}\nexit 9\n`,
    );
    chmodSync(docker, 0o755);
    return dir;
  };
  const empty = mkdtempSync(join(tmpdir(), "isomux-ci-docker-"));
  roots.push(empty);

  expect(hasDocker(empty)).toBe(false);
  expect(hasDocker(stub(1))).toBe(false);
  expect(hasDocker(stub(0))).toBe(true);
});

// The audit stage (task c33cb42f) reads an advisory list that changes with no
// commit here, so a stage marked warnOnly in the stage table never fails CI.
it("warns, and does not fail, when the audit stage exits non-zero", async () => {
  const { result, out } = await fakeStep(
    ["sh", "-c", "exit 1"],
    60_000,
    false,
    false,
    "audit",
  );
  expect(result.status).toBe("warned");
  expect(result.exitCode).toBe(1);
  expect(result.reason).toBeUndefined();
  const printed = out.split("\n").filter((line) => !line.startsWith("RESULT="));
  expect(printed.some((line) => line.includes("audit"))).toBe(true);
  // ✗ marks a failed stage in the run's output.
  expect(printed.filter((line) => line.startsWith("✗"))).toEqual([]);

  const passed = await fakeStep(
    ["sh", "-c", "exit 0"],
    60_000,
    false,
    false,
    "audit",
  );
  expect(passed.result.status).toBe("passed");
}, 15_000);

it("warns when the audit stage outlives its default ceiling", async () => {
  const root = mkdtempSync(join(tmpdir(), "isomux-ci-audit-"));
  roots.push(root);
  const pidFile = join(root, "pid");
  descendants.push(pidFile);
  // Compress the clock in the isolated runner, keeping the real default
  // ceiling and the real default warnOnly argument.
  const { result, out } = await fakeStep(
    ["sh", "-c", 'echo $$ > "$1"; exec sleep 60', "sh", pidFile],
    undefined,
    false,
    true,
    "audit",
  );
  expect(result.exitCode).toBe(124);
  expect(result.status).toBe("warned");
  expect(result.reason).toBe(
    `wall-clock limit ${ceilingFor("audit")}ms exceeded; last test line: (no output)`,
  );
  const printed = out.split("\n").filter((line) => !line.startsWith("RESULT="));
  expect(printed.some((line) => line.includes(result.reason))).toBe(true);
  expect(printed.filter((line) => line.startsWith("✗"))).toEqual([]);
}, 15_000);

it("runs the audit without Docker and returns its warning", async () => {
  const calls: string[] = [];
  const results = await runPipeline(
    async (name) => {
      calls.push(name);
      const warned = name === "audit";
      return {
        name,
        log: `${name}.log`,
        seconds: 0,
        status: warned ? "warned" : "passed",
        exitCode: warned ? 1 : 0,
      };
    },
    (name) => `${name}.skipped.log`,
    false,
  );
  expect(calls.filter((name) => name === "audit")).toHaveLength(1);
  expect(results.find((result) => result.name === "audit")).toEqual({
    name: "audit",
    log: "audit.log",
    seconds: 0,
    status: "warned",
    exitCode: 1,
  });
  // A warned audit gates nothing: the dependent stages still ran.
  expect(calls).toContain("bun test");
  expect(calls).toContain("opencode live");
});

it("fails CI only on failed stages and shows the failed and warned logs", () => {
  type Results = Parameters<typeof ciVerdict>[0];
  const result = (
    name: Results[number]["name"],
    status: Results[number]["status"],
  ): Results[number] => ({ name, log: `${name}.log`, seconds: 0, status });
  const results: Results = [
    result("format:check", "passed"),
    result("audit", "warned"),
    result("lint", "failed"),
    result("container", "skipped"),
    result("tsc", "failed"),
  ];
  const names = (list: Results) => list.map((entry) => entry.name);

  const verdict = ciVerdict(results);
  expect(names(verdict.failed)).toEqual(["lint", "tsc"]);
  expect(names(verdict.shown)).toEqual(["audit", "lint", "tsc"]);

  // A run whose only problem is a warning passes.
  const warnedOnly = ciVerdict([
    result("format:check", "passed"),
    result("audit", "warned"),
    result("container", "skipped"),
  ]);
  expect(warnedOnly.failed).toHaveLength(0);
  expect(names(warnedOnly.shown)).toEqual(["audit"]);
});

// Task d381f3e2: run.sh exits 75 for an infra failure (network, vm) and
// prints its cause line. The install smoke stage then runs once more, with
// its own ceiling; a product failure (any other exit) and a wall-clock kill
// are never retried. The stage log keeps both tries.
describe("install smoke retry", () => {
  // A stage command whose try N prints "try N output", sleeps SLEEPS[N-1]
  // seconds, prints the cause line when CAUSES[N-1] is not "-", and exits
  // with CODES[N-1]. The count of tries is in the counter file.
  function tries(codes: number[], causes: string[], sleeps: number[] = []) {
    const root = mkdtempSync(join(tmpdir(), "isomux-ci-retry-"));
    roots.push(root);
    const counter = join(root, "tries");
    const script = `
      n=$(( $(cat "$1" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$1"
      shift; codes=($1); causes=($2); sleeps=($3)
      echo "try $n output"
      [[ -z \${sleeps[n-1]:-} ]] || sleep "\${sleeps[n-1]}"
      [[ \${causes[n-1]:--} == - ]] || echo "[smoke:installer-gate] cause: \${causes[n-1]}"
      exit "\${codes[n-1]}"`;
    return {
      command: [
        "bash",
        "-c",
        script,
        "bash",
        counter,
        codes.join(" "),
        causes.join(" "),
        sleeps.join(" "),
      ],
      count: () => Number(readFileSync(counter, "utf8").trim()),
    };
  }
  const stageLog = (result: { log: string }) =>
    readFileSync(result.log, "utf8");

  it("passes on a second try after an infra failure and names the first cause", async () => {
    const t = tries([75, 0], ["network(stub-sign-1)", "-"]);
    const { result, out } = await fakeStep(
      t.command,
      60_000,
      false,
      false,
      "install smoke",
    );
    expect(t.count()).toBe(2);
    expect(result.status).toBe("passed");
    expect(result.exitCode).toBe(0);
    expect(result.reason).toContain("network(stub-sign-1)");
    // CI's own output says that the stage runs again, and why.
    expect(out).toContain("network(stub-sign-1)");
    const log = stageLog(result);
    expect(log.indexOf("try 1 output")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("try 2 output")).toBeGreaterThan(
      log.indexOf("try 1 output"),
    );
  }, 15_000);

  it("fails after two infra failures and names both causes", async () => {
    const t = tries([75, 75], ["network(stub-sign-1)", "vm(stub-sign-2)"]);
    const { result } = await fakeStep(
      t.command,
      60_000,
      false,
      false,
      "install smoke",
    );
    expect(t.count()).toBe(2);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(75);
    expect(result.reason).toContain("network(stub-sign-1)");
    expect(result.reason).toContain("vm(stub-sign-2)");
    expect(stageLog(result)).toContain("try 2 output");
  }, 15_000);

  it("retries an exit 75 that printed no cause line, and says so", async () => {
    const t = tries([75, 0], ["-", "-"]);
    const { result } = await fakeStep(
      t.command,
      60_000,
      false,
      false,
      "install smoke",
    );
    expect(t.count()).toBe(2);
    expect(result.status).toBe("passed");
    expect(typeof result.reason).toBe("string");
    expect(result.reason.length).toBeGreaterThan(0);
    expect(result.reason).not.toContain("undefined");
  }, 15_000);

  it("never retries a product failure", async () => {
    const t = tries([1, 0], ["product(stub-sign-1)", "-"]);
    const { result } = await fakeStep(
      t.command,
      60_000,
      false,
      false,
      "install smoke",
    );
    expect(t.count()).toBe(1);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(1);
  }, 15_000);

  it("never retries a wall-clock kill, and records it as the cause timeout", async () => {
    const t = tries([75, 0], ["network(stub-sign-1)", "-"], [30]);
    const { result } = await fakeStep(
      t.command,
      600,
      false,
      false,
      "install smoke",
    );
    expect(t.count()).toBe(1);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(124);
    expect(result.reason).toMatch(/cause: timeout\b/);
  }, 15_000);

  it("gives the second try its own ceiling", async () => {
    // Each try takes 0.9 s against a 1.5 s ceiling; both together exceed it.
    const t = tries([75, 0], ["network(stub-sign-1)", "-"], [0.9, 0.9]);
    const { result } = await fakeStep(
      t.command,
      1_500,
      false,
      false,
      "install smoke",
    );
    expect(t.count()).toBe(2);
    expect(result.seconds).toBeGreaterThan(1.5);
    expect(result.status).toBe("passed");
  }, 15_000);

  it("retries only the stage that asks for it", async () => {
    const t = tries([75, 0], ["network(stub-sign-1)", "-"]);
    const { result } = await fakeStep(t.command, 60_000, false, false, "lint");
    expect(t.count()).toBe(1);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(75);
  }, 15_000);
});

// Task a7a055bf: the container stage has no cause classes and no retry, but a
// failure on an npm registry that refuses many packages names that cause.
describe("container stage registry cause", () => {
  const MANY = ["uqr", "react", "pg-types", "@types/node"];
  // A stage command that prints a refusal per package, as BuildKit shows
  // bun's, and exits with `code`.
  const refusing = (packages: string[], code: number) => [
    "sh",
    "-c",
    'code=$1; shift; echo STAGE_RAN; for p; do echo "#12 14.84 error: GET https://registry.npmjs.org/$p/-/x-1.0.0.tgz - 403"; done; exit "$code"',
    "sh",
    String(code),
    ...packages,
  ];
  const runs = (result: { log: string }) =>
    readFileSync(result.log, "utf8").split("STAGE_RAN").length - 1;

  it("names the network as the cause when the registry refused many packages, and stays red after one try", async () => {
    // 75 is the exit code that the install smoke stage runs again on.
    const { result, out } = await fakeStep(
      refusing(MANY, 75),
      60_000,
      false,
      false,
      "container",
    );
    expect(result.reason).toMatch(/^cause: network\b/);
    expect(out).toContain(result.reason);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(75);
    expect(runs(result)).toBe(1);
  });

  it("gives no cause for one refused package, a stage that passed, or another stage", async () => {
    for (const [stage, packages, code] of [
      ["container", ["uqr"], 1],
      ["container", MANY, 0],
      ["lint", MANY, 1],
    ] as const) {
      const { result } = await fakeStep(
        refusing([...packages], code),
        60_000,
        false,
        false,
        stage,
      );
      const label = `${stage} ${packages.length} ${code}`;
      expect(runs(result), label).toBe(1);
      expect(result.exitCode, label).toBe(code);
      expect(result.reason, label).toBeUndefined();
    }
  });
});

it("lifts the box stall lines of the bun test stage into the CI summary, and no other stage's", () => {
  const root = mkdtempSync(join(tmpdir(), "isomux-ci-summary-"));
  roots.push(root);
  const line = stallLine({
    startMono: 1_000,
    endMono: 6_500,
    seconds: 5.5,
    wallStart: Date.UTC(2026, 10, 28, 4, 45, 15),
    wallSeconds: 5.5,
  });
  // The enabling state: a real stall line.
  expect(line).toMatch(STALL_LINE);
  const runnerLog = (stall: boolean) => {
    const log = join(root, `bun-test-${stall}.log`);
    writeFileSync(
      log,
      [
        "# a.test.ts [6.00s]",
        "(fail) x [5516.00ms]",
        "✗ a.test.ts (exit 1)",
        "",
        " 0 pass",
        " 1 fail",
        "Ran 1 tests across 1 files. [6.10s]",
        ...(stall ? [line] : []),
        "",
      ].join("\n"),
    );
    return log;
  };
  const summary = (name: "bun test" | "build:ui", log: string) => {
    const lines: string[] = [];
    const log0 = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      printSummary(
        [{ name, log, seconds: 6, status: "failed", exitCode: 1 }],
        6,
        () => join(root, "no-heap.json"),
      );
    } finally {
      console.log = log0;
    }
    return lines.join("\n").split("\n");
  };
  const quiet = summary("bun test", runnerLog(false));
  const stalled = summary("bun test", runnerLog(true));
  // The stall adds its line and nothing else.
  expect(stalled.filter((l) => l.includes(line))).toHaveLength(1);
  expect(stalled.filter((l) => !l.includes(line))).toEqual(quiet);
  // Another stage's log is not a runner output.
  expect(summary("build:ui", runnerLog(true))).toEqual(
    summary("build:ui", runnerLog(false)),
  );
});

describe("the bun test time budget", () => {
  // The budget at `workers` test processes: the stage takes about the sum of
  // its process times over the worker count.
  const budgetAt = (workers: number) =>
    (BUN_TEST_BUDGET_S * MAX_WORKERS) / workers;
  const stage = (
    seconds: number,
    status: "passed" | "failed" | "skipped" = "passed",
  ) => ({
    name: "bun test" as const,
    log: "/nonexistent/bun-test.log",
    seconds,
    status,
    ...(status === "failed" ? { exitCode: 1 } : {}),
  });

  it("is set", () => {
    expect(BUN_TEST_BUDGET_S).toBeGreaterThan(0);
  });

  // The ⚠ lines (task 7c822650): a near line from HEAP_WARN_RATIO of the
  // budget up to the budget itself, an over line past it. Isomux Main reads
  // every summary line that starts with ⚠. The two kinds are told apart by
  // their shape with the numbers masked, not by their words.
  const shape = (line: string) => line.replace(/\d+(\.\d+)?/g, "N");
  const warnings = (lines: string[]) => lines.filter((l) => l.startsWith("⚠"));

  it("prints the time and the budget, a near line from the warn share, and an over line past the budget", () => {
    for (const workers of [MAX_WORKERS, MAX_WORKERS / 2])
      for (const status of ["passed", "failed"] as const) {
        const budget = budgetAt(workers);
        const at = (share: number) =>
          bunTestBudgetLines(stage(budget * share, status), workers);
        const ctx = { workers, status };
        // Under the share: the time line only, with the budget in it.
        for (const share of [0.5, HEAP_WARN_RATIO - 0.01]) {
          const lines = at(share);
          expect({ ...ctx, share, lines }).toEqual({
            ...ctx,
            share,
            lines: [expect.stringContaining(String(Math.round(budget)))],
          });
          expect(warnings(lines)).toEqual([]);
        }
        // From the share up to the budget itself: one near line, the same
        // shape at every share, naming the rounded time and the budget.
        const near = [HEAP_WARN_RATIO, 0.99, 1].map((share) => {
          const lines = at(share);
          expect({ ...ctx, share, n: lines.length }).toEqual({
            ...ctx,
            share,
            n: 2,
          });
          const warned = warnings(lines);
          expect({ ...ctx, share, n: warned.length }).toEqual({
            ...ctx,
            share,
            n: 1,
          });
          expect(warned[0]).toContain(String(Math.round(budget * share)));
          expect(warned[0]).toContain(String(Math.round(budget)));
          return warned[0];
        });
        expect(new Set(near.map(shape)).size, near.join("\n")).toBe(1);
        // The percent of the budget is in the near line.
        expect(near[0]).toContain(`${Math.floor(HEAP_WARN_RATIO * 100)}%`);
        // Past the budget: one over line, not the near line as well.
        for (const share of [1.01, 1.5]) {
          const lines = at(share);
          expect({ ...ctx, share, n: lines.length }).toEqual({
            ...ctx,
            share,
            n: 2,
          });
          const warned = warnings(lines);
          expect(warned).toHaveLength(1);
          expect(shape(warned[0])).not.toBe(shape(near[0]));
          expect(warned[0]).toContain(String(Math.round(budget)));
        }
      }
  });

  // The near share is of the budget scaled to the worker count, as the over
  // line is: a time near the full-worker budget is far under the budget of
  // half the workers.
  it("takes the warn share of the scaled budget", () => {
    const half = MAX_WORKERS / 2;
    const seconds = budgetAt(MAX_WORKERS) * 0.85;
    expect(
      warnings(bunTestBudgetLines(stage(seconds), MAX_WORKERS)),
    ).toHaveLength(1);
    expect(bunTestBudgetLines(stage(seconds), half)).toHaveLength(1);
    expect(warnings(bunTestBudgetLines(stage(seconds), half))).toEqual([]);
    // And the other way: near at half the workers is over at all of them.
    const nearHalf = bunTestBudgetLines(stage(budgetAt(half) * 0.85), half);
    const overAll = bunTestBudgetLines(
      stage(budgetAt(half) * 0.85),
      MAX_WORKERS,
    );
    expect(warnings(nearHalf)).toHaveLength(1);
    expect(warnings(overAll)).toHaveLength(1);
    expect(shape(warnings(nearHalf)[0])).not.toBe(shape(warnings(overAll)[0]));
  });

  it("scales the budget with the worker count", () => {
    const half = MAX_WORKERS / 2;
    // Over at MAX_WORKERS, under at half of them.
    const seconds = budgetAt(MAX_WORKERS) * 1.5;
    expect(bunTestBudgetLines(stage(seconds), MAX_WORKERS)).toHaveLength(2);
    const halfLines = bunTestBudgetLines(stage(seconds), half);
    expect(halfLines).toHaveLength(1);
    expect(halfLines[0]).toContain(String(Math.round(budgetAt(half))));
    expect(bunTestBudgetLines(stage(budgetAt(half) * 1.1), half)).toHaveLength(
      2,
    );
  });

  it("counts the waiting places beside the workers, and keeps the budget of the workers", () => {
    const numbers = (places?: number) =>
      bunTestBudgetLines(stage(100), MAX_WORKERS, places)[0].match(
        /\d+(\.\d+)?/g,
      )!;
    expect(numbers(0)).toEqual(numbers());
    // The same numbers and one more, the places.
    const more = numbers(2);
    for (const number of numbers(0)) more.splice(more.indexOf(number), 1);
    expect(more).toEqual(["2"]);
  });

  // Isomux Main reads the summary, not the log of a green stage.
  it("lifts the warning about a waiting file that uses CPU, and no other ⚠ line of the log", () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-ci-waiting-"));
    roots.push(root);
    const counts = { pass: 1, skip: 0, todo: 0, fail: 0, tests: 1, files: 1 };
    const warned = waitingCpuLines([
      {
        files: [Object.keys(WAITING_FILES)[0]],
        exitCode: 0,
        seconds: 10,
        cpuSeconds: 9,
        counts,
      },
    ]);
    expect(warned).toHaveLength(1);
    const log = join(root, "bun-test.log");
    writeFileSync(log, `(pass) t\n⚠ a test printed this\n${warned[0]}\n`);
    const lines: string[] = [];
    const log0 = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      printSummary([{ ...stage(1), log }], 1, () => "/nonexistent/heap.json");
    } finally {
      console.log = log0;
    }
    const printed = lines.join("\n").split("\n");
    expect(printed.filter((line) => line.startsWith("⚠"))).toEqual(warned);
  });

  it("prints nothing for a skipped stage", () => {
    expect(bunTestBudgetLines(stage(0, "skipped"), MAX_WORKERS)).toHaveLength(
      0,
    );
  });

  it("is in the summary, at this box's worker count, without a change to the verdict", () => {
    const seconds = budgetAt(workerCount()) * 1.1;
    const result = stage(seconds, "passed");
    const lines: string[] = [];
    const log0 = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      printSummary([result], seconds, () => "/nonexistent/no-heap.json");
    } finally {
      console.log = log0;
    }
    const printed = lines.join("\n").split("\n");
    const want = bunTestBudgetLines(result, workerCount(), waitingPlaces());
    expect(want).toHaveLength(2);
    for (const line of want) expect(printed).toContain(line);
    expect(ciVerdict([result]).failed).toHaveLength(0);
  });
});
