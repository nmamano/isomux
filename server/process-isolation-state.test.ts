// The office's process isolation state (server/process-isolation-state.ts):
// the status before and after the probe, the one form per session start, and
// the re-probe after a failed bwrap setup. The probe result is set, or the
// probe runs on an injected run: never on this host's bwrap.
//
// The module state is process-wide and bun runs every test file in one
// process: afterEach puts it back to "no probe result", which reads as off, so
// no other file's spawns are wrapped.
import { afterEach, describe, expect, it } from "bun:test";
import type { RunOptions, RunResult } from "./agent-host.ts";
import type { ProcessIsolationProbeDeps } from "./process-isolation.ts";
import {
  processIsolationNow,
  PROCESS_ISOLATION_PROBE_TIMING,
  reportIsolationSetupFailure,
  runProcessIsolationProbe,
  sessionIsolationForm,
  setProcessIsolationProbe,
  setProcessIsolationProbeDeps,
  setProcessIsolationProbeTiming,
  setProcessIsolationSwitch,
} from "./process-isolation-state.ts";

afterEach(() => {
  setProcessIsolationProbeTiming(PROCESS_ISOLATION_PROBE_TIMING);
  setProcessIsolationProbe(null);
  setProcessIsolationSwitch(() => true);
});

// A Linux host whose bwrap is refused. Counts the runs, and holds each one
// until release() so that failures can arrive while a probe is in flight.
function deniedHost() {
  let runs = 0;
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const deps: ProcessIsolationProbeDeps = {
    platform: "linux",
    env: {},
    async run(_argv: string[], _options?: RunOptions): Promise<RunResult> {
      runs++;
      await gate;
      return {
        exitCode: 1,
        stdout: "",
        stderr: "bwrap: No permissions to create a new namespace\n",
      };
    },
  };
  return {
    deps,
    runs: () => runs,
    release() {
      open();
    },
  };
}

describe("process isolation status", () => {
  it("is off until the probe has a result", () => {
    setProcessIsolationProbe(null);
    expect(processIsolationNow().state).toBe("off");
  });

  it("stores the result of a probe run", async () => {
    setProcessIsolationProbeDeps(() => ({
      platform: "darwin",
      env: {},
      run: () => Promise.reject(new Error("the probe ran a command")),
    }));
    expect(await runProcessIsolationProbe()).toEqual({
      state: "off",
      reason: "needs_linux",
    });
    expect(processIsolationNow()).toEqual({
      state: "off",
      reason: "needs_linux",
    });
  });

  it("reads the owner's switch at each call", () => {
    setProcessIsolationProbe({ available: true });
    let on = true;
    setProcessIsolationSwitch(() => on);
    expect(processIsolationNow()).toEqual({ state: "on" });
    on = false;
    expect(processIsolationNow()).toEqual({
      state: "off",
      reason: "turned_off",
    });
  });
});

describe("the form of a session start", () => {
  const cases = [
    [{ agentType: "claude" }, "session"],
    [{ agentType: "codex", codexSandbox: "danger-full-access" }, "session"],
    [{ agentType: "codex", codexSandbox: "workspace-write" }, null],
    [{ agentType: "codex", codexSandbox: "read-only" }, null],
    // Below standard a Codex thread is read-only whatever its stored mode.
    [
      {
        agentType: "codex",
        codexSandbox: "danger-full-access",
        access: "office",
      },
      null,
    ],
    [{ agentType: "opencode" }, "shared_server"],
  ] as const;

  it("follows the engine and the Codex sandbox when isolation is on", () => {
    setProcessIsolationProbe({ available: true });
    for (const [input, form] of cases)
      expect([input, sessionIsolationForm(input)]).toEqual([input, form]);
  });

  it("is null for every engine when the switch is off or the host cannot", () => {
    setProcessIsolationProbe({ available: true });
    setProcessIsolationSwitch(() => false);
    for (const [input] of cases)
      expect([input, sessionIsolationForm(input)]).toEqual([input, null]);
    setProcessIsolationSwitch(() => true);
    setProcessIsolationProbe({
      available: false,
      reason: "denied",
      detail: "bwrap: denied",
    });
    for (const [input] of cases)
      expect([input, sessionIsolationForm(input)]).toEqual([input, null]);
  });
});

describe("a failed bwrap setup", () => {
  it("probes again, once for the failures in flight, and the next start follows it", async () => {
    // The cost of one probe on this host, as the baseline.
    const one = deniedHost();
    setProcessIsolationProbeDeps(() => one.deps);
    setProcessIsolationProbe({ available: true });
    const single = reportIsolationSetupFailure();
    one.release();
    await single;
    expect(one.runs()).toBeGreaterThan(0);

    const many = deniedHost();
    setProcessIsolationProbeDeps(() => many.deps);
    setProcessIsolationProbe({ available: true });
    expect(processIsolationNow()).toEqual({ state: "on" });
    const failures = [1, 2, 3].map(() => reportIsolationSetupFailure());
    many.release();
    await Promise.all(failures);
    expect(many.runs()).toBe(one.runs());
    expect(processIsolationNow()).toEqual({ state: "off", reason: "denied" });
    expect(sessionIsolationForm({ agentType: "claude" })).toBeNull();
  });
});

