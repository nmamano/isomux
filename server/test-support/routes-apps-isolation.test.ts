// While an app moves into or out of its sandbox, no request may start, stop,
// change or delete it: a second hand could start the plain unit under a record
// that already says isolated. Seam: startTestServer(). Zero LLM.

import { afterEach, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isolationChanging, setAppIsolated } from "../app-isolation.ts";
import { setIsolationHost } from "../app-isolation-host.ts";
import { appRegistry } from "../app-registry.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { api, body, errCode, spawnAgent } from "./routes-apps-fixture.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

// A switch that waits on its check until the test lets it go.
function heldSwitch(srv: TestServer, name: string) {
  let release = (_reason: string | null) => {};
  const unused = () => {
    throw new Error("the switch went past its check");
  };
  const done = setAppIsolated(
    {
      registry: appRegistry,
      tokens: { mint: unused, revoke: unused },
      supervisor: srv.appSupervisor,
      refusal: () => new Promise((ok) => (release = ok)),
      refuseStart: unused,
      sleep: () => Promise.resolve(),
      now: () => 0,
    },
    name,
    true,
  );
  expect(isolationChanging(name)).toBe(true);
  return { done, release: (reason: string) => release(reason) };
}

it("routes/apps: every change of an app is refused while it switches", async () => {
  const srv = await startTestServer();
  server = srv;
  await srv.seedOwner("Morgan");
  const ownerId = getUserByName("Morgan")!.id;
  const bot = await spawnAgent(srv, "AppBot");
  const other = await spawnAgent(srv, "OtherBot");
  const bearer = mintAgentToken(bot.id, ownerId);
  const call = (path: string, method: string, json?: unknown) =>
    api(srv, `/api/apps/${path}`, { method, bearer, body: json });
  for (const name of ["hello", "calm"])
    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer,
          body: body(srv, name),
        })
      ).status,
    ).toBe(201);

  const switching = heldSwitch(srv, "hello");
  const calls = srv.appSupervisor.calls.length;
  const stored = JSON.stringify(appRegistry.get("hello"));

  const changes: [string, string, unknown?][] = [
    ["start", "POST", {}],
    ["stop", "POST", {}],
    ["restart", "POST", {}],
    ["archive", "POST", {}],
    ["", "PATCH", { command: "bun run other.ts" }],
    ["", "PATCH", { agentId: other.id }],
    ["", "DELETE"],
  ];
  for (const [verb, method, json] of changes) {
    const answer = await call(`hello${verb ? `/${verb}` : ""}`, method, json);
    expect([method, verb, answer.status, errCode(answer)]).toEqual([
      method,
      verb,
      409,
      "app_changing",
    ]);
  }
  expect(JSON.stringify(appRegistry.get("hello"))).toBe(stored);
  expect(
    srv.appSupervisor.calls
      .slice(calls)
      .filter((c) => !c.startsWith("states:")),
  ).toEqual([]);

  // Reading it still works, and so does another app.
  expect((await call("hello", "GET")).status).toBe(200);
  expect((await call("calm/restart", "POST", {})).status).toBe(200);

  switching.release("not here");
  expect((await switching.done).ok).toBe(false);
  expect((await call("hello/restart", "POST", {})).status).toBe(200);
});

// The owner decides which OS user runs an app. The office itself moves apps
// here, so the routes above do not see it.
it("a manager change leaves an app that switches with its owner, and moves the others", async () => {
  const srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  await srv.seedMember("Casey");
  const ownerId = getUserByName("Morgan")!.id;
  const caseyId = getUserByName("Casey")!.id;
  const bot = await spawnAgent(srv, "AppBot");
  const giveTo = async (userId: string) =>
    expect(
      (
        await api(srv, `/api/agents/${bot.id}/manager`, {
          method: "PUT",
          rawSessionId: owner.rawSessionId,
          body: { userId },
        })
      ).status,
    ).toBe(200);
  await giveTo(ownerId);
  const bearer = mintAgentToken(bot.id, ownerId);
  for (const name of ["hello", "calm"])
    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer,
          body: body(srv, name),
        })
      ).status,
    ).toBe(201);
  const switching = heldSwitch(srv, "hello");
  await giveTo(caseyId);
  expect(["hello", "calm"].map((n) => appRegistry.get(n)?.userId)).toEqual([
    ownerId,
    caseyId,
  ]);
  switching.release("not here");
  expect((await switching.done).ok).toBe(false);
});

// The record would name a folder that every later start refuses.
it("an isolated app cannot move to a folder that holds an agent's", async () => {
  const srv = await startTestServer();
  server = srv;
  await srv.seedOwner("Morgan");
  const bot = await spawnAgent(srv, "AppBot");
  const bearer = mintAgentToken(bot.id, getUserByName("Morgan")!.id);
  const folder = (name: string) => {
    const path = join(srv.workDir, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const [site, other, shared] = ["site", "other", "shared"].map(folder);
  setIsolationHost({
    platform: "linux",
    inContainer: false,
    ownerHasOsUser: () => false,
    program: (name) => `/usr/bin/${name}`,
    bwrapVersion: () => "0.9.0",
    office: () => ({
      home: srv.workDir,
      stateRoot: "/office-state",
      agentFolders: [join(shared, "agent")],
      apps: [],
    }),
    realPath: (path) => path,
    probe: () => Promise.resolve(null),
  });
  expect(
    (
      await api(srv, "/api/apps", {
        method: "POST",
        bearer,
        body: body(srv, "hello", { cwd: site }),
      })
    ).status,
  ).toBe(201);
  const move = async (cwd: string) =>
    (
      await api(srv, "/api/apps/hello", {
        method: "PATCH",
        bearer,
        body: { cwd },
      })
    ).status;
  // A plain app may.
  expect(await move(shared)).toBe(200);
  expect(await move(site)).toBe(200);
  appRegistry.update("hello", { isolated: true });
  expect(await move(shared)).toBe(422);
  expect(appRegistry.get("hello")?.cwd).toBe(site);
  expect(await move(other)).toBe(200);
});
