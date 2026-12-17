// The Isomux Cloud MCP's "license" scope (task 9889a8f9 S3): the license
// tools' listing and marks, the links that only give back a filled-in
// /enterprise page (start_license, set_seats, manage_license_billing) and
// their refusals, and the pages that show the scope or take the links.
//
// The control-plane services are recorded stand-ins, as in
// web-app-access-s2.test.ts. Rename and remove against a database are in
// control-plane/web-cloud-mcp-license.test.ts.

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
import type { AppCaller, AppScope } from "../app-access.ts";
import type { EnterpriseView } from "../enterprise.ts";
import { MAX_SEATS } from "../enterprise.ts";
import { MIN_SEATS } from "../enterprise-billing.ts";

const ORIGIN = "https://cloud.example";
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_ID = "https://assistant.example/client.json";
const REDIRECT = "https://assistant.example/callback";
const ACCESS_TOKEN = "access-token-s3";
const VERIFIER = "v".repeat(43);
const T0 = Date.parse("2027-03-10T12:00:00Z");
const A = "a".repeat(32);

const READ_TOOLS = [
  "get_account",
  "get_license",
  "get_office_status",
  "list_offices",
];
const OFFICES_TOOLS = [
  "cancel_office",
  "create_office",
  "manage_billing",
  "reinstate_office",
  "restart_office",
  "undo_cancel",
];
const LICENSE_LINKS = ["manage_license_billing", "set_seats", "start_license"];
const LICENSE_TOOLS = [
  ...LICENSE_LINKS,
  "remove_license_office",
  "rename_license_office",
];

const standard: EnterpriseView = {
  id: "ent-00000000-0000-4000-8000-000000000000",
  company: "Acme Inc.",
  billingEmail: "billing@acme.example",
  plan: "monthly",
  seats: 50,
  kind: "standard",
  priceNote: null,
  signature: {
    name: "Ada Admin",
    title: "IT Director",
    at: T0,
    agreementVersion: "v",
  },
  contractStart: T0,
  inUse: 30,
  offices: [
    { id: A, name: "Berlin", members: 30, joinedAt: T0, lastSeenAt: T0 },
  ],
  secret: "isx_ent_secret_must_not_leak",
  nextInvoice: { issuedAt: T0 + 30 * 86_400_000, amountCents: 125_000 },
};
const unsigned: EnterpriseView = { ...standard, signature: null };
const negotiated: EnterpriseView = {
  ...standard,
  kind: "negotiated",
  priceNote: "a negotiated price",
  signature: null,
  nextInvoice: null,
};

let session: Session | null = null;
let caller: AppCaller = {
  accountId: "account-s3",
  grantId: "grant-s3",
  clientId: CLIENT_ID,
  scopes: ["read", "offices", "license"],
};
let license: EnterpriseView | null = standard;
let appCalls: { tool: string; outcome: string }[] = [];
let grantCalls: { scopes: readonly AppScope[] }[] = [];
let appGrants: Record<string, unknown>[] = [];
/** Every service call that changes the license or reaches Stripe. */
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
    return { ok: false, reason: "test" };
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
    return { ok: true, code: "code-s3", grantId: "grant-s3" };
  },
  appCallerFor: async (token: string) =>
    token === ACCESS_TOKEN ? caller : null,
  recordAppCallFor: async (_c: AppCaller, tool: string, outcome: string) => {
    appCalls.push({ tool, outcome });
  },
  appGrantsFor: async () => appGrants,
  accountSettings: async () => ({ email: "it@acme.example", google: false }),
  accountHasEnterprise: async () => license !== null,
  enterpriseAccountFor: async () => ({ view: license, now: T0 }),
  createEnterpriseFor: recordChange("createEnterpriseFor"),
  signAgreementFor: recordChange("signAgreementFor"),
  changeSeatsFor: recordChange("changeSeatsFor"),
  renewSecretFor: recordChange("renewSecretFor"),
  enterprisePortalFor: recordChange("enterprisePortalFor"),
  renameOfficeFor: recordChange("renameOfficeFor"),
  removeOfficeFor: recordChange("removeOfficeFor"),
}));

