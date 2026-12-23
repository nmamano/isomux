// Apps on the unified REST surface (opIds
// apps.{list,get,register,update,delete,logs,start,stop,restart}) - the
// agent-facing app registry and the supervisor behind it. See
// internal-docs/agent-apps-design.md.
//
// What these pin that the registry and supervisor unit tests cannot: the auth
// matrix (an ordinary AGENT token is enough, a cron-run token is not),
// ownership derived from the TOKEN rather than the body, the wire shape an
// agent actually reads the allocated port out of, and - the load-bearing one -
// the ORDER between the registry and the supervisor, since each has a step that
// cannot be undone.
//
// The supervisor is a FAKE (harness default). systemd is machine-global, so a
// test that reached the real one would write unit files on whatever box the
// suite runs on. Real-systemd coverage is the gated app-supervisor.live test.
//
// The harness wipes STATE_ROOT on every boot and the registry holds no
// in-memory cache, so each test starts with an empty registry.
//
// Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { APP_LOG_LINES_DEFAULT } from "../app-supervisor.ts";
import type { AppWire } from "../../shared/contract-shapes.ts";
import type { AppRecord } from "../../shared/types.ts";
import { api, body, errCode, spawnAgent } from "./routes-apps-fixture.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

describe("routes/apps REST: the register -> list -> get -> delete lifecycle", () => {
  it("an ordinary agent registers an app and is told its port and data dir", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello", { description: "a demo" }),
    });
    expect(reg.status).toBe(201);
    const app = reg.body as AppWire;
    // The agent never picked the port - that is the whole point of the
    // registry - so the response is where it learns it.
    expect(app.port).toBeGreaterThanOrEqual(
      Number(process.env.ISOMUX_TEST_APP_PORT_MIN),
    );
    expect(app.port).toBeLessThanOrEqual(
      Number(process.env.ISOMUX_TEST_APP_PORT_MAX),
    );
    expect(app.dataDir.startsWith(srv.stateRoot)).toBe(true);
    // Registering STARTS the app - no second call, no human confirm (the
    // design's "no approval click" ruling) - so the state it answers with is
    // the supervisor's, not a placeholder.
    expect(app.state).toBe("running");
    expect(app.restartCount).toBe(0);
    expect(app.name).toBe("hello");
    expect(app.description).toBe("a demo");
    // Absent, not empty-string: the field means "an attempt failed".
    expect(app).not.toHaveProperty("startError");
    // The supervisor is handed the RECORD, so the unit runs on the port the
    // registry allocated and told the agent about.
    const installed = srv.appSupervisor.installed.get("hello");
    expect(installed?.port).toBe(app.port);
    expect(installed?.dataDir).toBe(app.dataDir);
    expect(installed?.command).toBe("bun run serve.ts");

    const list = await api(srv, "/api/apps", { bearer: token });
    expect(list.status).toBe(200);
    expect((list.body as AppWire[]).map((a) => a.name)).toEqual(["hello"]);

    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect(got.status).toBe(200);
    expect(got.body).toEqual(app);

    const del = await api(srv, "/api/apps/hello", {
      method: "DELETE",
      bearer: token,
    });
    expect(del.status).toBe(204);
    expect((await api(srv, "/api/apps", { bearer: token })).body).toEqual([]);
  });
});

