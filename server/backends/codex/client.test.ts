// Real-process lifecycle tests for JsonRpcLiteClient.close().
//
// These spawn ACTUAL OS processes (not a FakeBackend / JS stub) on purpose: the
// bug they guard against is a leaked subprocess - a `close()` that drops the
// session object server-side but leaves the codex child (and its native
// grandchild) hung in the kernel, never reclaiming ~165MB. A JS no-op stub
// cannot observe that; only a real pid can. We point `codexBin` at a tiny bash
// script that behaves like a stubborn subprocess and assert the pids are gone.
import { describe, it, expect, afterEach } from "bun:test";
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { JsonRpcLiteClient, setCodexKillGraceMsForTests } from "./client.ts";
import {
  officeAgentHost,
  localAgentHost,
  setOfficeAgentHost,
  type AgentChild,
  type AgentHost,
} from "../../agent-host.ts";
import {
  EXPECTED,
  SECRET_VALUE,
  secretAgentEnvironment,
} from "../../test-support/secret-env-fixture.ts";
import { setVendorReach, vendorReach, type Reach } from "../vendor-reach.ts";

const tmpDirs: string[] = [];

// The grace of the two cases that wait it out: long enough to see that the
// native outlives its launcher. client-stop.test.ts runs the office's own (2 s).
const SHORT_GRACE_MS = 800;

afterEach(() => {
  setCodexKillGraceMsForTests(null);
  for (const d of tmpDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

// pid liveness probe. signal 0 performs error checking without delivering a
// signal: it throws ESRCH once the process (and its zombie) is fully reaped.
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitFor(
  pred: () => boolean,
  timeoutMs: number,
  intervalMs = 25,
): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (pred()) return true;
    if (Date.now() - start >= timeoutMs) return false;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// Write a fake "codex" launcher: a bash script that forks a grandchild sleeper
// (modeling the native codex process the real launcher spawns), reports the
// grandchild pid to a file, then parks. `trapMode==="ignore"` makes it ignore
// SIGTERM, forcing the SIGKILL escalation; "ignore-native" makes only the
// grandchild ignore it, so the launcher exits first; otherwise SIGTERM (the
// default disposition) takes it down promptly.
function writeFakeLauncher(dir: string): string {
  const script = join(dir, "fake-codex.sh");
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      'if [ "$1" = "ignore" ]; then trap "" TERM INT; fi',
      'if [ "$1" = "ignore-native" ]; then',
      // The grandchild reports its pid only once its trap is set.
      '  (trap "" TERM; echo "$BASHPID" > "$GC_PIDFILE"; exec sleep 600) &',
      "else",
      "  sleep 600 &",
      '  echo "$!" > "$GC_PIDFILE"',
      "fi",
      "wait",
      "",
    ].join("\n"),
  );
  chmodSync(script, 0o755);
  return script;
}

function makeClient(args: string[]): {
  client: JsonRpcLiteClient;
  pidFile: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "codex-client-test-"));
  tmpDirs.push(dir);
  const pidFile = join(dir, "grandchild.pid");
  const bin = writeFakeLauncher(dir);
  const client = new JsonRpcLiteClient({
    codexBin: bin,
    args,
    cwd: dir,
    // Full env so the script finds bash/sleep on PATH; GC_PIDFILE tells the
    // fake where to report its grandchild pid.
    env: { ...process.env, GC_PIDFILE: pidFile },
    skipSafetyPreflightForTestProbe: true,
  });
  return { client, pidFile };
}

async function readGrandchildPid(pidFile: string): Promise<number> {
  const ok = await waitFor(() => {
    try {
      return readFileSync(pidFile, "utf8").trim().length > 0;
    } catch {
      return false;
    }
  }, 4000);
  if (!ok) throw new Error("grandchild never reported its pid");
  return Number(readFileSync(pidFile, "utf8").trim());
}

