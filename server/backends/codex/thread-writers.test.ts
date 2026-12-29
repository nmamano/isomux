// One Codex process at a time writes a thread (thread-writers.ts, task
// c9b3caba). Codex refuses thread/resume while another process has the thread
// open, and a closed App Server has it open until its process ends.
//
// The sessions are real. Each fake App Server has a process that ends only
// when the test says so, and they share Codex's rule: a second writer of a
// thread is refused. The fork runs the real backend and client over the agent
// host's spawnChild.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import {
  localAgentHost,
  officeAgentHost,
  setOfficeAgentHost,
  type AgentChild,
  type AgentHost,
} from "../../agent-host.ts";
import { BackendNotConfiguredError } from "../../internal-types.ts";
import {
  closeCodexSessions,
  FakeCodexTransport,
  start,
} from "../../test-support/codex-session-fixture.ts";
import { setVendorReach, vendorReach } from "../vendor-reach.ts";
import { codexBackend } from "./adapter.ts";
import { prepareCodexSafetyHookArtifact } from "./safety-hook-install.ts";
import type { CodexSession } from "./session.ts";
import { setThreadFreeWaitMsForTests } from "./thread-writers.ts";

await prepareCodexSafetyHookArtifact();

const THREAD = "thread-shared";
const OTHER_THREAD = "thread-other";

// Codex's own record: which running process has each thread open.
const writers = new Map<string, unknown>();
const servers: AppServer[] = [];

class AppServer extends FakeCodexTransport {
  private readonly over = Promise.withResolvers<void>();
  resumeAskedAt = 0;
  constructor(threadId: string) {
    super();
    this.threadId = threadId;
    servers.push(this);
  }
  override request<T = unknown>(method: string, params?: unknown): Promise<T> {
    // As JsonRpcLiteClient: a closed client sends nothing.
    if (this.closed) return Promise.reject(new Error("client is closed"));
    if (method === "thread/resume") this.resumeAskedAt = performance.now();
    if (method !== "thread/start" && method !== "thread/resume")
      return super.request<T>(method, params);
    const answer = super.request<T>(method, params);
    if (this.bootstrapError) return answer;
    const writer = writers.get(this.threadId);
    if (writer !== undefined && writer !== this) {
      return Promise.reject(
        new Error(
          `thread ${this.threadId} already has an active writer (code -32600)`,
        ),
      );
    }
    writers.set(this.threadId, this);
    return answer;
  }
  processEnded(): Promise<void> {
    return this.over.promise;
  }
  endProcess(): void {
    if (writers.get(this.threadId) === this) writers.delete(this.threadId);
    this.over.resolve();
  }
  count(method: string): number {
    return this.requests.filter((r) => r.method === method).length;
  }
}

afterEach(() => {
  closeCodexSessions();
  for (const server of servers.splice(0)) server.endProcess();
  writers.clear();
});
afterAll(closeCodexSessions);

// Time for a session that does not wait to ask for its thread.
const settle = () => Bun.sleep(30);

async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(2);
  }
}

// How a promise stands within 3 s: its error, "sent", or "waits".
const outcome = (sent: Promise<unknown>) =>
  Promise.race([
    sent.then(
      () => "sent",
      (err: unknown) => err as Error,
    ),
    Bun.sleep(3_000).then(() => "waits"),
  ]);

function resume(threadId = THREAD) {
  const server = new AppServer(threadId);
  const { session, it: events } = start(server, { resumeThreadId: threadId });
  return { server, session, events };
}

// A session that started THREAD itself and is ready.
async function startThread(): Promise<{
  server: AppServer;
  session: CodexSession;
}> {
  const server = new AppServer(THREAD);
  const { session } = start(server);
  await session.send("first");
  return { server, session };
}

