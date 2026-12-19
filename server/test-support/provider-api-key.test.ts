// Task 2abdc171 part 2 (GitHub #120): "Use an API key" on the Claude card of
// Model providers. The key has its own store (not a variable). Only a Claude
// engine env gets it, under a private name, and the engine signs in with it.
// Personal scope wins over the office's. A save or remove releases the
// agents it reaches. Removing a personal key turns the personal scope off
// only when the key's save turned it on.
//
// Seam: startTestServer() with fake Claude and Codex account clients (a
// folder is signed in exactly when its .credentials.json is there) and the
// harness's fake engine, which gets each session's env before the spawn
// step. Zero LLM.

import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { officeAuditStore } from "../audit-store.ts";
import { CLAUDE_PROVIDER_KEY_ENV } from "../backends/claude/engine-env.ts";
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
});

const PRIVATE = CLAUDE_PROVIDER_KEY_ENV;
const PERSONAL_KEY = "sk-ant-api03-personal-0001";
const OFFICE_KEY = "sk-ant-api03-office-0002";
const OWNER_SET_KEY = "sk-ant-api03-owner-set-0003";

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

const credentials = (dir: string) => join(dir, ".credentials.json");
function signIn(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    credentials(dir),
    JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r" } }),
  );
}

// Owner Morgan, members Alice and Bob. Each fake Claude read reports a
// folder signed in exactly when its credentials file is there.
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
  agentType: "claude" | "codex" = "claude",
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