describe("JsonRpcLiteClient.close - real process reaping", () => {
  for (const [label, args, disableFeatures] of [
    ["default args", undefined, undefined],
    ["custom args", ["app-server", "-c", "analytics.enabled=true"], undefined],
    ["features off at launch", undefined, ["one_flag", "other_flag"]],
  ] as const) {
    it(`pins analytics, the update check and the remote feature gates off on the subprocess argv (${label})`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "codex-telemetry-test-"));
      tmpDirs.push(dir);
      const argvFile = join(dir, "argv");
      const bin = join(dir, "codex.sh");
      writeFileSync(
        bin,
        '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGV_FILE"\nexec sleep 600\n',
      );
      chmodSync(bin, 0o755);
      const client = new JsonRpcLiteClient({
        codexBin: bin,
        ...(args ? { args: [...args] } : {}),
        ...(disableFeatures ? { disableFeatures } : {}),
        env: { ...process.env, ARGV_FILE: argvFile },
        skipSafetyPreflightForTestProbe: true,
      });
      try {
        await client.start();
        expect(
          await waitFor(() => {
            try {
              return readFileSync(argvFile, "utf8").includes(
                "analytics.enabled",
              );
            } catch {
              return false;
            }
          }, 4000),
        ).toBe(true);
        expect(readFileSync(argvFile, "utf8").trim().split("\n")).toEqual([
          ...(args ?? ["app-server", "--listen", "stdio://"]),
          "-c",
          "analytics.enabled=false",
          "-c",
          "check_for_update_on_startup=false",
          // Not -c: Codex 0.179 deprecates it for features.
          ...["statsig_gates", ...(disableFeatures ?? [])].flatMap((key) => [
            "--disable",
            key,
          ]),
        ]);
      } finally {
        await client.close();
      }
    }, 15_000);
  }

  // Task 3a33f602: Codex reads a -c value as TOML, so the path goes as a TOML
  // string. The cases above, with no catalog, pass no such key.
  it("gives the App Server its model catalog as a TOML string", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-catalog-arg-"));
    tmpDirs.push(dir);
    const argvFile = join(dir, "argv");
    const bin = join(dir, "codex.sh");
    writeFileSync(
      bin,
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGV_FILE.new"\nmv "$ARGV_FILE.new" "$ARGV_FILE"\nexec sleep 600\n',
    );
    chmodSync(bin, 0o755);
    const path = '/srv/a "quoted" \\ folder/models.json';
    const client = new JsonRpcLiteClient({
      codexBin: bin,
      modelCatalogPath: path,
      env: { ...process.env, ARGV_FILE: argvFile },
      skipSafetyPreflightForTestProbe: true,
    });
    try {
      await client.start();
      expect(await waitFor(() => existsSync(argvFile), 4000)).toBe(true);
      const argv = readFileSync(argvFile, "utf8").trim().split("\n");
      const at = argv.findIndex((arg) => arg.startsWith("model_catalog_json="));
      expect(argv[at - 1]).toBe("-c");
      expect(Bun.TOML.parse(argv[at]!)).toEqual({ model_catalog_json: path });
    } finally {
      await client.close();
    }
  }, 15_000);

  // Task 7fb543c9: Codex fetches its model list from chatgpt.com at each
  // thread start, and waits for it when a firewall refuses or drops the
  // host. A launch whose host does not answer turns the fetch off; Codex
  // then uses its built-in list.
  for (const [answer, offline] of [
    ["answered", false],
    ["refused", true],
    ["silent", true],
  ] as const) {
    it(`asks whether chatgpt.com answers, and turns the model list fetch ${offline ? "off" : "on"} when it is ${answer}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "codex-model-list-test-"));
      tmpDirs.push(dir);
      const argvFile = join(dir, "argv");
      const bin = join(dir, "codex.sh");
      writeFileSync(
        bin,
        '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGV_FILE"\nexec sleep 600\n',
      );
      chmodSync(bin, 0o755);
      const asked: string[] = [];
      const ask = (host: string): Reach => {
        asked.push(host);
        return answer;
      };
      const before = vendorReach();
      setVendorReach({ reachNow: ask, reach: async (host) => ask(host) });
      const client = new JsonRpcLiteClient({
        codexBin: bin,
        env: { ...process.env, ARGV_FILE: argvFile },
        skipSafetyPreflightForTestProbe: true,
      });
      try {
        await client.start();
        expect(
          await waitFor(() => {
            try {
              return readFileSync(argvFile, "utf8").includes(
                "check_for_update_on_startup",
              );
            } catch {
              return false;
            }
          }, 4000),
        ).toBe(true);
        expect(asked.length).toBeGreaterThan(0);
        expect(new Set(asked)).toEqual(new Set(["chatgpt.com"]));
        expect(readFileSync(argvFile, "utf8").trim().split("\n")).toEqual([
          "app-server",
          "--listen",
          "stdio://",
          "-c",
          "analytics.enabled=false",
          "-c",
          "check_for_update_on_startup=false",
          ...(offline ? ["-c", "features.api_key_model_discovery=false"] : []),
          "--disable",
          "statsig_gates",
        ]);
      } finally {
        setVendorReach(before);
        await client.close();
      }
    }, 15_000);
  }

  it("SIGKILL-escalates a SIGTERM-ignoring child AND reaps the native grandchild", async () => {
    setCodexKillGraceMsForTests(SHORT_GRACE_MS);
    const { client, pidFile } = makeClient(["ignore"]);
    await client.start();
    const launcherPid = client.pid();
    expect(launcherPid).toBeDefined();
    const grandchildPid = await readGrandchildPid(pidFile);

    // Both alive before close.
    expect(isAlive(launcherPid!)).toBe(true);
    expect(isAlive(grandchildPid)).toBe(true);

    await client.close();

    // The child ignores SIGTERM, so its death proves the SIGKILL escalation
    // fired; the grandchild's death proves the kill reached the whole process
    // group (it shares the detached launcher's group), not just the launcher.
    const launcherGone = await waitFor(() => !isAlive(launcherPid!), 6000);
    const grandchildGone = await waitFor(() => !isAlive(grandchildPid), 6000);
    expect(launcherGone).toBe(true);
    expect(grandchildGone).toBe(true);
  }, 10000);

  // Task 14e12aa8: the launcher dies on SIGTERM at once, and its exit must
  // not cancel the SIGKILL that ends a native still shutting down (or hung).
  it("SIGKILLs the native grandchild after the grace when only the launcher dies on SIGTERM", async () => {
    setCodexKillGraceMsForTests(SHORT_GRACE_MS);
    const { client, pidFile } = makeClient(["ignore-native"]);
    await client.start();
    const launcherPid = client.pid()!;
    const grandchildPid = await readGrandchildPid(pidFile);
    try {
      await client.close();
      const launcherGone = await waitFor(() => !isAlive(launcherPid), 1000);
      // The enabling condition: SIGTERM did not end the grandchild.
      const grandchildOutlivedLauncher = isAlive(grandchildPid);
      const grandchildGone = await waitFor(
        () => !isAlive(grandchildPid),
        SHORT_GRACE_MS + 2000,
      );
      expect({
        launcherGone,
        grandchildOutlivedLauncher,
        grandchildGone,
      }).toEqual({
        launcherGone: true,
        grandchildOutlivedLauncher: true,
        grandchildGone: true,
      });
    } finally {
      try {
        process.kill(grandchildPid, "SIGKILL");
      } catch {}
    }
  }, 10000);

  it("reaps a well-behaved child (and grandchild) on SIGTERM, before the SIGKILL grace elapses", async () => {
    const { client, pidFile } = makeClient(["default"]);
    await client.start();
    const launcherPid = client.pid();
    const grandchildPid = await readGrandchildPid(pidFile);
    expect(isAlive(launcherPid!)).toBe(true);
    expect(isAlive(grandchildPid)).toBe(true);

    await client.close();

    // SIGTERM (default disposition) takes the group down well under the 2s
    // SIGKILL grace - assert it's gone fast so a regression that relies only
    // on the slow escalation would still be caught here.
    const gone = await waitFor(
      () => !isAlive(launcherPid!) && !isAlive(grandchildPid),
      1500,
    );
    expect(gone).toBe(true);
  }, 10000);
});

// Regression guard for the 2026-05-12 boot crash (fixed by 0053e83).
//
// When spawn fails, child.pid is undefined, so write() throws synchronously and
// request() rethrows before `return promise`. The pending entry MUST be dropped
// from the map on that path: the promise created inside request() was never
// returned, so nothing ever attaches a handler to it. If it stays registered,
// the async child.on("error") that follows calls failAllPending() and rejects
// it with no awaiter - Bun reports an unhandled rejection and kills the whole
// server process. The caller's own rejection (request()'s async-function
// promise) is a DIFFERENT object and is handled normally, which is why the
// crash looked impossible from reading the await chain.
//
// SCOPE: this guards the observable symptom (a stray unhandled rejection), which
// is the thing that actually killed the server. It does NOT independently pin
// 0053e83's pending.delete, because the later 2a70478 added a noop
// promise.catch() that suppresses the report without un-orphaning the promise -
// with that in place, removing pending.delete keeps this test green. The
// structural invariant cannot be asserted from outside either, since
// failAllPending() clears the map on its way out and the error event's timing
// relative to the caller's await is not deterministic. Verified by mutation:
// green with either fix alone, RED with both removed.
describe("JsonRpcLiteClient.request - spawn failure", () => {
  it("rejects the caller without orphaning a rejected pending promise", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    // Installing this listener also suppresses Bun's default crash-on-unhandled
    // -rejection, so a regression surfaces as a failed assertion here rather
    // than as the test runner itself dying.
    process.on("unhandledRejection", onUnhandled);
    try {
      const dir = mkdtempSync(join(tmpdir(), "codex-client-test-"));
      tmpDirs.push(dir);
      const client = new JsonRpcLiteClient({
        codexBin: join(dir, "no-such-codex-binary"),
        cwd: dir,
        // Explicit CODEX_HOME so withIsomuxCodexHome() doesn't create state
        // under the real ~/.isomux while tests run.
        env: { ...process.env, CODEX_HOME: dir },
        skipSafetyPreflightForTestProbe: true,
      });
      await client.start();

      // The caller sees a normal rejection carrying the actionable hint.
      let rejection: unknown = null;
      try {
        await client.request("initialize", {});
      } catch (err) {
        rejection = err;
      }
      expect((rejection as Error | null)?.message).toMatch(/failed to launch/);

      // child.on("error") marks the client closed and fails what is pending;
      // one more macrotask lets an unhandled-rejection report land.
      expect(await waitFor(() => client.isClosed(), 4000)).toBe(true);
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  }, 10000);
});

describe("an agent with secrets in scope (secrets design, section 2.3)", () => {
  it("the Codex app-server process gets the placeholders and the proxy and CA variables, never the value", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-client-secrets-"));
    tmpDirs.push(dir);
    const out = join(dir, "env.out");
    const script = join(dir, "fake-codex-env.sh");
    writeFileSync(
      script,
      ["#!/usr/bin/env bash", `env > "${out}"`, "sleep 600", ""].join("\n"),
    );
    chmodSync(script, 0o755);
    const client = new JsonRpcLiteClient({
      codexBin: script,
      args: [],
      cwd: dir,
      env: { ...secretAgentEnvironment(), PATH: process.env.PATH },
      skipSafetyPreflightForTestProbe: true,
    });
    void client.start().catch(() => {});
    try {
      const ok = await waitFor(() => {
        try {
          return readFileSync(out, "utf8").includes("NODE_USE_ENV_PROXY=");
        } catch {
          return false;
        }
      }, 2000);
      expect(ok).toBe(true);
      const lines = readFileSync(out, "utf8").split("\n");
      for (const [name, value] of Object.entries(EXPECTED))
        expect(lines, name).toContain(`${name}=${value}`);
      expect(lines.join("\n")).not.toContain(SECRET_VALUE);
    } finally {
      await client.close();
    }
  });
});

// A close() while start() awaits before its spawn must stop the spawn: the
// child would start after the only kill its caller sends, and run until the
// office stops (task 2b3af8e4: account probes that timed out in this window
// left one app-server each). The vendor reach check holds start() at an
// await before the spawn, and the host counts spawns.
describe("JsonRpcLiteClient.start - close before the spawn", () => {
  async function startHeld(
    closeInWindow: boolean,
  ): Promise<{ held: string; outcome: string; spawned: number }> {
    const dir = mkdtempSync(join(tmpdir(), "codex-start-close-test-"));
    tmpDirs.push(dir);
    let reached!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const children: AgentChild[] = [];
    const reachBefore = vendorReach();
    setVendorReach({
      reachNow: () => "answered",
      reach: async () => {
        reached();
        await gate;
        return "answered";
      },
    });
    const host: AgentHost = {
      ...localAgentHost,
      spawnChild: (argv, options) => {
        const child = localAgentHost.spawnChild(argv, options);
        children.push(child);
        return child;
      },
    };
    const previous = officeAgentHost();
    setOfficeAgentHost(host);
    const client = new JsonRpcLiteClient({
      codexBin: writeFakeLauncher(dir),
      args: ["app-server"],
      cwd: dir,
      env: {
        ...process.env,
        CODEX_HOME: join(dir, "codex-home"),
        GC_PIDFILE: join(dir, "grandchild.pid"),
      },
      skipSafetyPreflightForTestProbe: true,
    });
    try {
      const started = client.start().then(
        () => "resolved",
        () => "rejected",
      );
      // The enabling condition: start() waits at the gate, not yet spawned.
      const held = await Promise.race([atGate.then(() => "held"), started]);
      const spawnedAtGate = children.length;
      if (closeInWindow) await client.close();
      open();
      const outcome = await started;
      return {
        held: `${held}, ${spawnedAtGate} spawned`,
        outcome,
        spawned: children.length,
      };
    } finally {
      await client.close();
      // A child that the client did not kill must not outlive the test.
      for (const child of children) child.signalGroup("SIGKILL");
      setOfficeAgentHost(previous);
      setVendorReach(reachBefore);
    }
  }

  it("spawns no app-server when close() ran during the pre-spawn wait", async () => {
    expect(await startHeld(true)).toEqual({
      held: "held, 0 spawned",
      outcome: "rejected",
      spawned: 0,
    });
  });

  it("spawns one app-server when nothing closes it (control)", async () => {
    expect(await startHeld(false)).toEqual({
      held: "held, 0 spawned",
      outcome: "resolved",
      spawned: 1,
    });
  });
});
