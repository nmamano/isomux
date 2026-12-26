// scripts/box-slot.sh: a heavy command takes one of the clone's slots. Real
// git and flock, in a fixture repo that holds a copy of the script.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { getPriority, tmpdir } from "os";
import { join } from "path";
import { git, stub } from "./ci-remote-fixture.ts";

const REPO = join(import.meta.dir, "..");
const SCRIPT = join(import.meta.dir, "box-slot.sh");
const SLOTS = "isomux-box-slots";

const dirs: string[] = [];
const running: { kill(): void; exited: Promise<number> }[] = [];
afterEach(async () => {
  // A command waits for its go file: without one, the test failed before it.
  for (const child of running.splice(0)) {
    child.kill();
    await child.exited;
  }
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function environment(more: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    // CI runs this file inside a slot of its own.
    if (
      value !== undefined &&
      key !== "ISOMUX_BOX_SLOT" &&
      !key.startsWith("GIT_") &&
      !key.startsWith("npm_")
    )
      env[key] = value;
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    ...more,
  };
}

/** A repo with the script, its waiting line every second, and `slots` set. */
function fixture(slots?: string) {
  const dir = mkdtempSync(join(tmpdir(), "isomux-box-slot-"));
  dirs.push(dir);
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  const text = readFileSync(SCRIPT, "utf8");
  const patched = text.replace(/^NOTE_EVERY=\d+$/m, "NOTE_EVERY=1");
  if (patched === text) throw new Error("box-slot.sh has no NOTE_EVERY");
  writeFileSync(join(repo, "scripts", "box-slot.sh"), patched);
  copyFileSync(join(REPO, "package.json"), join(repo, "package.json"));
  git(dir, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.email", "probe@probe");
  git(repo, "config", "user.name", "Probe");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "one");
  if (slots !== undefined) git(repo, "config", "isomux.boxSlots", slots);
  return { dir, repo };
}

function run(cwd: string, command: string[], env = environment()) {
  const r = spawnSync("bash", ["scripts/box-slot.sh", ...command], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 5_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Starts a command named `name` that runs until its go file is there. */
function start(dir: string, cwd: string, name: string) {
  const err = join(dir, `${name}.err`);
  const out = join(dir, `${name}.out`);
  const child = Bun.spawn(
    [
      "bash",
      "scripts/box-slot.sh",
      "bash",
      "-c",
      'touch "$1.started"; until [[ -e $1.go ]]; do sleep 0.02; done; echo "$2 done"',
      "_",
      join(dir, name),
      name,
    ],
    {
      cwd,
      env: environment(),
      stdin: "ignore",
      stdout: Bun.file(out),
      stderr: Bun.file(err),
    },
  );
  running.push(child);
  return {
    exited: child.exited,
    started: () => existsSync(join(dir, `${name}.started`)),
    go: () => writeFileSync(join(dir, `${name}.go`), ""),
    stdout: () => (existsSync(out) ? readFileSync(out, "utf8") : ""),
    stderr: () => (existsSync(err) ? readFileSync(err, "utf8") : ""),
  };
}

const lines = (text: string) => text.split("\n").filter(Boolean);

// Prints its niceness and its arguments, and exits 7.
const PROBE = [
  "bash",
  "-c",
  'nice; printf "[%s]" "$@"; exit 7',
  "_",
  "a b",
  "",
];
const PRINTED = (nice: number) => `${nice}\n[a b][]`;
const NICED = Math.min(getPriority() + 10, 19);

describe("box-slot.sh", () => {
  it.each(["the clone sets no slots", "there is no git repo"])(
    "runs the command as it is when %s",
    (where) => {
      const f = fixture();
      const inRepo = where !== "there is no git repo";
      if (!inRepo) rmSync(join(f.repo, ".git"), { recursive: true });
      expect(run(f.repo, PROBE)).toEqual({
        status: 7,
        stdout: PRINTED(getPriority()),
        stderr: "",
      });
      if (inRepo)
        expect(readdirSync(join(f.repo, ".git"))).not.toContain(SLOTS);
    },
  );

  it("runs the command at a lower priority in a free slot, with its own output and exit code", () => {
    const f = fixture("1");
    expect(run(f.repo, PROBE)).toEqual({
      status: 7,
      stdout: PRINTED(NICED),
      stderr: "",
    });
    expect(readdirSync(join(f.repo, ".git", SLOTS))).toContain("slot-1");
  });

  it("holds a command of any worktree while every slot is taken, and names the holders", async () => {
    const f = fixture("2");
    const linked = join(f.dir, "linked");
    git(f.repo, "worktree", "add", "-q", linked);
    const first = start(f.dir, f.repo, "holder-one");
    await until(first.started, "the first command");
    const second = start(f.dir, linked, "holder-two");
    await until(second.started, "the second command");
    const third = start(f.dir, linked, "waiter");
    const named = (name: string) =>
      lines(third.stderr()).filter((l) => l.includes(name)).length;
    // It says so more than once: an agent can look at any time.
    await until(
      () => named("holder-one") >= 2 && named("holder-two") >= 2,
      "two waiting lines with both holders",
    );
    expect(third.stderr()).toContain(f.repo);
    expect(third.stderr()).toContain(linked);
    expect(third.started()).toBe(false);

    first.go();
    expect(await first.exited).toBe(0);
    await until(third.started, "the third command");
    // The second still holds its slot.
    third.go();
    expect(await third.exited).toBe(0);
    expect(third.stdout()).toBe("waiter done\n");
    second.go();
    expect(await second.exited).toBe(0);
    expect(second.stderr()).toBe("");
  }, 20_000);

  it("runs a command inside a held slot at once", () => {
    const f = fixture("1");
    // Not the shell's last command: the shell stays, and holds the slot.
    const nested = ["bash", "-c", "bash scripts/box-slot.sh echo nested; :"];
    expect(run(f.repo, nested)).toEqual({
      status: 0,
      stdout: "nested\n",
      stderr: "",
    });
  });

  it("passes a stop on to the command, and the slot is free after it", async () => {
    const f = fixture("1");
    const child = Bun.spawn(
      [
        "bash",
        "scripts/box-slot.sh",
        "bash",
        "-c",
        'trap "echo stopped; exit 5" TERM; touch ../ready; while :; do sleep 0.02; done',
      ],
      {
        cwd: f.repo,
        env: environment(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    running.push(child);
    await until(() => existsSync(join(f.dir, "ready")), "the command");
    child.kill("SIGTERM");
    expect(await child.exited).toBe(5);
    expect(await new Response(child.stdout).text()).toBe("stopped\n");
    expect(run(f.repo, ["echo", "next"])).toEqual({
      status: 0,
      stdout: "next\n",
      stderr: "",
    });
  });

  // A fault in the slots must never stop the work.
  it.each<[string, (f: { dir: string; repo: string }) => string | undefined]>([
    ["the number is 0", (f) => void setSlots(f.repo, "0")],
    ["the number is negative", (f) => void setSlots(f.repo, "-1")],
    ["the number is no number", (f) => void setSlots(f.repo, "two")],
    ["the number is a fraction", (f) => void setSlots(f.repo, "1.5")],
    [
      "the slot folder cannot be made",
      (f) => void writeFileSync(join(f.repo, ".git", SLOTS), ""),
    ],
    ["there is no flock", (f) => pathWithout(f.dir, "flock")],
  ])("runs the command, with one warning, when %s", (_, breakIt) => {
    const f = fixture("1");
    const path = breakIt(f);
    const r = run(f.repo, PROBE, environment(path ? { PATH: path } : {}));
    expect({ ...r, stderr: lines(r.stderr).length }).toEqual({
      status: 7,
      stdout: PRINTED(getPriority()),
      stderr: 1,
    });
  });
});

function setSlots(repo: string, value: string): void {
  git(repo, "config", "isomux.boxSlots", value);
}

/** A PATH with every host tool but `name`. */
function pathWithout(dir: string, name: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const from of ["/usr/bin", "/bin"])
    for (const tool of readdirSync(from))
      if (tool !== name && !existsSync(join(bin, tool)))
        try {
          symlinkSync(join(from, tool), join(bin, tool));
        } catch {
          // A dangling link of the host, already made from /usr/bin.
        }
  expect(Bun.which(name, { PATH: bin })).toBeNull();
  return bin;
}

// The limit holds only when the package scripts take a slot by themselves.
describe("the heavy package scripts", () => {
  it.each(["typecheck", "lint", "lint:fix", "lint:web", "ci:web", "ci"])(
    "%s holds a slot for all it runs",
    (name) => {
      const f = fixture("1");
      const bin = join(f.dir, "bin");
      mkdirSync(bin);
      const log = join(f.dir, "bun.log");
      const slot = join(f.repo, ".git", SLOTS, "slot-1");
      // Records each bun call and whether slot 1 is held during it. Only a
      // package script runs on; its steps end at once.
      stub(
        join(bin, "bun"),
        `state=free
[[ -e "${slot}" ]] && ! flock -n "${slot}" true && state=held
echo "$state $*" >> "${log}"
[[ $1 == run && $2 != scripts/* ]] && exec "${process.execPath}" "$@"
exit 0`,
      );
      // Without a node, bun run puts the real bun first on the PATH.
      stub(join(bin, "node"), "exit 127");
      const r = spawnSync(process.execPath, ["run", name], {
        cwd: f.repo,
        env: environment({ PATH: `${bin}:/usr/local/bin:/usr/bin:/bin` }),
        encoding: "utf8",
        timeout: 10_000,
      });
      expect(r.status, r.stderr).toBe(0);
      const calls = lines(existsSync(log) ? readFileSync(log, "utf8") : "");
      expect(calls.length, r.stderr).toBeGreaterThan(0);
      expect(calls.filter((c) => !c.startsWith("held "))).toEqual([]);
    },
  );
});
