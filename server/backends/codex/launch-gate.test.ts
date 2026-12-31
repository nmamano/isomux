// The first-launch gate of JsonRpcLiteClient (task 6e4e2012).
//
// Two Codex App Servers that start at the same time on a fresh CODEX_HOME race
// to create its state database, and one exits 1 before it answers initialize.
// In the office that failed the Codex account probe that ran next to
// onboarding's model list, and the member got a second sign-in notice. The
// client lets one launch open a cold home and makes the others wait for its
// initialize answer, at most a bound.
//
// The fake below models that race with real processes: on a home with no
// "ready" marker, the first start takes an O_EXCL lock, and a start that finds
// the lock taken exits 1. The marker is written before the initialize answer,
// as Codex creates its database before it answers.
//
// The machine that runs these tests can freeze for some seconds, so no case
// has an upper limit on a measured time. Where a launch must not wait at the
// gate, the bound is NEVER_MS: a launch that waits does not come back, and the
// case runs out of its time.
import { describe, it, expect, afterEach, setSystemTime } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  JsonRpcLiteClient,
  setCodexLaunchGateWaitMsForTests,
} from "./client.ts";
import { CODEX_PROVIDER_KEY_ENV } from "./engine-env.ts";
import type { InitializeParams } from "./_generated/InitializeParams.ts";

const INIT = {
  clientInfo: { name: "launch-gate-test", title: null, version: "0" },
  capabilities: null,
} as unknown as InitializeParams;

// Far over the time limit of each case.
const NEVER_MS = 60_000;

const roots: string[] = [];
const clients: JsonRpcLiteClient[] = [];
let caseNo = 0;

afterEach(async () => {
  caseNo++;
  setSystemTime();
  setCodexLaunchGateWaitMsForTests(null);
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

// FAKE_MODE: "race" (default) models a Codex start; "die" exits 1 before it
// answers anything; "hang" reads stdin and never answers; "held" is "race",
// but its first start holds the lock until stdin closes. Every start and every
// request method is logged as "<id> <event>".
const FAKE = [
  "#!/usr/bin/env bash",
  'echo "$FAKE_ID spawn" >> "$EVENT_LOG"',
  'case "$FAKE_MODE" in',
  "  die) sleep 0.2; exit 1 ;;",
  "  hang) while IFS= read -r line; do :; done; exit 0 ;;",
  "esac",
  'if [ ! -e "$CODEX_HOME/ready" ]; then',
  '  if ! ( set -o noclobber; : > "$CODEX_HOME/lock" ) 2>/dev/null; then',
  '    echo "Error: failed to initialize sqlite state runtime under $CODEX_HOME" >&2',
  "    exit 1",
  "  fi",
  '  if [ "$FAKE_MODE" = held ]; then read -r _; else sleep 0.3; fi',
  '  : > "$CODEX_HOME/ready"',
  "fi",
  "while IFS= read -r line; do",
  '  if [[ "$line" =~ \\"method\\":\\"([^\\"]+)\\" ]]; then',
  '    echo "$FAKE_ID ${BASH_REMATCH[1]}" >> "$EVENT_LOG"',
  "  fi",
  '  if [[ "$line" == *\'"method":"initialize"\'* ]] && [[ "$line" =~ \\"id\\":([0-9]+) ]]; then',
  '    printf \'{"id":%s,"result":{"userAgent":"fake/0.0.0"}}\\n\' "${BASH_REMATCH[1]}"',
  "  fi",
  "done",
  "",
].join("\n");

type Fixture = { root: string; bin: string; log: string };

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "codex-launch-gate-"));
  roots.push(root);
  const bin = join(root, "fake-codex.sh");
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  return { root, bin, log: join(root, "events.log") };
}

// A fresh CODEX_HOME: no state database yet.
function coldHome(fx: Fixture, name: string): string {
  const home = join(fx.root, name);
  mkdirSync(home);
  return home;
}