describe("routes/apps REST: the registry and the supervisor, in order", () => {
  it("an app that installs and then dies is still registered, and says so", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    // systemd took the unit; the app's own process did not survive.
    srv.appSupervisor.installedState = { state: "failed", restartCount: 0 };

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    // 201, not an error: the registration really did happen, and `state` is
    // where the agent learns the app is not serving. Answering 500 here would
    // tell it the app does not exist while the name is taken.
    expect(reg.status).toBe(201);
    expect((reg.body as AppWire).state).toBe("failed");
  });

  it("a supervisor that refuses or throws a raw error is still a 201, and says why on the record", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    srv.appSupervisor.failInstall = "systemd is not available";

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    // 201, not 500. The record is the commit point, so the resource really was
    // created, and answering 500 would invite a retry that can only ever be
    // told the name is taken.
    expect(reg.status).toBe(201);
    const app = reg.body as AppWire;
    expect(app.state).not.toBe("running");
    // `state` alone cannot say WHY, and an agent cannot read the server log -
    // for an INSTALL failure there is not even a journald line yet - so the
    // reason rides on the record.
    expect(app.startError).toContain("systemd is not available");
    const list = await api(srv, "/api/apps", { bearer: token });
    expect((list.body as AppWire[])[0].startError).toContain(
      "systemd is not available",
    );

    // A plain fs error, the kind an unwritable unit directory or a full disk
    // produces, not an AppSupervisorError. If it escapes as itself it becomes
    // a bare 500 for an app that WAS created, and the retry gets name_taken.
    srv.appSupervisor.failInstall = null;
    srv.appSupervisor.throwRawOnInstall = new Error(
      "ENOSPC: no space left on device",
    );
    const raw = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "full-disk"),
    });
    expect(raw.status).toBe(201);
    expect((raw.body as AppWire).state).not.toBe("running");
    const both = await api(srv, "/api/apps", { bearer: token });
    expect((both.body as AppWire[]).map((a) => a.name).sort()).toEqual([
      "full-disk",
      "hello",
    ]);
  });

  it("a delete that cannot stop the app does NOT free its name", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    srv.appSupervisor.failTeardown = "the app is still running";

    const del = await api(srv, "/api/apps/hello", {
      method: "DELETE",
      bearer: token,
    });
    expect(del.status).toBe(500);
    expect(errCode(del)).toBe("supervisor_failed");
    // Still there, and still THE SAME registration: re-registering the name is
    // refused as taken. That is the whole test - a record removed before the
    // app was actually stopped would leave a live process holding a port under
    // a name the registry has forgotten, and hand both to whoever asks next.
    expect((await api(srv, "/api/apps/hello", { bearer: token })).status).toBe(
      200,
    );
    const again = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    expect(again.status).toBe(409);
    expect(errCode(again)).toBe("name_taken");
  });

  it("state and restart count come from the supervisor on every read", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    // The app has been crash-looping since it was registered.
    srv.appSupervisor.setRuntime("hello", { state: "failed", restartCount: 7 });

    const got = await api(srv, "/api/apps/hello", { bearer: token });
    expect(got.body).toMatchObject({ state: "failed", restartCount: 7 });
    const list = await api(srv, "/api/apps", { bearer: token });
    expect((list.body as AppWire[])[0]).toMatchObject({
      state: "failed",
      restartCount: 7,
    });
  });
});

describe("routes/apps REST: the recovery verbs", () => {
  const seed = async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    return { srv, token, owner };
  };

  it("are closed to another member, and never say whether a name exists", async () => {
    const { srv, owner } = await seed();
    const bob = await srv.seedMember("Bob");
    for (const verb of ["start", "stop", "restart", "reload"]) {
      expect(
        (
          await api(srv, `/api/apps/hello/${verb}`, {
            method: "POST",
            rawSessionId: bob.rawSessionId,
          })
        ).status,
      ).toBe(403);
      // Identical refusal for a name that was never registered: names are
      // unique across the office, so "is this one taken" is a question a denial
      // must not answer. The office owner is the one who gets a 404.
      expect(
        (
          await api(srv, `/api/apps/nope/${verb}`, {
            method: "POST",
            rawSessionId: bob.rawSessionId,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(srv, `/api/apps/nope/${verb}`, {
            method: "POST",
            rawSessionId: owner.rawSessionId,
          })
        ).status,
      ).toBe(404);
    }
    // Nothing moved.
    expect(srv.appSupervisor.calls).not.toContain("stop:hello");
  });
});

describe("routes/apps REST: logs", () => {
  it("returns the app's journald tail, and defaults the line count", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });
    srv.appSupervisor.logLines = ["boot", "listening on 21000"];

    const r = await api(srv, "/api/apps/hello/logs", { bearer: token });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      name: "hello",
      lines: ["boot", "listening on 21000"],
    });
    expect(srv.appSupervisor.lastLogRequest?.lines).toBe(APP_LOG_LINES_DEFAULT);

    await api(srv, "/api/apps/hello/logs?lines=5", { bearer: token });
    expect(srv.appSupervisor.lastLogRequest?.lines).toBe(5);
  });

  it("refuses a nonsense line count rather than quietly using the default", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, "hello"),
    });

    // A junk SUFFIX is the one that a parseInt-based check waves through: it
    // reads 5 out of "5junk" and answers as if the caller had asked for 5.
    for (const bad of ["banana", "5junk", "-5", "0", "1.5", "", " 5"]) {
      const r = await api(
        srv,
        `/api/apps/hello/logs?lines=${encodeURIComponent(bad)}`,
        { bearer: token },
      );
      // Silently answering with the default would hide the bug in whatever
      // built the URL.
      expect(r.status).toBe(400);
      expect(errCode(r)).toBe("invalid_request");
    }
    // Too big is NOT nonsense: it is clamped inside the supervisor, which is
    // where the ceiling lives.
    const big = await api(srv, "/api/apps/hello/logs?lines=999999", {
      bearer: token,
    });
    expect(big.status).toBe(200);
  });

  it("are readable by the app's owner and an office owner, nobody else", async () => {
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

    expect(
      (
        await api(srv, "/api/apps/alice-app/logs", {
          rawSessionId: alice.rawSessionId,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api(srv, "/api/apps/alice-app/logs", {
          rawSessionId: owner.rawSessionId,
        })
      ).status,
    ).toBe(200);
    // An app's logs are its output: a member who cannot see the app must not
    // read what it printed.
    expect(
      (
        await api(srv, "/api/apps/alice-app/logs", {
          rawSessionId: bob.rawSessionId,
        })
      ).status,
    ).toBe(403);
  });
});

