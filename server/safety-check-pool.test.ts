// The safety check runs off the office thread (task 06b6d6e3): a slow check
// must not stall the server, nor another agent's check, and a worker that
// fails or dies refuses only the call it was checking. The fake worker
// entries speak the pool's protocol: a message {id, action, context}, an
// answer {id, ok: true, decision} or {id, ok: false}.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  spyOn,
} from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import * as os from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import { STATE_ROOT } from "./config.ts";
import {
  createSafetyCheckPool,
  type SafetyCheckPool,
} from "./safety-check-pool.ts";
import {
  evaluateProposedAction,
  type PolicyContext,
  type PolicyDecision,
  type ProposedAction,
} from "./safety-policy.ts";
import {
  captureConsole,
  linesOf,
  restoreConsole,
} from "./test-support/console-lines.ts";

const dir = mkdtempSync(join(os.tmpdir(), "safety-check-pool-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The command says what the fake does: "fast:T" answers at once,
// "block:MS:T" keeps its thread busy MS ms first, "die" throws outside the
// handler (the worker's 'error'), "exit" ends the worker, "throw" answers
// that the check threw, "hang" keeps its thread busy and gives no answer: it
// writes a count to the beat file, and ends itself after a minute. An answer is
// a deny whose reason is the tag and the worker's thread id.
const beat = join(dir, "beat");
const fakeEntry = join(dir, "fake-entry.ts");
writeFileSync(
  fakeEntry,
  `import { writeFileSync } from "fs";
import { parentPort, threadId } from "node:worker_threads";
parentPort!.on("message", ({ id, action }) => {
  const [what, a, b] = String(action.command).split(":");
  if (what === "die") return void setTimeout(() => { throw new Error("fake death"); });
  if (what === "exit") process.exit(1);
  if (what === "throw") return void parentPort!.postMessage({ id, ok: false });
  if (what === "hang") {
    const end = Date.now() + 60_000;
    for (let n = 1; Date.now() < end; n++) writeFileSync(${JSON.stringify(beat)}, String(n));
    return;
  }
  if (what === "block") { const end = Date.now() + Number(a); while (Date.now() < end); }
  const tag = what === "block" ? b : a;
  parentPort!.postMessage({ id, ok: true, decision: { decision: "deny", reason: tag + "@" + threadId } });
});
`,
);
// An entry that fails at load, and counts each load.
const loads = join(dir, "loads");
const brokenEntry = join(dir, "broken-entry.ts");
writeFileSync(
  brokenEntry,
  `import { appendFileSync } from "fs";
appendFileSync(${JSON.stringify(loads)}, "x");
throw new Error("fake load failure");
`,
);

const shell = (command: string): ProposedAction => ({ kind: "shell", command });
const at: PolicyContext = { cwd: "/tmp/probe" };
// The tag of a fake answer, and the thread that gave it.
const answer = (decision: PolicyDecision) => {
  if (decision.decision !== "deny") throw new Error("not a fake answer");
  const [tag, thread] = decision.reason.split("@");
  return { tag, thread };
};

let pools: SafetyCheckPool[] = [];
const pool = (options: Parameters<typeof createSafetyCheckPool>[0]) => {
  const made = createSafetyCheckPool(options);
  pools.push(made);
  return made;
};
afterEach(async () => {
  await Promise.all(pools.map((p) => p.close()));
  pools = [];
});

describe("the safety check pool", () => {
  it("answers as the policy does", async () => {
    const checks: [ProposedAction, PolicyContext][] = [
      [shell("ls -la"), at],
      [shell("rm -rf ~"), at],
      [shell(`cp a ${join(STATE_ROOT, "x")}`), at],
      [shell("git reset --hard"), at],
      [shell("cat .env"), at],
      [
        {
          kind: "read-files",
          toolName: "Read",
          input: { file_path: "/tmp/probe/.env" },
        },
        at,
      ],
      [
        {
          kind: "write-files",
          toolName: "Write",
          input: { file_path: join(STATE_ROOT, "agents.json") },
        },
        at,
      ],
      [
        {
          kind: "patch-files",
          toolName: "apply_patch",
          patch: "*** Begin Patch\n*** Add File: notes.md\n+x\n*** End Patch",
        },
        at,
      ],
      [
        {
          kind: "read-files",
          toolName: "Read",
          input: { file_path: "/etc/hostname" },
        },
        {
          cwd: "/tmp/probe",
          confine: { access: "folder", folder: "/tmp/probe" },
        },
      ],
    ];
    const checker = pool({});
    const through = await Promise.all(
      checks.map(([action, context]) => checker.check(action, context)),
    );
    const inline = checks.map(([action, context]) =>
      evaluateProposedAction(action, context),
    );
    // The condition: the set holds allows and denies.
    expect(new Set(inline.map((d) => d.decision))).toEqual(
      new Set(["allow", "deny"]),
    );
    expect(through).toEqual(inline);
  });

  it("keeps the office thread free while a check runs", async () => {
    const checker = pool({ workerUrl: pathToFileURL(fakeEntry), size: 1 });
    const started = performance.now();
    const check = checker.check(shell("block:500:slow"), at).then(() => {
      return performance.now() - started;
    });
    const timer = await new Promise<number>((resolve) => {
      const set = performance.now();
      setTimeout(() => resolve(performance.now() - set), 20);
    });
    const checkTook = await check;
    // The condition: the check held its thread for the whole block.
    expect(checkTook).toBeGreaterThanOrEqual(450);
    expect(timer).toBeLessThan(250);
  });

  it("answers a second check while a slow one runs, also on a box of two cores", async () => {
    const cores = spyOn(os, "availableParallelism").mockReturnValue(2);
    try {
      const checker = pool({ workerUrl: pathToFileURL(fakeEntry) });
      const order: string[] = [];
      const slow = checker
        .check(shell("block:600:slow"), at)
        .then((d) => order.push(answer(d).tag));
      const fast = checker
        .check(shell("fast:fast"), at)
        .then((d) => order.push(answer(d).tag));
      await Promise.all([slow, fast]);
      expect(order).toEqual(["fast", "slow"]);
    } finally {
      cores.mockRestore();
    }
  });

  for (const death of ["die", "exit"]) {
    it(`refuses only the call a worker held when it ends (${death}), and answers the rest on a new worker`, async () => {
      const checker = pool({ workerUrl: pathToFileURL(fakeEntry), size: 1 });
      const first = answer(await checker.check(shell("fast:first"), at));
      const held = checker.check(shell(death), at);
      // Queued behind the held call: one worker, busy.
      const queued = checker.check(shell("fast:queued"), at);
      expect(
        await held.then(
          () => "answered",
          () => "rejected",
        ),
      ).toBe("rejected");
      const next = answer(await queued);
      expect(next.tag).toBe("queued");
      expect(next.thread).not.toBe(first.thread);
    });
  }

  it("refuses each call when the worker does not load, and starts no more workers than calls", async () => {
    const checker = pool({ workerUrl: pathToFileURL(brokenEntry), size: 2 });
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++)
      outcomes.push(
        await checker.check(shell("ls"), at).then(
          () => "answered",
          () => "rejected",
        ),
      );
    expect(outcomes).toEqual(["rejected", "rejected", "rejected"]);
    const afterCalls = readFileSync(loads, "utf8").length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const later = readFileSync(loads, "utf8").length;
    // The condition: the entry was loaded, so a start was tried.
    expect(afterCalls).toBeGreaterThan(0);
    expect({ afterCalls: afterCalls <= 3, later }).toEqual({
      afterCalls: true,
      later: afterCalls,
    });
  });
});

// On a driven clock: the workers run in real time, and only the test moves
// the pool's timers. 8 s is longer than any real check and inside the limit;
// two of them are past it.
describe("the time limit of a check", () => {
  const INSIDE_MS = 8_000;
  const outcome = (check: Promise<PolicyDecision>) =>
    check.then(
      () => "answered",
      () => "rejected",
    );
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    restoreConsole();
  });

  it("refuses the call that ran out of time, ends its thread, and answers the rest on a new worker", async () => {
    const checker = pool({ workerUrl: pathToFileURL(fakeEntry), size: 1 });
    const first = answer(await checker.check(shell("fast:first"), at));
    const held = checker.check(shell("hang"), at);
    const heldOutcome = outcome(held);
    const queued = checker.check(shell("fast:queued"), at);
    void outcome(queued);
    // The condition: the thread is in the middle of the check.
    for (let i = 0; i < 400 && !existsSync(beat); i++) Bun.sleepSync(5);
    expect(existsSync(beat)).toBe(true);

    jest.advanceTimersByTime(INSIDE_MS);
    expect(Bun.peek.status(held)).toBe("pending");
    jest.advanceTimersByTime(INSIDE_MS);
    expect(Bun.peek.status(held)).toBe("rejected");
    expect(await heldOutcome).toBe("rejected");
    const next = answer(await queued);
    expect(next.tag).toBe("queued");
    expect(next.thread).not.toBe(first.thread);

    // The thread stops: two reads of its count are the same.
    let stopped = false;
    for (let i = 0; i < 20 && !stopped; i++) {
      const before = readFileSync(beat, "utf8");
      Bun.sleepSync(100);
      stopped = before !== "" && readFileSync(beat, "utf8") === before;
    }
    expect(stopped).toBe(true);
  });

  it("does not count the time a call waits for a worker", async () => {
    const checker = pool({ workerUrl: pathToFileURL(fakeEntry), size: 1 });
    const held = checker.check(shell("fast:held"), at);
    const queued = checker.check(shell("fast:queued"), at);
    const queuedOutcome = outcome(queued);
    jest.advanceTimersByTime(INSIDE_MS);
    await held;
    // The worker got the queued call when it answered the first one.
    jest.advanceTimersByTime(INSIDE_MS);
    expect(await queuedOutcome).toBe("answered");
  });

  const settledCalls: [string, ProposedAction, string][] = [
    ["is answered", shell("fast:x"), "answered"],
    ["throws", shell("throw"), "rejected"],
    [
      "cannot be sent",
      { kind: "read-files", toolName: "Read", input: { no: () => {} } },
      "rejected",
    ],
  ];
  for (const [what, action, settled] of settledCalls) {
    it(`ends with a call that ${what}: the next call keeps the worker and its own time`, async () => {
      const checker = pool({ workerUrl: pathToFileURL(fakeEntry), size: 1 });
      const first = answer(await checker.check(shell("fast:first"), at));
      expect(await outcome(checker.check(action, at))).toBe(settled);
      jest.advanceTimersByTime(INSIDE_MS);
      const next = checker.check(shell("fast:next"), at);
      const nextOutcome = outcome(next);
      jest.advanceTimersByTime(INSIDE_MS);
      expect(await nextOutcome).toBe("answered");
      expect(answer(await next).thread).toBe(first.thread);
    });
  }

  it("logs one line for each call that ran out of time, with no text of the call", async () => {
    const checker = pool({ workerUrl: pathToFileURL(fakeEntry), size: 1 });
    const lines = captureConsole();
    const ours = () => linesOf(lines, "[safety-check]").length;
    // A worker that died, with its line if it is the first in this process:
    // its call did not run out of time.
    expect(await outcome(checker.check(shell("die"), at))).toBe("rejected");
    const before = ours();
    jest.advanceTimersByTime(2 * INSIDE_MS);
    expect(ours() - before).toBe(0);
    for (const count of [1, 2]) {
      const held = checker.check(shell("hang:hunter2"), at);
      const heldOutcome = outcome(held);
      jest.advanceTimersByTime(2 * INSIDE_MS);
      expect(Bun.peek.status(held)).toBe("rejected");
      expect(await heldOutcome).toBe("rejected");
      expect(ours() - before).toBe(count);
    }
    // A pool that closes ends the time of the call it held.
    const held = outcome(checker.check(shell("hang:hunter2"), at));
    await checker.close();
    expect(await held).toBe("rejected");
    jest.advanceTimersByTime(2 * INSIDE_MS);
    expect(ours() - before).toBe(2);
    expect(lines.filter((line) => line.includes("hunter2")).length).toBe(0);
  });
});
