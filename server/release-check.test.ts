// server/release-check.ts: the gate in front of every release check (task
// 24605cc1). GitHub allows an address 60 anonymous calls an hour, and the
// hourly check needs its share, so what the button may spend is the contract
// here. A fake run, fetch and clock; zero network.

import { describe, expect, it } from "bun:test";
import { ReleaseChecks, type ReleaseFetch } from "./release-check.ts";

const T0 = 1_800_000_000_000;
// Past the time in which a finished check answers for a new one.
const NEXT = 61_000;

interface Step {
  // GitHub calls this check makes; each takes `callMs` on the clock.
  calls?: number;
  callMs?: number;
  // What the check ends with: a status, null (did not finish), or a throw.
  ends?: "status" | "null" | "reject" | "throw";
  hold?: Promise<void>;
  respond?: () => Response;
}

function bed(first: Step = {}) {
  let step: Step = first;
  const b = {
    clock: T0,
    runs: 0,
    calls: 0,
    published: [] as { next: string; at: number }[],
    publishThrows: false,
    set: (s: Step) => void (step = s),
    after: (ms: number) => void (b.clock += ms),
    checks: null as unknown as ReleaseChecks<string>,
  };
  const body = async (s: Step, n: number, fetchImpl: ReleaseFetch) => {
    if (s.hold) await s.hold;
    for (let i = 0; i < (s.calls ?? 2); i++) {
      const res = await fetchImpl("https://api.github.com/x");
      if (!res.ok) return null;
    }
    if (s.ends === "reject") throw new Error("run rejected");
    return s.ends === "null" ? null : `status ${n}`;
  };
  b.checks = new ReleaseChecks<string>(
    (fetchImpl) => {
      b.runs++;
      if (step.ends === "throw") throw new Error("run threw");
      return body(step, b.runs, fetchImpl);
    },
    (next, at) => {
      if (b.publishThrows) throw new Error("publish threw");
      b.published.push({ next, at });
    },
    {
      now: () => b.clock,
      fetchImpl: async () => {
        b.calls++;
        b.clock += step.callMs ?? 0;
        return step.respond?.() ?? new Response("{}");
      },
    },
  );
  return b;
}

const failed = { ok: false, code: "check_failed" } as const;

// The refusal, with its retryAt proven: a check is refused one ms before that
// time and runs at it.
async function expectRefusedUntilRetryAt(b: ReturnType<typeof bed>) {
  const before = b.calls;
  const refused = await b.checks.manual();
  if (refused.ok || refused.code !== "check_limit")
    throw new Error(`not refused: ${JSON.stringify(refused)}`);
  expect(refused.retryAt).toBeGreaterThan(b.clock);
  b.clock = refused.retryAt - 1;
  expect(await b.checks.manual()).toEqual(refused);
  expect(b.calls).toBe(before);
  b.clock = refused.retryAt;
  expect((await b.checks.manual()).ok).toBe(true);
  expect(b.calls).toBeGreaterThan(before);
}

describe("one check", () => {
  for (const kind of ["manual", "scheduled"] as const) {
    it(`${kind}: publishes the new status once, with the time the check ended`, async () => {
      const b = bed({ calls: 2, callMs: 700 });
      expect(await b.checks[kind]()).toEqual({
        ok: true,
        checkedAt: T0 + 1400,
      });
      expect(b.published).toEqual([{ next: "status 1", at: T0 + 1400 }]);
    });
  }

  for (const [a, c] of [
    ["scheduled", "manual"],
    ["manual", "scheduled"],
    ["manual", "manual"],
  ] as const) {
    it(`a ${c} check during a ${a} one joins it and gets its result`, async () => {
      const gate = Promise.withResolvers<void>();
      const b = bed({ hold: gate.promise });
      const both = [b.checks[a](), b.checks[c]()];
      gate.resolve();
      expect(await Promise.all(both)).toEqual([
        { ok: true, checkedAt: T0 },
        { ok: true, checkedAt: T0 },
      ]);
      expect({ runs: b.runs, published: b.published.length }).toEqual({
        runs: 1,
        published: 1,
      });
    });
  }

  it("a check that did not finish publishes nothing, and the next manual check runs at once", async () => {
    const b = bed({ ends: "null" });
    expect(await b.checks.manual()).toEqual(failed);
    expect(b.published).toEqual([]);
    b.set({});
    expect(await b.checks.manual()).toEqual({ ok: true, checkedAt: T0 });
    expect(b.runs).toBe(2);
  });

  for (const kind of ["manual", "scheduled"] as const) {
    it(`${kind}: a throw in the run or in the publish is a failed check, and later checks still run`, async () => {
      const b = bed({ ends: "throw" });
      expect(await b.checks[kind]()).toEqual(failed);
      b.set({ ends: "reject" });
      expect(await b.checks[kind]()).toEqual(failed);
      b.set({});
      b.publishThrows = true;
      expect(await b.checks[kind]()).toEqual(failed);
      b.publishThrows = false;
      expect((await b.checks[kind]()).ok).toBe(true);
      expect(b.runs).toBe(4);
    });
  }
});

