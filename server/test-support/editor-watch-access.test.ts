// An editor watch pushes a file's path and change times (editor_external_change,
// editor_file_deleted) to the socket that opened it. It must stop when the
// member who opened it may no longer open that file (agents.openFile's rule),
// and the watch ends then: a later regrant does not bring the pushes back.
//
// In every case an owner watches the same file through a live agent: its push
// shows that the polls ran after the change, so the member's silence is the
// check, not a slow poll. formal/terminals/gaps.test.ts keeps the plain room
// revoke (WATCH_RECHECKS_ACCESS).

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentInfo } from "../../shared/types.ts";
import * as executor from "../routes/executor.ts";
import { getUserByName } from "../users.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
  type TestSocket,
} from "./harness.ts";

type Msg = Record<string, unknown>;

let server: TestServer | null = null;
let restore: (() => void) | null = null;

afterEach(async () => {
  restore?.();
  restore = null;
  await server?.stop();
  server = null;
});

// The watch polls once a second; a deletion is confirmed on the second poll
// that misses the file.
const POLL_WAIT_MS = 2500;
const DELETE_WAIT_MS = 4000;
// Each watch has its own timer: give the member's one more period after the
// owner's push.
const EXTRA_PERIOD_MS = 1200;

async function send(
  srv: TestServer,
  who: SeededIdentity,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return srv.http(path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    rawSessionId: who.rawSessionId,
  });
}

// The first message on the socket that matches, or null after timeoutMs.
async function next(
  sock: TestSocket,
  pred: (m: Msg) => boolean,
  timeoutMs: number,
): Promise<Msg | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = (sock.messages as Msg[]).find(pred);
    if (found) return found;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function connectionOf(sock: TestSocket): Promise<string> {
  const ctx = (await sock.waitFor("session_context")) as {
    context?: { connectionId?: string };
  };
  const id = ctx.context?.connectionId;
  if (!id) throw new Error("no connection id");
  return id;
}

async function spawnAgent(
  srv: TestServer,
  name: string,
  roomId: string,
): Promise<AgentInfo> {
  const a = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
  );
  if (!a) throw new Error("spawn failed");
  return a;
}

function filePath(agentId: string, file: string): string {
  return `/api/agents/${agentId}/file?path=${encodeURIComponent(file)}`;
}

async function open(
  srv: TestServer,
  who: SeededIdentity,
  agentId: string,
  file: string,
  conn: string,
): Promise<Response> {
  return send(srv, who, "GET", filePath(agentId, file), undefined, {
    "X-Isomux-Connection-Id": conn,
  });
}

async function setAccess(
  srv: TestServer,
  owner: SeededIdentity,
  member: SeededIdentity,
  rooms: string[],
): Promise<void> {
  const res = await send(
    srv,
    owner,
    "PUT",
    `/api/users/${encodeURIComponent(member.username)}/access`,
    { allowedRooms: rooms },
  );
  expect(res.status).toBeLessThan(300);
}

// A change the mtime poll sees: new content and an mtime in the future.
let bump = 0;
function change(file: string, text: string): void {
  writeFileSync(file, text);
  bump += 5;
  const later = new Date(Date.now() + bump * 1000);
  utimesSync(file, later, later);
}

// An office with a member granted the first room, an agent there (the
// member's), a second agent there (the owner's), and a file in their folder.
// The member's socket watches the file through the member's agent, the
// owner's socket through the owner's agent.
async function setup() {
  server = await startTestServer();
  const srv = server;
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Mia");
  const room = srv.agentManager.getRooms()[0].id;
  await setAccess(srv, owner, member, [room]);
  const memberAgent = await spawnAgent(srv, "Member watch", room);
  const ownerAgent = await spawnAgent(srv, "Owner watch", room);
  const file = join(srv.workDir, "watched.md");
  writeFileSync(file, "one\n");

  const ownerSock = await srv.connectWs(owner.rawSessionId);
  const ownerConn = await connectionOf(ownerSock);
  const memberSock = await srv.connectWs(member.rawSessionId);
  const memberConn = await connectionOf(memberSock);
  expect((await open(srv, owner, ownerAgent.id, file, ownerConn)).status).toBe(
    200,
  );
  expect(
    (await open(srv, member, memberAgent.id, file, memberConn)).status,
  ).toBe(200);
  return {
    srv,
    owner,
    member,
    room,
    memberAgent,
    ownerAgent,
    file,
    ownerSock,
    memberSock,
  };
}

const pushOf =
  (type: "editor_external_change" | "editor_file_deleted", agentId: string) =>
  (m: Msg) =>
    m.type === type && m.agentId === agentId;

// The member may no longer open the file: the route refuses with this code.
async function expectRefused(
  srv: TestServer,
  member: SeededIdentity,
  agentId: string,
  file: string,
  status: number,
  code: string,
): Promise<void> {
  const sock = await srv.connectWs(member.rawSessionId);
  const res = await open(srv, member, agentId, file, await connectionOf(sock));
  const body = (await res.json()) as { error?: { code?: string } };
  expect({ status: res.status, code: body.error?.code }).toEqual({
    status,
    code,
  });
  sock.close();
}

