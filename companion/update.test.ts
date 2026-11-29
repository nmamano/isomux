// The companion's self-update (task b9cbda78), with a stub office, a stub
// `--build` run and stub process steps, in a temp install folder. The parts
// only Windows and the Mac can run (renaming a running exe, a new console,
// Terminal) are in companion/scripts/windows-check.ts.
import { afterAll, afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Server } from "bun";
import {
  COMPANION_UPDATE_PATH,
  type CompanionTarget,
} from "../shared/computer-protocol";
import { HANDOVER_FILE } from "./lock";
import {
  BUILD_CHECK_MS,
  RETRY_AFTER_FAILURE_MS,
  createUpdater,
  restartCommand,
  swapInstalled,
  updateUrl,
  type RestartCommand,
  type UpdateOutcome,
  type UpdaterOptions,
} from "./update";

const root = mkdtempSync(join(tmpdir(), "companion-update-"));
afterAll(() => {
  chmodTree();
  rmSync(root, { recursive: true, force: true });
});
// A failed-swap case makes its folder read-only; give everything back.
function chmodTree() {
  for (const name of readdirSync(root))
    try {
      chmodSync(join(root, name, "app"), 0o755);
    } catch {
      // not there
    }
}

const ORIGIN = "https://office.example.com";
const CREDENTIAL = "C".repeat(43);
const OWN = "1111111111111111";
const NEXT = "2222222222222222";

const servers: Server<unknown>[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) void s.stop(true);
});

type Request = { url: string; init: RequestInit | undefined };
let n = 0;
function rig(
  over: {
    platform?: NodeJS.Platform;
    target?: CompanionTarget;
    respond?: (url: string, init?: RequestInit) => Promise<Response>;
    realFetch?: boolean;
    buildOutput?: string | null;
    build?: string;
    execPath?: string;
    execPathOf?: (installed: string) => string;
    credential?: string;
    origin?: string;
    maxBytes?: number;
    onRunBuild?: () => void;
    onUndrain?: () => void;
    spawnThrows?: boolean;
  } = {},
) {
  const dir = join(root, String(++n));
  const app = join(dir, "app");
  const lockDir = join(dir, "state");
  mkdirSync(app, { recursive: true });
  mkdirSync(lockDir, { recursive: true });
  const platform = over.platform ?? "win32";
  const installed = join(
    app,
    platform === "win32" ? "isomux-companion.exe" : "isomux-companion",
  );
  writeFileSync(installed, "OLD");
  const events: string[] = [];
  const requests: Request[] = [];
  const spawned: RestartCommand[] = [];
  const builds: {
    path: string;
    timeoutMs: number;
    bytes: string;
    installed: string;
  }[] = [];
  const seen: { atDrain?: string; atSpawn?: string; handover?: string } = {};
  let clock = 1_000_000;
  const options: UpdaterOptions = {
    origin: over.origin ?? ORIGIN,
    credential: () => ("credential" in over ? over.credential : CREDENTIAL),
    build: over.build ?? OWN,
    target:
      over.target ?? (platform === "darwin" ? "darwin-arm64" : "windows-x64"),
    platform,
    installedPath: installed,
    execPath: over.execPath ?? over.execPathOf?.(installed) ?? installed,
    lockDir,
    drain: async () => {
      events.push("drain");
      await Bun.sleep(20);
      seen.atDrain = readFileSync(installed, "utf8");
    },
    undrain: () => {
      events.push("undrain");
      over.onUndrain?.();
    },
    closeOffice: () => events.push("closeOffice"),
    stopDriver: async () => {
      events.push("stopDriver");
    },
    spawn: (command) => {
      events.push("spawn");
      spawned.push(command);
      seen.atSpawn = readFileSync(installed, "utf8");
      const handover = join(lockDir, HANDOVER_FILE);
      seen.handover = existsSync(handover)
        ? readFileSync(handover, "utf8").trim()
        : undefined;
      if (over.spawnThrows) throw new Error("fixture: no such program");
    },
    exit: () => events.push("exit"),
    log: () => {},
    ...(over.realFetch
      ? {}
      : {
          fetch: (async (
            input: string | URL | globalThis.Request,
            init?: RequestInit,
          ) => {
            const url = String(
              input instanceof globalThis.Request ? input.url : input,
            );
            requests.push({ url, init });
            return over.respond
              ? over.respond(url, init)
              : new Response(null, { status: 304 });
          }) as unknown as typeof fetch,
        }),
    runBuild: async (path, timeoutMs) => {
      events.push("runBuild");
      builds.push({
        path,
        timeoutMs,
        bytes: readFileSync(path, "utf8"),
        installed: readFileSync(installed, "utf8"),
      });
      over.onRunBuild?.();
      return "buildOutput" in over ? (over.buildOutput ?? null) : `${NEXT}\n`;
    },
    now: () => clock,
    ...(over.maxBytes !== undefined ? { maxBytes: over.maxBytes } : {}),
  };
  const updater = createUpdater(options);
  // The install folder's files other than the installed binary.
  const others = () =>
    readdirSync(app)
      .filter((name) => name !== basename(installed))
      .map((name) => ({ name, bytes: readFileSync(join(app, name), "utf8") }));
  return {
    app,
    installed,
    lockDir,
    events,
    requests,
    spawned,
    builds,
    seen,
    others,
    check: (): Promise<UpdateOutcome> => updater.check(),
    tick: (ms: number) => (clock += ms),
  };
}

