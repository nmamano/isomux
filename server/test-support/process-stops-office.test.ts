// A stop by the process guard (server/process-guard.ts) from the host that
// reports it to the chat, the agent and the run it belongs to (task fa5594a5).
// The office host and a member's runner are stand-ins that report a stop when
// the test says so; nothing here signals a process.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import {
  localAgentHost,
  markedEnv,
  setOfficeAgentHost,
  type AgentHost,
} from "../agent-host.ts";
import { openCodeSessionStarted } from "../backends/opencode/supervisor.ts";
import { connectMemberHost } from "../member-hosts.ts";
import { getUserByName } from "../users.ts";
import {
  parseProcessMarker,
  PROCESS_MARKER_ENV,
  type ProcessMarker,
  type ProcessStop,
} from "../process-guard.ts";
import { setClearDelayForTests } from "../restart-wake.ts";
import { cronjobRunStreamId } from "../../shared/types/cronjobs.ts";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { settle } from "./settle.ts";

const NO_ENV: Record<string, string | undefined> = {};
const DEATH = "Claude Code process exited with code 137";

let srv: TestServer;
let tell: (stop: ProcessStop) => void;
let iso: IsolatedMember | null = null;

// The wait before a line or a recovery that a server stop would cancel.
const CLEAR_DELAY_MS = 100;
beforeAll(() => setClearDelayForTests(CLEAR_DELAY_MS));
afterAll(() => setClearDelayForTests(null));

beforeEach(async () => {
  tell = () => {
    throw new Error("the office watches no stops");
  };
  const host: AgentHost = {
    ...localAgentHost,
    watchProcessStops: (listener) => {
      tell = listener;
      return () => {};
    },
  };
  setOfficeAgentHost(host);
  srv = await startTestServer({
    // Each turn stays open until the test ends it.
    fakeBackend: new FakeBackend({
      session: {
        onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
      },
    }),
  });
  await srv.seedOwner("Morgan");
});

afterEach(async () => {
  iso?.dispose();
  iso = null;
  await srv.stop();
  setOfficeAgentHost(localAgentHost);
});

let stops = 0;
function stopOf(
  owner: string,
  scope: ProcessStop["scope"] = "session",
  kind: ProcessMarker["kind"] = "session",
): ProcessStop {
  return {
    stopId: `stop-${++stops}`,
    marker: markedEnv(NO_ENV, owner, kind)[PROCESS_MARKER_ENV]!,
    processes: 1_234,
    threads: 5_678,
    reason: "processes",
    scope,
  };
}

