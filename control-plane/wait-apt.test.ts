// "The box answers SSH" is not "the box is ready to be provisioned".
//
// A fresh Ubuntu cloud image runs apt on boot. Measured 2026-08-09: SSH
// authenticated 88s after the rebuild, and apt still held
// /var/lib/dpkg/lock-frontend at T+2min - the installer launched into that and
// died with "Could not get lock" before it had done anything.
//
// The detector reads /proc/locks, which is the kernel's own table and needs no
// package installed. This test holds a REAL POSIX lock, the same kind dpkg
// takes, so it proves the mechanism rather than a mock of it.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { composeRemoteScript } from "./driver.ts";

let dir = "";
let script = "";
let lockFile = "";

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "isomux-cp-apt-"));
  script = path.join(dir, "wait-apt.sh");
  lockFile = path.join(dir, "lock-frontend");
  fs.writeFileSync(lockFile, "");
  fs.writeFileSync(script, composeRemoteScript(["waitApt"]), {
    mode: 0o755,
  });
});
afterEach(async () => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// Async spawn throughout: spawnSync alongside an already-running child gives
// back a null exit code and empty output in Bun, which looks exactly like a
// broken detector and is not.
async function runWait(timeoutS: number) {
  return collectWait(startWait(timeoutS));
}

function startWait(timeoutS: number) {
  return Bun.spawn(["bash", script, String(timeoutS), "1"], {
    env: { ...process.env, ISOMUX_APT_LOCKS: lockFile },
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function collectWait(proc: ReturnType<typeof startWait>) {
  const [stdout, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  return { code, stdout };
}

/** Hold a real fcntl lock, the way dpkg does, until stdin closes. */
function holdPosixLock() {
  return Bun.spawn(
    [
      "python3",
      "-c",
      `import fcntl,os,sys\nfd=os.open(${JSON.stringify(lockFile)},os.O_RDWR)\nfcntl.lockf(fd,fcntl.LOCK_EX)\nprint("LOCKED",flush=True)\nsys.stdin.buffer.read(1)\nos.close(fd)`,
    ],
    { stdin: "pipe", stdout: "pipe" },
  );
}

async function waitForLock(holder: ReturnType<typeof holdPosixLock>) {
  const reader = holder.stdout.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("lock holder child never took the lock")),
          5_000,
        );
      }),
    ]);
    expect(new TextDecoder().decode(result.value)).toContain("LOCKED\n");
  } finally {
    if (timer) clearTimeout(timer);
    reader.releaseLock();
  }
}

async function waitForSleepChild(parentPid: number) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const probe = Bun.spawn(["pgrep", "-P", String(parentPid), "-x", "sleep"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await probe.exited) === 0) return;
    await Bun.sleep(25);
  }
  throw new Error("waitApt never reached its busy polling sleep");
}

describe("waiting for the box's own package work", () => {
  test("an unlocked box is ready immediately", async () => {
    const r = await runWait(30);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("RESULT: ready");
  });

  test("a held dpkg-style lock is seen as busy, and times out rather than lying", async () => {
    const holder = holdPosixLock();
    await waitForLock(holder);
    const r = await runWait(1);
    holder.kill();
    await holder.exited;
    expect(r.code).not.toBe(0);
    expect(r.stdout).toContain("still-busy");
    expect(r.stdout).toContain("kernel lock");
  }, 20_000);

  test("it becomes ready once the lock is released", async () => {
    const holder = holdPosixLock();
    await waitForLock(holder);
    const wait = startWait(60);
    const result = collectWait(wait);
    await waitForSleepChild(wait.pid);
    await holder.stdin.end();
    await holder.exited;
    const r = await result;
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("RESULT: ready");
    // It really waited rather than passing straight through.
    expect(r.stdout).not.toContain("waited 0s");
  }, 20_000);
});

// The locks alone miss two moments of a first boot: before cloud-init starts
// apt, and between its update and its upgrade. Both answered "ready".
describe("a first boot that cloud-init has not finished", () => {
  type Cloud = "none" | "unfinished" | "finished";
  async function check(cloud: Cloud, uptimeS: number) {
    const cloudDir = path.join(dir, "cloud");
    if (cloud !== "none") fs.mkdirSync(cloudDir);
    if (cloud === "finished")
      fs.writeFileSync(path.join(cloudDir, "boot-finished"), "");
    const uptimeFile = path.join(dir, "uptime");
    fs.writeFileSync(uptimeFile, `${uptimeS}.37 12.04\n`);
    return collectWait(
      Bun.spawn(["bash", script, "once"], {
        env: {
          ...process.env,
          ISOMUX_APT_LOCKS: lockFile,
          ISOMUX_CLOUD_DIR: cloudDir,
          ISOMUX_UPTIME_FILE: uptimeFile,
        },
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
  }

  test.each([
    ["unfinished", 90, "busy"],
    ["unfinished", 599, "busy"],
    // A cloud-init that never writes its file must not stop a setup for good.
    ["unfinished", 601, "ready"],
    ["finished", 90, "ready"],
    ["none", 90, "ready"],
  ] as const)("%s after %i s is %s", async (cloud, uptimeS, verdict) => {
    const r = await check(cloud, uptimeS);
    expect(r.code).toBe(0);
    expect(r.stdout).toStartWith(`RESULT: ${verdict}`);
  });

  // The reason is the step's evidence of progress, so the closest one wins, and
  // a lock counts at any uptime.
  test.each([90, 601])("a held lock is the reason at %i s", async (uptimeS) => {
    const holder = holdPosixLock();
    await waitForLock(holder);
    const r = await check("unfinished", uptimeS);
    holder.kill();
    await holder.exited;
    expect(r.stdout).toStartWith("RESULT: busy (kernel lock");
  });
});