const newBuild = (body: BodyInit = "NEW", etag: string | null = NEXT) =>
  new Response(body, {
    status: 200,
    headers: etag === null ? {} : { ETag: `"${etag}"` },
  });

test.each([
  ["https://office.example.com", "windows-x64"],
  ["https://office.example.com:8443", "darwin-arm64"],
  ["http://localhost:4000", "windows-x64"],
  ["http://127.0.0.1:4000", "windows-x64"],
  ["http://[::1]:4000", "windows-x64"],
] as const)("update url of %p", (origin, target) => {
  const url = new URL(updateUrl(origin, target)!);
  expect(url.origin).toBe(new URL(origin).origin);
  expect(url.pathname).toBe(COMPANION_UPDATE_PATH);
  expect(url.searchParams.get("target")).toBe(target);
});

test.each([
  "http://office.example.com",
  "http://localhost.evil.example",
  "http://100.104.254.115:4000",
  "https://user:secret@office.example.com",
  "ftp://office.example.com",
  "office.example.com",
])("no update url for %p", (origin) => {
  expect(updateUrl(origin, "windows-x64")).toBeUndefined();
});

test("the restart command starts the installed path itself, whatever its characters", () => {
  // A Windows account name can hold an apostrophe.
  const exe =
    "C:\\Users\\O'Brien $x\\AppData\\Local\\Isomux\\companion\\isomux-companion.exe";
  const win = restartCommand("win32", exe)!;
  expect(win.cmd.length).toBeGreaterThan(0);
  // The path reaches PowerShell as data: in the environment, or in a
  // single-quoted string with each quote doubled.
  const inEnv = Object.values(win.env ?? {}).includes(exe);
  const quoted = win.cmd.join(" ").includes(`'${exe.replaceAll("'", "''")}'`);
  expect(inEnv || quoted).toBe(true);
  if (inEnv) expect(win.cmd.join(" ")).not.toContain("O'Brien");

  const app =
    "/Users/o'brien/Library/Application Support/Isomux/companion/isomux-companion";
  // Windows waits for Start-Process; the Mac starts the program itself, in
  // its own process group (launchd ends the old job's group when it exits)
  // and does not wait.
  expect(win.detached).toBeFalsy();
  expect(restartCommand("darwin", app)).toEqual({ cmd: [app], detached: true });

  expect(restartCommand("linux", "/x")).toBeUndefined();
});

test("swap: the fresh file takes the installed path; when it cannot, the installed binary stays", () => {
  const dir = join(root, `swap-${++n}`);
  mkdirSync(dir);
  const installed = join(dir, "isomux-companion.exe");
  const fresh = join(dir, "isomux-companion.new.exe");
  writeFileSync(installed, "OLD");
  writeFileSync(fresh, "NEW");
  swapInstalled(installed, fresh);
  expect(readFileSync(installed, "utf8")).toBe("NEW");
  expect(existsSync(fresh)).toBe(false);

  writeFileSync(installed, "OLD");
  expect(() => swapInstalled(installed, join(dir, "missing.exe"))).toThrow();
  expect(readFileSync(installed, "utf8")).toBe("OLD");
});

