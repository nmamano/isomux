// Who can see, delete and move an app on the REST surface, and which member's
// browser hears of each change. Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AppWire } from "../../shared/contract-shapes.ts";
import type { AppListWire, AppRecord } from "../../shared/types.ts";
import { api, body, errCode, spawnAgent } from "./routes-apps-fixture.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

describe("routes/apps REST: who can see and delete an app", () => {
  it("another member cannot read or delete it; its owner and an office owner can", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const bob = await srv.seedMember("Bob");
    const aliceId = getUserByName("Alice")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const aliceToken = mintAgentToken(bot.id, aliceId);

    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer: aliceToken,
          body: body(srv, "alice-app"),
        })
      ).status,
    ).toBe(201);

    // Owner of record.
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          rawSessionId: alice.rawSessionId,
        })
      ).status,
    ).toBe(200);
    // Office owner reaches every app (the cronjob rule).
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          rawSessionId: owner.rawSessionId,
        })
      ).status,
    ).toBe(200);
    // A different member: denied on read AND on delete.
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          rawSessionId: bob.rawSessionId,
        })
      ).status,
    ).toBe(403);
    const bobDelete = await api(srv, "/api/apps/alice-app", {
      method: "DELETE",
      rawSessionId: bob.rawSessionId,
    });
    expect(bobDelete.status).toBe(403);
    // ...and the app is untouched.
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          rawSessionId: alice.rawSessionId,
        })
      ).status,
    ).toBe(200);
  });

  it("list gives room viewers a launch-only row while management stays owner-only", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const bob = await srv.seedMember("Bob");
    const aliceId = getUserByName("Alice")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const bobRecord = getUserByName("Bob")!;
    expect(
      updateUserById(bobRecord.id, { allowedRooms: [bot.roomId] }).ok,
    ).toBe(true);

    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, aliceId),
      body: body(srv, "alice-app"),
    });
    await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: body(srv, "morgan-app"),
    });

    const aliceList = await api(srv, "/api/apps", {
      rawSessionId: alice.rawSessionId,
    });
    expect((aliceList.body as AppWire[]).map((a) => a.name)).toEqual([
      "alice-app",
    ]);
    const bobList = await api(srv, "/api/apps", {
      rawSessionId: bob.rawSessionId,
    });
    expect(bobList.body).toEqual([
      expect.objectContaining({
        name: "alice-app",
        createdByAgentId: bot.id,
        createdAt: expect.any(Number),
        canManage: false,
      }),
    ]);
    const bobRow = (bobList.body as Record<string, unknown>[])[0];
    for (const privateField of ["command", "cwd", "dataDir", "createdBy"]) {
      expect(bobRow).not.toHaveProperty(privateField);
    }
    expect(
      (
        await api(srv, "/api/apps/alice-app", {
          rawSessionId: bob.rawSessionId,
        })
      ).status,
    ).toBe(403);
    const ownerList = await api(srv, "/api/apps", {
      rawSessionId: owner.rawSessionId,
    });
    expect((ownerList.body as AppWire[]).map((a) => a.name).sort()).toEqual([
      "alice-app",
      "morgan-app",
    ]);
    const ownerAgent = await spawnAgent(srv, "OwnerBot");
    const ownerId = getUserByName("Morgan")!.id;
    const ownerAgentToken = mintAgentToken(ownerAgent.id, ownerId);
    const ownerAgentList = await api(srv, "/api/apps", {
      bearer: ownerAgentToken,
    });
    expect(
      (ownerAgentList.body as AppWire[]).map((a) => a.name).sort(),
    ).toEqual(["alice-app", "morgan-app"]);
    const foreignRow = (ownerAgentList.body as AppWire[]).find(
      (app) => app.name === "alice-app",
    )!;
    expect(foreignRow.command).toBe("bun run serve.ts");
    expect(foreignRow.cwd).toBe(srv.workDir);

    const ownerAgentControl = await api(srv, "/api/apps/alice-app", {
      method: "PATCH",
      bearer: ownerAgentToken,
      body: { description: "managed by the owner's agent" },
    });
    expect(ownerAgentControl.status).toBe(200);

    const memberAgentControl = await api(srv, "/api/apps/morgan-app", {
      method: "PATCH",
      bearer: mintAgentToken(bot.id, aliceId),
      body: { description: "must stay blocked" },
    });
    expect(memberAgentControl.status).toBe(403);

    const ownerApiToken = await api(srv, "/api/me/api-tokens", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: { name: "Owner remote", expiresInDays: 30 },
    });
    expect(ownerApiToken.status).toBe(201);
    const ownerApiRaw = (ownerApiToken.body as { token: string }).token;
    const ownerApiRead = await api(srv, "/api/apps/alice-app", {
      bearer: ownerApiRaw,
    });
    expect(ownerApiRead.status).toBe(200);
    const ownerApiList = await api(srv, "/api/apps", {
      bearer: ownerApiRaw,
    });
    expect(
      (ownerApiList.body as AppWire[]).map((app) => app.name).sort(),
    ).toEqual(["alice-app", "morgan-app"]);
    const ownerApiForeignRow = ownerApiRead.body as AppWire;
    expect(ownerApiForeignRow.command).toBe("bun run serve.ts");
    expect(ownerApiForeignRow.cwd).toBe(srv.workDir);
    const ownerApiControl = await api(srv, "/api/apps/alice-app", {
      method: "PATCH",
      bearer: ownerApiRaw,
      body: { description: "managed by the owner's API token" },
    });
    expect(ownerApiControl.status).toBe(200);

    const memberApiToken = await api(srv, "/api/me/api-tokens", {
      method: "POST",
      rawSessionId: alice.rawSessionId,
      body: { name: "Member remote", expiresInDays: 30 },
    });
    expect(memberApiToken.status).toBe(201);
    const memberApiRaw = (memberApiToken.body as { token: string }).token;
    const memberApiList = await api(srv, "/api/apps", {
      bearer: memberApiRaw,
    });
    expect((memberApiList.body as AppWire[]).map((app) => app.name)).toEqual([
      "alice-app",
    ]);
    const memberApiControl = await api(srv, "/api/apps/morgan-app", {
      method: "PATCH",
      bearer: memberApiRaw,
      body: { description: "must stay blocked" },
    });
    expect(memberApiControl.status).toBe(403);

    const bobApiToken = await api(srv, "/api/me/api-tokens", {
      method: "POST",
      rawSessionId: bob.rawSessionId,
      body: { name: "Room viewer remote", expiresInDays: 30 },
    });
    expect(bobApiToken.status).toBe(201);
    const bobApiRaw = (bobApiToken.body as { token: string }).token;
    const bobApiList = await api(srv, "/api/apps", {
      bearer: bobApiRaw,
    });
    expect((bobApiList.body as AppWire[]).map((app) => app.name)).toEqual([
      "alice-app",
    ]);
    expect((bobApiList.body as AppWire[])[0]).toEqual(
      expect.objectContaining({ canManage: false }),
    );
  });

  it("an unknown name denies exactly like somebody else's app (no existence oracle)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const bob = await srv.seedMember("Bob");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");

    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, ownerId),
      body: body(srv, "morgan-app"),
    });

    const taken = await api(srv, "/api/apps/morgan-app", {
      rawSessionId: bob.rawSessionId,
    });
    const free = await api(srv, "/api/apps/never-registered", {
      rawSessionId: bob.rawSessionId,
    });
    // Byte-identical: names are unique across the office, so "is this name
    // taken" is a question a denial must not answer.
    expect(taken.status).toBe(free.status);
    expect(errCode(taken)).toBe(errCode(free));
    // The office owner is the one who can tell them apart.
    expect(
      (
        await api(srv, "/api/apps/never-registered", {
          rawSessionId: owner.rawSessionId,
        })
      ).status,
    ).toBe(404);
  });
});

