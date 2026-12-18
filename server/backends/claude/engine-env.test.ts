// Task 2abdc171 (GitHub #120): a Claude model key saved as a variable reaches
// the agent's commands, and signs the engine in only while no Claude sign-in
// exists for the agent. The spawn step (applyClaudeKeyMove) decides from the
// host's files: a credentials file with a Claude sign-in in the agent's config
// folder, or CLAUDE_CODE_OAUTH_TOKEN; on macOS also the Keychain verdict.
// A cloud or a base URL setup is left as it is. A session's moved keys go to
// an env file that the CLI sources before each Bash command.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  closeSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import {
  applyClaudeKeyMove,
  CLAUDE_PROVIDER_KEY_ENV,
  claudeEngineEnvForReaders,
  claudeKeyInEngine,
  claudeEnvFilePath,
  refreshClaudeKeychainVerdict,
  setClaudeAuthStatusRunner,
  type ClaudeSignInVerdict,
} from "./engine-env.ts";

type Env = Record<string, string | undefined>;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-engine-env-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SIGN_IN = JSON.stringify({
  claudeAiOauth: {
    accessToken: "sk-ant-oat01-test",
    refreshToken: "sk-ant-ort01-test",
    expiresAt: Date.now() + 3_600_000,
    scopes: ["user:inference"],
  },
});

// A config folder with this .credentials.json text (null: no file).
let folders = 0;
function configDir(credentials: string | null): string {
  const path = join(dir, `config-${folders++}`);
  mkdirSync(path, { recursive: true });
  if (credentials !== null)
    writeFileSync(join(path, ".credentials.json"), credentials);
  return path;
}

