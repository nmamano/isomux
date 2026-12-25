// The Isomux Cloud MCP's "offices" scope (task 9889a8f9 S2): restart_office
// and the billing tools that only give back a link to a filled-in dashboard
// page; the per-address limit that counts only calls with no valid
// credential; and the pages that show the new scope or take the links.
//
// The control-plane services are recorded stand-ins, as in
// web-app-access.test.ts. The real restart against a database is in
// control-plane/web-cloud-mcp-restart.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Session } from "next-auth";
import * as authModule from "./auth";
import * as requestModule from "./lib/i18n/request.server";
import * as requestAddressModule from "./lib/request-address.server";
import * as servicesModule from "./lib/services.server";
import type { AppCaller, AppScope, TokenResult } from "../app-access.ts";
import type { ProgressView } from "./lib/services.server";
import { appIpLimiter } from "./lib/rate-limit.server";
import registryEntry from "./server.json";

const ORIGIN = "https://cloud.example";
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_ID = "https://assistant.example/client.json";
const REDIRECT = "https://assistant.example/callback";
const ACCESS_TOKEN = "access-token-s2";
const VERIFIER = "v".repeat(43);

const PLAN_IDS = ["office", "team"];
const LINK_TOOLS = [
  "cancel_office",
  "create_office",
  "manage_billing",
  "reinstate_office",
  "undo_cancel",
];
const READ_TOOLS = [
  "get_account",
  "get_license",
  "get_office_status",
  "list_offices",
];

const view: ProgressView = {
  asOf: 0,
  instanceId: "internal-instance-id",
  officeName: "north",
  hostname: "north.isomux.app",
  sshTarget: null,
  plan: "office",
  tier: {
    label: "Entry",
    specification: "4 vCPU, 8 GB RAM, 100 GB SSD",
    customerPrice: { amounts: { USD: 9, EUR: 8 }, billingPeriod: "month" },
    currency: "EUR" as const,
  },
  serviceState: "live",
  goal: "live",
  origin: "created",
  steps: [],
  otherOperations: [],
  ready: true,
  ended: false,
  attention: [],
  access: { state: "held", expiresAt: null, ceilingProven: true },
  handoff: {
    canMint: true,
    invite: { state: "none", operationId: null, mintedAt: 1 },
    revocation: { state: "none", customerConfirmed: false, confirmedAt: null },
  },
  serverKey: { state: "installed", deadline: null },
  liveness: null,
  checkoutOver: false,
  restart: { state: "none", active: false, lastRequestedAt: null },
  subscription: {
    status: "active",
    currentPeriodEnd: Date.UTC(2027, 1, 14),
    cancelAtPeriodEnd: false,
    comped: false,
    endedAt: null,
    customerCancelled: false,
    scheduledEndBy: null,
    cancellationPolicy: "launch",
  },
  lifecycle: null,
};

let session: Session | null = null;
let caller: AppCaller = {
  accountId: "account-s2",
  grantId: "grant-s2",
  clientId: CLIENT_ID,
  scopes: ["read", "offices"],
};
/** The office the account owns under each name; null for any other name. */
let ownsAny = true;
let bearerLookups = 0;
let tokenCalls = 0;
let tokenResult: TokenResult = {
  ok: true,
  tokens: {
    accessToken: ACCESS_TOKEN,
    refreshToken: "refresh-s2",
    expiresIn: 3600,
    scopes: ["read", "offices"],
  },
};
let appCalls: { tool: string; outcome: string }[] = [];
let grantCalls: { scopes: readonly AppScope[] }[] = [];
let appGrants: Record<string, unknown>[] = [];
/** Every service call that changes something or reaches Stripe. None of the
 * link tools may make one. */
let changes: string[] = [];
const clients: Client[] = [];

const realAuth = { ...authModule };
const realRequest = { ...requestModule };
const realRequestAddress = { ...requestAddressModule };
const realServices = { ...servicesModule };
const oldAuthUrl = process.env.AUTH_URL;
process.env.AUTH_URL = ORIGIN;

const recordChange =
  (name: string) =>
  async (..._args: unknown[]) => {
    changes.push(name);
    return { ok: false, code: "test", reason: "test" };
  };