function client(
  fx: Fixture,
  home: string,
  id: string,
  opts: { mode?: "race" | "die" | "hang"; apiKeyLogin?: boolean } = {},
): JsonRpcLiteClient {
  const env: { [key: string]: string | undefined } = {
    ...process.env,
    CODEX_HOME: home,
    EVENT_LOG: fx.log,
    FAKE_ID: id,
    FAKE_MODE: opts.mode ?? "race",
  };
  delete env[CODEX_PROVIDER_KEY_ENV];
  if (opts.apiKeyLogin) env[CODEX_PROVIDER_KEY_ENV] = "sk-launch-gate-test";
  const c = new JsonRpcLiteClient({
    codexBin: fx.bin,
    // "app-server" turns on the card-key login step in initialize().
    args: [opts.apiKeyLogin ? "app-server" : "fake"],
    cwd: fx.root,
    env,
    skipSafetyPreflightForTestProbe: true,
  });
  clients.push(c);
  return c;
}

function events(fx: Fixture): string[] {
  if (!existsSync(fx.log)) return [];
  return readFileSync(fx.log, "utf8").split("\n").filter(Boolean);
}

// No limit of its own: the case's limit ends it. bun does not cancel the body
// of a case that ran out of time, so the end of the case stops the poll.
async function waitFor(pred: () => boolean): Promise<void> {
  const mine = caseNo;
  while (!pred()) {
    if (caseNo !== mine) throw new Error("the case ended");
    await Bun.sleep(10);
  }
}

// start() and initialize(); returns the outcome.
async function launch(c: JsonRpcLiteClient): Promise<string> {
  try {
    await c.start();
    await c.initialize(INIT);
    return "initialized";
  } catch (err) {
    return `rejected: ${(err as Error).message}`;
  }
}

