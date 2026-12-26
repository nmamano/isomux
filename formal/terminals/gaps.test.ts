// Two gap flags of Terminals.tla's conformance block, read off a running
// office (the in-process test server): what the member's socket receives.
// Each flag says what the code does today; when a fix lands, the flag no
// longer matches, this test goes red, and the spec must follow (the gap
// leaves KnownGaps).
//
// FANOUT_CARRIES_RECORDED: a recorded terminal's status frame, as the
// panel's socket receives it, carries the recorded mark.
// WATCH_RECHECKS_ACCESS: an editor watch stops pushing to a member who lost
// access to the agent's room.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  officeAgentHost,
  setOfficeAgentHost,
  type AgentHost,
  type AgentProcess,
} from "../../server/agent-host.ts";
import { setWatchPollMsForTests } from "../../server/file-editor.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "../../server/test-support/harness.ts";
import { parseConformanceBlock, str } from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "Terminals.tla"), "utf8"),
);
const flag = (name: string): string => {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return str(value, name);
};

type Msg = Record<string, unknown>;

let server: TestServer | null = null;
const realHost = officeAgentHost();

const WATCH_POLL_MS = 50;

afterEach(async () => {
  setWatchPollMsForTests();
  setOfficeAgentHost(realHost);
  await server?.stop();
  server = null;
});

async function spawnAgent(srv: TestServer, roomId: string): Promise<AgentInfo> {
  const a = await srv.agentManager.spawn(
    "Gap",
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
  );
  if (!a) throw new Error("spawn failed");
  return a;
}

async function send(
  srv: TestServer,
  rawSessionId: string,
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
    rawSessionId,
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

// A PTY sidecar the test drives: the server writes its start line to stdin,
// and the test writes the sidecar's JSONL lines to stdout.
function fakeSidecar() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let exit!: (code: number) => void;
  const stdin: string[] = [];
  const proc: AgentProcess = {
    pid: 4242,
    stdin: {
      write: (data) => stdin.push(String(data)),
      end: () => {},
    },
    stdout: new ReadableStream<Uint8Array>({ start: (c) => void (out = c) }),
    exited: new Promise<number>((r) => (exit = r)),
    kill: () => {
      try {
        out.close();
      } catch {}
      exit(0);
    },
  };
  return {
    proc,
    stdin,
    line: (msg: object) =>
      out.enqueue(new TextEncoder().encode(JSON.stringify(msg) + "\n")),
  };
}

describe("Terminals.tla gap flags against a running office", () => {
  it("FANOUT_CARRIES_RECORDED: the recorded mark on the panel's status frame", async () => {
    server = await startTestServer();
    const srv = server;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0].id;
    const agent = await spawnAgent(srv, room);
    const current = (await (
      await send(srv, owner.rawSessionId, "GET", "/api/office/settings")
    ).json()) as { version: string };
    const set = await send(
      srv,
      owner.rawSessionId,
      "PUT",
      "/api/office/settings",
      {
        version: current.version,
        recordTerminals: true,
      },
    );
    expect(set.status).toBeLessThan(300);

    const sidecars: ReturnType<typeof fakeSidecar>[] = [];
    const host: AgentHost = {
      ...realHost,
      spawnPipe: () => {
        const s = fakeSidecar();
        sidecars.push(s);
        return s.proc;
      },
    };
    setOfficeAgentHost(host);

    const sock = await srv.connectWs(owner.rawSessionId);
    await sock.waitFor("presence_list");
    sock.send({ type: "terminal_open", agentId: agent.id });
    const started = Date.now();
    while (sidecars.length === 0 && Date.now() - started < 2000)
      await new Promise((r) => setTimeout(r, 10));
    // The enabling conditions: the terminal started on the test's sidecar,
    // and the office records this session.
    expect(sidecars).toHaveLength(1);
    const list = await send(
      srv,
      owner.rawSessionId,
      "GET",
      "/api/terminal-recordings",
    );
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json())).toContain(agent.id);

    sidecars[0].line({ type: "status", process: "bash", shell: true });
    const status = await next(
      sock,
      (m) => m.type === "terminal_status" && m.agentId === agent.id,
      2000,
    );
    expect(status).not.toBeNull();
    const carries = status?.recorded === true;
    expect(carries ? "T" : "F").toBe(flag("FANOUT_CARRIES_RECORDED"));
    sock.close();
  });

  it(
    "WATCH_RECHECKS_ACCESS: an editor watch after the member's room access ends",
    async () => {
      setWatchPollMsForTests(WATCH_POLL_MS);
      server = await startTestServer();
      const srv = server;
      const owner = await srv.seedOwner("Morgan");
      const member = await srv.seedMember("Mia");
      const room = srv.agentManager.getRooms()[0].id;
      const grant = await send(
        srv,
        owner.rawSessionId,
        "PUT",
        `/api/users/${encodeURIComponent(member.username)}/access`,
        { allowedRooms: [room] },
      );
      expect(grant.status).toBeLessThan(300);
      const agent = await spawnAgent(srv, room);
      const file = join(srv.workDir, "watched.md");
      writeFileSync(file, "one\n");
      const path = `/api/agents/${agent.id}/file?path=${encodeURIComponent(file)}`;

      // Both open the file. The owner's watch is the control: its push shows
      // that the polls ran after the change.
      const ownerSock = await srv.connectWs(owner.rawSessionId);
      const ownerConn = await connectionOf(ownerSock);
      const memberSock = await srv.connectWs(member.rawSessionId);
      const memberConn = await connectionOf(memberSock);
      const ownerOpen = await send(
        srv,
        owner.rawSessionId,
        "GET",
        path,
        undefined,
        {
          "X-Isomux-Connection-Id": ownerConn,
        },
      );
      expect(ownerOpen.status).toBe(200);
      const memberOpen = await send(
        srv,
        member.rawSessionId,
        "GET",
        path,
        undefined,
        {
          "X-Isomux-Connection-Id": memberConn,
        },
      );
      expect(memberOpen.status).toBe(200);

      const revoke = await send(
        srv,
        owner.rawSessionId,
        "PUT",
        `/api/users/${encodeURIComponent(member.username)}/access`,
        { allowedRooms: [] },
      );
      expect(revoke.status).toBeLessThan(300);
      // The enabling condition: the member no longer may open the file.
      const again = await send(
        srv,
        member.rawSessionId,
        "GET",
        path,
        undefined,
        {
          "X-Isomux-Connection-Id": memberConn,
        },
      );
      expect(again.status).toBe(403);

      writeFileSync(file, "two, longer\n");
      const later = new Date(Date.now() + 5000);
      utimesSync(file, later, later);
      const isChange = (m: Msg) =>
        m.type === "editor_external_change" && m.agentId === agent.id;
      const ownerSaw = await next(ownerSock, isChange, 2500);
      expect(ownerSaw).not.toBeNull();
      // Each watch has its own timer: give the member's ten more periods.
      const memberSaw = await next(memberSock, isChange, 10 * WATCH_POLL_MS);
      const rechecks = memberSaw === null;
      expect(rechecks ? "T" : "F").toBe(flag("WATCH_RECHECKS_ACCESS"));
      ownerSock.close();
      memberSock.close();
    },
    { timeout: 15000 },
  );
});
