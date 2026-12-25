// BackendSession.processEnded() and OneShotOptions.signal (types.ts) of the
// engines that start a process of their own for a session: Claude and Codex.
// The office takes "ended" as "nothing of it runs on that host any more", so
// neither may answer on the ask to end, only on the exit.
//
// Seam: the agent host's spawnChild, where each engine starts its process.
// The process runs on a runner host, so its end is the exit that the runner
// reports; Codex on the local host, which reads its process group, is in
// codex/client.test.ts and codex/client-stop.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  localAgentHost,
  officeAgentHost,
  setOfficeAgentHost,
  type AgentChild,
  type AgentHost,
} from "../agent-host.ts";
import { claudeBackend } from "./claude.ts";
import { codexBackend } from "./codex/adapter.ts";
import { setCodexKillGraceMsForTests } from "./codex/client.ts";
import { prepareCodexSafetyHookArtifact } from "./codex/safety-hook-install.ts";
import type { Backend, CreateSessionOptions } from "./types.ts";
import { setVendorReach, vendorReach } from "./vendor-reach.ts";

await prepareCodexSafetyHookArtifact();

// Above every pid a kernel gives: no signal by number can reach a process.
const NO_PID = 2 ** 30;

// A process that no signal ends: only exit() does.
class Child extends EventEmitter {
  pid: number | undefined = undefined;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  kill(): boolean {
    this.killed = true;
    return true;
  }
  signalGroup(): void {
    this.killed = true;
  }
  exit(): void {
    this.exitCode = 0;
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", 0, null);
    this.emit("close", 0, null);
  }
  failToStart(): void {
    this.emit("error", Object.assign(new Error("no start"), { code: "EIO" }));
    this.emit("close", null, null);
  }
}

let children: Child[] = [];
let hostBefore: AgentHost;
let reachBefore: ReturnType<typeof vendorReach>;
let dir = "";
beforeEach(() => {
  children = [];
  dir = realpathSync(mkdtempSync(join(tmpdir(), "process-ended-")));
  hostBefore = officeAgentHost();
  reachBefore = vendorReach();
  setVendorReach({ reachNow: () => "answered", reach: async () => "answered" });
  const host = {
    ...localAgentHost,
    kind: "local" as AgentHost["kind"],
    spawnChild: () => {
      // A runner host from here on: before the start, Codex sets up its
      // safety hook, which on a runner host needs the runner's entries.
      host.kind = "runner";
      const child = new Child();
      children.push(child);
      setTimeout(() => {
        child.pid = NO_PID;
        child.emit("spawn");
      }, 0);
      return child as unknown as AgentChild;
    },
  } satisfies AgentHost;
  setOfficeAgentHost(host);
  setCodexKillGraceMsForTests(20);
});
afterEach(() => {
  for (const child of children) if (child.exitCode === null) child.exit();
  setCodexKillGraceMsForTests(null);
  setOfficeAgentHost(hostBefore);
  setVendorReach(reachBefore);
  rmSync(dir, { recursive: true, force: true });
});

const ENGINES: [string, Backend, Partial<CreateSessionOptions>][] = [
  ["claude", claudeBackend, { modelFamily: "haiku" }],
  ["codex", codexBackend, { modelFamily: "gpt-5.5" }],
];

function open(backend: Backend, over: Partial<CreateSessionOptions>) {
  const cwd = join(dir, "work");
  mkdirSync(cwd, { recursive: true });
  return backend.createSession({
    agentId: "process-ended",
    cwd,
    systemPrompt: "",
    effort: "",
    permissionMode: "default",
    env: env(),
    ...over,
  } as CreateSessionOptions);
}
const env = () => ({
  ...process.env,
  CLAUDE_CONFIG_DIR: join(dir, "claude"),
  CODEX_HOME: join(dir, "codex"),
});

async function started(): Promise<Child> {
  const deadline = Date.now() + 8_000;
  while (children.length === 0) {
    if (Date.now() > deadline) throw new Error("no process started");
    await Bun.sleep(5);
  }
  return children[0];
}

// "ended" when the promise resolves within `ms`.
const within = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => "ended"), Bun.sleep(ms).then(() => "runs")]);

for (const [name, backend, over] of ENGINES)
  describe(`the process of a ${name} session`, () => {
    it("ends at its exit, not at the close", async () => {
      const session = open(backend, over);
      const child = await started();
      session.close();
      const ended = session.processEnded();
      // Past the engine's own grace and its forced end.
      expect(await within(ended, 300)).toBe("runs");
      child.exit();
      expect(await within(ended, 4_000)).toBe("ended");
      // Asked again after the end.
      expect(await within(session.processEnded(), 4_000)).toBe("ended");
    }, 20_000);

    it("ends when its start fails", async () => {
      const session = open(backend, over);
      const child = await started();
      child.failToStart();
      session.close();
      expect(await within(session.processEnded(), 4_000)).toBe("ended");
    }, 20_000);

    it("ends for a session that was closed at once, with nothing left running", async () => {
      const session = open(backend, over);
      session.close();
      const ended = session.processEnded();
      let done = false;
      void ended.then(
        () => (done = true),
        () => {},
      );
      // An engine that started a process already waits for its exit.
      for (let i = 0; i < 20 && !done; i++) {
        await Bun.sleep(25);
        for (const child of children) if (child.exitCode === null) child.exit();
      }
      expect(await within(ended, 4_000)).toBe("ended");
      const count = children.length;
      await Bun.sleep(100);
      expect(children.length).toBe(count);
    }, 20_000);

    it("a one-shot that is stopped answers once its process exited", async () => {
      const stop = new AbortController();
      let outcome = "";
      const answer = backend
        .oneShotPrompt("Label this.", {
          modelFamily: over.modelFamily!,
          cwd: dir,
          env: env(),
          signal: stop.signal,
        })
        .then(
          () => (outcome = "answered"),
          () => (outcome = "stopped"),
        );
      const child = await started();
      stop.abort();
      await Bun.sleep(300);
      expect([outcome, child.killed]).toEqual(["", true]);
      child.exit();
      await within(answer, 4_000);
      expect(outcome).toBe("stopped");
    }, 20_000);
  });
