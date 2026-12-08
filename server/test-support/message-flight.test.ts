// The office view flies an envelope between two desks when one agent messages
// another (task 57e942cd). The server tells the browsers with a live frame,
// agent_message_flight { fromAgentId, toAgentId }: ids only, sent only when
// both agents are in one room, to the sessions that see that room. It is not
// a log frame, so a socket that loads chats when they open (every browser)
// gets it for agents whose chat it never loaded.
//
// Drives the real HTTP server, auth, WebSocket fan-out and room access.

import { afterEach, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import {
  LOGS_ON_OPEN_WS_PARAM,
  LOGS_ON_OPEN_WS_VALUE,
} from "../../shared/log-stream.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(5);
  }
}

const FLIGHT = "agent_message_flight";
type Frame = { type?: string; fromAgentId?: string; toAgentId?: string };
const flights = (messages: unknown[]) =>
  (messages as Frame[]).filter((m) => m.type === FLIGHT);
const pair = (m: Frame) => `${m.fromAgentId}->${m.toAgentId}`;

it("a send between two agents of one room reaches the sessions that see the room, ids only; other sends emit nothing", async () => {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "missing",
      session: {
        onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
      },
    }),
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const ownerId = getUserByName(owner.username)!.id;
  const roomA = srv.agentManager.getRooms()[0].id;
  const roomB = srv.agentManager.createRoom("Room B");
  const inA = await srv.seedMember("Mia");
  updateUserById(getUserByName("Mia")!.id, { allowedRooms: [roomA] });
  const inB = await srv.seedMember("Leo");
  updateUserById(getUserByName("Leo")!.id, { allowedRooms: [roomB] });

  const spawn = async (name: string, roomId: string) => {
    const a = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      undefined,
      undefined,
      roomId,
      undefined,
      undefined,
      undefined,
      owner.username,
      "claude",
      undefined,
      ownerId,
    );
    if (!a) throw new Error(`spawn ${name} failed`);
    return a;
  };
  const sender = await spawn("Sender", roomA);
  const receiver = await spawn("Receiver", roomA);
  const away = await spawn("Away", roomB);

  // Every browser loads chats when they open; none of these opens a chat.
  const query = `${LOGS_ON_OPEN_WS_PARAM}=${LOGS_ON_OPEN_WS_VALUE}`;
  const sockets = {
    owner: await srv.connectWs(owner.rawSessionId, { query }),
    inA: await srv.connectWs(inA.rawSessionId, { query }),
    inB: await srv.connectWs(inB.rawSessionId, { query }),
  };
  for (const s of Object.values(sockets)) await s.waitFor("full_state");

  // A send that emits nothing is followed by one that does, so "nothing" is
  // read after a frame that came later on the same socket.
  const send = (from: string, to: string) =>
    srv.agentManager.addAgentOutbound(from, to, "a message", {
      messageId: crypto.randomUUID(),
    });
  send(sender.id, away.id); // across rooms
  send(sender.id, sender.id); // to itself
  send(sender.id, "agent-0000000000000-ghost"); // to no agent
  send(sender.id, receiver.id);
  await waitUntil(
    () =>
      flights(sockets.owner.messages).length > 0 &&
      flights(sockets.inA.messages).length > 0,
    "the same-room flight",
  );
  // A scheduled message records its send at fire time with the same call.
  srv.agentManager.addAgentOutbound(receiver.id, sender.id, "later", {
    scheduledMessageId: "sm-1",
    scheduledFor: Date.now(),
  });
  // A live send through the API, as an agent's curl does.
  const res = await srv.http(`/api/agents/${sender.id}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${mintAgentToken(receiver.id, ownerId)}`,
    },
    body: JSON.stringify({ text: "through the API" }),
  });
  expect(res.status).toBe(200);
  await waitUntil(
    () =>
      flights(sockets.owner.messages).length >= 3 &&
      flights(sockets.inA.messages).length >= 3,
    "the scheduled and the API flights",
  );

  const expected = [
    `${sender.id}->${receiver.id}`,
    `${receiver.id}->${sender.id}`,
    `${receiver.id}->${sender.id}`,
  ];
  expect(flights(sockets.owner.messages).map(pair)).toEqual(expected);
  expect(flights(sockets.inA.messages).map(pair)).toEqual(expected);
  // Ids only: no text, no names, no entry.
  expect(flights(sockets.owner.messages)[0]).toEqual({
    type: FLIGHT,
    fromAgentId: sender.id,
    toAgentId: receiver.id,
  });
  // A session without the room gets none of them. Leo's socket is live: it
  // gets the agent_updated frames of its own room's agent.
  srv.agentManager.renameManager(ownerId, "Morgan Renamed");
  await waitUntil(
    () =>
      (sockets.inB.messages as Frame[]).some((m) => m.type === "agent_updated"),
    "Leo's socket is live",
  );
  expect(flights(sockets.inB.messages)).toEqual([]);
  for (const s of Object.values(sockets)) s.close();
});
