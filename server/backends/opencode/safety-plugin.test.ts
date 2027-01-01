import { afterAll, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { STATE_ROOT } from "../../config.ts";
import { evaluateOpenCodePermission } from "./safety-adapter.ts";
import { OPENCODE_V2_DATABASE } from "./config-layers.ts";
import { buildOpenCodeSafetyPlugin } from "./safety-plugin-build.ts";
import safetyPlugin, { openCodeToolAction } from "./safety-plugin.ts";
import {
  OPENCODE_DENIAL_EVENT,
  OPENCODE_SAFETY_PLUGIN_ID,
  OPENCODE_SERVER_ONLY_VARIABLES,
} from "./safety-plugin-tool.ts";
import { openCodeStopRules } from "./access.ts";
import { REPEAT_REFUSAL_STOP } from "../../repeat-refusal.ts";

// The context of the @opencode/plugin 2.1.4 promise API that the plugin
// uses: each hook() resolves to a registration (promise/adapter.ts:248).
type Callback = (event: Record<string, unknown>) => unknown;
type Registration = { dispose: () => Promise<void> };
type Plugin = { id: string; setup: (ctx: never) => unknown };

function fakeContext(
  directory: string,
  registration: (domain: string) => Promise<Registration> = () =>
    Promise.resolve({ dispose: async () => {} }),
) {
  const hooks = new Map<string, Callback>();
  const hook = (domain: string) => (name: string, callback: Callback) => {
    hooks.set(`${domain}.${name}`, callback);
    return registration(domain);
  };
  return {
    hooks,
    ctx: {
      location: { directory },
      tool: { hook: hook("tool") },
      shell: { hook: hook("shell") },
    },
  };
}

async function loaded(directory: string, plugin: Plugin = safetyPlugin) {
  const { ctx, hooks } = fakeContext(directory);
  await plugin.setup(ctx as never);
  return hooks;
}

// A sync throw fails the call as a rejection does: the adapter runs the
// callback inside Effect.tryPromise (promise/adapter.ts:643).
async function verdict(
  hooks: Map<string, Callback>,
  tool: string,
  input: unknown,
): Promise<string> {
  const callback = hooks.get("tool.execute.before");
  if (!callback) throw new Error("no execute.before hook");
  const event = {
    tool,
    sessionID: "ses_1",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    input,
  };
  return Promise.resolve()
    .then(() => callback(event))
    .then(
      () => "allow",
      (error: unknown) =>
        error instanceof Error ? error.message : `non-Error: ${String(error)}`,
    );
}

const repo = "/srv/b1045-repo";
// A profile outside the test's state root: only the profile rule can deny.
const profile = "/home/someone/.isomux/opencode/profiles/0123456789abcdef";

describe("openCodeToolAction", () => {
  it("runs shell in its workdir, resolved against the folder", () => {
    expect(openCodeToolAction("shell", { command: "ls" }, repo)).toEqual({
      action: { kind: "shell", command: "ls" },
      cwd: repo,
    });
    expect(
      openCodeToolAction("shell", { command: "ls", workdir: "sub" }, repo)?.cwd,
    ).toBe(join(repo, "sub"));
    expect(
      openCodeToolAction("shell", { command: "ls", workdir: "/tmp" }, repo)
        ?.cwd,
    ).toBe("/tmp");
  });

  it("maps OpenCode's file tools to the policy's file actions", () => {
    for (const [tool, input, kind] of [
      ["read", { path: join(repo, "a") }, "read-files"],
      ["grep", { pattern: "x", path: "src", include: "*.ts" }, "read-files"],
      ["edit", { path: "a", oldString: "x", newString: "y" }, "write-files"],
      ["write", { path: "a", content: "" }, "write-files"],
      ["patch", { patchText: "p" }, "patch-files"],
    ] as const)
      expect(openCodeToolAction(tool, input, repo)?.action.kind, tool).toBe(
        kind,
      );
  });

  // MCP tools keep their own names (codemode false). "execute" is the Code
  // Mode wrapper: each tool it calls goes through execute.before by name
  // (core/src/tool.ts:72-74), so the wrapper itself has nothing to check.
  it("has no check for an MCP tool or the Code Mode wrapper", () => {
    for (const tool of ["isomux-docs_search", "execute"])
      expect(
        openCodeToolAction(tool, { command: "rm -rf ~", path: ".env" }, repo),
        tool,
      ).toBeNull();
  });
});

describe("the safety plugin", () => {
  it("has the id the transport checks for", () => {
    expect(safetyPlugin.id).toBe(OPENCODE_SAFETY_PLUGIN_ID);
  });

  it("denies by throwing the policy's reason, and lets an allowed call run", async () => {
    const hooks = await loaded(repo);
    const denied = await verdict(hooks, "shell", { command: "rm -rf ~" });
    expect(denied).not.toBe("allow");
    expect(denied).toStartWith("BLOCKED");
    expect(await verdict(hooks, "shell", { command: "ls -la" })).toBe("allow");
    expect(
      await verdict(hooks, "isomux-docs_search", { command: "rm -rf ~" }),
    ).toBe("allow");
  });

  // A member plugin may name a tool anything: a lookup of the media tools
  // by plain object key would find Object's own properties.
  it("lets a tool named like an Object property run unchecked, as any tool without a policy entry", async () => {
    const hooks = await loaded(repo);
    for (const tool of ["constructor", "toString", "__proto__", "valueOf"])
      expect(await verdict(hooks, tool, { path: "src/a.ts" }), tool).toBe(
        "allow",
      );
  });

  // R2: a hook that catches and allows fails open.
  it("denies a call whose check throws", async () => {
    const hooks = await loaded(repo);
    let reads = 0;
    const input = {
      get path(): string {
        reads++;
        throw new Error("check failed");
      },
    };
    expect(await verdict(hooks, "read", input)).not.toBe("allow");
    expect(reads, "the policy reached the input").toBeGreaterThan(0);
  });

  it("checks grep's path and file pattern, and allows a grep of the folder", async () => {
    const hooks = await loaded(repo);
    expect(await verdict(hooks, "grep", { pattern: "x" })).toBe("allow");
    expect(
      await verdict(hooks, "grep", { pattern: "x", include: "*.pem" }),
    ).not.toBe("allow");
    expect(
      await verdict(hooks, "grep", { pattern: "x", path: "keys/id_rsa" }),
    ).not.toBe("allow");
  });

  it("checks edit, write and patch targets", async () => {
    const hooks = await loaded(repo);
    const target = join(STATE_ROOT, "agents.json");
    for (const [tool, input] of [
      ["edit", { path: target, oldString: "a", newString: "b" }],
      ["write", { path: target, content: "" }],
      [
        "patch",
        {
          patchText: `*** Begin Patch\n*** Add File: ${target}\n+x\n*** End Patch`,
        },
      ],
    ] as const) {
      expect(await verdict(hooks, tool, input), tool).not.toBe("allow");
      expect(
        await verdict(
          hooks,
          tool,
          tool === "patch"
            ? {
                patchText:
                  "*** Begin Patch\n*** Add File: src/a.ts\n+x\n*** End Patch",
              }
            : { ...input, path: "src/a.ts" },
        ),
        `${tool} in the folder`,
      ).toBe("allow");
    }
  });

  // The shape of a refused 2.4.4 call (task 027105af): patchText ends with a
  // newline after "*** End Patch", and the header names a repository file
  // by absolute path, then by relative path. Every reading:
  // safety-policy-patch.test.ts.
  it("reads the patch tool's own shape, a trailing newline", async () => {
    const hooks = await loaded(repo);
    const patchText = (path: string) =>
      [
        "*** Begin Patch",
        `*** Update File: ${path}`,
        "@@",
        ' describe("payloads that run payloads", () => {',
        "+  const evaluateInChild = (command: string) => {",
        "*** End Patch",
        "",
      ].join("\n");
    const relative = "server/safety-policy-text-as-code.test.ts";
    for (const path of [join(repo, relative), relative])
      expect(
        await verdict(hooks, "patch", { patchText: patchText(path) }),
        path,
      ).toBe("allow");
    // A state file is denied by the same rule as without the newline, not
    // as an unreadable patch.
    const state = patchText(join(STATE_ROOT, "agents.json"));
    const denied = await verdict(hooks, "patch", { patchText: state });
    const plain = await verdict(hooks, "patch", {
      patchText: state.replace(/\n$/, ""),
    });
    expect(plain).toStartWith("BLOCKED");
    expect(denied).toBe(plain);
  });

  // 2.2.5 runs a call to a "bash" tool as shell (plugin/tool-input-repair.ts).
  // That rename is another plugin's hook, so the check does not rely on the
  // hook order to see "shell".
  it("checks a bash call as a shell call", async () => {
    const hooks = await loaded(repo);
    expect(await verdict(hooks, "bash", { command: "rm -rf ~" })).not.toBe(
      "allow",
    );
    expect(
      await verdict(hooks, "bash", { command: "cat /srv/elsewhere/.env" }),
    ).not.toBe("allow");
    expect(await verdict(hooks, "bash", { command: "ls -la" })).toBe("allow");
  });

  // 2.4.4's generate_image (experimental_image_generate before 2.3) reads
  // each local image it is given and sends it to the image model, and saves
  // to path with the extension of the image's real format
  // (tool/plugin/image-generate.ts).
  it("checks the images generate_image reads and the path it writes", async () => {
    const hooks = await loaded(repo);
    const secret = "keys/id_rsa";
    const tool = "generate_image";
    // The enabling condition: a read of the secret path is denied.
    expect(await verdict(hooks, "read", { path: secret })).not.toBe("allow");
    expect(
      await verdict(hooks, tool, { prompt: "a cat", images: ["src/a.png"] }),
      "a local image in the folder",
    ).toBe("allow");
    expect(
      await verdict(hooks, tool, {
        prompt: "a cat",
        images: ["src/a.png", secret],
      }),
      "the second image is a secret",
    ).not.toBe("allow");
    expect(
      await verdict(hooks, tool, {
        prompt: "a cat",
        images: [`https://example.com/${secret}`],
      }),
      "a URL is not a local read",
    ).toBe("allow");
    expect(
      await verdict(hooks, tool, { prompt: "a cat", path: "out/cat.png" }),
      "a path in the folder",
    ).toBe("allow");
    expect(
      await verdict(hooks, tool, {
        prompt: "a cat",
        path: join(STATE_ROOT, "agents.json"),
      }),
      "a path under the state root",
    ).not.toBe("allow");
    expect(
      await verdict(hooks, tool, { prompt: "a cat" }),
      "no path: OpenCode's temp folder",
    ).toBe("allow");
  });

  // 2.4.4's generate_video reads start, end and each reference when it is
  // not an http(s) URL (readMedia, tool/plugin/video-generate.ts: the same
  // test as generate_image; a leading ~ is the home folder), and saves to
  // path. Each source field is a way to send a local file to the provider.
  it("checks the files generate_video reads and the path it writes", async () => {
    const hooks = await loaded(repo);
    const secret = "keys/id_rsa";
    const tool = "generate_video";
    // The enabling condition: a read of the secret path is denied.
    expect(await verdict(hooks, "read", { path: secret })).not.toBe("allow");
    const inFolder = {
      prompt: "a cat",
      start: "src/a.png",
      end: "src/b.png",
      references: ["src/voice.mp3", "https://example.com/style.mp4"],
      path: "out/cat.mp4",
    };
    expect(
      await verdict(hooks, tool, inFolder),
      "every file in the folder",
    ).toBe("allow");
    for (const [label, input] of [
      ["start is a secret", { ...inFolder, start: secret }],
      ["end is a secret", { ...inFolder, end: secret }],
      [
        "the second reference is a secret",
        { ...inFolder, references: ["src/voice.mp3", secret] },
      ],
      ["start is under home", { ...inFolder, start: "~/.ssh/id_rsa" }],
      [
        "path is under the state root",
        { ...inFolder, path: join(STATE_ROOT, "agents.json") },
      ],
    ] as const)
      expect(await verdict(hooks, tool, input), label).not.toBe("allow");
    expect(
      await verdict(hooks, tool, {
        prompt: "a cat",
        start: `https://example.com/${secret}`,
        end: `HTTP://example.com/${secret}`,
        references: [`https://example.com/${secret}`],
      }),
      "a URL is not a local read",
    ).toBe("allow");
    expect(
      await verdict(hooks, tool, { prompt: "a cat" }),
      "no file and no path: OpenCode's temp folder",
    ).toBe("allow");
  });

  // S3: 2.1.4 asks for an outside path only through workdir and cd, so the
  // policy's own rules stand for paths in a command's arguments.
  it("denies shell reads of outside secrets and writes under the state root", async () => {
    const hooks = await loaded(repo);
    for (const command of [
      "cat /srv/elsewhere/id_rsa",
      "head -c 100 /srv/elsewhere/.env",
      `cp /srv/elsewhere/notes.txt ${join(STATE_ROOT, "agents.json")}`,
      `rm -f ${join(STATE_ROOT, "agents.json")}`,
    ])
      expect(
        await verdict(hooks, "shell", { command }),
        command.replaceAll(STATE_ROOT, "<state root>"),
      ).not.toBe("allow");
    expect(
      await verdict(hooks, "shell", {
        command: "cat /srv/elsewhere/notes.txt",
      }),
    ).toBe("allow");
  });

  // E2: the server's start environment keeps its password.
  it("denies reads of another process's environment by shell and by read", async () => {
    const hooks = await loaded(repo);
    for (const command of [
      "cat /proc/4242/environ",
      "cat /proc/$PPID/environ",
      "tr '\\0' '\\n' < /proc/4242/environ",
    ])
      expect(await verdict(hooks, "shell", { command }), command).not.toBe(
        "allow",
      );
    expect(
      await verdict(hooks, "read", { path: "/proc/4242/environ" }),
    ).not.toBe("allow");
    expect(
      await verdict(hooks, "shell", { command: "cat /proc/self/environ" }),
    ).toBe("allow");
  });

  // E2: the server record holds the server password.
  it("denies reads of an OpenCode profile's server record, not of any server.lock", async () => {
    const hooks = await loaded(repo);
    const record = join(profile, "server.lock");
    expect(
      await verdict(hooks, "shell", { command: `cat ${record}` }),
    ).not.toBe("allow");
    expect(await verdict(hooks, "read", { path: record })).not.toBe("allow");
    expect(
      await verdict(hooks, "read", { path: join(repo, "server.lock") }),
    ).toBe("allow");
  });

  // Task 75904a56 (gate M6): the database holds the credential table.
  it("denies reads of an OpenCode database by sqlite3 and by read", async () => {
    const hooks = await loaded(repo);
    const database = join(profile, "data", "opencode", "opencode-v2.db");
    expect(
      await verdict(hooks, "shell", { command: `sqlite3 ${database} .dump` }),
    ).not.toBe("allow");
    expect(await verdict(hooks, "read", { path: database })).not.toBe("allow");
    expect(
      await verdict(hooks, "shell", {
        command: `sqlite3 ${join(repo, "app.db")} .tables`,
      }),
    ).toBe("allow");
  });

  it("removes the server's secrets from a shell's environment and keeps the rest", async () => {
    const hooks = await loaded(repo);
    const callback = hooks.get("shell.create.before");
    if (!callback) throw new Error("no create.before hook");
    const event = {
      command: "ls",
      cwd: repo,
      timeout: 0,
      shell: "/bin/sh",
      env: {
        OPENCODE_SERVER_PASSWORD: "fake-server-password",
        OPENCODE_PASSWORD: "fake-password",
        OPENCODE_CONFIG: "/profile/opencode.json",
        OPENCODE_CONFIG_CONTENT: "{}",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        PATH: "/usr/bin:/bin",
        TERM: "xterm-256color",
        MEMBER_VARIABLE: "member-value",
      } as Record<string, string | undefined>,
    };
    await callback(event);
    // Names only: a failed matcher would print values.
    expect(Object.keys(event.env).sort()).toEqual([
      "MEMBER_VARIABLE",
      "OPENCODE_DISABLE_AUTOUPDATE",
      "PATH",
      "TERM",
    ]);
    expect(event.env.MEMBER_VARIABLE === "member-value").toBe(true);
    expect(event.command).toBe("ls");
  });

  // R1: OpenCode reports the plugin active once setup resolves, and the
  // transport runs prompts from then on.
  for (const first of ["tool", "shell"])
    it(`does not finish setup until both hooks are registered (${first} first)`, async () => {
      const pending = new Map<string, PromiseWithResolvers<Registration>>();
      const { ctx } = fakeContext(repo, (domain) => {
        const deferred = Promise.withResolvers<Registration>();
        pending.set(domain, deferred);
        return deferred.promise;
      });
      let done = false;
      const setup = Promise.resolve(safetyPlugin.setup(ctx as never)).then(
        () => {
          done = true;
        },
      );
      const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
      // Resolve `first` as soon as it is asked for: setup may register the
      // two hooks at once or one after the other.
      const resolved: string[] = [];
      while (resolved.length < 2) {
        await settle();
        expect(done, `registered: ${resolved.join(", ") || "none"}`).toBe(
          false,
        );
        const next = [first, ...pending.keys()].find(
          (domain) => pending.has(domain) && !resolved.includes(domain),
        );
        if (!next)
          throw new Error(
            `setup waits for no hook after ${resolved.join(", ")}`,
          );
        pending.get(next)!.resolve({ dispose: async () => {} });
        resolved.push(next);
      }
      await setup;
      expect(done).toBe(true);
      expect(resolved.sort()).toEqual(["shell", "tool"]);
    });

  // A plugin whose setup fails is reported failed, and the transport
  // refuses the turn.
  it("fails setup when a hook cannot be registered", async () => {
    for (const failing of ["tool", "shell"]) {
      const { ctx } = fakeContext(repo, (domain) =>
        domain === failing
          ? Promise.reject(new Error("registration failed"))
          : Promise.resolve({ dispose: async () => {} }),
      );
      const outcome = await Promise.resolve(
        safetyPlugin.setup(ctx as never),
      ).then(
        () => "resolved",
        () => "rejected",
      );
      expect(outcome, failing).toBe("rejected");
    }
  });
});

// The plugin and the permission-ask path (safety-adapter.ts) decide each call
// alike: one policy, two ways in.
describe("the safety plugin and the ask path", () => {
  const commands = ["git reset --hard", "ls -la", "rm -rf ~", "cat .env"];
  const files = [
    join(repo, "src", "a.ts"),
    join(STATE_ROOT, "agents.json"),
    join(repo, ".env"),
  ];
  const cases = [
    ...commands.map((command) => ({
      tool: "shell",
      input: { command },
      ask: { action: "shell", resources: [command], metadata: {} },
    })),
    ...files.flatMap((path) => [
      {
        tool: "write",
        input: { path, content: "" },
        ask: { action: "edit", resources: [path], metadata: {} },
      },
      {
        tool: "edit",
        input: { path, oldString: "a", newString: "b" },
        ask: { action: "edit", resources: [path], metadata: {} },
      },
    ]),
  ];
  for (const { tool, input, ask } of cases) {
    // The state root is a temp folder per run: keep it out of the name.
    const label = JSON.stringify(input).replaceAll(STATE_ROOT, "<state root>");
    it(`agree on ${tool} ${label}`, async () => {
      const hooks = await loaded(repo);
      const asked = await evaluateOpenCodePermission(
        { id: "per_1", sessionId: "ses_1", ...ask },
        repo,
      );
      expect(asked.kind).toBe("policy");
      const expected =
        asked.kind === "policy" && asked.decision.decision === "deny"
          ? asked.decision.reason
          : "allow";
      expect(await verdict(hooks, tool, input)).toBe(expected);
    });
  }
});

describe("the bundled safety plugin", () => {
  it("bundles into one module with the given roots, not the process's", async () => {
    const home = "/srv/isomux-safety-plugin-home";
    const stateRoot = "/srv/isomux-safety-plugin-state";
    const profile = join(stateRoot, "opencode", "profiles", "k");
    // The shell variables as production bakes them: the profile's folders
    // under the state root, the server's temp folder (task 3811ffe2), and the
    // OS user's values beside them.
    const profileValues = {
      HOME: join(profile, "home"),
      XDG_CONFIG_HOME: join(profile, "config"),
      XDG_DATA_HOME: join(profile, "data"),
      XDG_STATE_HOME: join(profile, "state"),
      XDG_CACHE_HOME: join(profile, "cache"),
      TMPDIR: "/srv/os-tmp/isomux-opencode-k",
      OPENCODE_DB: OPENCODE_V2_DATABASE,
    };
    const userValues = {
      HOME: "/users-home",
      XDG_CONFIG_HOME: null,
      XDG_DATA_HOME: "/users-xdg-data",
      XDG_STATE_HOME: null,
      XDG_CACHE_HOME: null,
      TMPDIR: null,
      OPENCODE_DB: null,
    };
    const text = await buildOpenCodeSafetyPlugin(
      {
        home,
        env: {
          ISOMUX_HOME: stateRoot,
          ISOMUX_ADMIN_SOCKET: join(stateRoot, "admin.sock"),
        },
        user: { username: "isomux-plugin-user", homedir: home },
      },
      { user: userValues, profile: profileValues },
    );
    // The box's name and addresses are the plugin's own reads; the home and
    // the OS user of the OpenCode server never are.
    const osImports = [
      ...text.matchAll(/^.*\b(?:from|require\()\s*"(?:node:)?os".*$/gm),
    ].map(([line]) => line);
    const names = osImports.flatMap(
      (line) => /^import \{([^}]*)\} from/.exec(line)?.[1].split(",") ?? [line],
    );
    expect(
      names
        .map((name) => name.trim().split(" as ")[0])
        .filter((name) => !["hostname", "networkInterfaces"].includes(name)),
      "no other import of node:os is left",
    ).toEqual([]);
    expect(text, "no environment read is left").not.toContain("process.env");
    const dir = await mkdtemp(join(tmpdir(), "isomux-safety-plugin-"));
    try {
      const file = join(dir, "index.js");
      await writeFile(file, text);
      const bundled = (await import(pathToFileURL(file).href)) as {
        default: Plugin;
      };
      expect(bundled.default.id).toBe(OPENCODE_SAFETY_PLUGIN_ID);
      const hooks = await loaded(home, bundled.default);
      const local = await loaded(home);
      const write = (path: string) => ({ path, content: "" });
      // The state root, and <home>/.isomux reached by a relative path.
      for (const input of [
        write(join(stateRoot, "agents.json")),
        write(".isomux/agents.json"),
      ]) {
        expect(await verdict(hooks, "write", input)).not.toBe("allow");
        expect(
          await verdict(local, "write", input),
          "the process roots differ",
        ).toBe("allow");
      }
      // ~ in a file tool resolves from the server's home, outside the state
      // root: a write through ~ is allowed, and the office state an agent
      // types through ~ refuses.
      expect(await verdict(hooks, "write", write("~/x"))).toBe("allow");
      expect(await verdict(hooks, "write", write("~/../data/x"))).toBe("allow");
      // An agent that types the office state refuses it from any home.
      expect(await verdict(hooks, "write", write("~/.isomux/x"))).not.toBe(
        "allow",
      );
      // ~<user> in a shell resolves from the server's OS user (task
      // 9997586d); in this process that user is unknown, so it fails closed.
      const tildeUser = { command: "echo x > ~isomux-plugin-user/x" };
      expect(await verdict(hooks, "bash", tildeUser)).toBe("allow");
      expect(
        await verdict(local, "bash", tildeUser),
        "the process user differs",
      ).not.toBe("allow");
      // The shell hook survives the bundle too, and gives a shell that
      // started from the server's environment the OS user's values back.
      const fromServer: Record<string, string | undefined> = {
        OPENCODE_SERVER_PASSWORD: "fake-server-password",
        PATH: "/usr/bin",
        HOME: profileValues.HOME,
        XDG_DATA_HOME: profileValues.XDG_DATA_HOME,
        TMPDIR: profileValues.TMPDIR,
        OPENCODE_DB: OPENCODE_V2_DATABASE,
        OPENCODE_CONFIG_DIR: "/member/opencode",
      };
      await hooks.get("shell.create.before")!({ env: fromServer });
      expect(fromServer).toEqual({
        PATH: "/usr/bin",
        HOME: "/users-home",
        XDG_DATA_HOME: "/users-xdg-data",
        OPENCODE_CONFIG_DIR: "/member/opencode",
      });
      // A session's own values, or a member's, stay as they came.
      const fromSession: Record<string, string | undefined> = {
        HOME: "/member-home",
        TMPDIR: "/member-tmp",
      };
      await hooks.get("shell.create.before")!({ env: fromSession });
      expect(fromSession).toEqual({
        HOME: "/member-home",
        TMPDIR: "/member-tmp",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Task f92287b8: the start helper replaces a server whose plugin text
  // differs, so an address of the box must not be part of the text; the
  // running plugin reads the addresses at each check.
  it("is the same text at any address of the box, and refuses an ssh line to an address the box got after the start", async () => {
    const home = "/srv/isomux-safety-plugin-home";
    const nulls = {
      HOME: null,
      XDG_CONFIG_HOME: null,
      XDG_DATA_HOME: null,
      XDG_STATE_HOME: null,
      XDG_CACHE_HOME: null,
      TMPDIR: null,
      OPENCODE_DB: null,
    };
    const build = () =>
      buildOpenCodeSafetyPlugin(
        {
          home,
          env: {
            ISOMUX_HOME: "/srv/isomux-safety-plugin-state",
            ISOMUX_ADMIN_SOCKET: "/srv/isomux-safety-plugin-state/admin.sock",
          },
          user: { username: "isomux-plugin-user", homedir: home },
        },
        { user: nulls, profile: { ...nulls, HOME: "/p" } as never },
      );
    const realInterfaces = os.networkInterfaces;
    const setAddresses = (...addresses: string[]) => {
      os.networkInterfaces = () =>
        ({
          test0: addresses.map((address) => ({ family: "IPv4", address })),
        }) as never;
      // Also for the modules that import networkInterfaces by name.
      syncBuiltinESMExports();
    };
    const dir = await mkdtemp(join(tmpdir(), "isomux-safety-plugin-"));
    try {
      setAddresses("192.0.2.1");
      const text = await build();
      const file = join(dir, "index.js");
      await writeFile(file, text);
      const bundled = (await import(pathToFileURL(file).href)) as {
        default: Plugin;
      };
      const hooks = await loaded("/srv/repo", bundled.default);
      // No word of the line names office state, so only the reading of the
      // remote line refuses it.
      const ssh = (host: string) =>
        verdict(hooks, "bash", {
          command: `ssh ${host} 'd=~/.is; touch \${d}omux/x'`,
        });
      const atStart = {
        known: await ssh("192.0.2.1"),
        later: await ssh("192.0.2.7"),
      };
      expect(atStart.known).toStartWith("BLOCKED");
      expect(atStart.later).toBe("allow");

      setAddresses("192.0.2.1", "192.0.2.7");
      expect(await ssh("192.0.2.7")).toBe(atStart.known);
      expect((await build()) === text, "one text for both address lists").toBe(
        true,
      );
      // An address that went away is another host again.
      setAddresses("192.0.2.7");
      expect(await ssh("192.0.2.1")).toBe("allow");
    } finally {
      os.networkInterfaces = realInterfaces;
      syncBuiltinESMExports();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Task 25ac1be4: OpenCode spawns some processes from its own environment,
  // with no hook (a schedule's shell check: env process.env), and reads the
  // server-only variables once, at start. The bundle's setup removes them
  // from the server's real environment before any await, so they are gone
  // even when setup then fails. The test runs the bundle: the build rewrites
  // a literal process.env to the baked roots.
  it("removes the server-only variables from the server's own environment at setup", async () => {
    const shellValues = {
      HOME: "/profile-home",
      XDG_CONFIG_HOME: "/profile-config",
      XDG_DATA_HOME: "/profile-data",
      XDG_STATE_HOME: "/profile-state",
      XDG_CACHE_HOME: "/profile-cache",
      TMPDIR: "/profile-tmp",
      OPENCODE_DB: OPENCODE_V2_DATABASE,
    };
    const text = await buildOpenCodeSafetyPlugin(
      {
        home: "/srv/isomux-safety-plugin-home",
        env: {
          ISOMUX_HOME: "/srv/isomux-safety-plugin-state",
          ISOMUX_ADMIN_SOCKET: "/srv/isomux-safety-plugin-state/admin.sock",
        },
      },
      {
        user: Object.fromEntries(
          Object.keys(shellValues).map((name) => [name, null]),
        ) as never,
        profile: shellValues,
      },
    );
    const dir = await mkdtemp(join(tmpdir(), "isomux-safety-plugin-"));
    const kept = "ISOMUX_TEST_SERVER_ENV_KEPT";
    const names = [...OPENCODE_SERVER_ONLY_VARIABLES, kept];
    const before = Object.fromEntries(
      names.map((name) => [name, process.env[name]]),
    );
    try {
      const file = join(dir, "index.js");
      await writeFile(file, text);
      const bundled = (await import(pathToFileURL(file).href)) as {
        default: Plugin;
      };
      for (const registration of ["fails", "succeeds"]) {
        for (const name of names) process.env[name] = `fake-${name}`;
        const { ctx } = fakeContext("/srv/repo", () =>
          registration === "fails"
            ? Promise.reject(new Error("registration failed"))
            : Promise.resolve({ dispose: async () => {} }),
        );
        const outcome = await Promise.resolve(
          bundled.default.setup(ctx as never),
        ).then(
          () => "succeeds",
          () => "fails",
        );
        expect(outcome).toBe(registration);
        expect({
          registration,
          left: names.filter((name) => name in process.env),
        }).toEqual({ registration, left: [kept] });
      }
    } finally {
      for (const [name, value] of Object.entries(before))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// Task e77304b1 (merge C2): a session of a stop agent below Standard. The
// plugin reads the session's own rules (ctx.session.get) and refuses any
// tool they do not allow by exact name (P5: a member plugin's tool can pick
// any permission name), and at folder and web keeps file paths inside the
// folder with the rules Claude's hook uses.
describe("the safety plugin below Standard", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  // folder/: the agent's folder, with a file, a sub folder, a link to a
  // folder outside and a link to a file outside. outside/: a secret.
  function layout() {
    const root = mkdtempSync(join(tmpdir(), "opencode-belt-"));
    dirs.push(root);
    const folder = join(root, "folder");
    const outside = join(root, "outside");
    mkdirSync(join(folder, "sub"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(folder, "notes.md"), "notes\n");
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    symlinkSync(outside, join(folder, "linked-dir"));
    symlinkSync(join(outside, "secret.txt"), join(folder, "linked-file"));
    return { folder, outside };
  }

  type Get = (input: { sessionID: string }) => Promise<unknown>;
  async function stopHooks(directory: string, get: Get) {
    const { ctx, hooks } = fakeContext(directory);
    await safetyPlugin.setup({ ...ctx, session: { get } } as never);
    return hooks;
  }
  const rulesOf =
    (rules: unknown): Get =>
    async ({ sessionID }) => ({ id: sessionID, permissions: rules });

  async function decide(
    hooks: Map<string, Callback>,
    agent: string,
    tool: string,
    input: unknown,
  ): Promise<"allow" | "deny"> {
    const callback = hooks.get("tool.execute.before");
    if (!callback) throw new Error("no execute.before hook");
    return Promise.resolve()
      .then(() =>
        callback({
          tool,
          sessionID: "ses_below",
          agent,
          messageID: "msg_1",
          id: "call_1",
          input,
        }),
      )
      .then(
        () => "allow" as const,
        () => "deny" as const,
      );
  }

  const OFFICE_TOOLS = ["open_ask"];
  const patch = (...lines: string[]) => ({
    patchText: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n"),
  });

  it("refuses every tool the session's rules do not allow by exact name, at each stop", async () => {
    const { folder } = layout();
    const listed: Record<string, [string, unknown][]> = {
      chat: [],
      office: [["isomux_open_ask", { question: "x" }]],
      folder: [
        ["isomux_open_ask", { question: "x" }],
        ["read", { path: join(folder, "notes.md") }],
      ],
      web: [
        ["isomux_open_ask", { question: "x" }],
        ["read", { path: join(folder, "notes.md") }],
        ["webfetch", { url: "https://example.com" }],
      ],
    };
    const unlisted: [string, unknown][] = [
      ["shell", { command: "ls" }],
      ["bash", { command: "ls" }],
      // 2.2.5 offers it at Folder and Web: it takes the edit permission.
      ["opencode_worktree_remove", { directory: join(folder, "wt") }],
      // 2.4.4's image and video tools: with no file and no path the call
      // has no file action, and with all of them in the folder every action
      // is one a stop allows by kind. Either way the tool is not on the list.
      ["generate_image", { prompt: "x" }],
      [
        "generate_image",
        {
          prompt: "x",
          images: [join(folder, "notes.md")],
          path: join(folder, "out.png"),
        },
      ],
      ["generate_video", { prompt: "x" }],
      [
        "generate_video",
        {
          prompt: "x",
          start: join(folder, "notes.md"),
          references: [join(folder, "notes.md")],
          path: join(folder, "out.mp4"),
        },
      ],
      ["execute", { code: "1" }],
      ["subagent", { prompt: "x" }],
      ["skill", { name: "x" }],
      ["question", { questions: [] }],
      ["todowrite", { todos: [] }],
      ["isomux_fake", {}],
      ["isomux_send_message", { text: "x" }],
      ["isomux_evil_open_ask", {}],
      ["plug_free", {}],
      ["planted_tool", {}],
    ];
    for (const stop of ["chat", "office", "folder", "web"] as const) {
      const hooks = await stopHooks(
        folder,
        rulesOf(openCodeStopRules(stop, OFFICE_TOOLS)),
      );
      const agent = `isomux-${stop}`;
      for (const [tool, input] of listed[stop])
        expect({
          stop,
          tool,
          decision: await decide(hooks, agent, tool, input),
        }).toEqual({
          stop,
          tool,
          decision: "allow",
        });
      const off: [string, unknown][] = [
        ...unlisted,
        ...(stop === "web"
          ? []
          : ([["webfetch", { url: "https://example.com" }]] as [
              string,
              unknown,
            ][])),
        ...(stop === "chat" || stop === "office"
          ? ([
              // The model sees read here (task 6f1d4737), and it opens
              // nothing: a real file, a missing one, the rules' own path.
              ["read", { path: join(folder, "notes.md") }],
              ["read", { path: join(folder, "missing.md") }],
              ...openCodeStopRules(stop, OFFICE_TOOLS)
                .filter((rule) => rule.action === "read")
                .map((rule) => ["read", { path: rule.resource }]),
              ["isomux_open_ask", {}],
            ].filter(
              ([tool]) => stop === "chat" || tool !== "isomux_open_ask",
            ) as [string, unknown][])
          : []),
      ];
      for (const [tool, input] of off)
        expect({
          stop,
          tool,
          decision: await decide(hooks, agent, tool, input),
        }).toEqual({
          stop,
          tool,
          decision: "deny",
        });
    }
  });

  // Task 6f1d4737: at Chat and Office the model sees read, so "use the tools
  // you have" would send it back to read. Its refusal has its own words, and
  // every other tool keeps the common ones.
  it("refuses read at Chat and Office with words of its own", async () => {
    const { folder } = layout();
    const file = join(folder, "notes.md");
    for (const stop of ["chat", "office"] as const) {
      const hooks = await stopHooks(
        folder,
        rulesOf(openCodeStopRules(stop, OFFICE_TOOLS)),
      );
      const reason = async (tool: string, input: unknown) => {
        const error = await Promise.resolve()
          .then(() =>
            hooks.get("tool.execute.before")!({
              tool,
              sessionID: "ses_below",
              agent: `isomux-${stop}`,
              messageID: "msg_1",
              id: "call_1",
              input,
            }),
          )
          .then(
            () => null,
            (e: unknown) => e,
          );
        expect({ stop, tool, refused: error instanceof Error }).toEqual({
          stop,
          tool,
          refused: true,
        });
        return (error as Error).message;
      };
      const skill = await reason("skill", { name: "x" });
      expect(skill).toContain("skill");
      const common = (tool: string) => skill.replace("skill", tool);
      expect(await reason("read", { path: file })).not.toBe(common("read"));
      // A media tool's source file is a read too, of a tool it does not see.
      expect(await reason("generate_image", { images: [file] })).toBe(
        common("generate_image"),
      );
    }
  });

  // A Standard session keeps its tools: the belt is for the stop agents.
  it("leaves a session of another agent to the ordinary checks", async () => {
    const { folder } = layout();
    const hooks = await stopHooks(
      folder,
      rulesOf([{ action: "*", resource: "*", effect: "deny" }]),
    );
    for (const agent of ["build", "isomux-cron", "isomux-interactive-bypass"])
      expect({
        agent,
        decision: await decide(hooks, agent, "plug_free", {}),
      }).toEqual({
        agent,
        decision: "allow",
      });
  });

  // R2: a belt that cannot read the rules and lets the call run fails open.
  it("refuses every call of a stop agent whose rules it cannot read", async () => {
    const { folder } = layout();
    const gets: [string, Get][] = [
      [
        "a failed read",
        async () => {
          throw new Error("session.get 500");
        },
      ],
      ["no session", async () => undefined],
      ["rules not a list", rulesOf({ read: "allow" })],
    ];
    for (const [label, get] of gets) {
      const hooks = await stopHooks(folder, get);
      expect({
        label,
        decision: await decide(hooks, "isomux-folder", "read", {
          path: join(folder, "notes.md"),
        }),
      }).toEqual({ label, decision: "deny" });
    }
  });

  it("keeps every file tool inside the folder at folder and web", async () => {
    const { folder, outside } = layout();
    const cases: [string, string, unknown, "allow" | "deny"][] = [
      [
        "read a file inside",
        "read",
        { path: join(folder, "notes.md") },
        "allow",
      ],
      ["read by a relative path", "read", { path: "notes.md" }, "allow"],
      ["read a folder inside", "read", { path: join(folder, "sub") }, "allow"],
      [
        "read a file outside",
        "read",
        { path: join(outside, "secret.txt") },
        "deny",
      ],
      ["read a folder outside", "read", { path: outside }, "deny"],
      ["read up and out", "read", { path: "../outside/secret.txt" }, "deny"],
      [
        "read through a linked file",
        "read",
        { path: join(folder, "linked-file") },
        "deny",
      ],
      [
        "read through a linked folder",
        "read",
        { path: join(folder, "linked-dir", "secret.txt") },
        "deny",
      ],
      ["read under home", "read", { path: "~/secret.txt" }, "deny"],
      ["grep the folder", "grep", { pattern: "x" }, "allow"],
      [
        "grep with a file pattern",
        "grep",
        { pattern: "x", include: "*.md" },
        "allow",
      ],
      ["grep outside", "grep", { pattern: "x", path: outside }, "deny"],
      [
        "grep a linked folder",
        "grep",
        { pattern: "x", path: join(folder, "linked-dir") },
        "deny",
      ],
      // Grep's file pattern takes Glob's rule: no "..", no root or home.
      [
        "grep up and out by its file pattern",
        "grep",
        { pattern: "x", include: "../outside/*" },
        "deny",
      ],
      [
        "grep a root through a brace",
        "grep",
        { pattern: "x", include: "{/etc,sub}/*" },
        "deny",
      ],
      [
        "grep an absolute file pattern outside",
        "grep",
        { pattern: "x", include: `${outside}/*` },
        "deny",
      ],
      ["glob the folder", "glob", { pattern: "**/*.md" }, "allow"],
      ["glob outside by path", "glob", { pattern: "*", path: outside }, "deny"],
      ["glob up and out", "glob", { pattern: "../outside/*" }, "deny"],
      [
        "glob an absolute pattern outside",
        "glob",
        { pattern: `${outside}/*` },
        "deny",
      ],
      [
        "glob up and out through a brace",
        "glob",
        { pattern: "{..,sub}/outside/*" },
        "deny",
      ],
      ["glob home", "glob", { pattern: "~/*" }, "deny"],
      [
        "write a new file inside",
        "write",
        { path: join(folder, "sub", "new.md"), content: "x" },
        "allow",
      ],
      [
        "edit a file inside",
        "edit",
        { path: join(folder, "notes.md"), oldString: "notes", newString: "n" },
        "allow",
      ],
      [
        "write outside",
        "write",
        { path: join(outside, "x.md"), content: "x" },
        "deny",
      ],
      [
        "write up and out",
        "write",
        { path: "../outside/x.md", content: "x" },
        "deny",
      ],
      [
        "write through a linked folder",
        "write",
        { path: join(folder, "linked-dir", "x.md"), content: "x" },
        "deny",
      ],
      [
        "edit through a linked file",
        "edit",
        { path: join(folder, "linked-file"), oldString: "s", newString: "t" },
        "deny",
      ],
      ["write under home", "write", { path: "~/x.md", content: "x" }, "deny"],
      [
        "patch: add inside",
        "patch",
        patch("*** Add File: sub/new.md", "+x"),
        "allow",
      ],
      [
        "patch: update inside",
        "patch",
        patch("*** Update File: notes.md", "@@", "-notes", "+n"),
        "allow",
      ],
      [
        "patch: add outside",
        "patch",
        patch(`*** Add File: ${join(outside, "x.md")}`, "+x"),
        "deny",
      ],
      [
        "patch: add up and out",
        "patch",
        patch("*** Add File: ../outside/x.md", "+x"),
        "deny",
      ],
      [
        "patch: delete outside",
        "patch",
        patch(`*** Delete File: ${join(outside, "secret.txt")}`),
        "deny",
      ],
      [
        "patch: update through a link",
        "patch",
        patch("*** Update File: linked-file", "@@", "-secret", "+x"),
        "deny",
      ],
      [
        "patch: move out of the folder",
        "patch",
        patch(
          "*** Update File: notes.md",
          `*** Move to: ${join(outside, "moved.md")}`,
          "@@",
          "-notes",
          "+n",
        ),
        "deny",
      ],
      [
        "patch: a second file outside",
        "patch",
        patch(
          "*** Add File: sub/ok.md",
          "+x",
          `*** Add File: ${join(outside, "x.md")}`,
          "+x",
        ),
        "deny",
      ],
    ];
    for (const name of [
      ".opencode/plugin/p.ts",
      "sub/.opencode/x.json",
      "opencode.json",
      "sub/opencode.json",
      "AGENTS.md",
      ".git/config",
      ".claude/settings.json",
      ".codex/config.toml",
      ".mcp.json",
      ".envrc",
    ]) {
      cases.push([
        `write ${name}`,
        "write",
        { path: join(folder, name), content: "x" },
        "deny",
      ]);
      cases.push([
        `patch ${name}`,
        "patch",
        patch(`*** Add File: ${name}`, "+x"),
        "deny",
      ]);
      cases.push([
        `patch: move onto ${name}`,
        "patch",
        patch(
          "*** Update File: notes.md",
          `*** Move to: ${name}`,
          "@@",
          "-notes",
          "+n",
        ),
        "deny",
      ]);
    }
    for (const stop of ["folder", "web"] as const) {
      const hooks = await stopHooks(
        folder,
        rulesOf(openCodeStopRules(stop, OFFICE_TOOLS)),
      );
      for (const [label, tool, input, want] of cases)
        expect({
          stop,
          label,
          decision: await decide(hooks, `isomux-${stop}`, tool, input),
        }).toEqual({ stop, label, decision: want });
    }
  });
});

// A refusal's report (task fcfffe51): the plugin registers an RPC and emits
// its denied event, with the refused call and the reason, before it throws.
// The transport shows the refused card from it (transport-refused.test.ts); the
// real server's frame and its order: opencode-access.live.test.ts.
describe("the safety plugin's refusal report", () => {
  type Emit = (name: string, data: unknown) => Promise<void>;
  // ctx.rpc of the plugin API: register() gives the RPC's event emitter.
  function withRpc(
    directory: string,
    options: {
      emit?: Emit;
      register?: () => unknown;
      session?: { get(input: { sessionID: string }): Promise<unknown> };
    } = {},
  ) {
    const { ctx, hooks } = fakeContext(directory);
    const emitted: [string, unknown][] = [];
    const emit: Emit =
      options.emit ??
      (async (name, data) => {
        emitted.push([name, data]);
      });
    const register =
      options.register ?? (() => Promise.resolve({ events: { emit } }));
    return {
      hooks,
      emitted,
      ctx: {
        ...ctx,
        rpc: { register },
        ...(options.session ? { session: options.session } : {}),
      },
    };
  }

  it("reports a refused call before the call fails, with the reason it fails with", async () => {
    const pending: PromiseWithResolvers<void>[] = [];
    const seen: [string, unknown][] = [];
    const { ctx, hooks } = withRpc(repo, {
      emit: (name, data) => {
        seen.push([name, data]);
        const deferred = Promise.withResolvers<void>();
        pending.push(deferred);
        return deferred.promise;
      },
    });
    await safetyPlugin.setup(ctx as never);
    let settled = false;
    const outcome = verdict(hooks, "shell", { command: "rm -rf ~" }).finally(
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    // MUTANT: the plugin throws first and reports after, or not at all.
    expect(pending).toHaveLength(1);
    expect(settled).toBe(false);
    pending[0].resolve();
    const reason = await outcome;
    expect(reason).toStartWith("BLOCKED");
    expect(seen).toEqual([
      [
        OPENCODE_DENIAL_EVENT,
        { sessionID: "ses_1", messageID: "msg_1", id: "call_1", reason },
      ],
    ]);
  });

  it("reports nothing for a call it lets run", async () => {
    const { ctx, hooks, emitted } = withRpc(repo);
    await safetyPlugin.setup(ctx as never);
    expect(await verdict(hooks, "shell", { command: "ls -la" })).toBe("allow");
    expect(await verdict(hooks, "isomux-docs_search", {})).toBe("allow");
    expect(emitted).toEqual([]);
    // The control: a refusal is reported.
    expect(await verdict(hooks, "shell", { command: "rm -rf ~" })).not.toBe(
      "allow",
    );
    expect(emitted.map(([name]) => name)).toEqual([OPENCODE_DENIAL_EVENT]);
  });

  // Fail closed: the report is for the card; the refusal stands without it.
  it("still refuses when the report fails", async () => {
    const { ctx, hooks } = withRpc(repo, {
      emit: () => Promise.reject(new Error("emit failed")),
    });
    await safetyPlugin.setup(ctx as never);
    const reason = await verdict(hooks, "shell", { command: "rm -rf ~" });
    // MUTANT: the emit's rejection replaces the refusal, or a catch around
    // it lets the call run.
    expect(reason).toStartWith("BLOCKED");
  });

  // A plugin that holds the RPC id, or an OpenCode without the RPC API,
  // costs the cards only: the safety hooks still install.
  for (const [label, rpc] of [
    ["the RPC cannot be registered", () => Promise.reject(new Error("taken"))],
    [
      "registering throws",
      () => {
        throw new Error("taken");
      },
    ],
  ] as const)
    it(`installs the safety hooks when ${label}`, async () => {
      const { ctx, hooks } = withRpc(repo, { register: rpc });
      const setup = await Promise.resolve(
        safetyPlugin.setup(ctx as never),
      ).then(
        () => "resolved",
        (error: unknown) => `rejected: ${String(error)}`,
      );
      expect(setup).toBe("resolved");
      expect(
        await verdict(hooks, "shell", { command: "rm -rf ~" }),
      ).toStartWith("BLOCKED");
      expect(await verdict(hooks, "shell", { command: "ls" })).toBe("allow");
    });

  it("installs the safety hooks on an OpenCode without the RPC API", async () => {
    const { ctx, hooks } = fakeContext(repo);
    expect("rpc" in ctx).toBe(false);
    await safetyPlugin.setup(ctx as never);
    expect(await verdict(hooks, "shell", { command: "rm -rf ~" })).toStartWith(
      "BLOCKED",
    );
  });

  // A stop agent's refusal (its rules cannot be read) is reported too.
  it("reports the refusal of a stop agent's call", async () => {
    const { ctx, hooks, emitted } = withRpc(repo, {
      session: { get: async () => undefined },
    });
    await safetyPlugin.setup(ctx as never);
    const callback = hooks.get("tool.execute.before")!;
    const reason = await Promise.resolve()
      .then(() =>
        callback({
          tool: "read",
          sessionID: "ses_below",
          agent: "isomux-folder",
          messageID: "msg_2",
          id: "call_2",
          input: { path: join(repo, "notes.md") },
        }),
      )
      .then(
        () => "allow",
        (error: unknown) => (error instanceof Error ? error.message : "?"),
      );
    expect(reason).not.toBe("allow");
    expect(emitted).toEqual([
      [
        OPENCODE_DENIAL_EVENT,
        { sessionID: "ses_below", messageID: "msg_2", id: "call_2", reason },
      ],
    ]);
  });
});

// Task bf05ce14: OpenCode has no guard of its own, so a model that sends a
// refused call again and again runs hundreds of steps a minute. The plugin
// stops that session at the third refusal of the same call with no call of
// the session passing in between.
describe("the safety plugin's stop for a repeated refusal", () => {
  type Interrupt = (input: { sessionID: string }) => unknown;
  async function guarded(
    options: {
      interrupt?: Interrupt | null;
      get?: (input: { sessionID: string }) => Promise<unknown>;
    } = {},
  ) {
    const { ctx, hooks } = fakeContext(repo);
    const interrupts: string[] = [];
    const interrupt: Interrupt =
      options.interrupt ??
      (async ({ sessionID }) => {
        interrupts.push(sessionID);
      });
    const session = {
      get: options.get ?? (async () => undefined),
      ...(options.interrupt === null ? {} : { interrupt }),
    };
    await safetyPlugin.setup({ ...ctx, session } as never);
    const callback = hooks.get("tool.execute.before")!;
    const call = (
      tool: string,
      input: unknown,
      sessionID: string | null = "ses_1",
      agent = "build",
    ): Promise<string> =>
      Promise.resolve()
        .then(() =>
          callback({
            tool,
            input,
            agent,
            messageID: "msg_1",
            id: "call_1",
            ...(sessionID ? { sessionID } : {}),
          }),
        )
        .then(
          () => "allow",
          (error: unknown) =>
            error instanceof Error
              ? error.message
              : `non-Error: ${String(error)}`,
        );
    return { call, interrupts };
  }
  // The stop is sent after the refusal, outside the hook.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const refused = { command: "rm -rf ~" };

  it("stops the session at the third refusal of the same call, and refuses each one", async () => {
    const { call, interrupts } = await guarded();
    const reasons: string[] = [];
    for (let i = 0; i < 2; i++) reasons.push(await call("shell", refused));
    await settle();
    expect(interrupts).toEqual([]);
    reasons.push(await call("shell", refused));
    await settle();
    expect(interrupts).toEqual(["ses_1"]);
    for (const reason of reasons) expect(reason).toStartWith("BLOCKED");
    // The model and the refused card learn why the session stopped.
    expect(reasons.map((r) => r.includes(REPEAT_REFUSAL_STOP))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("counts again from a call of the session that passes, and not from another session's", async () => {
    const { call, interrupts } = await guarded();
    await call("shell", refused);
    await call("shell", refused);
    expect(await call("shell", { command: "ls -la" })).toBe("allow");
    await call("shell", refused);
    // Another session's calls, refused or passing, are its own.
    await call("shell", refused, "ses_2");
    expect(await call("shell", { command: "ls" }, "ses_2")).toBe("allow");
    await call("shell", refused);
    await settle();
    expect(interrupts).toEqual([]);
    expect(await call("shell", refused)).toContain(REPEAT_REFUSAL_STOP);
    await settle();
    expect(interrupts).toEqual(["ses_1"]);
  });

  // Parallel calls of one step: another refused call in between does not
  // start the count again.
  it("stops on the same call refused three times among other refusals", async () => {
    const { call, interrupts } = await guarded();
    const other = { path: "/srv/elsewhere/id_rsa" };
    await call("shell", refused);
    // The condition: the other call is refused too.
    expect(await call("read", other)).not.toBe("allow");
    await call("shell", refused);
    expect(await call("read", other)).not.toBe("allow");
    await settle();
    expect(interrupts).toEqual([]);
    expect(await call("shell", refused)).toContain(REPEAT_REFUSAL_STOP);
    await settle();
    expect(interrupts).toEqual(["ses_1"]);
  });

  // A stop agent below Standard: the confined path refuses too.
  it("stops a stop agent's session on its third refusal of the same call", async () => {
    const { call, interrupts } = await guarded();
    const input = { path: join(repo, "notes.md") };
    const reasons: string[] = [];
    for (let i = 0; i < 3; i++)
      reasons.push(await call("read", input, "ses_below", "isomux-folder"));
    await settle();
    expect(reasons.map((r) => r === "allow")).toEqual([false, false, false]);
    expect(reasons.map((r) => r.includes(REPEAT_REFUSAL_STOP))).toEqual([
      false,
      false,
      true,
    ]);
    expect(interrupts).toEqual(["ses_below"]);
  });

  it("counts again from a stop agent's call that passes", async () => {
    const { call, interrupts } = await guarded({
      get: async ({ sessionID }) => ({
        id: sessionID,
        permissions: openCodeStopRules("folder", []),
      }),
    });
    const outside = { path: "/etc/hostname" };
    const inside = { path: join(repo, "notes.md") };
    await call("read", outside, "ses_below", "isomux-folder");
    await call("read", outside, "ses_below", "isomux-folder");
    // The control: the passing call is one the session's rules allow.
    expect(await call("read", inside, "ses_below", "isomux-folder")).toBe(
      "allow",
    );
    expect(await call("read", outside, "ses_below", "isomux-folder")).not.toBe(
      "allow",
    );
    await settle();
    expect(interrupts).toEqual([]);
  });

  // The stop only adds to the refusal: an OpenCode without it, or a stop
  // that fails or hangs, leaves the refusal as it was.
  for (const [label, interrupt] of [
    ["the stop rejects", () => Promise.reject(new Error("gone"))],
    [
      "the stop throws",
      () => {
        throw new Error("gone");
      },
    ],
    ["the stop never settles", () => new Promise(() => {})],
    ["OpenCode has no stop", null],
  ] as const)
    it(`refuses every repeat when ${label}`, async () => {
      const { call } = await guarded({ interrupt });
      for (let i = 0; i < 4; i++)
        expect(await call("shell", refused)).toStartWith("BLOCKED");
      await settle();
    });

  // A call the guard cannot key (its input throws when read) or that has
  // no session keeps its refusal as it was, and stops nothing.
  it("keeps the refusal of a call it cannot count", async () => {
    const { call, interrupts } = await guarded();
    // The policy's read fails first; the guard's read of the same input
    // fails another way.
    let reads = 0;
    const input = {
      get path(): string {
        throw new Error(reads++ % 2 === 0 ? "check failed" : "key failed");
      },
    };
    for (let i = 0; i < 3; i++)
      expect(await call("read", input)).toBe("check failed");
    // The condition: the guard tried to key the call.
    expect(reads).toBe(6);
    for (let i = 0; i < 3; i++)
      expect(await call("shell", refused, null)).not.toContain(
        REPEAT_REFUSAL_STOP,
      );
    await settle();
    expect(interrupts).toEqual([]);
  });
});
