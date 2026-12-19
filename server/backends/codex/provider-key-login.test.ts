// Task b34bf45c (GitHub #120): the only key Codex signs in with is the one
// set with "Use an API key" on the Codex card. The env builder puts it under
// CODEX_PROVIDER_KEY_ENV; the app-server client takes that name out of the
// spawn env and signs in with the key over JSON-RPC, on an app-server that
// keeps the login in memory only. A model key in the env (OPENAI_API_KEY,
// CODEX_API_KEY) signs nothing in: it stays in the env for the agent's
// commands. The card key wins over a stored sign-in and over the office
// sign-in. The sign-in card and the office usage probe never use the card key.
//
// The first block drives JsonRpcLiteClient against a fake app-server (a bun
// script that records its argv, which names its env holds, and every frame).
// The others run the bundled Codex app-server itself, against local endpoints
// only: account/read is local, and a turn goes to a fake Responses endpoint on
// 127.0.0.1 through the built-in OpenAI provider (openai_base_url), so a key
// Codex itself read from its env would show there.
import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { JsonRpcLiteClient } from "./client.ts";
import { CodexAccountClient } from "./account.ts";
import { CODEX_PROVIDER_KEY_ENV } from "./engine-env.ts";
import { prepareCodexSafetyHookArtifact } from "./safety-hook-install.ts";
import { codexOfficeProbe } from "../../office-usage.ts";
import type { OfficeAuth, OfficeCodexTokens } from "../../office-login-sync.ts";

const CARD = "sk-test-cardkey-0123456789abcdef";
const VARIABLE = "sk-test-variable-fedcba9876543210";
const CODEX_VARIABLE = "sk-test-codexvar-0011223344556677";
const PRIVATE = CODEX_PROVIDER_KEY_ENV;
const INIT = {
  clientInfo: { name: "isomux", version: "1", title: null },
  capabilities: {
    experimentalApi: true,
    requestAttestation: false,
    optOutNotificationMethods: null,
  },
} as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

