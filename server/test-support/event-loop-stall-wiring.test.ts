// The event-loop stall log's wiring (task 2ece7247), against the real server:
// what the front door, a turn, a session start, a schedule and an office
// WebSocket put in the window of the next stall line, and that every request
// leaves the in-flight set when it is answered. The monitor itself (the
// threshold, the sections, the rate limit) is in server/event-loop-stall.test.ts.
//
// The harness never starts the production monitor. Each test makes its own on
// a fake clock: the ring and the in-flight set are module state, shared with
// the in-process server, so the monitor sees what the real handlers noted.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import { OFFICE_HOST, raw, startFlatOffice } from "./app-host-test-kit.ts";
import { createStallMonitor } from "../event-loop-stall.ts";
import { getUserByName } from "../users.ts";
import type { AgentInfo } from "../../shared/types.ts";

let servers: TestServer[] = [];
afterEach(async () => {
  for (const srv of servers.reverse()) await srv.stop();
  servers = [];
});

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(5);
  }
}

// A monitor on a fake clock. start() is the last on-time check; stall() runs
// one check 300 ms late and returns the line's two sections.
function fakeMonitor() {
  let t = 0;
  const logs: string[] = [];
  const monitor = createStallMonitor(
    {
      now: () => t,
      wallNow: () => Date.UTC(2026, 11, 7, 16) + t,
      cpuUsage: () => ({ user: 0, system: 0 }),
      loadAvg: () => 1,
      rssBytes: () => 1e9,
      busyAgents: () => [],
      log: (line) => logs.push(line),
    },
    { intervalMs: 100, thresholdMs: 200, minLogGapMs: 60_000 },
  );
  return {
    start() {
      monitor.check();
      t += 100;
      monitor.check();
    },
    stall(): { window: string; inFlight: string } {
      t += 400;
      monitor.check();
      monitor.stop();
      expect(logs).toHaveLength(1);
      // "in flight" is the boundary between the two sections (see
      // event-loop-stall.test.ts).
      const at = logs[0].indexOf("in flight");
      expect(at).toBeGreaterThan(-1);
      return { window: logs[0].slice(0, at), inFlight: logs[0].slice(at) };
    },
  };
}

// The first boot in a process is the cold one (about 1.8 s): it runs in the
// hook, so the case's body holds only its own work.
describe("event-loop stall wiring: a turn, a session, a schedule, office sockets", () => {
  let srv: TestServer;
  let seeded: SeededIdentity;
  let agent: AgentInfo;
  beforeAll(async () => {
    srv = await startTestServer();
    seeded = await srv.seedOwner("Morgan");
    const ownerId = getUserByName(seeded.username)!.id;
    const room = srv.agentManager.getRooms()[0].id;
    const spawned = await srv.agentManager.spawn(
      "Probe",
      srv.workDir,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      seeded.username,
      "claude",
      undefined,
      ownerId,
    );
    if (!spawned) throw new Error("spawn failed");
    agent = spawned;
  });
  afterAll(async () => {
    await srv?.stop();
  });

  it("notes the message request, the turn, the session start, a schedule fire and office socket commands", async () => {
    const job = srv.cronjobManager.addCronjob({
      name: "Stall probe",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      cwd: srv.workDir,
      agentType: "claude",
      permissionMode: "bypassPermissions",
      username: seeded.username,
    });
    const ws = await srv.connectWs(seeded.rawSessionId);

    const mon = fakeMonitor();
    mon.start();

    const res = await srv.http(`/api/agents/${agent.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
      rawSessionId: seeded.rawSessionId,
    });
    expect(res.status).toBe(200);
    await waitUntil(
      () => srv.agentManager.getCurrentSessionId(agent.id) !== null,
      "agent session",
    );
    expect(
      srv.cronjobManager.runCronjobNow(job.id, seeded.username),
    ).not.toBeNull();
    // One socket's messages are handled in order, so the pong means the two
    // commands before it were noted.
    ws.send({ type: "Bad Type\n[event-loop] forged" });
    ws.send({ type: "zz_probe_cmd" });
    ws.send({ type: "ping" });
    await ws.waitFor("pong");
    ws.close();

    const { window, inFlight } = mon.stall();
    expect(window).toContain("http POST /api/agents/:id/messages");
    expect(window).toContain(`turn ${agent.id}`);
    expect(window).toContain(`session ${agent.id}`);
    expect(window).toContain(`schedule ${job.id}`);
    expect(window).toContain("ws zz_probe_cmd");
    expect(window).toContain("ws ping");
    expect(window).toContain("ws ?");
    expect(window).not.toContain("Bad Type");
    expect(window).not.toContain("forged");
    // Every request above was answered: no route is in flight.
    expect(inFlight).not.toContain("/api/agents/:id/messages");
    expect(inFlight).not.toMatch(/\b[A-Z]+ \//);
  });
});

describe("event-loop stall wiring: the front door on an office with app hosts", () => {
  it("labels app-host requests without their path, masks office route ids, and ends every request", async () => {
    const srv = await startFlatOffice((s) => servers.push(s));
    const mon = fakeMonitor();
    mon.start();

    // A live label and a malformed one below the domain: both are app hosts.
    await raw(srv.port, {
      host: `hello.${OFFICE_HOST}`,
      path: "/secretpath?k=v",
    });
    await raw(srv.port, {
      host: `under_score.${OFFICE_HOST}`,
      path: "/othersecret",
    });
    // The office host itself is not.
    await raw(srv.port, {
      host: OFFICE_HOST,
      path: "/api/agents/agent-1234/messages?tok=zz",
    });

    const { window, inFlight } = mon.stall();
    expect(window).toContain("http app-host x2");
    expect(window).not.toContain("secret");
    expect(window).toContain("http GET /api/agents/:id/messages");
    expect(window).not.toContain("agent-1234");
    expect(window).not.toContain("tok");
    // Every request above was answered, the app-host ones included.
    expect(inFlight).not.toContain("app-host");
    expect(inFlight).not.toMatch(/\b[A-Z]+ \//);
  });
});
