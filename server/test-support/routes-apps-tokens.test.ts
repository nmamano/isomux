// The secrets an app is given, its proxy secret and its token, and what the
// token reaches. Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { readFileSync } from "fs";
import { join } from "path";
import { mintAgentToken } from "../identity/tokens.ts";
import { appTokens, createAppTokenStore } from "../app-tokens.ts";
import { appRegistry } from "../app-registry.ts";
import { STATE_ROOT } from "../config.ts";
import { getUserByName } from "../users.ts";
import type { AppWire } from "../../shared/contract-shapes.ts";
import { removeStateDir } from "./temp-state.ts";
import { proxySecretOf } from "./app-host-test-kit.ts";
import { api, body, spawnAgent } from "./routes-apps-fixture.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

// --- App tokens (S5) --------------------------------------------------------
//
// End to end, because the properties only exist end to end: the token is minted
// where the app is registered, delivered through the supervisor's environment
// file, persisted as a hash that outlives the process, and it must reach NO
// route in the office. The supervisor is the harness fake, so `tokenFiles`
// stands in for <launcherDir>/<name>.env.

// Task 4b3adf60: the app's proxy secret reaches its environment at its first
// start, and never reaches a reader of its logs.
describe("routes/apps REST: the proxy secret", () => {
  async function agentBearer(srv: TestServer): Promise<string> {
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    return mintAgentToken(bot.id, ownerId);
  }

  it("is in the app's secrets file before the app starts, and is new for a new registration", async () => {
    const srv = await startTestServer();
    server = srv;
    const bearer = await agentBearer(srv);
    // What the secrets file held at each install: a process's environment is
    // fixed at exec.
    const atInstall: (string | null)[] = [];
    const fake = srv.appSupervisor;
    const install = fake.install.bind(fake);
    fake.install = (...args: Parameters<typeof install>) => {
      try {
        atInstall.push(proxySecretOf(args[0].name));
      } catch {
        atInstall.push(null);
      }
      return install(...args);
    };

    const first = await api(srv, "/api/apps", {
      method: "POST",
      bearer,
      body: body(srv, "hello"),
    });
    expect(first.status).toBe(201);
    const deleted = await api(srv, "/api/apps/hello", {
      method: "DELETE",
      bearer,
    });
    expect(deleted.status).toBe(204);
    const second = await api(srv, "/api/apps", {
      method: "POST",
      bearer,
      body: body(srv, "hello"),
    });
    expect(second.status).toBe(201);

    expect(atInstall.length).toBe(2);
    expect(atInstall.every((secret) => typeof secret === "string")).toBe(true);
    expect(atInstall[1]).not.toBe(atInstall[0]);
  });

  it("is masked in the app's logs", async () => {
    const srv = await startTestServer();
    server = srv;
    const bearer = await agentBearer(srv);
    await api(srv, "/api/apps", {
      method: "POST",
      bearer,
      body: body(srv, "hello"),
    });
    const secret = proxySecretOf("hello");
    srv.appSupervisor.logLines = [
      "listening on 21000",
      `request headers: x-isomux-proxy-secret=${secret}`,
    ];

    const r = await api(srv, "/api/apps/hello/logs", { bearer });
    expect(r.status).toBe(200);
    const lines = (r.body as { lines: string[] }).lines;
    // The other line passes as it is: the mask is for the secret alone.
    expect(lines[0]).toBe("listening on 21000");
    expect(lines.length).toBe(2);
    expect(lines[1]).not.toContain(secret);
  });
});

