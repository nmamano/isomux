// The conformance block of McpConnections.tla against server/mcp-servers.ts.
//
// MCP_HEADER is the model's table of what a session gets for one
// registration. The test builds each row's state (a member server, its
// secret or its cached OAuth token, the proxy), asks mcpServersForUserId,
// and requires the table to EQUAL the server's answers over the whole
// domain. A server left out takes its problem from mcpServerSecret, or
// no_proxy when the secret is in order.
//
// The proxy is a stand-in for the secrets runtime's two providers
// (server/secret-proxy/runtime.ts placeholderOf and oauthPlaceholderOf):
// "up" answers a placeholder (for OAuth only while a token is cached for
// that URL, as the runtime's carried set), "noCarry" and "down" answer none.
// When the runtime answers which is the secret-proxy model's subject.
//
// MCP_SAME_NAME: an office and a member server with the same name.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { McpServerWire } from "../../shared/contract-shapes.ts";
import type { SecretForm } from "../../shared/secret-hosts.ts";
import {
  listOAuthAccessTokens,
  resetOAuthTokens,
  setOAuthAccessToken,
} from "../../server/mcp-oauth-tokens.ts";
import {
  mcpServerSecret,
  mcpServersForUserId,
  setMcpOAuthPlaceholderProvider,
  setMcpPlaceholderProvider,
  type McpServerSources,
} from "../../server/mcp-servers.ts";
import type { SecretScope } from "../../server/secret-store.ts";
import {
  afterBlock,
  parseConformanceBlock,
  str,
  strings,
} from "../tla-literal.ts";