// Task 5b6c710b. "No isolation" is held until the next office start, so one slow
// moment at boot would leave every agent of that run without its namespace.
describe("a probe that does not end in time", () => {
  type Answer = "late" | "denied" | "works";
  // One timer at most waits at a time; next() runs it.
  function rig(...answers: Answer[]) {
    const limits: (number | undefined)[] = [];
    const waits: number[] = [];
    let timer: (() => void) | null = null;
    setProcessIsolationProbeTiming({
      limitMs: 1_000,
      retryLimitMs: 6_000,
      retryDelaysMs: [5, 60, 300],
      after(ms, run) {
        expect(timer).toBeNull();
        waits.push(ms);
        timer = run;
        return () => {
          if (timer === run) timer = null;
        };
      },
    });
    setProcessIsolationProbeDeps(() => ({
      platform: "linux",
      env: {},
      async run(_argv, options) {
        limits.push(options?.timeoutMs);
        const answer = answers.shift() ?? "late";
        await Bun.sleep(1);
        if (answer === "late")
          throw Object.assign(new Error("late"), { code: "ETIMEDOUT" });
        if (answer === "denied")
          return { exitCode: 1, stdout: "", stderr: "bwrap: no" };
        const stdout = "self=2\npids=3\nsystemctl=0\napparmor=\nprlimit=1\n";
        return { exitCode: 0, stdout, stderr: "" };
      },
    }));
    return {
      limits,
      waits,
      pending: () => timer !== null,
      async next() {
        const run = timer;
        timer = null;
        run?.();
        await Bun.sleep(20);
      },
    };
  }

  // MUTANTS: no try after a time-out; the boot's short limit for each try; the
  // series goes on after an answer.
  it("reads as off, and is tried again until the host answers", async () => {
    const o = rig("late", "late", "works");
    expect(await runProcessIsolationProbe()).toEqual({
      state: "off",
      reason: "denied",
    });
    expect(sessionIsolationForm({ agentType: "claude" })).toBeNull();
    await o.next();
    expect(processIsolationNow().state).toBe("off");
    await o.next();
    expect(processIsolationNow()).toEqual({ state: "on" });
    expect(sessionIsolationForm({ agentType: "claude" })).toBe("session");
    expect([o.waits, o.limits, o.pending()]).toEqual([
      [5, 60],
      [1_000, 6_000, 6_000],
      false,
    ]);
  });

  // A stuck probe can leave a process each time.
  // MUTANT: the series ends, or goes back to its first wait.
  it("stays at its longest wait while the host does not answer", async () => {
    const o = rig();
    await runProcessIsolationProbe();
    for (let i = 0; i < 4; i++) await o.next();
    expect(o.waits).toEqual([5, 60, 300, 300, 300]);
  });

  // MUTANT: every "off" is tried again.
  it("a refusal of the host is not tried again, at boot or in the series", async () => {
    const boot = rig("denied");
    await runProcessIsolationProbe();
    expect([boot.waits, boot.pending()]).toEqual([[], false]);

    const later = rig("late", "denied");
    await runProcessIsolationProbe();
    await later.next();
    expect([later.waits, later.pending()]).toEqual([[5], false]);
    expect(processIsolationNow()).toEqual({ state: "off", reason: "denied" });
  });

  // MUTANTS: two series (dies in after()); the setup failure probes beside a
  // try that runs (dies on the count).
  it("shares one probe and one series with a failed bwrap setup", async () => {
    const o = rig("late", "late", "works");
    await runProcessIsolationProbe();
    const both = [reportIsolationSetupFailure(), reportIsolationSetupFailure()];
    await Promise.all(both);
    expect([o.limits.length, o.pending()]).toEqual([2, true]);
    await o.next();
    expect([processIsolationNow().state, o.limits.length]).toEqual(["on", 3]);
    expect(o.pending()).toBe(false);
  });

  // MUTANT: an answer leaves the series as it is (dies: a try still waits, and
  // the next series starts at a long wait).
  it("ends the series when another probe has the answer", async () => {
    const o = rig("late", "works", "late");
    await runProcessIsolationProbe();
    expect(o.pending()).toBe(true);
    await reportIsolationSetupFailure();
    expect([processIsolationNow().state, o.pending()]).toEqual(["on", false]);
    await reportIsolationSetupFailure();
    expect(o.waits).toEqual([5, 5]);
  });

  // MUTANT: an old try writes over the state of the next test, or office.
  it("ends the tries that wait when the timing is replaced", async () => {
    const o = rig("late");
    await runProcessIsolationProbe();
    expect(o.pending()).toBe(true);
    setProcessIsolationProbeTiming(PROCESS_ISOLATION_PROBE_TIMING);
    expect(o.pending()).toBe(false);
  });
});