describe("routes/apps REST: ownership comes from the token", () => {
  it("the app belongs to the agent's MANAGER, with the agent as attribution", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const aliceId = getUserByName(alice.username)!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, aliceId);

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      // A body that TRIES to claim a different owner. These fields are not part
      // of the request shape and must not be honoured - otherwise any caller
      // could register an app onto somebody else.
      body: body(srv, "hello", {
        userId: "u-somebody-else",
        username: "Morgan",
        createdBy: "Morgan",
        createdByAgentId: "agent-spoofed",
      }),
    });
    expect(reg.status).toBe(201);
    const app = reg.body as AppWire;
    expect(app.userId).toBe(aliceId);
    expect(app.username).toBe("Alice");
    expect(app.createdBy).toBe("AppBot");
    // Recorded so the app can message its author later; the app still outlives
    // the agent, which is why ownership above is the USER's.
    expect(app.createdByAgentId).toBe(bot.id);
  });

  it("a human registering through the UI owns the app themselves", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      body: body(srv, "hello"),
    });
    expect(reg.status).toBe(201);
    const app = reg.body as AppWire;
    expect(app.userId).toBe(ownerId);
    expect(app.createdBy).toBe("Morgan");
    expect(app.createdByAgentId).toBeUndefined();
  });
});

describe("routes/apps REST: an app must have an owner", () => {
  it("an agent token with a NULL userId cannot register, and registers nothing", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const bot = await spawnAgent(srv, "AppBot");
    // mintAgentToken's userId is nullable, so this token is a real shape, not a
    // hypothetical one. The app it would create would belong to nobody: its
    // own creator could not read or delete it (owner-match needs a non-null
    // userId), leaving only an office owner able to clean it up.
    const ownerless = mintAgentToken(bot.id, null);

    const r = await api(srv, "/api/apps", {
      method: "POST",
      bearer: ownerless,
      body: body(srv, "ownerless"),
    });
    expect(r.status).toBe(403);
    expect(errCode(r)).toBe("forbidden");

    // Nothing was written - checked as the OFFICE OWNER, who would see the app
    // regardless of who owned it.
    const all = await api(srv, "/api/apps", {
      rawSessionId: owner.rawSessionId,
    });
    expect(all.body).toEqual([]);
  });
});

describe("routes/apps REST: registration validation", () => {
  it("rejects bad names, reserved names, and an unusable cwd - each with its own code", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const token = mintAgentToken(bot.id, ownerId);

    const post = (b: unknown) =>
      api(srv, "/api/apps", { method: "POST", bearer: token, body: b });

    for (const bad of [
      "My_App",
      "-lead",
      "trail-",
      "has space",
      "dot.name",
      "",
    ]) {
      const r = await post(body(srv, bad));
      expect(r.status).toBe(400);
      expect(errCode(r)).toBe("invalid_name");
    }

    const reserved = await post(body(srv, "api"));
    expect(reserved.status).toBe(400);
    expect(errCode(reserved)).toBe("reserved_name");

    const noCommand = await post(body(srv, "ok-name", { command: undefined }));
    expect(noCommand.status).toBe(400);
    expect(errCode(noCommand)).toBe("invalid_command");

    const noCwd = await post(body(srv, "ok-name", { cwd: undefined }));
    expect(noCwd.status).toBe(400);
    expect(errCode(noCwd)).toBe("invalid_cwd");

    // A cwd that does not exist is caught at registration, not left for the
    // supervisor to discover later.
    const badCwd = await post(
      body(srv, "ok-name", { cwd: "/nope/definitely/not/here" }),
    );
    expect(badCwd.status).toBe(400);
    expect(errCode(badCwd)).toBe("invalid_cwd");

    // None of the refusals registered anything.
    expect((await api(srv, "/api/apps", { bearer: token })).body).toEqual([]);
  });

  it("expands ~ in cwd and stores it resolved", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");

    const r = await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, ownerId),
      body: body(srv, "tilde", { cwd: "~" }),
    });
    expect(r.status).toBe(201);
    const app = r.body as AppWire;
    expect(app.cwd.startsWith("~")).toBe(false);
    expect(app.cwd.startsWith("/")).toBe(true);
  });
});

