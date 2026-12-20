// Task e1aabe70: "Use Amazon Bedrock" and "Use Google Vertex AI" on the
// Claude card of Model providers. Variables never select a cloud: the
// CLAUDE_CODE_USE_BEDROCK / CLAUDE_CODE_USE_VERTEX switches of the office and
// member variables and secrets are dropped, and the server's own env stays
// the lowest layer. An entry has its own store (not a variable). Its
// selection (switch, region, project) goes into every env of the scope it
// applies to; its credential goes only into a Claude engine env, under a
// private name, as JSON. With a cloud route (an entry, or the base env's
// own switch) the engine's credential comes from the entry or from the base
// env, never from a variable. A member's own route wins over the office's,
// as the API key does. A personal save turns the member's personal scope on
// as a key save does, and a personal remove turns it off only when no key
// and no entry is left.
//
// Seam: startTestServer() with fake Claude and Codex account clients (a
// folder is signed in exactly when its .credentials.json is there) and the
// harness's fake engine, which gets each session's env before the spawn
// step. Zero LLM. The spawn step (engine-env.ts) has its own tests
// (engine-env-cloud.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { officeAuditStore } from "../audit-store.ts";
import { claudeProviderId } from "../backends/claude-install-check.ts";
import {
  CLAUDE_CLOUD_CREDENTIAL_NAMES,
  CLAUDE_CLOUD_CREDENTIALS_ENV,
  claudeVertexKeyFilePath,
  type ClaudeCloudCredentials,
} from "../backends/claude/engine-env.ts";
import { hostFor } from "../member-hosts.ts";
import {
  claudeCloudEntryPath,
  claudeCloudEntryProblem,
  readClaudeCloudEntry,
  removeClaudeCloudEntry,
  saveClaudeCloudEntry,
} from "../claude-cloud-entries.ts";
import {
  buildEnvForUserId,
  envSourceForUserId,
  setSecretEnvironmentProvider,
} from "../env-loader.ts";
import { removeProviderApiKey } from "../provider-api-keys.ts";
import {
  activatePersonalProvider,
  personalProviderActivation,
  personalProviderHome,
  removePersonalProviderHomes,
  sweepPersonalProviderHomes,
} from "../provider-homes.ts";
import { getUserByName } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import type {
  ClaudeCloudEntry,
  ProviderAccountWire,
} from "../../shared/types.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
  // The store is under the suite's state root, shared by every case.
  removeClaudeCloudEntry({ office: true });
  removeProviderApiKey("claude", { office: true });
});

const PRIVATE = CLAUDE_CLOUD_CREDENTIALS_ENV;
const BEDROCK_API_KEY = "ABSKQmVkcm9ja0FQSUtleS1lbnRyeS0wMDAx";
const ENTRY_KEY_ID = "AKIAENTRY0000000001";
const ENTRY_SECRET = "entry/secret+access0001";
const SA_PRIVATE_KEY =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANfakeServiceAccountKey0001\n-----END PRIVATE KEY-----\n";
const SA_JSON = JSON.stringify({
  type: "service_account",
  project_id: "proj-test-1",
  private_key_id: "0123456789abcdef",
  private_key: SA_PRIVATE_KEY,
  client_email: "agents@proj-test-1.iam.gserviceaccount.com",
  client_id: "100000000000000000001",
});

const BEDROCK_KEY: ClaudeCloudEntry = {
  cloud: "bedrock",
  region: "us-west-2",
  credential: { kind: "bedrock_api_key", apiKey: BEDROCK_API_KEY },
};
const BEDROCK_ACCESS: ClaudeCloudEntry = {
  cloud: "bedrock",
  region: "eu-central-1",
  credential: {
    kind: "access_key",
    accessKeyId: ENTRY_KEY_ID,
    secretAccessKey: ENTRY_SECRET,
  },
};
const BEDROCK_MACHINE: ClaudeCloudEntry = {
  cloud: "bedrock",
  region: "us-east-1",
  credential: { kind: "machine" },
};
const VERTEX_KEY: ClaudeCloudEntry = {
  cloud: "vertex",
  projectId: "proj-test-1",
  region: "global",
  credential: { kind: "service_account", json: SA_JSON },
};
const VERTEX_MACHINE: ClaudeCloudEntry = {
  cloud: "vertex",
  projectId: "proj-test-2",
  region: "us-east5",
  credential: { kind: "machine" },
};
// Every credential an entry above holds.
const SECRETS = [BEDROCK_API_KEY, ENTRY_SECRET, SA_PRIVATE_KEY, "MIIEvQIBADAN"];

interface Res {
  status: number;
  body: Record<string, unknown> | null;
  text: string;
}

async function call(
  srv: TestServer,
  method: "GET" | "POST" | "PUT",
  path: string,
  session: string,
  body?: unknown,
): Promise<Res> {
  const response = await srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    rawSessionId: session,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // An empty answer.
  }
  return { status: response.status, body: parsed, text };
}

const errorCode = (r: Res) =>
  (r.body?.error as { code?: string } | undefined)?.code;

const credentials = (dir: string) => join(dir, ".credentials.json");
function signIn(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    credentials(dir),
    JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r" } }),
  );
}

