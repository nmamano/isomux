// The real bridge child glue (task d03a61d8): a stdout line becomes an event,
// a bad line is dropped, and the exit comes after the events. A listener that
// throws must not stop the others or end the office server: these listeners
// run from the child's stream and exit, where a throw is an uncaught error
// and Bun ends the process on it. The package download (task 9f4b886b): an
// abort ends the real `bun install`, and the promise waits for its exit.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { runBridgeInstall, spawnBridge } from "./process.ts";
import type { BridgeEvent } from "./protocol.ts";

const CHILD = [
  'process.stdout.write(JSON.stringify({ ev: "open" }) + "\\n");',
  'process.stdout.write("not an event\\n");',
  'process.stdout.write(JSON.stringify({ ev: "closed", statusCode: 401 }) + "\\n");',
  "process.exit(3);",
].join("\n");

describe("spawnBridge", () => {
  it("delivers each event, drops a bad line, reports the exit last, and isolates a listener that throws", async () => {
    const child = spawnBridge({
      argv: [process.execPath, "-e", CHILD],
      cwd: tmpdir(),
      env: { PATH: process.env.PATH ?? "/usr/bin" },
    });
    const seen: (BridgeEvent | { exit: number | null })[] = [];
    child.onEvent(() => {
      throw new Error("a listener failed");
    });
    child.onEvent((event) => seen.push(event));
    const exited = new Promise<void>((resolve) => {
      child.onExit(() => {
        throw new Error("a listener failed");
      });
      child.onExit((code) => {
        seen.push({ exit: code });
        resolve();
      });
    });
    await exited;
    // An uncaught error from the throwing listeners would land here.
    await Bun.sleep(20);
    expect(seen).toEqual([
      { ev: "open" },
      { ev: "closed", statusCode: 401 },
      { exit: 3 },
    ]);
  });
});

describe("runBridgeInstall", () => {
  const cleanups: (() => unknown)[] = [];
  afterEach(async () => {
    for (const run of cleanups.splice(0).reverse()) await run();
  });

  // A package whose only dependency is at a registry that never answers, so
  // the install runs until something ends it. HOME is a temp folder: bun's
  // cache cannot answer for the registry.
  function stuckInstall() {
    const root = mkdtempSync(join(tmpdir(), "t-9f4b886b-install-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    let asked!: () => void;
    const reached = new Promise<void>((r) => (asked = r));
    const registry = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch: () => {
        asked();
        return new Promise<Response>(() => {});
      },
    });
    cleanups.push(() => void registry.stop(true));
    const dir = join(root, "runtime");
    mkdirSync(dir);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", dependencies: { "never-answers": "1.0.0" } }),
    );
    writeFileSync(
      join(dir, ".npmrc"),
      `registry=http://127.0.0.1:${registry.port}/\n`,
    );
    // The real child, to read its end from.
    const realSpawn = Bun.spawn;
    const children: Bun.Subprocess[] = [];
    const spy = spyOn(Bun, "spawn").mockImplementation(((
      ...args: Parameters<typeof Bun.spawn>
    ) => {
      const child = realSpawn(...args);
      children.push(child);
      return child;
    }) as typeof Bun.spawn);
    cleanups.push(() => spy.mockRestore());
    cleanups.push(async () => {
      for (const child of children) {
        child.kill("SIGKILL");
        await child.exited;
      }
    });
    const env = { PATH: process.env.PATH, HOME: root };
    return {
      reached,
      running: () =>
        children.filter((c) => c.exitCode === null && c.signalCode === null)
          .length,
      run: (signal: AbortSignal) => runBridgeInstall(dir, env, signal),
    };
  }
  // A run that nothing ends is a red assertion, not a hung test.
  const within = <T>(run: Promise<T>) =>
    Promise.race([run, Bun.sleep(2000).then(() => "still running" as const)]);

  it("an abort ends the install, and the promise resolves after the process has ended", async () => {
    const install = stuckInstall();
    const stop = new AbortController();
    const run = install.run(stop.signal);
    expect(await within(install.reached)).toBeUndefined();
    expect(install.running()).toBe(1);

    stop.abort();
    const code = await within(run);
    expect(install.running()).toBe(0);
    expect(code).toBeNumber();
    expect(code).not.toBe(0);
  });

  it("a signal that is already aborted leaves no install running", async () => {
    const install = stuckInstall();
    const code = await within(install.run(AbortSignal.abort()));
    expect(install.running()).toBe(0);
    expect(code).toBeNumber();
    expect(code).not.toBe(0);
  });
});