describe("routes/apps REST: app tokens", () => {
  // The office's own store, over the harness STATE_ROOT the server booted on.
  const officeTokens = () =>
    createAppTokenStore({ dir: join(STATE_ROOT, "apps") });

  async function registerApp(
    srv: TestServer,
    name = "hello",
  ): Promise<{
    bearer: string;
    app: AppWire;
    raw: string;
    owner: { rawSessionId: string };
  }> {
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const bearer = mintAgentToken(bot.id, ownerId);
    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer,
      body: body(srv, name),
    });
    expect(reg.status).toBe(201);
    const raw = srv.appSupervisor.tokenFiles.get(name);
    if (!raw) throw new Error("the app was registered without a token");
    return { bearer, app: reg.body as AppWire, raw, owner };
  }

  it("registering an app delivers a token to it before it starts, and persists only the hash", async () => {
    const srv = await startTestServer();
    server = srv;
    const { app, raw } = await registerApp(srv);

    // Delivered as the environment file the unit reads, before the start: a
    // process's environment is fixed at exec...
    expect(raw.length).toBeGreaterThan(20);
    const calls = srv.appSupervisor.calls;
    expect(calls).toContain("provisionToken:hello");
    expect(calls.indexOf("provisionToken:hello")).toBeLessThan(
      calls.indexOf("install:hello"),
    );
    // ...persisted as a hash, and NEVER as the plaintext.
    const stored = readFileSync(
      join(STATE_ROOT, "apps", "app-tokens.json"),
      "utf-8",
    );
    expect(stored).not.toContain(raw);
    expect(officeTokens().lookup(raw)?.appName).toBe("hello");

    // ...and nothing about it is on the wire, to the caller or to the office.
    expect(JSON.stringify(app)).not.toContain(raw);
    expect(Object.keys(app).some((k) => /token/i.test(k))).toBe(false);
  });

  // Whatever the store says: a hash that a failed switch or a restored backup
  // left behind must not give a stranger the owner agent's reach.
  it("a token of an isolated app reaches nothing", async () => {
    const srv = await startTestServer();
    server = srv;
    const { raw, bearer } = await registerApp(srv);
    const page = () =>
      api(srv, "/api/app/message", {
        method: "POST",
        bearer: raw,
        body: { text: "hi" },
      });
    expect((await page()).status).not.toBe(401);
    expect(appRegistry.update("hello", { isolated: true })).not.toBeNull();
    expect(officeTokens().lookup(raw)?.appName).toBe("hello");
    expect((await page()).status).toBe(401);
    // A start gives a plain app that has no token a new one.
    appTokens.revoke("hello");
    expect(
      (await api(srv, "/api/apps/hello/start", { method: "POST", bearer }))
        .status,
    ).toBe(200);
    expect(officeTokens().names()).toEqual([]);
    // Not a field of the wire: the switch task decides what clients see.
    const shown = await api(srv, "/api/apps/hello", { bearer });
    expect(shown.status).toBe(200);
    expect(shown.body).not.toHaveProperty("isolated");
  });

  it("SURVIVES an isomux restart, without rotating or rewriting anything", async () => {
    // The property agent tokens do not have and app tokens must: an app keeps
    // running across a restart, so the token it was started with has to keep
    // working. A rotation here would mean rewriting every unit at boot - the
    // exact thing persistence exists to avoid.
    let srv = await startTestServer();
    server = srv;
    const { raw, owner } = await registerApp(srv);

    // The supervisor instance is carried across the restart on purpose (systemd
    // outlives isomux), so what the reboot did is everything AFTER this mark.
    const before = srv.appSupervisor.calls.length;
    srv = await srv.restart(); // real cold boot against the same state dir
    server = srv;

    expect(officeTokens().lookup(raw)?.appName).toBe("hello");
    // Still the same plaintext in the app's environment file, and boot touched
    // nothing: reconciliation hashed it, found the pair healthy, and left it.
    expect(srv.appSupervisor.tokenFiles.get("hello")).toBe(raw);
    // Only the runtime reads and boot reload: the pair was healthy and the unit
    // wired, so nothing was rewritten, rotated or activated.
    expect(srv.appSupervisor.calls.slice(before)).toEqual([
      "states:hello",
      "states:hello",
      "reloadUnits",
    ]);
    // The app kept running: read as the owner, because agent tokens die with
    // the process.
    const after = await api(srv, "/api/apps/hello", {
      rawSessionId: owner.rawSessionId,
    });
    expect(after.status).toBe(200);
    expect((after.body as AppWire).state).toBe("running");
  });

  it("gives a token at boot to an app that has none, without restarting it", async () => {
    // The pre-token app: a record on disk whose unit has no reference to an
    // environment file at all. Simulated by taking both halves away from a
    // registered app - the state a self-hoster who upgrades mid-flight has.
    let srv = await startTestServer();
    server = srv;
    await registerApp(srv);
    removeStateDir(join(STATE_ROOT, "apps", "app-tokens.json"));
    srv.appSupervisor.tokenFiles.clear();
    // ...and its unit predates tokens too, so it references no token file. All
    // three facts absent is what a self-hoster who upgrades mid-flight has.
    srv.appSupervisor.unitsInjectingToken.clear();

    const before = srv.appSupervisor.calls.length;
    srv = await srv.restart();
    server = srv;

    const raw = srv.appSupervisor.tokenFiles.get("hello");
    expect(raw).toBeTruthy();
    expect(officeTokens().lookup(raw!)?.appName).toBe("hello");
    // The unit is rewritten so it REFERENCES the new file - a pre-token unit
    // would otherwise inject nothing and look healthy forever after - and
    // nothing is started, stopped or restarted: a running app keeps serving
    // and picks the token up on its next restart.
    const did = srv.appSupervisor.calls.slice(before);
    expect(did).toEqual([
      "states:hello",
      "states:hello",
      "reloadUnits",
      "regenerateFiles:hello",
      "reloadUnits",
      "provisionToken:hello",
    ]);
  });

  it("restarts a running app when a same-box restore kept its hash but omitted its plaintext", async () => {
    let srv = await startTestServer();
    server = srv;
    const { raw: old } = await registerApp(srv);
    // This is the daily-backup restore shape: apps/app-tokens.json survives,
    // apps/units does not, and the systemd process can outlive a same-box
    // restore. The stored hash is the only remaining signal that its process
    // holds a credential reconciliation is about to invalidate.
    srv.appSupervisor.tokenFiles.clear();

    const before = srv.appSupervisor.calls.length;
    srv = await srv.restart();
    server = srv;

    const fresh = srv.appSupervisor.tokenFiles.get("hello")!;
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(old);
    expect(officeTokens().lookup(old)).toBeNull();
    expect(officeTokens().lookup(fresh)?.appName).toBe("hello");
    expect(srv.appSupervisor.calls.slice(before)).toEqual([
      "states:hello",
      "states:hello",
      "reloadUnits",
      "provisionToken:hello",
      "restart:hello",
    ]);
  });

  it("an update preserves the token", async () => {
    const srv = await startTestServer();
    server = srv;
    const { bearer, raw } = await registerApp(srv);

    const patched = await api(srv, "/api/apps/hello", {
      method: "PATCH",
      bearer,
      body: { command: "bun run other.ts" },
    });
    expect(patched.status).toBe(200);
    expect(srv.appSupervisor.tokenFiles.get("hello")).toBe(raw);
    expect(officeTokens().lookup(raw)?.appName).toBe("hello");
  });

  it("revokes the restart-surviving app token before the name is reused", async () => {
    let srv = await startTestServer();
    server = srv;
    const { bearer, raw: retiredToken } = await registerApp(srv);

    expect(
      (
        await api(srv, "/api/apps/hello", {
          method: "DELETE",
          bearer,
        })
      ).status,
    ).toBe(204);
    expect(officeTokens().lookup(retiredToken)).toBeNull();
    expect(srv.appSupervisor.tokenFiles.has("hello")).toBe(false);
    // 401, not 403: there is no such app to be.
    expect(
      (
        await api(srv, "/api/app/message", {
          method: "POST",
          bearer: retiredToken,
          body: { text: "hi" },
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await api(srv, "/api/apps", {
          method: "POST",
          bearer,
          body: body(srv, "hello"),
        })
      ).status,
    ).toBe(201);
    const replacementToken = srv.appSupervisor.tokenFiles.get("hello")!;
    expect(replacementToken).not.toBe(retiredToken);
    expect(officeTokens().lookup(retiredToken)).toBeNull();
    expect(officeTokens().lookup(replacementToken)?.appName).toBe("hello");

    srv = await srv.restart();
    server = srv;
    expect(officeTokens().lookup(retiredToken)).toBeNull();
    expect(officeTokens().lookup(replacementToken)?.appName).toBe("hello");
  });

  it("registration succeeds even when the token cannot be delivered - and leaves no half-token", async () => {
    const srv = await startTestServer();
    server = srv;
    srv.appSupervisor.failProvisionToken = "no room on the disk";
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const bearer = mintAgentToken(bot.id, ownerId);

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer,
      body: body(srv, "hello"),
    });
    // The app is what the caller asked for; a token it could not be given is
    // one missing capability, not a failed registration.
    expect(reg.status).toBe(201);
    expect((reg.body as AppWire).state).toBe("running");
    // And the hash was taken back rather than left behind: isomux cannot
    // reproduce a plaintext it does not keep, so a hash with no file is an app
    // that can never authenticate AND cannot be repaired.
    expect(officeTokens().names()).toEqual([]);
  });

  it("keeps the token when the app itself fails to install", async () => {
    const srv = await startTestServer();
    server = srv;
    srv.appSupervisor.failInstall = "no systemd here";
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const bearer = mintAgentToken(bot.id, ownerId);

    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer,
      body: body(srv, "hello"),
    });
    expect(reg.status).toBe(201);
    // The pair is intact - the token is fine, the app simply is not running,
    // and the start verb is the cure. Revoking here would punish a healthy
    // credential for an unrelated failure.
    const raw = srv.appSupervisor.tokenFiles.get("hello")!;
    expect(officeTokens().lookup(raw)?.appName).toBe("hello");
  });
});

// What an app token reaches on the route table: routes-table-apps.test.ts and
// routes-app-owner-reach.test.ts.
describe("routes/apps REST: an app token off the route table", () => {
  async function appToken(srv: TestServer): Promise<string> {
    await srv.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const bot = await spawnAgent(srv, "AppBot");
    const agentToken = mintAgentToken(bot.id, ownerId);
    const reg = await api(srv, "/api/apps", {
      method: "POST",
      bearer: agentToken,
      body: body(srv, "hello"),
    });
    expect(reg.status).toBe(201);
    return srv.appSupervisor.tokenFiles.get("hello")!;
  }

  it("is walled off everything below the route table, in one place", async () => {
    // Everything below the /api dispatcher gates on "is there an identity"
    // alone: the /api 404, the static UI and client routes.
    const srv = await startTestServer();
    server = srv;
    const raw = await appToken(srv);
    for (const path of ["/api/nonexistent-route", "/", "/rooms/some-room"]) {
      const res = await srv.http(path, {
        headers: { Authorization: `Bearer ${raw}` },
      });
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
  });
});
