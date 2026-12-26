// The runner's process stops on their way to the office (task fa5594a5): the
// "guard" operation and the stop in an exit frame, against a fake runner on a
// real socket, and an old and a new runner. What a guard stops is
// server/process-guard.test.ts.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { connect, createServer, type Server, type Socket } from "net";
import { tmpdir } from "os";
import { join } from "path";
import type { ProcessStop } from "../process-guard.ts";
import { waitFor } from "../test-support/process-markers.ts";
import { RunnerAgentHost, setGuardRetryForTests } from "./client.ts";
import {
  createFrameDecoder,
  encodeJson,
  FRAME_JSON,
  type RunnerRequest,
} from "./frames.ts";
import { startRunner } from "./runner.ts";

let dir: string;
let socketPath: string;
let server: Server | null = null;
let runner: { stop(): void } | null = null;
let unwatch: (() => void) | null = null;
// Open connections of each operation, in order.
let connections: { op: string; socket: Socket; open: boolean }[];

// A new guard connection comes this long after the last one closed.
const RETRY_MS = 100;
beforeAll(() => setGuardRetryForTests(RETRY_MS));
afterAll(() => setGuardRetryForTests(null));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "process-stops-"));
  socketPath = join(dir, "runner.sock");
  connections = [];
});

afterEach(() => {
  unwatch?.();
  unwatch = null;
  for (const { socket } of connections) socket.destroy();
  server?.close();
  server = null;
  runner?.stop();
  runner = null;
  rmSync(dir, { recursive: true, force: true });
});

function stop(stopId: string): ProcessStop {
  return {
    stopId,
    marker: "office1.session.agent-a.r1",
    processes: 1_010,
    threads: 1_010,
    reason: "processes",
    scope: "session",
  };
}

async function fakeRunner(
  answer: (request: RunnerRequest, socket: Socket) => void,
): Promise<void> {
  server = createServer((socket) => {
    const decode = createFrameDecoder();
    let first = true;
    socket.on("error", () => {});
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decode(chunk)) {
        if (!first || frame.type !== FRAME_JSON) continue;
        first = false;
        const request = JSON.parse(frame.payload.toString()) as RunnerRequest;
        const connection = { op: request.op, socket, open: true };
        connections.push(connection);
        socket.on("close", () => (connection.open = false));
        answer(request, socket);
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(socketPath, resolve));
}

function guards() {
  return connections.filter((c) => c.op === "guard");
}

function newHost(): RunnerAgentHost {
  return new RunnerAgentHost(
    socketPath,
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
}

function watch(host: RunnerAgentHost): string[] {
  const seen: string[] = [];
  unwatch = host.watchProcessStops((s) => seen.push(s.stopId));
  return seen;
}

describe("the office's watch of a runner's process stops", () => {
  it("gives each stop once, over a new connection when the runner restarts", async () => {
    await fakeRunner(() => {});
    const seen = watch(newHost());
    expect(await waitFor(() => guards().length === 1)).toBe(true);
    guards()[0].socket.write(
      encodeJson({ type: "process-stop", stop: stop("a") }),
    );
    expect(await waitFor(() => seen.length === 1)).toBe(true);
    guards()[0].socket.end();
    expect(await waitFor(() => guards().length === 2, 4_000)).toBe(true);
    // A runner that did not restart gives what it still holds again.
    for (const id of ["a", "b"])
      guards()[1].socket.write(
        encodeJson({ type: "process-stop", stop: stop(id) }),
      );
    expect(await waitFor(() => seen.includes("b"))).toBe(true);
    expect(seen).toEqual(["a", "b"]);
  }, 10_000);

  // A member's runner runs as the member, who can send anything.
  it("drops a stop that has no valid shape and goes on", async () => {
    await fakeRunner(() => {});
    const seen = watch(newHost());
    expect(await waitFor(() => guards().length === 1)).toBe(true);
    const good = stop("good");
    for (const bad of [
      null,
      "x",
      {},
      { ...good, stopId: 1 },
      { ...good, stopId: "marker", marker: {} },
      { ...good, stopId: "processes", processes: "<b>9</b>" },
      { ...good, stopId: "threads", threads: -1 },
      { ...good, stopId: "reason", reason: "other" },
      { ...good, stopId: "scope", scope: "office" },
    ])
      guards()[0].socket.write(encodeJson({ type: "process-stop", stop: bad }));
    guards()[0].socket.write(encodeJson({ type: "later-version" }));
    guards()[0].socket.write(encodeJson({ type: "process-stop", stop: good }));
    expect(await waitFor(() => seen.includes("good"))).toBe(true);
    expect(seen).toEqual(["good"]);
  });

  it("ends with its function", async () => {
    await fakeRunner(() => {});
    watch(newHost());
    expect(await waitFor(() => guards().length === 1)).toBe(true);
    unwatch!();
    expect(await waitFor(() => !guards()[0].open)).toBe(true);
  });

  it("asks a runner that predates the guard once", async () => {
    await fakeRunner((_request, socket) =>
      socket.end(
        encodeJson({ type: "error", code: "bad_request", message: "old" }),
      ),
    );
    watch(newHost());
    expect(await waitFor(() => guards().length === 1)).toBe(true);
    expect(await waitFor(() => !guards()[0].open)).toBe(true);
    // The case above shows that a new connection comes after RETRY_MS.
    expect(await waitFor(() => guards().length > 1, 5 * RETRY_MS)).toBe(false);
  });
});

describe("a stop in the exit frame", () => {
  it("reaches the watch before the child's exit, and not again from the guard", async () => {
    await fakeRunner((request, socket) => {
      if (request.op !== "spawn") return;
      socket.write(encodeJson({ type: "spawned", pid: 4_000_000 }));
      socket.end(
        encodeJson({
          type: "exit",
          code: null,
          signal: "SIGKILL",
          processStop: stop("a"),
        }),
      );
    });
    const host = newHost();
    const events: string[] = [];
    unwatch = host.watchProcessStops((s) => events.push(s.stopId));
    expect(await waitFor(() => guards().length === 1)).toBe(true);
    const child = host.spawnChild(["true"]);
    child.on("exit", (_code, signal) => events.push(String(signal)));
    expect(await waitFor(() => events.includes("SIGKILL"))).toBe(true);
    for (const id of ["a", "b"])
      guards()[0].socket.write(
        encodeJson({ type: "process-stop", stop: stop(id) }),
      );
    expect(await waitFor(() => events.includes("b"))).toBe(true);
    expect(events).toEqual(["a", "SIGKILL", "b"]);
  });
});

describe("the runner", () => {
  it("keeps a guard connection open", async () => {
    runner = startRunner({
      socketPath,
      serverUid: process.getuid!(),
      readPeerUid: () => process.getuid!(),
    });
    const socket = connect(socketPath);
    const decode = createFrameDecoder();
    const answers: string[] = [];
    let closed = false;
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decode(chunk)) answers.push(frame.payload.toString());
    });
    socket.on("close", () => (closed = true));
    try {
      socket.write(encodeJson({ op: "guard" }));
      expect(await waitFor(() => closed || answers.length > 0, 300)).toBe(
        false,
      );
    } finally {
      socket.destroy();
    }
  });
});
