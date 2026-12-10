// Apps after a restore from backup (task 0f82b4eb), through the REAL boot
// path and the REAL start and restart routes.
//
// The backup leaves out apps/units (each app's launcher and token) and the
// secrets folder. The units live outside the state root, so on the same box
// they survive and still name the launchers that are gone. Before this task,
// the boot token pass gave each app a new token and restarted the running
// ones onto a missing launcher, and every app failed.
//
// The supervisor is the harness's fake, carried across the restart: systemd
// outlives the isomux process. A start or restart of an app whose launcher is
// missing leaves the fake's app failed, as /bin/sh does.

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { anAgentToken, registerApp } from "./app-host-test-kit.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const appsList = async (srv: TestServer, rawSessionId: string) => {
  const res = await srv.http("/api/apps", { rawSessionId });
  expect(res.status).toBe(200);
  const apps = (await res.json()) as { name: string; state: string }[];
  return Object.fromEntries(apps.map((app) => [app.name, app.state]));
};

const post = (srv: TestServer, token: string, path: string) =>
  srv.http(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });

const effects = (srv: TestServer): string[] =>
  srv.appSupervisor.calls.filter(
    (c) =>
      c.startsWith("ensureLauncher:") ||
      c.startsWith("restart:") ||
      c.startsWith("start:"),
  );

describe("apps after a restore from backup", () => {
  // MUTANTS: the launcher pass not wired at boot (dies: live and crashed
  // failed); the failed apps restarted right after the launcher pass, before
  // the secrets pass (dies on secretsAtRestart); every written app restarted
  // (dies on the restart list: live twice, resting started).
  it("writes every launcher again and starts the apps that ran, with no member step", async () => {
    const first = await startTestServer();
    server = first;
    const owner = await first.seedOwner("Morgan");
    const token = await anAgentToken(first);
    for (const name of ["live", "crashed", "resting"])
      await registerApp(first, token, name);
    expect((await post(first, token, "/api/apps/resting/stop")).status).toBe(
      200,
    );
    const fake = first.appSupervisor;
    // Restart=on-failure gave up on it while its launcher was gone.
    fake.setRuntime("crashed", { state: "failed", restartCount: 5 });

    // The restore: the launchers, the token files and the secrets files are
    // gone; the token hashes (app-tokens.json) and the units are not.
    const secretsFile = (name: string) =>
      join(first.stateRoot, "secrets", "apps", `${name}.env`);
    expect(existsSync(secretsFile("crashed"))).toBe(true);
    rmSync(join(first.stateRoot, "secrets", "apps"), {
      recursive: true,
      force: true,
    });
    for (const name of ["live", "crashed", "resting"]) {
      fake.tokenFiles.delete(name);
      fake.launchersMissing.add(name);
    }
    // Whether the app's secrets file was there when it was restarted.
    const secretsAtRestart = new Map<string, boolean>();
    const restart = fake.restart;
    fake.restart = (name: string) => {
      secretsAtRestart.set(name, existsSync(secretsFile(name)));
      restart(name);
    };
    fake.calls.length = 0;

    const srv = await first.restart();
    server = srv;

    const calls = effects(srv);
    for (const name of ["live", "crashed", "resting"])
      expect(calls).toContain(`ensureLauncher:${name}`);
    // Each restart runs a launcher that is back.
    const restarts = calls.filter((c) => c.startsWith("restart:"));
    for (const c of restarts) {
      const name = c.slice("restart:".length);
      expect(calls.indexOf(`ensureLauncher:${name}`)).toBeLessThan(
        calls.indexOf(c),
      );
    }
    // crashed: once, after the other passes. resting: a member stopped it,
    // it stays stopped. live is restarted by the token pass (its old token is
    // gone) and again by the secrets pass (its file is written again): two
    // passes that were there before this task, so the count is not pinned.
    expect(restarts.filter((c) => c === "restart:crashed").length).toBe(1);
    expect(restarts).toContain("restart:live");
    expect(restarts).not.toContain("restart:resting");
    expect(calls.filter((c) => c.startsWith("start:"))).toEqual([]);
    expect(secretsAtRestart.get("crashed")).toBe(true);

    expect(await appsList(srv, owner.rawSessionId)).toEqual({
      live: "running",
      crashed: "running",
      resting: "stopped",
    });

    // The next boot finds nothing to do.
    srv.appSupervisor.calls.length = 0;
    const again = await srv.restart();
    server = again;
    expect(effects(again)).toEqual([]);
  });
});

describe("Start and Restart with a missing launcher", () => {
  // MUTANT: the routes call the supervisor without ensureLauncher (dies:
  // the app ends failed).
  it("write the launcher again before the app starts", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const token = await anAgentToken(srv);
    await registerApp(srv, token, "hello");
    const fake = srv.appSupervisor;

    fake.launchersMissing.add("hello");
    fake.calls.length = 0;
    expect((await post(srv, token, "/api/apps/hello/restart")).status).toBe(
      200,
    );
    expect(effects(srv)).toEqual(["ensureLauncher:hello", "restart:hello"]);
    expect((await appsList(srv, owner.rawSessionId)).hello).toBe("running");

    expect((await post(srv, token, "/api/apps/hello/stop")).status).toBe(200);
    fake.launchersMissing.add("hello");
    fake.calls.length = 0;
    expect((await post(srv, token, "/api/apps/hello/start")).status).toBe(200);
    expect(effects(srv)).toEqual(["ensureLauncher:hello", "start:hello"]);
    expect((await appsList(srv, owner.rawSessionId)).hello).toBe("running");
  });
});