await mock.module("./auth", () => ({
  ...realAuth,
  auth: async () => session,
}));
await mock.module("./lib/i18n/request.server", () => ({
  ...realRequest,
  languageForRequest: async () => "en",
}));
await mock.module("./lib/request-address.server", () => ({
  ...realRequestAddress,
  requestClientKey: async () => "192.0.2.1",
}));
await mock.module("./lib/services.server", () => ({
  ...realServices,
  checkTrustedOrigin: async (origin: string | null) =>
    origin === ORIGIN
      ? { ok: true, origin: ORIGIN }
      : { ok: false, reason: "untrusted origin" },
  appAccessOrigins: () => ({ issuer: ORIGIN, resource: RESOURCE }),
  appClientFor: async () => ({
    ok: true,
    client: {
      clientId: CLIENT_ID,
      name: "Assistant",
      host: "assistant.example",
      redirectUris: [REDIRECT],
    },
  }),
  appRedirectMatches: async (registered: readonly string[], given: string) =>
    registered.includes(given),
  createAppGrantFor: async (input: { scopes: readonly AppScope[] }) => {
    grantCalls.push(input);
    return { ok: true, code: "code-s2", grantId: "grant-s2" };
  },
  exchangeAppCodeFor: async () => {
    tokenCalls += 1;
    return tokenResult;
  },
  refreshAppTokensFor: async () => {
    tokenCalls += 1;
    return tokenResult;
  },
  appCallerFor: async (token: string) => {
    bearerLookups += 1;
    return token === ACCESS_TOKEN ? caller : null;
  },
  recordAppCallFor: async (_c: AppCaller, tool: string, outcome: string) => {
    appCalls.push({ tool, outcome });
  },
  appGrantsFor: async () => appGrants,
  accountSettings: async () => ({ email: "owner@example.test", google: true }),
  officeRouteForAccount: async (accountId: string, routeKey: string) =>
    ownsAny && accountId === "account-s2"
      ? { ...view, officeName: routeKey }
      : null,
  plans: async () =>
    PLAN_IDS.map((id) => ({
      id,
      label: id,
      specification: "spec",
      customerPrice: null,
    })),
  signupPageState: async () => ({ kind: "paid" }),
  restartOfficeFor: recordChange("restartOfficeFor"),
  requestCancel: recordChange("requestCancel"),
  requestUncancel: recordChange("requestUncancel"),
  reinstateOffice: recordChange("reinstateOffice"),
  hostedPortalFor: recordChange("hostedPortalFor"),
  signUpOffice: recordChange("signUpOffice"),
  continueSignup: recordChange("continueSignup"),
}));

const { POST: mcpPost } = await import("./app/mcp/route");
const { POST: tokenPost } = await import("./app/oauth/token/route");
const { POST: authorizePost } = await import("./app/api/oauth/authorize/route");
const { default: consentPage } = await import("./app/oauth/authorize/page");
const { default: accountPage } = await import("./app/account/page");
const { default: officePage } = await import("./app/office/[officeKey]/page");

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
});