const SPEC = readFileSync(join(import.meta.dir, "McpConnections.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string) {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

// Obvious fakes.
const SECRET_VALUE = "fake-mcp-secret-value-0001";
const ACCESS_TOKEN = "fake-mcp-access-token-0001";
const SECRET_PLACEHOLDER = "secret-placeholder-0001";
const OAUTH_PLACEHOLDER = "oauth-placeholder-0001";

const USER = "u1";
const MEMBER: SecretScope = { kind: "user", userId: USER };
const URL_NOW = "https://mcp.example.com/mcp";
const URL_BEFORE = "https://old.example.com/mcp";

interface RowState {
  credential: string;
  secret: string;
  token: string;
  proxy: string;
}

// The domain, as the block's comment defines it.
function domain(): RowState[] {
  const rows: RowState[] = [];
  for (const proxy of ["up", "noCarry", "down"])
    rows.push({ credential: "none", secret: "-", token: "-", proxy });
  for (const secret of ["listed", "unlisted", "missing", "exchange"])
    for (const proxy of ["up", "down"])
      rows.push({ credential: "secret", secret, token: "-", proxy });
  for (const token of ["thisUrl", "otherUrl", "none"])
    for (const proxy of ["up", "noCarry", "down"])
      rows.push({ credential: "oauth", secret: "-", token, proxy });
  return rows;
}

const wire = (over: Partial<McpServerWire>): McpServerWire => ({
  name: "srv",
  url: URL_NOW,
  secret: null,
  createdAt: 1,
  updatedAt: 1,
  note: null,
  oauth: null,
  ...over,
});

type SecretValues = ReturnType<McpServerSources["secrets"]["readSecretValues"]>;

// One member server in the row's state; the office has none. `secrets` are
// the member's secrets by name, and the office's under "office:".
function sourcesFor(
  servers: { office: McpServerWire[]; member: McpServerWire[] },
  secrets: Record<string, SecretValues>,
): McpServerSources {
  return {
    servers: {
      list: (scope) =>
        scope.kind === "office"
          ? servers.office
          : scope.userId === USER
            ? servers.member
            : [],
    },
    secrets: {
      readSecretValues: (scope, name) =>
        secrets[
          scope.kind === "office" ? `office:${name}` : `${scope.userId}:${name}`
        ] ?? null,
    },
  };
}

const FORM: SecretForm = { kind: "authorization" };

function stateOf(row: RowState): {
  sources: McpServerSources;
  proxyUp: boolean;
} {
  const proxyUp = row.proxy === "up";
  if (row.credential === "none")
    return {
      sources: sourcesFor({ office: [], member: [wire({})] }, {}),
      proxyUp,
    };
  if (row.credential === "secret") {
    const hosts =
      row.secret === "unlisted" ? ["other.example.com"] : ["mcp.example.com"];
    const secrets: Record<string, SecretValues> =
      row.secret === "missing"
        ? // In another scope only: a registration reads its own scope.
          {
            "office:TOKEN": { value: SECRET_VALUE, hosts, form: FORM },
            "u2:TOKEN": { value: SECRET_VALUE, hosts, form: FORM },
          }
        : {
            [`${USER}:TOKEN`]: {
              value: SECRET_VALUE,
              hosts,
              form: FORM,
              ...(row.secret === "exchange"
                ? {
                    exchange: {} as NonNullable<
                      NonNullable<SecretValues>["exchange"]
                    >,
                  }
                : {}),
            },
          };
    return {
      sources: sourcesFor(
        { office: [], member: [wire({ secret: "TOKEN" })] },
        secrets,
      ),
      proxyUp,
    };
  }
  if (row.token !== "none")
    setOAuthAccessToken(
      MEMBER,
      "srv",
      row.token === "thisUrl" ? URL_NOW : URL_BEFORE,
      { accessToken: ACCESS_TOKEN, expiresAt: null },
    );
  return {
    sources: sourcesFor(
      {
        office: [],
        member: [
          wire({
            oauth: { clientId: null, signedIn: true, signInNeeded: false },
          }),
        ],
      },
      {},
    ),
    proxyUp,
  };
}

// What mcpServersForUserId gives for the row, in the block's words.
function resultOf(row: RowState): string {
  const { sources, proxyUp } = stateOf(row);
  setMcpPlaceholderProvider(() => (proxyUp ? SECRET_PLACEHOLDER : null));
  setMcpOAuthPlaceholderProvider((scope, name, url) =>
    proxyUp &&
    listOAuthAccessTokens().some(
      (t) =>
        t.name === name &&
        t.url === url &&
        JSON.stringify(t.scope) === JSON.stringify(scope),
    )
      ? OAUTH_PLACEHOLDER
      : null,
  );
  const got = mcpServersForUserId(sources, USER);
  if (got.length === 0) {
    const secret = mcpServerSecret(
      sources,
      MEMBER,
      sources.servers.list(MEMBER)[0],
    );
    return `out:${secret.ok ? "no_proxy" : secret.problem}`;
  }
  expect(got.length).toBe(1);
  const headers = Object.values(got[0].headers).join("\n");
  if (headers === "") return "noHeader";
  expect(headers).not.toContain(SECRET_VALUE);
  if (headers.includes(ACCESS_TOKEN)) return "rawToken";
  if (headers.includes(OAUTH_PLACEHOLDER)) return "oauthPlaceholder";
  if (headers.includes(SECRET_PLACEHOLDER)) return "placeholder";
  throw new Error(`unexpected header for ${JSON.stringify(row)}`);
}

let restoreSecret: Parameters<typeof setMcpPlaceholderProvider>[0];
let restoreOAuth: Parameters<typeof setMcpOAuthPlaceholderProvider>[0];
let warnSpy: ReturnType<typeof spyOn>;
beforeEach(() => {
  restoreSecret = setMcpPlaceholderProvider(() => null);
  restoreOAuth = setMcpOAuthPlaceholderProvider(() => null);
  resetOAuthTokens();
  warnSpy = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  setMcpPlaceholderProvider(restoreSecret);
  setMcpOAuthPlaceholderProvider(restoreOAuth);
  resetOAuthTokens();
  warnSpy.mockRestore();
});

const key = (r: RowState) =>
  `${r.credential} ${r.secret} ${r.token} ${r.proxy}`;

describe("McpConnections.tla MCP_HEADER", () => {
  const table = def("MCP_HEADER");
  if (table.kind !== "set") throw new Error("MCP_HEADER: expected a set");
  const model = table.items.map((row) => strings(row, "MCP_HEADER"));

  it("has one row for each state of the domain, and no other", () => {
    expect(model.map(([c, s, t, p]) => `${c} ${s} ${t} ${p}`).sort()).toEqual(
      domain().map(key).sort(),
    );
  });

  it("equals what mcpServersForUserId gives in each state", () => {
    const server: string[] = [];
    for (const row of domain()) {
      resetOAuthTokens();
      server.push(`${key(row)} ${resultOf(row)}`);
    }
    expect(model.map((row) => row.join(" ")).sort()).toEqual(server.sort());
  });
});

describe("McpConnections.tla MCP_SAME_NAME", () => {
  it("names the server a session gets when office and member share a name", () => {
    setMcpPlaceholderProvider(() => SECRET_PLACEHOLDER);
    const sources = sourcesFor(
      {
        office: [wire({ url: "https://office.example.com/mcp" })],
        member: [wire({ url: "https://member.example.com/mcp" })],
      },
      {},
    );
    const got = mcpServersForUserId(sources, USER);
    expect(got.length).toBe(1);
    const winner = got[0].url.startsWith("https://office.")
      ? "office"
      : "member";
    expect(str(def("MCP_SAME_NAME"), "MCP_SAME_NAME")).toBe(winner);
  });
});

describe("McpConnections.tla conformance block", () => {
  it("holds only definitions the model reads", () => {
    const model = afterBlock(SPEC);
    for (const name of DEFS.keys())
      expect({ name, read: new RegExp(`\\b${name}\\b`).test(model) }).toEqual({
        name,
        read: true,
      });
  });
});
