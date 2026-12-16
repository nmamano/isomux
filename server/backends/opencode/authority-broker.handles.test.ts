import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  OpenCodeAuthorityBroker,
  type OpenCodeAuthorityProcessReaders,
} from "./authority-broker.ts";
import type { ProcessHop } from "./process-identity.ts";

// The turn handle is the agent's, not the transport's (GitHub #113). Text that
// carries it (a schedule prompt the agent wrote, a webhook job's prompt, its
// conversation) stays valid after an idle release, a session swap or an office
// restart. A fake process table puts each call under one of two OpenCode
// servers, so a binding is chosen by the server its turn runs on.

const UID = 501;
const SERVER_A = 100;
const SERVER_B = 110;
const PEER_A = 300;
const PEER_B = 310;

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "isomux-abh-"));
  const socketPath = join(root, "private", "authority.sock");
  const tokens: Array<string | null> = [];
  const upstream = Bun.serve({
    port: 0,
    fetch(request) {
      tokens.push(request.headers.get("authorization"));
      return Response.json({ ok: true });
    },
  });
  const table = new Map<number, ProcessHop>([
    [SERVER_A, { pid: SERVER_A, parentPid: 1, startTicks: "server-a" }],
    [200, { pid: 200, parentPid: SERVER_A, startTicks: "shell-a" }],
    [PEER_A, { pid: PEER_A, parentPid: 200, startTicks: "peer-a" }],
    [SERVER_B, { pid: SERVER_B, parentPid: 1, startTicks: "server-b" }],
    [210, { pid: 210, parentPid: SERVER_B, startTicks: "shell-b" }],
    [PEER_B, { pid: PEER_B, parentPid: 210, startTicks: "peer-b" }],
    // A process of the same user outside both servers' trees.
    [400, { pid: 400, parentPid: 1, startTicks: "outside" }],
  ]);
  const state = {
    peer: { pid: PEER_A, uid: UID } as { pid: number; uid: number } | null,
    accepted: 0,
  };
  const readers: OpenCodeAuthorityProcessReaders = {
    readPeerCredentials: () => {
      state.accepted += 1;
      return state.peer;
    },
    readProcessHop: (pid) => table.get(pid) ?? null,
  };
  const brokers: OpenCodeAuthorityBroker[] = [];
  // A new instance on the same socket stands for an office restart.
  const broker = () => {
    const made = new OpenCodeAuthorityBroker(
      socketPath,
      UID,
      `http://127.0.0.1:${upstream.port}`,
      readers,
    );
    brokers.push(made);
    return made;
  };
  cleanup.push(async () => {
    for (const made of brokers) made.close();
    await upstream.stop(true);
    rmSync(root, { recursive: true, force: true });
  });
  // One office call from `peer` with `handle`: its status, its body, and the
  // token the broker forwarded it with (null when nothing reached upstream).
  const call = async (handle: string, peer = PEER_A, uid = UID) => {
    state.peer = { pid: peer, uid };
    const before = tokens.length;
    const reply = await request(socketPath, handle);
    return {
      ...reply,
      token: tokens.length > before ? tokens.at(-1)! : null,
    };
  };
  return { broker, call, table };
}

async function request(
  socketPath: string,
  handle: string,
): Promise<{ status: number; body: string }> {
  return await new Promise((resolve, reject) => {
    let text = "";
    void Bun.connect({
      unix: socketPath,
      socket: {
        open(socket) {
          socket.write(
            `GET /agents HTTP/1.1\r\nHost: isomux\r\nX-Isomux-Turn: ${handle}\r\n\r\n`,
          );
        },
        data(_socket, chunk) {
          text += chunk.toString();
        },
        close() {
          resolve({
            status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1]),
            body: text.split("\r\n\r\n")[1] ?? "",
          });
        },
        error(_socket, error) {
          reject(error);
        },
      },
    }).catch(reject);
  });
}