afterAll(async () => {
  await mock.module("./auth", () => realAuth);
  await mock.module("./lib/i18n/request.server", () => realRequest);
  await mock.module("./lib/request-address.server", () => realRequestAddress);
  await mock.module("./lib/services.server", () => realServices);
  if (oldAuthUrl === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = oldAuthUrl;
});

beforeEach(() => {
  session = {
    accountId: "account-s2",
    user: { email: "owner@example.test" },
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  };
  caller = {
    accountId: "account-s2",
    grantId: "grant-s2",
    clientId: CLIENT_ID,
    scopes: ["read", "offices"],
  };
  ownsAny = true;
  bearerLookups = 0;
  tokenCalls = 0;
  tokenResult = {
    ok: true,
    tokens: {
      accessToken: ACCESS_TOKEN,
      refreshToken: "refresh-s2",
      expiresIn: 3600,
      scopes: ["read", "offices"],
    },
  };
  appCalls = [];
  grantCalls = [];
  appGrants = [];
  changes = [];
});

async function connect(): Promise<Client> {
  const client = new Client({ name: "s2-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } },
    fetch: async (input, init) => mcpPost(new Request(input, init)),
  });
  await client.connect(transport);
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

async function linkOf(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<URL> {
  const result = await client.callTool({ name, arguments: args });
  expect([name, result.isError === true]).toStrictEqual([name, false]);
  const out = body(result);
  expect(Object.keys(out)).toStrictEqual(["url"]);
  return new URL(out.url as string);
}

describe("tools/list per scope", () => {
  test("read + offices lists restart_office as destructive and the link tools as read-only", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toStrictEqual(
      [...READ_TOOLS, ...LINK_TOOLS, "restart_office"].sort(),
    );
    for (const tool of tools) {
      expect([tool.name, (tool.title ?? "").length > 0]).toStrictEqual([
        tool.name,
        true,
      ]);
      expect([tool.name, tool.annotations?.openWorldHint]).toStrictEqual([
        tool.name,
        false,
      ]);
    }
    const restart = tools.find((t) => t.name === "restart_office")!;
    expect(restart.annotations?.destructiveHint).toBe(true);
    expect(restart.annotations?.readOnlyHint).not.toBe(true);
    for (const name of LINK_TOOLS) {
      const tool = tools.find((t) => t.name === name)!;
      expect([name, tool.annotations?.readOnlyHint]).toStrictEqual([
        name,
        true,
      ]);
    }
  });

  test("a read-only grant lists none of the offices tools and cannot call one", async () => {
    caller = { ...caller, scopes: ["read"] };
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toStrictEqual(READ_TOOLS);

    for (const name of [...LINK_TOOLS, "restart_office"]) {
      let refused: boolean;
      try {
        const result = await client.callTool({
          name,
          arguments: { office: "north" },
        });
        refused = result.isError === true;
        expect(JSON.stringify(result)).not.toContain(ORIGIN);
      } catch {
        refused = true;
      }
      expect([name, refused]).toStrictEqual([name, true]);
    }
    expect(changes.length).toBe(0);
  });
});

describe("billing changes come back as dashboard links", () => {
  const OFFICE_LINKS = [
    ["cancel_office", "cancel"],
    ["undo_cancel", "uncancel"],
    ["reinstate_office", "reinstate"],
    ["manage_billing", "billing"],
  ] as const;

  test.each(OFFICE_LINKS)(
    "%s gives the office page on this site with confirm=%s, and changes nothing",
    async (tool, confirm) => {
      const client = await connect();
      // A name with characters that end a path segment or start a query:
      // the URL must still name exactly this office.
      for (const office of ["north", "a b#c?d/e"]) {
        const url = await linkOf(client, tool, { office });
        expect(url.origin).toBe(ORIGIN);
        const segments = url.pathname.split("/");
        expect(segments.length).toBe(3);
        expect(segments[1]).toBe("office");
        expect(decodeURIComponent(segments[2])).toBe(office);
        expect([...url.searchParams.entries()]).toStrictEqual([
          ["confirm", confirm],
        ]);
        expect(url.hash).toBe("");
      }
      expect(changes.length).toBe(0);
      expect(appCalls).toStrictEqual([
        { tool, outcome: "succeeded" },
        { tool, outcome: "succeeded" },
      ]);
    },
  );

  test.each(OFFICE_LINKS)(
    "%s for an office that is not the account's is not found, with no link",
    async (tool) => {
      ownsAny = false;
      const client = await connect();
      const result = await client.callTool({
        name: tool,
        arguments: { office: "someone-else" },
      });
      expect(result.isError).toBe(true);
      expect(body(result).error).toBe("not_found");
      expect(JSON.stringify(result)).not.toContain("/office/");
      expect(changes.length).toBe(0);
      expect(appCalls).toStrictEqual([{ tool, outcome: "failed" }]);
    },
  );

  test("create_office gives the new-office form with the name and plan filled in", async () => {
    const client = await connect();
    const url = await linkOf(client, "create_office", {
      name: "acme",
      plan: "team",
    });
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/signup");
    expect(url.searchParams.get("name")).toBe("acme");
    expect(url.searchParams.get("plan")).toBe("team");
    expect(url.searchParams.get("another")).toBe("1");

    const bare = await linkOf(client, "create_office", {});
    expect(bare.origin).toBe(ORIGIN);
    expect(bare.pathname).toBe("/signup");
    expect(bare.searchParams.get("another")).toBe("1");

    expect(changes.length).toBe(0);
  });

  test("create_office with a plan this site does not sell names the plans it does", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "create_office",
      arguments: { plan: "unknown-plan" },
    });
    expect(result.isError).toBe(true);
    const out = body(result);
    expect(out.error).toBe("unknown_plan");
    expect(out.plans).toStrictEqual(PLAN_IDS);
    expect(JSON.stringify(out)).not.toContain("/signup");
    expect(changes.length).toBe(0);
    expect(appCalls).toStrictEqual([
      { tool: "create_office", outcome: "failed" },
    ]);
  });
});

// THE PER-ADDRESS LIMIT counts only calls that did a lookup and failed. Every
// Claude user calls from Claude's addresses, so a valid bearer, a call with
// no bearer (which needs no lookup) and a good token exchange spend nothing.

let nextAddress = 1;
function freshAddress(): string {
  return `203.0.113.${nextAddress++}`;
}

