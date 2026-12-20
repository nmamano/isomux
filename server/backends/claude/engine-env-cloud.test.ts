// Task e1aabe70: the spawn step of a Claude cloud route. The env builder
// puts the engine's cloud credentials under a private name, as JSON
// (env-loader.ts). The move gives the engine exactly those values for every
// credential name the CLI reads (a name absent from the JSON is unset in
// the engine), and gives the agent's commands back, through the env file,
// the value each name had in the env (a variable, or the server's). A
// Vertex service account key goes to a private file of the agent's, which
// the next spawn without one removes; the engine's
// GOOGLE_APPLICATION_CREDENTIALS names that file.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  applyClaudeKeyMove,
  CLAUDE_CLOUD_CREDENTIAL_NAMES,
  CLAUDE_CLOUD_CREDENTIALS_ENV,
  claudeEngineEnvForReaders,
  claudeEnvFilePath,
  claudeVertexKeyFilePath,
  removeClaudeVertexKeyFile,
  type ClaudeCloudCredentials,
} from "./engine-env.ts";

type Env = Record<string, string | undefined>;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-engine-cloud-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const root = () => join(dir, "agent-root");
const envFile = () => claudeEnvFilePath(root(), "agent-c1");
const keyFile = () => claudeVertexKeyFilePath(root(), "agent-c1");
const step = () => ({ envFile: envFile(), vertexKeyFile: keyFile() });

const SA_JSON = JSON.stringify({
  type: "service_account",
  project_id: "proj-test-1",
  private_key:
    "-----BEGIN PRIVATE KEY-----\nMIIfakeMove\n-----END PRIVATE KEY-----\n",
  client_email: "agents@proj-test-1.iam.gserviceaccount.com",
});

const withCredentials = (env: Env, credentials: ClaudeCloudCredentials) => ({
  ...env,
  [CLAUDE_CLOUD_CREDENTIALS_ENV]: JSON.stringify(credentials),
});

// Runs the env file in a bash started on the engine env, as the CLI's Bash
// child is, and returns each name's value after it, or "<unset>".
function sourced(
  file: string,
  names: readonly string[],
  engine: Env,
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

const UNSET = "<unset>";
const of = (env: Env, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, env[name] ?? UNSET]));

