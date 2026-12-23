// PATCH of an app on the REST surface. Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { mintAgentToken, mintRunToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AppWire } from "../../shared/contract-shapes.ts";
import type { AppListWire } from "../../shared/types.ts";
import { api, body, errCode, spawnAgent } from "./routes-apps-fixture.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

// PATCH is the verb that keeps a mistyped command from costing an app its
// address and its data,
// so what it must NOT do matters as much as what it does: it must not rename an
// app, must not move its port, must not bounce a running process over a
// description edit, and must not report a failed unit rewrite as a plain
// success when the record has in fact already changed.
describe("routes/apps REST: updating an app", () => {
  // One registered, running app owned by an agent, plus the pieces a test needs
  // to talk to it.
  async function withApp(name = "hello", over: Record<string, unknown> = {}) {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, name, over),
    });
    expect(reg.status).toBe(201);
    srv.appSupervisor.calls.length = 0; // only the PATCH's calls from here
    return { srv, token, owner, app: reg.body as AppWire };
  }

  const patch = (
    srv: TestServer,
    name: string,
    body: unknown,
    bearer: string,
  ) => api(srv, `/api/apps/${name}`, { method: "PATCH", bearer, body });

  it("changes the command and brings the running app onto it", async () => {
    const { srv, token, app } = await withApp();

    const r = await patch(srv, "hello", { command: "bun run other.ts" }, token);
    expect(r.status).toBe(200);
    const updated = r.body as AppWire;
    expect(updated.command).toBe("bun run other.ts");
    // Identity untouched, which is the whole contract of this route.
    expect(updated.name).toBe(app.name);
    expect(updated.port).toBe(app.port);
    expect(updated.dataDir).toBe(app.dataDir);
    expect(updated.createdAt).toBe(app.createdAt);
    // The machine was told.
    expect(srv.appSupervisor.calls).toContain("reinstall:hello");
    expect(updated.state).toBe("running");
    // And it stuck: a fresh GET agrees.
    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect((got.body as AppWire).command).toBe("bun run other.ts");
  });

  it("leaves systemd alone for a description-only change", async () => {
    const { srv, token } = await withApp("hello", { description: "before" });

    const r = await patch(srv, "hello", { description: "after" }, token);
    expect(r.status).toBe(200);
    expect((r.body as AppWire).description).toBe("after");
    // Not a single supervisor call beyond the state read the response needs.
    // Editing a blurb must never bounce a running process.
    expect(
      srv.appSupervisor.calls.filter((c) => !c.startsWith("states:")),
    ).toEqual([]);
  });

  it('removes a description with null, and keeps an empty one with ""', async () => {
    const { srv, token } = await withApp("hello", { description: "before" });

    const emptied = await patch(srv, "hello", { description: "" }, token);
    expect((emptied.body as AppWire).description).toBe("");

    const cleared = await patch(srv, "hello", { description: null }, token);
    expect((cleared.body as AppWire).description).toBeUndefined();
    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect((got.body as AppWire).description).toBeUndefined();
  });

  it("does not touch systemd when the patch changes nothing that runs", async () => {
    const { srv, token, app } = await withApp();

    // Same command it already had. Nothing to reinstall, so nothing is
    // restarted - an idempotent PATCH must not be a way to bounce an app.
    const r = await patch(srv, "hello", { command: app.command }, token);
    expect(r.status).toBe(200);
    expect(srv.appSupervisor.calls).not.toContain("reinstall:hello");
  });

  it("refuses a rename or a port move, and changes nothing", async () => {
    const { srv, token, app } = await withApp();

    const bad = [
      { name: "goodbye" },
      { port: app.port + 1 },
      // Malformed is refused too, not quietly ignored. Presence is what
      // triggers the check: if it were a type test, each of these would slide
      // past as "not a rename" and the app would be updated anyway.
      { name: 7 },
      { name: null },
      { port: "21001" },
      { port: null },
    ];
    for (const attempt of bad) {
      const r = await patch(srv, "hello", { ...attempt, command: "x" }, token);
      expect(r.status).toBe(400);
      expect(errCode(r)).toBe("invalid_request");
    }
    // Refused BEFORE the registry write: the command it came with is intact.
    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect((got.body as AppWire).command).toBe(app.command);
  });

  it("accepts a body that echoes the app's own name and port back", async () => {
    const { srv, token, app } = await withApp();
    // The obvious way to use this route is GET, edit one field, PATCH the
    // object back - and that body carries name and port. Rejecting it would
    // punish the natural pattern for asking for nothing.
    const r = await patch(
      srv,
      "hello",
      { ...app, command: "bun run other.ts" },
      token,
    );
    expect(r.status).toBe(200);
    expect((r.body as AppWire).command).toBe("bun run other.ts");
  });

  it("reassigns messages only to a live agent the app owner can access", async () => {
    const srv = await startTestServer();
    server = srv;
    const officeOwner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const aliceId = getUserByName("Alice")!.id;
    const creator = await spawnAgent(srv, "Creator");
    expect(updateUserById(aliceId, { allowedRooms: [creator.roomId] }).ok).toBe(
      true,
    );
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(creator.id, aliceId),
      body: body(srv, "alice-alerts"),
    });

    const hiddenRoomId = srv.agentManager.createRoom("Hidden target room");
    const hiddenTarget = await spawnAgent(srv, "HiddenTarget", hiddenRoomId);
    const denied = await api(srv, "/api/apps/alice-alerts", {
      method: "PATCH",
      rawSessionId: officeOwner.rawSessionId,
      body: { messageTargetAgentId: hiddenTarget.id },
    });
    expect(denied.status).toBe(403);
    expect(errCode(denied)).toBe("forbidden");

    expect(
      updateUserById(aliceId, { allowedRooms: [creator.roomId, hiddenRoomId] })
        .ok,
    ).toBe(true);
    const allowed = await api(srv, "/api/apps/alice-alerts", {
      method: "PATCH",
      rawSessionId: alice.rawSessionId,
      body: { messageTargetAgentId: hiddenTarget.id },
    });
    expect(allowed.status).toBe(200);
    expect((allowed.body as AppWire).messageTargetAgentId).toBe(
      hiddenTarget.id,
    );

    for (const messageTargetAgentId of ["", "../agent", null, 7]) {
      const invalid = await api(srv, "/api/apps/alice-alerts", {
        method: "PATCH",
        rawSessionId: alice.rawSessionId,
        body: { messageTargetAgentId },
      });
      expect(invalid.status).toBe(400);
    }
  });

  it("retargeting does not move the app's viewer set", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const viewer = await srv.seedMember("Viewer");
    const ownerId = getUserByName("Morgan")!.id;
    const viewerId = getUserByName("Viewer")!.id;
    const creator = await spawnAgent(srv, "Creator");
    expect(
      updateUserById(viewerId, { allowedRooms: [creator.roomId] }).ok,
    ).toBe(true);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(creator.id, ownerId),
      body: body(srv, "visible-alerts"),
    });
    const otherRoomId = srv.agentManager.createRoom("Other room");
    const target = await spawnAgent(srv, "Target", otherRoomId);

    const retargeted = await api(srv, "/api/apps/visible-alerts", {
      method: "PATCH",
      rawSessionId: owner.rawSessionId,
      body: { messageTargetAgentId: target.id },
    });
    expect(retargeted.status).toBe(200);

    const viewerList = await api(srv, "/api/apps", {
      rawSessionId: viewer.rawSessionId,
    });
    expect((viewerList.body as AppListWire[]).map((app) => app.name)).toEqual([
      "visible-alerts",
    ]);
    expect(
      (viewerList.body as Record<string, unknown>[])[0],
    ).not.toHaveProperty("messageTargetAgentId");
  });

  it("applies register's validation to the fields it changes", async () => {
    const { srv, token, app } = await withApp();

    const refusals: [unknown, string][] = [
      [{ command: 42 }, "invalid_command"],
      [{ command: "   " }, "invalid_command"],
      [{ cwd: "" }, "invalid_cwd"],
      [{ cwd: "/nope/definitely/not/here" }, "invalid_cwd"],
      [{ description: 7 }, "invalid_description"],
      [{ description: "d".repeat(201) }, "invalid_description"],
    ];
    for (const [patchBody, code] of refusals) {
      const r = await patch(srv, "hello", patchBody, token);
      expect(r.status).toBe(400);
      expect(errCode(r)).toBe(code);
    }
    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect((got.body as AppWire).command).toBe(app.command);
    expect(srv.appSupervisor.calls).not.toContain("reinstall:hello");
  });

  it("expands ~ in a patched cwd, the same as registration does", async () => {
    const { srv, token } = await withApp();
    const r = await patch(srv, "hello", { cwd: "~" }, token);
    expect(r.status).toBe(200);
    expect((r.body as AppWire).cwd.startsWith("/")).toBe(true);
  });

  it("still answers 200 when the unit rewrite fails, and says why", async () => {
    const { srv, token } = await withApp();
    srv.appSupervisor.failReinstall =
      "the app's files were updated but systemd could not be asked whether it was running";

    const r = await patch(srv, "hello", { command: "bun run other.ts" }, token);
    // NOT a 500: the record really did change, and a status saying otherwise
    // would describe an update that did not happen. The failure rides on the
    // body instead.
    expect(r.status).toBe(200);
    const updated = r.body as AppWire;
    expect(updated.command).toBe("bun run other.ts");
    expect(updated.startError).toContain("could not be asked");
    // The registry kept the change, so a retry (or a restart) can finish it.
    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect((got.body as AppWire).command).toBe("bun run other.ts");
  });

  it("is app:write and owner-scoped, like every other change to an app", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const bob = await srv.seedMember("Bob");
    const aliceId = getUserByName("Alice")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, aliceId),
      body: body(srv, "alice-app"),
    });

    // A different member: denied.
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          method: "PATCH",
          rawSessionId: bob.rawSessionId,
          body: { command: "bun run mine.ts" },
        })
      ).status,
    ).toBe(403);
    // A cron run holds neither app capability, so its token cannot either.
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          method: "PATCH",
          bearer: mintRunToken("job-1", "run-1", aliceId),
          body: { command: "bun run mine.ts" },
        })
      ).status,
    ).toBe(403);
    // The owner of record and an office owner both can.
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          method: "PATCH",
          rawSessionId: alice.rawSessionId,
          body: { description: "mine" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          method: "PATCH",
          rawSessionId: owner.rawSessionId,
          body: { description: "seen by the office owner" },
        })
      ).status,
    ).toBe(200);
  });
});
