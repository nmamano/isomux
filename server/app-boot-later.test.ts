// The app work that a boot left (app-boot-later.ts, task 5b6c710b): when the
// question and the pass run. The passes themselves run in
// test-support/app-boot-limit.test.ts.
import { describe, expect, it } from "bun:test";
import { startLaterAppPass, type LaterAppPassDeps } from "./app-boot-later.ts";

const TIMING = { firstMs: 5_000, askMs: 10_000, stuckMs: [30_000, 60_000] };

type Pass = ReturnType<LaterAppPassDeps["pass"]>;

// Hands out scripted answers and passes, and writes down what happened at what
// time. One timer at most waits at a time.
function rig(script: { answers: (boolean | Error)[]; passes: Pass[] }) {
  const log: string[] = [];
  let clock = 0;
  let timer: { at: number; run: () => void } | null = null;
  const note = (what: string) => void log.push(`${clock / 1000} ${what}`);
  const cancel = startLaterAppPass(
    {
      answers() {
        note("ask");
        const answer = script.answers.shift() ?? true;
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      },
      open: () => note("open"),
      pass() {
        note("pass");
        const result = script.passes.shift();
        if (!result) throw new Error("one pass too many");
        return result;
      },
      after(ms, run) {
        expect(timer).toBeNull();
        const mine = (timer = { at: clock + ms, run });
        return () => {
          if (timer === mine) timer = null;
        };
      },
      log: () => {},
    },
    TIMING,
  );
  return {
    log,
    cancel,
    waits: () => timer !== null,
    async run(steps = 20) {
      for (let i = 0; i < steps && timer; i++) {
        const next: { at: number; run: () => void } = timer;
        timer = null;
        clock = next.at;
        next.run();
        await Bun.sleep(0);
      }
    },
  };
}
const done: Pass = { cut: false, progress: true };
const got: Pass = { cut: true, progress: true };
const stuck: Pass = { cut: true, progress: false };

describe("the later pass", () => {
  // MUTANTS: a pass at once (dies: it holds the first /readyz); a pass with no
  // answer; calls opened with no answer; a pass after the last one.
  it("waits for the updater's question first, then for systemd, and ends when nothing is left", async () => {
    const o = rig({
      answers: [false, new Error("spawn"), true],
      passes: [done],
    });
    expect(o.log).toEqual([]);
    await o.run();
    expect(o.log).toEqual(["5 ask", "15 ask", "25 ask", "25 open", "25 pass"]);
    expect(o.waits()).toBe(false);
  });

  // A pass can hold the office for its whole limit.
  // MUTANTS: the same short wait after a pass that did nothing; the waits do
  // not start again after progress.
  it("goes on soon while it gets on, and waits longer each time it does not", async () => {
    const o = rig({
      answers: [],
      passes: [got, stuck, stuck, stuck, got, stuck, done],
    });
    await o.run();
    expect(
      o.log.filter((line) => line.endsWith("pass")).map((l) => parseInt(l)),
    ).toEqual([5, 15, 45, 105, 165, 175, 205]);
    expect(o.waits()).toBe(false);
  });

  // MUTANT: an answer that comes after the end still runs a pass.
  it("runs nothing after its end, also when an answer was on its way", async () => {
    const waiting = rig({ answers: [], passes: [] });
    waiting.cancel();
    await waiting.run();
    expect([waiting.log, waiting.waits()]).toEqual([[], false]);

    const asked = rig({ answers: [true], passes: [] });
    const running = asked.run(1);
    asked.cancel();
    await running;
    await Bun.sleep(5);
    expect([asked.log, asked.waits()]).toEqual([["5 ask"], false]);
  });

  // MUTANT: the throw ends the process or the series.
  it("goes on after a pass that throws", async () => {
    const o = rig({ answers: [], passes: [] });
    await o.run(3);
    expect(o.log.filter((line) => line.endsWith("pass")).length).toBe(3);
    o.cancel();
  });
});
