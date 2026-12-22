// The memory and CPU an agent states for its app, over the real routes (task
// 74638432): a registration without them is refused and registers nothing, a
// change reaches the machine, a record from before the fields existed still
// boots, and the memory-limit sign reaches the app's managers only. Which
// values are valid is in server/app-resources.test.ts.
//
// Seam: startTestServer() with the fake supervisor. Zero LLM.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AppListWire, AppWire } from "../../shared/types.ts";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

type Json = Record<string, unknown>;

async function setup() {
  const srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const bot = await srv.agentManager.spawn(
    "AppBot",
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  if (!bot) throw new Error("spawn AppBot returned null");
  const token = mintAgentToken(bot.id, getUserByName("Morgan")!.id);
  return { srv, owner, bot, token };
}

async function send(
  srv: TestServer,
  auth: { bearer: string } | { rawSessionId: string },
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await srv.http(path, {
    method,
    headers: {
      ...("bearer" in auth ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...("rawSessionId" in auth ? { rawSessionId: auth.rawSessionId } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Json | null;
  return {
    status: res.status,
    body: json,
    error: (json?.error as { code?: string; message?: string }) ?? {},
  };
}

const hello = (srv: TestServer, over: Json = {}) => ({
  name: "hello",
  command: "bun run serve.ts",
  cwd: srv.workDir,
  memoryMb: 256,
  cpus: 0.5,
  ...over,
});

const effects = (srv: TestServer) =>
  srv.appSupervisor.calls.filter((c) => !c.startsWith("states:"));

describe("registering an app", () => {
  it("hands the stated limits to the machine, answers with them, and keeps them over a restart", async () => {
    const { srv, owner, token } = await setup();
    const reg = await send(
      srv,
      { bearer: token },
      "POST",
      "/api/apps",
      hello(srv),
    );
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ memoryMb: 256, cpus: 0.5 });
    expect(srv.appSupervisor.installed.get("hello")).toMatchObject({
      memoryMb: 256,
      cpus: 0.5,
    });
    const again = await srv.restart();
    server = again;
    const got = await send(
      again,
      { rawSessionId: owner.rawSessionId },
      "GET",
      "/api/apps/hello",
    );
    expect(got.body).toMatchObject({ memoryMb: 256, cpus: 0.5 });
  });

  it("is refused without them or above the server, says what to send, and registers nothing", async () => {
    const { srv, token } = await setup();
    const full = hello(srv);
    const { memoryMb: _m, ...noMemory } = full;
    const { cpus: _c, ...noCpus } = full;
    for (const body of [
      noMemory,
      noCpus,
      { ...full, memoryMb: 10 ** 9 },
      { ...full, cpus: 10 ** 6 },
    ]) {
      const r = await send(srv, { bearer: token }, "POST", "/api/apps", body);
      expect([r.status, r.error.code]).toEqual([400, "invalid_resources"]);
      expect(r.error.message).toContain("memoryMb");
      expect(r.error.message).toContain("cpus");
    }
    expect(effects(srv)).toEqual([]);
    // The name is still free.
    const ok = await send(srv, { bearer: token }, "POST", "/api/apps", full);
    expect(ok.status).toBe(201);
  });
});

describe("changing an app's limits", () => {
  async function withApp() {
    const t = await setup();
    const reg = await send(
      t.srv,
      { bearer: t.token },
      "POST",
      "/api/apps",
      hello(t.srv),
    );
    expect(reg.status).toBe(201);
    t.srv.appSupervisor.calls.length = 0;
    const patch = (body: unknown) =>
      send(t.srv, { bearer: t.token }, "PATCH", "/api/apps/hello", body);
    return { ...t, patch };
  }

  it("changes each one alone and brings the app onto it; the same value does nothing", async () => {
    const { srv, patch } = await withApp();
    const memory = await patch({ memoryMb: 300 });
    expect(memory.status).toBe(200);
    expect(memory.body).toMatchObject({ memoryMb: 300, cpus: 0.5 });
    expect(effects(srv)).toEqual(["reinstall:hello"]);
    const cpus = await patch({ cpus: 0.75 });
    expect(cpus.body).toMatchObject({ memoryMb: 300, cpus: 0.75 });
    expect(effects(srv)).toEqual(["reinstall:hello", "reinstall:hello"]);
    expect(srv.appSupervisor.installed.get("hello")).toMatchObject({
      memoryMb: 300,
      cpus: 0.75,
    });
    const same = await patch({ memoryMb: 300, cpus: 0.75 });
    expect(same.status).toBe(200);
    expect(effects(srv)).toHaveLength(2);
  });

  it("refuses a bad value or null, and changes nothing", async () => {
    const { srv, token, patch } = await withApp();
    for (const body of [
      { memoryMb: 10 ** 9 },
      { memoryMb: null },
      { cpus: 0 },
      { cpus: null },
      // One good field does not carry a bad one, nor another change.
      { memoryMb: 300, cpus: 10 ** 6, command: "bun run other.ts" },
    ]) {
      const r = await patch(body);
      expect([body, r.status, r.error.code]).toEqual([
        body,
        400,
        "invalid_resources",
      ]);
    }
    const got = await send(srv, { bearer: token }, "GET", "/api/apps/hello");
    expect(got.body).toMatchObject({
      memoryMb: 256,
      cpus: 0.5,
      command: "bun run serve.ts",
    });
    expect(effects(srv)).toEqual([]);
  });
});

describe("a record whose limits this server would refuse", () => {
  // Rewrites the stored record, as an older release or a bigger server left it.
  async function booted(change: (app: Json) => void) {
    const t = await setup();
    const reg = await send(
      t.srv,
      { bearer: t.token },
      "POST",
      "/api/apps",
      hello(t.srv),
    );
    expect(reg.status).toBe(201);
    const path = join(t.srv.stateRoot, "apps", "apps.json");
    const file = JSON.parse(readFileSync(path, "utf8")) as { apps: Json[] };
    change(file.apps[0]);
    writeFileSync(path, JSON.stringify(file));
    const srv = await t.srv.restart();
    server = srv;
    const auth = { rawSessionId: t.owner.rawSessionId };
    return {
      srv,
      get: () => send(srv, auth, "GET", "/api/apps/hello"),
      patch: (body: unknown) =>
        send(srv, auth, "PATCH", "/api/apps/hello", body),
    };
  }

  it("with none boots, is shown without them, and can get them one at a time", async () => {
    const t = await booted((app) => {
      delete app.memoryMb;
      delete app.cpus;
    });
    const got = await t.get();
    expect([got.status, got.body?.state]).toEqual([200, "running"]);
    expect(got.body).not.toHaveProperty("memoryMb");
    expect(got.body).not.toHaveProperty("cpus");
    // A change of something else asks for no limits.
    expect((await t.patch({ description: "old" })).status).toBe(200);
    const patched = await t.patch({ memoryMb: 300 });
    expect([patched.status, patched.body?.memoryMb]).toEqual([200, 300]);
    expect(patched.body).not.toHaveProperty("cpus");
  });

  it("with more than the server has boots, and still takes another change", async () => {
    const t = await booted((app) => {
      app.memoryMb = 10 ** 9;
      app.cpus = 10 ** 6;
    });
    const got = await t.get();
    expect([got.status, got.body?.memoryMb]).toEqual([200, 10 ** 9]);
    const patched = await t.patch({ description: "moved" });
    expect([patched.status, patched.body?.description]).toEqual([200, "moved"]);
  });
});

describe("the sign that an app reached its memory limit", () => {
  const upserts = (s: TestSocket) =>
    s.messages
      .filter((m) => (m as { type?: string }).type === "app_upserted")
      .map((m) => (m as { app: AppListWire }).app);
  async function until(what: string, done: () => boolean) {
    const end = Date.now() + 3000;
    while (!done()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await Bun.sleep(10);
    }
  }

  it("reaches the app's manager, and no viewer by the list or a frame", async () => {
    const { srv, owner, bot, token } = await setup();
    const room = srv.agentManager.createRoom("Target");
    const viewer = await srv.seedMember("Viewer");
    // Only the room the app's agent moves to: no sight of the app yet.
    expect(
      updateUserById(getUserByName("Viewer")!.id, { allowedRooms: [room] }).ok,
    ).toBe(true);
    const reg = await send(
      srv,
      { bearer: token },
      "POST",
      "/api/apps",
      hello(srv),
    );
    expect(reg.status).toBe(201);
    const hit = { limitMb: 256, stopped: false, stalledSeconds: 45 } as const;
    srv.appSupervisor.setRuntime("hello", {
      state: "running",
      restartCount: 7,
      memoryLimitHit: hit,
    });
    const asOwner = { rawSessionId: owner.rawSessionId };
    const got = await send(srv, asOwner, "GET", "/api/apps/hello");
    expect((got.body as unknown as AppWire).memoryLimitHit).toEqual(hit);

    // The other builder of the wire (office-access-policy.ts) writes to a
    // person who starts to see the app.
    const viewerSocket = await srv.connectWs(viewer.rawSessionId);
    const moved = await send(
      srv,
      asOwner,
      "POST",
      `/api/agents/${bot.id}/move`,
      { targetRoomId: room },
    );
    expect(moved.status).toBe(200);
    await until("the viewer's frame", () => upserts(viewerSocket).length > 0);

    const listed = await send(
      srv,
      { rawSessionId: viewer.rawSessionId },
      "GET",
      "/api/apps",
    );
    for (const shown of [
      upserts(viewerSocket)[0],
      (listed.body as unknown as Json[])[0],
    ]) {
      // The app is there, with what a viewer may see of its state.
      expect(shown).toMatchObject({ name: "hello", restartCount: 7 });
      for (const field of ["memoryLimitHit", "memoryMb", "cpus"])
        expect(shown).not.toHaveProperty(field);
    }
  });
});
