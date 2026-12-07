// Task c7917a93: the server stalled for seconds about once a minute. Each
// agent update re-checked every browser-extension connection, and the
// re-check read the whole agent roster once per agent. One usage reading
// updates every agent of the account at once, so one reading cost millions
// of roster copies. Now a synchronous burst of agent updates re-checks the
// connections once, in a microtask, and the extension lists agents by id.
//
// T1 seam tier: the real office (startTestServer) with its real event
// fan-out and extension service; renameManager is the burst (one
// agent_updated per agent of the member, in one synchronous loop).

import { afterEach, expect, it, spyOn } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { extensionService } from "../office-managers.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const AGENTS = 4;

async function spawnFor(srv: TestServer, name: string, userId: string) {
  const roomId = srv.agentManager.getRooms()[0].id;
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
    undefined,
    userId,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

it("a burst of agent updates re-checks the extension connections once, before the next timer", async () => {
  server = await startTestServer();
  const srv = server;
  const ids: string[] = [];
  for (let i = 0; i < AGENTS; i++)
    ids.push((await spawnFor(srv, `Burst ${i}`, "u-burst")).id);
  const agents = () =>
    srv.agentManager.getAllAgents().filter((a) => a.userId === "u-burst");
  expect(agents()).toHaveLength(AGENTS);

  const service = extensionService!;
  const spy = spyOn(service, "revalidate");
  try {
    await new Promise((r) => setTimeout(r, 0));
    spy.mockClear();
    let atTimer = -1;
    const timer = new Promise<void>((resolve) =>
      setTimeout(() => {
        atTimer = spy.mock.calls.length;
        resolve();
      }, 0),
    );
    srv.agentManager.renameManager("u-burst", "Renamed Manager");
    // The burst happened: every agent of the member has the new name.
    expect(agents().map((a) => a.manager)).toEqual(
      ids.map(() => "Renamed Manager"),
    );
    // Not one re-check per update, and not yet.
    expect(spy.mock.calls.length).toBe(0);
    await Promise.resolve();
    expect(spy.mock.calls.length).toBe(1);
    await timer;
    expect(atTimer).toBe(1);
  } finally {
    spy.mockRestore();
  }
});

it("agentIds lists the live agents by id", async () => {
  server = await startTestServer();
  const srv = server;
  const a = await spawnFor(srv, "Listed A", "u-ids");
  const b = await spawnFor(srv, "Listed B", "u-ids");
  const roster = () => srv.agentManager.getAllAgents().map((x) => x.id);
  expect([...srv.agentManager.agentIds()].sort()).toEqual(roster().sort());
  expect(srv.agentManager.agentIds()).toEqual(
    expect.arrayContaining([a.id, b.id]),
  );
  await srv.agentManager.kill(a.id);
  expect(srv.agentManager.agentIds()).not.toContain(a.id);
  expect([...srv.agentManager.agentIds()].sort()).toEqual(roster().sort());
});
