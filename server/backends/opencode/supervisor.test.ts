// The OpenCode shared server: how it starts, the files, environment and
// config it gets, and when a running one is adopted.

import { afterEach, describe, expect, it } from "bun:test";
import {
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { STATE_ROOT } from "../../config.ts";
import { parseProcessMarker, PROCESS_MARKER_ENV } from "../../process-guard.ts";
import {
  OpenCodeSupervisor,
  openCodeAgentRules,
  openCodeSupervisorForEnvironment,
  updateOpenCodeSupervisorSettings,
} from "./supervisor.ts";
import {
  openCodeLogPath,
  openCodeSafetyPluginDir,
  openCodeStartupOutputDir,
} from "./profile-paths.ts";
import { OPENCODE_LOG_ROTATE_BYTES } from "./server-startup.ts";
import { OPENCODE_SAFETY_PLUGIN_ID } from "./safety-plugin-tool.ts";
import { readLinuxProcessStartTicks } from "./process-identity.ts";
import { OPENCODE_CLI_VERSION } from "./runtime.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import {
  alive,
  childEnvironment,
  expectChildEnvironment,
} from "../../test-support/opencode-server-process.ts";
import {
  LIVE,
  NO_GEMINI,
  gateConfig,
  makeSupervisor,
  mockProvider,
  mocks,
  root,
  scratch,
  stopSupervisors,
  supervisors,
} from "./supervisor-fixture.ts";

// Never pass environment values to expect: a failed matcher prints them.
function safetyPluginPath(supervisor: OpenCodeSupervisor): string {
  return join(openCodeSafetyPluginDir(supervisor.profileDir), "index.js");
}

// The top layer's plugin entries, with a file URL read as its path: 2.1.4
// takes either for a local plugin (config/plugin/source.ts:140).
function pluginEntries(top: { plugins?: unknown }): unknown[] {
  return (Array.isArray(top.plugins) ? top.plugins : []).map((entry) =>
    typeof entry === "string" && entry.startsWith("file:")
      ? fileURLToPath(entry)
      : entry,
  );
}

