// The copy of an old release's state that the first boot of this version keeps
// (server/state-before-update.ts), for the updater's rollback
// (scripts/update-sh-state.test.ts). The last two cases boot the real entry,
// because the rule is about the boot: the copy comes before every write.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import {
  keepStateBeforeUpdate,
  stateCopyMarkPath,
  stateCopyPath,
} from "./state-before-update.ts";
import { exclusiveTestPort } from "./test-support/test-port.ts";
import type { UpdateConfRead } from "./update-conf.ts";

let dir = "";
let root = "";
let office: Subprocess | null = null;

const conf = (values: Record<string, string> = {}): UpdateConfRead => ({
  state: "parsed",
  values: { STATE_ROOT: root, ...values },
});

const put = (name: string, content: string, mode = 0o644) =>
  writeFileSync(join(root, name), content, { mode });

// The regular files at the top of a folder: name to mode and content.
function filesOf(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(path).sort()) {
    const file = join(path, name);
    const st = lstatSync(file);
    if (st.isFile())
      out[name] =
        `${(st.mode & 0o777).toString(8)} ${readFileSync(file, "utf8")}`;
  }
  return out;
}

// What stands beside the state root.
const beside = () =>
  readdirSync(join(dir, "home")).filter((n) => n.startsWith(".isomux-"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "state-before-update-"));
  root = join(dir, "home", ".isomux");
  mkdirSync(join(root, "logs"), { recursive: true });
  mkdirSync(join(dir, "tmp"));
  put("agents.json", "[]\n");
  put("users.json", "{}\n");
  put("tasks.json", '[{"id":"t1"}]\n');
  put("office.env", "KEY=1\n", 0o600);
  put(".applied", "1\n");
  writeFileSync(join(root, "logs", "a.log"), "log\n");
  symlinkSync("/etc/hostname", join(root, "link.json"));
});

afterEach(async () => {
  if (office) {
    office.kill("SIGKILL");
    await office.exited;
  }
  office = null;
  Bun.spawnSync(["chmod", "-R", "u+rwX", dir]);
  rmSync(dir, { recursive: true, force: true });
});

describe("keepStateBeforeUpdate", () => {
  it("copies the files at the top of an old release's state root, private and whole", () => {
    const before = filesOf(root);
    keepStateBeforeUpdate({ stateRoot: root, conf: conf() });
    const copy = stateCopyPath(root);
    expect(filesOf(copy)).toEqual(before);
    // No folder and no link.
    expect(readdirSync(copy).sort()).toEqual(Object.keys(before).sort());
    expect(statSync(copy).mode & 0o777).toBe(0o700);
    expect(beside()).toEqual([".isomux-before-update"]);
    expect(filesOf(root)).toEqual(before);
  });

  // The old release has a board and members before its first agent.
  it("copies the state of an office with no agents yet", () => {
    rmSync(join(root, "agents.json"));
    keepStateBeforeUpdate({ stateRoot: root, conf: conf() });
    expect(filesOf(stateCopyPath(root))).toEqual(filesOf(root));
  });

  it("never makes a copy again over one that is there: the state has changed since", () => {
    keepStateBeforeUpdate({ stateRoot: root, conf: conf() });
    const first = filesOf(stateCopyPath(root));
    put("agents.json", "changed\n");
    keepStateBeforeUpdate({ stateRoot: root, conf: conf() });
    expect(filesOf(stateCopyPath(root))).toEqual(first);
  });

  // Only the updater puts a copy back and removes it.
  it.each<[string, () => UpdateConfRead, (() => void)?]>([
    [
      "a state root this version already changed",
      () => conf(),
      () => put("office.sqlite", "db"),
    ],
    [
      "a restore that a cut stopped",
      () => conf(),
      () => writeFileSync(stateCopyMarkPath(root), ""),
    ],
    ["an install without the updater", () => ({ state: "absent" })],
    ["a damaged update.conf", () => ({ state: "invalid" })],
    ["a container", () => conf({ DEPLOYMENT_KIND: "container" })],
    [
      "an office beside the managed one",
      () => conf({ STATE_ROOT: join(dir, "other") }),
    ],
  ])("makes no copy for %s", (_name, read, prepare) => {
    prepare?.();
    const before = filesOf(root);
    keepStateBeforeUpdate({ stateRoot: root, conf: read() });
    expect(existsSync(stateCopyPath(root))).toBe(false);
    expect(filesOf(root)).toEqual(before);
  });

  // An updater's journal can still name the old release, however old the copy.
  it("leaves an old copy to the updater", () => {
    put("office.sqlite", "db");
    mkdirSync(stateCopyPath(root));
    writeFileSync(join(stateCopyPath(root), "agents.json"), "[]\n");
    Bun.spawnSync(["touch", "-d", "90 days ago", stateCopyPath(root)]);
    keepStateBeforeUpdate({ stateRoot: root, conf: conf() });
    expect(readdirSync(stateCopyPath(root))).toEqual(["agents.json"]);
  });

  it("throws on a file it cannot copy, never leaves half a copy, and makes a whole one at the next boot", () => {
    chmodSync(join(root, "tasks.json"), 0o000);
    expect(() =>
      keepStateBeforeUpdate({ stateRoot: root, conf: conf() }),
    ).toThrow();
    expect(existsSync(stateCopyPath(root))).toBe(false);
    chmodSync(join(root, "tasks.json"), 0o644);
    keepStateBeforeUpdate({ stateRoot: root, conf: conf() });
    expect(filesOf(stateCopyPath(root))).toEqual(filesOf(root));
    expect(beside()).toEqual([".isomux-before-update"]);
  });
});