describe("an editor watch rechecks the member's access before each push", () => {
  it("a member who keeps access gets the change", async () => {
    const t = await setup();
    change(t.file, "two, longer\n");
    expect(
      await next(
        t.ownerSock,
        pushOf("editor_external_change", t.ownerAgent.id),
        POLL_WAIT_MS,
      ),
    ).not.toBeNull();
    const saw = await next(
      t.memberSock,
      pushOf("editor_external_change", t.memberAgent.id),
      EXTRA_PERIOD_MS,
    );
    expect(saw?.path).toBe(t.file);
  }, 15000);

  it("no change push after the agent moves to a room the member lacks", async () => {
    const t = await setup();
    const created = await send(t.srv, t.owner, "POST", "/api/rooms", {
      name: "Elsewhere",
    });
    expect(created.status).toBeLessThan(300);
    const other = ((await created.json()) as { room: { id: string } }).room.id;
    const moved = await send(
      t.srv,
      t.owner,
      "POST",
      `/api/agents/${t.memberAgent.id}/move`,
      { targetRoomId: other },
    );
    expect(moved.status).toBeLessThan(300);
    // The enabling condition: the move took the member's access to the agent.
    await expectRefused(
      t.srv,
      t.member,
      t.memberAgent.id,
      t.file,
      403,
      "forbidden",
    );

    change(t.file, "two, longer\n");
    expect(
      await next(
        t.ownerSock,
        pushOf("editor_external_change", t.ownerAgent.id),
        POLL_WAIT_MS,
      ),
    ).not.toBeNull();
    expect(
      await next(
        t.memberSock,
        pushOf("editor_external_change", t.memberAgent.id),
        EXTRA_PERIOD_MS,
      ),
    ).toBeNull();
  }, 15000);

  it("no change push after the agent is killed", async () => {
    const t = await setup();
    const killed = await send(
      t.srv,
      t.owner,
      "DELETE",
      `/api/agents/${t.memberAgent.id}`,
    );
    expect(killed.status).toBeLessThan(300);
    // The enabling condition: the route no longer finds the agent.
    await expectRefused(
      t.srv,
      t.member,
      t.memberAgent.id,
      t.file,
      403,
      "forbidden",
    );

    change(t.file, "two, longer\n");
    expect(
      await next(
        t.ownerSock,
        pushOf("editor_external_change", t.ownerAgent.id),
        POLL_WAIT_MS,
      ),
    ).not.toBeNull();
    expect(
      await next(
        t.memberSock,
        pushOf("editor_external_change", t.memberAgent.id),
        EXTRA_PERIOD_MS,
      ),
    ).toBeNull();
  }, 15000);

  it("no deletion push after the member's room grant is revoked", async () => {
    const t = await setup();
    await setAccess(t.srv, t.owner, t.member, []);
    await expectRefused(
      t.srv,
      t.member,
      t.memberAgent.id,
      t.file,
      403,
      "forbidden",
    );

    rmSync(t.file);
    expect(
      await next(
        t.ownerSock,
        pushOf("editor_file_deleted", t.ownerAgent.id),
        DELETE_WAIT_MS,
      ),
    ).not.toBeNull();
    expect(
      await next(
        t.memberSock,
        pushOf("editor_file_deleted", t.memberAgent.id),
        EXTRA_PERIOD_MS,
      ),
    ).toBeNull();
  }, 20000);

  it("a refused push ends the watch: a regrant does not bring pushes back", async () => {
    const t = await setup();
    await setAccess(t.srv, t.owner, t.member, []);
    change(t.file, "two, longer\n");
    const first = await next(
      t.ownerSock,
      pushOf("editor_external_change", t.ownerAgent.id),
      POLL_WAIT_MS,
    );
    expect(first).not.toBeNull();
    // The member's watch had its poll and was refused.
    await new Promise((r) => setTimeout(r, EXTRA_PERIOD_MS));

    await setAccess(t.srv, t.owner, t.member, [t.room]);
    // The enabling condition: the member may open the file again (on another
    // socket, so the open does not arm a new watch on the one under test).
    const other = await t.srv.connectWs(t.member.rawSessionId);
    expect(
      (
        await open(
          t.srv,
          t.member,
          t.memberAgent.id,
          t.file,
          await connectionOf(other),
        )
      ).status,
    ).toBe(200);
    other.close();

    const ownerCount = () =>
      (t.ownerSock.messages as Msg[]).filter(
        pushOf("editor_external_change", t.ownerAgent.id),
      ).length;
    change(t.file, "three, longer still\n");
    const started = Date.now();
    while (ownerCount() < 2 && Date.now() - started < POLL_WAIT_MS)
      await new Promise((r) => setTimeout(r, 20));
    expect(ownerCount()).toBe(2);
    expect(
      await next(
        t.memberSock,
        pushOf("editor_external_change", t.memberAgent.id),
        EXTRA_PERIOD_MS,
      ),
    ).toBeNull();
  }, 20000);
  it("a check that throws ends the member's watch and leaves the office up", async () => {
    const t = await setup();
    const memberId = getUserByName(t.member.username)?.id;
    expect(memberId).toBeTruthy();
    // The access check throws for the member only (a lookup that throws, such
    // as a corrupt registry). It runs in the watch's timer, where a throw
    // would end the office process.
    const real = executor.authorizeRoute;
    let thrown = 0;
    const spy = spyOn(executor, "authorizeRoute").mockImplementation(
      (route, identity, params, body, guardDeps) => {
        if (identity.userId === memberId && route.opId === "agents.openFile") {
          thrown++;
          throw new Error("lookup failed");
        }
        return real(route, identity, params, body, guardDeps);
      },
    );
    restore = () => spy.mockRestore();

    change(t.file, "two, longer\n");
    expect(
      await next(
        t.ownerSock,
        pushOf("editor_external_change", t.ownerAgent.id),
        POLL_WAIT_MS,
      ),
    ).not.toBeNull();
    expect(
      await next(
        t.memberSock,
        pushOf("editor_external_change", t.memberAgent.id),
        EXTRA_PERIOD_MS,
      ),
    ).toBeNull();
    // The enabling condition: the member's push reached the check and it
    // threw.
    expect(thrown).toBeGreaterThan(0);
    // The office still answers.
    const res = await send(t.srv, t.owner, "GET", "/api/office/settings");
    expect(res.status).toBe(200);
  }, 15000);
});