/** The limit, read from the limiter itself on an address of its own. */
function limitOf(): number {
  const probe = freshAddress();
  let n = 0;
  while (appIpLimiter.take(probe).allowed) n += 1;
  return n;
}

/** An address with exactly one call left in its window. */
function oneLeft(): string {
  const address = freshAddress();
  const limit = limitOf();
  for (let i = 0; i < limit - 1; i += 1) appIpLimiter.take(address);
  return address;
}

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
});

function mcpCall(address: string, authorization?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-forwarded-for": address,
  };
  if (authorization !== undefined) headers.authorization = authorization;
  return mcpPost(
    new Request(RESOURCE, { method: "POST", headers, body: INITIALIZE }),
  );
}

function tokenCall(
  address: string,
  fields: Record<string, string>,
): Promise<Response> {
  return tokenPost(
    new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": address,
      },
      body: new URLSearchParams(fields),
    }),
  );
}

const REFRESH = {
  grant_type: "refresh_token",
  refresh_token: "refresh-s2",
  client_id: CLIENT_ID,
};

describe("the per-address limit at /mcp", () => {
  test("valid bearers spend nothing; a failed lookup spends one; then 429 comes before the lookup", async () => {
    const address = oneLeft();
    for (let i = 0; i < 3; i += 1) {
      const ok = await mcpCall(address, `Bearer ${ACCESS_TOKEN}`);
      expect([i, ok.status]).toStrictEqual([i, 200]);
    }
    // The one call left is still there: a bad bearer spends it.
    const bad = await mcpCall(address, "Bearer made-up-token");
    expect(bad.status).toBe(401);

    const lookups = bearerLookups;
    const over = await mcpCall(address, "Bearer made-up-token-2");
    expect(over.status).toBe(429);
    expect(bearerLookups).toBe(lookups);
  });

  test("a call with no bearer, or one not shaped as a bearer, spends nothing and is never refused for the address", async () => {
    const address = oneLeft();
    for (const authorization of [
      undefined,
      "Basic abc",
      "Bearer",
      "Bearer a b",
    ]) {
      const response = await mcpCall(address, authorization);
      expect([authorization, response.status]).toStrictEqual([
        authorization,
        401,
      ]);
    }
    expect(bearerLookups).toBe(0);
    // The one call left is still there.
    expect((await mcpCall(address, "Bearer made-up-token")).status).toBe(401);
    expect((await mcpCall(address, "Bearer made-up-token")).status).toBe(429);
    // Over the limit, a call with no bearer still gets its 401 and the
    // pointer to the metadata, which is how an app starts to connect.
    const probe = await mcpCall(address);
    expect(probe.status).toBe(401);
    expect(probe.headers.get("www-authenticate")).toContain(
      "resource_metadata=",
    );
  });
});

describe("the per-address limit at /oauth/token", () => {
  test("good exchanges and malformed requests spend nothing; a refused refresh spends one", async () => {
    const address = oneLeft();
    for (let i = 0; i < 3; i += 1) {
      const ok = await tokenCall(address, REFRESH);
      expect([i, ok.status]).toStrictEqual([i, 200]);
    }
    expect(
      (await tokenCall(address, { grant_type: "refresh_token" })).status,
    ).toBe(400);
    expect(
      (await tokenCall(address, { grant_type: "client_credentials" })).status,
    ).toBe(400);
    expect(tokenCalls).toBe(3);

    tokenResult = { ok: false, error: "invalid_grant" };
    // The one call left is still there: this refusal spends it.
    expect((await tokenCall(address, REFRESH)).status).toBe(400);
    expect(tokenCalls).toBe(4);

    const over = await tokenCall(address, REFRESH);
    expect(over.status).toBe(429);
    expect(tokenCalls).toBe(4);
  });

  test("a refused code exchange spends one too", async () => {
    const address = oneLeft();
    tokenResult = { ok: false, error: "invalid_grant" };
    const exchange = {
      grant_type: "authorization_code",
      code: "used-code",
      code_verifier: VERIFIER,
      redirect_uri: REDIRECT,
      client_id: CLIENT_ID,
    };
    expect((await tokenCall(address, exchange)).status).toBe(400);
    expect((await tokenCall(address, exchange)).status).toBe(429);
    expect(tokenCalls).toBe(1);
  });
});