test("no check when the running binary is not an installed release, or there is nothing to check with", async () => {
  for (const over of [
    { build: "dev" },
    { execPath: "/somewhere/else/isomux-companion.exe" },
    { credential: undefined },
  ]) {
    const r = rig(over);
    expect(await r.check()).toBe("skipped");
    expect(r.requests).toHaveLength(0);
    expect(r.events).toHaveLength(0);
  }
  // An origin the companion would not connect to is not asked either.
  const plain = rig({ origin: "http://office.example.com" });
  expect(["skipped", "failed"]).toContain(await plain.check());
  expect(plain.requests).toHaveLength(0);
});

test("on Windows the installed path matches whatever its letter case", async () => {
  const r = rig({ platform: "win32", execPathOf: (p) => p.toUpperCase() });
  // Precondition: the two strings differ.
  expect(r.installed.toUpperCase()).not.toBe(r.installed);
  expect(await r.check()).toBe("current");
  expect(r.requests).toHaveLength(1);
});

test("304: the office serves this build; nothing changes", async () => {
  const r = rig();
  expect(await r.check()).toBe("current");
  expect(r.requests).toHaveLength(1);
  const [{ url, init }] = r.requests;
  expect(url).toBe(updateUrl(ORIGIN, "windows-x64")!);
  const headers = new Headers(init?.headers);
  expect(headers.get("Authorization")).toBe(`Bearer ${CREDENTIAL}`);
  expect(headers.get("If-None-Match")).toBe(`"${OWN}"`);
  expect(init?.redirect).toBe("error");
  expect(r.events).toEqual([]);
  expect(readFileSync(r.installed, "utf8")).toBe("OLD");
  expect(r.others()).toEqual([]);
});

test.each(["win32", "darwin"] as const)(
  "%s: a new build is checked, the calls finish, the file is swapped, the driver stops, the new binary starts and this one exits",
  async (platform) => {
    const r = rig({ platform, respond: async () => newBuild() });
    expect(await r.check()).toBe("restarting");
    expect(r.requests[0].url).toBe(
      updateUrl(
        ORIGIN,
        platform === "darwin" ? "darwin-arm64" : "windows-x64",
      )!,
    );
    // The download ran as `--build` before anything changed, from its own
    // file.
    expect(r.builds).toHaveLength(1);
    expect(r.builds[0]).toMatchObject({
      bytes: "NEW",
      installed: "OLD",
      timeoutMs: BUILD_CHECK_MS,
    });
    expect(r.builds[0].path).not.toBe(r.installed);
    expect(r.events).toEqual([
      "runBuild",
      "drain",
      "closeOffice",
      "stopDriver",
      "spawn",
      "exit",
    ]);
    // Swapped only after the calls in flight finished, before the start.
    expect(r.seen.atDrain).toBe("OLD");
    expect(r.seen.atSpawn).toBe("NEW");
    expect(r.seen.handover).toBe(String(process.pid));
    expect(r.spawned).toEqual([restartCommand(platform, r.installed)!]);
    expect(readFileSync(r.installed, "utf8")).toBe("NEW");
    // No download left over; at most the old binary set aside.
    for (const other of r.others()) expect(other.bytes).toBe("OLD");
  },
);

test.each([
  ["another build", "3333333333333333\n"],
  ["no answer (timed out or did not start)", null],
])(
  "a download whose --build says %s is deleted and the running binary stays",
  async (_what, buildOutput) => {
    const r = rig({ respond: async () => newBuild(), buildOutput });
    expect(await r.check()).toBe("failed");
    expect(r.events).toEqual(["runBuild"]);
    expect(readFileSync(r.installed, "utf8")).toBe("OLD");
    expect(r.others()).toEqual([]);
  },
);