describe("an OpenCode agent's turn handle", () => {
  it("still works after its transport is gone, with the new transport's token", async () => {
    const f = fixture();
    const broker = f.broker();
    const first = broker.bind("agent-x", "token-1");
    const written = first.activate(SERVER_A);
    expect((await f.call(written)).token).toBe("Bearer token-1");
    first.deactivate();
    first.unbind();

    // An idle release: the agent's next turn runs on a new transport, with a
    // rotated token and on a new OpenCode server.
    const second = broker.bind("agent-x", "token-2");
    second.activate(SERVER_B);
    const released = await f.call(written, PEER_B);
    expect(released.status).toBe(200);
    expect(released.token).toBe("Bearer token-2");
    second.unbind();
  });

  it("still works after an office restart", async () => {
    const f = fixture();
    const before = f.broker();
    const written = before.bind("agent-x", "token-1").activate(SERVER_A);
    before.close();

    const after = f.broker();
    const binding = after.bind("agent-x", "token-2");
    binding.activate(SERVER_A);
    const restarted = await f.call(written);
    expect(restarted.status).toBe(200);
    expect(restarted.token).toBe("Bearer token-2");
    // The handle the new transport puts in the instructions is the same
    // text, so the agent's system prompt does not change at the restart.
    expect(binding.handle).toBe(written);
  });

  // A session swap: the new transport binds while the old one still closes.
  describe("with two transports of one agent on one server", () => {
    it("serves the newer turn, and the older again when the newer ends first", async () => {
      const f = fixture();
      const broker = f.broker();
      const older = broker.bind("agent-x", "token-1");
      const handle = older.activate(SERVER_A);
      const newer = broker.bind("agent-x", "token-2");
      newer.activate(SERVER_A);
      expect((await f.call(handle)).token).toBe("Bearer token-2");
      newer.deactivate();
      const left = await f.call(handle);
      expect(left.status).toBe(200);
      expect(left.token).toBe("Bearer token-1");
      newer.unbind();
      expect((await f.call(handle)).token).toBe("Bearer token-1");
    });

    it("keeps the newer turn when the older ends first", async () => {
      const f = fixture();
      const broker = f.broker();
      const older = broker.bind("agent-x", "token-1");
      const handle = older.activate(SERVER_A);
      const newer = broker.bind("agent-x", "token-2");
      newer.activate(SERVER_A);
      older.deactivate();
      const left = await f.call(handle);
      expect(left.status).toBe(200);
      expect(left.token).toBe("Bearer token-2");
      older.unbind();
      expect((await f.call(handle)).token).toBe("Bearer token-2");
    });
  });

  it("with two transports on two servers, serves the turn of the server the call runs under", async () => {
    const f = fixture();
    const broker = f.broker();
    const onA = broker.bind("agent-x", "token-a");
    const handle = onA.activate(SERVER_A);
    // Activated last, but on the other server.
    broker.bind("agent-x", "token-b").activate(SERVER_B);
    const underA = await f.call(handle, PEER_A);
    expect(underA.status).toBe(200);
    expect(underA.token).toBe("Bearer token-a");
    const underB = await f.call(handle, PEER_B);
    expect(underB.status).toBe(200);
    expect(underB.token).toBe("Bearer token-b");
    // Each turn counts its own calls (MAX_CALLS_PER_TURN is 32): the calls
    // under B did not use up A's turn.
    for (let index = 0; index < 31; index++)
      expect((await f.call(handle, PEER_A)).status).toBe(200);
    expect((await f.call(handle, PEER_A)).status).toBe(429);
    expect((await f.call(handle, PEER_B)).status).toBe(200);
  });

  it("refuses a handle that is not bound with its own reason, which the process checks still come before", async () => {
    const f = fixture();
    const broker = f.broker();
    const binding = broker.bind("agent-x", "token-1");
    const handle = binding.activate(SERVER_A);
    const stranger = `${handle.slice(0, -1)}${handle.endsWith("A") ? "B" : "A"}`;

    const notBound = await f.call(stranger);
    // No active turn of that handle on the calling server: an inactive
    // binding, and an active one called from outside its server's tree.
    const outside = await f.call(handle, 400);
    binding.deactivate();
    const inactive = await f.call(handle);
    for (const refused of [notBound, outside, inactive]) {
      expect(refused.status).toBe(403);
      expect(refused.token).toBeNull();
    }
    expect(notBound.body).not.toBe(inactive.body);
    expect(outside.body).toBe(inactive.body);

    // A wrong uid and a lost ancestry keep their own reason for any handle.
    const wrongUid = await f.call(stranger, PEER_A, UID + 1);
    expect(wrongUid.status).toBe(403);
    expect(wrongUid.token).toBeNull();
    expect(wrongUid.body).toBe(inactive.body);
    binding.activate(SERVER_A);
    f.table.delete(200);
    const lostKnown = await f.call(handle);
    const lostStranger = await f.call(stranger);
    expect(lostKnown.status).toBe(403);
    expect(lostStranger.body).toBe(lostKnown.body);
    expect(lostKnown.body).not.toBe(inactive.body);
    expect(lostKnown.body).not.toBe(notBound.body);
  });
});