describe("the Claude API key store", () => {
  it("keeps the key alone in a private file, replaces it, and removes it", async () => {
    const owner = { userId: "u-store" };
    saveProviderApiKey("claude", owner, PERSONAL_KEY);
    const path = providerApiKeyPath("claude", owner);
    expect(readFileSync(path, "utf8").trim()).toBe(PERSONAL_KEY);
    expect(readProviderApiKey("claude", owner)).toBe(PERSONAL_KEY);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    // The office's key is another file.
    expect(providerApiKeyPath("claude", { office: true })).not.toBe(path);
    expect(readProviderApiKey("claude", { office: true })).toBeNull();

    saveProviderApiKey("claude", owner, OFFICE_KEY);
    expect(readProviderApiKey("claude", owner)).toBe(OFFICE_KEY);
    expect(removeProviderApiKey("claude", owner)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(readProviderApiKey("claude", owner)).toBeNull();
    expect(removeProviderApiKey("claude", owner)).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["a space inside", "sk-ant a"],
    ["a newline", "sk-ant\nx"],
    ["a control character", "sk-ant\u0007x"],
    ["513 characters", "k".repeat(513)],
    ["not a string", 42],
  ] as const)(
    "refuses a key with %s, and the error never holds it",
    async (_label, key) => {
      const owner = { userId: "u-refused" };
      saveProviderApiKey("claude", owner, PERSONAL_KEY);
      let error: unknown = null;
      try {
        saveProviderApiKey("claude", owner, key as string);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(Error);
      if (typeof key === "string" && key.length > 0)
        expect((error as Error).message.includes(key)).toBe(false);
      expect(readProviderApiKey("claude", owner)).toBe(PERSONAL_KEY);
    },
  );

  it("takes a key of 512 characters with no whitespace", async () => {
    const owner = { userId: "u-long" };
    saveProviderApiKey("claude", owner, "k".repeat(512));
    expect(readProviderApiKey("claude", owner)).toBe("k".repeat(512));
  });

  it("a removed member's purge deletes their key", async () => {
    saveProviderApiKey("claude", { userId: "u-purge" }, PERSONAL_KEY);
    removePersonalProviderHomes("u-purge");
    expect(
      existsSync(providerApiKeyPath("claude", { userId: "u-purge" })),
    ).toBe(false);
  });
});

describe("the routes", () => {
  it("a member sets and removes her own key; the wire says only that one is set", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    const set = await call(o.srv, "POST", `${ME}/claude/api-key`, alice, {
      scope: "personal",
      key: PERSONAL_KEY,
    });
    expect(set.status).toBe(200);
    expect(claudeWire(set, "personal")?.apiKey).toBe(true);
    expect(set.text.includes(PERSONAL_KEY)).toBe(false);
    expect(readProviderApiKey("claude", { userId: o.aliceId })).toBe(
      PERSONAL_KEY,
    );

    const list = await call(o.srv, "GET", ME, alice);
    expect(claudeWire(list, "personal")?.apiKey).toBe(true);
    expect(list.text.includes(PERSONAL_KEY)).toBe(false);

    const removed = await call(
      o.srv,
      "POST",
      `${ME}/claude/api-key/remove`,
      alice,
      { scope: "personal" },
    );
    expect(removed.status).toBe(200);
    expect(claudeWire(removed, "personal")?.apiKey).toBeFalsy();
    expect(readProviderApiKey("claude", { userId: o.aliceId })).toBeNull();

    // No audit row holds the key.
    const rows = JSON.stringify(officeAuditStore().list({}).items);
    expect(rows.includes(PERSONAL_KEY)).toBe(false);
  });

  it("refuses: a member at the office scope, a provider with no key, and a bad key (never echoed); nothing is saved", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    const statuses = {
      office: (
        await call(o.srv, "POST", `${ME}/claude/api-key`, alice, {
          scope: "office",
          key: OFFICE_KEY,
        })
      ).status,
      opencode: (
        await call(o.srv, "POST", `${ME}/opencode/api-key`, alice, {
          scope: "personal",
          key: PERSONAL_KEY,
        })
      ).status,
    };
    const bad = "sk-ant bad key with spaces";
    const badRes = await call(o.srv, "POST", `${ME}/claude/api-key`, alice, {
      scope: "personal",
      key: bad,
    });
    expect({ ...statuses, bad: badRes.status }).toEqual({
      office: 403,
      opencode: 404,
      bad: 422,
    });
    expect((badRes.body?.error as { code?: string } | undefined)?.code).toBe(
      "invalid_api_key",
    );
    expect(badRes.text.includes(bad)).toBe(false);
    expect(readProviderApiKey("claude", { office: true })).toBeNull();
    expect(readProviderApiKey("claude", { userId: o.aliceId })).toBeNull();
  });

  it("the owner sets the office key; every member's office wire says one is set", async () => {
    const o = await office();
    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/api-key`,
      o.morgan.rawSessionId,
      { scope: "office", key: OFFICE_KEY },
    );
    expect(set.status).toBe(200);
    expect(readProviderApiKey("claude", { office: true })).toBe(OFFICE_KEY);
    const aliceList = await call(o.srv, "GET", ME, o.alice.rawSessionId);
    expect(claudeWire(aliceList, "office")?.apiKey).toBe(true);
    expect(aliceList.text.includes(OFFICE_KEY)).toBe(false);
  });

  it("the owner sets and removes a member's own key through the member routes; an office scope there is refused, and a member cannot use them", async () => {
    const o = await office();
    const base = memberBase(o.alice.username);
    const owner = o.morgan.rawSessionId;
    const set = await call(o.srv, "POST", `${base}/claude/api-key`, owner, {
      key: OWNER_SET_KEY,
    });
    expect(set.status).toBe(200);
    expect(readProviderApiKey("claude", { userId: o.aliceId })).toBe(
      OWNER_SET_KEY,
    );
    expect(set.text.includes(OWNER_SET_KEY)).toBe(false);

    const officeScope = await call(
      o.srv,
      "POST",
      `${base}/claude/api-key`,
      owner,
      { scope: "office", key: OFFICE_KEY },
    );
    expect(officeScope.status).toBe(422);
    expect(readProviderApiKey("claude", { office: true })).toBeNull();

    const byMember = await call(
      o.srv,
      "POST",
      `${memberBase(o.bob.username)}/claude/api-key`,
      o.alice.rawSessionId,
      { key: PERSONAL_KEY },
    );
    expect(byMember.status).toBe(403);
    expect(readProviderApiKey("claude", { userId: o.bobId })).toBeNull();

    const removed = await call(
      o.srv,
      "POST",
      `${base}/claude/api-key/remove`,
      owner,
      {},
    );
    expect(removed.status).toBe(200);
    expect(readProviderApiKey("claude", { userId: o.aliceId })).toBeNull();
  });

  it("Variables refuse the private name, office-wide and personal", async () => {
    const o = await office();
    const officeWide = await call(
      o.srv,
      "PUT",
      `/api/office/env/${PRIVATE}`,
      o.morgan.rawSessionId,
      { value: "sk-ant-api03-typed" },
    );
    const personal = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/${PRIVATE}`,
      o.alice.rawSessionId,
      { value: "sk-ant-api03-typed" },
    );
    // Refused as a variable that is not valid, as an invalid name is.
    const code = (r: Res) =>
      (r.body?.error as { code?: string } | undefined)?.code;
    expect([
      officeWide.status,
      code(officeWide),
      personal.status,
      code(personal),
    ]).toEqual([400, "invalid_env", 400, "invalid_env"]);
    expect(
      buildEnvForUserId(o.aliceId, undefined, { provider: "claude" })?.[
        PRIVATE
      ],
    ).toBeUndefined();
  });
});

