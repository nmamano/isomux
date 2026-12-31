// The Cloud MCP's browser, OAuth and HTTP boundaries. The control-plane
// services are replaced with recorded replies so these tests reach real Next
// route handlers and the real MCP Streamable HTTP implementation without
// opening the account database or contacting an outside host.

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
import type { AppCaller, TokenResult } from "../app-access.ts";
import type { ProgressView } from "./lib/services.server";

const ORIGIN = "https://cloud.example";
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_ID = "https://assistant.example/client.json";
const CLIENT_NAME = "Assistant";
const CLIENT_HOST = "assistant.example";
const REDIRECT = "https://assistant.example/callback";
const CODE = "authorization-code-test";
const ACCESS_TOKEN = "access-token-test";
const REFRESH_TOKEN = "refresh-token-test";
const PRIVATE_SECRET = "enterprise-secret-must-not-leak";
const VERIFIER = "v".repeat(43);

let session: Session | null = null;
let authCalls = 0;
let trustOrigin = ORIGIN;
let caller: AppCaller | null = null;
let clientResult: {
  ok: boolean;
  client?: {
    clientId: string;
    name: string;
    host: string;
    redirectUris: string[];
  };
} = {
  ok: true,
  client: {
    clientId: CLIENT_ID,
    name: CLIENT_NAME,
    host: CLIENT_HOST,
    redirectUris: [REDIRECT],
  },
};
let grantResult: { ok: true; code: string; grantId: string } = {
  ok: true,
  code: CODE,
  grantId: "grant-1",
};
let tokenResult: TokenResult = {
  ok: true,
  tokens: {
    accessToken: ACCESS_TOKEN,
    refreshToken: REFRESH_TOKEN,
    expiresIn: 3600,
    scopes: ["read"],
  },
};
let revokeGrantResult: { ok: boolean; reason?: string } = { ok: true };
let grantCalls: Record<string, unknown>[] = [];
let tokenCalls: Record<string, unknown>[] = [];
let revokedTokens: string[] = [];
let appRevokes: [string, string][] = [];
let appCalls: {
  caller: AppCaller;
  tool: string;
  outcome: "succeeded" | "failed";
}[] = [];
let appGrantLookups: string[] = [];
let officeRouteLookups: [string, string][] = [];
let clientFetches: string[] = [];
let trustedChecks: (string | null)[] = [];
let accountSettings: { email: string; google: boolean } | null = null;
let offices: ProgressView[] = [];
let officeRoute: ProgressView | null = null;
let license: {
  view: Record<string, unknown> | null;
  now: number;
} = { view: null, now: 0 };
let appGrants: Record<string, unknown>[] = [];
const connectedClients: Client[] = [];

const secretBearingLicense = {
  id: "enterprise-1",
  company: "Example Company",
  billingEmail: "private-billing@example.test",
  plan: "enterprise",
  seats: 8,
  kind: "standard",
  priceNote: "private-price-note",
  signature: {
    name: "Account Owner",
    title: "Owner",
    at: 1_800_000_000_000,
    agreementVersion: "v1",
  },
  contractStart: 1_800_000_000_000,
  inUse: 3,
  offices: [
    {
      id: "office-id",
      name: "north",
      members: 3,
      joinedAt: 1_800_000_000_000,
      lastSeenAt: 1_800_000_000_000,
    },
  ],
  secret: PRIVATE_SECRET,
  nextInvoice: { issuedAt: 1_800_000_000_000, amountCents: 5000 },
};

const officeProjection = {
  asOf: 1_800_000_000_000,
  instanceId: "internal-instance-id",
  officeName: "north",
  hostname: "north.isomux.app",
  sshTarget: "internal-ssh-target",
  plan: "office",
  tier: {},
  serviceState: "live",
  goal: "live",
  origin: "created",
  steps: [],
  otherOperations: [],
  ready: true,
  ended: false,
  attention: [],
  access: { state: "open", expiresAt: 1_800_000_000_000 },
  handoff: { state: "ready", inviteUrl: "owner-invite-secret" },
  serverKey: { state: "needed", deadline: 1_799_999_123_456 },
  liveness: { state: "live" },
  restart: { state: "idle" },
  subscription: {
    status: "active",
    periodEnd: 1_800_000_000_000,
    cancelAtPeriodEnd: false,
  },
  checkoutOver: false,
  lifecycle: null,
} as unknown as ProgressView;