describe("the move of a cloud route's credentials", () => {
  // Each credential name, per property: in the env and in the JSON (the
  // engine gets the JSON's value, the commands the env's), in the env only
  // (the engine loses it), in the JSON only (the commands lose it), in
  // neither.
  // MUTANTS: the move keeps an env value the JSON does not name; the env
  // file covers only some names; the commands get the JSON's value.
  it("the engine gets exactly the JSON's credentials; the commands get the env's", () => {
    const names = CLAUDE_CLOUD_CREDENTIAL_NAMES;
    const env: Env = { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1" };
    const credentials: ClaudeCloudCredentials = { env: {} };
    names.forEach((name, i) => {
      if (i % 4 === 0 || i % 4 === 1) env[name] = `commands-${name}`;
      if (i % 4 === 0 || i % 4 === 2) credentials.env[name] = `engine-${name}`;
    });
    const engine = applyClaudeKeyMove(
      withCredentials(env, credentials),
      step(),
    );
    expect(of(engine, names)).toEqual(
      Object.fromEntries(
        names.map((name) => [name, credentials.env[name] ?? UNSET]),
      ),
    );
    expect(engine[CLAUDE_CLOUD_CREDENTIALS_ENV]).toBeUndefined();
    expect(engine.CLAUDE_ENV_FILE).toBe(envFile());
    expect(sourced(envFile(), names, engine)).toEqual(of(env, names));
    expect(statSync(envFile()).mode & 0o777).toBe(0o600);
  });

  it("leaves the selection and the other names as they are", () => {
    const env: Env = {
      PATH: "/usr/bin",
      CLAUDE_CODE_USE_BEDROCK: "1",
      AWS_REGION: "us-west-2",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "pinned-model",
      HOME: "/home/agent",
    };
    const engine = applyClaudeKeyMove(
      withCredentials(env, { env: { AWS_BEARER_TOKEN_BEDROCK: "ABSKtoken" } }),
      step(),
    );
    const rest = { ...engine };
    delete rest.CLAUDE_ENV_FILE;
    expect(rest).toEqual({ ...env, AWS_BEARER_TOKEN_BEDROCK: "ABSKtoken" });
  });

  // The control: no private name, no cloud move.
  it("with no private name the credential names stay in the engine", () => {
    const env: Env = {
      PATH: "/usr/bin",
      AWS_ACCESS_KEY_ID: "AKIAVARIABLE0001",
    };
    const engine = applyClaudeKeyMove(env, step());
    expect(engine.AWS_ACCESS_KEY_ID).toBe("AKIAVARIABLE0001");
  });

  // MUTANT: a reader's move writes files.
  it("the readers see the engine's env, and no file is written for them", () => {
    const env = withCredentials(
      {
        PATH: "/usr/bin",
        CLAUDE_CODE_USE_VERTEX: "1",
        GOOGLE_APPLICATION_CREDENTIALS: "/home/a/k.json",
      },
      { env: {}, vertexKeyJson: SA_JSON },
    );
    const engine = claudeEngineEnvForReaders(env);
    expect(engine[CLAUDE_CLOUD_CREDENTIALS_ENV]).toBeUndefined();
    expect(engine.CLAUDE_CODE_USE_VERTEX).toBe("1");
    expect(JSON.stringify(engine).includes("MIIfakeMove")).toBe(false);
    expect(existsSync(root())).toBe(false);
  });
});

describe("the Vertex key file", () => {
  // MUTANT: with no key file the move drops the key, and the engine falls
  // back to the machine's Google credentials.
  it("a Vertex key with no key file is refused, not dropped", () => {
    const env = withCredentials(
      { PATH: "/usr/bin", CLAUDE_CODE_USE_VERTEX: "1" },
      { env: {}, vertexKeyJson: SA_JSON },
    );
    expect(() => applyClaudeKeyMove(env, { envFile: envFile() })).toThrow();
  });

  it("is beside the env file, one per agent, and not the env file", () => {
    const a = claudeVertexKeyFilePath(root(), "agent-a1");
    expect(dirname(a)).toBe(dirname(claudeEnvFilePath(root(), "agent-a1")));
    expect(a).not.toBe(claudeEnvFilePath(root(), "agent-a1"));
    expect(a).not.toBe(claudeVertexKeyFilePath(root(), "agent-a2"));
    // A schedule run's stream id is not a plain file name: it is hashed,
    // and stays in the folder.
    const run = claudeVertexKeyFilePath(root(), "run:a1/../../x");
    expect(dirname(run)).toBe(dirname(a));
  });

  // MUTANTS: the file is written with the default mode; the engine's
  // GOOGLE_APPLICATION_CREDENTIALS keeps the variable's path; the commands
  // get the key file's path.
  it("a service account key: written private, named to the engine; the commands keep their own path", () => {
    const env: Env = {
      PATH: "/usr/bin",
      CLAUDE_CODE_USE_VERTEX: "1",
      GOOGLE_APPLICATION_CREDENTIALS: "/home/a/gcloud-for-commands.json",
    };
    const engine = applyClaudeKeyMove(
      withCredentials(env, { env: {}, vertexKeyJson: SA_JSON }),
      step(),
    );
    expect(engine.GOOGLE_APPLICATION_CREDENTIALS).toBe(keyFile());
    expect(readFileSync(keyFile(), "utf8")).toBe(SA_JSON);
    expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(keyFile())).mode & 0o777).toBe(0o700);
    expect(
      sourced(envFile(), ["GOOGLE_APPLICATION_CREDENTIALS"], engine),
    ).toEqual({
      GOOGLE_APPLICATION_CREDENTIALS: "/home/a/gcloud-for-commands.json",
    });
    // No temp file stays in the folder.
    expect(
      readdirSync(dirname(keyFile())).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
  });

  // MUTANT: the spawn removes the file only when another key comes.
  it("each spawn without a service account key removes the agent's key file", () => {
    const vertex = withCredentials(
      { PATH: "/usr/bin", CLAUDE_CODE_USE_VERTEX: "1" },
      { env: {}, vertexKeyJson: SA_JSON },
    );
    for (const next of [
      // Vertex with no key.
      withCredentials(
        { PATH: "/usr/bin", CLAUDE_CODE_USE_VERTEX: "1" },
        { env: {} },
      ),
      // Bedrock.
      withCredentials(
        { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1" },
        { env: { AWS_BEARER_TOKEN_BEDROCK: "ABSKtoken" } },
      ),
      // No cloud.
      { PATH: "/usr/bin" },
    ]) {
      applyClaudeKeyMove(vertex, step());
      expect(existsSync(keyFile())).toBe(true);
      const engine = applyClaudeKeyMove(next, step());
      expect(existsSync(keyFile())).toBe(false);
      expect(engine.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    }
  });

  it("the remove is quiet when the file is gone", () => {
    mkdirSync(dirname(keyFile()), { recursive: true });
    writeFileSync(keyFile(), SA_JSON);
    removeClaudeVertexKeyFile(keyFile());
    expect(existsSync(keyFile())).toBe(false);
    // A second remove is quiet: a throw fails the case.
    removeClaudeVertexKeyFile(keyFile());
  });
});
