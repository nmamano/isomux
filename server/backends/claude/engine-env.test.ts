// Task 2abdc171 (GitHub #120), task 36683fb5: a Claude model key saved as a
// variable (or in the server's env) reaches the agent's commands and never
// signs the engine in, with or without a Claude sign-in. The only key the
// engine signs in with is the Model providers key. A cloud or a base URL
// setup is left as it is. A session's moved keys go to an env file that the
// CLI sources before each Bash command.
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

// Runs the env file in a bash, as the CLI does before a command, and
// returns the value each name has after it, or "<unset>". The CLI's Bash
// child starts on the engine env: pass it as `engine`. With none, a clean
// shell shows what the file alone sets.
function sourced(
  file: string,
  names: string[],
  engine: Env = {},
): Record<string, string> {
  const script = [
    'set -e; . "$1"',
    ...names.map((name) => `printf '%s\\0' "\${${name}-<unset>}"`),
  ].join("; ");
  const run = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-c", script, "_", file],
    {
      env: { ...engine, PATH: process.env.PATH },
      cwd: dir,
      encoding: "utf8",
    },
  );
  if (run.status !== 0) throw new Error(`env file did not run: ${run.status}`);
  const values = run.stdout.split("\0").slice(0, names.length);
  return Object.fromEntries(names.map((name, i) => [name, values[i]]));
}

const KEY = "sk-ant-api03-variable";
const step = {};