const realAuth = { ...authModule };
const realRequest = { ...requestModule };
const realRequestAddress = { ...requestAddressModule };
const realServices = { ...servicesModule };
const oldAuthUrl = process.env.AUTH_URL;
const oldNextAuthUrl = process.env.NEXTAUTH_URL;
process.env.AUTH_URL = ORIGIN;

await mock.module("./auth", () => ({
  ...realAuth,
  auth: async () => {
    authCalls += 1;
    return session;
  },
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
  checkTrustedOrigin: async (origin: string | null) => {
    trustedChecks.push(origin);
    return origin === trustOrigin
      ? { ok: true, origin: ORIGIN }
      : { ok: false, reason: "untrusted origin" };
  },
  appAccessOrigins: () => ({ issuer: ORIGIN, resource: RESOURCE }),
  appClientFor: async (clientId: string) => {
    clientFetches.push(clientId);
    return clientResult.ok && clientResult.client
      ? { ok: true, client: clientResult.client }
      : { ok: false, reason: "bad_client_id" };
  },
  appRedirectMatches: async (registered: readonly string[], given: string) =>
    registered.includes(given),
  createAppGrantFor: async (input: Record<string, unknown>) => {
    grantCalls.push(input);
    return grantResult;
  },
  exchangeAppCodeFor: async (input: Record<string, unknown>) => {
    tokenCalls.push(input);
    return tokenResult;
  },
  refreshAppTokensFor: async (input: Record<string, unknown>) => {
    tokenCalls.push(input);
    return tokenResult;
  },
  revokeAppTokenFor: async (token: string) => {
    revokedTokens.push(token);
  },
  appCallerFor: async (token: string) =>
    token === ACCESS_TOKEN ? caller : null,
  recordAppCallFor: async (
    appCaller: AppCaller,
    tool: string,
    outcome: "succeeded" | "failed",
  ) => {
    appCalls.push({ caller: appCaller, tool, outcome });
  },
  appGrantsFor: async (accountId: string) => {
    appGrantLookups.push(accountId);
    return appGrants;
  },
  revokeAppGrantFor: async (accountId: string, grantId: string) => {
    appRevokes.push([accountId, grantId]);
    return revokeGrantResult;
  },
  accountSettings: async () => accountSettings,
  officesForAccount: async () => offices,
  officeRouteForAccount: async (accountId: string, routeKey: string) => {
    officeRouteLookups.push([accountId, routeKey]);
    return officeRoute;
  },
  progressForAccount: async () => officeRoute,
  accountHasEnterprise: async () => license.view !== null,
  enterpriseAccountFor: async () => ({ view: license.view, now: license.now }),
}));

const { GET: resourceRoot } =
  await import("./app/.well-known/oauth-protected-resource/route");
const { GET: resourceMcp } =
  await import("./app/.well-known/oauth-protected-resource/mcp/route");
const { GET: authorizationServer } =
  await import("./app/.well-known/oauth-authorization-server/route");
const { POST: tokenPost } = await import("./app/oauth/token/route");
const { POST: oauthRevoke } = await import("./app/oauth/revoke/route");
const { POST: authorizePost } = await import("./app/api/oauth/authorize/route");
const { POST: accountRevokePost } = await import("./app/api/apps/revoke/route");
const { readForm } = await import("./lib/oauth.server");
const {
  POST: mcpPost,
  GET: mcpGet,
  DELETE: mcpDelete,
} = await import("./app/mcp/route");
const { default: accountPage } = await import("./app/account/page");
const { default: consentPage } = await import("./app/oauth/authorize/page");