test.each([
  ["no ETag", () => newBuild("NEW", null)],
  ["its own build as ETag", () => newBuild("NEW", OWN)],
  ["an error status", () => new Response("no", { status: 503 })],
  ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
] as const)("an answer with %s installs nothing", async (_what, answer) => {
  const r = rig({ respond: async () => answer() });
  expect(await r.check()).not.toBe("restarting");
  for (const step of ["drain", "closeOffice", "spawn", "exit"])
    expect(r.events).not.toContain(step);
  expect(readFileSync(r.installed, "utf8")).toBe("OLD");
  expect(r.others()).toEqual([]);
});

test("a download over the size limit is stopped while it streams and deleted", async () => {
  let pulls = 0;
  const r = rig({
    maxBytes: 1000,
    respond: async () =>
      newBuild(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls++;
            if (pulls > 20) controller.close();
            else controller.enqueue(new Uint8Array(500));
          },
        }),
      ),
  });
  expect(await r.check()).toBe("failed");
  expect(r.events).not.toContain("runBuild");
  expect(pulls).toBeLessThan(20);
  expect(readFileSync(r.installed, "utf8")).toBe("OLD");
  expect(r.others()).toEqual([]);
});

test("a redirect is refused: the download and the credential never leave the office", async () => {
  const elsewhere: (string | null)[] = [];
  const target = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      elsewhere.push(req.headers.get("Authorization"));
      return newBuild();
    },
  });
  servers.push(target);
  const office = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(null, {
        status: 302,
        headers: { Location: `http://127.0.0.1:${target.port}/companion` },
      }),
  });
  servers.push(office);
  const r = rig({ realFetch: true, origin: `http://127.0.0.1:${office.port}` });
  expect(await r.check()).toBe("failed");
  expect(elsewhere).toEqual([]);
  expect(r.events).toEqual([]);
  expect(readFileSync(r.installed, "utf8")).toBe("OLD");
});

test("a swap that fails takes calls again and starts nothing", async () => {
  let app = "";
  const r = rig({
    respond: async () => newBuild(),
    // The install folder turns read-only between the check and the swap.
    onRunBuild: () => chmodSync(app, 0o555),
    onUndrain: () => chmodSync(app, 0o755),
  });
  app = r.app;
  expect(await r.check()).toBe("failed");
  expect(r.events).toContain("drain");
  expect(r.events.at(-1)).toBe("undrain");
  for (const step of ["closeOffice", "stopDriver", "spawn", "exit"])
    expect(r.events).not.toContain(step);
  chmodSync(app, 0o755);
  expect(readFileSync(r.installed, "utf8")).toBe("OLD");
});

test("after a failure no attempt for an hour; after a success the next check asks again", async () => {
  let answer = () => new Response("no", { status: 503 });
  const r = rig({ respond: async () => answer() });
  expect(await r.check()).toBe("failed");
  r.tick(RETRY_AFTER_FAILURE_MS - 60_000);
  expect(await r.check()).toBe("backoff");
  expect(r.requests).toHaveLength(1);
  r.tick(2 * 60_000);
  answer = () => new Response(null, { status: 304 });
  expect(await r.check()).toBe("current");
  expect(r.requests).toHaveLength(2);
  expect(await r.check()).toBe("current");
  expect(r.requests).toHaveLength(3);
});

test("one check at a time", async () => {
  let release!: (res: Response) => void;
  const r = rig({
    respond: () => new Promise<Response>((resolve) => (release = resolve)),
  });
  const first = r.check();
  expect(await r.check()).toBe("busy");
  await Bun.sleep(10);
  expect(r.requests).toHaveLength(1);
  release(new Response(null, { status: 304 }));
  expect(await first).toBe("current");
});

test("a new binary that does not start still ends this one: the office and driver are gone, the update is installed", async () => {
  const r = rig({ respond: async () => newBuild(), spawnThrows: true });
  expect(await r.check()).toBe("restarting");
  expect(r.events).toEqual([
    "runBuild",
    "drain",
    "closeOffice",
    "stopDriver",
    "spawn",
    "exit",
  ]);
  expect(readFileSync(r.installed, "utf8")).toBe("NEW");
});