describe("the move of a variable key", () => {
  // Each case: the env (beside its config folder) and whether the key names
  // leave the engine env. The sign-in in the folder does not change it.
  const signedIn = () => configDir(SIGN_IN);
  const cases: [string, () => Env, boolean][] = [
    [
      "a credentials file with a Claude sign-in",
      () => ({ CLAUDE_CONFIG_DIR: signedIn(), ANTHROPIC_API_KEY: KEY }),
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
    // No Claude sign-in: the key still goes to the commands only.
    [
      "no credentials file",
      () => ({ CLAUDE_CONFIG_DIR: configDir(null), ANTHROPIC_API_KEY: KEY }),
      true,
    ],
    [
      "ANTHROPIC_AUTH_TOKEN with no credentials file",
      () => ({ CLAUDE_CONFIG_DIR: configDir(null), ANTHROPIC_AUTH_TOKEN: KEY }),
      true,
    ],
    // A cloud or another endpoint is left as it is.
    ...(
      [
        ["Bedrock", { CLAUDE_CODE_USE_BEDROCK: "1" }],
        ["Vertex", { CLAUDE_CODE_USE_VERTEX: "true" }],
        ["Foundry", { CLAUDE_CODE_USE_FOUNDRY: "1" }],
        ["a base URL", { ANTHROPIC_BASE_URL: "https://proxy.example.test" }],
      ] as const
    ).flatMap(([label, extra]): [string, () => Env, boolean][] => [
      [
        `${label} beside a sign-in`,
        () => ({
          CLAUDE_CONFIG_DIR: signedIn(),
          ANTHROPIC_API_KEY: KEY,
          ANTHROPIC_AUTH_TOKEN: KEY,
          ...extra,
        }),
        false,
      ],
      [
        `${label} with no sign-in`,
        () => ({
          CLAUDE_CONFIG_DIR: configDir(null),
          ANTHROPIC_API_KEY: KEY,
          ANTHROPIC_AUTH_TOKEN: KEY,
          ...extra,
        }),
        false,
      ],
    ]),
  ];

  it.each(cases)("%s: moved %p", (_label, makeEnv, moved) => {
    const env = { PATH: "/usr/bin", HOME: "/home/a", ...makeEnv() };
    const engine = applyClaudeKeyMove(env, step);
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
      CLAUDE_CONFIG_DIR: configDir(null),
      CLAUDE_CODE_USE_BEDROCK: "0",
      ANTHROPIC_API_KEY: KEY,
    };
    const engine = applyClaudeKeyMove(env, step);
    expect(engine.ANTHROPIC_API_KEY).toBeUndefined();
    expect(engine.CLAUDE_CODE_USE_BEDROCK).toBe("0");
  });

  it("does not change the env it was given", () => {
    const env = { CLAUDE_CONFIG_DIR: signedIn(), ANTHROPIC_API_KEY: KEY };
    const before = { ...env };
    applyClaudeKeyMove(env, step);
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
      const engine = applyClaudeKeyMove(env, { envFile: file });
      expect(engine).toEqual({
        PATH: "/usr/bin",
        CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
        ANTHROPIC_API_KEY: PROVIDER,
        CLAUDE_ENV_FILE: file,
      });
      // In the commands' shell, which starts on the engine env, the
      // variable keys win over the provider key.
      expect(
        sourced(file, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"], engine),
      ).toEqual({
        ANTHROPIC_API_KEY: KEY,
        ANTHROPIC_AUTH_TOKEN: "variable-token",
      });
    },
  );

  // Task 779d014d: the CLI's Bash child inherits the engine env, so the
  // provider key reaches the commands unless the file takes it out.
  it.each([
    ["beside a Claude sign-in", () => configDir(SIGN_IN)],
    ["with no Claude sign-in", () => configDir(null)],
  ] as const)(
    "%s, with no variable key, the commands do not get the provider key",
    (_label, folder) => {
      const file = envFile();
      const engine = applyClaudeKeyMove(
        { CLAUDE_CONFIG_DIR: folder(), [CLAUDE_PROVIDER_KEY_ENV]: PROVIDER },
        { envFile: file },
      );
      // The condition: the engine signs in with the provider key.
      expect(engine.ANTHROPIC_API_KEY).toBe(PROVIDER);
      expect(engine[CLAUDE_PROVIDER_KEY_ENV]).toBeUndefined();
      expect(
        sourced(file, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"], engine),
      ).toEqual({
        ANTHROPIC_API_KEY: "<unset>",
        ANTHROPIC_AUTH_TOKEN: "<unset>",
      });
    },
  );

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
      expect(applyClaudeKeyMove(env, {})).toEqual(expected);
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
    // The control: a variable key is not, beside the same sign-in or with
    // none.
    for (const folder of [signedIn, configDir(null)])
      expect(
        claudeKeyInEngine({
          CLAUDE_CONFIG_DIR: folder,
          ANTHROPIC_API_KEY: KEY,
        }),
      ).toBe(false);
    // Behind a base URL the engine keeps the variable key.
    expect(
      claudeKeyInEngine({
        CLAUDE_CONFIG_DIR: configDir(null),
        ANTHROPIC_API_KEY: KEY,
        ANTHROPIC_BASE_URL: "https://proxy.example.test",
      }),
    ).toBe(true);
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

  it("with no Claude sign-in, the key still reaches only the commands", () => {
    const file = envFile();
    const env = {
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: configDir(null),
      ANTHROPIC_API_KEY: KEY,
    };
    const engine = applyClaudeKeyMove(env, { envFile: file });
    expect(engine).toEqual({
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
      CLAUDE_ENV_FILE: file,
    });
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(KEY);
  });

  it("is written again at each spawn: a removed key leaves the commands", () => {
    const file = envFile();
    applyClaudeKeyMove(signedInEnv({ ANTHROPIC_API_KEY: KEY }), {
      envFile: file,
    });
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(KEY);
    const engine = applyClaudeKeyMove(signedInEnv(), { envFile: file });
    expect(engine.CLAUDE_ENV_FILE).toBe(file);
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(
      "<unset>",
    );
  });

  it("replaces the file whole: a reader that opened the old one reads it whole", () => {
    const file = envFile();
    applyClaudeKeyMove(signedInEnv({ ANTHROPIC_API_KEY: KEY }), {
      envFile: file,
    });
    const fd = openSync(file, "r");
    try {
      applyClaudeKeyMove(
        signedInEnv({ ANTHROPIC_API_KEY: "sk-ant-api03-second" }),
        { envFile: file },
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
    applyClaudeKeyMove(signedInEnv({ ANTHROPIC_API_KEY: KEY }), {
      envFile: file,
    });
    const keyOnly = {
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: configDir(null),
      ANTHROPIC_API_KEY: KEY,
      ANTHROPIC_BASE_URL: "https://proxy.example.test",
    };
    const engine = applyClaudeKeyMove(keyOnly, { envFile: file });
    expect(engine).toEqual({ ...keyOnly, CLAUDE_ENV_FILE: file });
    expect(sourced(file, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY).toBe(
      "<unset>",
    );
    // The commands keep the key the engine keeps: the file takes nothing
    // out.
    expect(sourced(file, ["ANTHROPIC_API_KEY"], engine).ANTHROPIC_API_KEY).toBe(
      KEY,
    );
  });
});