const { POST: mcpPost } = await import("./app/mcp/route");
const { default: consentPage } = await import("./app/oauth/authorize/page");
const { default: accountPage } = await import("./app/account/page");
const { default: enterprisePage } = await import("./app/enterprise/page");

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
    accountId: "account-s3",
    user: { email: "it@acme.example" },
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  };
  caller = {
    accountId: "account-s3",
    grantId: "grant-s3",
    clientId: CLIENT_ID,
    scopes: ["read", "offices", "license"],
  };
  license = standard;
  appCalls = [];
  grantCalls = [];
  appGrants = [];
  changes = [];
});

async function connect(): Promise<Client> {
  const client = new Client({ name: "s3-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(RESOURCE), {
      requestInit: { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } },
      fetch: async (input, init) => mcpPost(new Request(input, init)),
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

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; out: Record<string, unknown> }> {
  const client = await connect();
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError === true, out: body(result) };
}

/** A link tool's answer: exactly {url}, on this site's /enterprise. */
async function linkOf(name: string, args: Record<string, unknown>) {
  const { isError, out } = await call(name, args);
  expect([name, isError]).toStrictEqual([name, false]);
  expect(Object.keys(out)).toStrictEqual(["url"]);
  const url = new URL(out.url as string);
  expect(url.origin).toBe(ORIGIN);
  expect(url.pathname).toBe("/enterprise");
  expect(url.hash).toBe("");
  return url;
}

function params(url: URL): Record<string, string> {
  return Object.fromEntries(url.searchParams.entries());
}

describe("tools/list per scope", () => {
  test("read + license lists the license tools with their marks, and none of the offices tools", async () => {
    caller = { ...caller, scopes: ["read", "license"] };
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toStrictEqual(
      [...READ_TOOLS, ...LICENSE_TOOLS].sort(),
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
    const byName = new Map(tools.map((t) => [t.name, t]));
    const remove = byName.get("remove_license_office")!;
    expect(remove.annotations?.destructiveHint).toBe(true);
    expect(remove.annotations?.readOnlyHint).not.toBe(true);
    const rename = byName.get("rename_license_office")!;
    expect(rename.annotations?.readOnlyHint).not.toBe(true);
    expect(rename.annotations?.destructiveHint).not.toBe(true);
    for (const name of LICENSE_LINKS)
      expect([name, byName.get(name)?.annotations?.readOnlyHint]).toStrictEqual(
        [name, true],
      );
  });

  test("all three scopes list every tool, each with annotations.title equal to its title", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toStrictEqual(
      [...READ_TOOLS, ...OFFICES_TOOLS, ...LICENSE_TOOLS].sort(),
    );
    // Directories (Claude's among them) read the older annotations.title,
    // not the top-level title.
    for (const tool of tools) {
      expect([tool.name, (tool.title ?? "").length > 0]).toStrictEqual([
        tool.name,
        true,
      ]);
      expect([tool.name, tool.annotations?.title]).toStrictEqual([
        tool.name,
        tool.title,
      ]);
    }
  });
});

describe("start_license", () => {
  test("gives the set-up form with only the given fields filled in, and changes nothing", async () => {
    license = null;
    const full = await linkOf("start_license", {
      company: "Globex & Co",
      plan: "yearly",
      seats: 120,
    });
    expect(params(full)).toStrictEqual({
      company: "Globex & Co",
      plan: "yearly",
      seats: "120",
    });
    expect(params(await linkOf("start_license", {}))).toStrictEqual({});
    expect(
      params(await linkOf("start_license", { seats: MIN_SEATS })),
    ).toStrictEqual({ seats: String(MIN_SEATS) });
    expect(changes.length).toBe(0);
  });

  test("an account with a license is refused as exists", async () => {
    const { isError, out } = await call("start_license", { seats: 20 });
    expect(isError).toBe(true);
    expect(out.error).toBe("exists");
    expect(JSON.stringify(out)).not.toContain("/enterprise");
  });

  test("a seat count outside the bounds names the field and the bounds", async () => {
    license = null;
    for (const seats of [MIN_SEATS - 1, MAX_SEATS + 1]) {
      const { isError, out } = await call("start_license", { seats });
      expect([seats, isError]).toStrictEqual([seats, true]);
      expect(out).toMatchObject({
        error: "invalid",
        field: "seats",
        min: MIN_SEATS,
        max: MAX_SEATS,
      });
    }
    expect(changes.length).toBe(0);
  });
});

