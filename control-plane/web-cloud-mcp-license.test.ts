// rename_license_office and remove_license_office on the Isomux Cloud MCP
// (task 9889a8f9 S3) call the same enterprise.ts verbs as the account page's
// /api/enterprise/offices/{rename,remove}. These cases run against a real
// Postgres schema with a real app grant and bearer: the office row changes,
// the verb writes its enterprise.office_* row and the MCP layer its app.call,
// and an office of another enterprise is not found and left as it was.
//
// The web modules load by a computed path (as in web-enterprise.test.ts) so
// the root type check does not pull in Next's types.

import { createHash } from "node:crypto";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createGrant, exchangeCode, type AppScope } from "./app-access.ts";
import {
  createEnterprise,
  enterpriseSecret,
  MAX_OFFICE_NAME_LENGTH,
  recordSeats,
  signAgreement,
} from "./enterprise.ts";
import { accountForDevSignIn } from "./signup.ts";
import type { Store } from "./store.ts";
import {
  openTestStore,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";

const STORE_SLOT = Symbol.for("isomux.control-plane.web.store");
const ORIGIN = "https://cloud.example";
const RESOURCE = `${ORIGIN}/mcp`;
const AUTH_SECRET = "fixture-secret-cloud-mcp-license-0123456789";
const CLIENT = {
  clientId: "https://assistant.example/client.json",
  name: "Assistant",
  host: "assistant.example",
};
const REDIRECT = "https://assistant.example/callback";
const VERIFIER = "l".repeat(43);
const A = "a".repeat(32);
const B = "b".repeat(32);
const C = "c".repeat(32);

const oldAuthUrl = process.env.AUTH_URL;
const oldSecret = process.env.AUTH_SECRET;
process.env.AUTH_URL = ORIGIN;
process.env.AUTH_SECRET = AUTH_SECRET;

const WEB = path.join(import.meta.dir, "web");
const { handleCloudMcp } = (await import(
  path.join(WEB, "lib/cloud-mcp.server.ts")
)) as { handleCloudMcp: (request: Request) => Promise<Response> };

const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  delete (globalThis as { [STORE_SLOT]?: unknown })[STORE_SLOT];
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(() => {
  if (oldAuthUrl === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = oldAuthUrl;
  if (oldSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = oldSecret;
});

interface Bed {
  store: Store;
  /** Acme's IT, with a signed license and offices A and B. */
  acme: string;
  acmeId: string;
  /** Globex's IT, with a signed license and office C. */
  globex: string;
  globexId: string;
  /** A signed-in account with no license. */
  none: string;
}

async function licensed(
  store: Store,
  email: string,
  offices: string[],
): Promise<{ accountId: string; enterpriseId: string }> {
  const accountId = (await accountForDevSignIn(store, email)).id;
  const made = await createEnterprise(store, accountId, {
    company: email,
    billingEmail: email,
    plan: "monthly",
    seats: 50,
  });
  if (!made.ok) throw new Error(JSON.stringify(made));
  const signed = await signAgreement(store, accountId, {
    name: "Ada Admin",
    title: "IT Director",
    authority: true,
  });
  if (!signed.ok) throw new Error(JSON.stringify(signed));
  const secret = enterpriseSecret(AUTH_SECRET, made.id, 1);
  for (const office of offices) {
    const joined = await recordSeats(store, AUTH_SECRET, secret, {
      office,
      members: 2,
      add: true,
    });
    if (!joined.ok) throw new Error(JSON.stringify(joined));
  }
  return { accountId, enterpriseId: made.id };
}

async function bed(): Promise<Bed> {
  const store = await openTestStore();
  (globalThis as { [STORE_SLOT]?: { opening?: Promise<Store> } })[STORE_SLOT] =
    { opening: Promise.resolve(store) };
  const acme = await licensed(store, "it@acme.example", [A, B]);
  const globex = await licensed(store, "it@globex.example", [C]);
  const none = (await accountForDevSignIn(store, "none@example.com")).id;
  return {
    store,
    acme: acme.accountId,
    acmeId: acme.enterpriseId,
    globex: globex.accountId,
    globexId: globex.enterpriseId,
    none,
  };
}

async function connect(
  store: Store,
  accountId: string,
  scopes: AppScope[],
): Promise<Client> {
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
  const client = new Client({ name: "license-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(RESOURCE), {
      requestInit: {
        headers: { Authorization: `Bearer ${tokens.tokens.accessToken}` },
      },
      fetch: async (input, init) => handleCloudMcp(new Request(input, init)),
    }),
  );
  clients.push(client);
  return client;
}

function body(result: unknown): Record<string, unknown> {
  const parts = (result as { content?: { type: string; text?: string }[] })
    .content;
  return JSON.parse(
    (parts ?? [])
      .filter((p) => p.type === "text")
      .map((p) => p.text ?? "")
      .join(""),
  ) as Record<string, unknown>;
}

async function officeRow(store: Store, enterpriseId: string, id: string) {
  return store.sqlGet<{ name: string | null; removed_at: string | null }>(
    "select name, removed_at from enterprise_offices where enterprise_id = $1 and id = $2",
    [enterpriseId, id],
  );
}

async function audit(store: Store, action: string) {
  return store.sqlAll<{ target: string | null; outcome: string }>(
    "select target, outcome from audit_events where action = $1 order by seq",
    [action],
  );
}

describe("get_license", () => {
  test("names each office by its id", async () => {
    const b = await bed();
    const client = await connect(b.store, b.acme, ["read"]);
    const license = body(
      await client.callTool({ name: "get_license", arguments: {} }),
    );
    const offices = license.offices as { id: string }[];
    expect(offices.map((o) => o.id).sort()).toStrictEqual([A, B]);
  });
});

describe("rename_license_office", () => {
  test("renames the account's own office through the account page's verb, audited both ways", async () => {
    const b = await bed();
    const client = await connect(b.store, b.acme, ["read", "license"]);
    expect((await officeRow(b.store, b.acmeId, A))?.name).toBeNull();

    const result = await client.callTool({
      name: "rename_license_office",
      arguments: { office: A, name: "Berlin" },
    });

    expect(result.isError).not.toBe(true);
    expect(body(result)).toStrictEqual({ renamed: true });
    expect((await officeRow(b.store, b.acmeId, A))?.name).toBe("Berlin");
    expect((await officeRow(b.store, b.acmeId, B))?.name).toBeNull();
    expect((await audit(b.store, "enterprise.office_renamed")).length).toBe(1);
    expect(await audit(b.store, "app.call")).toStrictEqual([
      { target: "rename_license_office", outcome: "succeeded" },
    ]);
  });

  test("another enterprise's office is not found, and its name is left as it was", async () => {
    const b = await bed();
    const client = await connect(b.store, b.acme, ["read", "license"]);

    const result = await client.callTool({
      name: "rename_license_office",
      arguments: { office: C, name: "Taken" },
    });

    expect(result.isError).toBe(true);
    expect(body(result).error).toBe("not_found");
    expect((await officeRow(b.store, b.globexId, C))?.name).toBeNull();
    expect((await audit(b.store, "enterprise.office_renamed")).length).toBe(0);
    expect(await audit(b.store, "app.call")).toStrictEqual([
      { target: "rename_license_office", outcome: "failed" },
    ]);
  });

  test("a name the verb refuses is invalid; an account with no license is no_license", async () => {
    const b = await bed();
    const client = await connect(b.store, b.acme, ["read", "license"]);
    const blank = await client.callTool({
      name: "rename_license_office",
      arguments: { office: A, name: "   " },
    });
    expect(blank.isError).toBe(true);
    expect(body(blank).error).toBe("invalid");
    expect((await officeRow(b.store, b.acmeId, A))?.name).toBeNull();

    // One past the verb's bound is refused before any change.
    const long = await client.callTool({
      name: "rename_license_office",
      arguments: { office: A, name: "x".repeat(MAX_OFFICE_NAME_LENGTH + 1) },
    });
    expect(long.isError).toBe(true);
    expect((await officeRow(b.store, b.acmeId, A))?.name).toBeNull();
    // The bound itself is allowed.
    const longest = await client.callTool({
      name: "rename_license_office",
      arguments: { office: A, name: "y".repeat(MAX_OFFICE_NAME_LENGTH) },
    });
    expect(longest.isError).not.toBe(true);

    const noLicense = await connect(b.store, b.none, ["read", "license"]);
    const refused = await noLicense.callTool({
      name: "rename_license_office",
      arguments: { office: A, name: "Mine" },
    });
    expect(refused.isError).toBe(true);
    expect(body(refused).error).toBe("no_license");
  });
});

describe("remove_license_office", () => {
  test("removes the account's own office through the account page's verb, audited both ways", async () => {
    const b = await bed();
    const client = await connect(b.store, b.acme, ["read", "license"]);

    const result = await client.callTool({
      name: "remove_license_office",
      arguments: { office: B },
    });

    expect(result.isError).not.toBe(true);
    expect(body(result)).toStrictEqual({ removed: true });
    expect((await officeRow(b.store, b.acmeId, B))?.removed_at).not.toBeNull();
    expect((await officeRow(b.store, b.acmeId, A))?.removed_at).toBeNull();
    expect((await audit(b.store, "enterprise.office_removed")).length).toBe(1);
    expect(await audit(b.store, "app.call")).toStrictEqual([
      { target: "remove_license_office", outcome: "succeeded" },
    ]);
    // A removed office is gone from the license the app reads.
    const license = body(
      await client.callTool({ name: "get_license", arguments: {} }),
    );
    expect(
      (license.offices as { id: string }[]).map((o) => o.id),
    ).toStrictEqual([A]);
  });

  test("another enterprise's office is not found, and it stays", async () => {
    const b = await bed();
    const client = await connect(b.store, b.acme, ["read", "license"]);

    const result = await client.callTool({
      name: "remove_license_office",
      arguments: { office: C },
    });

    expect(result.isError).toBe(true);
    expect(body(result).error).toBe("not_found");
    expect((await officeRow(b.store, b.globexId, C))?.removed_at).toBeNull();
    expect((await audit(b.store, "enterprise.office_removed")).length).toBe(0);
  });
});

describe("a grant without the license scope", () => {
  test.each([[["read"]], [["read", "offices"]]] as const)(
    "%p neither lists nor runs the license tools",
    async (scopes) => {
      const b = await bed();
      const client = await connect(b.store, b.acme, [...scopes]);
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      for (const name of [
        "rename_license_office",
        "remove_license_office",
        "start_license",
        "set_seats",
        "manage_license_billing",
      ])
        expect([name, names.includes(name)]).toStrictEqual([name, false]);

      for (const [name, args] of [
        ["rename_license_office", { office: A, name: "Nope" }],
        ["remove_license_office", { office: A }],
      ] as const) {
        let refused: boolean;
        try {
          refused =
            (await client.callTool({ name, arguments: args })).isError === true;
        } catch {
          refused = true;
        }
        expect([name, refused]).toStrictEqual([name, true]);
      }
      const row = await officeRow(b.store, b.acmeId, A);
      expect(row).toStrictEqual({ name: null, removed_at: null });
    },
  );
});