describe("JsonRpcLiteClient first launch on a cold CODEX_HOME", () => {
  it("the fake races like Codex: concurrent raw starts on a cold home lose all but one", async () => {
    // The enabling condition for the next test: without a gate, this fake
    // fails a concurrent start. The first start holds the lock until the two
    // others have exited, however late they start.
    const fx = fixture();
    const home = coldHome(fx, "home");
    const codes: number[] = [];
    const procs = ["r1", "r2", "r3"].map((id) =>
      Bun.spawn([fx.bin], {
        env: {
          ...process.env,
          CODEX_HOME: home,
          EVENT_LOG: fx.log,
          FAKE_ID: id,
          FAKE_MODE: "held",
        },
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
    const exits = procs.map((p) => p.exited.then((code) => codes.push(code)));
    await waitFor(() => codes.length === 2);
    for (const p of procs) p.stdin.end();
    await Promise.all(exits);
    expect(codes).toEqual([1, 1, 0]);
  }, 15_000);

  it("three clients started at once on a cold home all initialize, each with one App Server", async () => {
    const fx = fixture();
    const home = coldHome(fx, "home");
    const results = await Promise.all(
      ["a", "b", "c"].map((id) => launch(client(fx, home, id))),
    );
    expect(results).toEqual(["initialized", "initialized", "initialized"]);
    expect(
      events(fx)
        .filter((e) => e.endsWith(" spawn"))
        .sort(),
    ).toEqual(["a spawn", "b spawn", "c spawn"]);
  }, 15_000);

  it("when the opener exits before it answers, one waiter opens the home and the others wait for it", async () => {
    const fx = fixture();
    const home = coldHome(fx, "home");
    const opener = launch(client(fx, home, "a", { mode: "die" }));
    await waitFor(() => events(fx).includes("a spawn"));
    const waiters = ["b", "c", "d"].map((id) => launch(client(fx, home, id)));
    expect(await opener).toMatch(/exited with code 1/);
    expect(await Promise.all(waiters)).toEqual([
      "initialized",
      "initialized",
      "initialized",
    ]);
  }, 15_000);

  it("an opener that exits before its caller sends initialize frees the home at the exit", async () => {
    setCodexLaunchGateWaitMsForTests(NEVER_MS);
    const fx = fixture();
    const home = coldHome(fx, "home");
    // Only start(): no initialize request is pending when the fake exits.
    const opener = client(fx, home, "a", { mode: "die" });
    await opener.start();
    expect(await launch(client(fx, home, "b"))).toBe("initialized");
    expect(opener.exitStatus()).toEqual({ code: 1, signal: null });
  }, 15_000);

  it("a launch waits at most the bound for an opener that never answers, and its answer makes the home ready", async () => {
    setCodexLaunchGateWaitMsForTests(1500);
    const fx = fixture();
    const home = coldHome(fx, "home");
    const hung = client(fx, home, "a", { mode: "hang" });
    void launch(hung);
    await waitFor(() => events(fx).includes("a spawn"));

    // The opener never answers, so only the bound can let b go, also when the
    // system clock steps back during the wait.
    const t0 = performance.now();
    const waiter = launch(client(fx, home, "b"));
    await Bun.sleep(200);
    setSystemTime(new Date(Date.now() - 3_600_000));
    expect(await waiter).toBe("initialized");
    // The gate was engaged.
    expect(performance.now() - t0).toBeGreaterThanOrEqual(1300);

    // b's answer made the home ready: the next launch does not wait.
    setCodexLaunchGateWaitMsForTests(NEVER_MS);
    expect(await launch(client(fx, home, "c"))).toBe("initialized");

    // The hung opener settles late (close). The home stays ready: a new hung
    // launch is not an opener that later launches wait for.
    await hung.close();
    void launch(client(fx, home, "d", { mode: "hang" }));
    await waitFor(() => events(fx).includes("d spawn"));
    expect(await launch(client(fx, home, "e"))).toBe("initialized");
  }, 20_000);

  it("close() on a waiting client rejects its start, and it never starts an App Server", async () => {
    setCodexLaunchGateWaitMsForTests(NEVER_MS);
    const fx = fixture();
    const home = coldHome(fx, "home");
    const opener = client(fx, home, "a", { mode: "hang" });
    void launch(opener);
    await waitFor(() => events(fx).includes("a spawn"));

    const waiting = client(fx, home, "b");
    const started = waiting.start().then(
      () => "resolved",
      (err: Error) => `rejected: ${err.message}`,
    );
    await Bun.sleep(150);
    // Neither the opener nor the bound ends this wait: only the close can.
    await waiting.close();
    expect(await started).toMatch(/JsonRpcLiteClient is closed/);

    // Nor does it start one when the home is free again.
    await opener.close();
    await Bun.sleep(200);
    expect(events(fx).filter((e) => e.startsWith("b "))).toEqual([]);
  }, 15_000);

  it("a launch on another home does not wait for a hung opener", async () => {
    setCodexLaunchGateWaitMsForTests(NEVER_MS);
    const fx = fixture();
    void launch(client(fx, coldHome(fx, "home-1"), "a", { mode: "hang" }));
    await waitFor(() => events(fx).includes("a spawn"));
    const other = client(fx, coldHome(fx, "home-2"), "b");
    expect(await launch(other)).toBe("initialized");
  }, 15_000);

  it("on a home that answered once, a launch does not wait for one that is still starting", async () => {
    setCodexLaunchGateWaitMsForTests(NEVER_MS);
    const fx = fixture();
    const home = coldHome(fx, "home");
    expect(await launch(client(fx, home, "a"))).toBe("initialized");
    void launch(client(fx, home, "b", { mode: "hang" }));
    await waitFor(() => events(fx).includes("b spawn"));
    expect(await launch(client(fx, home, "c"))).toBe("initialized");
  }, 15_000);

  it("the home is ready at the initialize answer, before the API-key sign-in answers", async () => {
    setCodexLaunchGateWaitMsForTests(NEVER_MS);
    const fx = fixture();
    const home = coldHome(fx, "home");
    // The fake never answers account/login/start, so a's initialize() stays
    // pending after the initialize answer.
    void launch(client(fx, home, "a", { apiKeyLogin: true }));
    await waitFor(() => events(fx).includes("a account/login/start"));
    expect(await launch(client(fx, home, "b"))).toBe("initialized");
  }, 15_000);
});