describe("set_seats", () => {
  test("gives the account page with the change filled in, and changes nothing", async () => {
    const url = await linkOf("set_seats", { from: 50, to: 60 });
    expect(params(url)).toStrictEqual({
      confirm: "seats",
      from: "50",
      to: "60",
    });
    // A negotiated license has no agreement to sign here.
    license = negotiated;
    const other = await linkOf("set_seats", { from: 50, to: 40 });
    expect(params(other)).toStrictEqual({
      confirm: "seats",
      from: "50",
      to: "40",
    });
    expect(changes.length).toBe(0);
    expect(appCalls).toStrictEqual([
      { tool: "set_seats", outcome: "succeeded" },
      { tool: "set_seats", outcome: "succeeded" },
    ]);
  });

  test("refuses with the reason the page would give, and no link", async () => {
    const cases: [
      EnterpriseView | null,
      { from: number; to: number },
      Record<string, unknown>,
    ][] = [
      [null, { from: 50, to: 60 }, { error: "no_license" }],
      [unsigned, { from: 50, to: 60 }, { error: "not_signed" }],
      [standard, { from: 40, to: 60 }, { error: "stale", seats: 50 }],
      [standard, { from: 50, to: 50 }, { error: "unchanged" }],
      [
        standard,
        { from: 50, to: MIN_SEATS - 1 },
        { error: "invalid", min: MIN_SEATS, max: MAX_SEATS },
      ],
      [
        standard,
        { from: 50, to: MAX_SEATS + 1 },
        { error: "invalid", min: MIN_SEATS, max: MAX_SEATS },
      ],
    ];
    for (const [view, args, expected] of cases) {
      license = view;
      const { isError, out } = await call("set_seats", args);
      expect([expected.error, isError]).toStrictEqual([expected.error, true]);
      expect(out).toMatchObject(expected);
      expect(JSON.stringify(out)).not.toContain("/enterprise");
    }
    expect(changes.length).toBe(0);
  });
});

describe("manage_license_billing", () => {
  test("gives the account page pointed at billing for a standard license", async () => {
    const url = await linkOf("manage_license_billing", {});
    expect(params(url)).toStrictEqual({ confirm: "billing" });
    expect(changes.length).toBe(0);
  });

  test("a negotiated license is not_offered and no license is no_license", async () => {
    license = negotiated;
    const off = await call("manage_license_billing", {});
    expect(off.isError).toBe(true);
    expect(off.out.error).toBe("not_offered");
    license = null;
    const none = await call("manage_license_billing", {});
    expect(none.isError).toBe(true);
    expect(none.out.error).toBe("no_license");
    expect(changes.length).toBe(0);
  });
});