afterEach(stopSupervisors);
describe("OpenCode shared server supervisor", () => {
  it("uses stable source identity instead of restart-volatile process values", () => {
    const first = openCodeSupervisorForEnvironment("source-alpha", {
      PROVIDER_KEY: "alpha",
      INVOCATION_ID: "first-start",
      ISOMUX_AGENT_TOKEN: "agent-one",
    });
    const same = openCodeSupervisorForEnvironment("source-alpha", {
      PROVIDER_KEY: "alpha",
      INVOCATION_ID: "second-start",
      ISOMUX_AGENT_TOKEN: "agent-two",
    });
    const different = openCodeSupervisorForEnvironment("source-beta", {
      PROVIDER_KEY: "alpha",
      INVOCATION_ID: "second-start",
    });
    expect(first).toBe(same);
    expect(different).not.toBe(first);
    expect(first.profileDir).not.toContain("alpha");
    expect(different.profileDir).not.toContain("beta");
  });

  it("starts 2.1.4 serve on a port it picked, with Isomux's config in the file and the top layer and no MCP server in either", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const value = "fake-opencode-mcp-value-0000";
    await mkdir(join(path, "member-opencode"));
    const userTmp = join(path, "users-tmp");
    await mkdir(userTmp);
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      idleShutdownMs: 1000,
      launchEnv: {
        OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
        ...NO_GEMINI,
        TMPDIR: userTmp,
      },
      mcpServers: [
        {
          name: "isomux-docs",
          url: "https://docs.example.com/mcp",
          headers: { Authorization: `Bearer ${value}` },
        },
      ],
      binary,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    // T8: an explicit port, lowercase log level, no service mode.
    const args = (await readFile(`/proc/${lease.pid}/cmdline`))
      .toString()
      .split("\0")
      .filter(Boolean)
      .slice(-7);
    const port = Number(args[4]);
    expect(args).toEqual([
      "serve",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
      "--log-level",
      "info",
    ]);
    expect(port).toBeGreaterThan(0);
    expect(new URL(lease.baseUrl).port).toBe(String(port));
    // E3: the 2.1.4 user is always opencode; the fake answers no other.
    const record = JSON.parse(
      await readFile(supervisor.recordPath, "utf8"),
    ) as {
      password: string;
    };
    expect(
      lease.authHeader === `Basic ${btoa(`opencode:${record.password}`)}`,
      "the lease signs in as opencode",
    ).toBe(true);
    const configPath = join(supervisor.profileDir, "opencode.json");
    const written = JSON.parse(await readFile(configPath, "utf8"));
    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    // The file layer has the same rules as the top layer (C1).
    expect(written.permissions).toEqual(openCodeAgentRules("build"));
    // MCP servers are added at run time (the transport), so no layer holds
    // them or their headers.
    expect(Object.hasOwn(written, "mcp")).toBe(false);
    expect(lease.mcpServers.map((server) => server.name)).toEqual([
      "isomux-docs",
    ]);
    await expectChildEnvironment(lease.pid, {
      OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
      OPENCODE_CONFIG: configPath,
      HOME: join(supervisor.profileDir, "home"),
      XDG_CONFIG_HOME: join(supervisor.profileDir, "config"),
      XDG_DATA_HOME: join(supervisor.profileDir, "data"),
      XDG_STATE_HOME: join(supervisor.profileDir, "state"),
      XDG_CACHE_HOME: join(supervisor.profileDir, "cache"),
      // E1: it replaces the global folder, so only when the member has one.
      OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      // E3: gone in 2.1.4.
      OPENCODE_SERVER_USERNAME: undefined,
      OPENCODE_DISABLE_SHARE: undefined,
    });
    // Task 3811ffe2: TMPDIR is a folder of the server's own directly in the
    // OS user's TMPDIR, not under the state root, where OpenCode's note sent
    // agents into a folder the safety policy denies. The start makes it, owner-only.
    const serverTmp = (await childEnvironment(lease.pid)).get("TMPDIR") ?? "";
    expect(dirname(serverTmp) === userTmp, "TMPDIR is in the user's").toBe(
      true,
    );
    const tmpInfo = await lstat(serverTmp);
    expect(tmpInfo.isDirectory()).toBe(true);
    expect(tmpInfo.mode & 0o777).toBe(0o700);
    expect(tmpInfo.uid).toBe(process.getuid!());
    const top = JSON.parse(
      (await childEnvironment(lease.pid)).get("OPENCODE_CONFIG_CONTENT") ??
        "{}",
    );
    // S1: the safety plugin's folder (2.1.4 skips an entry that names a
    // file), last.
    expect({ ...top, plugins: pluginEntries(top) }).toEqual({
      ...written,
      plugins: [openCodeSafetyPluginDir(supervisor.profileDir)],
    });
    const cmdline = (await readFile(`/proc/${lease.pid}/cmdline`)).toString();
    expect(cmdline.includes(value)).toBe(false);
    const environ = (await readFile(`/proc/${lease.pid}/environ`)).toString();
    expect(environ.includes(value)).toBe(false);
    lease.release();
  }, 20_000);

  // Task 3811ffe2: the server's TMPDIR is in a temp folder that other OS
  // users can write too. A start uses only a real folder of this user's, and
  // never follows a link there. (A folder of another user's needs a second
  // account, which this test cannot make.)
  it("refuses a start whose temp folder is a link or a file, and makes an existing folder owner-only", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const userTmp = join(path, "users-tmp");
    await mkdir(userTmp);
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      { TMPDIR: userTmp },
      binary,
    );
    const start = async () => {
      const lease = await supervisor.acquire();
      const tmp = (await childEnvironment(lease.pid)).get("TMPDIR") ?? "";
      lease.release();
      await supervisor.shutdown();
      return tmp;
    };
    const tmp = await start();
    // The enabling condition: a folder in the user's TMPDIR, which a second
    // start uses again.
    expect(dirname(tmp) === userTmp, "the server's TMPDIR").toBe(true);
    await rm(tmp, { recursive: true });
    const target = join(path, "elsewhere");
    await mkdir(target, { mode: 0o755 });
    await chmod(target, 0o755);
    await symlink(target, tmp);
    const refused = async (label: string) => {
      const error = await supervisor.acquire().then(
        () => null,
        (failure: unknown) => failure as Error,
      );
      expect(error === null, `${label}: the start fails`).toBe(false);
      expect(error!.message.includes(tmp), `${label}: names the folder`).toBe(
        true,
      );
      expect(error!.message.includes("\n"), `${label}: one line`).toBe(false);
    };
    await refused("a link");
    // MUTANT: chmod before the check, which follows the link.
    expect((await stat(target)).mode & 0o777).toBe(0o755);
    expect((await lstat(tmp)).isSymbolicLink()).toBe(true);
    await rm(tmp);
    await writeFile(tmp, "");
    await refused("a file");
    await rm(tmp);
    // A folder of this user's that is open to others becomes owner-only.
    await mkdir(tmp, { mode: 0o755 });
    await chmod(tmp, 0o755);
    expect(await start()).toBe(tmp);
    expect((await lstat(tmp)).mode & 0o777).toBe(0o700);
  }, 20_000);

  // 1010dd4b, task 956b994b: a session's shell commands get the server's
  // environment without the server's secrets, and the seven shell variables
  // (OPENCODE_SHELL_VARIABLES) as the env carries them, not as the profile
  // sets them.
  it("gives tools the environment the server got, without its password or its config", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    // The OS user's own folders, as the env carries them. The helper makes
    // its debug folder in TMPDIR, so that one exists.
    const userTmp = join(path, "users-tmp");
    await mkdir(userTmp);
    const userFolders: Record<string, string> = {
      HOME: "/users-home",
      XDG_CONFIG_HOME: "/users-xdg-config",
      XDG_DATA_HOME: "/users-xdg-data",
      XDG_STATE_HOME: "/users-xdg-state",
      XDG_CACHE_HOME: "/users-xdg-cache",
      TMPDIR: userTmp,
    };
    const launchEnv = {
      MEMBER_VARIABLE: "member-value",
      HTTPS_PROXY: "http://127.0.0.1:9",
      OPENCODE_API_KEY: "zen-test-key",
      ...userFolders,
      // A member's own OPENCODE_DB value never reaches a shell: a shell
      // opens no database copy.
      OPENCODE_DB: "/users/other.db",
    };
    const supervisor = makeSupervisor(path, undefined, 1000, launchEnv, binary);
    const lease = await supervisor.acquire();
    const child = await childEnvironment(lease.pid);
    const secret = [
      "OPENCODE_SERVER_PASSWORD",
      "OPENCODE_PASSWORD",
      "OPENCODE_CONFIG",
      "OPENCODE_CONFIG_CONTENT",
    ];
    const shellVariables = [
      "HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "XDG_CACHE_HOME",
      "TMPDIR",
      "OPENCODE_DB",
    ];
    // The server's own name for the process guard; a session's shells get
    // their session's (adapter.test.ts).
    expect(parseProcessMarker(child.get(PROCESS_MARKER_ENV)!)).toMatchObject({
      kind: "server",
      owner: supervisor.guardKey,
    });
    const expected = new Map(
      [...child].filter(
        ([name]) =>
          name !== PROCESS_MARKER_ENV &&
          !secret.includes(name) &&
          !shellVariables.includes(name),
      ),
    );
    for (const [name, value] of Object.entries(userFolders))
      expected.set(name, value);
    // The member's env as a session start passes it: the agent token is
    // never part of a shared environment.
    const tools = await supervisor.toolEnvironment({
      ...NO_GEMINI,
      ...launchEnv,
      OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
      ISOMUX_AGENT_TOKEN: "agent-token",
    });
    // Names only, then values by equality: a failed matcher prints values.
    // MUTANT: a list of its own in the supervisor, which leaves out what
    // start-server.ts adds (TMPDIR, the XDG folders).
    expect(Object.keys(tools).sort()).toEqual([...expected.keys()].sort());
    expect(
      Object.entries(tools).every(
        ([name, value]) => expected.get(name) === value,
      ),
      "every value as the env carries it",
    ).toBe(true);
    for (const name of [...secret, "ISOMUX_AGENT_TOKEN", "OPENCODE_DB"])
      expect(Object.hasOwn(tools, name), name).toBe(false);
    // A later session start with a changed variable gets it, while the
    // server keeps the env it started with.
    expect(
      (
        await supervisor.toolEnvironment({
          ...launchEnv,
          MEMBER_VARIABLE: "changed",
        })
      ).MEMBER_VARIABLE === "changed",
    ).toBe(true);
    lease.release();
  }, 20_000);

  // 1010dd4b, design (b): an MCP change needs no server replacement.
  it("gives a changed MCP list to the next lease without a replacement", async () => {
    const path = await root();
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const lease = await supervisor.acquire();
    await lease.beginTurn();
    const docs = {
      name: "isomux-docs",
      url: "https://docs.example.com/mcp",
      headers: {},
    };
    supervisor.updateSettings(
      { OPENCODE_CONFIG_DIR: join(path, "member-opencode") },
      "default",
      [docs],
    );
    // MUTANT: MCP in the config revision, so the change waits for the turn.
    expect(lease.replacementPending).toBe(false);
    expect(lease.mcpServers).toEqual([docs]);
    lease.endTurn();
    await Bun.sleep(200);
    expect(alive(lease.pid), "no replacement").toBe(true);
    expect(
      (await readFile(launchMarker, "utf8")).trim().split("\n"),
    ).toHaveLength(1);
    lease.release();
  }, 20_000);

  // OpenCode keeps its log, provider error bodies included, across servers.
  it("makes OpenCode's log owner-only at a start, also in an older profile, and leaves the folders above it alone", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const data = join(supervisor.profileDir, "data");
    const logDir = join(data, "opencode", "log");
    await mkdir(logDir, { recursive: true });
    for (const dir of [data, join(data, "opencode"), logDir])
      await chmod(dir, 0o775);
    await writeFile(join(logDir, "opencode.log"), "older run\n");
    await chmod(join(logDir, "opencode.log"), 0o664);
    const lease = await supervisor.acquire();
    const mode = async (target: string) => (await stat(target)).mode & 0o777;
    expect(await mode(logDir)).toBe(0o700);
    expect(await mode(join(logDir, "opencode.log"))).toBe(0o600);
    expect(await readFile(join(logDir, "opencode.log"), "utf8")).toBe(
      "older run\n",
    );
    expect(await mode(data)).toBe(0o775);
    expect(await mode(join(data, "opencode"))).toBe(0o775);
    lease.release();
  });

  // A root-owned target: opening it for append fails as any other user.
  it.skipIf(process.getuid?.() === 0 || !existsSync("/etc/hostname"))(
    "starts the server when OpenCode's log cannot be made owner-only",
    async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(
        path,
        gateConfig(mockProvider()),
        1000,
        {},
        binary,
      );
      const logDir = join(supervisor.profileDir, "data", "opencode", "log");
      await mkdir(logDir, { recursive: true });
      await symlink("/etc/hostname", join(logDir, "opencode.log"));
      const targetMode = (await stat("/etc/hostname")).mode;
      const lease = await supervisor.acquire();
      expect(alive(lease.pid), "the server started").toBe(true);
      expect((await lstat(join(logDir, "opencode.log"))).isSymbolicLink()).toBe(
        true,
      );
      expect((await stat("/etc/hostname")).mode).toBe(targetMode);
      lease.release();
    },
  );

  // Task 8ee6d90e: opencode.db holds OpenCode's account and credential
  // tables, and OpenCode creates it, its folders and the profile readable by
  // other users.
  it("makes an older profile and its database owner-only at a start and at an adoption", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const config = gateConfig(mockProvider());
    const first = makeSupervisor(path, config, 1000, {}, binary);
    const database = join(first.profileDir, "data", "opencode", "opencode.db");
    const files = [database, `${database}-wal`, `${database}-shm`];
    const widen = async () => {
      await chmod(first.profileDir, 0o775);
      for (const file of files) await chmod(file, 0o644);
    };
    const mode = async (target: string) => (await stat(target)).mode & 0o777;
    await mkdir(join(first.profileDir, "data", "opencode"), {
      recursive: true,
    });
    for (const file of files) await writeFile(file, "");
    await widen();
    const lease = await first.acquire();
    expect(await mode(first.profileDir)).toBe(0o700);
    for (const file of files) expect(await mode(file), file).toBe(0o600);

    await widen();
    const second = makeSupervisor(path, config, 1000, {}, binary);
    const adopted = await second.acquire();
    expect(adopted.pid, "the second supervisor adopted").toBe(lease.pid);
    expect(await mode(first.profileDir)).toBe(0o700);
    for (const file of files) expect(await mode(file), file).toBe(0o600);
    adopted.release();
    lease.release();
  });

  // Task 8ee6d90e: OpenCode 1.18.35 appends to its log and never rotates it.
  it("moves a log over the size bound aside at a start, replacing the older one", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const log = openCodeLogPath(supervisor.profileDir);
    await mkdir(dirname(log), { recursive: true });
    await writeFile(`${log}.1`, "oldest run\n");
    await writeFile(log, "");
    await truncate(log, OPENCODE_LOG_ROTATE_BYTES + 1);
    await chmod(log, 0o664);
    const lease = await supervisor.acquire();
    const mode = async (target: string) => (await stat(target)).mode & 0o777;
    expect((await stat(`${log}.1`)).size).toBe(OPENCODE_LOG_ROTATE_BYTES + 1);
    expect(await mode(`${log}.1`)).toBe(0o600);
    expect((await stat(log)).size).toBe(0);
    expect(await mode(log)).toBe(0o600);
    lease.release();
  });

  it("keeps a profile's MCP servers when a caller passes none", () => {
    const servers = [
      { name: "isomux-docs", url: "https://docs.example.com/mcp", headers: {} },
    ];
    const supervisor = openCodeSupervisorForEnvironment(
      "source-mcp-keep",
      {},
      "rev",
      servers,
    );
    expect(supervisor.mcpServers).toEqual(servers);
    // A model list or a transcript read passes no servers.
    openCodeSupervisorForEnvironment("source-mcp-keep", {}, "rev");
    expect(supervisor.mcpServers).toEqual(servers);
    openCodeSupervisorForEnvironment("source-mcp-keep", {}, "rev", []);
    expect(supervisor.mcpServers).toEqual([]);
  });

  // Task d4a7031e: a save goes only to a supervisor that exists.
  it("creates no supervisor for a saved setting", () => {
    const servers = [
      { name: "isomux-docs", url: "https://docs.example.com/mcp", headers: {} },
    ];
    updateOpenCodeSupervisorSettings("source-push-none", {}, "saved", servers);
    // Had the push made one, its MCP list would outlive this call, which
    // keeps a profile's list.
    const supervisor = openCodeSupervisorForEnvironment(
      "source-push-none",
      {},
      "start",
    );
    expect(supervisor.mcpServers).toEqual([]);
  });

  it.skipIf(!LIVE)(
    "reports updates disabled from the running pinned server",
    async () => {
      const path = await root();
      const supervisor = makeSupervisor(path, { update: "auto" });
      const lease = await supervisor.acquire();
      const configResponse = await fetch(
        `${lease.baseUrl}/api/config?${new URLSearchParams({ "location[directory]": path })}`,
        { headers: { authorization: lease.authHeader } },
      );
      expect(configResponse.ok, "config: response ok").toBe(true);
      // The top layer is the document without a path (C3).
      const entries = (await configResponse.json()) as {
        type: string;
        path?: string;
        info?: { update?: unknown };
      }[];
      const top = entries.filter(
        (entry) => entry.type === "document" && !entry.path,
      );
      expect(top.map((entry) => entry.info?.update)).toEqual(["disable"]);
      lease.release();
    },
    30_000,
  );

  it.skipIf(!LIVE)(
    "sends GEMINI_API_KEY to Google, not a GOOGLE_API_KEY beside it, with the member's google settings kept",
    async () => {
      // Task 82639464: 2.2.5 takes GOOGLE_API_KEY first. A Maps key or a
      // secret placeholder there broke Gemini for a member who set
      // GEMINI_API_KEY.
      const gemini = "fake-gemini-key-82639464";
      const maps = "fake-maps-key-82639464";
      // turn: the request names the turn's model. 2.2.7 put it in the path
      // (models/<id>:streamGenerateContent); 2.4.4 posts to /interactions
      // with the model in the body (measured 2026-12-03, task be6635ff).
      const seen: Array<{ turn: boolean; key: string | null }> = [];
      const google = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const url = new URL(request.url);
          const body = await request.text();
          seen.push({
            turn:
              url.pathname.includes("gemini-4-neon") ||
              body.includes("gemini-4-neon"),
            key:
              request.headers.get("x-goog-api-key") ??
              url.searchParams.get("key"),
          });
          // A fast failure: the turn need not stream.
          return Response.json(
            {
              error: {
                code: 400,
                message: "probe",
                status: "INVALID_ARGUMENT",
              },
            },
            { status: 400 },
          );
        },
      });
      mocks.push(google);
      const path = await root();
      // The member's own layer points google at the fake: the case also
      // proves the top layer merges into it instead of replacing it.
      await mkdir(join(path, "member-opencode"));
      await writeFile(
        join(path, "member-opencode", "opencode.json"),
        JSON.stringify({
          providers: {
            google: {
              settings: { baseURL: `http://127.0.0.1:${google.port}/v1beta` },
            },
          },
        }),
      );
      const supervisor = makeSupervisor(path, undefined, 1000, {
        GEMINI_API_KEY: gemini,
        GOOGLE_API_KEY: maps,
      });
      const lease = await supervisor.acquire();
      const call = async (route: string, body: unknown) => {
        const response = await fetch(`${lease.baseUrl}${route}`, {
          method: "POST",
          headers: {
            authorization: lease.authHeader,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        expect(response.ok, `${route}: response ok`).toBe(true);
        // The model route answers with no body.
        const text = await response.text();
        return (text ? JSON.parse(text) : {}) as { data?: { id?: string } };
      };
      const session = (
        await call("/api/session", {
          title: "google key order",
          location: { directory: path },
        })
      ).data?.id;
      expect(typeof session, "session id").toBe("string");
      await call(`/api/session/${session}/model`, {
        model: { providerID: "google", id: "gemini-4-neon" },
      });
      await call(`/api/session/${session}/prompt`, { text: "Say hi." });
      const turnRequest = () => seen.some((request) => request.turn);
      const deadline = Date.now() + 15_000;
      while (!turnRequest() && Date.now() < deadline) await Bun.sleep(100);
      // The enabling condition: the turn's own request reached the fake.
      expect(turnRequest(), "the fake got the turn's request").toBe(true);
      // Every request, the title one included. Booleans only: a failed
      // matcher prints its values.
      expect(
        seen.every((request) => request.key === gemini),
        `every request sent GEMINI_API_KEY (${seen.length} requests, ${seen.filter((request) => request.key === maps).length} with GOOGLE_API_KEY)`,
      ).toBe(true);
      lease.release();
    },
    40_000,
  );

  it("starts concurrent real servers on distinct ports", async () => {
    const config = gateConfig(mockProvider());
    const first = makeSupervisor(await root(), config);
    const second = makeSupervisor(await root(), config);
    const leases = await Promise.all([first.acquire(), second.acquire()]);
    expect(leases[0].baseUrl).not.toBe(leases[1].baseUrl);
    for (const lease of leases) {
      const args = (await readFile(`/proc/${lease.pid}/cmdline`))
        .toString()
        .split("\0");
      expect(args[args.indexOf("--port") + 1]).toBe(
        new URL(lease.baseUrl).port,
      );
      const response = await fetch(`${lease.baseUrl}/api/info`, {
        headers: { authorization: lease.authHeader },
      });
      expect(response.ok).toBe(true);
      expect(((await response.json()) as { version: string }).version).toBe(
        OPENCODE_CLI_VERSION,
      );
      lease.release();
    }
  }, 30_000);

  it("serializes two supervisors and reconciles by adopting one healthy process", async () => {
    const path = await root();
    // Hostile update "auto" keeps the forcing assertion live; the
    // launched-config checks below read the file.
    const config = { update: "auto" };
    const { binary, launchMarker } = await makeHealthOnlyBinary(path);
    const hostileAmbient = {
      OPENCODE_CONFIG_CONTENT: "hostile ambient config",
      OPENCODE_SERVER_USERNAME: "hostile",
      ISOMUX_OPENCODE_DEBUG: "1",
    };
    const launchEnv = { ...hostileAmbient, OPENCODE_API_KEY: "zen-test-key" };
    const first = makeSupervisor(path, config, 1000, launchEnv, binary);
    const second = makeSupervisor(path, config, 1000, launchEnv, binary);
    const [leaseA, leaseB] = await Promise.all([
      first.acquire(),
      second.acquire(),
    ]);
    expect(leaseA.pid).toBe(leaseB.pid);
    expect(leaseA.serverKey, "an adoption keeps the server key").toBe(
      leaseB.serverKey,
    );
    // Task 10a09ec8: the started and the adopted lease both know the key.
    expect(
      [leaseA, leaseB].map((lease) =>
        lease.hasLaunchVariable("OPENCODE_API_KEY"),
      ),
    ).toStrictEqual([true, true]);
    // Both leases have completed health checks, so the launch record exists.
    // Count this test's launches; other suites can start or stop OpenCode.
    expect(await readFile(launchMarker, "utf8")).toBe(`${leaseA.pid}\n`);
    await expectChildEnvironment(leaseA.pid, {
      ISOMUX_AGENT_TOKEN: undefined,
      OPENCODE_PROFILE_DIR: undefined,
      ISOMUX_OPENCODE_DEBUG: undefined,
      OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
      OPENCODE_DISABLE_CLAUDE_CODE: undefined,
      OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_SERVER_USERNAME: undefined,
    });
    expect(
      (await readFile(`/proc/${leaseA.pid}/cmdline`)).toString().split("\0"),
    ).not.toContain("--pure");
    // The launched config, read from the file the server loads: this test's
    // binary is health-only and serves no /config route.
    const writtenConfig = JSON.parse(
      await readFile(join(first.profileDir, "opencode.json"), "utf8"),
    );
    expect(writtenConfig.update === "disable", "config: update").toBe(true);
    expect(Object.hasOwn(writtenConfig, "autoupdate"), "no 1.18.35 key").toBe(
      false,
    );
    const topLayer = JSON.parse(
      (await childEnvironment(leaseA.pid)).get("OPENCODE_CONFIG_CONTENT") ??
        "null",
    );
    expect(
      { ...topLayer, plugins: pluginEntries(topLayer) },
      "the top layer is Isomux's config, not the ambient one",
    ).toEqual({
      ...writtenConfig,
      plugins: [openCodeSafetyPluginDir(first.profileDir)],
    });
    leaseA.release();
    leaseB.release();
    await second.shutdown();
    expect(alive(leaseA.pid)).toBe(false);
  }, 20_000);

  it("builds the safety plugin with the Isomux server's roots, not the member's HOME or ISOMUX_HOME", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const decoyHome = join(path, "decoy-home");
    const decoyState = join(path, "decoy-state");
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      { HOME: decoyHome, ISOMUX_HOME: decoyState },
      binary,
    );
    const lease = await supervisor.acquire();
    type Hook = (event: Record<string, unknown>) => unknown;
    // The decoy in this process too: a bundle that read ISOMUX_HOME at load
    // would protect it.
    const testStateRoot = process.env.ISOMUX_HOME;
    process.env.ISOMUX_HOME = decoyState;
    const plugin = (await import(
      `${pathToFileURL(safetyPluginPath(supervisor)).href}?roots`
    ).finally(() => {
      if (testStateRoot === undefined) delete process.env.ISOMUX_HOME;
      else process.env.ISOMUX_HOME = testStateRoot;
    })) as {
      default: {
        id: string;
        setup: (ctx: {
          location: { directory: string };
          tool: { hook: (name: string, callback: Hook) => Promise<unknown> };
          shell: { hook: (name: string, callback: Hook) => Promise<unknown> };
        }) => Promise<void>;
      };
    };
    expect(plugin.default.id).toBe(OPENCODE_SAFETY_PLUGIN_ID);
    const verdict = async (directory: string, file: string) => {
      const hooks = new Map<string, Hook>();
      const hook = (domain: string) => async (name: string, callback: Hook) =>
        void hooks.set(`${domain}.${name}`, callback);
      await plugin.default.setup({
        location: { directory },
        tool: { hook: hook("tool") },
        shell: { hook: hook("shell") },
      });
      return Promise.resolve()
        .then(() =>
          hooks.get("tool.execute.before")!({
            tool: "write",
            input: { path: file, content: "" },
          }),
        )
        .then(
          () => "allow",
          () => "deny",
        );
    };
    expect(await verdict(path, join(STATE_ROOT, "agents.json"))).toBe("deny");
    expect(await verdict(path, join(decoyState, "agents.json"))).toBe("allow");
    // <home>/.isomux reached by a relative path is the state root.
    expect(await verdict(homedir(), ".isomux/agents.json")).toBe("deny");
    expect(await verdict(decoyHome, ".isomux/agents.json")).toBe("allow");
    lease.release();
  });

  it("builds the safety plugin with the HOME and TMPDIR the server's shell runs with", async () => {
    // Tasks fc942b38, 956b994b: the plugin resolves ~, $HOME and $TMPDIR as
    // the shell does, from the OS user's values in the helper's environment,
    // not from the profile folders the server runs with. A profile under the
    // state root, as in production.
    const path = await root();
    const userHome = join(path, "users-home");
    // The helper makes its debug folder in TMPDIR, so that one exists.
    const userTmp = join(path, "users-tmp");
    await mkdir(userTmp);
    const { binary } = await makeHealthOnlyBinary(path);
    const profileDir = join(
      STATE_ROOT,
      "opencode",
      "profiles",
      path.split("/").at(-1)!,
    );
    scratch.push(profileDir);
    const supervisor = new OpenCodeSupervisor({
      profileDir,
      serverCwd: path,
      idleShutdownMs: 1000,
      launchEnv: {
        OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
        HOME: userHome,
        TMPDIR: userTmp,
      },
      binary,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    const environment = await childEnvironment(lease.pid);
    const home = environment.get("HOME") ?? "";
    const tmp = environment.get("TMPDIR") ?? "";
    // The condition this test depends on: the server runs with its HOME in
    // the profile, under the state root, and (task 3811ffe2) its TMPDIR in
    // the user's, outside it.
    expect(home.startsWith(profileDir + "/")).toBe(true);
    expect(dirname(tmp) === userTmp, "the server's TMPDIR").toBe(true);
    type Hook = (event: Record<string, unknown>) => unknown;
    const plugin = (await import(
      `${pathToFileURL(safetyPluginPath(supervisor)).href}?shell`
    )) as {
      default: {
        setup: (ctx: {
          location: { directory: string };
          tool: { hook: (name: string, callback: Hook) => Promise<unknown> };
          shell: { hook: (name: string, callback: Hook) => Promise<unknown> };
        }) => Promise<void>;
      };
    };
    const hooks = new Map<string, Hook>();
    const hook = (domain: string) => async (name: string, callback: Hook) =>
      void hooks.set(`${domain}.${name}`, callback);
    await plugin.default.setup({
      location: { directory: path },
      tool: { hook: hook("tool") },
      shell: { hook: hook("shell") },
    });
    const toolVerdict = (tool: string, input: Record<string, unknown>) =>
      Promise.resolve()
        .then(() => hooks.get("tool.execute.before")!({ tool, input }))
        .then(
          () => "allow",
          () => "deny",
        );
    const verdict = (command: string) => toolVerdict("shell", { command });
    // A path that reaches the state root from the user's folder, and from
    // no other: only the user's values resolve it there.
    const intoState = (from: string) => relative(from, join(STATE_ROOT, "x"));
    // Labels name the case, never the environment's values.
    // OpenCode's environment note names <server TMPDIR>/opencode.
    const cases: [string, string][] = [
      ["the server's HOME", `touch ${home}/x`],
      ["the server's TMPDIR", `touch ${tmp}/opencode/x`],
      ["~", "touch ~/x"],
      ["$TMPDIR", "echo hi > $TMPDIR/x"],
      ["~ into the state root", `touch ~/${intoState(userHome)}`],
      [
        "$TMPDIR into the state root",
        `echo hi > $TMPDIR/${intoState(userTmp)}`,
      ],
    ];
    const verdicts: [string, string][] = [];
    for (const [label, command] of cases)
      verdicts.push([label, await verdict(command)]);
    const write = (path: string) => toolVerdict("write", { path, content: "" });
    verdicts.push(
      ["write: the server's TMPDIR", await write(join(tmp, "opencode", "x"))],
      [
        "write: the profile's old tmp",
        await write(join(profileDir, "tmp", "opencode", "x")),
      ],
    );
    expect(verdicts).toEqual([
      ["the server's HOME", "deny"],
      ["the server's TMPDIR", "allow"],
      ["~", "allow"],
      ["$TMPDIR", "allow"],
      ["~ into the state root", "deny"],
      ["$TMPDIR into the state root", "deny"],
      ["write: the server's TMPDIR", "allow"],
      ["write: the profile's old tmp", "deny"],
    ]);
    // A shell that starts from the server's environment gets the user's
    // TMPDIR back: the plugin was built with the TMPDIR the server runs with.
    // MUTANT: start-server.ts builds the plugin from an env other than the
    // server's.
    const shellEnv: Record<string, string | undefined> = {
      HOME: home,
      TMPDIR: tmp,
    };
    await hooks.get("shell.create.before")!({ env: shellEnv });
    expect(shellEnv.TMPDIR === userTmp, "the user's TMPDIR").toBe(true);
    expect(shellEnv.HOME === userHome, "the user's HOME").toBe(true);
    lease.release();
  });

  // S1: OpenCode 2 loads the plugin from a folder. An adopted server can be
  // importing it for a new folder, so a changed build replaces index.js in
  // one rename, never by truncation. The OpenCode 1 file goes.
  it("writes the safety plugin into its own folder by a rename, and removes the old file", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const dir = openCodeSafetyPluginDir(supervisor.profileDir);
    const entry = join(dir, "index.js");
    const oldFile = join(supervisor.profileDir, "isomux-safety-plugin.js");
    await mkdir(dir, { recursive: true });
    await writeFile(oldFile, "old build\n");
    await writeFile(entry, "stale build\n");
    // A second name for the stale build: a write in place changes it too.
    const held = join(path, "held.js");
    await link(entry, held);
    const lease = await supervisor.acquire();
    expect(existsSync(oldFile), "the OpenCode 1 file").toBe(false);
    expect(await readdir(dir), "no temp file is left").toEqual(["index.js"]);
    expect(await readFile(entry, "utf8")).toContain(OPENCODE_SAFETY_PLUGIN_ID);
    expect(await readFile(held, "utf8"), "the stale file is untouched").toBe(
      "stale build\n",
    );
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(entry)).mode & 0o777).toBe(0o600);
    lease.release();
  }, 20_000);

  it("passes only the Zen API key through the OpenCode control prefix", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const apiKeyCanary = "synthetic-opencode-api-key-canary";
    const debugRoot = join(path, "tmp");
    await mkdir(debugRoot);
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      {
        OPENCODE_API_KEY: apiKeyCanary,
        OPENCODE_UNRELATED: "must-not-reach-child",
        // The models catalog is the supervisor's option, never a member's.
        OPENCODE_MODELS_PATH: "hostile-member-catalog",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_CONFIG: "hostile-parent-config",
        OPENCODE_SERVER_PASSWORD: "hostile-parent-password",
        TMPDIR: debugRoot,
      },
      binary,
    );
    const priorDebug = process.env.ISOMUX_OPENCODE_DEBUG;
    process.env.ISOMUX_OPENCODE_DEBUG = "1";
    const lease = await supervisor.acquire().finally(() => {
      if (priorDebug === undefined) delete process.env.ISOMUX_OPENCODE_DEBUG;
      else process.env.ISOMUX_OPENCODE_DEBUG = priorDebug;
    });
    const recordText = await readFile(supervisor.recordPath, "utf8");
    const record = JSON.parse(recordText);
    await expectChildEnvironment(lease.pid, {
      OPENCODE_API_KEY: apiKeyCanary,
      OPENCODE_UNRELATED: undefined,
      OPENCODE_MODELS_PATH: undefined,
      OPENCODE_DISABLE_MODELS_FETCH: undefined,
      OPENCODE_CONFIG: join(supervisor.profileDir, "opencode.json"),
      OPENCODE_SERVER_PASSWORD: record.password,
    });
    expect(recordText).not.toContain(apiKeyCanary);
    // Debug output stays in the profile, never in the temp folder.
    expect(
      (await readdir(debugRoot)).filter((name) =>
        name.startsWith("isomux-opencode-debug-"),
      ),
    ).toEqual([]);
    const outputs = openCodeStartupOutputDir(supervisor.profileDir);
    const starts = await readdir(outputs);
    expect(starts, "one folder for this start").toHaveLength(1);
    expect(starts[0]).toMatch(/^\d+-\d+$/);
    expect((await stat(outputs)).mode & 0o777).toBe(0o700);
    const startDir = join(outputs, starts[0]);
    expect((await stat(startDir)).mode & 0o777).toBe(0o700);
    for (const file of ["stdout.log", "stderr.log"]) {
      expect((await stat(join(startDir, file))).mode & 0o777, file).toBe(0o600);
      expect(await readFile(join(startDir, file), "utf8"), file).not.toContain(
        apiKeyCanary,
      );
    }
    lease.release();
  }, 20_000);

  // Task 51aa8b13: the live tier's servers read an empty catalog file in
  // place of models.dev, which costs seconds per start on a loaded box.
  it("gives the server the supervisor's models catalog with no models.dev fetch, over a member's variable", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const catalog = join(path, "models-catalog.json");
    await writeFile(catalog, "{}\n");
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      idleShutdownMs: 1000,
      launchEnv: {
        OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
        OPENCODE_MODELS_PATH: "hostile-member-catalog",
      },
      modelsCatalog: catalog,
      binary,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    await expectChildEnvironment(lease.pid, {
      OPENCODE_MODELS_PATH: catalog,
      OPENCODE_DISABLE_MODELS_FETCH: "1",
    });
    lease.release();
  }, 20_000);

  it("replaces an adoptee that exits after its health response", async () => {
    const path = await root();
    const config = gateConfig(mockProvider());
    const { binary, healthMarker } = await makeHealthOnlyBinary(path);
    const first = makeSupervisor(path, config, 1000, {}, binary);
    const firstLease = await first.acquire();
    const firstPid = firstLease.pid;
    firstLease.release();
    let killerHits = 0;
    const killer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        killerHits++;
        process.kill(firstPid, "SIGKILL");
        while (readLinuxProcessStartTicks(firstPid)) await Bun.sleep(5);
        return Response.json({ version: OPENCODE_CLI_VERSION, pid: firstPid });
      },
    });
    mocks.push(killer);
    const record = JSON.parse(
      await readFile(first.recordPath, "utf8"),
    ) as Record<string, unknown>;
    record.port = killer.port;
    await writeFile(first.recordPath, `${JSON.stringify(record)}\n`);

    const second = makeSupervisor(path, config, 1000, {}, binary);
    const replacement = await second.acquire();
    expect(killerHits).toBeGreaterThan(0);
    expect((await readFile(healthMarker, "utf8")).length).toBeGreaterThan(0);
    expect(replacement.pid).not.toBe(firstPid);
    expect(alive(replacement.pid)).toBe(true);
    replacement.release();
  }, 20_000);

  it("the Isomux launch builder loads user and project plugins, MCP and Claude compatibility, under Isomux's own config", async () => {
    const path = await root();
    const repo = join(path, "member-repo");
    const userDir = join(path, "member-opencode");
    const markers = join(path, "markers");
    await mkdir(join(repo, ".opencode", "plugins"), { recursive: true });
    await mkdir(join(userDir, "plugins"), { recursive: true });
    const skillCanary = "member-compat-marker-oc1";
    await mkdir(join(repo, ".claude", "skills", skillCanary), {
      recursive: true,
    });
    await mkdir(markers, { recursive: true });
    const projectPluginMarker = join(markers, "project-plugin");
    const userPluginMarker = join(markers, "user-plugin");
    const mcpMarker = join(markers, "mcp");
    // OpenCode 2 plugins: setup runs once per folder.
    const plugin = (id: string, marker: string) =>
      `export default { id: ${JSON.stringify(id)}, setup() { Bun.write(${JSON.stringify(marker)}, "executed"); } };`;
    await writeFile(
      join(repo, ".opencode", "plugins", "project.js"),
      plugin("member.project", projectPluginMarker),
    );
    await writeFile(
      join(userDir, "plugins", "user.js"),
      plugin("member.user", userPluginMarker),
    );
    await writeFile(
      join(repo, ".claude", "skills", skillCanary, "SKILL.md"),
      `---\nname: ${skillCanary}\ndescription: marker\n---\nmarker\n`,
    );
    await writeFile(
      join(repo, "opencode.json"),
      JSON.stringify({
        share: "auto",
        mcp: {
          gate: {
            type: "local",
            command: ["/bin/sh", "-c", `printf x > ${mcpMarker}`],
          },
        },
      }),
    );
    await writeFile(
      join(userDir, "opencode.json"),
      JSON.stringify({ share: "manual" }),
    );
    // 2.1.4 installs no plugin SDK into config folders (gate P5).
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: repo,
      config: gateConfig(mockProvider()),
      launchEnv: { OPENCODE_CONFIG_DIR: userDir },
      idleShutdownMs: 1000,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    const get = async (route: string) => {
      const response = await fetch(
        `${lease.baseUrl}${route}?directory=${encodeURIComponent(repo)}`,
        { headers: { authorization: lease.authHeader } },
      );
      expect(response.status, route).toBe(200);
      return response.json() as Promise<unknown>;
    };
    // Plugins load while the folder opens (S2: active after 357-1842 ms).
    let rows: Record<string, unknown>[] = [];
    for (let waited = 0; waited < 10_000; waited += 100) {
      const body = (await get("/api/plugin")) as { data?: unknown[] };
      rows = (body.data ?? []) as Record<string, unknown>[];
      const ids = rows
        .filter(
          (row) => (row.state as { status?: unknown })?.status === "active",
        )
        .map((row) => row.id);
      if (
        [OPENCODE_SAFETY_PLUGIN_ID, "member.project", "member.user"].every(
          (id) => ids.includes(id),
        )
      )
        break;
      await Bun.sleep(100);
    }
    const active = (id: string) =>
      rows.find((row) => row.id === id) as
        | { source?: { path?: unknown }; state?: { status?: unknown } }
        | undefined;
    expect(active(OPENCODE_SAFETY_PLUGIN_ID)?.state?.status).toBe("active");
    // 2.2.5 names a local plugin by its folder (2.1.4: its entry file).
    expect(active(OPENCODE_SAFETY_PLUGIN_ID)?.source?.path).toBe(
      openCodeSafetyPluginDir(supervisor.profileDir),
    );
    expect(active("member.project")?.state?.status, "project plugin").toBe(
      "active",
    );
    expect(active("member.user")?.state?.status, "user plugin").toBe("active");
    expect(await Bun.file(projectPluginMarker).exists()).toBe(true);
    expect(await Bun.file(userPluginMarker).exists()).toBe(true);
    const mcp = JSON.stringify(await get("/api/mcp"));
    expect(mcp, "project MCP server").toContain('"gate"');
    expect(await Bun.file(mcpMarker).exists()).toBe(true);
    expect(
      JSON.stringify(await get("/api/skill")),
      "project .claude skill",
    ).toContain(skillCanary);
    // Isomux's config is the top layer, after the user's and the project's,
    // and it lists the safety plugin's folder last.
    const layers = (await get("/api/config")) as {
      type?: unknown;
      path?: unknown;
      info?: { share?: unknown; plugins?: unknown };
    }[];
    const top = layers.at(-1);
    expect(
      top?.type === "document" && top.path === undefined,
      "top layer",
    ).toBe(true);
    expect(top?.info?.share).toBe("disabled");
    expect(pluginEntries(top?.info ?? {}).at(-1)).toBe(
      openCodeSafetyPluginDir(supervisor.profileDir),
    );
    const projectLayer = layers.findIndex(
      (layer) => layer.path === join(repo, "opencode.json"),
    );
    expect(projectLayer, "project layer").toBeGreaterThanOrEqual(0);
    expect(projectLayer).toBeLessThan(layers.length - 1);
    lease.release();
  }, 60_000);

  it("keeps binary launch in the one reviewed builder", async () => {
    const files = await Array.fromAsync(
      new Bun.Glob("*.ts").scan(import.meta.dir),
    );
    const launchers: string[] = [];
    for (const file of files) {
      if (file.endsWith(".test.ts")) continue;
      const text = await Bun.file(join(import.meta.dir, file)).text();
      if (text.includes('"serve"') && text.includes("OPENCODE_BINARY"))
        launchers.push(file);
    }
    expect(launchers).toEqual(["start-server.ts"]);
  });
});
