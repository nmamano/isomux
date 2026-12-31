// The ONE test that drives real systemd. Gated behind ISOMUX_TEST_SYSTEMD=1
// (`bun run test:systemd`), so `bun test` never runs it.
//
// Why a separate gate from ISOMUX_TEST_LIVE: that flag means "spend real model
// credits", and this test spends none. Conflating them would make a systemd
// check cost money and an LLM check create unit files, and someone would then
// stop running whichever half they were not after.
//
// Why it exists at all: everything under it is a claim about a program isomux
// does not control - unit-file syntax systemd accepts, whether $PORT actually
// reaches the process, whether Restart=on-failure counts what we read as
// restartCount. A fake can only prove we send the strings we meant to send.
//
// CLEANUP IS THE SAFETY PROPERTY. Units are machine-global, so this file uses
// its own `isomux-app-test-.live-<pid>-` prefix - which cannot collide with the
// production `isomux-app-<name>` namespace - and tears every unit down in a
// finally + afterAll, so a failing assertion never leaves a service behind.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { bindProbe, APP_PORT_MIN, APP_PORT_MAX } from "./app-registry.ts";
import {
  createAppSupervisor,
  createSystemdHost,
  type AppSupervisor,
} from "./app-supervisor.ts";
import {
  cleanupFailure,
  checkLiveTestResidue,
  cleanupLiveTestUnit,
} from "./test-support/live-unit-cleanup.ts";
import { reconcileAppUrls } from "./app-url-reconcile.ts";
import { appPublicUrl } from "./app-domain.ts";
import { defaultMemoryMb, serverResources } from "./app-resources.ts";
import { appSecretsPath, renderSecretsEnv } from "./app-secrets.ts";
import type { AppRecord } from "../shared/types.ts";

const LIVE = process.env.ISOMUX_TEST_SYSTEMD === "1";
const suite = LIVE ? describe : describe.skip;

// Distinct per process, and structurally incapable of being a production unit
// name: the `.` cannot appear in an app name, so nothing the registry can
// produce renders into this namespace (the same rule unitPrefixFor uses).
const UNIT_PREFIX = `isomux-app-test-.live-${process.pid}-`;
const APP_NAME = "probe";

const tmpRoot = LIVE
  ? mkdtempSync(join(tmpdir(), "isomux-app-live-"))
  : join(tmpdir(), "unused");

let supervisor: AppSupervisor | null = null;
let cleanStart = false;

beforeAll(() => {
  if (!LIVE) return;
  const failure = cleanupFailure(checkLiveTestResidue(createSystemdHost()));
  if (failure) throw failure;
  cleanStart = true;
});
// The office's app-host domain for this test, moved by hand: there is no boot
// here to freeze the real one, and moving it is exactly the transition boot URL
// reconciliation exists for.
let liveDomain: string | null = null;

// Runs whatever happened above it, because the cleanup must not depend on the
// test body reaching its own teardown call - an assertion that fails partway
// through skips everything after it.
//
// And it ASSERTS rather than hoping. A swallowed cleanup failure is the worst
// outcome available here: the suite goes green while a real service is left
// running on the machine, which is the exact thing the isolation rail exists to
// prevent. So a residue check that fails must fail the run and say what is
// still there.
afterAll(() => {
  if (!LIVE) return;
  if (!cleanStart) {
    rmSync(tmpRoot, { recursive: true, force: true });
    return;
  }
  const host = createSystemdHost();
  const unit = `${UNIT_PREFIX}${APP_NAME}.service`;
  // The janitor is deliberately NOT supervisor.teardown(): teardown is strict
  // by design and refuses to remove anything it cannot prove is stopped, which
  // is right for a delete and wrong for a cleanup whose only job is that
  // nothing survives. It lives in test-support and is unit-tested against a
  // fake host (live-unit-cleanup.test.ts), because it only ever RUNS on a box
  // with real systemd and would otherwise be the least-tested code here while
  // carrying the highest consequence.
  const outcome = cleanupLiveTestUnit(
    host,
    {
      unit,
      unitFile: join(host.unitDir, unit),
      enableSymlink: join(host.unitDir, "default.target.wants", unit),
      launcher: join(tmpRoot, "units 50%", `${APP_NAME}.sh`),
    },
    { exists: existsSync, lexists: lstatSafe },
  );
  // Only after the launcher has been inspected.
  rmSync(tmpRoot, { recursive: true, force: true });
  const failure = cleanupFailure(outcome);
  if (failure) throw failure;
});