// v2026.10.29 persisted an owner's switch as inboxAccess on the app record. It
// is gone (task 4dce5b39): such a record still loads, and the key leaves the
// wire and the file. That no app reaches its owner's asks is the walk of
// routes-table-apps.test.ts.
describe("routes/apps REST: a record with the retired inboxAccess key", () => {
  it("loads, and drops the key from the wire and the file", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const auth = { rawSessionId: owner.rawSessionId };
    const reg = await api(srv, "/api/apps", {
      method: "POST",
      ...auth,
      body: body(srv, "feed"),
    });
    expect(reg.status).toBe(201);
    const path = join(srv.stateRoot, "apps", "apps.json");
    const persisted = () =>
      (JSON.parse(readFileSync(path, "utf8")) as { apps: AppRecord[] })
        .apps[0] as AppRecord & Record<string, unknown>;
    // A non-boolean value is no more corrupt than any other unknown field.
    for (const value of [true, "yes"]) {
      writeFileSync(
        path,
        JSON.stringify({
          ...JSON.parse(readFileSync(path, "utf8")),
          apps: [{ ...persisted(), inboxAccess: value }],
        }),
      );
      expect(persisted().inboxAccess).toBe(value);
      const got = await api(srv, "/api/apps/feed", auth);
      expect({ value, status: got.status }).toEqual({ value, status: 200 });
      expect(got.body).not.toHaveProperty("inboxAccess");
      const listed = await api(srv, "/api/apps", auth);
      expect((listed.body as AppWire[]).map((a) => a.name)).toEqual(["feed"]);
      expect((listed.body as AppWire[])[0]).not.toHaveProperty("inboxAccess");
    }

    // The next write persists the record without the key.
    const patched = await api(srv, "/api/apps/feed", {
      method: "PATCH",
      ...auth,
      body: { description: "Antifeed" },
    });
    expect(patched.status).toBe(200);
    expect(persisted().description).toBe("Antifeed");
    expect(persisted()).not.toHaveProperty("inboxAccess");
  });
});

describe("routes/apps REST: a damaged registry on an app's own route", () => {
  it("an office owner and the app's owner get the list route's registry_corrupt answer, recovery advice included, from the guard", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alice = await srv.seedMember("Alice");
    const bot = await spawnAgent(srv, "AppBot");
    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: mintAgentToken(bot.id, getUserByName("Alice")!.id),
      body: body(srv, "alice-app"),
    });
    expect(reg.status).toBe(201);
    const callers = [
      ["office owner", owner.rawSessionId],
      ["app owner", alice.rawSessionId],
    ] as const;
    // Enabling condition: on a sound registry both callers read the app.
    for (const [who, rawSessionId] of callers) {
      const res = await api(srv, "/api/apps/alice-app", { rawSessionId });
      expect({ who, status: res.status }).toEqual({ who, status: 200 });
    }

    writeFileSync(join(srv.stateRoot, "apps", "apps.json"), "{oops");
    const listed = await api(srv, "/api/apps", {
      rawSessionId: owner.rawSessionId,
    });
    expect([listed.status, errCode(listed)]).toEqual([500, "registry_corrupt"]);
    const listError = (listed.body as { error: { message?: string } }).error;
    // The answer carries the registry's advice, not just a code.
    expect(listError.message ?? "").not.toBe("");
    for (const [who, rawSessionId] of callers) {
      const res = await api(srv, "/api/apps/alice-app", { rawSessionId });
      expect({
        who,
        status: res.status,
        error: (res.body as { error?: unknown } | null)?.error,
      }).toEqual({ who, status: 500, error: listError });
    }
  });
});
