// The one restart of a new server, before its office opens: when it happens,
// that it happens once, and that a server which does not come back is heard.
//
// The store, the ticker and the handler are real. The box is a simulator behind
// the process seam and answers what the two remote scripts answer. The real
// remote/restart-for-updates.sh is NOT run by any test, also not with a stub
// systemctl: one mistake restarts the machine the tests run on.

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { NEEDRESTART_DROPIN } from "./contabo/adapter.ts";
import { restartForUpdatesHandler } from "./handlers.ts";
import type { OperationKind } from "./operations.ts";
import { Reporter } from "./report.ts";
import { saveRun } from "./run-record.ts";
import {
  RemoteTimeoutError,
  type Exec,
  type ExecOptions,
  type ExecResult,
} from "./ssh.ts";
import { ACTIVE_STATUSES } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";
import { Ticker, type Handler } from "./tick.ts";

const MINUTE = 60_000;
const FIRST_BOOT = "0f3c1f0a-6f5b-4c55-9d5e-1b7a3c2d4e01";
const SECOND_BOOT = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c02";

const temps: string[] = [];
afterEach(async () => {
  await releaseTestStores();
  for (const dir of temps.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
}, PG_TEST_HOOK_TIMEOUT_MS);

type Call = "apt" | "read" | "restart";
const said = (stdout: string, code = 0): ExecResult => ({
  code,
  stdout: stdout === "" ? "" : `${stdout}\n`,
  stderr: "",
});
const sshFailed = (stderr: string): ExecResult => ({
  code: 255,
  stdout: "",
  stderr,
});

class Box implements Exec {
  bootId = FIRST_BOOT;
  wantsRestart = true;
  /** Why the package manager is busy, or null. */
  busy: string | null = null;
  /** What ssh prints while the box does not answer, or null when it does. */
  down: string | null = null;
  /** Restart commands the box carried out. */
  restarts = 0;
  readonly calls: Call[] = [];
  /** Replaces the box's answer to a call; undefined lets the box answer. */
  intercept: (call: Call, act: () => ExecResult) => ExecResult | undefined =
    () => undefined;

  async run(argv: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const stdin = opts.stdin ?? "";
    const at = argv.indexOf("--");
    const args = at < 0 ? [] : argv.slice(at + 1);
    let call: Call;
    if (stdin.includes("RESULT: still-busy")) {
      // Any other mode of that script sleeps inside the tick.
      expect(args).toEqual(["once"]);
      call = "apt";
    } else if (stdin.includes("RESULT: not-needed")) {
      call = args.length === 0 ? "read" : "restart";
    } else {
      throw new Error(`the box simulator does not know: ${argv.join(" ")}`);
    }
    this.calls.push(call);
    const act = () => this.answer(call, argv, args);
    return this.intercept(call, act) ?? act();
  }

  private answer(call: Call, argv: string[], args: string[]): ExecResult {
    if (this.down !== null) return sshFailed(this.down);
    // The login user is not root, so each script needs sudo.
    if (!argv.join(" ").includes(" sudo -n bash ")) return said("", 1);
    if (call === "apt")
      return said(this.busy ? `RESULT: busy (${this.busy})` : "RESULT: ready");
    if (call === "read")
      return said(
        `RESULT: ${this.wantsRestart ? "needed" : "not-needed"} ${this.bootId}`,
      );
    if (args[0] !== this.bootId) return said("RESULT: restarted");
    this.restarts++;
    this.down = "Connection refused";
    return said("RESULT: restarting");
  }

  comeBack(): void {
    this.bootId = SECOND_BOOT;
    this.wantsRestart = false;
    this.down = null;
  }
}

async function bed() {
  const clock = { at: Date.parse("2027-01-04T09:00:00Z") };
  const store = await openTestStore(() => clock.at);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-restart-updates-"));
  temps.push(dir);
  saveRun(dir, {
    runId: "run-1",
    state: "reachable",
    host: "acme.example.test",
    instanceId: "203474835",
    ipv4: "192.0.2.10",
    loginUser: "admin",
    privateKeyPath: path.join(dir, "key"),
    publicKeyPath: path.join(dir, "key.pub"),
    algorithm: "ssh-ed25519",
    blob: "AAAAC3NzaC1lZDI1NTE5AAAAITESTBLOB",
    knownHostsFile: path.join(dir, "known_hosts"),
    expiry: "20270111090000Z",
  });
  await store.createInstance({
    id: "inst-1",
    run_id: "run-1",
    name: "acme.example.test",
    plan: "V153",
    region: "EU",
    service_state: "provisioning",
    goal: "live",
    access_window_expires_at: clock.at + 7 * 24 * 60 * MINUTE,
  });
  const box = new Box();
  const done = (kind: OperationKind): Handler => ({
    kind,
    run: async () => ({ kind: "done" }),
  });
  const ticker = new Ticker({
    store,
    holder: "test",
    handlers: [
      done("run_installer"),
      restartForUpdatesHandler({
        exec: box,
        reporter: new Reporter({ out: () => {}, err: () => {} }),
        runsDir: dir,
        keysDir: dir,
      }),
      done("verify_https"),
    ],
  });
  await ticker.enqueue("inst-1", "run_installer");
  // Rows sort by their creation time, so no two share one.
  clock.at += 1_000;

  const kinds = async () =>
    (await store.operationsFor("inst-1")).map((op) => op.kind);
  const step = async () => {
    const op = (await store.operationsFor("inst-1")).find(
      (row) => row.kind === "restart_for_updates",
    );
    if (!op) throw new Error("the setup did not open restart_for_updates");
    return {
      status: op.status,
      active: ACTIVE_STATUSES.includes(op.status),
      attempt: op.attempt,
      evidence: JSON.parse(op.evidence) as Record<string, unknown>,
    };
  };
  const pass = async (count = 1, apartMs = 5_000) => {
    for (let i = 0; i < count; i++) {
      await ticker.once();
      clock.at += apartMs;
    }
  };
  return {
    store,
    box,
    kinds,
    step,
    pass,
    reasons: async () =>
      (await store.openReasons("inst-1")).map(
        (r) => `${r.reason_class}:${r.severity}`,
      ),
    /** To the tick that stored the boot id, with no restart command yet. */
    untilStored: async () => {
      const stored = async () =>
        (await kinds()).includes("restart_for_updates") &&
        (await step()).evidence.phase === "restarting";
      for (let i = 0; i < 5 && !(await stored()); i++) await pass();
      expect((await step()).evidence).toMatchObject({
        phase: "restarting",
        bootId: FIRST_BOOT,
      });
      expect(box.restarts).toBe(0);
    },
    /** The step succeeded, and the setup went on to a serving office. */
    expectFinished: async (restarted: boolean) => {
      const op = await step();
      expect(op.status).toBe("succeeded");
      expect(op.evidence.restarted).toBe(restarted);
      await pass(2);
      expect(await kinds()).toEqual([
        "run_installer",
        "restart_for_updates",
        "verify_https",
      ]);
      expect((await store.getInstance("inst-1"))?.service_state).toBe("live");
      expect(await store.openReasons("inst-1")).toEqual([]);
    },
  };
}

describe("the restart before the office opens", () => {
  test("a server that needs none goes on without one", async () => {
    const b = await bed();
    b.box.wantsRestart = false;
    await b.pass(3);
    expect(b.box.calls).toContain("read");
    expect(b.box.calls).not.toContain("restart");
    await b.expectFinished(false);
  });

  test("it waits for an update run, stores the boot, restarts once, and checks the office only after", async () => {
    const b = await bed();
    b.box.busy = "kernel lock on /var/lib/dpkg/lock-frontend";
    await b.pass(4);
    expect(b.box.calls).toContain("apt");
    expect(b.box.calls).not.toContain("restart");
    expect((await b.step()).active).toBe(true);
    expect((await b.step()).evidence.phase).toBeUndefined();

    b.box.busy = null;
    await b.untilStored();
    await b.pass();
    expect(b.box.restarts).toBe(1);
    await b.pass(3);
    expect((await b.step()).active).toBe(true);
    expect(await b.kinds()).not.toContain("verify_https");
    expect(await b.reasons()).toEqual([]);

    b.box.comeBack();
    // Ubuntu asks again, and the new boot is still at its own package work:
    // neither may hold the step or restart the server a second time.
    b.box.wantsRestart = true;
    b.box.busy = "cloud-init has not finished";
    await b.pass();
    await b.expectFinished(true);
    expect(b.box.restarts).toBe(1);
  });

  test("an update run that starts after the boot was stored still holds the restart back", async () => {
    const b = await bed();
    await b.untilStored();
    b.box.busy = "kernel lock on /var/lib/dpkg/lock-frontend";
    await b.pass(3);
    expect(b.box.restarts).toBe(0);
    expect((await b.step()).active).toBe(true);
    expect((await b.step()).evidence).toMatchObject({
      phase: "restarting",
      bootId: FIRST_BOOT,
    });
    b.box.busy = null;
    await b.pass();
    expect(b.box.restarts).toBe(1);
    b.box.comeBack();
    await b.pass();
    await b.expectFinished(true);
  });

  test("a server that restarted before our command is not restarted again", async () => {
    const b = await bed();
    await b.untilStored();
    b.box.comeBack();
    b.box.wantsRestart = true;
    await b.pass();
    await b.expectFinished(true);
    expect(b.box.restarts).toBe(0);
  });
});

// The drop-in holds only for the setup: left behind, it would keep networkd on
// its old libraries after every later upgrade. The script never runs here (see
// the top), so this pins only that the two files name one path.
test("the check that every setup makes also removes the needrestart drop-in", () => {
  const script = fs.readFileSync(
    path.join(import.meta.dir, "remote/restart-for-updates.sh"),
    "utf8",
  );
  const start = script.indexOf('if [ -z "$recorded" ]; then');
  const end = script.indexOf("exit 0", start);
  expect([start >= 0, end > start]).toEqual([true, true]);
  const removes = script
    .slice(start, end)
    .split("\n")
    .filter((line) => line.trim().startsWith("rm -f "));
  expect(removes).toHaveLength(1);
  expect(removes[0].split(/["'\s]+/)).toContain(NEEDRESTART_DROPIN);
});

describe("an answer that is lost or cannot be read", () => {
  // 255 is ssh's own failure. The box is down, or it is going down: that is the
  // plan, so it is a wait and not a failed attempt with a growing delay.
  test.each(["read", "apt", "restart"] as const)(
    "a connection that drops at the %s call is a wait",
    async (lost) => {
      const b = await bed();
      await b.untilStored();
      b.box.calls.length = 0;
      b.box.intercept = (call, act) => {
        if (call !== lost) return undefined;
        if (lost === "restart") act();
        return sshFailed("Connection closed by remote host");
      };
      await b.pass(2);
      expect(b.box.calls).toContain(lost);
      expect(b.box.restarts).toBe(lost === "restart" ? 1 : 0);
      expect(await b.step()).toMatchObject({
        active: true,
        attempt: 0,
        evidence: { phase: "restarting", bootId: FIRST_BOOT },
      });

      b.box.intercept = () => undefined;
      await b.pass();
      expect(b.box.restarts).toBe(1);
      b.box.comeBack();
      await b.pass();
      await b.expectFinished(true);
    },
  );

  test("a restart command that times out keeps the stored boot and raises nothing", async () => {
    const b = await bed();
    await b.untilStored();
    b.box.intercept = (call, act) => {
      if (call !== "restart") return undefined;
      act();
      throw new RemoteTimeoutError("the call exceeded its bound");
    };
    await b.pass();
    expect(b.box.restarts).toBe(1);
    expect(await b.step()).toMatchObject({
      status: "running",
      evidence: { phase: "restarting", bootId: FIRST_BOOT },
    });
    expect(await b.reasons()).toEqual([]);
    b.box.comeBack();
    await b.pass(2, 30_000);
    await b.expectFinished(true);
    expect(b.box.restarts).toBe(1);
  });

  test("the old boot still answers while it shuts down: the step is not done", async () => {
    const b = await bed();
    await b.untilStored();
    b.box.intercept = (call, act) => {
      const answer = act();
      if (call === "restart") b.box.down = null;
      return answer;
    };
    await b.pass(3);
    expect(b.box.restarts).toBeGreaterThan(0);
    expect((await b.step()).active).toBe(true);
    expect(await b.kinds()).not.toContain("verify_https");
    b.box.comeBack();
    await b.pass();
    await b.expectFinished(true);
  });

  const unreadable: [string, Call, ExecResult][] = [
    ["no output", "read", said("")],
    ["a failed command", "read", said("", 1)],
    ["no boot id", "read", said("RESULT: needed")],
    ["a boot id that is none", "read", said("RESULT: needed none")],
    ["the answer of another call", "read", said("RESULT: restarted")],
    ["no answer about the package manager", "apt", said("")],
  ];
  test.each(unreadable)(
    "%s: no restart and no end of the step, before and after the boot is stored",
    async (_name, broken, answer) => {
      for (const stored of [false, true]) {
        const b = await bed();
        if (stored) await b.untilStored();
        else await b.pass();
        b.box.calls.length = 0;
        b.box.intercept = (call) => (call === broken ? answer : undefined);
        await b.pass(3, 30_000);
        expect(b.box.calls).toContain(broken);
        expect(b.box.calls).not.toContain("restart");
        const op = await b.step();
        expect(op.active).toBe(true);
        expect(op.attempt).toBeGreaterThan(0);
        expect(op.evidence.bootId).toBe(stored ? FIRST_BOOT : undefined);
        expect(await b.kinds()).not.toContain("verify_https");

        b.box.intercept = () => undefined;
        await b.pass(3, MINUTE);
        expect(b.box.restarts).toBe(1);
        b.box.comeBack();
        await b.pass();
        await b.expectFinished(true);
      }
    },
  );
});

test("a server that does not come back raises a warning, then a critical one, and the office does not open", async () => {
  const b = await bed();
  await b.untilStored();
  await b.pass();
  expect(b.box.restarts).toBe(1);
  // ssh words the failure differently from one try to the next. That is no
  // progress, so it must not move the deadline.
  const words = [
    "Connection refused",
    "Connection timed out",
    "No route to host",
  ];
  const wait = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += 30_000) {
      b.box.down = words[(spent / 30_000) % words.length];
      await b.pass(1, 30_000);
    }
  };
  await wait(4 * MINUTE);
  expect(await b.reasons()).toEqual([]);
  await wait(2 * MINUTE);
  expect(await b.reasons()).toEqual(["inactivity_deadline:warning"]);
  await wait(10 * MINUTE);
  expect((await b.reasons()).sort()).toEqual([
    "absolute_deadline:critical",
    "inactivity_deadline:warning",
  ]);
  expect((await b.step()).active).toBe(true);
  expect(await b.kinds()).not.toContain("verify_https");
  expect((await b.store.getInstance("inst-1"))?.service_state).toBe(
    "provisioning",
  );

  b.box.comeBack();
  await b.pass();
  await b.expectFinished(true);
  expect(b.box.restarts).toBe(1);
});
