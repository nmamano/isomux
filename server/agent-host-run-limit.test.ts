// run() with a time limit (RunOptions.timeoutMs, task 5b6c710b), on the local
// host and through a runner: the isolation probe of the office start uses it,
// so a program that hangs, or a runner that does not answer, must not hold it.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localAgentHost, type AgentHost } from "./agent-host.ts";
import { RunnerAgentHost } from "./agent-runner/client.ts";
import { startRunner } from "./agent-runner/runner.ts";
import {
  killMarked,
  pidsWith,
  waitFor,
} from "./test-support/process-markers.ts";

let dir: string;
let marker: string;
let silent: Server | null = null;
let runner: { stop(): void } | null = null;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "run-limit-"));
  marker = `run-limit-${crypto.randomUUID()}`;
});
afterEach(() => {
  killMarked(marker);
  runner?.stop();
  runner = null;
  silent?.close();
  silent = null;
  rmSync(dir, { recursive: true, force: true });
});

const socket = () => join(dir, "runner.sock");
const throughRunner = (): AgentHost =>
  new RunnerAgentHost(
    socket(),
    {
      uid: process.getuid!(),
      gid: process.getgid!(),
      user: "agent",
      home: dir,
      env: {},
      bundleHash: null,
    },
    process.execPath,
  );

// Two processes that ignore SIGTERM, with the pipes of the run open in both.
const HANGS = () =>
  `trap '' TERM; bash -c 'exec -a "$0" sleep 12' ${marker}-child & exec -a ${marker} sleep 12`;

async function outcome(host: AgentHost, options: { isolate?: boolean } = {}) {
  const from = performance.now();
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  const code = await host
    .run(["bash", "-c", HANGS()], { env, timeoutMs: 700, ...options })
    .then(
      () => "an answer",
      (error: NodeJS.ErrnoException) => error.code,
    );
  return { code, soon: performance.now() - from < 10_000 };
}

describe("a run with a time limit", () => {
  // MUTANTS: SIGTERM; a signal to the first process only (dies: the child
  // lives); a wait for the pipes or for "close" (dies on soon).
  for (const [where, host] of [
    ["on the local host", () => localAgentHost],
    [
      "through a runner",
      () => {
        const serverUid = process.getuid!();
        const readPeerUid = () => serverUid;
        runner = startRunner({ socketPath: socket(), serverUid, readPeerUid });
        return throughRunner();
      },
    ],
  ] as const)
    it(`${where}, ends with ETIMEDOUT and leaves no process`, async () => {
      const running = outcome(host());
      // The enabling condition: both processes ran.
      expect(await waitFor(() => pidsWith(marker).length >= 2, 5_000)).toBe(
        true,
      );
      expect(await running).toEqual({ code: "ETIMEDOUT", soon: true });
      await waitFor(() => pidsWith(marker).length === 0, 5_000);
      expect(pidsWith(marker)).toEqual([]);
    }, 20_000);

  // The probe itself: bwrap hangs before it runs anything.
  it("ends a bwrap that hangs", async () => {
    const bwrap = join(dir, "bwrap");
    writeFileSync(bwrap, `#!/bin/bash\n${HANGS()}\n`);
    chmodSync(bwrap, 0o755);
    const running = outcome(localAgentHost, { isolate: true });
    expect(await waitFor(() => pidsWith(marker).length >= 2, 5_000)).toBe(true);
    expect(await running).toEqual({ code: "ETIMEDOUT", soon: true });
    await waitFor(() => pidsWith(marker).length === 0, 5_000);
    expect(pidsWith(marker)).toEqual([]);
  }, 20_000);

  // MUTANT: the limit only asks the runner to end the child.
  it("does not wait for a runner that never answers", async () => {
    silent = createServer(() => {});
    await new Promise<void>((resolve) => silent!.listen(socket(), resolve));
    expect(await outcome(throughRunner())).toEqual({
      code: "ETIMEDOUT",
      soon: true,
    });
  }, 20_000);

  it("changes nothing for a run that ends in time", async () => {
    const said = await localAgentHost.run(["bash", "-c", "echo hi; exit 3"], {
      env: process.env,
      timeoutMs: 20_000,
    });
    expect(said).toEqual({ exitCode: 3, stdout: "hi\n", stderr: "" });
  });
});