describe("pages that show the offices scope or take the links", () => {
  function authorizeParams(scope: string | null): Record<string, string> {
    const params: Record<string, string> = {
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
      code_challenge_method: "S256",
      state: "s",
      resource: RESOURCE,
    };
    if (scope !== null) params.scope = scope;
    return params;
  }

  function between(markup: string, testid: string): string {
    const doc = new RegExp(
      `data-testid="${testid}"[^>]*>([\\s\\S]*?)</(ul|p)>`,
    ).exec(markup);
    expect([testid, doc !== null]).toStrictEqual([testid, true]);
    return doc![1];
  }

  test("consent shows the offices line and the changed limits line only when offices is asked", async () => {
    const readOnly = renderToStaticMarkup(
      await consentPage({
        searchParams: Promise.resolve(authorizeParams("read")),
      }),
    );
    const both = renderToStaticMarkup(
      await consentPage({
        searchParams: Promise.resolve(authorizeParams("read offices")),
      }),
    );
    const count = (html: string) => html.split("<li").length - 1;
    expect(count(between(readOnly, "consent-scopes"))).toBe(1);
    expect(count(between(both, "consent-scopes"))).toBe(2);
    expect(between(both, "consent-limits")).not.toBe(
      between(readOnly, "consent-limits"),
    );
  });

  test("a consent with no scope asked grants every offered scope", async () => {
    const fields = { ...authorizeParams(null), decision: "allow" };
    const response = await authorizePost(
      new Request(`${ORIGIN}/api/oauth/authorize`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(fields),
      }),
    );
    expect(response.status).toBe(303);
    expect(grantCalls.map((g) => [...g.scopes])).toStrictEqual([
      ["read", "offices", "license"],
    ]);
  });

  test("the account page words the offices scope", async () => {
    appGrants = [
      {
        grantId: "grant-read",
        clientName: "Reader",
        clientHost: "reader.example",
        scopes: ["read"],
        createdAt: 1_800_000_000_000,
        lastUsedAt: null,
      },
      {
        grantId: "grant-both",
        clientName: "Doer",
        clientHost: "doer.example",
        scopes: ["read", "offices"],
        createdAt: 1_800_000_000_000,
        lastUsedAt: null,
      },
    ];
    const markup = renderToStaticMarkup(await accountPage());
    const notes = [
      ...markup.matchAll(/class="app-grant-note note">([\s\S]*?)<\/div>/g),
    ].map((m) => m[1]);
    expect(notes.length).toBe(2);
    expect(notes[0]).not.toBe(notes[1]);
  });

  test("the office page passes ?confirm= to the view", async () => {
    const page = await officePage({
      params: Promise.resolve({ officeKey: "north" }),
      searchParams: Promise.resolve({ confirm: "cancel" }),
    });
    const markup = renderToStaticMarkup(page);
    expect(markup).toContain('data-testid="app-confirm"');
    expect(markup).toContain('data-action="cancel"');

    const plain = renderToStaticMarkup(
      await officePage({
        params: Promise.resolve({ officeKey: "north" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(plain).not.toContain('data-testid="app-confirm"');
  });
});

// The MCP Registry entry (task 9889a8f9 S4). The registry and the Claude
// directory read server.json; an assistant reads initialize and the OAuth
// metadata. These cases keep the two views of one server from drifting.
describe("MCP Registry entry", () => {
  test("server.json meets the registry limits the listing relies on", () => {
    // DNS auth on isomux.com proves only names under com.isomux/.
    expect(registryEntry.name).toMatch(/^com\.isomux\/[a-zA-Z0-9._-]+$/);
    expect(registryEntry.description.length).toBeGreaterThan(0);
    expect(registryEntry.description.length).toBeLessThanOrEqual(100);
    // One exact version: the registry rejects ranges and sorts by semver.
    expect(registryEntry.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(registryEntry.remotes.map((r) => r.type)).toStrictEqual([
      "streamable-http",
    ]);
    const remote = new URL(registryEntry.remotes[0].url);
    expect([remote.protocol, remote.host]).toStrictEqual([
      "https:",
      "cloud.isomux.com",
    ]);
  });

  test("the registry remote is the OAuth resource the server announces", () => {
    // The real function, not this file's stand-in: with the deployment at the
    // remote's origin, the resource an assistant gets its token for must be
    // the URL the registry hands it.
    const remote = new URL(registryEntry.remotes[0].url);
    const saved = process.env.AUTH_URL;
    process.env.AUTH_URL = remote.origin;
    try {
      expect(realServices.appAccessOrigins()?.resource).toBe(
        registryEntry.remotes[0].url,
      );
    } finally {
      process.env.AUTH_URL = saved;
    }
  });

  test("initialize reports the title and version of server.json", async () => {
    const client = await connect();
    const info = client.getServerVersion();
    expect([info?.title, info?.version]).toStrictEqual([
      registryEntry.title,
      registryEntry.version,
    ]);
  });
});