describe("a resume of a thread that another process still has open", () => {
  it("waits for the end of that process, and then sends the message once", async () => {
    const old = await startThread();
    // The order of a swap: the new session is built, then the old one closes.
    const next = resume();
    old.session.close();
    const sent = outcome(next.session.send("second"));
    await settle();
    expect(next.server.count("thread/resume")).toBe(0);

    // Another conversation does not wait for this one.
    const other = resume(OTHER_THREAD);
    expect(await outcome(other.session.send("elsewhere"))).toBe("sent");

    old.server.endProcess();
    expect(await sent).toBe("sent");
    expect(next.server.count("thread/resume")).toBe(1);
    expect(next.server.count("turn/start")).toBe(1);
  });

  it("goes one at a time when two sessions wait for the same thread", async () => {
    const old = await startThread();
    const waiting = [resume(), resume()];
    const sent = waiting.map(({ session }) =>
      outcome(session.send("next message")),
    );
    old.session.close();
    await settle();
    old.server.endProcess();
    const asked = () =>
      waiting.filter(({ server }) => server.count("thread/resume") > 0);
    await until("one of the two asks", () => asked().length > 0);
    await settle();
    expect(asked().length).toBe(1);

    const first = waiting.indexOf(asked()[0]);
    expect(await sent[first]).toBe("sent");
    waiting[first].session.close();
    await settle();
    expect(asked().length).toBe(1);
    waiting[first].server.endProcess();
    expect(await sent[1 - first]).toBe("sent");
  });

  it("ends its wait at once when its own session closes, and leaves the thread to the next", async () => {
    const old = await startThread();
    old.session.close();
    const stopped = resume();
    const sent = outcome(stopped.session.send("stopped"));
    await settle();
    stopped.session.close();
    // The old process still runs.
    expect(await sent).toBeInstanceOf(Error);
    expect(stopped.server.count("thread/resume")).toBe(0);

    // The stopped session's own process still runs, but holds no thread.
    const next = resume();
    old.server.endProcess();
    expect(await outcome(next.session.send("next"))).toBe("sent");
    expect(stopped.server.count("thread/resume")).toBe(0);
  });

  it("asks anyway after the limit, for a process that does not end", async () => {
    const limitMs = 200;
    setThreadFreeWaitMsForTests(limitMs);
    try {
      const old = await startThread();
      old.session.close();
      const from = performance.now();
      const next = resume();
      const refused = await outcome(next.session.send("second"));
      expect(refused).toBeInstanceOf(BackendNotConfiguredError);
      expect((refused as Error).message).toContain("active writer");
      // Timers may fire up to a millisecond early.
      expect(next.server.resumeAskedAt - from).toBeGreaterThanOrEqual(
        limitMs - 2,
      );
    } finally {
      setThreadFreeWaitMsForTests(null);
    }
  });
});

it("a resume that failed ends its App Server with no further event, so the thread is free again", async () => {
  const failed = resume();
  failed.server.bootstrapError = new Error("the resume failed");
  const error = await outcome(failed.session.send("first"));
  expect(error).toBeInstanceOf(BackendNotConfiguredError);
  expect((error as Error).message).toBe("the resume failed");
  // The office drops a session whose stream ended and does not close it.
  expect(failed.server.closed).toBe(true);
  failed.server.endProcess();
  failed.server.fireExit(null, "SIGTERM");
  const kinds: string[] = [];
  for (;;) {
    const next = await failed.events.next();
    if (next.done) break;
    kinds.push(next.value.kind);
  }
  expect(kinds).toEqual(["system_init"]);

  const next = resume();
  expect(await outcome(next.session.send("again"))).toBe("sent");
});

// ---------------------------------------------------------------------------
// The edit of a message: thread/fork in a process of its own
// ---------------------------------------------------------------------------

// Above every pid a kernel gives: no signal by number can reach a process.
const NO_PID = 2 ** 30;

// An App Server process that answers thread/fork with THREAD as the child and
// that no signal ends: only exit() does.
class ForkChild extends EventEmitter {
  pid: number | undefined = undefined;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  constructor() {
    super();
    createInterface({ input: this.stdin }).on("line", (line) => {
      const { id, method } = JSON.parse(line) as {
        id?: number;
        method: string;
      };
      if (id === undefined) return;
      if (method === "thread/fork") writers.set(THREAD, this);
      const result = method === "thread/fork" ? { thread: { id: THREAD } } : {};
      this.stdout.write(`${JSON.stringify({ id, result })}\n`);
    });
  }
  kill(): boolean {
    return (this.killed = true);
  }
  signalGroup(): void {
    this.killed = true;
  }
  exit(): void {
    if (this.exitCode !== null) return;
    this.exitCode = 0;
    writers.delete(THREAD);
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", 0, null);
    this.emit("close", 0, null);
  }
}

it("a resume of a forked thread waits for the process that made the fork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-thread-writers-"));
  const hostBefore = officeAgentHost();
  const reachBefore = vendorReach();
  const child = new ForkChild();
  // A runner host from the start of the process on: its end is the exit that
  // the runner reports, not a look at a process group.
  const host = {
    ...localAgentHost,
    kind: "local" as AgentHost["kind"],
    spawnChild: () => {
      host.kind = "runner";
      setTimeout(() => {
        child.pid = NO_PID;
        child.emit("spawn");
      }, 0);
      return child as unknown as AgentChild;
    },
  } satisfies AgentHost;
  setOfficeAgentHost(host);
  setVendorReach({ reachNow: () => "answered", reach: async () => "answered" });
  try {
    mkdirSync(join(dir, "codex"));
    const fork = await codexBackend.forkSessionBeforeMessage("parent", null, {
      cwd: dir,
      modelFamily: "gpt-5.5",
      permissionMode: "on-request",
      env: { ...process.env, CODEX_HOME: join(dir, "codex") },
    });
    expect(fork).toMatchObject({ kind: "fork", sessionId: THREAD });
    expect(child.killed).toBe(true);

    const next = resume();
    const sent = outcome(next.session.send("the edited message"));
    await settle();
    expect(next.server.count("thread/resume")).toBe(0);
    child.exit();
    expect(await sent).toBe("sent");
  } finally {
    child.exit();
    setOfficeAgentHost(hostBefore);
    setVendorReach(reachBefore);
    rmSync(dir, { recursive: true, force: true });
  }
});
