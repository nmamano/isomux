// Task b34bf45c (GitHub #120): "Use an API key" on the Codex card of Model
// providers, the same as Claude's (provider-api-key.test.ts). The key has its
// own store, next to Claude's. Only a Codex engine env gets it, under its own
// private name; the app-server client signs in with it
// (codex/provider-key-login.test.ts). A model key in Variables
// (OPENAI_API_KEY) is for commands only: it never makes the Codex card or the
// usage reading say "API key". Personal scope wins over the office's. A save
// or remove releases the Codex agents it reaches.
//
// Seam: startTestServer() with fake Claude and Codex account clients (a
// Codex home is signed in exactly when its auth.json is there) and the
// harness's fake engine, which gets each session's env before the spawn
// step. Zero LLM.

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_PROVIDER_KEY_ENV } from "../backends/claude/engine-env.ts";
import { CODEX_PROVIDER_KEY_ENV } from "../backends/codex/engine-env.ts";
import { buildEnvForUserId, envSourceForUserId } from "../env-loader.ts";
import {
  providerApiKeyPath,
  readProviderApiKey,
  removeProviderApiKey,
  saveProviderApiKey,
} from "../provider-api-keys.ts";
import {
  activatePersonalProvider,
  personalProviderActivation,
  personalProviderHome,
  removePersonalProviderHomes,
} from "../provider-homes.ts";
import { getUserByName } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import type { ProviderAccountWire } from "../../shared/types.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
  removeProviderApiKey("codex", { office: true });
  removeProviderApiKey("claude", { office: true });
});

const PRIVATE = CODEX_PROVIDER_KEY_ENV;
const PERSONAL_KEY = "sk-proj-codex-personal-0001";
const OFFICE_KEY = "sk-proj-codex-office-0002";
const CLAUDE_OFFICE_KEY = "sk-ant-api03-office-0003";
const VARIABLE_KEY = "sk-proj-variable-0004";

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

const authJson = (home: string) => join(home, "auth.json");
function codexSignIn(home: string): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(authJson(home), JSON.stringify({ tokens: { access: "a" } }));
}