describe("pages that show the license scope or take the links", () => {
  function authorizeParams(scope: string | null): Record<string, string> {
    const p: Record<string, string> = {
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
      code_challenge_method: "S256",
      state: "s",
      resource: RESOURCE,
    };
    if (scope !== null) p.scope = scope;
    return p;
  }

  function between(markup: string, testid: string): string {
    const found = new RegExp(
      `data-testid="${testid}"[^>]*>([\\s\\S]*?)</(ul|p)>`,
    ).exec(markup);
    expect([testid, found !== null]).toStrictEqual([testid, true]);
    return found![1];
  }

  async function consent(scope: string): Promise<string> {
    return renderToStaticMarkup(
      await consentPage({
        searchParams: Promise.resolve(authorizeParams(scope)),
      }),
    );
  }

  test("consent lists one line per scope; license alone also changes the limits line", async () => {
    const count = (html: string) => html.split("<li").length - 1;
    const read = await consent("read");
    const license = await consent("read license");
    const offices = await consent("read offices");
    const all = await consent("read offices license");
    expect(count(between(license, "consent-scopes"))).toBe(2);
    expect(count(between(all, "consent-scopes"))).toBe(3);
    // The license line is not the offices line.
    expect(between(license, "consent-scopes")).not.toBe(
      between(offices, "consent-scopes"),
    );
    expect(between(license, "consent-limits")).not.toBe(
      between(read, "consent-limits"),
    );
    expect(between(license, "consent-limits")).toBe(
      between(offices, "consent-limits"),
    );
  });

  test("the account page words the license scope", async () => {
    const grant = (id: string, scopes: string[]) => ({
      grantId: id,
      clientName: id,
      clientHost: `${id}.example`,
      scopes,
      createdAt: 1_800_000_000_000,
      lastUsedAt: null,
    });
    appGrants = [
      grant("read", ["read"]),
      grant("license", ["read", "license"]),
    ];
    const markup = renderToStaticMarkup(await accountPage());
    const notes = [
      ...markup.matchAll(/class="app-grant-note note">([\s\S]*?)<\/div>/g),
    ].map((m) => m[1]);
    expect(notes.length).toBe(2);
    expect(notes[0]).not.toBe(notes[1]);
  });

  async function enterprise(query: Record<string, string>): Promise<string> {
    return renderToStaticMarkup(
      await enterprisePage({ searchParams: Promise.resolve(query) }),
    );
  }

  /** The value of the input named `name`, as the server renders it. */
  function inputValue(markup: string, name: string): string | undefined {
    const tag = new RegExp(`<input[^>]*name="${name}"[^>]*>`).exec(markup)?.[0];
    return tag ? /value="([^"]*)"/.exec(tag)?.[1] : undefined;
  }

  test("a seats link renders the quote, its marked Confirm and the callout above it in the server HTML", async () => {
    const markup = await enterprise({ confirm: "seats", from: "50", to: "60" });
    const quoteAt = markup.indexOf('data-testid="seat-quote"');
    const calloutAt = markup.indexOf('data-testid="app-confirm"');
    const targetAt = markup.indexOf("data-confirm-target");
    expect(quoteAt).toBeGreaterThan(-1);
    expect(calloutAt).toBeGreaterThan(-1);
    expect(targetAt).toBeGreaterThan(-1);
    expect(markup.split("data-confirm-target").length - 1).toBe(1);
    expect(calloutAt).toBeLessThan(targetAt);
    expect(markup).toMatch(
      /data-testid="app-confirm"[^>]*data-action="seats"|data-action="seats"[^>]*data-testid="app-confirm"/,
    );
    expect(markup).toMatch(
      /data-testid="app-confirm"[^>]*data-offered="true"|data-offered="true"[^>]*data-testid="app-confirm"/,
    );
    expect(inputValue(markup, "seats")).toBe("60");

    // No link: no quote, no callout, the field shows the count.
    const plain = await enterprise({});
    expect(plain).not.toContain('data-testid="seat-quote"');
    expect(plain).not.toContain('data-testid="app-confirm"');
    expect(plain).not.toContain("data-confirm-target");
    expect(inputValue(plain, "seats")).toBe("50");
  });

  test("a seats link whose from is stale fills nothing and says so", async () => {
    const markup = await enterprise({ confirm: "seats", from: "40", to: "60" });
    expect(markup).not.toContain('data-testid="seat-quote"');
    expect(markup).not.toContain("data-confirm-target");
    expect(markup).toMatch(
      /data-testid="app-confirm"[^>]*data-offered="false"|data-offered="false"[^>]*data-testid="app-confirm"/,
    );
    expect(inputValue(markup, "seats")).toBe("50");
  });

  test("a billing link marks the portal button of a standard license", async () => {
    const markup = await enterprise({ confirm: "billing" });
    const calloutAt = markup.indexOf('data-testid="app-confirm"');
    const target = /<button[^>]*data-confirm-target[^>]*>/.exec(markup)?.[0];
    expect(typeof target).toBe("string");
    expect(target).toContain('data-action="billing-portal"');
    expect(calloutAt).toBeGreaterThan(-1);
    expect(calloutAt).toBeLessThan(markup.indexOf("data-confirm-target"));
  });

  test("a start_license link fills the set-up form; values it does not take are left at the defaults", async () => {
    license = null;
    const filled = await enterprise({
      company: "Globex",
      plan: "yearly",
      seats: "120",
    });
    expect(inputValue(filled, "company")).toBe("Globex");
    expect(inputValue(filled, "seats")).toBe("120");
    const checked = (markup: string) =>
      [...markup.matchAll(/<input[^>]*name="plan"[^>]*>/g)]
        .map((m) => m[0])
        .filter((tag) => /\schecked(=|\s|\/|>)/.test(tag))
        .map((tag) => /value="([^"]*)"/.exec(tag)?.[1]);
    expect(checked(filled)).toStrictEqual(["yearly"]);

    const plain = await enterprise({});
    const bad = await enterprise({ plan: "weekly", seats: "abc" });
    expect(checked(bad)).toStrictEqual(checked(plain));
    expect(inputValue(bad, "seats")).toBe(inputValue(plain, "seats"));
  });
});