// --- The WS fan-out (S3) ----------------------------------------------------
// A mutation announces the app to every socket that may see it and NOTHING to
// the rest. The audience is ownership-based (the app's user, plus office
// owners), so the negative assertions carry as much weight as the positive
// ones: an app_deleted naming an app you were never entitled to see is the same
// leak the REST 404 avoids.
//
// The rule itself is unit-tested exhaustively in server/events/app-delta.test.ts.
// What these add is that the LOOP honors it over real sockets, and that the
// announced payload is the one the caller was handed.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(
  pred: () => boolean,
  timeoutMs = 2000,
  label = "cond",
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

const appUpsertsOf = (s: TestSocket): AppListWire[] =>
  s.messages
    .filter((m) => (m as { type?: string }).type === "app_upserted")
    .map((m) => (m as { app: AppListWire }).app);

const appDeletesOf = (s: TestSocket): string[] =>
  s.messages
    .filter((m) => (m as { type?: string }).type === "app_deleted")
    .map((m) => (m as { name: string }).name);

describe("routes/apps REST: per-recipient WS fan-out", () => {
  it("removes a viewer row on kill and restores it on revive", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const viewer = await srv.seedMember("Viewer");
    const ownerId = getUserByName("Morgan")!.id;
    const viewerId = getUserByName("Viewer")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    expect(updateUserById(viewerId, { allowedRooms: [bot.roomId] }).ok).toBe(
      true,
    );
    const socket = await srv.connectWs(viewer.rawSessionId);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, ownerId),
      body: body(srv, "reviving-app"),
    });
    await waitUntil(
      () => appUpsertsOf(socket).some((app) => app.name === "reviving-app"),
      2000,
      "initial viewer app",
    );
    expect(
      (
        await api(srv, `/api/agents/${bot.id}`, {
          method: "DELETE",
          rawSessionId: owner.rawSessionId,
        })
      ).status,
    ).toBe(204);
    await waitUntil(
      () => appDeletesOf(socket).includes("reviving-app"),
      2000,
      "kill removal",
    );
    const upsertsBeforeRevive = appUpsertsOf(socket).length;
    const revived = await api(srv, `/api/agents/${bot.id}/revive`, {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: { roomId: bot.roomId, desk: bot.desk },
    });
    expect(revived.status).toBe(200);
    await waitUntil(
      () => appUpsertsOf(socket).length > upsertsBeforeRevive,
      2000,
      "revive upsert",
    );
  });

  it("removes a viewer row immediately when its creator moves out of view", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Viewer");
    const ownerId = getUserByName("Morgan")!.id;
    const memberId = getUserByName("Viewer")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    expect(updateUserById(memberId, { allowedRooms: [bot.roomId] }).ok).toBe(
      true,
    );
    const socket = await srv.connectWs(member.rawSessionId);

    await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, ownerId),
      body: body(srv, "moving-app"),
    });
    await waitUntil(
      () => appUpsertsOf(socket).some((app) => app.name === "moving-app"),
      2000,
      "viewer app upsert",
    );
    const targetRoomId = srv.agentManager.createRoom("Target");
    const moved = await api(srv, `/api/agents/${bot.id}/move`, {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: { targetRoomId },
    });
    expect(moved.status).toBe(200);
    await waitUntil(
      () => appDeletesOf(socket).includes("moving-app"),
      2000,
      "viewer app removal",
    );
  });

  it("register announces to the owning user and to office owners, and to nobody else", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const bob = await srv.seedMember("Bob");
    const ownerSock: TestSocket = await srv.connectWs(owner.rawSessionId);
    const aliceSock: TestSocket = await srv.connectWs(alice.rawSessionId);
    const bobSock: TestSocket = await srv.connectWs(bob.rawSessionId);

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: alice.rawSessionId,
      body: body(srv, "alice-app"),
    });
    expect(reg.status).toBe(201);

    await waitUntil(
      () => appUpsertsOf(aliceSock).some((a) => a.name === "alice-app"),
      2000,
      "alice sees her own app",
    );
    await waitUntil(
      () => appUpsertsOf(ownerSock).some((a) => a.name === "alice-app"),
      2000,
      "office owner sees every app",
    );

    // Bob hears nothing. Ordering is what makes this a real assertion rather
    // than a race: the fan-out is ONE synchronous loop over the sockets, so by
    // the time Alice's and the owner's frames have arrived, Bob's would have
    // been sent too if the rule had produced one for him.
    expect(appUpsertsOf(bobSock)).toHaveLength(0);
    expect(appDeletesOf(bobSock)).toHaveLength(0);
  });

  it("announces the SAME wire object the caller was handed", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const sock: TestSocket = await srv.connectWs(owner.rawSessionId);

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: body(srv, "twin", { description: "a demo" }),
    });
    await waitUntil(() => appUpsertsOf(sock).length > 0, 2000, "announced");
    // Response body and wire payload are built from ONE `wire` const in the
    // handler; this is what would catch a future refactor rebuilding either.
    const expected: AppListWire = {
      ...(reg.body as AppWire),
      canManage: true,
    };
    expect(appUpsertsOf(sock)[0]).toEqual(expected);
  });

  it("start, stop and restart each announce the app's fresh state", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const sock: TestSocket = await srv.connectWs(owner.rawSessionId);
    await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: body(srv, "verbs"),
    });
    await waitUntil(() => appUpsertsOf(sock).length === 1, 2000, "registered");

    for (const verb of ["stop", "start", "restart"]) {
      const before = appUpsertsOf(sock).length;
      const res = await api(srv, `/api/apps/verbs/${verb}`, {
        method: "POST",
        rawSessionId: owner.rawSessionId,
      });
      expect(res.status).toBe(200);
      await waitUntil(
        () => appUpsertsOf(sock).length === before + 1,
        2000,
        `${verb} announced`,
      );
      const announced = appUpsertsOf(sock).at(-1)!;
      expect(announced.state).toBe((res.body as AppWire).state);
    }
    // stop -> stopped, start -> running, restart -> running: the announced
    // state tracks the verb rather than repeating the registration snapshot.
    const states = appUpsertsOf(sock).map((a) => a.state);
    expect(states.slice(1)).toEqual(["stopped", "running", "running"]);
    expect(srv.appSupervisor.calls).toContain("restart:verbs");
  });

  it("a description-only update announces, and delete announces just the name", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const bob = await srv.seedMember("Bob");
    const ownerSock: TestSocket = await srv.connectWs(owner.rawSessionId);
    const aliceSock: TestSocket = await srv.connectWs(alice.rawSessionId);
    const bobSock: TestSocket = await srv.connectWs(bob.rawSessionId);
    await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: alice.rawSessionId,
      body: body(srv, "alice-app"),
    });
    await waitUntil(() => appUpsertsOf(ownerSock).length === 1, 2000, "reg");

    const patched = await api(srv, "/api/apps/alice-app", {
      method: "PATCH",
      rawSessionId: alice.rawSessionId,
      body: { description: "now with a blurb" },
    });
    expect(patched.status).toBe(200);
    await waitUntil(
      () => appUpsertsOf(ownerSock).length === 2,
      2000,
      "patch announced",
    );
    expect(appUpsertsOf(ownerSock)[1].description).toBe("now with a blurb");

    const del = await api(srv, "/api/apps/alice-app", {
      method: "DELETE",
      rawSessionId: alice.rawSessionId,
    });
    expect(del.status).toBe(204);
    await waitUntil(
      () => appDeletesOf(ownerSock).includes("alice-app"),
      2000,
      "delete announced to the office owner",
    );
    // And to the app's OWN user, which is the audience the delete announcement
    // exists for: without it Alice's tab keeps showing an app that is gone.
    await waitUntil(
      () => appDeletesOf(aliceSock).includes("alice-app"),
      2000,
      "delete announced to the owning user",
    );
    // Bob was never entitled to the app, so he is not told it went away either
    // - a delete naming it would be the oracle the whole rule exists to deny.
    expect(appDeletesOf(bobSock)).toHaveLength(0);
    expect(appUpsertsOf(bobSock)).toHaveLength(0);
  });

  it("announces nothing for a refusal: unknown names and a verb that threw", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const sock: TestSocket = await srv.connectWs(owner.rawSessionId);
    await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: body(srv, "real"),
    });
    await waitUntil(() => appUpsertsOf(sock).length === 1, 2000, "registered");

    // Unknown name on every shape of route.
    for (const [path, method] of [
      ["/api/apps/ghost/start", "POST"],
      ["/api/apps/ghost", "DELETE"],
      ["/api/apps/ghost", "PATCH"],
    ] as const) {
      const res = await api(srv, path, {
        method,
        rawSessionId: owner.rawSessionId,
        ...(method === "PATCH" ? { body: { description: "x" } } : {}),
      });
      expect(res.status).toBe(404);
    }
    // A validation refusal on a real app: a patch that asks for nothing.
    const empty = await api(srv, "/api/apps/real", {
      method: "PATCH",
      rawSessionId: owner.rawSessionId,
      body: {},
    });
    expect(empty.status).toBe(400);
    expect(errCode(empty)).toBe("invalid_request");

    // A verb the machine refused: it changed nothing, so it announces nothing.
    srv.appSupervisor.failAction = "systemd could not be reached";
    const refused = await api(srv, "/api/apps/real/start", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
    });
    expect(refused.status).toBe(500);
    expect(errCode(refused)).toBe("supervisor_failed");
    srv.appSupervisor.failAction = null;

    // A later real mutation proves the socket was still listening throughout,
    // so the silence above is silence and not a dead connection.
    await api(srv, "/api/apps/real/stop", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
    });
    await waitUntil(() => appUpsertsOf(sock).length === 2, 2000, "stop lands");
    expect(appDeletesOf(sock)).toHaveLength(0);
  });

  it("a register whose supervisor failed still announces - the record committed", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const sock: TestSocket = await srv.connectWs(owner.rawSessionId);
    srv.appSupervisor.failInstall = "no systemd here";

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: body(srv, "doomed"),
    });
    // 201: the registration really happened. The office is told the truthful
    // result - the app exists and is not running - rather than nothing at all,
    // which would leave every other tab showing no app where one now exists.
    expect(reg.status).toBe(201);
    await waitUntil(() => appUpsertsOf(sock).length === 1, 2000, "announced");
    const announced = appUpsertsOf(sock)[0];
    expect(announced.name).toBe("doomed");
    expect(announced.state).not.toBe("running");
    expect((announced as AppWire).startError).toBe("no systemd here");
  });
});