describe("which key a Claude engine env gets", () => {
  it("the office key reaches a member with no personal scope; her own key wins once she saves it; only Claude envs get it", async () => {
    const o = await office();
    saveProviderApiKey("claude", { office: true }, OFFICE_KEY);
    // Her variable key stays a variable: the spawn step sends it to her
    // commands (engine-env.test.ts).
    const varRes = await call(
      o.srv,
      "PUT",
      `/api/users/${encodeURIComponent(o.alice.username)}/env/ANTHROPIC_API_KEY`,
      o.alice.rawSessionId,
      { value: "sk-ant-api03-variable" },
    );
    expect(varRes.status).toBe(204);

    const claude = await spawnAgent(o.srv, "AliceClaude", o.aliceId);
    const first = await wake(o.srv, claude);
    expect([
      first.opts.env?.[PRIVATE],
      first.opts.env?.ANTHROPIC_API_KEY,
    ]).toEqual([OFFICE_KEY, "sk-ant-api03-variable"]);
    expect(envSourceForUserId(o.aliceId, PRIVATE, { provider: "claude" })).toBe(
      "office_provider_key",
    );
    // Without the option, not even the office key reaches her plain env.
    expect(buildEnvForUserId(o.aliceId)?.[PRIVATE]).toBeUndefined();

    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/api-key`,
      o.alice.rawSessionId,
      { scope: "personal", key: PERSONAL_KEY },
    );
    expect(set.status).toBe(200);
    // The save turned her personal scope on, and released her idle agent.
    expect(personalProviderActivation(o.aliceId, "claude")).toBe("api_key");
    expect(released(o.srv, claude)).toBe(true);
    const second = await wake(o.srv, claude);
    expect(second).not.toBe(first);
    expect(second.isResume).toBe(true);
    // The resumed conversation keeps its pinned root (claude-session-root.ts);
    // only the key changes.
    expect(second.opts.env?.[PRIVATE]).toBe(PERSONAL_KEY);
    // A fresh session starts in her personal home.
    const fresh = await wake(
      o.srv,
      await spawnAgent(o.srv, "AliceFresh", o.aliceId),
    );
    expect(fresh.isResume).toBe(false);
    expect([
      fresh.opts.env?.[PRIVATE],
      fresh.opts.env?.CLAUDE_CONFIG_DIR,
    ]).toEqual([PERSONAL_KEY, personalProviderHome(o.aliceId, "claude")]);
    expect(envSourceForUserId(o.aliceId, PRIVATE, { provider: "claude" })).toBe(
      "member_provider_key",
    );

    // No other consumer gets the private name: the plain env (terminal
    // panel, apps) and a Codex session.
    expect(buildEnvForUserId(o.aliceId)?.[PRIVATE]).toBeUndefined();
    expect(envSourceForUserId(o.aliceId, PRIVATE)).toBeNull();
    const codex = await spawnAgent(o.srv, "AliceCodex", o.aliceId, "codex");
    const codexSession = await wake(o.srv, codex);
    expect(codexSession.opts.env?.[PRIVATE]).toBeUndefined();
  });

  it("an active personal scope with no personal key does not take the office key", async () => {
    const o = await office();
    saveProviderApiKey("claude", { office: true }, OFFICE_KEY);
    activatePersonalProvider(o.bobId, "claude");
    signIn(personalProviderHome(o.bobId, "claude"));
    expect(
      buildEnvForUserId(o.bobId, undefined, { provider: "claude" })?.[PRIVATE],
    ).toBeUndefined();
    // The control: a member with no personal scope gets it.
    expect(
      buildEnvForUserId(o.aliceId, undefined, { provider: "claude" })?.[
        PRIVATE
      ],
    ).toBe(OFFICE_KEY);
  });

  it("the private name from any other layer never reaches a consumer, Claude or not", async () => {
    const o = await office();
    const base = { PATH: "/usr/bin", [PRIVATE]: "sk-ant-api03-from-base" };
    expect(buildEnvForUserId(o.bobId, base)?.[PRIVATE]).toBeUndefined();
    expect(
      buildEnvForUserId(o.bobId, base, { provider: "claude" })?.[PRIVATE],
    ).toBeUndefined();
    // With a key in the store, the store's value wins over the base's.
    saveProviderApiKey("claude", { office: true }, OFFICE_KEY);
    expect(
      buildEnvForUserId(o.bobId, base, { provider: "claude" })?.[PRIVATE],
    ).toBe(OFFICE_KEY);
    removeProviderApiKey("claude", { office: true });
  });
});

describe("the reading and the label", () => {
  it("her key: API billing, hers; the office key: API billing, the office's", async () => {
    const o = await office();
    saveProviderApiKey("claude", { office: true }, OFFICE_KEY);
    const bobAgent = await spawnAgent(o.srv, "BobAgent", o.bobId);
    await wake(o.srv, bobAgent);
    const bob = await o.srv.agentManager.getAgentSubscriptionUsage(bobAgent);
    expect({ signIn: bob.signIn, auth: bob.auth }).toEqual({
      signIn: "office",
      auth: "api_key",
    });

    const set = await call(
      o.srv,
      "POST",
      `${ME}/claude/api-key`,
      o.alice.rawSessionId,
      { scope: "personal", key: PERSONAL_KEY },
    );
    expect(set.status).toBe(200);
    const aliceAgent = await spawnAgent(o.srv, "AliceAgent", o.aliceId);
    await wake(o.srv, aliceAgent);
    const alice =
      await o.srv.agentManager.getAgentSubscriptionUsage(aliceAgent);
    expect({ signIn: alice.signIn, auth: alice.auth }).toEqual({
      signIn: "individual",
      auth: "api_key",
    });
  });
});

describe("turning the personal scope off", () => {
  it("removing the key turns off the scope its save turned on, and releases her agent", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    await call(o.srv, "POST", `${ME}/claude/api-key`, alice, {
      scope: "personal",
      key: PERSONAL_KEY,
    });
    const agent = await spawnAgent(o.srv, "AliceAgent", o.aliceId);
    const first = await wake(o.srv, agent);
    expect(first.opts.env?.[PRIVATE]).toBe(PERSONAL_KEY);
    const removed = await call(
      o.srv,
      "POST",
      `${ME}/claude/api-key/remove`,
      alice,
      { scope: "personal" },
    );
    expect(removed.status).toBe(200);
    expect(personalProviderActivation(o.aliceId, "claude")).toBeNull();
    expect(released(o.srv, agent)).toBe(true);
    const second = await wake(o.srv, agent);
    expect(second.opts.env?.[PRIVATE]).toBeUndefined();
  });

  it("a scope a sign-in turned on stays on when the key is removed", async () => {
    const o = await office();
    activatePersonalProvider(o.bobId, "claude");
    signIn(personalProviderHome(o.bobId, "claude"));
    const bob = o.bob.rawSessionId;
    await call(o.srv, "POST", `${ME}/claude/api-key`, bob, {
      scope: "personal",
      key: PERSONAL_KEY,
    });
    expect(personalProviderActivation(o.bobId, "claude")).toBe(true);
    await call(o.srv, "POST", `${ME}/claude/api-key/remove`, bob, {
      scope: "personal",
    });
    expect(personalProviderActivation(o.bobId, "claude")).toBe(true);
  });

  it("key, then sign-in, then sign-out: the scope stays on with the key; the key's removal then turns it off", async () => {
    const o = await office();
    const alice = o.alice.rawSessionId;
    await call(o.srv, "POST", `${ME}/claude/api-key`, alice, {
      scope: "personal",
      key: PERSONAL_KEY,
    });
    expect(personalProviderActivation(o.aliceId, "claude")).toBe("api_key");
    // A sign-in takes the scope over.
    signIn(personalProviderHome(o.aliceId, "claude"));
    activatePersonalProvider(o.aliceId, "claude");
    expect(personalProviderActivation(o.aliceId, "claude")).toBe(true);

    const out = await call(o.srv, "POST", `${ME}/claude/disconnect`, alice, {
      scope: "personal",
    });
    expect(out.status).toBe(200);
    expect(
      existsSync(credentials(personalProviderHome(o.aliceId, "claude"))),
    ).toBe(false);
    expect(personalProviderActivation(o.aliceId, "claude")).toBe("api_key");
    expect(
      buildEnvForUserId(o.aliceId, undefined, { provider: "claude" })?.[
        PRIVATE
      ],
    ).toBe(PERSONAL_KEY);

    await call(o.srv, "POST", `${ME}/claude/api-key/remove`, alice, {
      scope: "personal",
    });
    expect(personalProviderActivation(o.aliceId, "claude")).toBeNull();
    rmSync(personalProviderHome(o.aliceId, "claude"), {
      recursive: true,
      force: true,
    });
  });
});