// Owner Morgan, members Alice and Bob. Each fake Codex read reports a home
// signed in exactly when its auth.json is there; Claude is never signed in.
async function office() {
  const srv = await startTestServer({
    startServer: {
      createClaudeAccountClient: () =>
        ({
          start: async () => {},
          login: async () => ({ authUrl: "https://claude.test/oauth" }),
          submitCode: async () => {},
          waitForCompletion: () => new Promise(() => {}),
          read: async () => ({ connected: false }),
          close: async () => {},
        }) as never,
      createCodexAccountClient: (env) => {
        const home = env?.CODEX_HOME ?? "";
        return {
          start: async () => {},
          login: async () => ({ loginId: "l", authUrl: "https://x.test/" }),
          waitForCompletion: () => new Promise(() => {}),
          cancel: async () => {},
          logout: async () => {},
          read: async () =>
            home && existsSync(authJson(home))
              ? { connected: true, label: "someone@example.com" }
              : { connected: false },
          close: async () => {},
        } as never;
      },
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

const ME = "/api/me/provider-accounts";
const memberBase = (username: string) =>
  `/api/users/${encodeURIComponent(username)}/provider-accounts`;

const codexWire = (
  res: Res,
  scope: "personal" | "office",
): ProviderAccountWire | undefined =>
  (res.body?.accounts as ProviderAccountWire[] | undefined)?.find(
    (a) => a.provider === "codex" && a.scope === scope,
  );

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
  agentType: "claude" | "codex" = "codex",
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
    agentType,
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

// A turn, to its end; the env its session started with.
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

describe("the Codex API key store", () => {
  it("keeps a Codex key apart from the same owner's Claude key, and a removed member's purge deletes it", async () => {
    const owner = { userId: "u-codex-store" };
    saveProviderApiKey("codex", owner, PERSONAL_KEY);
    expect(providerApiKeyPath("codex", owner)).not.toBe(
      providerApiKeyPath("claude", owner),
    );
    expect(providerApiKeyPath("codex", { office: true })).not.toBe(
      providerApiKeyPath("claude", { office: true }),
    );
    expect([
      readProviderApiKey("codex", owner),
      readProviderApiKey("claude", owner),
    ]).toEqual([PERSONAL_KEY, null]);
    removePersonalProviderHomes("u-codex-store");
    expect(existsSync(providerApiKeyPath("codex", owner))).toBe(false);
  });
});

describe("the Codex key routes", () => {
  it("a member sets and removes her own key; the wire says only that one is set and never holds the key", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    const set = await call(o.srv, "POST", `${ME}/codex/api-key`, alice, {
      scope: "personal",
      key: PERSONAL_KEY,
    });
    expect(set.status).toBe(200);
    expect(codexWire(set, "personal")?.apiKey).toBe(true);
    expect(set.text.includes(PERSONAL_KEY)).toBe(false);
    expect(readProviderApiKey("codex", { userId: o.aliceId })).toBe(
      PERSONAL_KEY,
    );
    expect(readProviderApiKey("claude", { userId: o.aliceId })).toBeNull();

    const removed = await call(
      o.srv,
      "POST",
      `${ME}/codex/api-key/remove`,
      alice,
      { scope: "personal" },
    );
    expect(removed.status).toBe(200);
    expect(codexWire(removed, "personal")?.apiKey).toBeFalsy();
    expect(readProviderApiKey("codex", { userId: o.aliceId })).toBeNull();
  });

  it("the owner sets the office key, and a member's own key through the member routes; a member cannot set the office key", async () => {
    const o = await office();
    const refused = await call(
      o.srv,
      "POST",
      `${ME}/codex/api-key`,
      o.alice.rawSessionId,
      { scope: "office", key: OFFICE_KEY },
    );
    expect(refused.status).toBe(403);
    expect(readProviderApiKey("codex", { office: true })).toBeNull();

    const set = await call(
      o.srv,
      "POST",
      `${ME}/codex/api-key`,
      o.morgan.rawSessionId,
      { scope: "office", key: OFFICE_KEY },
    );
    expect(set.status).toBe(200);
    expect(readProviderApiKey("codex", { office: true })).toBe(OFFICE_KEY);
    const aliceList = await call(o.srv, "GET", ME, o.alice.rawSessionId);
    expect(codexWire(aliceList, "office")?.apiKey).toBe(true);
    expect(aliceList.text.includes(OFFICE_KEY)).toBe(false);

    const forBob = await call(
      o.srv,
      "POST",
      `${memberBase(o.bob.username)}/codex/api-key`,
      o.morgan.rawSessionId,
      { key: PERSONAL_KEY },
    );
    expect(forBob.status).toBe(200);
    expect(readProviderApiKey("codex", { userId: o.bobId })).toBe(PERSONAL_KEY);
  });

  it("Variables refuse the Codex private name, office-wide and personal", async () => {
    const o = await office();
    const officeWide = await call(
      o.srv,
      "PUT",
      `/api/office/env/${PRIVATE}`,
      o.morgan.rawSessionId,
      { value: "sk-proj-typed" },
    );
    const personal = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/${PRIVATE}`,
      o.alice.rawSessionId,
      { value: "sk-proj-typed" },
    );
    expect([officeWide.status, personal.status]).toEqual([400, 400]);
    expect(
      buildEnvForUserId(o.aliceId, undefined, { provider: "codex" })?.[PRIVATE],
    ).toBeUndefined();
  });
});

describe("which key a Codex engine env gets", () => {
  it("the office key reaches a member's Codex session and no other consumer; her variable key stays a plain variable", async () => {
    const o = await office();
    saveProviderApiKey("codex", { office: true }, OFFICE_KEY);
    saveProviderApiKey("claude", { office: true }, CLAUDE_OFFICE_KEY);
    const varRes = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/OPENAI_API_KEY`,
      o.alice.rawSessionId,
      { value: VARIABLE_KEY },
    );
    expect(varRes.status).toBe(204);

    const codex = await wake(
      o.srv,
      await spawnAgent(o.srv, "AliceCodex", o.aliceId),
    );
    expect([
      codex.opts.env?.[PRIVATE],
      codex.opts.env?.[CLAUDE_PROVIDER_KEY_ENV],
      codex.opts.env?.OPENAI_API_KEY,
    ]).toEqual([OFFICE_KEY, undefined, VARIABLE_KEY]);
    expect(envSourceForUserId(o.aliceId, PRIVATE, { provider: "codex" })).toBe(
      "office_provider_key",
    );

    // A Claude session gets the Claude key, never the Codex one; the plain
    // env (terminal panel, apps) gets neither.
    const claude = await wake(
      o.srv,
      await spawnAgent(o.srv, "AliceClaude", o.aliceId, "claude"),
    );
    expect([
      claude.opts.env?.[PRIVATE],
      claude.opts.env?.[CLAUDE_PROVIDER_KEY_ENV],
    ]).toEqual([undefined, CLAUDE_OFFICE_KEY]);
    expect(buildEnvForUserId(o.aliceId)?.[PRIVATE]).toBeUndefined();
    expect(envSourceForUserId(o.aliceId, PRIVATE)).toBeNull();
  });

  it("saving her own key turns her personal Codex scope on, releases her idle Codex agent, and the key reaches it; removing it turns the scope off", async () => {
    const o = await office();
    saveProviderApiKey("codex", { office: true }, OFFICE_KEY);
    const agent = await spawnAgent(o.srv, "AliceCodex", o.aliceId);
    const first = await wake(o.srv, agent);
    expect(first.opts.env?.[PRIVATE]).toBe(OFFICE_KEY);

    const set = await call(
      o.srv,
      "POST",
      `${ME}/codex/api-key`,
      o.alice.rawSessionId,
      { scope: "personal", key: PERSONAL_KEY },
    );
    expect(set.status).toBe(200);
    expect(personalProviderActivation(o.aliceId, "codex")).toBe("api_key");
    expect(released(o.srv, agent)).toBe(true);
    const second = await wake(o.srv, agent);
    expect(second.opts.env?.[PRIVATE]).toBe(PERSONAL_KEY);
    expect(envSourceForUserId(o.aliceId, PRIVATE, { provider: "codex" })).toBe(
      "member_provider_key",
    );

    const removed = await call(
      o.srv,
      "POST",
      `${ME}/codex/api-key/remove`,
      o.alice.rawSessionId,
      { scope: "personal" },
    );
    expect(removed.status).toBe(200);
    expect(personalProviderActivation(o.aliceId, "codex")).toBeNull();
    expect(released(o.srv, agent)).toBe(true);
    // Back on the office scope: the office key again.
    const third = await wake(o.srv, agent);
    expect(third.opts.env?.[PRIVATE]).toBe(OFFICE_KEY);
  });

  it("a personal Codex scope with no personal key does not take the office key: an activated sign-in, or her own CODEX_HOME variable", async () => {
    const o = await office();
    saveProviderApiKey("codex", { office: true }, OFFICE_KEY);
    activatePersonalProvider(o.bobId, "codex");
    codexSignIn(personalProviderHome(o.bobId, "codex"));
    const home = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/CODEX_HOME`,
      o.alice.rawSessionId,
      { value: join(o.srv.workDir, "alice-codex-home") },
    );
    expect(home.status).toBe(204);
    const keyOf = (userId: string) =>
      buildEnvForUserId(userId, undefined, { provider: "codex" })?.[PRIVATE];
    expect([keyOf(o.bobId), keyOf(o.aliceId), keyOf(o.morganId)]).toEqual([
      undefined,
      undefined,
      // The control: a member with no personal scope gets it.
      OFFICE_KEY,
    ]);
  });

  it("the private name from any other layer never reaches a consumer, Codex or not", async () => {
    const o = await office();
    const base = { PATH: "/usr/bin", [PRIVATE]: "sk-proj-from-base" };
    // Bob has nothing in scope, so a merge that skips him would hand the
    // caller no env at all, and the caller would start from the base: the
    // result must be an env, without the name.
    const holdsName = (
      env: { [key: string]: string | undefined } | undefined,
    ) => (env === undefined ? "no env" : PRIVATE in env);
    expect([
      holdsName(buildEnvForUserId(o.bobId, base)),
      holdsName(buildEnvForUserId(o.bobId, base, { provider: "codex" })),
      holdsName(buildEnvForUserId(o.bobId, base, { provider: "claude" })),
    ]).toEqual([false, false, false]);
    // With a key in the store, the store's value wins over the base's.
    saveProviderApiKey("codex", { office: true }, OFFICE_KEY);
    expect(
      buildEnvForUserId(o.bobId, base, { provider: "codex" })?.[PRIVATE],
    ).toBe(OFFICE_KEY);
  });
});

describe("the Codex card and the reading", () => {
  it("OPENAI_API_KEY in Variables and no sign-in: the Codex wires name no key, and the reading is no API billing", async () => {
    const o = await office();
    const varRes = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/OPENAI_API_KEY`,
      o.alice.rawSessionId,
      { value: VARIABLE_KEY },
    );
    expect(varRes.status).toBe(204);
    const list = await call(o.srv, "GET", ME, o.alice.rawSessionId);
    const wires = (["personal", "office"] as const).map((scope) => {
      const wire = codexWire(list, scope);
      return {
        apiKey: wire?.apiKey ?? false,
        apiKeySource: wire?.apiKeySource ?? null,
        apiKeyName: wire?.apiKeyName ?? null,
      };
    });
    // The enabling condition: both Codex wires are there.
    expect([
      codexWire(list, "personal") !== undefined,
      codexWire(list, "office") !== undefined,
    ]).toEqual([true, true]);
    expect(wires).toEqual([
      { apiKey: false, apiKeySource: null, apiKeyName: null },
      { apiKey: false, apiKeySource: null, apiKeyName: null },
    ]);
    expect(list.text.includes(VARIABLE_KEY)).toBe(false);

    const agent = await spawnAgent(o.srv, "AliceCodex", o.aliceId);
    await wake(o.srv, agent);
    const usage = await o.srv.agentManager.getAgentSubscriptionUsage(agent);
    expect(usage.auth).not.toBe("api_key");
  });

  it("the office card key: API billing, the office's; her own card key: API billing, hers", async () => {
    const o = await office();
    saveProviderApiKey("codex", { office: true }, OFFICE_KEY);
    const bobAgent = await spawnAgent(o.srv, "BobCodex", o.bobId);
    await wake(o.srv, bobAgent);
    const bob = await o.srv.agentManager.getAgentSubscriptionUsage(bobAgent);
    expect({ signIn: bob.signIn, auth: bob.auth }).toEqual({
      signIn: "office",
      auth: "api_key",
    });

    const set = await call(
      o.srv,
      "POST",
      `${ME}/codex/api-key`,
      o.alice.rawSessionId,
      { scope: "personal", key: PERSONAL_KEY },
    );
    expect(set.status).toBe(200);
    const aliceAgent = await spawnAgent(o.srv, "AliceCodex", o.aliceId);
    await wake(o.srv, aliceAgent);
    const alice =
      await o.srv.agentManager.getAgentSubscriptionUsage(aliceAgent);
    expect({ signIn: alice.signIn, auth: alice.auth }).toEqual({
      signIn: "individual",
      auth: "api_key",
    });
  });
});