// Owner Morgan, members Alice and Bob.
async function office() {
  const srv = await startTestServer({
    startServer: {
      createClaudeAccountClient: (env) => {
        const dir = env?.CLAUDE_CONFIG_DIR ?? "";
        return {
          start: async () => {},
          login: async () => ({ authUrl: "https://claude.test/oauth" }),
          submitCode: async () => {},
          waitForCompletion: () => new Promise(() => {}),
          read: async () =>
            dir && existsSync(credentials(dir))
              ? { connected: true, label: "someone@example.com" }
              : { connected: false },
          close: async () => {},
        } as never;
      },
      createCodexAccountClient: () =>
        ({
          start: async () => {},
          login: async () => ({ loginId: "l", authUrl: "https://x.test/" }),
          waitForCompletion: () => new Promise(() => {}),
          cancel: async () => {},
          logout: async () => {},
          read: async () => ({ connected: false }),
          close: async () => {},
        }) as never,
    },
  });
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const alice = await srv.seedMember("Alice");
  const bob = await srv.seedMember("Bob");
  const id = (u: { username: string }) => getUserByName(u.username)!.id;
  return {
    srv,
    morgan,
    alice,
    bob,
    morganId: id(morgan),
    aliceId: id(alice),
    bobId: id(bob),
  };
}
type Office = Awaited<ReturnType<typeof office>>;

const ME = "/api/me/provider-accounts";
const memberBase = (username: string) =>
  `/api/users/${encodeURIComponent(username)}/provider-accounts`;

const claudeWire = (
  res: Res,
  scope: "personal" | "office",
): ProviderAccountWire | undefined =>
  (res.body?.accounts as ProviderAccountWire[] | undefined)?.find(
    (a) => a.provider === "claude" && a.scope === scope,
  );

// A variable through the Variables routes (204).
async function officeVariable(o: Office, name: string, value: string) {
  const r = await call(
    o.srv,
    "PUT",
    `/api/office/env/${name}`,
    o.morgan.rawSessionId,
    { value },
  );
  expect({ name, status: r.status }).toEqual({ name, status: 204 });
}
async function memberVariable(
  o: Office,
  who: { username: string; rawSessionId: string },
  name: string,
  value: string,
) {
  const r = await call(
    o.srv,
    "PUT",
    `/api/users/${encodeURIComponent(who.username)}/env/${name}`,
    who.rawSessionId,
    { value },
  );
  expect({ name, status: r.status }).toEqual({ name, status: 204 });
}

// A fixed base, so the server's own process env does not take part.
const BASE = { PATH: "/usr/bin" };
const claudeEnv = (userId: string, base: Record<string, string> = BASE) =>
  buildEnvForUserId(userId, { ...base }, { provider: "claude" }) ?? {};
const plainEnv = (userId: string, base: Record<string, string> = BASE) =>
  buildEnvForUserId(userId, { ...base }) ?? {};
const cloudCredentials = (
  env: Record<string, string | undefined>,
): ClaudeCloudCredentials | undefined =>
  env[PRIVATE] === undefined
    ? undefined
    : (JSON.parse(env[PRIVATE]!) as ClaudeCloudCredentials);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

async function spawnAgent(
  srv: TestServer,
  name: string,
  userId: string,
): Promise<string> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
    undefined,
    userId,
  );
  if (!info) throw new Error("spawn failed");
  return info.id;
}

function live(srv: TestServer, id: string): boolean {
  const agent = srv.agentManager.getAgent(id);
  return (
    srv.agentManager.getCurrentSessionId(id) !== null &&
    agent?.dormant !== true &&
    (agent?.state === "idle" || agent?.state === "waiting_for_response")
  );
}

// A turn, to its end; the session it ran in.
async function wake(srv: TestServer, id: string) {
  const result = srv.agentManager.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text: "wake",
  });
  if (!result.ok) throw new Error("enqueue failed");
  await waitUntil(() => live(srv, id), "agent live");
  return srv.fakeBackend.sessionForAgent(id)!;
}

const released = (srv: TestServer, id: string) =>
  srv.agentManager.getAgent(id)?.dormant === true;

// ---------------------------------------------------------------------------