// Runs the env file in a clean bash, as the CLI does before a command, and
// returns the value each name has after it, or "<unset>".
function sourced(file: string, names: string[]): Record<string, string> {
  const script = [
    'set -e; . "$1"',
    ...names.map((name) => `printf '%s\\0' "\${${name}-<unset>}"`),
  ].join("; ");
  const run = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-c", script, "_", file],
    { env: { PATH: process.env.PATH }, cwd: dir, encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(`env file did not run: ${run.status}`);
  const values = run.stdout.split("\0").slice(0, names.length);
  return Object.fromEntries(names.map((name, i) => [name, values[i]]));
}

const KEY = "sk-ant-api03-variable";
const step = {};

describe("the move on a Claude sign-in", () => {
  // Each case: the env (beside its config folder) and whether the key names
  // leave the engine env.
  const signedIn = () => configDir(SIGN_IN);
  const cases: [string, () => Env, boolean][] = [
    [
      "a credentials file with a Claude sign-in",
      () => ({ CLAUDE_CONFIG_DIR: signedIn(), ANTHROPIC_API_KEY: KEY }),
      true,
    ],
    [
      "a sign-in with only an access token",
      () => ({
        CLAUDE_CONFIG_DIR: configDir(
          JSON.stringify({ claudeAiOauth: { accessToken: "a" } }),
        ),
        ANTHROPIC_API_KEY: KEY,
      }),
      true,
    ],
    [
      "a sign-in with only a refresh token",
      () => ({
        CLAUDE_CONFIG_DIR: configDir(
          JSON.stringify({ claudeAiOauth: { refreshToken: "r" } }),
        ),
        ANTHROPIC_API_KEY: KEY,
      }),
      true,
    ],
    [
      "ANTHROPIC_AUTH_TOKEN without a base URL",
      () => ({ CLAUDE_CONFIG_DIR: signedIn(), ANTHROPIC_AUTH_TOKEN: KEY }),
      true,
    ],
    [
      "CLAUDE_CODE_OAUTH_TOKEN with no file",
      () => ({
        CLAUDE_CONFIG_DIR: configDir(null),
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env",
        ANTHROPIC_API_KEY: KEY,
      }),
      true,
    ],
    // No Claude sign-in: the key signs in, as today.
    [
      "no credentials file",
      () => ({ CLAUDE_CONFIG_DIR: configDir(null), ANTHROPIC_API_KEY: KEY }),
      false,
    ],
    [
      "a credentials file with MCP sign-ins only",
      () => ({
        CLAUDE_CONFIG_DIR: configDir(
          JSON.stringify({
            mcpOAuth: { "srv|abc": { accessToken: "mcp-token" } },
            pluginSecrets: {},
          }),
        ),
        ANTHROPIC_API_KEY: KEY,
      }),
      false,
    ],
    [
      "an empty credentials object",
      () => ({ CLAUDE_CONFIG_DIR: configDir("{}"), ANTHROPIC_API_KEY: KEY }),
      false,
    ],
    [
      "a Claude sign-in with empty tokens",
      () => ({
        CLAUDE_CONFIG_DIR: configDir(
          JSON.stringify({
            claudeAiOauth: { accessToken: "", refreshToken: "" },
          }),
        ),
        ANTHROPIC_API_KEY: KEY,
      }),
      false,
    ],
    [
      "a null Claude sign-in",
      () => ({
        CLAUDE_CONFIG_DIR: configDir(JSON.stringify({ claudeAiOauth: null })),
        ANTHROPIC_API_KEY: KEY,
      }),
      false,
    ],
    [
      "a credentials file that does not parse",
      () => ({
        CLAUDE_CONFIG_DIR: configDir('{"claudeAiOauth": {"accessTok'),
        ANTHROPIC_API_KEY: KEY,
      }),
      false,
    ],
    // A cloud or another endpoint is left as it is.
    ...(
      [
        ["Bedrock", { CLAUDE_CODE_USE_BEDROCK: "1" }],
        ["Vertex", { CLAUDE_CODE_USE_VERTEX: "true" }],
        ["Foundry", { CLAUDE_CODE_USE_FOUNDRY: "1" }],
        ["a base URL", { ANTHROPIC_BASE_URL: "https://proxy.example.test" }],
      ] as const
    ).map(([label, extra]): [string, () => Env, boolean] => [
      `${label} beside a sign-in`,
      () => ({
        CLAUDE_CONFIG_DIR: signedIn(),
        ANTHROPIC_API_KEY: KEY,
        ANTHROPIC_AUTH_TOKEN: KEY,
        ...extra,
      }),
      false,
    ]),
  ];

  it.each(cases)("%s: moved %p", (_label, makeEnv, moved) => {
    const env = { PATH: "/usr/bin", HOME: "/home/a", ...makeEnv() };
    const engine = applyClaudeKeyMove(env, step, { platform: "linux" });
    const expected: Env = { ...env };
    if (moved) {
      delete expected.ANTHROPIC_API_KEY;
      delete expected.ANTHROPIC_AUTH_TOKEN;
    }
    // Everything else reaches the engine as it is; a one-shot gets no env
    // file.
    expect(engine).toEqual(expected);
  });

  it("an off cloud switch is no cloud", () => {
    const env = {
      CLAUDE_CONFIG_DIR: signedIn(),
      CLAUDE_CODE_USE_BEDROCK: "0",
      ANTHROPIC_API_KEY: KEY,
    };
    const engine = applyClaudeKeyMove(env, step, { platform: "linux" });
    expect(engine.ANTHROPIC_API_KEY).toBeUndefined();
    expect(engine.CLAUDE_CODE_USE_BEDROCK).toBe("0");
  });

  it("does not change the env it was given", () => {
    const env = { CLAUDE_CONFIG_DIR: signedIn(), ANTHROPIC_API_KEY: KEY };
    const before = { ...env };
    applyClaudeKeyMove(env, step, { platform: "linux" });
    expect(env).toEqual(before);
  });
});

// Part 2: a Claude API key set on the Model providers page reaches the env
// under a private name (env-loader.ts, the claude option). The engine signs
// in with it, with or without a Claude sign-in; the variable keys go to the
// commands; the private name never reaches the CLI. A cloud or a base URL
// owns the sign-in: the provider key is not applied there.
describe("the provider key", () => {
  const PROVIDER = "sk-ant-api03-provider";
  const envFile = () => claudeEnvFilePath(join(dir, "agent-root"), "agent-p1");

  it.each([
    ["beside a Claude sign-in", () => configDir(SIGN_IN)],
    ["with no Claude sign-in", () => configDir(null)],
  ] as const)(
    "%s: the engine signs in with it, and the variable keys go to the commands",
    (_label, folder) => {
      const file = envFile();
      const env = {
        PATH: "/usr/bin",
        CLAUDE_CONFIG_DIR: folder(),
        [CLAUDE_PROVIDER_KEY_ENV]: PROVIDER,
        ANTHROPIC_API_KEY: KEY,
        ANTHROPIC_AUTH_TOKEN: "variable-token",
      };
      const engine = applyClaudeKeyMove(
        env,
        { envFile: file },
        { platform: "linux" },
      );
      expect(engine).toEqual({
        PATH: "/usr/bin",
        CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
        ANTHROPIC_API_KEY: PROVIDER,
        CLAUDE_ENV_FILE: file,
      });
      expect(
        sourced(file, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]),
      ).toEqual({
        ANTHROPIC_API_KEY: KEY,
        ANTHROPIC_AUTH_TOKEN: "variable-token",
      });
    },
  );

  it("with no variable key, the commands get nothing from the file", () => {
    const file = envFile();
    const engine = applyClaudeKeyMove(
      {
        CLAUDE_CONFIG_DIR: configDir(SIGN_IN),
        [CLAUDE_PROVIDER_KEY_ENV]: PROVIDER,
      },
      { envFile: file },
      { platform: "linux" },
    );
    expect(engine.ANTHROPIC_API_KEY).toBe(PROVIDER);
    expect(engine[CLAUDE_PROVIDER_KEY_ENV]).toBeUndefined();
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(
      "<unset>",
    );
  });

  it.each([
    ["Bedrock", { CLAUDE_CODE_USE_BEDROCK: "1" }],
    ["Vertex", { CLAUDE_CODE_USE_VERTEX: "1" }],
    ["Foundry", { CLAUDE_CODE_USE_FOUNDRY: "1" }],
    ["a base URL", { ANTHROPIC_BASE_URL: "https://proxy.example.test" }],
  ] as const)(
    "%s: the provider key is not applied, and its private name never reaches the CLI",
    (_label, extra) => {
      const env: Env = {
        CLAUDE_CONFIG_DIR: configDir(SIGN_IN),
        [CLAUDE_PROVIDER_KEY_ENV]: PROVIDER,
        ANTHROPIC_API_KEY: KEY,
        ...extra,
      };
      const expected: Env = { ...env };
      delete expected[CLAUDE_PROVIDER_KEY_ENV];
      expect(applyClaudeKeyMove(env, {}, { platform: "linux" })).toEqual(
        expected,
      );
    },
  );

  it("the readers see the engine's key: the provider key is API billing", () => {
    const signedIn = configDir(SIGN_IN);
    expect(
      claudeKeyInEngine({
        CLAUDE_CONFIG_DIR: signedIn,
        [CLAUDE_PROVIDER_KEY_ENV]: PROVIDER,
      }),
    ).toBe(true);
    // The control: a variable key beside the same sign-in is not.
    expect(
      claudeKeyInEngine({
        CLAUDE_CONFIG_DIR: signedIn,
        ANTHROPIC_API_KEY: KEY,
      }),
    ).toBe(false);
    // Behind a base URL the provider key is not what the engine uses.
    expect(
      claudeEngineEnvForReaders({
        CLAUDE_CONFIG_DIR: signedIn,
        [CLAUDE_PROVIDER_KEY_ENV]: PROVIDER,
        ANTHROPIC_BASE_URL: "https://proxy.example.test",
      }).ANTHROPIC_API_KEY,
    ).toBeUndefined();
  });
});

