// restart_office on the Isomux Cloud MCP and the dashboard's /api/restart
// share one action (task 9889a8f9 S2). These cases run against a real
// Postgres schema with a real app grant and bearer, so the tool reaches the
// same requestRestart the dashboard does: a reboot operation is opened for the
// account's own office, and only there.
//
// The web facade's store is the test schema, put in its slot. auth() needs a
// Next request, so the session is a stand-in; everything else is real.

import { createHash } from "node:crypto";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createGrant, exchangeCode, type AppScope } from "./app-access.ts";
import { accountForDevSignIn, reserveOffice } from "./signup.ts";
import type { Store } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";

const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");
const ORIGIN = "https://cloud.example";
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT = {
  clientId: "https://assistant.example/client.json",
  name: "Assistant",
  host: "assistant.example",
};
const REDIRECT = "https://assistant.example/callback";
const VERIFIER = "r".repeat(43);
let nextProviderId = 203474835;

// The web modules load by a computed path, as in web-enterprise.test.ts: a
// literal import would pull Next's types into the root type check.
const WEB = path.join(import.meta.dir, "web");
const AUTH_MODULE = path.join(WEB, "auth.ts");
const realAuth = { ...(await import(AUTH_MODULE)) } as Record<string, unknown>;
/** What auth() gives the route: the signed-in account. */
let session: { accountId: string; expires: string } | null = null;
await mock.module(AUTH_MODULE, () => ({
  ...realAuth,
  auth: async () => session,
}));

const oldAuthUrl = process.env.AUTH_URL;
process.env.AUTH_URL = ORIGIN;

const { handleCloudMcp } = (await import(
  path.join(WEB, "lib/cloud-mcp.server.ts")
)) as { handleCloudMcp: (request: Request) => Promise<Response> };
const { POST: restartPost } = (await import(
  path.join(WEB, "app/api/restart/route.ts")
)) as { POST: (request: Request) => Promise<Response> };

const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  session = null;
  delete (globalThis as { [STORE_SLOT]?: unknown })[STORE_SLOT];
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await mock.module(AUTH_MODULE, () => realAuth);
  if (oldAuthUrl === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = oldAuthUrl;
});

interface Bed {
  store: Store;
  accountId: string;
  instanceId: string;
  officeName: string;
}

/** An account with a reserved office whose box exists at the provider. */
async function bed(email: string, officeName: string, store?: Store) {
  const s = store ?? (await openTestStore());
  if (!store)
    (globalThis as { [STORE_SLOT]?: { opening?: Promise<Store> } })[
      STORE_SLOT
    ] = { opening: Promise.resolve(s) };
  const account = await accountForDevSignIn(s, email);
  const reserved = await reserveOffice(s, {
    accountId: account.id,
    officeName,
    plan: "office",
  });
  if (!reserved.ok) throw new Error(reserved.reason);
  const instanceId = reserved.reservation.instance_id;
  const asset = (await s.assetForInstance(instanceId))!;
  await s.casAsset(asset.id, asset.version, {
    provider_id: String(nextProviderId++),
    asset_state: "active",
  });
  return { store: s, accountId: account.id, instanceId, officeName } as Bed;
}

/** A real grant and access token for the account, with these scopes. */
async function bearerFor(
  store: Store,
  accountId: string,
  scopes: AppScope[],
): Promise<string> {
  const grant = await createGrant(store, {
    accountId,
    client: CLIENT,
    redirectUri: REDIRECT,
    scopes,
    codeChallenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    resource: RESOURCE,
  });
  if (!grant.ok) throw new Error(grant.reason);
  const tokens = await exchangeCode(store, {
    code: grant.code,
    codeVerifier: VERIFIER,
    redirectUri: REDIRECT,
    clientId: CLIENT.clientId,
    resource: RESOURCE,
  });
  if (!tokens.ok) throw new Error(tokens.error);
  return tokens.tokens.accessToken;
}