function lstatSafe(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(
  what: string,
  budgetMs: number,
  probe: () => T | Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + budgetMs;
  let last: T;
  for (;;) {
    last = await probe();
    if (done(last)) return last;
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${what}; last saw ${JSON.stringify(last)}`,
      );
    }
    await sleep(250);
  }
}

suite("app-supervisor against real systemd", () => {
  it("installs, serves on the injected port, survives a kill, takes an updated command, and cleans up", async () => {
    const host = createSystemdHost();
    // The launcher lives in the temp root, not the real state dir - the only
    // thing this test writes outside its own directory is the unit file, and
    // that is the thing under test.
    const launcherDir = join(tmpRoot, "units 50%");
    const secretsDir = join(tmpRoot, "secrets 50%", "apps");
    supervisor = createAppSupervisor({
      host: { ...host, launcherDir },
      unitPrefix: UNIT_PREFIX,
      // The office's app-host domain, as a variable this test can move: the
      // real one is frozen at boot and there is no boot here. Starting at null
      // is the plain-HTTP office every dev box is.
      appHostDomain: () => liveDomain,
      // Task c7007f8b. A space and a percent sign, as for the launcher dir.
      secretsDir,
    });

    // A real free port from the app window, probed the way the registry does.
    let port = 0;
    for (let p = APP_PORT_MAX; p >= APP_PORT_MIN; p--) {
      if (bindProbe(p)) {
        port = p;
        break;
      }
    }
    expect(port).toBeGreaterThan(0);

    // A space AND a percent sign, deliberately: `%` is a systemd specifier
    // and a space is what quoting exists for, and the two directives that
    // carry these paths are escaped by DIFFERENT rules (WorkingDirectory is
    // not quote-parsed, Environment and ExecStart are). Asserting our
    // renderer's output only proves we wrote what we meant to write; putting
    // the awkward characters through a real systemd is what proves the rules
    // are right.
    const cwd = join(tmpRoot, "app dir 100%");
    rmSync(cwd, { recursive: true, force: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(
      join(cwd, "server.js"),
      // Reads PORT from the environment - never a literal - so a unit that
      // failed to inject it cannot pass this test. Same for the token, which
      // arrives by a DIFFERENT systemd mechanism (an EnvironmentFile, with its
      // own quoting rules) and whose absence is tolerated by design - so the
      // only honest check is asking the running process what it got.
      `Bun.serve({\n` +
        `  port: Number(process.env.PORT),\n` +
        `  fetch: (req) => new URL(req.url).pathname === "/secret"\n` +
        `    ? new Response(process.env.VAULT_SECRET ?? "no-secret")\n` +
        `    : new Response(\n` +
        `    (process.env.ISOMUX_APP_DATA_DIR ?? "no-data-dir") + "|" +\n` +
        `    (process.env.ISOMUX_APP_TOKEN ?? "no-token") + "|" +\n` +
        `    (process.env.ISOMUX_APP_URL ?? "no-url")),\n` +
        `});\n` +
        `console.log("probe listening on " + process.env.PORT);\n`,
    );

    const dataDir = join(tmpRoot, "data 25%");
    mkdirSync(dataDir, { recursive: true });
    const app: AppRecord = {
      name: APP_NAME,
      hostLabel: APP_NAME,
      hostGen: 1,
      port,
      command: "bun server.js",
      cwd,
      dataDir,
      userId: "u-live",
      username: "live",
      createdBy: "app-supervisor.live.test",
      createdAt: Date.now(),
    };

    // The token, provisioned BEFORE the install exactly as the register route
    // does it - a process's environment is fixed at exec.
    const token = "tok_live-ABC_123";

    // A vault value with every character systemd's EnvironmentFile or a
    // shell treats specially (task c7007f8b). Written before the install,
    // as sync writes it before an app's next start.
    const vaultSecret = `a b"c'd\\e$f#g\`h\${HOME}%i\\\\j\\"k ;l=m\\n`;
    mkdirSync(secretsDir, { recursive: true });
    writeFileSync(
      appSecretsPath(secretsDir, APP_NAME),
      renderSecretsEnv({ VAULT_SECRET: vaultSecret }),
      { mode: 0o600 },
    );

    try {
      supervisor.provisionToken(APP_NAME, token);
      supervisor.install(app);

      // 1. It actually serves, on the port isomux chose, with the data dir
      //    isomux handed it. `bun` resolving at all is the PATH story working.
      const body = await until(
        "the app to answer on its allocated port",
        20_000,
        async () => {
          try {
            const res = await fetch(`http://127.0.0.1:${port}/`);
            return await res.text();
          } catch {
            return null;
          }
        },
        (text) => text !== null,
      );
      // The data dir AND the token: both injected, both read back out of the
      // running process. The launcher directory here has a space and a percent
      // sign in it, so this is also the proof that the EnvironmentFile path is
      // escaped by the right rule (unquoted, like WorkingDirectory).
      // "no-url", not an empty string: an office with no app hostnames must
      // leave the variable UNSET, and only the running process can prove that
      // systemd did not define it as empty.
      expect(body).toBe(`${dataDir}|${token}|no-url`);
      // The vault value, byte for byte, as the running process got it.
      expect(
        await (await fetch(`http://127.0.0.1:${port}/secret`)).text(),
      ).toBe(vaultSecret);
      expect(supervisor.readToken(APP_NAME)).toBe(token);
      expect(supervisor.states([APP_NAME]).get(APP_NAME)).toEqual({
        state: "running",
        restartCount: 0,
      });

      // 1b. THE OFFICE GAINS A DOMAIN, and the boot pass runs for real against
      //     real systemd. Nothing about the app changed - only the office's
      //     public origin did - so this is the whole claim of the slice: the
      //     unit is rewritten, systemd picks the rewrite up, and the process
      //     that comes back knows its own address. A fake can prove we wrote
      //     the string; only this can prove the app receives it.
      const urlDeps = {
        list: () => [app],
        expectedUrl: (a: AppRecord) => appPublicUrl(a.hostLabel, liveDomain),
        readUnitFile: (n: string) => supervisor!.readUnitFile(n),
        restoreUnitFile: (n: string, c: string) =>
          supervisor!.restoreUnitFile(n, c),
        regenerateFiles: (a: AppRecord) => supervisor!.regenerateFiles(a),
        reloadUnits: (n: readonly string[]) => supervisor!.reloadUnits(n),
        states: (names: readonly string[]) => supervisor!.states(names),
        restart: (n: string) => supervisor!.restart(n),
      };
      liveDomain = "office.example";
      const urlReport = reconcileAppUrls(urlDeps);
      expect(urlReport.converged).toEqual([APP_NAME]);
      expect(urlReport.restarted).toEqual([APP_NAME]);
      const addressed = await until(
        "the app to answer knowing its own address",
        20_000,
        async () => {
          try {
            return await (await fetch(`http://127.0.0.1:${port}/`)).text();
          } catch {
            return null;
          }
        },
        (text) =>
          text?.endsWith(`|https://${APP_NAME}.office.example`) ?? false,
      );
      expect(addressed).toBe(
        `${dataDir}|${token}|https://${APP_NAME}.office.example`,
      );

      // ...and the NEXT boot does nothing at all. Proven by the process
      // itself: same PID afterwards means nothing was restarted, which is what
      // keeps every subsequent office restart from bouncing every app.
      const pidNow = () =>
        host
          .run([
            "systemctl",
            "--user",
            "show",
            supervisor!.unitName(APP_NAME),
            "--property=MainPID",
            "--value",
          ])
          .stdout.trim();
      const settledPid = pidNow();
      expect(Number(settledPid)).toBeGreaterThan(0);
      const secondPass = reconcileAppUrls(urlDeps);
      expect(secondPass.converged).toEqual([]);
      expect(secondPass.restarted).toEqual([]);
      expect(pidNow()).toBe(settledPid);

      // 2. Killed, it comes back, and the restart is COUNTED - which is what
      //    the Apps tab will show as a crash loop.
      const mainPid = Number(
        host
          .run([
            "systemctl",
            "--user",
            "show",
            supervisor.unitName(APP_NAME),
            "--property=MainPID",
            "--value",
          ])
          .stdout.trim(),
      );
      expect(mainPid).toBeGreaterThan(0);
      process.kill(mainPid, "SIGKILL");
      const after = await until(
        "systemd to restart the app and count it",
        30_000,
        () => supervisor!.states([APP_NAME]).get(APP_NAME)!,
        (runtime) => runtime.restartCount >= 1,
      );
      expect(after.restartCount).toBeGreaterThanOrEqual(1);

      // 3. Its own stdout is reachable as logs.
      const logs = await until(
        "the app's own output to reach journald",
        15_000,
        () => supervisor!.logs(APP_NAME, 50),
        (lines) => lines.some((l) => l.includes("probe listening on")),
      );
      expect(logs.join("\n")).toContain(String(port));

      // 4. Its command is CHANGED, and the running app comes back on the new
      //    one. Everything a fake can prove about reinstall stops at "we sent
      //    the right strings": whether systemd actually picks up a rewritten
      //    unit after a daemon-reload, and whether the restart lands on the new
      //    launcher rather than the cached old one, is a claim about systemd.
      writeFileSync(
        join(cwd, "server2.js"),
        `Bun.serve({\n` +
          `  port: Number(process.env.PORT),\n` +
          `  fetch: () => new Response("updated|" + (process.env.ISOMUX_APP_TOKEN ?? "no-token")),\n` +
          `});\n`,
      );
      supervisor.reinstall({ ...app, command: "bun server2.js" });
      const updated = await until(
        "the app to answer with its NEW command's response",
        20_000,
        async () => {
          try {
            const res = await fetch(`http://127.0.0.1:${port}/`);
            return await res.text();
          } catch {
            return null;
          }
        },
        (text) => text?.startsWith("updated") ?? false,
      );
      // The SAME token after an update: the file is not among the regenerated
      // ones, so a PATCH cannot rotate what isomux could never rewrite (it
      // holds only the hash).
      expect(updated).toBe(`updated|${token}`);
      expect(supervisor.states([APP_NAME]).get(APP_NAME)?.state).toBe(
        "running",
      );

      // 4b. A unit file changed on disk WITHOUT a reload is not what systemd
      //     is running - the fact no on-disk check can establish, and the
      //     reason boot reconciliation reloads before it trusts one. Written
      //     through the host directly, because that is exactly the state an
      //     install that died at daemon-reload leaves behind.
      const unitFile = join(host.unitDir, `${UNIT_PREFIX}${APP_NAME}.service`);
      const onDisk = readFileSync(unitFile, "utf-8");
      host.writeFile(unitFile, onDisk + "\n# touched without a reload\n");
      const needsReload = () =>
        host
          .run([
            "systemctl",
            "--user",
            "show",
            supervisor!.unitName(APP_NAME),
            "--property=NeedDaemonReload",
            "--value",
          ])
          .stdout.trim();
      expect(needsReload()).toBe("yes"); // systemd knows it is behind
      supervisor.reloadUnits([APP_NAME]);
      expect(needsReload()).toBe("no"); // ...and now it is not
      expect(supervisor.states([APP_NAME]).get(APP_NAME)?.state).toBe(
        "running",
      ); // a reload activates nothing and stops nothing

      // 5. And a stopped app is NOT started by a reinstall. The API's whole
      //    promise here is that PATCH preserves activation intent, and this is
      //    the half that would be silent if it broke: an app the user stopped
      //    coming back to life on an unrelated edit.
      supervisor.stop(APP_NAME);
      await until(
        "the app to come to rest",
        15_000,
        () => supervisor!.states([APP_NAME]).get(APP_NAME)!.state,
        (state) => state === "stopped",
      );
      supervisor.reinstall({ ...app, command: "bun server.js" });
      // Given a moment to be wrong in: a restart triggered by mistake would
      // have systemd report `activating` or `active` well inside this window.
      await sleep(2000);
      expect(supervisor.states([APP_NAME]).get(APP_NAME)?.state).toBe(
        "stopped",
      );
    } finally {
      supervisor.teardown(APP_NAME);
    }

    // 6. Nothing is left: no unit file, no launcher, and systemd has
    //    forgotten the unit entirely.
    expect(
      existsSync(join(host.unitDir, `${UNIT_PREFIX}${APP_NAME}.service`)),
    ).toBe(false);
    expect(existsSync(join(launcherDir, `${APP_NAME}.sh`))).toBe(false);
    expect(existsSync(join(launcherDir, `${APP_NAME}.env`))).toBe(false);
    expect(supervisor.states([APP_NAME]).get(APP_NAME)?.state).toBe("unknown");
    const listed = host.run([
      "systemctl",
      "--user",
      "list-units",
      "--all",
      "--no-legend",
      `${UNIT_PREFIX}*`,
    ]);
    expect(listed.stdout.trim()).toBe("");
    // The enable symlink is a separate artifact from the unit file, and a
    // leftover one makes systemd complain about a missing unit on every
    // subsequent daemon-reload.
    expect(
      existsSync(
        join(
          host.unitDir,
          "default.target.wants",
          `${UNIT_PREFIX}${APP_NAME}.service`,
        ),
      ),
    ).toBe(false);
    const files = host.run([
      "systemctl",
      "--user",
      "list-unit-files",
      "--no-legend",
      `${UNIT_PREFIX}*`,
    ]);
    expect(files.stdout.trim()).toBe("");
  }, 120_000);

  // Task 74638432. Uses the same unit name as the case above, which is gone by
  // now, so the janitor in afterAll covers both.
  it("limits: a boot repairs a running app, and a stop at the memory limit is told from every other stop", async () => {
    const host = createSystemdHost();
    const launcherDir = join(tmpRoot, "units 50%");
    supervisor = createAppSupervisor({
      host: { ...host, launcherDir },
      unitPrefix: UNIT_PREFIX,
      appHostDomain: () => null,
      secretsDir: join(tmpRoot, "secrets 50%", "apps"),
      cacheMs: 0,
    });
    const cwd = join(tmpRoot, "limits dir");
    mkdirSync(cwd, { recursive: true });
    const prop = (name: string) =>
      host
        .run([
          "systemctl",
          "--user",
          "show",
          supervisor!.unitName(APP_NAME),
          `--property=${name}`,
          "--value",
        ])
        .stdout.trim();
    const limits = () => {
      const dir = `/sys/fs/cgroup${prop("ControlGroup")}`;
      const read = (file: string) =>
        readFileSync(join(dir, file), "utf8").trim();
      const memory = read("memory.max");
      // systemd turns the cpu controller off when no unit beside this one has
      // a CPU limit, and the file goes with it: no file is no limit.
      let cpu = "max";
      try {
        cpu = read("cpu.max");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      return { memory, cpu };
    };
    const runtime = () => supervisor!.states([APP_NAME]).get(APP_NAME)!;
    const app: AppRecord = {
      name: APP_NAME,
      hostLabel: APP_NAME,
      hostGen: 1,
      port: APP_PORT_MAX,
      // Each file in the app's folder makes the next start do one thing.
      command: [
        "if [ -e grow ]; then rm grow",
        // Without swap the kernel kills at the limit instead of swapping.
        'echo 0 > "/sys/fs/cgroup$(cut -d: -f3- /proc/self/cgroup)/memory.swap.max"',
        "exec python3 -c 'b = b\"x\" * (300 << 20)'; fi",
        "if [ -e finish ]; then exit 0; fi",
        "exec sleep 600",
      ].join("\n"),
      cwd,
      dataDir: cwd,
      userId: "u-live",
      username: "live",
      createdBy: "app-supervisor.live.test",
      createdAt: 1,
      memoryMb: 512,
      cpus: 1,
    };
    const { memoryMb: _m, cpus: _c, ...old } = app;
    const marker = join(launcherDir, `${APP_NAME}.oom`);
    try {
      // 1. The limits every released version wrote, on a running app. Then the
      //    boot pass for a record that states none: raised, and not restarted.
      supervisor.install(app);
      expect(limits()).toEqual({
        memory: String(512 * 1024 * 1024),
        cpu: "100000 100000",
      });
      const pid = prop("MainPID");
      expect(supervisor.unitLimitsCurrent(old)).toBe(false);
      supervisor.regenerateFiles(old);
      // Its answer is not asserted: any other reload of this user manager can
      // come first. The limits below are the proof.
      supervisor.reloadUnits([APP_NAME]);
      const want = String(defaultMemoryMb(serverResources()) * 1024 * 1024);
      await until(
        "the running app to get its new limits",
        5_000,
        limits,
        // Both at once: the cpu file can go before the new memory limit is in.
        (now) => now.memory === want && now.cpu.startsWith("max"),
      );
      expect(prop("MainPID")).toBe(pid);
      expect(supervisor.unitLimitsCurrent(old)).toBe(true);

      // 2. Killed at its limit: the app comes back and says why.
      writeFileSync(join(cwd, "grow"), "");
      supervisor.reinstall({ ...app, memoryMb: 100 });
      const back = await until(
        "the app to come back after its memory limit",
        20_000,
        runtime,
        (now) => now.restartCount === 1 && now.state === "running",
      );
      expect(back.memoryLimitHit).toEqual({ limitMb: 100, stopped: true });
      expect(supervisor.logs(APP_NAME, 50).join("\n")).toContain("100");

      // 3. Any other death says nothing about memory.
      process.kill(Number(prop("MainPID")), "SIGKILL");
      const crashed = await until(
        "the app to come back after a crash",
        20_000,
        runtime,
        (now) => now.restartCount === 2 && now.state === "running",
      );
      expect(crashed.memoryLimitHit).toBeUndefined();
      expect(existsSync(marker)).toBe(false);

      // 4. The hook leaves a clean exit clean: at rest, not started again.
      writeFileSync(join(cwd, "finish"), "");
      supervisor.restart(APP_NAME);
      await until(
        "the app to finish",
        10_000,
        runtime,
        (now) => now.state === "stopped",
      );
      // Longer than the restart delay of a failed app.
      await sleep(2_500);
      expect(runtime()).toEqual({ state: "stopped", restartCount: 0 });
    } finally {
      supervisor.teardown(APP_NAME);
    }
  }, 90_000);
});