// One command of the agent, ended for its memory: its engine goes on.
function memoryStopOf(owner: string): ProcessStop {
  return {
    ...stopOf(owner, "command"),
    ...{ reason: "memory", processes: 3, threads: 9 },
    command: { name: "hog-1234", bytes: 5 * 1024 ** 3 },
  };
}

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_500;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waited for: ${label}`);
    await Bun.sleep(5);
  }
}

async function agent(name: string, owner = "Morgan"): Promise<string> {
  const room = srv.agentManager.getRooms()[0] as { id: string };
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    ...([undefined, undefined, room.id, undefined, undefined] as const),
    ...([undefined, owner, "claude", undefined] as const),
    getUserByName(owner)?.id,
  );
  return info!.id;
}

const stateOf = (id: string) => srv.agentManager.getAgent(id)?.state;
const errors = (id: string) =>
  srv.agentManager.getAgentLogs(id).filter((e) => e.kind === "error");
// The error lines that carry the counts of a stop.
const guardLines = (id: string) =>
  errors(id).filter((e) => /1[^\d]?234/.test(e.content));
const sent = (id: string) =>
  srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === id)
    .flatMap((s) => s.sent.map((m) => m.text));
const notes = (id: string) => sent(id).filter((text) => text.includes("1234"));

async function startTurn(id: string, text: string) {
  void srv.agentManager.sendMessage(id, text);
  await waitUntil(
    () =>
      stateOf(id) === "thinking" &&
      sent(id).some((each) => each.includes(text)),
    `the turn "${text}"`,
  );
  return srv.fakeBackend.sessionForAgent(id)!;
}

describe("a stop of an agent's session", () => {
  it("gives one chat line, sends a queued message with a note, and the stopped message not again", async () => {
    const id = await agent("Worker");
    const session = await startTurn(id, "the runaway job");
    srv.agentManager.enqueueMessage(id, {
      sender: {
        kind: "agent",
        agentId: await agent("Sender"),
        agentName: "Sender",
        roomName: "room",
      },
      text: "queued meanwhile",
    });
    srv.fakeBackend.setStoredSessionState(session.sessionId, "durable");
    srv.fakeBackend.setSessionResumableError(session.sessionId, null);
    tell(stopOf(id));
    session.push({ kind: "error", message: DEATH });
    await waitUntil(
      () => sent(id).some((text) => text.includes("queued meanwhile")),
      "the queued message",
    );
    await settle();
    expect(guardLines(id)).toHaveLength(1);
    expect(errors(id)).toHaveLength(1);
    expect(
      sent(id).filter((text) => text.includes("the runaway job")),
    ).toHaveLength(1);
    expect(notes(id)).toHaveLength(1);
    expect(notes(id)[0]).toContain("queued meanwhile");
    // Once: the turn after that has no note.
    srv.fakeBackend.sessionForAgent(id)!.completeTurn({ text: "done" });
    await waitUntil(() => stateOf(id) !== "thinking", "the turn's end");
    await startTurn(id, "and now this");
    expect(notes(id)).toHaveLength(1);
  });

  it("gives one line also when the death comes first", async () => {
    const id = await agent("Worker");
    const session = await startTurn(id, "the runaway job");
    session.push({ kind: "error", message: DEATH });
    await waitUntil(() => stateOf(id) === "error", "the death");
    tell(stopOf(id));
    await Bun.sleep(CLEAR_DELAY_MS + 200);
    expect(guardLines(id)).toHaveLength(1);
    expect(errors(id)).toHaveLength(1);
  });

  it("gives an idle agent the line, and the note at its next message", async () => {
    const id = await agent("Worker");
    (await startTurn(id, "hello")).completeTurn({ text: "done" });
    await waitUntil(() => stateOf(id) !== "thinking", "the turn's end");
    tell(stopOf(id));
    expect(guardLines(id)).toHaveLength(1);
    expect(notes(id)).toEqual([]);
    await startTurn(id, "go on");
    expect(notes(id)).toHaveLength(1);
    expect(notes(id)[0]).toContain("go on");
  });

  it.each([
    ["a group", (id: string) => stopOf(id, "group")],
    ["a command", memoryStopOf],
  ])("of %s does not hide the later death of the engine", async (_n, make) => {
    const id = await agent("Worker");
    const session = await startTurn(id, "hello");
    tell(make(id));
    session.push({ kind: "error", message: DEATH });
    await waitUntil(() => errors(id).length === 2, "the death's own line");
    expect(guardLines(id)).toHaveLength(1);
  });

  it("for memory names the program and its size, in the chat and in the agent's note", async () => {
    const id = await agent("Worker");
    const session = await startTurn(id, "the build");
    tell(memoryStopOf(id));
    expect(guardLines(id)).toHaveLength(1);
    expect(guardLines(id)[0].content).toMatch(/5(\.0)? GB/);
    // The turn goes on: only its command ended.
    expect(stateOf(id)).toBe("thinking");
    session.completeTurn({ text: "done" });
    await waitUntil(() => stateOf(id) !== "thinking", "the turn's end");
    await startTurn(id, "go on");
    expect(notes(id)).toHaveLength(1);
    expect(notes(id)[0]).toContain("hog-1234");
    expect(notes(id)[0]).toMatch(/5(\.0)? GB/);
    expect(notes(id)[0]).toMatch(/memory/i);
    expect(notes(id)[0]).toContain("go on");
  });

  it("gives each stop a line of its own", async () => {
    const id = await agent("Worker");
    tell(stopOf(id, "group"));
    tell(stopOf(id, "group"));
    expect(guardLines(id)).toHaveLength(2);
  });
});

describe("who hears of a stop", () => {
  it("is each agent with a session on a stopped server, and no other", async () => {
    const [a, b, elsewhere, gone] = [
      await agent("A"),
      await agent("B"),
      await agent("C"),
      await agent("D"),
    ];
    const leave = [
      openCodeSessionStarted("server-1", a),
      openCodeSessionStarted("server-1", a),
      openCodeSessionStarted("server-1", b),
      openCodeSessionStarted("server-2", elsewhere),
    ];
    openCodeSessionStarted("server-1", gone)();
    try {
      tell(stopOf("server-1", "server", "server"));
      expect(
        [a, b, elsewhere, gone].map((id) => guardLines(id).length),
      ).toEqual([1, 1, 0, 0]);
    } finally {
      for (const each of leave) each();
    }
  });

  it("is nobody when the agent is gone, and the next stop still arrives", async () => {
    const id = await agent("Worker");
    tell(stopOf("agent-that-left"));
    tell(stopOf("cronrun-that-left"));
    tell({ ...stopOf(id), marker: "office.session..r1" });
    expect(errors(id)).toEqual([]);
    tell(stopOf(id));
    expect(guardLines(id)).toHaveLength(1);
  });

  it("is only the member's own agents when their runner reports it", async () => {
    await srv.seedMember("Alice");
    const alice = getUserByName("Alice")!.id;
    const others = await agent("Owner's");
    const hers = await agent("Alice's", "Alice");
    iso = await isolateMember(alice);
    iso.member.tellStop(stopOf(others));
    iso.member.tellStop(stopOf(hers));
    expect(guardLines(others)).toEqual([]);
    expect(guardLines(hers)).toHaveLength(1);
  });

  // Task 3bb87129: the office's boot connects each member's runner before the
  // server starts.
  it("is told, once, also when the member's runner connected before the server started", async () => {
    await srv.seedMember("Alice");
    const alice = getUserByName("Alice")!.id;
    iso = await isolateMember(alice);
    srv = await srv.restart();
    const hers = await agent("Alice's", "Alice");
    iso.member.tellStop(memoryStopOf(hers));
    expect(guardLines(hers)).toHaveLength(1);
    // A new connect replaces the watch: the next stop is told once too.
    expect(await connectMemberHost(alice)).toBe(true);
    iso.member.tellStop(memoryStopOf(hers));
    expect(guardLines(hers)).toHaveLength(2);
  });

  it.each([
    ["is", "session", 1],
    // Its engine went on, and died of something else.
    ["of a command, not", "command", 2],
  ] as const)(
    "is a schedule's run: one line in its log, and the reason of its failure (%s)",
    async (_n, scope, count) => {
      const job = srv.cronjobManager.addCronjob({
        name: "Nightly",
        schedule: { type: "interval", minutes: 60 },
        prompt: "do the thing",
        cwd: srv.workDir,
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: "Morgan",
        userId: getUserByName("Morgan")!.id,
      });
      const run = srv.cronjobManager.runCronjobNow(job.id, "Morgan")!;
      const stream = cronjobRunStreamId(run.id);
      await waitUntil(() => sent(stream).length === 1, "the run's turn");
      tell(scope === "command" ? memoryStopOf(stream) : stopOf(stream));
      srv.fakeBackend
        .sessionForAgent(stream)!
        .push({ kind: "error", message: DEATH });
      const now = () => srv.cronjobManager.getRunTranscript(job.id, run.id);
      await waitUntil(() => now().run?.status === "failed", "the run's end");
      const lines = now().entries.filter((e) => e.kind === "error");
      expect(lines).toHaveLength(count);
      expect(lines[0].content).toMatch(/1[^\d]?234/);
    },
  );
});

// An office that an agent's shell started has that session's marker in its own
// environment.
describe("the marker of a child with an owner", () => {
  it("is its own, also when the environment has another session's", () => {
    const inherited = markedEnv(NO_ENV, "agent-a");
    const text = markedEnv(inherited, "agent-b")[PROCESS_MARKER_ENV]!;
    expect(parseProcessMarker(text)?.owner).toBe("agent-b");
    // The host marks the same child again, with no owner of its own.
    expect(markedEnv(markedEnv(inherited, "agent-b"))).not.toEqual(inherited);
    const once = markedEnv(NO_ENV, "agent-b");
    expect(markedEnv(once)).toEqual(once);
    expect(markedEnv(once, "agent-b")[PROCESS_MARKER_ENV]).not.toBe(
      once[PROCESS_MARKER_ENV],
    );
  });
});