afterEach(async () => {
  for (const client of connectedClients.splice(0))
    await client.close().catch(() => {});
});

afterAll(async () => {
  await mock.module("./auth", () => realAuth);
  await mock.module("./lib/i18n/request.server", () => realRequest);
  await mock.module("./lib/request-address.server", () => realRequestAddress);
  await mock.module("./lib/services.server", () => realServices);
  if (oldAuthUrl === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = oldAuthUrl;
  if (oldNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
  else process.env.NEXTAUTH_URL = oldNextAuthUrl;
});

beforeEach(() => {
  session = {
    accountId: "account-1",
    user: { email: "owner@example.test" },
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  };
  authCalls = 0;
  trustOrigin = ORIGIN;
  caller = {
    accountId: "account-1",
    grantId: "grant-1",
    clientId: CLIENT_ID,
    scopes: ["read"],
  };
  clientResult = {
    ok: true,
    client: {
      clientId: CLIENT_ID,
      name: CLIENT_NAME,
      host: CLIENT_HOST,
      redirectUris: [REDIRECT],
    },
  };
  grantResult = { ok: true, code: CODE, grantId: "grant-1" };
  tokenResult = {
    ok: true,
    tokens: {
      accessToken: ACCESS_TOKEN,
      refreshToken: REFRESH_TOKEN,
      expiresIn: 3600,
      scopes: ["read"],
    },
  };
  revokeGrantResult = { ok: true };
  grantCalls = [];
  tokenCalls = [];
  revokedTokens = [];
  appRevokes = [];
  appCalls = [];
  appGrantLookups = [];
  officeRouteLookups = [];
  clientFetches = [];
  trustedChecks = [];
  accountSettings = { email: "owner@example.test", google: true };
  offices = [officeProjection];
  officeRoute = officeProjection;
  license = { view: secretBearingLicense, now: 1_800_000_000_000 };
  appGrants = [
    {
      grantId: "grant-1",
      clientName: CLIENT_NAME,
      clientHost: CLIENT_HOST,
      scopes: ["read"],
      createdAt: 1_800_000_000_000,
      lastUsedAt: null,
    },
  ];
});

function formRequest(
  path: string,
  fields: Record<string, string>,
  origin: string | null = ORIGIN,
): Request {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
  });
  if (origin !== null) headers.set("origin", origin);
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
  });
}

function authorizeFields(
  over: Record<string, string> = {},
): Record<string, string> {
  const codeChallenge = createHash("sha256")
    .update(VERIFIER)
    .digest("base64url");
  return {
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    scope: "read",
    state: "state-from-client",
    resource: RESOURCE,
    decision: "allow",
    ...over,
  };
}

