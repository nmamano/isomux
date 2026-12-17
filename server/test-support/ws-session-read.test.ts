// A read of a past session (task cf2a3311, GitHub #112), through the real
// HTTP and WS server. open_log with a sessionId replays that past session of
// the agent (its timeline as a resume shows it, fork ancestors first) as
// frames with the request id, then log_open_done with the sessionId. It
// subscribes to nothing, and it does not touch the agent's own open_log:
// neither a pending load of the agent's conversation nor its live
// subscription. close_log with the sessionId cancels the read only. A session
// id that is not one of the agent's sessions is refused, so the id cannot
// name another agent's transcript.
//
// The open_log tests are in ws-logs-on-open.test.ts. A read still loading is
// made by the lane's flow control: the test socket does not ack, so the lane
// stops after BACKGROUND_MIN_WINDOW (64 KB) of frames, and ackAll() opens it.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import {
  LOGS_ON_OPEN_WS_PARAM,
  LOGS_ON_OPEN_WS_VALUE,
} from "../../shared/log-stream.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const LAZY = `${LOGS_ON_OPEN_WS_PARAM}=${LOGS_ON_OPEN_WS_VALUE}`;

type Msg = Record<string, unknown> & { type: string };
type EntryFrame = Msg & { entry: { id: string }; requestId?: string };
const msgs = (s: TestSocket) => s.messages as Msg[];
const entryFrames = (s: TestSocket, agentId: string) =>
  msgs(s).filter(
    (m) =>
      m.type === "log_entry" &&
      (m.entry as { agentId: string }).agentId === agentId,
  ) as EntryFrame[];
const framesOf = (s: TestSocket, requestId: string) =>
  msgs(s).filter(
    (m) => m.type === "log_entry" && m.requestId === requestId,
  ) as EntryFrame[];
const doneOf = (s: TestSocket, requestId: string) =>
  msgs(s).filter(
    (m) => m.type === "log_open_done" && m.requestId === requestId,
  );

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}
// The client's flow control: ack every lane frame until pred holds, or for
// `ms` when there is nothing to wait for (pred never true).
async function ackAll(
  sock: TestSocket,
  pred: () => boolean,
  label: string,
  ms = 3000,
) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`ackAll timed out: ${label}`);
    sock.send({ type: "log_ack", bytes: 1_000_000_000 });
    await sleep(20);
  }
}
async function ackFor(sock: TestSocket, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    sock.send({ type: "log_ack", bytes: 1_000_000_000 });
    await sleep(20);
  }
}

async function spawnIn(srv: TestServer, name: string, roomId: string) {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  if (!info) throw new Error(`spawn failed: ${name}`);
  return info;
}

// 20 KB per entry: three or four fill the lane's window.
const BIG = "x".repeat(20_000);
const BIG_ENTRIES = 12;

const lines = (agentId: string, prefix: string, n: number, content?: string) =>
  Array.from({ length: n }, (_, k) =>
    JSON.stringify({
      id: `${agentId}-${prefix}${k}`,
      agentId,
      timestamp: 1_000 + k,
      kind: "text",
      content: content ?? `${prefix} ${k}`,
    }),
  ).join("\n") + "\n";