async function connect(bearer: string): Promise<Client> {
  const client = new Client({ name: "restart-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
    fetch: async (input, init) => handleCloudMcp(new Request(input, init)),
  });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function body(result: unknown): Record<string, unknown> {
  const parts = (result as { content?: { type: string; text?: string }[] })
    .content;
  const text = (parts ?? [])
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("");
  return JSON.parse(text) as Record<string, unknown>;
}

async function reboots(store: Store, instanceId: string): Promise<number> {
  return (await store.operationsFor(instanceId)).filter(
    (op) => op.kind === "reboot",
  ).length;
}

async function appCalls(store: Store) {
  return store.sqlAll<{ target: string; outcome: string; actor: string }>(
    "select target, outcome, actor from audit_events where action = 'app.call' order by seq",
  );
}

describe("restart_office", () => {
  test("restarts the account's own office through the dashboard's verb, audited both ways", async () => {
    const b = await bed("mcp-restart@example.com", "cp-restart");
    const client = await connect(
      await bearerFor(b.store, b.accountId, ["read", "offices"]),
    );
    expect(await reboots(b.store, b.instanceId)).toBe(0);

    const result = await client.callTool({
      name: "restart_office",
      arguments: { office: b.officeName },
    });

    expect(result.isError).not.toBe(true);
    expect(body(result)).toStrictEqual({
      restarting: true,
      office: b.officeName,
    });
    expect(await reboots(b.store, b.instanceId)).toBe(1);
    // The verb keeps its own account row; the MCP layer adds app.call.
    const verbRows = await b.store.sqlAll<{ actor: string }>(
      "select actor from audit_events where action = 'request_restart' and instance_id = $1",
      [b.instanceId],
    );
    expect(verbRows.map((r) => r.actor)).toStrictEqual([
      `account:${b.accountId}`,
    ]);
    const calls = await appCalls(b.store);
    expect(calls.length).toBe(1);
    expect(calls[0]).toMatchObject({
      target: "restart_office",
      outcome: "succeeded",
    });
  });

  test("another account's office is not found, and nothing is opened there", async () => {
    const mine = await bed("mcp-restart-mine@example.com", "cp-mine");
    const theirs = await bed(
      "mcp-restart-theirs@example.com",
      "cp-theirs",
      mine.store,
    );
    const client = await connect(
      await bearerFor(mine.store, mine.accountId, ["read", "offices"]),
    );

    const result = await client.callTool({
      name: "restart_office",
      arguments: { office: theirs.officeName },
    });

    expect(result.isError).toBe(true);
    expect(body(result).error).toBe("not_found");
    expect(await reboots(mine.store, theirs.instanceId)).toBe(0);
    expect(await reboots(mine.store, mine.instanceId)).toBe(0);
    const calls = await appCalls(mine.store);
    expect(calls.map((c) => [c.target, c.outcome])).toStrictEqual([
      ["restart_office", "failed"],
    ]);
  });

  test("a refusal from the verb comes back as an error with its code and words", async () => {
    const b = await bed("mcp-restart-twice@example.com", "cp-twice");
    const client = await connect(
      await bearerFor(b.store, b.accountId, ["read", "offices"]),
    );
    const first = await client.callTool({
      name: "restart_office",
      arguments: { office: b.officeName },
    });
    expect(first.isError).not.toBe(true);

    const second = await client.callTool({
      name: "restart_office",
      arguments: { office: b.officeName },
    });

    expect(second.isError).toBe(true);
    const refused = body(second);
    expect(refused.error).toBe("restart_in_progress");
    expect(typeof refused.message).toBe("string");
    expect((refused.message as string).length).toBeGreaterThan(0);
    expect(refused.message).not.toBe(refused.error);
    expect(await reboots(b.store, b.instanceId)).toBe(1);
  });

  test("a read-only grant neither lists nor runs restart_office", async () => {
    const b = await bed("mcp-restart-read@example.com", "cp-read");
    const client = await connect(
      await bearerFor(b.store, b.accountId, ["read"]),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain("restart_office");

    let refused: boolean;
    try {
      const result = await client.callTool({
        name: "restart_office",
        arguments: { office: b.officeName },
      });
      refused = result.isError === true;
    } catch {
      refused = true;
    }

    expect(refused).toBe(true);
    expect(await reboots(b.store, b.instanceId)).toBe(0);
  });
});

describe("/api/restart", () => {
  function post(instanceId: string): Request {
    return new Request(`${ORIGIN}/api/restart`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ instanceId }),
    });
  }

  test("still restarts the signed-in account's office", async () => {
    const b = await bed("dash-restart@example.com", "cp-dash");
    session = {
      accountId: b.accountId,
      expires: new Date(Date.now() + 3_600_000).toISOString(),
    };

    const response = await restartPost(post(b.instanceId));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(await reboots(b.store, b.instanceId)).toBe(1);
  });

  test("another account's office answers not_found, never not_yours", async () => {
    const mine = await bed("dash-mine@example.com", "cp-dash-mine");
    const theirs = await bed(
      "dash-theirs@example.com",
      "cp-dash-theirs",
      mine.store,
    );
    session = {
      accountId: mine.accountId,
      expires: new Date(Date.now() + 3_600_000).toISOString(),
    };

    const response = await restartPost(post(theirs.instanceId));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(await reboots(mine.store, theirs.instanceId)).toBe(0);
  });
});