describe("the env file of a session", () => {
  const signedInEnv = (extra: Env = {}): Env => ({
    PATH: "/usr/bin",
    CLAUDE_CONFIG_DIR: configDir(SIGN_IN),
    ...extra,
  });
  const envFile = () => claudeEnvFilePath(join(dir, "agent-root"), "agent-a1");

  it("is in the agent space of the host, one per agent", () => {
    const root = join(dir, "agent-root");
    const a = claudeEnvFilePath(root, "agent-a1");
    expect(a.startsWith(root + "/")).toBe(true);
    expect(a).not.toBe(claudeEnvFilePath(root, "agent-a2"));
  });

  it("gives the moved keys back to the agent's commands, exactly, with the folder and file private", () => {
    // A quote, a command substitution, a backtick, a newline, a backslash,
    // a variable: each must come back as text and run nothing.
    const mark = join(dir, "ran");
    const hostile = `a'b"c $(touch ${mark}) \`touch ${mark}\`\n$HOME \\z '' end`;
    const file = envFile();
    const engine = applyClaudeKeyMove(
      signedInEnv({ ANTHROPIC_API_KEY: hostile, ANTHROPIC_AUTH_TOKEN: "t'2" }),
      { envFile: file },
      { platform: "linux" },
    );
    expect(engine.ANTHROPIC_API_KEY).toBeUndefined();
    expect(engine.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(engine.CLAUDE_ENV_FILE).toBe(file);
    expect(
      sourced(file, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]),
    ).toEqual({ ANTHROPIC_API_KEY: hostile, ANTHROPIC_AUTH_TOKEN: "t'2" });
    expect(existsSync(mark)).toBe(false);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    // No temp file is left beside it.
    expect(readdirSync(dirname(file))).toEqual([basename(file)]);
  });

  it("is written again at each spawn: a removed key leaves the commands", () => {
    const file = envFile();
    applyClaudeKeyMove(
      signedInEnv({ ANTHROPIC_API_KEY: KEY }),
      { envFile: file },
      { platform: "linux" },
    );
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(KEY);
    const engine = applyClaudeKeyMove(
      signedInEnv(),
      { envFile: file },
      { platform: "linux" },
    );
    expect(engine.CLAUDE_ENV_FILE).toBe(file);
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(
      "<unset>",
    );
  });

  it("replaces the file whole: a reader that opened the old one reads it whole", () => {
    const file = envFile();
    applyClaudeKeyMove(
      signedInEnv({ ANTHROPIC_API_KEY: KEY }),
      { envFile: file },
      { platform: "linux" },
    );
    const fd = openSync(file, "r");
    try {
      applyClaudeKeyMove(
        signedInEnv({ ANTHROPIC_API_KEY: "sk-ant-api03-second" }),
        { envFile: file },
        { platform: "linux" },
      );
      const buf = Buffer.alloc(4096);
      const n = readSync(fd, buf, 0, buf.length, 0);
      const old = buf.subarray(0, n).toString();
      expect(old.includes(KEY)).toBe(true);
      expect(old.includes("second")).toBe(false);
    } finally {
      closeSync(fd);
    }
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(
      "sk-ant-api03-second",
    );
  });

  it("a session with no move still gets a fresh file, which sets nothing", () => {
    const file = envFile();
    // A stale file from an earlier spawn.
    applyClaudeKeyMove(
      signedInEnv({ ANTHROPIC_API_KEY: KEY }),
      { envFile: file },
      { platform: "linux" },
    );
    const keyOnly = {
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: configDir(null),
      ANTHROPIC_API_KEY: KEY,
    };
    const engine = applyClaudeKeyMove(
      keyOnly,
      { envFile: file },
      { platform: "linux" },
    );
    expect(engine).toEqual({ ...keyOnly, CLAUDE_ENV_FILE: file });
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(
      "<unset>",
    );
  });
});