describe("routes/apps REST: move to another creator", () => {
  it("persists the new creator and matching message target without changing app identity or runtime", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const creator = await spawnAgent(srv, "Creator");
    const target = await spawnAgent(
      srv,
      "NewCreator",
      srv.agentManager.createRoom("Next room"),
    );
    const registered = await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(creator.id, getUserByName("Morgan")!.id),
      body: body(srv, "moving"),
    });
    expect(registered.status).toBe(201);
    const before = registered.body as AppWire;
    const calls = [...srv.appSupervisor.calls];
    const moved = await api(srv, "/api/apps/moving", {
      method: "PATCH",
      rawSessionId: owner.rawSessionId,
      body: { createdByAgentId: target.id },
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toEqual({
      ...before,
      createdBy: target.name,
      createdByAgentId: target.id,
      messageTargetAgentId: target.id,
    });
    expect(
      srv.appSupervisor.calls
        .slice(calls.length)
        .filter((call) => !call.startsWith("states:")),
    ).toEqual([]);
    const { createAppRegistry } = await import("../app-registry.ts");
    const persisted = createAppRegistry({
      dir: join(srv.stateRoot, "apps"),
      portMin: Number(process.env.ISOMUX_TEST_APP_PORT_MIN),
      portMax: Number(process.env.ISOMUX_TEST_APP_PORT_MAX),
    }).get("moving");
    expect(persisted).toMatchObject({
      createdBy: target.name,
      createdByAgentId: target.id,
      messageTargetAgentId: target.id,
      port: before.port,
      dataDir: before.dataDir,
      userId: before.userId,
    });
    const same = await api(srv, "/api/apps/moving", {
      method: "PATCH",
      rawSessionId: owner.rawSessionId,
      body: { createdByAgentId: target.id },
    });
    expect(same.status).toBe(200);
    expect(same.body).toEqual(moved.body);
  });

  it("preserves a separate target and lets an explicit target win during a move", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const creator = await spawnAgent(srv, "Creator");
    const target = await spawnAgent(srv, "NewCreator");
    const messenger = await spawnAgent(srv, "Messenger");
    const token = mintAgentToken(creator.id, getUserByName("Morgan")!.id);
    for (const name of ["separate", "explicit"]) {
      expect(
        (
          await api(srv, "/api/apps", {
            method: "POST",
            bearer: token,
            body: body(srv, name),
          })
        ).status,
      ).toBe(201);
    }
    expect(
      (
        await api(srv, "/api/apps/separate", {
          method: "PATCH",
          rawSessionId: owner.rawSessionId,
          body: { messageTargetAgentId: messenger.id },
        })
      ).status,
    ).toBe(200);
    for (const name of ["separate", "explicit"]) {
      const moved = await api(srv, `/api/apps/${name}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: {
          createdByAgentId: target.id,
          ...(name === "explicit"
            ? { messageTargetAgentId: messenger.id }
            : {}),
        },
      });
      expect(moved.status).toBe(200);
      expect(moved.body).toMatchObject({
        createdByAgentId: target.id,
        messageTargetAgentId: messenger.id,
      });
    }
  });

  it("keeps a legacy target absent so its fallback follows the new creator", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const creator = await spawnAgent(srv, "Creator");
    const target = await spawnAgent(srv, "NewCreator");
    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer: mintAgentToken(creator.id, getUserByName("Morgan")!.id),
          body: body(srv, "legacy"),
        })
      ).status,
    ).toBe(201);
    const path = join(srv.stateRoot, "apps", "apps.json");
    const stored = JSON.parse(readFileSync(path, "utf8")) as {
      apps: AppRecord[];
    };
    delete stored.apps[0].messageTargetAgentId;
    writeFileSync(path, JSON.stringify(stored));
    const moved = await api(srv, "/api/apps/legacy", {
      method: "PATCH",
      rawSessionId: owner.rawSessionId,
      body: { createdByAgentId: target.id },
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({
      createdByAgentId: target.id,
      createdBy: target.name,
    });
    expect(moved.body).not.toHaveProperty("messageTargetAgentId");
    expect(JSON.parse(readFileSync(path, "utf8")).apps[0]).not.toHaveProperty(
      "messageTargetAgentId",
    );
    const sent = await api(srv, "/api/app/message", {
      method: "POST",
      bearer: srv.appSupervisor.tokenFiles.get("legacy"),
      body: { text: "legacy delivery probe" },
    });
    expect(sent.status).toBe(200);
    await waitUntil(() =>
      srv.fakeBackend.sessions.some(
        (session) =>
          session.opts.agentId === target.id &&
          session.sent.some((message) =>
            message.text.includes("legacy delivery probe"),
          ),
      ),
    );
    expect(
      srv.fakeBackend.sessions
        .filter((session) => session.opts.agentId === creator.id)
        .flatMap((session) => session.sent),
    ).toHaveLength(0);
  });

  it("refuses unreachable, missing, dead and malformed creators without a partial write", async () => {
    const srv = await startTestServer();
    server = srv;
    const morgan = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const aliceId = getUserByName("Alice")!.id;
    const creator = await spawnAgent(srv, "Creator");
    const hidden = await spawnAgent(
      srv,
      "Hidden",
      srv.agentManager.createRoom("Hidden room"),
    );
    expect(updateUserById(aliceId, { allowedRooms: [creator.roomId] }).ok).toBe(
      true,
    );
    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer: mintAgentToken(creator.id, aliceId),
          body: body(srv, "guarded"),
        })
      ).status,
    ).toBe(201);
    const path = join(srv.stateRoot, "apps", "apps.json");
    const before = readFileSync(path, "utf8");
    const watcher = await srv.connectWs(morgan.rawSessionId);
    for (const rawSessionId of [morgan.rawSessionId, alice.rawSessionId]) {
      const denied = await api(srv, "/api/apps/guarded", {
        method: "PATCH",
        rawSessionId,
        body: { createdByAgentId: hidden.id, description: "must not persist" },
      });
      expect(denied.status).toBe(403);
      expect(errCode(denied)).toBe("forbidden");
      expect(readFileSync(path, "utf8")).toBe(before);
    }
    const reachable = await spawnAgent(srv, "Reachable");
    const explicitDenied = await api(srv, "/api/apps/guarded", {
      method: "PATCH",
      rawSessionId: alice.rawSessionId,
      body: { createdByAgentId: reachable.id, messageTargetAgentId: hidden.id },
    });
    expect(explicitDenied.status).toBe(403);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(
      (
        await api(srv, `/api/agents/${hidden.id}`, {
          method: "DELETE",
          rawSessionId: morgan.rawSessionId,
        })
      ).status,
    ).toBe(204);
    for (const createdByAgentId of [
      hidden.id,
      "agent-missing",
      "",
      "../agent",
      null,
      7,
    ]) {
      const denied = await api(srv, "/api/apps/guarded", {
        method: "PATCH",
        rawSessionId: morgan.rawSessionId,
        body: { createdByAgentId, command: "must not persist" },
      });
      expect(denied.status).toBe(
        typeof createdByAgentId === "string" &&
          createdByAgentId.startsWith("agent-")
          ? 403
          : 400,
      );
      expect(readFileSync(path, "utf8")).toBe(before);
    }
    // A successful later patch is a socket barrier for all refused moves.
    expect(
      (
        await api(srv, "/api/apps/guarded", {
          method: "PATCH",
          rawSessionId: alice.rawSessionId,
          body: { description: "barrier" },
        })
      ).status,
    ).toBe(200);
    await waitUntil(() =>
      appUpsertsOf(watcher).some((app) => app.description === "barrier"),
    );
    expect(appUpsertsOf(watcher)).toHaveLength(1);
    expect(appDeletesOf(watcher)).toHaveLength(0);
  });

  it("removes the app from the old room and adds it to the new room over live sockets", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const appOwner = await srv.seedMember("AppOwner");
    const bothViewer = await srv.seedMember("BothViewer");
    const oldViewer = await srv.seedMember("OldViewer");
    const newViewer = await srv.seedMember("NewViewer");
    const creator = await spawnAgent(srv, "Creator");
    const target = await spawnAgent(
      srv,
      "NewCreator",
      srv.agentManager.createRoom("Next room"),
    );
    expect(
      updateUserById(getUserByName("OldViewer")!.id, {
        allowedRooms: [creator.roomId],
      }).ok,
    ).toBe(true);
    expect(
      updateUserById(getUserByName("NewViewer")!.id, {
        allowedRooms: [target.roomId],
      }).ok,
    ).toBe(true);
    for (const name of ["AppOwner", "BothViewer"]) {
      expect(
        updateUserById(getUserByName(name)!.id, {
          allowedRooms: [creator.roomId, target.roomId],
        }).ok,
      ).toBe(true);
    }
    const retainedSockets = await Promise.all(
      [owner, appOwner, bothViewer].map((viewer) =>
        srv.connectWs(viewer.rawSessionId),
      ),
    );
    const oldSocket = await srv.connectWs(oldViewer.rawSessionId);
    const newSocket = await srv.connectWs(newViewer.rawSessionId);
    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer: mintAgentToken(creator.id, getUserByName("AppOwner")!.id),
          body: body(srv, "moving"),
        })
      ).status,
    ).toBe(201);
    await waitUntil(() =>
      appUpsertsOf(oldSocket).some((app) => app.name === "moving"),
    );
    expect(appUpsertsOf(newSocket)).toHaveLength(0);
    const denied = await api(srv, "/api/apps/moving", {
      method: "PATCH",
      rawSessionId: oldViewer.rawSessionId,
      body: { createdByAgentId: target.id },
    });
    expect(denied.status).toBe(403);
    expect(
      (
        await api(srv, "/api/apps/moving", {
          method: "PATCH",
          rawSessionId: owner.rawSessionId,
          body: {
            createdByAgentId: target.id,
            description: "moved in the same patch",
          },
        })
      ).status,
    ).toBe(200);
    await waitUntil(
      () => appDeletesOf(oldSocket).includes("moving"),
      2000,
      "move removes old room app",
    );
    await waitUntil(
      () => appUpsertsOf(newSocket).some((app) => app.name === "moving"),
      2000,
      "move adds new room app",
    );
    for (const socket of retainedSockets) {
      await waitUntil(
        () =>
          appUpsertsOf(socket).some(
            (app) => app.createdByAgentId === target.id,
          ),
        2000,
        "move updates retained viewer",
      );
      expect(appUpsertsOf(socket).at(-1)).toMatchObject({
        createdByAgentId: target.id,
        description: "moved in the same patch",
      });
    }
    for (const socket of retainedSockets.slice(0, 2)) {
      expect(appUpsertsOf(socket).at(-1)).toMatchObject({
        createdBy: target.name,
        canManage: true,
      });
    }
    expect(appUpsertsOf(newSocket).at(-1)).toMatchObject({
      name: "moving",
      createdByAgentId: target.id,
      canManage: false,
    });
    expect(
      (await api(srv, "/api/apps", { rawSessionId: oldViewer.rawSessionId }))
        .body,
    ).toEqual([]);
    expect(
      (await api(srv, "/api/apps", { rawSessionId: newViewer.rawSessionId }))
        .body,
    ).toEqual([
      expect.objectContaining({ name: "moving", createdByAgentId: target.id }),
    ]);
  });
});
