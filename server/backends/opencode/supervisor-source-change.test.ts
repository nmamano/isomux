// New code on disk while the office runs (an update's checkout, a pull): the
// OpenCode start helper stays the one of the code the office runs, until the
// office restarts (task 1fae60f1). Each office here is a process of its own
// on a copy of the source tree, which the test changes.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import { makeSupervisor, root, stopSupervisors } from "./supervisor-fixture.ts";

const REPO = join(import.meta.dir, "..", "..", "..");
let tree: string;

beforeAll(async () => {
  tree = await mkdtemp(join(tmpdir(), "isomux-opencode-source-"));
  const sources = ["server", "shared", "package.json", "tsconfig.json"];
  // node:fs's cp takes 2 s for these.
  await Bun.$`cp -R ${sources.map((name) => join(REPO, name))} ${tree}`.quiet();
  await symlink(join(REPO, "node_modules"), join(tree, "node_modules"));
  await writeFile(join(tree, "office.ts"), OFFICE);
}, 30_000);

afterAll(() => rm(tree, { recursive: true, force: true }));

// The part of an office that holds the supervisor. One JSON answer per line
// of stdin. The end of stdin ends it as a crash does: its server stays.
const OFFICE = `
import { OpenCodeSupervisor } from "./server/backends/opencode/supervisor.ts";
const supervisor = new OpenCodeSupervisor(JSON.parse(process.env.TEST_OPTIONS));
const leases = [];
const calls = {
  async acquire() {
    const lease = await supervisor.acquire();
    lease.settle();
    leases.push(lease);
    return { pid: lease.pid, baseUrl: lease.baseUrl, authHeader: lease.authHeader };
  },
  beginTurn: () => leases[0].beginTurn(),
  endTurn: () => leases[0].endTurn(),
};
console.log(JSON.stringify({ ready: true }));
for await (const line of console) {
  try {
    console.log(JSON.stringify({ result: (await calls[line]()) ?? null }));
  } catch (error) {
    console.log(JSON.stringify({ error: String(error) }));
  }
}
process.exit(0);
`;

interface Server {
  pid: number;
  baseUrl: string;
  authHeader: string;
}

const offices: { quit(): Promise<void> }[] = [];
const changed = new Map<string, string>();

afterEach(async () => {
  for (const office of offices.splice(0)) await office.quit();
  await stopSupervisors();
  for (const file of [...changed.keys()]) await repair(file);
});

// A profile whose server the test's own supervisor stops at the end, from
// the record that the offices leave.
async function profile() {
  const path = await root();
  const { binary, launchMarker } = await makeHealthOnlyBinary(path);
  const { profileDir } = makeSupervisor(path, undefined, 1000, {}, binary);
  await mkdir(join(path, "home"));
  return {
    office: () => startOffice(path, { profileDir, binary, serverCwd: path }),
    launches: () => {
      try {
        return readFileSync(launchMarker, "utf8")
          .trim()
          .split("\n")
          .map(Number);
      } catch {
        return [];
      }
    },
  };
}

async function startOffice(path: string, options: Record<string, unknown>) {
  const child = Bun.spawn([process.execPath, "run", join(tree, "office.ts")], {
    // The same for each office: a bundle can name its sources relative to it.
    cwd: tree,
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      HOME: join(path, "home"),
      ISOMUX_HOME: join(path, "state"),
      TEST_OPTIONS: JSON.stringify({ ...options, idleShutdownMs: 600_000 }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(child.stderr).text();
  const lines = createInterface({
    input: Readable.fromWeb(child.stdout as never),
  })[Symbol.asyncIterator]();
  const answer = async () => {
    const { value, done } = await lines.next();
    if (done) throw new Error(`the office process ended: ${await stderr}`);
    return JSON.parse(value) as { result?: unknown; error?: string };
  };
  const call = async (name: string) => {
    child.stdin.write(`${name}\n`);
    await child.stdin.flush();
    return answer();
  };
  const ok = async (name: string) => {
    const { result, error } = await call(name);
    if (error !== undefined) throw new Error(`${name}: ${error}`);
    return result;
  };
  const office = {
    acquire: async () => (await ok("acquire")) as Server,
    refusedAcquire: async () => (await call("acquire")).error ?? "started",
    beginTurn: () => ok("beginTurn"),
    endTurn: () => ok("endTurn"),
    quit: async () => {
      await child.stdin.end();
      await child.exited;
    },
    // The service log of an office that quit.
    log: () => stderr,
  };
  offices.push(office);
  await answer();
  return office;
}

async function change(file: string, from: string, to: string): Promise<void> {
  const path = join(tree, file);
  const text = await readFile(path, "utf8");
  if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
  changed.set(file, text);
  await writeFile(path, text.replace(from, to));
}

async function repair(file: string): Promise<void> {
  await writeFile(join(tree, file), changed.get(file)!);
  changed.delete(file);
}

const answers = (server: Server) =>
  fetch(`${server.baseUrl}/api/info`, {
    headers: { authorization: server.authHeader },
  }).then(
    (response) => response.ok,
    () => false,
  );

// Each input of the adoption check that the helper computes from its code.
const CHANGES = [
  {
    what: "the safety plugin's text",
    file: "server/repeat-refusal.ts",
    from: "Isomux stopped this agent",
    to: "Changed on disk",
  },
  {
    what: "the config override",
    file: "server/backends/opencode/config-layers.ts",
    from: "...googleKeyOrder(config, env),",
    to: '...googleKeyOrder(config, env), changedOnDisk: "yes",',
  },
];

describe("a source file of the OpenCode start helper that changes on disk", () => {
  for (const { what, file, from, to } of CHANGES)
    it(`keeps the server under a running turn until the office restarts: ${what}`, async () => {
      const { office, launches } = await profile();
      const first = await office();
      const server = await first.acquire();
      await first.quit();

      // Control: a restart alone replaces nothing.
      const second = await office();
      expect((await second.acquire()).pid).toBe(server.pid);
      await second.beginTurn();
      await change(file, from, to);
      // MUTANT: the helper, or only its plugin text, from the disk at each
      // start.
      expect((await second.acquire()).pid).toBe(server.pid);
      expect(await answers(server), "the server under the turn").toBe(true);
      await second.endTurn();
      expect(launches()).toEqual([server.pid]);
      await second.quit();

      // MUTANT: the helper file of the profile, kept when it exists.
      const next = await (await office()).acquire();
      expect(next.pid).not.toBe(server.pid);
      expect(await answers(server), "the replaced server").toBe(false);
      expect(launches()).toEqual([server.pid, next.pid]);
    }, 30_000);

  it("starts no server and stops none while it does not build, and is built again at the next start", async () => {
    const { office, launches } = await profile();
    const file = "server/repeat-refusal.ts";
    const broken = [file, "export const", "export const = ;"] as const;
    const first = await office();
    await change(...broken);
    expect(await first.refusedAcquire()).toMatch(/^Error: .+$/);
    // MUTANT: a server without the safety plugin.
    expect(launches()).toEqual([]);
    await repair(file);
    // MUTANT: the failed build, kept.
    const server = await first.acquire();
    await first.quit();
    // MUTANT: Bun.build's own error, which is "Bundle failed" alone.
    expect(await first.log()).toContain("repeat-refusal.ts");

    const second = await office();
    await change(...broken);
    expect(await second.refusedAcquire()).toMatch(/^Error: .+$/);
    expect(await answers(server), "the server that ran").toBe(true);
    await repair(file);
    expect((await second.acquire()).pid).toBe(server.pid);
    expect(launches()).toEqual([server.pid]);
  }, 30_000);
});