describe("the store", () => {
  // MUTANTS: the file is written with the default mode; the office and a
  // member share one path; remove leaves the file.
  it("keeps each entry in a private file, replaces it, and removes it", () => {
    const owner = { userId: "u-cloud-store" };
    saveClaudeCloudEntry(owner, BEDROCK_KEY);
    const path = claudeCloudEntryPath(owner);
    expect(readClaudeCloudEntry(owner)).toEqual(BEDROCK_KEY);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(claudeCloudEntryPath({ office: true })).not.toBe(path);
    expect(readClaudeCloudEntry({ office: true })).toBeNull();

    saveClaudeCloudEntry(owner, VERTEX_KEY);
    expect(readClaudeCloudEntry(owner)).toEqual(VERTEX_KEY);
    expect(removeClaudeCloudEntry(owner)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(readClaudeCloudEntry(owner)).toBeNull();
    expect(removeClaudeCloudEntry(owner)).toBe(false);
  });

  it.each([
    ["Bedrock with a Bedrock API key", BEDROCK_KEY],
    ["Bedrock with an access key", BEDROCK_ACCESS],
    ["Bedrock with no key", BEDROCK_MACHINE],
    ["Vertex with a service account key", VERTEX_KEY],
    ["Vertex with no key", VERTEX_MACHINE],
    [
      "a Bedrock API key of 8192 characters",
      {
        ...BEDROCK_KEY,
        credential: { kind: "bedrock_api_key", apiKey: "k".repeat(8192) },
      },
    ],
    ["Vertex in a named region", { ...VERTEX_MACHINE, region: "europe-west1" }],
  ] as const)("takes %s", (_label, entry) => {
    expect(claudeCloudEntryProblem(entry)).toBeNull();
  });

  const SA = JSON.parse(SA_JSON) as Record<string, unknown>;
  const withoutKey = (name: string) => {
    const copy = { ...SA };
    delete copy[name];
    return JSON.stringify(copy);
  };
  const vertexJson = (json: string) => ({
    ...VERTEX_KEY,
    credential: { kind: "service_account", json },
  });
  const bedrockCredential = (credential: unknown) => ({
    ...BEDROCK_KEY,
    credential,
  });
  // Per property of an entry: the cloud, each field's rule, the credential
  // kinds of each cloud, and no field the store does not know.
  it.each([
    ["no entry", null],
    ["a string", "bedrock"],
    ["an array", [BEDROCK_KEY]],
    ["another cloud", { ...BEDROCK_KEY, cloud: "foundry" }],
    ["no region", { cloud: "bedrock", credential: { kind: "machine" } }],
    ["an empty region", { ...BEDROCK_MACHINE, region: "" }],
    ["a region with a space", { ...BEDROCK_MACHINE, region: "us west-2" }],
    ["a region with a slash", { ...BEDROCK_MACHINE, region: "us-west-2/x" }],
    ["a field the store does not know", { ...BEDROCK_MACHINE, extra: "x" }],
    [
      "a session token (temporary keys expire)",
      bedrockCredential({
        kind: "access_key",
        accessKeyId: ENTRY_KEY_ID,
        secretAccessKey: ENTRY_SECRET,
        sessionToken: "IQoJb3JpZ2luX2VjEXAMPLE",
      }),
    ],
    ["an unknown credential kind", bedrockCredential({ kind: "profile" })],
    [
      "a path on no key (no path is read from an entry)",
      bedrockCredential({ kind: "machine", path: "/home/x/.aws" }),
    ],
    [
      "an empty Bedrock API key",
      bedrockCredential({ kind: "bedrock_api_key", apiKey: "" }),
    ],
    [
      "a Bedrock API key with a space",
      bedrockCredential({ kind: "bedrock_api_key", apiKey: "ABSK a" }),
    ],
    [
      "a Bedrock API key of 8193 characters",
      bedrockCredential({ kind: "bedrock_api_key", apiKey: "k".repeat(8193) }),
    ],
    [
      "a lowercase access key id",
      bedrockCredential({
        kind: "access_key",
        accessKeyId: "akiaentry0000000001",
        secretAccessKey: ENTRY_SECRET,
      }),
    ],
    [
      "a short access key id",
      bedrockCredential({
        kind: "access_key",
        accessKeyId: "AKIA0000000",
        secretAccessKey: ENTRY_SECRET,
      }),
    ],
    [
      "a secret access key with a newline",
      bedrockCredential({
        kind: "access_key",
        accessKeyId: ENTRY_KEY_ID,
        secretAccessKey: "entry\nsecret",
      }),
    ],
    [
      "an access key with no secret",
      bedrockCredential({ kind: "access_key", accessKeyId: ENTRY_KEY_ID }),
    ],
    [
      "a service account key on Bedrock",
      bedrockCredential({ kind: "service_account", json: SA_JSON }),
    ],
    [
      "a Bedrock API key on Vertex",
      {
        ...VERTEX_MACHINE,
        credential: { kind: "bedrock_api_key", apiKey: BEDROCK_API_KEY },
      },
    ],
    [
      "Vertex with no project",
      { cloud: "vertex", region: "global", credential: { kind: "machine" } },
    ],
    [
      "a project id with capitals",
      { ...VERTEX_MACHINE, projectId: "Proj-Test-2" },
    ],
    ["a project id too short", { ...VERTEX_MACHINE, projectId: "abc12" }],
    ["a Vertex region with a space", { ...VERTEX_MACHINE, region: "us east5" }],
    ["a service account key that is not JSON", vertexJson("{not json")],
    ["a service account key that is a list", vertexJson("[]")],
    [
      "a key of another type",
      vertexJson(JSON.stringify({ ...SA, type: "authorized_user" })),
    ],
    ["a key with no private key", vertexJson(withoutKey("private_key"))],
    ["a key with no client email", vertexJson(withoutKey("client_email"))],
    [
      "a key over 16 KB",
      vertexJson(JSON.stringify({ ...SA, padding: "x".repeat(16 * 1024) })),
    ],
  ] as const)("refuses %s", (_label, entry) => {
    expect(claudeCloudEntryProblem(entry)).toBe("invalid_cloud_entry");
  });

  // MUTANT: the save writes before it checks; the error carries the parser's
  // message (JSON.parse quotes the text it stopped at).
  it("a refused save keeps the old entry, and its error holds no credential", () => {
    const owner = { userId: "u-cloud-refused" };
    saveClaudeCloudEntry(owner, BEDROCK_ACCESS);
    for (const bad of [
      bedrockCredential({
        kind: "bedrock_api_key",
        apiKey: "ABSK secretpart0001",
      }),
      vertexJson(
        '{"type":"service_account","private_key":"PKSECRET0001 broken',
      ),
    ]) {
      let error: unknown = null;
      try {
        saveClaudeCloudEntry(owner, bad as ClaudeCloudEntry);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(Error);
      const text = `${(error as Error).message} ${(error as Error).stack ?? ""}`;
      for (const secret of ["secretpart0001", "PKSECRET0001"])
        expect(text.includes(secret)).toBe(false);
      expect(readClaudeCloudEntry(owner)).toEqual(BEDROCK_ACCESS);
    }
    removeClaudeCloudEntry(owner);
  });

  // MUTANT: the read returns whatever the file parses to.
  it("a file that fails the check reads as no entry", () => {
    const owner = { userId: "u-cloud-bad-file" };
    saveClaudeCloudEntry(owner, BEDROCK_MACHINE);
    const path = claudeCloudEntryPath(owner);
    for (const text of [
      "{not json",
      JSON.stringify({ ...BEDROCK_MACHINE, region: "us west" }),
      JSON.stringify({ ...BEDROCK_MACHINE, extra: true }),
    ]) {
      writeFileSync(path, text, { mode: 0o600 });
      expect(readClaudeCloudEntry(owner)).toBeNull();
    }
    removeClaudeCloudEntry(owner);
  });

  // MUTANTS: the purge or the boot sweep leaves the entry.
  it("a removed member's purge, and the boot sweep of unknown ids, delete their entry", () => {
    saveClaudeCloudEntry({ userId: "u-cloud-purge" }, BEDROCK_KEY);
    removePersonalProviderHomes("u-cloud-purge");
    expect(readClaudeCloudEntry({ userId: "u-cloud-purge" })).toBeNull();
    expect(existsSync(claudeCloudEntryPath({ userId: "u-cloud-purge" }))).toBe(
      false,
    );

    saveClaudeCloudEntry({ userId: "u-cloud-gone" }, VERTEX_KEY);
    saveClaudeCloudEntry({ userId: "u-cloud-kept" }, VERTEX_MACHINE);
    saveClaudeCloudEntry({ office: true }, BEDROCK_MACHINE);
    sweepPersonalProviderHomes(["u-cloud-kept"]);
    expect([
      readClaudeCloudEntry({ userId: "u-cloud-gone" }),
      readClaudeCloudEntry({ userId: "u-cloud-kept" }),
      readClaudeCloudEntry({ office: true }),
    ]).toEqual([null, VERTEX_MACHINE, BEDROCK_MACHINE]);
    removeClaudeCloudEntry({ userId: "u-cloud-kept" });
  });
});

// ---------------------------------------------------------------------------

describe("variables never select a cloud", () => {
  // MUTANTS: the drop skips the member layer, the office layer, or the
  // secrets; the drop deletes the name instead of going back to the base
  // value.
  it("the switches of the office and member variables are dropped; other variables stay", async () => {
    const o = await office();
    await officeVariable(o, "CLAUDE_CODE_USE_BEDROCK", "1");
    await officeVariable(o, "AWS_REGION", "us-west-2");
    await memberVariable(o, o.alice, "CLAUDE_CODE_USE_VERTEX", "1");
    await memberVariable(o, o.alice, "ANTHROPIC_VERTEX_PROJECT_ID", "p-alice");
    for (const env of [claudeEnv(o.aliceId), plainEnv(o.aliceId)]) {
      expect({
        bedrock: env.CLAUDE_CODE_USE_BEDROCK,
        vertex: env.CLAUDE_CODE_USE_VERTEX,
        provider: claudeProviderId(env),
        credentials: env[PRIVATE],
        // Not switches: the commands keep them.
        region: env.AWS_REGION,
        project: env.ANTHROPIC_VERTEX_PROJECT_ID,
      }).toEqual({
        bedrock: undefined,
        vertex: undefined,
        provider: "anthropic",
        credentials: undefined,
        region: "us-west-2",
        project: "p-alice",
      });
    }
    // The office's own env is not a variable: it stays the lowest layer,
    // and a variable cannot turn it off.
    await memberVariable(o, o.alice, "CLAUDE_CODE_USE_BEDROCK", "0");
    const server = plainEnv(o.aliceId, {
      ...BASE,
      CLAUDE_CODE_USE_BEDROCK: "1",
    });
    expect(server.CLAUDE_CODE_USE_BEDROCK).toBe("1");
    expect(claudeProviderId(server)).toBe("bedrock");
  });

  it("the switches of the office and member secrets are dropped", async () => {
    const o = await office();
    const restore = setSecretEnvironmentProvider(() => ({
      office: { CLAUDE_CODE_USE_VERTEX: "1" },
      member: { CLAUDE_CODE_USE_BEDROCK: "1" },
      fixed: {},
      gitCredentials: [],
      revision: "cloud-test",
    }));
    try {
      const env = claudeEnv(o.aliceId);
      expect([
        env.CLAUDE_CODE_USE_VERTEX,
        env.CLAUDE_CODE_USE_BEDROCK,
        claudeProviderId(env),
      ]).toEqual([undefined, undefined, "anthropic"]);
    } finally {
      setSecretEnvironmentProvider(restore);
    }
  });

  // The hint on the card: the scope's own variables still turn a switch on.
  // MUTANTS: the field reads the merged env (the server's switch, the other
  // scope's variable); an off value counts as on.
  it("the wire names a switch the scope's variables still turn on", async () => {
    const o = await office();
    await officeVariable(o, "CLAUDE_CODE_USE_VERTEX", "1");
    await memberVariable(o, o.alice, "CLAUDE_CODE_USE_BEDROCK", "0");
    let list = await call(o.srv, "GET", ME, o.alice.rawSessionId);
    expect([
      claudeWire(list, "office")?.cloudVariable,
      claudeWire(list, "personal")?.cloudVariable,
    ]).toEqual(["CLAUDE_CODE_USE_VERTEX", undefined]);

    await memberVariable(o, o.alice, "CLAUDE_CODE_USE_BEDROCK", "true");
    list = await call(o.srv, "GET", ME, o.alice.rawSessionId);
    expect([
      claudeWire(list, "office")?.cloudVariable,
      claudeWire(list, "personal")?.cloudVariable,
    ]).toEqual(["CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_BEDROCK"]);
    // Bob's personal card does not show Alice's variable.
    const bob = await call(o.srv, "GET", ME, o.bob.rawSessionId);
    expect(claudeWire(bob, "personal")?.cloudVariable).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------

describe("which route an env gets", () => {
  // MUTANTS: the selection goes only into the Claude engine env (the
  // readers judge on a plain env); the credential reaches a plain env.
  it("an office Bedrock entry selects the cloud in every env; only the Claude engine env gets its credential", async () => {
    const o = await office();
    // A variable region and switch of another cloud lose to the entry.
    await officeVariable(o, "AWS_REGION", "eu-west-1");
    await officeVariable(o, "CLAUDE_CODE_USE_FOUNDRY", "1");
    saveClaudeCloudEntry({ office: true }, BEDROCK_KEY);
    const plain = plainEnv(o.aliceId, {
      ...BASE,
      CLAUDE_CODE_USE_VERTEX: "1",
    });
    expect({
      provider: claudeProviderId(plain),
      bedrock: plain.CLAUDE_CODE_USE_BEDROCK,
      vertex: plain.CLAUDE_CODE_USE_VERTEX,
      foundry: plain.CLAUDE_CODE_USE_FOUNDRY,
      region: plain.AWS_REGION,
      credentials: plain[PRIVATE],
      token: plain.AWS_BEARER_TOKEN_BEDROCK,
    }).toEqual({
      provider: "bedrock",
      bedrock: "1",
      vertex: undefined,
      foundry: undefined,
      region: "us-west-2",
      credentials: undefined,
      token: undefined,
    });
    expect(envSourceForUserId(o.aliceId, "CLAUDE_CODE_USE_BEDROCK")).toBe(
      "office_provider_key",
    );

    const engine = claudeEnv(o.aliceId);
    expect(claudeProviderId(engine)).toBe("bedrock");
    // The credential is under the private name only.
    expect(engine.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined();
    expect(cloudCredentials(engine)).toEqual({
      env: { AWS_BEARER_TOKEN_BEDROCK: BEDROCK_API_KEY },
    });
    // A Codex engine env: the selection, as any env; no credential.
    const codex =
      buildEnvForUserId(o.aliceId, { ...BASE }, { provider: "codex" }) ?? {};
    expect([codex.CLAUDE_CODE_USE_BEDROCK, codex[PRIVATE]]).toEqual([
      "1",
      undefined,
    ]);
  });

  it("a Vertex entry selects the project and region; its key goes to the engine as JSON", async () => {
    const o = await office();
    saveClaudeCloudEntry({ office: true }, VERTEX_KEY);
    const plain = plainEnv(o.aliceId);
    expect({
      provider: claudeProviderId(plain),
      project: plain.ANTHROPIC_VERTEX_PROJECT_ID,
      region: plain.CLOUD_ML_REGION,
      credentials: plain[PRIVATE],
    }).toEqual({
      provider: "vertex",
      project: "proj-test-1",
      region: "global",
      credentials: undefined,
    });
    const engine = claudeEnv(o.aliceId);
    expect(cloudCredentials(engine)).toEqual({
      env: {},
      vertexKeyJson: SA_JSON,
    });
    expect(engine.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
  });

  // MUTANT: the engine credential keeps a variable's value (the six names
  // only, or only with an entry).
  it("an access key: the engine gets the entry's pair only; the variables stay for the commands", async () => {
    const o = await office();
    await memberVariable(
      o,
      o.alice,
      "AWS_ACCESS_KEY_ID",
      "AKIAVARIABLE0000001",
    );
    await memberVariable(o, o.alice, "AWS_SESSION_TOKEN", "variable-session");
    await memberVariable(o, o.alice, "AWS_PROFILE", "alice-profile");
    saveClaudeCloudEntry({ office: true }, BEDROCK_ACCESS);
    const env = claudeEnv(o.aliceId);
    expect(cloudCredentials(env)).toEqual({
      env: {
        AWS_ACCESS_KEY_ID: ENTRY_KEY_ID,
        AWS_SECRET_ACCESS_KEY: ENTRY_SECRET,
      },
    });
    expect([
      env.AWS_ACCESS_KEY_ID,
      env.AWS_SESSION_TOKEN,
      env.AWS_PROFILE,
      env.AWS_REGION,
    ]).toEqual([
      "AKIAVARIABLE0000001",
      "variable-session",
      "alice-profile",
      "eu-central-1",
    ]);
  });

  // "No key": the base env's credentials (an instance role, IRSA, the
  // box's keys), whatever the variables say.
  // MUTANT: the machine credential is read from the merged env.
  it("no key: the engine gets the base env's credential names, never a variable's", async () => {
    const o = await office();
    const base = {
      ...BASE,
      AWS_ACCESS_KEY_ID: "AKIABASE00000000001",
      AWS_SECRET_ACCESS_KEY: "base-secret",
      AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/box",
      AWS_WEB_IDENTITY_TOKEN_FILE: "/var/run/secrets/token",
      GOOGLE_APPLICATION_CREDENTIALS: "/etc/box/gcp.json",
    };
    await memberVariable(
      o,
      o.alice,
      "AWS_ACCESS_KEY_ID",
      "AKIAVARIABLE0000001",
    );
    await memberVariable(o, o.alice, "AWS_SHARED_CREDENTIALS_FILE", "/tmp/c");
    await memberVariable(o, o.alice, "AWS_CONFIG_FILE", "/tmp/config");
    await memberVariable(o, o.alice, "CLOUDSDK_CONFIG", "/tmp/gcloud");
    await memberVariable(
      o,
      o.alice,
      "GOOGLE_APPLICATION_CREDENTIALS",
      "/tmp/k",
    );
    const pick = (env: Record<string, string | undefined>) =>
      Object.fromEntries(
        CLAUDE_CLOUD_CREDENTIAL_NAMES.filter((n) => n in base).map((n) => [
          n,
          env[n],
        ]),
      );
    saveClaudeCloudEntry({ office: true }, BEDROCK_MACHINE);
    const bedrock = claudeEnv(o.aliceId, base);
    expect(cloudCredentials(bedrock)).toEqual({ env: pick(base) });
    // The commands keep the variables.
    expect([
      bedrock.AWS_ACCESS_KEY_ID,
      bedrock.AWS_SHARED_CREDENTIALS_FILE,
    ]).toEqual(["AKIAVARIABLE0000001", "/tmp/c"]);

    saveClaudeCloudEntry({ office: true }, VERTEX_MACHINE);
    const vertex = claudeEnv(o.aliceId, base);
    expect(cloudCredentials(vertex)).toEqual({ env: pick(base) });
    expect(vertex.GOOGLE_APPLICATION_CREDENTIALS).toBe("/tmp/k");
  });

  // The base env's own switch with no entry is a route too (item 9): the
  // same credential rule.
  // MUTANT: the private name is set only when an entry applies.
  it("the base env's own cloud: the engine gets the base credential, not a variable's", async () => {
    const o = await office();
    await memberVariable(
      o,
      o.alice,
      "AWS_ACCESS_KEY_ID",
      "AKIAVARIABLE0000001",
    );
    const env = claudeEnv(o.aliceId, {
      ...BASE,
      CLAUDE_CODE_USE_BEDROCK: "1",
      AWS_REGION: "eu-west-1",
      AWS_ACCESS_KEY_ID: "AKIABASE00000000001",
    });
    expect(claudeProviderId(env)).toBe("bedrock");
    expect(cloudCredentials(env)).toEqual({
      env: { AWS_ACCESS_KEY_ID: "AKIABASE00000000001" },
    });
    expect(env.AWS_ACCESS_KEY_ID).toBe("AKIAVARIABLE0000001");
  });

  // The control: no cloud anywhere, no private name.
  it("no cloud: no private name, and the variables are as they were", async () => {
    const o = await office();
    await memberVariable(
      o,
      o.alice,
      "AWS_ACCESS_KEY_ID",
      "AKIAVARIABLE0000001",
    );
    const env = claudeEnv(o.aliceId);
    expect([
      env[PRIVATE],
      env.AWS_ACCESS_KEY_ID,
      claudeProviderId(env),
    ]).toEqual([undefined, "AKIAVARIABLE0000001", "anthropic"]);
  });

  // MUTANTS: a member in her own scope still gets the office entry; her own
  // entry does not reach her plain env.
  it("a member's own route wins over the office entry: her sign-in, her variable config folder, her entry", async () => {
    const o = await office();
    saveClaudeCloudEntry({ office: true }, BEDROCK_KEY);
    // Bob signed in himself.
    activatePersonalProvider(o.bobId, "claude");
    signIn(personalProviderHome(o.bobId, "claude"));
    const bob = claudeEnv(o.bobId);
    expect([claudeProviderId(bob), bob[PRIVATE]]).toEqual([
      "anthropic",
      undefined,
    ]);
    // Carol names her own config folder.
    const carol = await o.srv.seedMember("Carol");
    const carolId = getUserByName(carol.username)!.id;
    await memberVariable(o, carol, "CLAUDE_CONFIG_DIR", "/tmp/carol-claude");
    expect(claudeProviderId(claudeEnv(carolId))).toBe("anthropic");
    // Alice has no scope of her own: the office's Bedrock.
    expect(claudeProviderId(claudeEnv(o.aliceId))).toBe("bedrock");

    // Her own Vertex entry wins, in every env of hers.
    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/cloud`,
      o.alice.rawSessionId,
      { scope: "personal", entry: VERTEX_KEY },
    );
    expect(set.status).toBe(200);
    const plain = plainEnv(o.aliceId);
    expect([
      claudeProviderId(plain),
      plain.CLAUDE_CODE_USE_BEDROCK,
      plain.AWS_REGION,
    ]).toEqual(["vertex", undefined, undefined]);
    expect(envSourceForUserId(o.aliceId, "CLAUDE_CODE_USE_VERTEX")).toBe(
      "member_provider_key",
    );
    expect(cloudCredentials(claudeEnv(o.aliceId))?.vertexKeyJson).toBe(SA_JSON);
    expect(claudeProviderId(claudeEnv(o.bobId))).toBe("anthropic");
  });

  // MUTANTS: the drop of the private name misses the base env or the
  // variables; a forged value is passed on when a cloud applies.
  it("the private name from the base env or a variable never reaches a consumer", async () => {
    const o = await office();
    const forged = JSON.stringify({ env: { AWS_ACCESS_KEY_ID: "FORGED" } });
    const base = { ...BASE, [PRIVATE]: forged };
    expect([
      plainEnv(o.bobId, base)[PRIVATE],
      claudeEnv(o.bobId, base)[PRIVATE],
    ]).toEqual([undefined, undefined]);
    saveClaudeCloudEntry({ office: true }, BEDROCK_MACHINE);
    expect(cloudCredentials(claudeEnv(o.bobId, base))).toEqual({ env: {} });

    // Variables refuse the name, office-wide and personal, as a name that
    // is not valid.
    const officeWide = await call(
      o.srv,
      "PUT",
      `/api/office/env/${PRIVATE}`,
      o.morgan.rawSessionId,
      { value: forged },
    );
    const personal = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/${PRIVATE}`,
      o.alice.rawSessionId,
      { value: forged },
    );
    expect([
      officeWide.status,
      errorCode(officeWide),
      personal.status,
      errorCode(personal),
    ]).toEqual([400, "invalid_env", 400, "invalid_env"]);
  });
});

// ---------------------------------------------------------------------------

describe("the routes", () => {
  const noSecret = (text: string) =>
    SECRETS.filter((secret) => text.includes(secret));

  // MUTANTS: the wire carries the credential or its kind; the remove route
  // leaves the file; the audit row holds the body.
  it("a member sets and removes her own entry; the wire names the cloud and region only", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    const set = await call(o.srv, "POST", `${ME}/claude/cloud`, alice, {
      scope: "personal",
      entry: BEDROCK_ACCESS,
    });
    expect(set.status).toBe(200);
    expect(claudeWire(set, "personal")?.cloud).toEqual({
      name: "bedrock",
      region: "eu-central-1",
      from: "entry",
    });
    expect(readClaudeCloudEntry({ userId: o.aliceId })).toEqual(BEDROCK_ACCESS);

    const list = await call(o.srv, "GET", ME, alice);
    expect(claudeWire(list, "personal")?.cloud?.name).toBe("bedrock");
    // Neither the credential nor which kind it is (item 10).
    for (const text of [set.text, list.text]) {
      expect(noSecret(text)).toEqual([]);
      expect(
        [ENTRY_KEY_ID, "access_key"].filter((s) => text.includes(s)),
      ).toEqual([]);
    }

    const vertex = await call(o.srv, "POST", `${ME}/claude/cloud`, alice, {
      scope: "personal",
      entry: VERTEX_KEY,
    });
    expect(claudeWire(vertex, "personal")?.cloud).toEqual({
      name: "vertex",
      region: "global",
      projectId: "proj-test-1",
      from: "entry",
    });
    expect(noSecret(vertex.text)).toEqual([]);
    expect(vertex.text.includes("service_account")).toBe(false);

    const removed = await call(
      o.srv,
      "POST",
      `${ME}/claude/cloud/remove`,
      alice,
      { scope: "personal" },
    );
    expect(removed.status).toBe(200);
    expect(claudeWire(removed, "personal")?.cloud).toBeUndefined();
    expect(readClaudeCloudEntry({ userId: o.aliceId })).toBeNull();

    const rows = JSON.stringify(officeAuditStore().list({}).items);
    expect(noSecret(rows)).toEqual([]);
  });

  it("refuses: a member at the office scope, Codex, and an entry the store refuses (never echoed); nothing is saved", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    const officeScope = await call(o.srv, "POST", `${ME}/claude/cloud`, alice, {
      scope: "office",
      entry: BEDROCK_KEY,
    });
    const codex = await call(o.srv, "POST", `${ME}/codex/cloud`, alice, {
      scope: "personal",
      entry: BEDROCK_KEY,
    });
    const bad = await call(o.srv, "POST", `${ME}/claude/cloud`, alice, {
      scope: "personal",
      entry: {
        ...BEDROCK_KEY,
        credential: { kind: "bedrock_api_key", apiKey: `${BEDROCK_API_KEY} x` },
      },
    });
    expect({
      office: officeScope.status,
      codex: codex.status,
      bad: bad.status,
      badCode: errorCode(bad),
    }).toEqual({
      office: 403,
      codex: 404,
      bad: 422,
      badCode: "invalid_cloud_entry",
    });
    expect(noSecret(bad.text)).toEqual([]);
    expect([
      readClaudeCloudEntry({ office: true }),
      readClaudeCloudEntry({ userId: o.aliceId }),
    ]).toEqual([null, null]);
  });

  it("the owner sets the office entry; every member's office wire shows it", async () => {
    const o = await office();
    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/cloud`,
      o.morgan.rawSessionId,
      { scope: "office", entry: BEDROCK_KEY },
    );
    expect(set.status).toBe(200);
    expect(readClaudeCloudEntry({ office: true })).toEqual(BEDROCK_KEY);
    const aliceList = await call(o.srv, "GET", ME, o.alice.rawSessionId);
    expect(claudeWire(aliceList, "office")?.cloud).toEqual({
      name: "bedrock",
      region: "us-west-2",
      from: "entry",
    });
    expect(claudeWire(aliceList, "personal")?.cloud).toBeUndefined();
    expect(noSecret(aliceList.text)).toEqual([]);

    const removed = await call(
      o.srv,
      "POST",
      `${ME}/claude/cloud/remove`,
      o.morgan.rawSessionId,
      { scope: "office" },
    );
    expect(removed.status).toBe(200);
    expect(readClaudeCloudEntry({ office: true })).toBeNull();
  });

  // Item 9: the env Isomux starts with selects the cloud; the office card
  // shows it, and an office entry wins over it.
  // MUTANT: the office wire reads only the entry.
  it("the server's own cloud shows on the office wire as from the server", async () => {
    const saved = {
      bedrock: process.env.CLAUDE_CODE_USE_BEDROCK,
      region: process.env.AWS_REGION,
    };
    process.env.CLAUDE_CODE_USE_BEDROCK = "1";
    process.env.AWS_REGION = "ap-northeast-1";
    try {
      const o = await office();
      let list = await call(o.srv, "GET", ME, o.morgan.rawSessionId);
      expect(claudeWire(list, "office")?.cloud).toEqual({
        name: "bedrock",
        region: "ap-northeast-1",
        from: "server",
      });
      saveClaudeCloudEntry({ office: true }, VERTEX_MACHINE);
      list = await call(o.srv, "GET", ME, o.morgan.rawSessionId);
      expect(claudeWire(list, "office")?.cloud).toEqual({
        name: "vertex",
        region: "us-east5",
        projectId: "proj-test-2",
        from: "entry",
      });
    } finally {
      for (const [name, value] of [
        ["CLAUDE_CODE_USE_BEDROCK", saved.bedrock],
        ["AWS_REGION", saved.region],
      ] as const)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });

  it("the owner sets and removes a member's own entry through the member routes; an office scope there is refused, and a member cannot use them", async () => {
    const o = await office();
    const base = memberBase(o.alice.username);
    const owner = o.morgan.rawSessionId;
    const set = await call(o.srv, "POST", `${base}/claude/cloud`, owner, {
      entry: VERTEX_KEY,
    });
    expect(set.status).toBe(200);
    expect(readClaudeCloudEntry({ userId: o.aliceId })).toEqual(VERTEX_KEY);
    expect(claudeWire(set, "personal")?.cloud?.name).toBe("vertex");
    expect(noSecret(set.text)).toEqual([]);

    const officeScope = await call(
      o.srv,
      "POST",
      `${base}/claude/cloud`,
      owner,
      {
        scope: "office",
        entry: BEDROCK_KEY,
      },
    );
    expect(officeScope.status).toBe(422);
    expect(readClaudeCloudEntry({ office: true })).toBeNull();

    const byMember = await call(
      o.srv,
      "POST",
      `${memberBase(o.bob.username)}/claude/cloud`,
      o.alice.rawSessionId,
      { entry: BEDROCK_KEY },
    );
    expect(byMember.status).toBe(403);
    expect(readClaudeCloudEntry({ userId: o.bobId })).toBeNull();

    const removed = await call(
      o.srv,
      "POST",
      `${base}/claude/cloud/remove`,
      owner,
      {},
    );
    expect(removed.status).toBe(200);
    expect(readClaudeCloudEntry({ userId: o.aliceId })).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("the personal scope and the agents", () => {
  const KEY = "sk-ant-api03-personal-cloud-0001";

  // MUTANTS: a personal save does not turn the scope on; a save does not
  // release the agents it reaches.
  it("a personal save turns her scope on and releases her agent, whose next session runs on her cloud", async () => {
    const o = await office();
    const agent = await spawnAgent(o.srv, "AliceAgent", o.aliceId);
    const first = await wake(o.srv, agent);
    expect(claudeProviderId(first.opts.env ?? {})).toBe("anthropic");
    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/cloud`,
      o.alice.rawSessionId,
      { scope: "personal", entry: BEDROCK_KEY },
    );
    expect(set.status).toBe(200);
    expect(personalProviderActivation(o.aliceId, "claude")).toBe("api_key");
    expect(released(o.srv, agent)).toBe(true);
    const second = await wake(o.srv, agent);
    expect(claudeProviderId(second.opts.env ?? {})).toBe("bedrock");
    expect(cloudCredentials(second.opts.env ?? {})).toEqual({
      env: { AWS_BEARER_TOKEN_BEDROCK: BEDROCK_API_KEY },
    });
  });

  it("an office save releases the agents it reaches", async () => {
    const o = await office();
    const agent = await spawnAgent(o.srv, "BobAgent", o.bobId);
    await wake(o.srv, agent);
    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/cloud`,
      o.morgan.rawSessionId,
      { scope: "office", entry: VERTEX_MACHINE },
    );
    expect(set.status).toBe(200);
    expect(released(o.srv, agent)).toBe(true);
    const next = await wake(o.srv, agent);
    expect(claudeProviderId(next.opts.env ?? {})).toBe("vertex");
  });

  // MUTANT: a remove of either route turns the scope off while the other
  // is still stored (today's key remove alone).
  it("with a key and an entry, removing one keeps the scope on; removing the last turns it off", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    for (const order of [
      ["api-key", "cloud"],
      ["cloud", "api-key"],
    ] as const) {
      expect(
        (
          await call(o.srv, "POST", `${ME}/claude/api-key`, alice, {
            scope: "personal",
            key: KEY,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await call(o.srv, "POST", `${ME}/claude/cloud`, alice, {
            scope: "personal",
            entry: BEDROCK_MACHINE,
          })
        ).status,
      ).toBe(200);
      const states: (string | boolean | null)[] = [];
      for (const route of order) {
        const r = await call(
          o.srv,
          "POST",
          `${ME}/claude/${route}/remove`,
          alice,
          { scope: "personal" },
        );
        expect(r.status).toBe(200);
        states.push(personalProviderActivation(o.aliceId, "claude"));
      }
      expect({ order, states }).toEqual({ order, states: ["api_key", null] });
    }
  });

  it("a scope a sign-in turned on stays on when the entry is removed", async () => {
    const o = await office();
    activatePersonalProvider(o.bobId, "claude");
    signIn(personalProviderHome(o.bobId, "claude"));
    const bob = o.bob.rawSessionId;
    await call(o.srv, "POST", `${ME}/claude/cloud`, bob, {
      scope: "personal",
      entry: VERTEX_MACHINE,
    });
    expect(personalProviderActivation(o.bobId, "claude")).toBe(true);
    // A cloud entry owns the route over his sign-in, in his scope.
    expect(claudeProviderId(claudeEnv(o.bobId))).toBe("vertex");
    await call(o.srv, "POST", `${ME}/claude/cloud/remove`, bob, {
      scope: "personal",
    });
    expect(personalProviderActivation(o.bobId, "claude")).toBe(true);
    expect(claudeProviderId(claudeEnv(o.bobId))).toBe("anthropic");
  });
});

// The Vertex key file goes with the agent, as its env file does
// (agent-manager.ts, the removal).
// MUTANT: the removal leaves the key file.
it("removing an agent removes its Vertex key file", async () => {
  const o = await office();
  const agent = await spawnAgent(o.srv, "AliceAgent", o.aliceId);
  const file = claudeVertexKeyFilePath(hostFor(o.aliceId).agentRoot(), agent);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, SA_JSON, { mode: 0o600 });
  await o.srv.agentManager.kill(agent);
  await waitUntil(() => !existsSync(file), "key file removed");
});