describe("the macOS Keychain verdict", () => {
  // A folder with no credentials file: on macOS the sign-in may be in the
  // Keychain.
  function keychainEnv(extra: Env = {}): Env {
    return {
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: configDir(null),
      ANTHROPIC_API_KEY: KEY,
      ...extra,
    };
  }
  function recorder(answer: ClaudeSignInVerdict | Error) {
    const seen: Env[] = [];
    return {
      seen,
      runAuthStatus: async (env: Env) => {
        seen.push({ ...env });
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  }

  // A spawn's cache miss asks the registered runner (claude-install-check
  // registers the real CLI). Each case gets a fake that answers "unknown",
  // so no CLI starts here.
  let runnerCalls: Env[] = [];
  beforeEach(() => {
    runnerCalls = [];
    setClaudeAuthStatusRunner(async (env) => {
      runnerCalls.push({ ...env });
      return "unknown";
    });
  });
  afterEach(() => setClaudeAuthStatusRunner(async () => "unknown"));

  it("an unknown answer is not kept: the next spawn asks again, once per folder, and its answer counts", async () => {
    const env = keychainEnv();
    await refreshClaudeKeychainVerdict(env, {
      platform: "darwin",
      runAuthStatus: recorder("unknown").runAuthStatus,
    });
    let answer: (verdict: ClaudeSignInVerdict) => void = () => {};
    const asked: Env[] = [];
    setClaudeAuthStatusRunner((probeEnv) => {
      asked.push({ ...probeEnv });
      return new Promise((resolve) => (answer = resolve));
    });
    // Two spawns while the probe runs: both keep the key, one probe.
    expect(applyClaudeKeyMove(env, step, { platform: "darwin" })).toEqual(env);
    expect(applyClaudeKeyMove(env, step, { platform: "darwin" })).toEqual(env);
    expect(asked).toHaveLength(1);
    expect(asked[0].ANTHROPIC_API_KEY).toBeUndefined();
    expect(asked[0].CLAUDE_CONFIG_DIR).toBe(env.CLAUDE_CONFIG_DIR);
    answer("signed_in");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const engine = applyClaudeKeyMove(env, step, { platform: "darwin" });
    expect(engine.ANTHROPIC_API_KEY).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("asks the CLI with the key names left out, and a Keychain sign-in moves the key", async () => {
    const env = keychainEnv({ ANTHROPIC_AUTH_TOKEN: "tok" });
    const probe = recorder("signed_in");
    expect(
      await refreshClaudeKeychainVerdict(env, {
        platform: "darwin",
        runAuthStatus: probe.runAuthStatus,
      }),
    ).toBe("signed_in");
    // The CLI would report the key as a sign-in.
    expect(probe.seen).toHaveLength(1);
    expect(probe.seen[0].ANTHROPIC_API_KEY).toBeUndefined();
    expect(probe.seen[0].ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(probe.seen[0].CLAUDE_CONFIG_DIR).toBe(env.CLAUDE_CONFIG_DIR);
    const engine = applyClaudeKeyMove(env, step, { platform: "darwin" });
    expect(engine.ANTHROPIC_API_KEY).toBeUndefined();
    expect(engine.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it("the verdict is the folder's, whatever key value the spawn has", async () => {
    const env = keychainEnv();
    await refreshClaudeKeychainVerdict(env, {
      platform: "darwin",
      runAuthStatus: recorder("signed_in").runAuthStatus,
    });
    const engine = applyClaudeKeyMove(
      { ...env, ANTHROPIC_API_KEY: "sk-ant-api03-other" },
      step,
      { platform: "darwin" },
    );
    expect(engine.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it.each(["signed_out", "unknown"] as const)(
    "a %s answer keeps the key",
    async (answer) => {
      const env = keychainEnv();
      await refreshClaudeKeychainVerdict(env, {
        platform: "darwin",
        runAuthStatus: recorder(answer).runAuthStatus,
      });
      expect(applyClaudeKeyMove(env, step, { platform: "darwin" })).toEqual(
        env,
      );
    },
  );

  it("a probe that fails is unknown and keeps the key", async () => {
    const env = keychainEnv();
    expect(
      await refreshClaudeKeychainVerdict(env, {
        platform: "darwin",
        runAuthStatus: recorder(new Error("spawn failed")).runAuthStatus,
      }),
    ).toBe("unknown");
    expect(applyClaudeKeyMove(env, step, { platform: "darwin" })).toEqual(env);
  });

  it("a folder never asked about keeps the key", () => {
    const env = keychainEnv();
    expect(applyClaudeKeyMove(env, step, { platform: "darwin" })).toEqual(env);
  });

  it("a Keychain verdict for another folder does not count", async () => {
    const asked = keychainEnv();
    await refreshClaudeKeychainVerdict(asked, {
      platform: "darwin",
      runAuthStatus: recorder("signed_in").runAuthStatus,
    });
    const other = keychainEnv();
    expect(applyClaudeKeyMove(other, step, { platform: "darwin" })).toEqual(
      other,
    );
  });

  it("on Linux the file alone decides", async () => {
    const env = keychainEnv();
    await refreshClaudeKeychainVerdict(env, {
      platform: "darwin",
      runAuthStatus: recorder("signed_in").runAuthStatus,
    });
    expect(applyClaudeKeyMove(env, step, { platform: "linux" })).toEqual(env);
  });
});