// Boots the entry the way the unit does, and waits until it answers or exits.
async function boot(): Promise<{ ready: boolean; output: string }> {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["systemctl", "systemd-run"])
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    join(dir, "update.conf"),
    `SERVICE_KIND=system\nSTATE_ROOT=${root}\n`,
  );
  const port = exclusiveTestPort();
  const log = join(dir, "office.log");
  office = Bun.spawn(
    [process.execPath, join(import.meta.dir, "isomux-office.ts")],
    {
      cwd: join(import.meta.dir, ".."),
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: join(dir, "home"),
        ISOMUX_HOME: root,
        ISOMUX_BACKUP_DIR: join(dir, "backups"),
        ISOMUX_UPDATE_CONF: join(dir, "update.conf"),
        XDG_CONFIG_HOME: join(dir, "home", ".config"),
        TMPDIR: join(dir, "tmp"),
        PORT: String(port),
      },
      stdout: Bun.file(log),
      stderr: Bun.file(log),
    },
  );
  const deadline = performance.now() + 20_000;
  let ready = false;
  while (!ready && performance.now() < deadline && office.exitCode === null) {
    ready = await fetch(`http://127.0.0.1:${port}/readyz`).then(
      (r) => r.status === 200,
      () => false,
    );
    if (!ready) await Bun.sleep(50);
  }
  return { ready, output: readFileSync(log, "utf8").slice(-3000) };
}

describe("the first boot on an old release's state", () => {
  it("keeps the copy before anything in the state root changes", async () => {
    const before = filesOf(root);
    const r = await boot();
    expect(r.ready, r.output).toBe(true);
    // The condition: this boot did change the state.
    expect(existsSync(join(root, "office.sqlite"))).toBe(true);
    expect(filesOf(root)).not.toEqual(before);
    expect(filesOf(stateCopyPath(root))).toEqual(before);
  }, 30_000);

  it("does not start when it cannot keep the copy, and leaves the state as it was", async () => {
    // The folder of the state root takes no new entry.
    const before = filesOf(root);
    mkdirSync(join(dir, "home", ".config"));
    chmodSync(join(dir, "home"), 0o555);
    const r = await boot();
    expect(r.ready, r.output).toBe(false);
    expect(office!.exitCode).toBeGreaterThan(0);
    expect(filesOf(root)).toEqual(before);
    expect(existsSync(join(root, "office.sqlite"))).toBe(false);
  }, 30_000);
});