function mcpRequest(
  method: "POST" | "GET" | "DELETE",
  headers: Record<string, string> = {},
  body?: string,
): Request {
  return new Request(`${ORIGIN}/mcp`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

async function connectMcp(): Promise<Client> {
  const client = new Client({ name: "cloud-mcp-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${ORIGIN}/mcp`),
    {
      requestInit: {
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
      },
      fetch: async (input, init) => mcpPost(new Request(input, init)),
    },
  );
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
  connectedClients.push(client);
  return client;
}

function toolJson(result: unknown) {
  const toolResult = result as {
    structuredContent?: unknown;
    content?: Array<{ type: string; text?: string }>;
  };
  if (toolResult.structuredContent !== undefined)
    return toolResult.structuredContent;
  const text = (toolResult.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n");
  return JSON.parse(text);
}

describe("Cloud MCP OAuth discovery", () => {
  test("protected-resource metadata and authorization-server metadata name the fixed MCP resource", async () => {
    for (const get of [resourceRoot, resourceMcp]) {
      const response = await get();
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(await response.json()).toStrictEqual({
        resource: RESOURCE,
        authorization_servers: [ORIGIN],
        scopes_supported: ["read", "offices", "license"],
        bearer_methods_supported: ["header"],
      });
    }

    const response = await authorizationServer();
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      scopes_supported: ["read", "offices", "license"],
    });
  });

  test("the account consent page inherits anti-framing headers", async () => {
    const { default: config } = await import("./next.config");
    const rules = await config.headers?.();
    const allPages = rules?.find((rule) => rule.source === "/(.*)");
    expect(allPages).toBeDefined();
    const headers = new Map(
      allPages?.headers.map((header) => [
        header.key.toLowerCase(),
        header.value,
      ]),
    );
    expect(headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(headers.get("x-frame-options")).toBe("DENY");
  });

  test("the consent page identifies the client from its metadata host", async () => {
    const params = authorizeFields();
    delete params.decision;
    const markup = renderToStaticMarkup(
      await consentPage({ searchParams: Promise.resolve(params) }),
    );

    expect(clientFetches).toStrictEqual([CLIENT_ID]);
    expect(markup).toContain(CLIENT_NAME);
    expect(markup).toContain(CLIENT_HOST);
    expect(markup).toContain("state-from-client");
  });
});

describe("OAuth token and revoke endpoints", () => {
  test("an oversized OAuth form is refused without draining its full body", async () => {
    let pulls = 0;
    let cancelled = false;
    async function* bodyChunks() {
      try {
        pulls += 1;
        yield new Uint8Array(20 * 1024);
        pulls += 1;
        yield new Uint8Array(1);
      } finally {
        cancelled = true;
      }
    }
    const streamFrom = ReadableStream as unknown as {
      from<T>(source: AsyncIterable<T>): ReadableStream<T>;
    };
    const body = streamFrom.from(bodyChunks());
    const request = new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    expect(await readForm(request)).toBeNull();
    expect(pulls).toBe(1);
    expect(cancelled).toBe(true);
  });

  test("a code exchange returns only the expected bearer fields and disables caching", async () => {
    const response = await tokenPost(
      formRequest("/oauth/token", {
        grant_type: "authorization_code",
        code: CODE,
        code_verifier: VERIFIER,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        resource: RESOURCE,
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toStrictEqual({
      access_token: ACCESS_TOKEN,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: REFRESH_TOKEN,
      scope: "read",
    });
    expect(tokenCalls.length).toBe(1);
    expect(tokenCalls[0]).toMatchObject({
      code: CODE,
      codeVerifier: VERIFIER,
      redirectUri: REDIRECT,
      clientId: CLIENT_ID,
      resource: RESOURCE,
    });
  });

  test("malformed and unsupported token requests use OAuth errors without cacheable responses", async () => {
    const missing = await tokenPost(
      formRequest("/oauth/token", { code: CODE }),
    );
    expect(missing.status).toBe(400);
    expect(missing.headers.get("cache-control")).toContain("no-store");
    expect(await missing.json()).toMatchObject({ error: "invalid_request" });

    const unsupported = await tokenPost(
      formRequest("/oauth/token", { grant_type: "client_credentials" }),
    );
    expect(unsupported.status).toBe(400);
    expect(unsupported.headers.get("cache-control")).toContain("no-store");
    expect(await unsupported.json()).toMatchObject({
      error: "unsupported_grant_type",
    });
    expect(tokenCalls.length).toBe(0);
  });

  test("a refresh grant binds the client and resource and returns rotated token fields", async () => {
    const response = await tokenPost(
      formRequest("/oauth/token", {
        grant_type: "refresh_token",
        refresh_token: REFRESH_TOKEN,
        client_id: CLIENT_ID,
        resource: RESOURCE,
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toStrictEqual({
      access_token: ACCESS_TOKEN,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: REFRESH_TOKEN,
      scope: "read",
    });
    expect(tokenCalls).toStrictEqual([
      {
        refreshToken: REFRESH_TOKEN,
        clientId: CLIENT_ID,
        resource: RESOURCE,
      },
    ]);
  });

  test("an invalid grant maps to the OAuth wire error", async () => {
    tokenResult = { ok: false, error: "invalid_grant" };
    const response = await tokenPost(
      formRequest("/oauth/token", {
        grant_type: "authorization_code",
        code: CODE,
        code_verifier: VERIFIER,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        resource: RESOURCE,
      }),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
  });

  test("revocation accepts an unknown token and needs no browser cookie", async () => {
    session = null;
    const known = await oauthRevoke(
      formRequest("/oauth/revoke", { token: REFRESH_TOKEN }),
    );
    const unknown = await oauthRevoke(
      formRequest("/oauth/revoke", { token: "unknown-token" }),
    );
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(revokedTokens).toStrictEqual([REFRESH_TOKEN, "unknown-token"]);
    expect(authCalls).toBe(0);
  });
});

describe("OAuth consent", () => {
  test("a trusted signed-in consent posts the revalidated S256 grant and binds state and issuer", async () => {
    const response = await authorizePost(
      formRequest("/api/oauth/authorize", authorizeFields()),
    );
    expect(response.status).toBe(303);
    const location = response.headers.get("location");
    expect(location).not.toBeNull();
    const redirected = new URL(location!);
    expect(redirected.origin).toBe("https://assistant.example");
    expect(redirected.pathname).toBe("/callback");
    expect(redirected.searchParams.get("code")).toBe(CODE);
    expect(redirected.searchParams.get("state")).toBe("state-from-client");
    expect(redirected.searchParams.get("iss")).toBe(ORIGIN);
    expect(clientFetches).toStrictEqual([CLIENT_ID]);
    expect(grantCalls.length).toBe(1);
    expect(grantCalls[0]).toMatchObject({
      accountId: "account-1",
      redirectUri: REDIRECT,
      scopes: ["read"],
      resource: RESOURCE,
    });
    expect(authCalls).toBe(1);
    expect(trustedChecks).toStrictEqual([ORIGIN]);
  });

  test("a foreign origin cannot create a grant", async () => {
    const response = await authorizePost(
      formRequest(
        "/api/oauth/authorize",
        authorizeFields(),
        "https://attacker.example",
      ),
    );
    expect(response.status).toBe(403);
    expect(grantCalls.length).toBe(0);
    expect(clientFetches.length).toBe(0);
  });

  test("a signed-out visitor cannot grant access", async () => {
    session = null;
    const response = await authorizePost(
      formRequest("/api/oauth/authorize", authorizeFields()),
    );
    expect(response.status).toBe(401);
    expect(authCalls).toBe(1);
    expect(grantCalls.length).toBe(0);
  });

  test("denial returns to the registered callback without creating a grant", async () => {
    const response = await authorizePost(
      formRequest(
        "/api/oauth/authorize",
        authorizeFields({ decision: "deny" }),
      ),
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe("state-from-client");
    expect(location.searchParams.get("iss")).toBe(ORIGIN);
    expect(grantCalls.length).toBe(0);
  });

  test("an untrusted redirect is not used as an error redirect", async () => {
    const response = await authorizePost(
      formRequest(
        "/api/oauth/authorize",
        authorizeFields({ redirect_uri: "https://attacker.example/callback" }),
      ),
    );
    expect(response.status).not.toBe(303);
    expect(response.headers.get("location")).toBeNull();
    expect(grantCalls.length).toBe(0);
  });
});

describe("Cloud MCP bearer boundary and tools", () => {
  test("a cookie alone is not a bearer and GET or DELETE are refused", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    const cookieOnly = await mcpPost(
      mcpRequest(
        "POST",
        {
          cookie: "authjs.session-token=browser-session",
          "content-type": "application/json",
        },
        body,
      ),
    );
    expect(cookieOnly.status).toBe(401);
    expect(cookieOnly.headers.get("www-authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );

    const badBearer = await mcpPost(
      mcpRequest(
        "POST",
        {
          authorization: "Bearer invalid-token",
          "content-type": "application/json",
        },
        body,
      ),
    );
    expect(badBearer.status).toBe(401);
    expect(badBearer.headers.get("www-authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );

    const get = await mcpGet();
    const del = await mcpDelete();
    expect(get.status).toBe(405);
    expect(del.status).toBe(405);
    expect(authCalls).toBe(0);
    expect(appCalls.length).toBe(0);
  });

  test("the read grant lists only read tools with titles and read-only annotations", async () => {
    const client = await connectMcp();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toStrictEqual([
      "get_account",
      "get_license",
      "get_office_status",
      "list_offices",
    ]);
    expect(
      tools.every(
        (tool) =>
          typeof tool.title === "string" &&
          tool.title.length > 0 &&
          tool.annotations?.readOnlyHint === true,
      ),
    ).toBe(true);
    expect(authCalls).toBe(0);
  });

  test("read tools project only customer-facing account and office data", async () => {
    const client = await connectMcp();
    const accountResult = await client.callTool({
      name: "get_account",
      arguments: {},
    });
    const account = toolJson(accountResult) as Record<string, unknown>;
    expect(account).toMatchObject({
      email: "owner@example.test",
      googleSignIn: true,
      offices: 1,
      license: true,
    });
    expect(account).not.toHaveProperty("accountId");

    const listResult = await client.callTool({
      name: "list_offices",
      arguments: {},
    });
    const list = toolJson(listResult) as Record<string, unknown>[];
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({
      name: "north",
      address: "north.isomux.app",
      plan: "office",
      ready: true,
      poweredOff: false,
      ended: false,
      // The one step left for the person. A state only: the deadline is our
      // access window, which this server never returns.
      serverKey: "needed",
    });
    expect(list[0]).not.toHaveProperty("instanceId");
    expect(JSON.stringify(list)).not.toContain("internal-instance-id");
    expect(JSON.stringify(list)).not.toContain("internal-ssh-target");

    const statusResult = await client.callTool({
      name: "get_office_status",
      arguments: { office: "north" },
    });
    expect(toolJson(statusResult)).toMatchObject({ serverKey: "needed" });
    const status = JSON.stringify(toolJson(statusResult));
    for (const deadline of [
      "1799999123456",
      new Date(1_799_999_123_456).toISOString(),
    ])
      expect(status).not.toContain(deadline);
    expect(officeRouteLookups).toStrictEqual([["account-1", "north"]]);
    expect(status).toContain("north");
    expect(status).not.toContain("internal-instance-id");
    expect(status).not.toContain("internal-ssh-target");
    expect(status).not.toContain("owner-invite-secret");
    expect(status).not.toContain('"sshTarget"');
    expect(status).not.toContain('"handoff"');
    expect(status).not.toContain('"access"');
  });

  // ready means that the setup is done, so it stays true for a down office;
  // the state is beside it (task ffed43ae).
  test("list_offices and get_office_status say whether an office answers", async () => {
    const client = await connectMcp();
    for (const [kind, notAnswering] of [
      ["office_down", true],
      ["office_problem", false],
    ] as const) {
      const office = {
        ...officeProjection,
        attention: [{ kind, summary: "Words of the projection." }],
      } as unknown as ProgressView;
      offices = [office];
      officeRoute = office;
      const state = { name: "north", ready: true, notAnswering };
      const list = await client.callTool({
        name: "list_offices",
        arguments: {},
      });
      expect(toolJson(list)).toMatchObject([state]);
      const status = await client.callTool({
        name: "get_office_status",
        arguments: { office: "north" },
      });
      expect(toolJson(status)).toMatchObject(state);
    }
  });

  // An app says the same as the page: the same words, and the times as data.
  test("get_office_status gives each attention item its words, its times and our address", async () => {
    const raisedAt = 1_800_000_000_000;
    officeRoute = {
      ...officeProjection,
      attention: [
        {
          kind: "office_down",
          reasonClass: "operation_condition",
          severity: "critical",
          raisedAt,
          acknowledged: false,
          emailAfter: raisedAt,
          restartedAt: raisedAt + 60_000,
          summary: "Words of the projection.",
        },
        {
          kind: "setup_slow",
          reasonClass: "inactivity_deadline",
          severity: "warning",
          raisedAt,
          acknowledged: false,
          emailAfter: raisedAt + 120_000,
          restartedAt: null,
          summary: "Other words.",
        },
      ],
    };
    const client = await connectMcp();
    const result = await client.callTool({
      name: "get_office_status",
      arguments: { office: "north" },
    });
    const { attention } = toolJson(result) as { attention: unknown[] };
    const since = "2027-01-15T08:00:00.000Z";
    expect(attention).toEqual([
      {
        summary: "Words of the projection.",
        severity: "critical",
        since,
        emailAfter: since,
        restartedAt: "2027-01-15T08:01:00.000Z",
        email: "llc@isomux.com",
      },
      {
        summary: "Other words.",
        severity: "warning",
        since,
        emailAfter: "2027-01-15T08:02:00.000Z",
        restartedAt: null,
        email: "llc@isomux.com",
      },
    ]);
  });

  test("get_license projects the account view without its secret or private fields", async () => {
    const client = await connectMcp();
    const result = await client.callTool({
      name: "get_license",
      arguments: {},
    });
    const projected = toolJson(result) as Record<string, unknown>;

    expect(Object.keys(projected).sort()).toStrictEqual([
      "company",
      "contractStart",
      "inUse",
      "kind",
      "nextInvoice",
      "offices",
      "plan",
      "seats",
      "signed",
    ]);
    expect(JSON.stringify(projected).includes(PRIVATE_SECRET)).toBe(false);
    expect(JSON.stringify(projected)).not.toContain("private-billing@example");
    expect(JSON.stringify(projected)).not.toContain("private-price-note");
    expect(appCalls).toHaveLength(1);
    expect(appCalls[0]).toMatchObject({
      caller: {
        grantId: "grant-1",
        clientId: CLIENT_ID,
      },
      tool: "get_license",
      outcome: "succeeded",
    });
    expect(JSON.stringify(appCalls[0]?.caller)).not.toContain(CLIENT_NAME);
  });
});

describe("the account's app access list", () => {
  test("the signed-in account page renders its connected client and host", async () => {
    const markup = renderToStaticMarkup(await accountPage());

    expect(appGrantLookups).toStrictEqual(["account-1"]);
    expect(markup).toContain(CLIENT_NAME);
    expect(markup).toContain(CLIENT_HOST);
    expect(markup).not.toContain(PRIVATE_SECRET);
  });
});

describe("the account's app grant revoke route", () => {
  test("a same-origin signed-in account revokes only its own grant", async () => {
    const response = await accountRevokePost(
      new Request(`${ORIGIN}/api/apps/revoke`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ grantId: "grant-1" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(appRevokes).toStrictEqual([["account-1", "grant-1"]]);
    expect(trustedChecks).toStrictEqual([ORIGIN]);
  });

  test("a foreign origin and a signed-out visitor cannot revoke a grant", async () => {
    const foreign = await accountRevokePost(
      new Request(`${ORIGIN}/api/apps/revoke`, {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ grantId: "grant-1" }),
      }),
    );
    expect(foreign.status).toBe(403);
    expect(appRevokes.length).toBe(0);

    session = null;
    const signedOut = await accountRevokePost(
      new Request(`${ORIGIN}/api/apps/revoke`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ grantId: "grant-1" }),
      }),
    );
    expect(signedOut.status).toBe(401);
    expect(appRevokes.length).toBe(0);
  });

  test("a grant owned by another account answers not found", async () => {
    revokeGrantResult = { ok: false, reason: "not_found" };
    const response = await accountRevokePost(
      new Request(`${ORIGIN}/api/apps/revoke`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ grantId: "foreign-grant" }),
      }),
    );
    expect(response.status).toBe(404);
    expect(appRevokes).toStrictEqual([["account-1", "foreign-grant"]]);
  });
});