describe("a check that finished less than a minute ago", () => {
  for (const kind of ["manual", "scheduled"] as const) {
    it(`answers a manual check after a ${kind} one with no GitHub call`, async () => {
      const b = bed();
      await b.checks[kind]();
      b.after(59_000);
      expect(await b.checks.manual()).toEqual({ ok: true, checkedAt: T0 });
      expect({ runs: b.runs, published: b.published.length }).toEqual({
        runs: 1,
        published: 1,
      });
      b.after(2_000);
      expect(await b.checks.manual()).toEqual({
        ok: true,
        checkedAt: T0 + 61_000,
      });
      expect(b.runs).toBe(2);
    });
  }

  it("does not stop the scheduled check", async () => {
    const b = bed();
    await b.checks.manual();
    await b.checks.scheduled();
    expect(b.runs).toBe(2);
  });
});

describe("the calls that manual checks may spend in an hour", () => {
  it("stop at 30, and the scheduled check still runs and adds nothing to them", async () => {
    // Each call at its own time: retryAt waits for as many as it needs.
    const b = bed({ calls: 2, callMs: 10 });
    // The hourly check's own calls are not the button's.
    for (let i = 0; i < 20; i++) await b.checks.scheduled();
    b.after(NEXT);
    const start = b.calls;
    for (let i = 0; i < 15; i++) {
      expect((await b.checks.manual()).ok).toBe(true);
      b.after(NEXT);
    }
    expect(b.calls - start).toBe(30);
    const refused = await b.checks.manual();
    expect(refused).toMatchObject({ ok: false, code: "check_limit" });
    expect((await b.checks.scheduled()).ok).toBe(true);
    b.after(NEXT);
    expect(await b.checks.manual()).toEqual(refused);
    await expectRefusedUntilRetryAt(b);
  });

  it("count what the next check costs, so an expensive one does not start near the limit", async () => {
    const b = bed({ calls: 23 });
    await b.checks.scheduled();
    b.after(NEXT);
    expect((await b.checks.manual()).ok).toBe(true);
    b.after(NEXT);
    // 23 spent + 23 for the next one.
    await expectRefusedUntilRetryAt(b);
  });

  it("include failed checks, and assume the highest cost while no check has finished", async () => {
    const b = bed({ calls: 1, ends: "null" });
    let ran = 0;
    let last = await b.checks.manual();
    while (last.ok === false && last.code === "check_failed" && ran < 40) {
      ran++;
      b.after(1_000);
      last = await b.checks.manual();
    }
    expect(last).toMatchObject({ ok: false, code: "check_limit" });
    // 7 + 23 = 30 still starts, 8 + 23 does not.
    expect({ ran, calls: b.calls }).toEqual({ ran: 8, calls: 8 });
    b.set({ calls: 1 });
    await expectRefusedUntilRetryAt(b);
  });

  it("belong to the check that started: a manual one that joins the scheduled one spends nothing, the other order spends", async () => {
    for (const [first, second, thenRuns] of [
      ["scheduled", "manual", true],
      ["manual", "scheduled", false],
    ] as const) {
      const b = bed({ calls: 20 });
      await Promise.all([b.checks[first](), b.checks[second]()]);
      expect(b.runs).toBe(1);
      b.after(NEXT);
      expect({ first, ok: (await b.checks.manual()).ok }).toEqual({
        first,
        ok: thenRuns,
      });
    }
  });
});

describe("GitHub refuses the call", () => {
  const RESET_S = T0 / 1000 + 1234;
  const answer = (status: number, headers: Record<string, string>) => () =>
    new Response("{}", { status, headers });
  const limited = {
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(RESET_S),
  };

  // The limit is per address, so other programs on the machine can use it up.
  it.each([403, 429])(
    "%i with no calls left: check_limit until GitHub's reset time, and nothing published",
    async (status) => {
      const b = bed({ respond: answer(status, limited) });
      expect(await b.checks.manual()).toEqual({
        ok: false,
        code: "check_limit",
        retryAt: RESET_S * 1000,
      });
      expect(b.published).toEqual([]);
      // The next failure is judged by its own answer.
      b.set({ respond: answer(500, {}) });
      expect(await b.checks.manual()).toEqual(failed);
    },
  );

  it.each([
    ["calls left", 403, { ...limited, "x-ratelimit-remaining": "5" }],
    ["no reset time", 403, { "x-ratelimit-remaining": "0" }],
    [
      "a reset time that is no number",
      403,
      { ...limited, "x-ratelimit-reset": "soon" },
    ],
    ["another error", 500, limited],
  ] as [string, number, Record<string, string>][])(
    "%s: a failed check",
    async (_name, status, headers) => {
      const b = bed({ respond: answer(status, headers) });
      expect(await b.checks.manual()).toEqual(failed);
      expect(b.calls).toBe(1);
    },
  );
});
