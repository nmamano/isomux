// The boot timing lines (task 80702200): a boot step that takes
// BOOT_STEP_LOG_MS or longer logs one "[boot]" line with its name and time;
// a shorter one logs nothing; a step's value or error goes on unchanged, and
// a promise is timed until it settles. The clock is a variable the step
// moves, so no case depends on real time.
import { describe, expect, it } from "bun:test";
import { BOOT_STEP_LOG_MS, bootListening, bootStep } from "./boot-timing.ts";

function clock() {
  const lines: string[] = [];
  const state = { t: 1000 };
  return {
    state,
    lines,
    options: { log: (line: string) => lines.push(line), now: () => state.t },
  };
}

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("bootStep", () => {
  it("logs nothing for a step shorter than the threshold, and returns its value", () => {
    const c = clock();
    const value = bootStep(
      "short step",
      () => {
        c.state.t += BOOT_STEP_LOG_MS - 1;
        return 42;
      },
      c.options,
    );
    expect(value).toBe(42);
    expect(c.lines).toEqual([]);
  });

  it("logs one line with the step's name and time from the threshold on", () => {
    const c = clock();
    const value = bootStep(
      "createManagers",
      () => {
        c.state.t += BOOT_STEP_LOG_MS;
        return "ok";
      },
      c.options,
    );
    expect(value).toBe("ok");
    expect(c.lines.length).toBe(1);
    expect(c.lines[0].startsWith("[boot]")).toBe(true);
    expect(c.lines[0]).toContain("createManagers");
    expect(c.lines[0]).toContain(String(BOOT_STEP_LOG_MS));
  });

  it("passes a thrown error on, and still logs a long step", () => {
    const c = clock();
    const boom = new Error("boom");
    expect(() =>
      bootStep(
        "failing step",
        () => {
          c.state.t += 1000;
          throw boom;
        },
        c.options,
      ),
    ).toThrow(boom);
    expect(c.lines.length).toBe(1);
    expect(c.lines[0]).toContain("failing step");
  });

  // MUTANT: a promise timed when the call returns, not when it settles.
  it("times a promise until it settles, and gives its value on", async () => {
    const c = clock();
    const d = deferred<string>();
    const out = bootStep("async step", () => d.promise, c.options);
    expect(out).toBeInstanceOf(Promise);
    // The call returned at once: nothing is logged yet.
    expect(c.lines).toEqual([]);
    c.state.t += 2000;
    d.resolve("done");
    expect(await out).toBe("done");
    expect(c.lines.length).toBe(1);
    expect(c.lines[0]).toContain("async step");
    expect(c.lines[0]).toContain("2000");
  });

  it("passes a rejection on unchanged, and still logs a long step", async () => {
    const c = clock();
    const d = deferred<string>();
    const boom = new Error("async boom");
    const out = bootStep("async failing step", () => d.promise, c.options);
    c.state.t += 600;
    d.reject(boom);
    let caught: unknown = null;
    try {
      await out;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(boom);
    expect(c.lines.length).toBe(1);
    expect(c.lines[0]).toContain("async failing step");
  });

  it("logs nothing for a short async step", async () => {
    const c = clock();
    const out = bootStep(
      "quick async",
      async () => {
        c.state.t += 10;
        return 1;
      },
      c.options,
    );
    expect(await out).toBe(1);
    expect(c.lines).toEqual([]);
  });
});

describe("bootListening", () => {
  it("logs one line with the seconds since the process started", () => {
    const lines: string[] = [];
    bootListening({ log: (line) => lines.push(line), now: () => 12_345 });
    expect(lines.length).toBe(1);
    expect(lines[0].startsWith("[boot]")).toBe(true);
    expect(lines[0]).toMatch(/\b12(\.\d+)?\b/);
  });
});