// A fake app-server: answers initialize at once and account/login/start
// after LOGIN_DELAY_MS, with an error that echoes the key when LOGIN_FAILS.
// It records whether its env holds the private name, and the model keys it
// holds (the values reach its commands).
function fakeAppServer(dir: string): string {
  const bin = join(dir, "fake-app-server.ts");
  writeFileSync(
    bin,
    `#!/usr/bin/env bun
import { appendFileSync, writeFileSync } from "fs";
writeFileSync(process.env.ARGV_FILE!, JSON.stringify(process.argv.slice(2)));
writeFileSync(process.env.ENV_FILE!, JSON.stringify({
  privateName: ${JSON.stringify(PRIVATE)} in process.env,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null,
  CODEX_API_KEY: process.env.CODEX_API_KEY ?? null,
}));
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\\n");
let buf = "";
for await (const chunk of Bun.stdin.stream()) {
  buf += new TextDecoder().decode(chunk);
  let nl: number;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    appendFileSync(process.env.FRAMES_FILE!, line + "\\n");
    if (msg.method === "initialize")
      send({ id: msg.id, result: { userAgent: "fake" } });
    else if (msg.method === "account/login/start")
      setTimeout(() => {
        if (process.env.LOGIN_FAILS)
          send({ id: msg.id, error: { code: -32600, message: "refused " + msg.params.apiKey } });
        else send({ id: msg.id, result: { type: msg.params.type } });
      }, Number(process.env.LOGIN_DELAY_MS ?? 0));
    else if (msg.id !== undefined) send({ id: msg.id, result: {} });
  }
}
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

const OFFICE_TOKENS: OfficeCodexTokens = {
  accessToken: "office-access-token",
  chatgptAccountId: "acct-office",
  chatgptPlanType: "plus",
};

// An office sign-in: a ChatGPT one, or none (tokens() rejects, as for an
// office with no ChatGPT sign-in). Counts the token reads.
function officeAuth(signedIn: boolean): OfficeAuth & { reads: number } {
  const auth = {
    reads: 0,
    tokens: async () => {
      auth.reads++;
      if (!signedIn) throw new Error("the office has no ChatGPT sign-in");
      return OFFICE_TOKENS;
    },
    refresh: async () => OFFICE_TOKENS,
  };
  return auth;
}

interface Frame {
  method?: string;
  params?: unknown;
}

async function run(
  env: Record<string, string | undefined>,
  opts: {
    providerKeyLogin?: boolean;
    loginFails?: boolean;
    officeAuth?: OfficeAuth;
  } = {},
) {
  const dir = tempDir("codex-key-login-");
  const argvFile = join(dir, "argv.json");
  const envFile = join(dir, "env.json");
  const framesFile = join(dir, "frames");
  writeFileSync(framesFile, "");
  const client = new JsonRpcLiteClient({
    codexBin: fakeAppServer(dir),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CODEX_HOME: join(dir, "codex-home"),
      ARGV_FILE: argvFile,
      ENV_FILE: envFile,
      FRAMES_FILE: framesFile,
      LOGIN_DELAY_MS: "300",
      ...(opts.loginFails ? { LOGIN_FAILS: "1" } : {}),
      ...env,
    },
    skipSafetyPreflightForTestProbe: true,
    ...(opts.providerKeyLogin === undefined
      ? {}
      : { providerKeyLogin: opts.providerKeyLogin }),
    ...(opts.officeAuth ? { officeAuth: opts.officeAuth } : {}),
  });
  const begin = performance.now();
  let failure: unknown;
  try {
    await client.start();
    await client.initialize(INIT);
  } catch (err) {
    failure = err;
  }
  const elapsed = performance.now() - begin;
  // The initialized notification is fire-and-forget: let the fake record it
  // before the close kills it.
  for (let i = 0; i < 100; i++) {
    if (readFileSync(framesFile, "utf8").includes('"initialized"')) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  await client.close();
  const argv = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
  const spawnEnv = JSON.parse(readFileSync(envFile, "utf8")) as {
    privateName: boolean;
    OPENAI_API_KEY: string | null;
    CODEX_API_KEY: string | null;
  };
  const frames = readFileSync(framesFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Frame);
  return { argv, spawnEnv, frames, elapsed, failure };
}

// The pair that keeps the login out of CODEX_HOME, whatever its quoting.
const ephemeral = (argv: string[]) =>
  argv.some(
    (arg, i) =>
      argv[i - 1] === "-c" &&
      arg.includes("cli_auth_credentials_store") &&
      arg.includes("ephemeral"),
  );
const methods = (frames: Frame[]) => frames.map((f) => f.method);
const logins = (frames: Frame[]) =>
  frames.filter((f) => f.method === "account/login/start").map((f) => f.params);

describe("JsonRpcLiteClient and the Codex card key", () => {
  it("a card key: a memory-only login store, a login with the key before initialize returns, and the private name out of the app-server's env", async () => {
    const r = await run({ [PRIVATE]: CARD });
    expect(r.failure).toBeUndefined();
    expect(ephemeral(r.argv)).toBe(true);
    expect(r.argv.join(" ").includes(CARD)).toBe(false);
    expect(methods(r.frames)).toEqual([
      "initialize",
      "initialized",
      "account/login/start",
    ]);
    expect(logins(r.frames)).toEqual([{ type: "apiKey", apiKey: CARD }]);
    // initialize() waits for the login's answer (300 ms in the fake).
    expect(r.elapsed).toBeGreaterThanOrEqual(250);
    expect(r.spawnEnv.privateName).toBe(false);
  }, 15_000);

  it("a card key next to model keys in the env: the login takes the card key, and the env keys stay for commands", async () => {
    const r = await run({
      [PRIVATE]: CARD,
      OPENAI_API_KEY: VARIABLE,
      CODEX_API_KEY: CODEX_VARIABLE,
    });
    expect(r.failure).toBeUndefined();
    expect(logins(r.frames)).toEqual([{ type: "apiKey", apiKey: CARD }]);
    expect(r.spawnEnv).toEqual({
      privateName: false,
      OPENAI_API_KEY: VARIABLE,
      CODEX_API_KEY: CODEX_VARIABLE,
    });
  }, 15_000);

  for (const [name, env, providerKeyLogin] of [
    ["OPENAI_API_KEY alone", { OPENAI_API_KEY: VARIABLE }, undefined],
    ["CODEX_API_KEY alone", { CODEX_API_KEY: CODEX_VARIABLE }, undefined],
    [
      "both env keys",
      { OPENAI_API_KEY: VARIABLE, CODEX_API_KEY: CODEX_VARIABLE },
      undefined,
    ],
    ["no key", {}, undefined],
    ["an empty card key", { [PRIVATE]: "" }, undefined],
    ["a card key, opted out", { [PRIVATE]: CARD }, false],
  ] as const) {
    it(`${name}: the stored sign-in, with no login and no memory-only store`, async () => {
      const r = await run(env, { providerKeyLogin });
      expect(r.failure).toBeUndefined();
      expect(ephemeral(r.argv)).toBe(false);
      expect(methods(r.frames)).toEqual(["initialize", "initialized"]);
      // An opted-out client drops the private name too.
      expect(r.spawnEnv.privateName).toBe(false);
    }, 15_000);
  }

  it("a refused card key fails initialize, and the message does not carry the key", async () => {
    const r = await run({ [PRIVATE]: CARD }, { loginFails: true });
    expect(r.failure).toBeInstanceOf(Error);
    expect((r.failure as Error).message.includes(CARD)).toBe(false);
    expect(methods(r.frames)).toContain("account/login/start");
  }, 15_000);

  it("on the office sign-in, a card key wins: the office tokens are never read", async () => {
    const auth = officeAuth(true);
    const r = await run({ [PRIVATE]: CARD }, { officeAuth: auth });
    expect(r.failure).toBeUndefined();
    expect(ephemeral(r.argv)).toBe(true);
    expect(logins(r.frames)).toEqual([{ type: "apiKey", apiKey: CARD }]);
    expect(auth.reads).toBe(0);
  }, 15_000);

  it("on the office sign-in with no card key, the office tokens log in (the control)", async () => {
    const auth = officeAuth(true);
    const r = await run({ OPENAI_API_KEY: VARIABLE }, { officeAuth: auth });
    expect(r.failure).toBeUndefined();
    expect(logins(r.frames)).toEqual([
      { type: "chatgptAuthTokens", ...OFFICE_TOKENS },
    ]);
  }, 15_000);

  it("an office with no ChatGPT sign-in and OPENAI_API_KEY in the env: no login, Codex runs signed out", async () => {
    const auth = officeAuth(false);
    const r = await run({ OPENAI_API_KEY: VARIABLE }, { officeAuth: auth });
    expect(r.failure).toBeUndefined();
    // The enabling condition: the client asked the office first.
    expect(auth.reads).toBe(1);
    expect(methods(r.frames)).toEqual(["initialize", "initialized"]);
  }, 15_000);
});

describe("the bundled Codex app-server and an empty CODEX_HOME", () => {
  async function accountType(
    env: Record<string, string | undefined>,
  ): Promise<string | null> {
    // A fresh state root has no golden copy of the safety hook, and a
    // process that did not prepare one refuses to start Codex.
    await prepareCodexSafetyHookArtifact();
    const session = new JsonRpcLiteClient({ env });
    try {
      await session.start();
      await session.initialize(INIT);
      const read = await session.request<{ account: { type: string } | null }>(
        "account/read",
        { refreshToken: false },
      );
      return read.account?.type ?? null;
    } finally {
      await session.close();
    }
  }

  it("OPENAI_API_KEY and CODEX_API_KEY in the env sign nothing in", async () => {
    const home = tempDir("codex-key-login-home-");
    expect(
      await accountType({
        ...process.env,
        CODEX_HOME: home,
        OPENAI_API_KEY: VARIABLE,
        CODEX_API_KEY: CODEX_VARIABLE,
      }),
    ).toBeNull();
    expect(existsSync(join(home, "auth.json"))).toBe(false);
  }, 60_000);

  it("a session client is signed in with the card key; the sign-in card and the office usage probe are not", async () => {
    const homeEnv = {
      ...process.env,
      CODEX_HOME: tempDir("codex-key-login-home-"),
      [PRIVATE]: CARD,
    };
    expect(await accountType(homeEnv)).toBe("apiKey");
    // Nothing was stored: the card and the office usage probe on the same
    // home read the stored sign-in, not the key, and see none.
    expect(existsSync(join(homeEnv.CODEX_HOME, "auth.json"))).toBe(false);
    const card = new CodexAccountClient(homeEnv);
    try {
      await card.start();
      expect(await card.read()).toEqual({ connected: false });
    } finally {
      await card.close();
    }
    const probe = codexOfficeProbe(homeEnv);
    try {
      expect(await probe.read()).toEqual({ kind: "signed_out" });
    } finally {
      probe.close();
    }
  }, 60_000);
});

// Which credential a turn bills: the bundled app-server sends one turn to a
// fake Responses endpoint through the built-in OpenAI provider, which
// records every Authorization header and fails the turn. A ChatGPT sign-in
// cannot be stored offline (Codex checks it with chatgpt.com), so an
// auth.json from `codex login --with-api-key` with its own key stands in:
// any auth.json is a stored sign-in.
describe("the bundled Codex app-server, the built-in OpenAI provider and a turn", () => {
  const STORED = "sk-test-stored-a1b2c3d4e5f60718";

  async function bearersOfOneTurn(
    env: Record<string, string>,
    stored: boolean,
  ): Promise<{ bearers: string[]; storedAfter: string | null }> {
    const bearers: string[] = [];
    const mock = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const auth = req.headers.get("authorization");
        if (auth) bearers.push(auth);
        return new Response("{}", { status: 400 });
      },
    });
    const home = tempDir("codex-key-login-turn-");
    writeFileSync(
      join(home, "config.toml"),
      [`openai_base_url = "http://127.0.0.1:${mock.port}/v1"`, ""].join("\n"),
    );
    const storedText = JSON.stringify({
      auth_mode: "apikey",
      OPENAI_API_KEY: STORED,
    });
    if (stored) writeFileSync(join(home, "auth.json"), storedText);
    await prepareCodexSafetyHookArtifact();
    const client = new JsonRpcLiteClient({
      env: {
        ...process.env,
        CODEX_HOME: home,
        ...env,
      },
      // The safety hook would rewrite this config.toml; no tool runs here.
      skipSafetyPreflightForTestProbe: true,
    });
    let turnEnded!: () => void;
    const ended = new Promise<void>((r) => (turnEnded = r));
    client.onNotification((n) => {
      if (n.method === "turn/completed" || n.method === "error") turnEnded();
    });
    try {
      await client.start();
      await client.initialize(INIT);
      const started = await client.request<{ thread: { id: string } }>(
        "thread/start",
        { cwd: home },
      );
      await client.request("turn/start", {
        threadId: started.thread.id,
        input: [{ type: "text", text: "hi", text_elements: [] }],
      });
      // The turn ends: a request reached the endpoint, or Codex refused it.
      await Promise.race([ended, new Promise((r) => setTimeout(r, 20_000))]);
    } finally {
      await client.close();
      await mock.stop(true);
    }
    const authPath = join(home, "auth.json");
    return {
      bearers,
      storedAfter: existsSync(authPath) ? readFileSync(authPath, "utf8") : null,
    };
  }

  it("a stored sign-in and a card key: the turn bills the card key, and the stored sign-in is left as it was", async () => {
    const r = await bearersOfOneTurn({ [PRIVATE]: CARD }, true);
    expect(r.bearers.length).toBeGreaterThan(0);
    expect([...new Set(r.bearers)]).toEqual([`Bearer ${CARD}`]);
    expect(r.storedAfter).toBe(
      JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: STORED }),
    );
  }, 60_000);

  it("no stored sign-in and a card key: the turn bills the card key (the control for the case below)", async () => {
    const r = await bearersOfOneTurn(
      { [PRIVATE]: CARD, OPENAI_API_KEY: VARIABLE },
      false,
    );
    expect(r.bearers.length).toBeGreaterThan(0);
    expect([...new Set(r.bearers)]).toEqual([`Bearer ${CARD}`]);
    expect(r.storedAfter).toBeNull();
  }, 60_000);

  it("no stored sign-in and only env keys: no request carries either key", async () => {
    const r = await bearersOfOneTurn(
      { OPENAI_API_KEY: VARIABLE, CODEX_API_KEY: CODEX_VARIABLE },
      false,
    );
    const carried = r.bearers.filter(
      (b) => b.includes(VARIABLE) || b.includes(CODEX_VARIABLE),
    );
    expect(carried).toEqual([]);
    expect(r.storedAfter).toBeNull();
  }, 60_000);
});
