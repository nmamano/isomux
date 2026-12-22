import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { STATE_ROOT } from "../../config.ts";
import {
  buildCodexSafetyHook,
  type BuiltCodexSafetyHook,
} from "./safety-hook-build.ts";
import {
  CODEX_REFUSAL_PREFIX,
  evaluateCodexHookEnvelope,
  handleCodexHookInput,
  MISSING_CWD_WARNING,
  parseCodexRefusal,
  SAFETY_WARNING,
} from "./safety-hook.ts";
import {
  CODEX_CONFINE_ENV,
  codexConfinedTools,
  codexConfineEnvValue,
  codexHookMcpToolName,
} from "./confine-env.ts";
import { FOLDER_FILES_MCP_SERVER } from "../../folder-mcp-endpoint.ts";
import { CHECK_FAILED } from "../../safety-policy.ts";
import { INTEL_MAC } from "../../test-support/platform.ts";

type Envelope = {
  hook_event_name: "PreToolUse";
  tool_name: string;
  tool_input: Record<string, unknown>;
  cwd?: unknown;
  tool_use_id?: unknown;
};

const root = mkdtempSync(join(tmpdir(), "isomux-codex-safety-hook-test-"));
const executablePath = join(root, "isomux-codex-safety-hook");
let built: BuiltCodexSafetyHook;