// Each agent: its conversation `sess-<id>` (6 entries, or BIG_ENTRIES big
// ones with bigCurrent), and the past sessions
//   past-a: entries pa0..pa3
//   past-b: forked from past-a at pa2 (the edited message), entries pb0, pb1
//   past-big: BIG_ENTRIES entries of 20 KB
// Then a cold restart, so the conversation loads into the log cache.
async function seedSessions(
  srv: TestServer,
  agentIds: string[],
  opts: { bigCurrent?: boolean } = {},
): Promise<TestServer> {
  const path = join(srv.stateRoot, "agents.json");
  const rooms = JSON.parse(readFileSync(path, "utf8")) as {
    agents: { id: string; lastSessionId?: string }[];
  }[];
  for (const room of rooms) {
    for (const agent of room.agents) {
      if (!agentIds.includes(agent.id)) continue;
      agent.lastSessionId = `sess-${agent.id}`;
      const dir = join(srv.stateRoot, "logs", agent.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${agent.lastSessionId}.jsonl`),
        opts.bigCurrent
          ? lines(agent.id, "c", BIG_ENTRIES, BIG)
          : lines(agent.id, "c", 6),
      );
      writeFileSync(join(dir, "past-a.jsonl"), lines(agent.id, "pa", 4));
      writeFileSync(join(dir, "past-b.jsonl"), lines(agent.id, "pb", 2));
      writeFileSync(
        join(dir, "past-big.jsonl"),
        lines(agent.id, "big", BIG_ENTRIES, BIG),
      );
      writeFileSync(
        join(dir, "sessions.json"),
        JSON.stringify({
          "past-a": { topic: "first", lastModified: 100 },
          "past-b": {
            topic: "edited",
            lastModified: 200,
            forkedFrom: "past-a",
            forkMessageId: `${agent.id}-pa2`,
          },
          "past-big": { topic: "big", lastModified: 300 },
        }),
      );
    }
  }
  writeFileSync(path, JSON.stringify(rooms));
  return srv.restart();
}

async function connected(srv: TestServer, rawSessionId: string, query: string) {
  const sock = await srv.connectWs(rawSessionId, { query });
  await sock.waitFor("full_state");
  await sock.waitFor("log_replay_complete");
  return sock;
}

async function opened(sock: TestSocket, agentId: string, requestId: string) {
  sock.send({ type: "open_log", agentId, requestId });
  await ackAll(sock, () => doneOf(sock, requestId).length > 0, requestId);
}

function read(
  sock: TestSocket,
  agentId: string,
  sessionId: string,
  requestId: string,
) {
  sock.send({ type: "open_log", agentId, requestId, sessionId });
}

async function say(srv: TestServer, rawSessionId: string, agentId: string) {
  const res = await srv.http(`/api/agents/${agentId}/messages`, {
    method: "POST",
    rawSessionId,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: `hello ${Date.now()}` }),
  });
  expect(res.status).toBeLessThan(300);
}

// The answer to an open_log of an agent that does not exist comes after
// every frame queued before it.
let barriers = 0;
async function barrier(sock: TestSocket) {
  const id = `barrier-${++barriers}`;
  sock.send({ type: "open_log", agentId: "no-such-agent", requestId: id });
  await waitUntil(() => doneOf(sock, id).length > 0, id);
}

// A turn of the agent, waited out on a socket that hears every entry.
async function turn(
  srv: TestServer,
  rawSessionId: string,
  agentId: string,
  witness: TestSocket,
) {
  const from = entryFrames(witness, agentId).length;
  await say(srv, rawSessionId, agentId);
  await waitUntil(
    () => entryFrames(witness, agentId).length > from,
    "the witness heard the turn",
  );
}

describe("a read of a past session", () => {
  it("replays the session with its fork ancestors and the request id, then log_open_done with the sessionId, and subscribes to nothing", async () => {
    server = await startTestServer();
    const roomId = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const agent = await spawnIn(server, "Big", roomId);
    server = await seedSessions(server, [agent.id]);
    const sock = await connected(server, owner.rawSessionId, LAZY);
    // A socket without the flag hears every live entry: the witness.
    const witness = await connected(server, owner.rawSessionId, "");

    read(sock, agent.id, "past-b", "read1");
    await ackAll(sock, () => doneOf(sock, "read1").length > 0, "read1");
    const replay = entryFrames(sock, agent.id);
    // past-a up to the edited message, then past-b; not the conversation.
    expect(replay.map((m) => m.entry.id)).toEqual(
      ["pa0", "pa1", "pb0", "pb1"].map((k) => `${agent.id}-${k}`),
    );
    expect(replay.every((m) => m.requestId === "read1")).toBe(true);
    const [done] = doneOf(sock, "read1");
    expect(done).toMatchObject({ agentId: agent.id, sessionId: "past-b" });
    expect(done.refused).toBeUndefined();
    const at = (m: Msg) => msgs(sock).indexOf(m);
    expect(at(done)).toBeGreaterThan(at(replay.at(-1)!));
    // A read is not a chat load: no commands.
    expect(
      msgs(sock).filter(
        (m) => m.type === "slash_commands" && m.requestId === "read1",
      ),
    ).toHaveLength(0);

    // No live entry of the agent reaches the socket after the read.
    await turn(server, owner.rawSessionId, agent.id, witness);
    await barrier(sock);
    expect(entryFrames(sock, agent.id)).toHaveLength(replay.length);
  }, 30_000);

  it("does not cancel a pending load of the agent's conversation, and both end", async () => {
    server = await startTestServer();
    const roomId = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const agent = await spawnIn(server, "Big", roomId);
    server = await seedSessions(server, [agent.id], { bigCurrent: true });
    const cached = server.agentManager.getAgentLogs(agent.id).map((e) => e.id);
    const sock = await connected(server, owner.rawSessionId, LAZY);

    sock.send({ type: "open_log", agentId: agent.id, requestId: "own" });
    await waitUntil(() => framesOf(sock, "own").length > 0, "own started");
    await sleep(100);
    // Enabling condition: the own load waits on the window, not done.
    expect(doneOf(sock, "own")).toHaveLength(0);
    expect(framesOf(sock, "own").length).toBeLessThan(cached.length);

    read(sock, agent.id, "past-b", "read1");
    await ackAll(
      sock,
      () => doneOf(sock, "own").length > 0 && doneOf(sock, "read1").length > 0,
      "both loads end",
    );
    expect(framesOf(sock, "own").map((m) => m.entry.id)).toEqual(cached);
    expect(framesOf(sock, "read1")).toHaveLength(4);
    expect(doneOf(sock, "own")[0].refused).toBeUndefined();
    expect(doneOf(sock, "own")[0].sessionId).toBeUndefined();
  }, 30_000);

  it("close_log with the sessionId cancels the read and keeps the live subscription", async () => {
    server = await startTestServer();
    const roomId = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const agent = await spawnIn(server, "Big", roomId);
    server = await seedSessions(server, [agent.id]);
    const sock = await connected(server, owner.rawSessionId, LAZY);
    const witness = await connected(server, owner.rawSessionId, "");
    await opened(sock, agent.id, "own");

    read(sock, agent.id, "past-big", "read1");
    await waitUntil(() => framesOf(sock, "read1").length > 0, "read started");
    await sleep(100);
    // Enabling condition: the read waits on the window.
    expect(doneOf(sock, "read1")).toHaveLength(0);
    sock.send({
      type: "close_log",
      agentId: agent.id,
      requestId: "read1",
      sessionId: "past-big",
    });
    await barrier(sock);
    const sent = framesOf(sock, "read1").length;
    expect(sent).toBeLessThan(BIG_ENTRIES);
    await ackFor(sock, 300);
    expect(doneOf(sock, "read1")).toHaveLength(0);
    expect(framesOf(sock, "read1")).toHaveLength(sent);

    // The agent's live entries still come.
    const heard = entryFrames(sock, agent.id).length;
    await turn(server, owner.rawSessionId, agent.id, witness);
    await barrier(sock);
    const live = entryFrames(sock, agent.id).slice(heard);
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((m) => m.requestId === undefined)).toBe(true);
  }, 30_000);

  it("a second read of the agent replaces the first", async () => {
    server = await startTestServer();
    const roomId = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const agent = await spawnIn(server, "Big", roomId);
    server = await seedSessions(server, [agent.id]);
    const sock = await connected(server, owner.rawSessionId, LAZY);

    read(sock, agent.id, "past-big", "read1");
    await waitUntil(() => framesOf(sock, "read1").length > 0, "read started");
    await sleep(100);
    expect(doneOf(sock, "read1")).toHaveLength(0);
    read(sock, agent.id, "past-a", "read2");
    await ackAll(sock, () => doneOf(sock, "read2").length > 0, "read2");
    await ackFor(sock, 200);
    expect(doneOf(sock, "read1")).toHaveLength(0);
    expect(framesOf(sock, "read1").length).toBeLessThan(BIG_ENTRIES);
    expect(framesOf(sock, "read2")).toHaveLength(4);
  }, 30_000);

  it("a killed agent's read stops", async () => {
    server = await startTestServer();
    const roomId = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const agent = await spawnIn(server, "Big", roomId);
    server = await seedSessions(server, [agent.id]);
    const sock = await connected(server, owner.rawSessionId, LAZY);

    read(sock, agent.id, "past-big", "read1");
    await waitUntil(() => framesOf(sock, "read1").length > 0, "read started");
    await sleep(100);
    expect(doneOf(sock, "read1")).toHaveLength(0);
    await server.agentManager.kill(agent.id);
    await barrier(sock);
    const sent = framesOf(sock, "read1").length;
    await ackFor(sock, 300);
    expect(doneOf(sock, "read1")).toHaveLength(0);
    expect(framesOf(sock, "read1")).toHaveLength(sent);
  }, 30_000);

  it("refuses a session id that is not one of the agent's sessions, another agent's transcript included, an agent the member cannot see, and a socket that does not load chats on open", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const r2 = server.agentManager.createRoom("R2");
    const owner = await server.seedOwner("Morgan");
    const mia = await server.seedMember("Mia");
    const agent = await spawnIn(server, "Shown", r1);
    const other = await spawnIn(server, "Other", r1);
    const hidden = await spawnIn(server, "Hidden", r2);
    server = await seedSessions(server, [agent.id, other.id, hidden.id]);
    const res = await server.http(
      `/api/users/${encodeURIComponent(mia.username)}/access`,
      {
        method: "PUT",
        rawSessionId: owner.rawSessionId,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowedRooms: [r1] }),
      },
    );
    expect(res.status).toBe(200);
    const sock = await connected(server, owner.rawSessionId, LAZY);

    // Enabling condition: a listed session of the agent reads.
    read(sock, agent.id, "past-a", "ok");
    await ackAll(sock, () => doneOf(sock, "ok").length > 0, "ok");
    expect(doneOf(sock, "ok")[0].refused).toBeUndefined();
    expect(framesOf(sock, "ok")).toHaveLength(4);

    const refusedRead = async (
      s: TestSocket,
      agentId: string,
      sessionId: string,
      requestId: string,
    ) => {
      read(s, agentId, sessionId, requestId);
      await ackAll(s, () => doneOf(s, requestId).length > 0, requestId);
      expect(doneOf(s, requestId)[0]).toMatchObject({
        agentId,
        sessionId,
        refused: true,
      });
      expect(framesOf(s, requestId)).toHaveLength(0);
    };
    await refusedRead(sock, agent.id, "no-such-session", "r1");
    // The other agent's conversation is a real file one folder up.
    await refusedRead(sock, agent.id, `../${other.id}/sess-${other.id}`, "r2");
    await refusedRead(sock, agent.id, `../${other.id}/past-a`, "r3");

    const miaSock = await connected(server, mia.rawSessionId, LAZY);
    await refusedRead(miaSock, hidden.id, "past-a", "r4");

    const old = await connected(server, owner.rawSessionId, "");
    await refusedRead(old, agent.id, "past-a", "r5");
  }, 30_000);
});
