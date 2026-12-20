// The safety check runs off the office thread (task 06b6d6e3): a slow check
// must not stall the server, nor another agent's check, and a worker that
// fails or dies refuses only the call it was checking. The fake worker
// entries speak the pool's protocol: a message {id, action, context}, an
// answer {id, ok: true, decision} or {id, ok: false}.

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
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

const dir = mkdtempSync(join(os.tmpdir(), "safety-check-pool-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The command says what the fake does: "fast:T" answers at once,
// "block:MS:T" keeps its thread busy MS ms first, "die" throws outside the
// handler (the worker's 'error'), "exit" ends the worker. An answer is a
// deny whose reason is the tag and the worker's thread id.
const fakeEntry = join(dir, "fake-entry.ts");
writeFileSync(
  fakeEntry,
  `import { parentPort, threadId } from "node:worker_threads";
parentPort!.on("message", ({ id, action }) => {
  const [what, a, b] = String(action.command).split(":");
  if (what === "die") return void setTimeout(() => { throw new Error("fake death"); });
  if (what === "exit") process.exit(1);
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