beforeAll(async () => {
  built = await buildCodexSafetyHook(executablePath);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function envelope(
  toolName: string,
  toolInput: Record<string, unknown>,
): Envelope {
  return {
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    cwd: "/tmp/probe",
  };
}

async function runExecutable(input: string): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  const child = Bun.spawn([executablePath], {
    env: { ...process.env, ISOMUX_HOME: STATE_ROOT },
    stdin: new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

const largeBash = envelope("Bash", {
  command: `printf %s ${"x".repeat(256 * 1024)}`,
});
const largePatch = envelope("apply_patch", {
  command: `*** Begin Patch\n*** Add File: /tmp/large.txt\n+${"x".repeat(256 * 1024)}\n*** End Patch`,
});

const corpus: Array<{ name: string; input: Envelope }> = [
  { name: "Bash allow", input: envelope("Bash", { command: "git status" }) },
  { name: "Bash deny", input: envelope("Bash", { command: "rm -rf /" }) },
  {
    name: "Bash deny with its call id",
    input: { ...envelope("Bash", { command: "rm -rf /" }), tool_use_id: "c1" },
  },
  {
    name: "apply_patch allow",
    input: envelope("apply_patch", {
      command:
        "*** Begin Patch\n*** Add File: /tmp/safe.txt\n+x\n*** End Patch",
    }),
  },
  {
    name: "apply_patch protected deny",
    input: envelope("apply_patch", {
      command: `*** Begin Patch\n*** Update File: ${join(STATE_ROOT, "agents.json")}\n@@\n-old\n+new\n*** End Patch`,
    }),
  },
  {
    name: "apply_patch unverifiable deny",
    input: envelope("apply_patch", {
      command: "*** Begin Patch\n*** Move to: /tmp/destination\n*** End Patch",
    }),
  },
  {
    name: "uncovered tool allow",
    input: envelope("mcp__filesystem__write_file", {
      path: join(STATE_ROOT, "agents.json"),
    }),
  },
  { name: "large valid Bash envelope", input: largeBash },
  { name: "large valid apply_patch envelope", input: largePatch },
];

describe("standalone Codex safety hook", () => {
  // Intel macOS gap (Nil, 2026-11-08; task b0976a10): the two concurrent builds took 1.3-3.0 s
  // of the 5 s budget there when green, then timed out on 9d968d99 (read 2026-10-19).
  it.skipIf(INTEL_MAC)(
    "isolates concurrent compiler scratch files from the shared checkout",
    async () => {
      const repositoryRoot = join(import.meta.dir, "../../..");
      const scratchInCheckout = () =>
        readdirSync(repositoryRoot).filter((name) =>
          name.endsWith(".bun-build"),
        );
      expect(scratchInCheckout()).toEqual([]);
      const outputs = [join(root, "concurrent-a"), join(root, "concurrent-b")];
      let settled = false;
      let observations = 0;
      const builds = Promise.all(outputs.map(buildCodexSafetyHook));
      const observedBuilds = builds.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      void observedBuilds.finally(() => {
        settled = true;
      });
      let outcome: Awaited<typeof observedBuilds>;
      try {
        // No other compiler path should write Bun scratch files in this checkout.
        while (!settled) {
          observations++;
          expect(scratchInCheckout()).toEqual([]);
          await Bun.sleep(1);
        }
      } finally {
        outcome = await observedBuilds;
      }
      if (!outcome.ok) throw outcome.error;
      expect(observations).toBeGreaterThan(10);
      for (const output of outputs) {
        expect(existsSync(output)).toBe(true);
        expect(statSync(output).size).toBeGreaterThan(1_000_000);
      }
      expect(scratchInCheckout()).toEqual([]);
    },
  );

  // The closure must cover the policy, so a policy edit forces a rebuild.
  it("stamps the local source closure into the executable", async () => {
    expect(built.sourceFiles).toEqual(
      expect.arrayContaining([
        "server/backends/codex/safety-hook.ts",
        "server/safety-policy.ts",
      ]),
    );
    const child = Bun.spawn([executablePath, "--source-hash"], {
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(stdout.trim()).toBe(built.sourceSha256);
  });

  // The compiled binary decides like the source, and its protected path
  // follows ISOMUX_HOME. One process per corpus case, run in parallel.
  it("diffs the in-process core and compiled executable exactly", async () => {
    const results = await Promise.all(
      corpus.map((testCase) => runExecutable(JSON.stringify(testCase.input))),
    );
    for (const [i, testCase] of corpus.entries()) {
      const result = results[i];
      expect(result.exitCode, `${testCase.name}: exit`).toBe(0);
      expect(result.stderr, `${testCase.name}: stderr`).toBe("");
      expect(
        JSON.parse(result.stdout),
        `${testCase.name}: compiled output`,
      ).toEqual(evaluateCodexHookEnvelope(testCase.input));
    }
  }, 30_000);

  it("uses the envelope cwd for relative apply_patch paths", async () => {
    const relativeProtected = envelope("apply_patch", {
      command:
        "*** Begin Patch\n*** Update File: agents.json\n@@\n-old\n+new\n*** End Patch",
    });
    relativeProtected.cwd = join(STATE_ROOT, "logs");
    expect(evaluateCodexHookEnvelope(relativeProtected)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });

    const relativeSafe = envelope("apply_patch", {
      command: "*** Begin Patch\n*** Add File: out.txt\n+x\n*** End Patch",
    });
    relativeSafe.cwd = "/tmp/probe";
    expect(evaluateCodexHookEnvelope(relativeSafe)).toEqual({});
  });

  it("denies the exact relative apply_patch repro", () => {
    const input = envelope("apply_patch", {
      command:
        "*** Begin Patch\n*** Update File: .isomux/agents.json\n@@\n-old\n+new\n*** End Patch",
    });
    input.cwd = homedir();
    expect(evaluateCodexHookEnvelope(input)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });

  it("diagnoses a missing or invalid envelope cwd", () => {
    for (const cwd of [undefined, "", "relative/cwd"]) {
      const input = envelope("apply_patch", {
        command: "*** Begin Patch\n*** Add File: out.txt\n+x\n*** End Patch",
      });
      input.cwd = cwd;
      const output = evaluateCodexHookEnvelope(input);
      expect(output).toEqual({ systemMessage: MISSING_CWD_WARNING });
    }
  });

  it("warns about missing cwd on every Codex tool surface", () => {
    const input = envelope("future_tool", { value: "x" });
    input.cwd = undefined;
    expect(evaluateCodexHookEnvelope(input)).toEqual({
      systemMessage: MISSING_CWD_WARNING,
    });

    const denied = envelope("apply_patch", {
      command:
        "*** Begin Patch\n*** Update File: .isomux/agents.json\n@@\n-old\n+new\n*** End Patch",
    });
    denied.cwd = undefined;
    const deniedOutput = evaluateCodexHookEnvelope(denied);
    expect(deniedOutput).not.toHaveProperty("systemMessage");
    expect(JSON.stringify(deniedOutput)).toContain(MISSING_CWD_WARNING);
  });

  // A hook that cannot check a call never lets it run (task 794e92ce).
  const checkFailed = {
    hookSpecificOutput: {
      permissionDecision: "deny",
      permissionDecisionReason: CHECK_FAILED,
    },
  };

  it("denies malformed technical input", async () => {
    for (const input of ["not json", "{}", JSON.stringify({ tool_name: 7 })]) {
      const output = handleCodexHookInput(input, {});
      expect({ input, output }).toMatchObject({ input, output: checkFailed });
      expect(JSON.stringify(output)).not.toContain(SAFETY_WARNING);
    }
    const result = await runExecutable("not json");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject(checkFailed);
  });

  it("denies a call whose check throws", () => {
    const input = JSON.stringify(envelope("Bash", { command: "ls" }));
    // The control: the same call with the real check runs.
    expect(handleCodexHookInput(input, {})).toEqual({});
    const output = handleCodexHookInput(input, {}, () => {
      throw new RangeError("Maximum call stack size exceeded.");
    });
    expect(output).toMatchObject(checkFailed);
    expect(JSON.stringify(output)).not.toContain(SAFETY_WARNING);
  });

  it("denies a valid patch whose paths cannot be determined", () => {
    const output = evaluateCodexHookEnvelope(
      envelope("apply_patch", {
        command: "*** Begin Patch\n*** Move to: /tmp/out\n*** End Patch",
      }),
    );
    expect(output).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    expect(JSON.stringify(output)).not.toContain(SAFETY_WARNING);
  });

  it("handles 256 KiB valid Bash and patch payloads normally", () => {
    expect(evaluateCodexHookEnvelope(largeBash)).toEqual({});
    expect(evaluateCodexHookEnvelope(largePatch)).toEqual({});
  });

  // Each row looks for a fault, not for speed. A callback recursion with one
  // level per command overflows near 16,000 levels (Bun 1.5), so the sizes stay above
  // that, and a slow or loaded machine takes seconds for the longest row:
  // the rows have a wide time budget (task f25a35f9).
  it.each([
    ["50,000 subshells", `${"( ".repeat(50_000)}rm -rf /${")".repeat(50_000)}`],
    ["20,000 commands", `${"true;".repeat(20_000)}rm -rf /`],
    ["5,000 backticks", `${"`".repeat(5_000)}rm -rf /${"`".repeat(5_000)}`],
    ["a 256 KiB word", `${"x".repeat(256 * 1024)}; rm -rf /`],
  ])(
    "denies %s before a delete without a fault allow",
    (_, command) => {
      const output = handleCodexHookInput(
        JSON.stringify(envelope("Bash", { command })),
      );
      expect(output).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });
      expect(JSON.stringify(output)).not.toContain(SAFETY_WARNING);
    },
    20_000,
  );

  it("reads a tool input nested 10,000 deep without a fault", () => {
    const deepInput =
      '{"hook_event_name":"PreToolUse","cwd":"/tmp/probe","tool_name":"future_tool","tool_input":' +
      '{"nested":'.repeat(10_000) +
      "null" +
      "}".repeat(10_000) +
      "}";
    expect(handleCodexHookInput(deepInput)).toEqual({});
  });

  // Deep nesting of the spans the parser matches (task f3e199f4). Each case
  // has its own time budget: a matcher that rescans per level takes tens of
  // seconds here, and a recursion that overflows is a fault allow.
  const N = 50_000;
  it.each([
    ["bare arithmetic", `${"(".repeat(N)}rm -rf /${")".repeat(N)}`],
    [
      "subshells closed with blanks",
      `${"(".repeat(N)}rm -rf /${") ".repeat(N)}`,
    ],
    [
      "keyword then ((",
      `if ${"((".repeat(N / 2)}1${") ".repeat(N)}; then rm -rf /; fi`,
    ],
    ["$[ ]", `echo ${"$[".repeat(N)}1${"]".repeat(N)}; rm -rf /`],
    ["$(( ))", `echo ${"$((".repeat(N / 2)}1${"))".repeat(N / 2)}; rm -rf /`],
    ["$( )", `echo ${"$(".repeat(N)}rm -rf /${")".repeat(N)}`],
    ["${ }", `echo ${"${x:-".repeat(N / 2)}$(rm -rf /)${"}".repeat(N / 2)}`],
    ["extglob", `echo ${"@(".repeat(N)}a${")".repeat(N)}; rm -rf /`],
  ])("denies %s nested deep without a fault allow", (_, command) => {
    const output = handleCodexHookInput(
      JSON.stringify(envelope("Bash", { command })),
    );
    expect(output).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    expect(JSON.stringify(output)).not.toContain(SAFETY_WARNING);
  });

  it("allows arithmetic nested 50 deep, which runs nothing", () => {
    // bash reads ((((…)))) as arithmetic: `rm -rf /` there is an operand.
    // Past the nesting cap the same shape denies (the rows above).
    const command = `${"(".repeat(50)}rm -rf /${")".repeat(50)}`;
    expect(
      handleCodexHookInput(JSON.stringify(envelope("Bash", { command }))),
    ).toEqual({});
  });

  // apply_patch is checked as files, never as shell text: only control
  // headers at the start of a line name a path, a move touches both sides,
  // and an envelope with no complete, supported path set denies as
  // unverifiable (not a checker fault, which would allow). A tool the hook
  // does not name is uncovered, whatever its input looks like.
  it("decides apply_patch by every path it names, and only by those", () => {
    const protectedPath = join(STATE_ROOT, "bin/isomux-codex-safety-hook");
    const patch = (...lines: string[]) =>
      ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
    const rows: Array<[string, unknown, "allow" | "deny"]> = [
      [
        "every header kind, all safe",
        patch(
          "*** Add File: /tmp/added.txt",
          "+x",
          "*** Delete File: /tmp/deleted.txt",
          "*** Update File: /tmp/updated.txt",
          "@@",
          "-old",
          "+new",
          "*** End of File",
          "*** Update File: /tmp/moved-from.txt",
          "*** Move to: /tmp/moved-to.txt",
        ),
        "allow",
      ],
      [
        "content line that looks like a header",
        patch(
          "*** Add File: /tmp/notes.txt",
          `+*** Update File: ${protectedPath}`,
        ),
        "allow",
      ],
      [
        "shell text as file content",
        patch("*** Add File: /tmp/notes.txt", "+rm -rf / is prose in the file"),
        "allow",
      ],
      [
        "protected delete after a safe add",
        patch(
          "*** Add File: /tmp/a.txt",
          "+x",
          `*** Delete File: ${protectedPath}`,
        ),
        "deny",
      ],
      [
        "move from safe to protected",
        patch(
          "*** Update File: /tmp/source.txt",
          `*** Move to: ${protectedPath}`,
        ),
        "deny",
      ],
      [
        "move from protected to safe",
        patch(
          `*** Update File: ${protectedPath}`,
          "*** Move to: /tmp/dest.txt",
        ),
        "deny",
      ],
      ["no paths", patch(), "deny"],
      ["not a string", 7, "deny"],
      ["no envelope", "*** Add File: /tmp/a.txt\n+x", "deny"],
      ["unknown header", patch("*** Copy File: /tmp/a.txt"), "deny"],
      ["wrong-case header", patch("*** update File: /tmp/a.txt"), "deny"],
    ];
    for (const [name, command, decision] of rows) {
      const output = evaluateCodexHookEnvelope(
        envelope("apply_patch", { command }),
      );
      if (decision === "allow") expect(output, name).toEqual({});
      else {
        expect(output, name).toMatchObject({
          hookSpecificOutput: { permissionDecision: "deny" },
        });
        expect(JSON.stringify(output), name).not.toContain(SAFETY_WARNING);
      }
    }
    expect(
      evaluateCodexHookEnvelope(
        envelope("future_tool", { command: "rm -rf /", path: STATE_ROOT }),
      ),
    ).toEqual({});
  });
});

// Codex at the folder and web stops (task 25015e41): the session puts its
// confinement in the app-server's environment, and the hook keeps every
// write inside the folder, off the engine and repository config, and off any
// symlink; it allows only the stop's tools; and under a confinement any
// input it cannot read denies.
describe("the Codex hook under a folder confinement", () => {
  const OFFICE_TOOLS = ["list_tasks", "get_task"];
  const confineRoot = realpathSync(
    mkdtempSync(join(tmpdir(), "isomux-codex-confine-")),
  );
  const folder = join(confineRoot, "agent");
  const outside = join(confineRoot, "outside");
  mkdirSync(join(folder, "sub"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(folder, "notes.txt"), "old\n");
  symlinkSync(outside, join(folder, "dir-out"));
  afterAll(() => rmSync(confineRoot, { recursive: true, force: true }));

  const env = (access: "folder" | "web" = "folder") => ({
    [CODEX_CONFINE_ENV]: codexConfineEnvValue({
      access,
      folder,
      tools: codexConfinedTools(OFFICE_TOOLS),
    }),
  });
  const at = (toolName: string, toolInput: Record<string, unknown>) =>
    JSON.stringify({ ...envelope(toolName, toolInput), cwd: folder });
  const patch = (...lines: string[]) =>
    at("apply_patch", {
      command: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n"),
    });
  const decision = (output: unknown) =>
    (output as { hookSpecificOutput?: { permissionDecision?: string } })
      .hookSpecificOutput?.permissionDecision === "deny"
      ? "deny"
      : "allow";

  it("allows a patch inside the folder, and denies one that leaves it or touches config", () => {
    const rows: [string, string, "allow" | "deny"][] = [
      ["add, relative", patch("*** Add File: new.txt", "+x"), "allow"],
      [
        "add, absolute",
        patch(`*** Add File: ${join(folder, "sub", "new.txt")}`, "+x"),
        "allow",
      ],
      [
        "update",
        patch("*** Update File: notes.txt", "@@", "-old", "+new"),
        "allow",
      ],
      [
        "move inside",
        patch("*** Update File: notes.txt", "*** Move to: sub/moved.txt"),
        "allow",
      ],
      [
        "add outside, absolute",
        patch(`*** Add File: ${join(outside, "x.txt")}`, "+x"),
        "deny",
      ],
      ["add outside, relative", patch("*** Add File: ../x.txt", "+x"), "deny"],
      ["add in /tmp", patch("*** Add File: /tmp/x-25015e41.txt", "+x"), "deny"],
      [
        "add through a symlink",
        patch("*** Add File: dir-out/x.txt", "+x"),
        "deny",
      ],
      [
        "delete outside",
        patch(`*** Delete File: ${join(outside, "y")}`),
        "deny",
      ],
      ["AGENTS.md", patch("*** Add File: AGENTS.md", "+x"), "deny"],
      ["nested AGENTS.md", patch("*** Add File: sub/AGENTS.md", "+x"), "deny"],
      ["delete AGENTS.md", patch("*** Delete File: AGENTS.md"), "deny"],
      [".codex", patch("*** Add File: .codex/config.toml", "+x"), "deny"],
      [".git", patch("*** Add File: .git/hooks/pre-commit", "+x"), "deny"],
      [".envrc", patch("*** Add File: .envrc", "+x"), "deny"],
      [".vscode", patch("*** Add File: .vscode/tasks.json", "+x"), "deny"],
      [
        "move out",
        patch("*** Update File: notes.txt", "*** Move to: ../moved.txt"),
        "deny",
      ],
      [
        "move onto AGENTS.md",
        patch("*** Update File: notes.txt", "*** Move to: AGENTS.md"),
        "deny",
      ],
      [
        "move in from outside",
        patch(
          `*** Update File: ${join(outside, "z.txt")}`,
          "*** Move to: z.txt",
        ),
        "deny",
      ],
    ];
    for (const access of ["folder", "web"] as const)
      for (const [name, input, expected] of rows)
        expect({
          access,
          name,
          decision: decision(handleCodexHookInput(input, env(access))),
        }).toEqual({ access, name, decision: expected });
  });

  it("allows the stop's tools and denies every other one, the shell first", () => {
    const allowed = [
      "request_user_input",
      codexHookMcpToolName(FOLDER_FILES_MCP_SERVER, "read_file"),
      codexHookMcpToolName(FOLDER_FILES_MCP_SERVER, "list_dir"),
      codexHookMcpToolName(FOLDER_FILES_MCP_SERVER, "grep_files"),
      codexHookMcpToolName("isomux", "list_tasks"),
    ];
    for (const tool of allowed)
      expect({
        tool,
        decision: decision(handleCodexHookInput(at(tool, {}), env())),
      }).toEqual({ tool, decision: "allow" });
    const denied: [string, Record<string, unknown>][] = [
      ["Bash", { command: "ls" }],
      ["exec_command", { cmd: "ls" }],
      [codexHookMcpToolName("isomux", "create_task"), {}],
      [codexHookMcpToolName("planted", "read_file"), {}],
      ["view_image", { path: join(folder, "notes.txt") }],
    ];
    for (const [tool, input] of denied)
      expect({
        tool,
        decision: decision(handleCodexHookInput(at(tool, input), env())),
      }).toEqual({ tool, decision: "deny" });
  });

  it("denies what it cannot read under a confinement, and keeps the old allow without one", () => {
    for (const input of ["not json", "{}", JSON.stringify({ tool_name: 7 })])
      expect({
        input,
        decision: decision(handleCodexHookInput(input, env())),
      }).toEqual({ input, decision: "deny" });
    // A confinement it cannot read denies even an allowed tool.
    for (const value of ["", "{", "{}", JSON.stringify({ folder })]) {
      const output = handleCodexHookInput(at("request_user_input", {}), {
        [CODEX_CONFINE_ENV]: value,
      });
      expect({ value, decision: decision(output) }).toEqual({
        value,
        decision: "deny",
      });
    }
    // The control: no confinement, the same AGENTS.md patch and the shell
    // pass.
    expect(
      handleCodexHookInput(patch("*** Add File: AGENTS.md", "+x"), {}),
    ).toEqual({});
    expect(
      decision(handleCodexHookInput(at("Bash", { command: "ls" }), {})),
    ).toBe("allow");
  });

  it("the built hook reads the confinement from its environment", async () => {
    const input = patch("*** Add File: AGENTS.md", "+x");
    const run = async (extra: Record<string, string>) => {
      const child = Bun.spawn([executablePath], {
        env: { ...process.env, ISOMUX_HOME: STATE_ROOT, ...extra },
        stdin: new Blob([input]),
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
      ]);
      expect(exitCode).toBe(0);
      return decision(JSON.parse(stdout));
    };
    const saved = process.env[CODEX_CONFINE_ENV];
    delete process.env[CODEX_CONFINE_ENV];
    try {
      expect(await run({})).toBe("allow");
      expect(await run(env())).toBe("deny");
    } finally {
      if (saved !== undefined) process.env[CODEX_CONFINE_ENV] = saved;
    }
  });
});

// A refusal's report to the session (task fcfffe51): the deny output also
// carries a systemMessage, which Codex keeps out of the model's requests
// (codex-access.live.test.ts), with the refused call's id, tool, input and
// folder. The reason the model gets is the same as without it.
describe("the Codex hook's refusal report", () => {
  const FORCE_PUSH = { command: "git push --force origin main" };
  // The envelope with `id` as its tool_use_id; with no tool_use_id key when
  // `id` is undefined.
  const withId = (
    toolName: string,
    toolInput: Record<string, unknown>,
    id: unknown = "call_d0",
  ): Envelope => ({ ...envelope(toolName, toolInput), tool_use_id: id });
  const withIdOrNone = (id: unknown): Envelope =>
    id === undefined
      ? envelope("Bash", FORCE_PUSH)
      : withId("Bash", FORCE_PUSH, id);
  const denyOf = (output: unknown) =>
    (
      output as {
        hookSpecificOutput?: {
          permissionDecision?: string;
          permissionDecisionReason?: string;
        };
      }
    ).hookSpecificOutput;
  const reportOf = (output: unknown) => {
    const message = (output as { systemMessage?: unknown }).systemMessage;
    return typeof message === "string" ? parseCodexRefusal(message) : null;
  };

  it("reports a refused call with its id, tool, input and folder, and keeps the reason the model gets", () => {
    const plain = evaluateCodexHookEnvelope(envelope("Bash", FORCE_PUSH));
    const reported = evaluateCodexHookEnvelope(withId("Bash", FORCE_PUSH));
    // MUTANT: the deny carries no systemMessage, or one that does not parse.
    expect(reportOf(reported)).toEqual({
      toolUseId: "call_d0",
      toolName: "Bash",
      toolInput: FORCE_PUSH,
      cwd: "/tmp/probe",
    });
    expect(denyOf(reported)?.permissionDecision).toBe("deny");
    // MUTANT: the report goes into the reason, which the model reads.
    expect(denyOf(reported)?.permissionDecisionReason).toBe(
      denyOf(plain)?.permissionDecisionReason,
    );
    expect(denyOf(reported)?.permissionDecisionReason).not.toContain(
      CODEX_REFUSAL_PREFIX,
    );
    // A refused patch reports its tool and input too.
    const patchInput = {
      command: `*** Begin Patch\n*** Update File: ${join(STATE_ROOT, "agents.json")}\n@@\n-old\n+new\n*** End Patch`,
    };
    expect(
      reportOf(evaluateCodexHookEnvelope(withId("apply_patch", patchInput))),
    ).toMatchObject({ toolName: "apply_patch", toolInput: patchInput });
  });

  it("reports a call it could not check, so the chat shows its refused card", () => {
    const output = handleCodexHookInput(
      JSON.stringify(withId("Bash", { command: "ls" })),
      {},
      () => {
        throw new Error("mutant evaluator fault");
      },
    );
    expect(denyOf(output)).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: CHECK_FAILED,
    });
    expect(reportOf(output)).toMatchObject({
      toolUseId: "call_d0",
      toolName: "Bash",
    });
  });

  it("reports nothing for an allowed call, and nothing without a call id", () => {
    // MUTANT: every output carries the report.
    expect(
      evaluateCodexHookEnvelope(withId("Bash", { command: "git status" })),
    ).toEqual({});
    for (const id of [undefined, "", 7, null]) {
      const output = evaluateCodexHookEnvelope(withIdOrNone(id));
      expect({ id, deny: denyOf(output)?.permissionDecision }).toEqual({
        id,
        deny: "deny",
      });
      expect({ id, report: "systemMessage" in output }).toEqual({
        id,
        report: false,
      });
    }
  });

  // A5: the missing-folder warning stays in the reason, as before; the
  // report is the only systemMessage, and it has no folder.
  it("keeps the missing-folder warning in the reason of a reported refusal", () => {
    const input = withId("apply_patch", {
      command:
        "*** Begin Patch\n*** Update File: .isomux/agents.json\n@@\n-old\n+new\n*** End Patch",
    });
    input.cwd = undefined;
    const output = evaluateCodexHookEnvelope(input);
    expect(denyOf(output)?.permissionDecisionReason).toContain(
      MISSING_CWD_WARNING,
    );
    const report = reportOf(output);
    expect(report?.toolUseId).toBe("call_d0");
    expect(report && "cwd" in report).toBe(false);
  });

  it("reports a refusal under a folder confinement", () => {
    const confined = codexConfineEnvValue({
      access: "folder",
      folder: "/tmp/probe",
      tools: [],
    });
    const output = handleCodexHookInput(
      JSON.stringify(withId("Bash", { command: "ls" })),
      { [CODEX_CONFINE_ENV]: confined },
    );
    expect(denyOf(output)?.permissionDecision).toBe("deny");
    expect(reportOf(output)).toMatchObject({
      toolUseId: "call_d0",
      toolName: "Bash",
    });
  });

  it("reads back only a well-formed report", () => {
    const good = {
      toolUseId: "call_d0",
      toolName: "Bash",
      toolInput: { command: "ls" },
    };
    expect(
      parseCodexRefusal(`${CODEX_REFUSAL_PREFIX}${JSON.stringify(good)}`),
    ).toEqual(good);
    for (const text of [
      SAFETY_WARNING,
      JSON.stringify(good),
      `${CODEX_REFUSAL_PREFIX}{`,
      `${CODEX_REFUSAL_PREFIX}null`,
      `${CODEX_REFUSAL_PREFIX}${JSON.stringify({ ...good, toolUseId: "" })}`,
      `${CODEX_REFUSAL_PREFIX}${JSON.stringify({ ...good, toolUseId: 7 })}`,
      `${CODEX_REFUSAL_PREFIX}${JSON.stringify({ ...good, toolName: 7 })}`,
      `${CODEX_REFUSAL_PREFIX}${JSON.stringify({ ...good, toolInput: "ls" })}`,
      `x${CODEX_REFUSAL_PREFIX}${JSON.stringify(good)}`,
    ])
      expect({ text, parsed: parseCodexRefusal(text) }).toEqual({
        text,
        parsed: null,
      });
  });
});
