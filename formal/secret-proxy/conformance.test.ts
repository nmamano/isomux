// The conformance block of SecretProxy.tla against the code it copies. A
// constant that changes in TypeScript, or an agent rule that the secrets
// routes add or drop, fails here until the spec decides about it: the model's
// verdicts (formal/secret-proxy/README.md) are only as true as this block.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  NO_INJECT_METHODS,
  TERMINATE_PORT,
} from "../../server/secret-proxy/proxy.ts";
import {
  MIN_SCRUB_LENGTH,
  SCRUB_ENCODINGS,
} from "../../server/secret-proxy/scrub.ts";
import { CACHE_KEY_FIELDS } from "../../server/secret-proxy/exchange.ts";
import { secretsHandlers } from "../../server/routes/handlers/secrets.ts";
import { createSecretStore } from "../../server/secret-store.ts";
import type {
  HandlerResult,
  RouteHandlerContext,
} from "../../server/routes/executor.ts";
import {
  PRIVILEGED_AGENT_CAPABILITIES,
  USER_CAPABILITIES,
  type Identity,
} from "../../server/identity/index.ts";
import type { ExchangeSpec } from "../../shared/secret-hosts.ts";

const BEGIN = "\\* BEGIN CONFORMANCE";
const END = "\\* END CONFORMANCE";

const source = readFileSync(join(import.meta.dir, "SecretProxy.tla"), "utf8");

// TLA+ text without its line comments.
const code = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/\\\*.*$/, ""))
    .join("\n");

function block(): string {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("no conformance block");
  return code(source.slice(start + BEGIN.length, end));
}

// The right-hand side of `NAME == ...` in the block, up to the next
// definition. Throws unless NAME is defined exactly once.
function definition(name: string): string {
  const body = block();
  const heads = [...body.matchAll(new RegExp(`^${name}\\s*==`, "gm"))];
  if (heads.length !== 1)
    throw new Error(`${name} is defined ${heads.length} times`);
  const rest = body.slice(heads[0]!.index! + heads[0]![0].length);
  const next = /^\w+\s*==/m.exec(rest);
  return (next ? rest.slice(0, next.index) : rest).trim();
}

// A set `{...}` or tuple `<<...>>` of quoted strings, as a list in source
// order. Throws on anything else, so a definition this cannot read fails
// instead of passing as empty.
function strings(name: string, shape: "set" | "tuple"): string[] {
  const literal = definition(name);
  const match =
    shape === "set"
      ? /^\{([^}]*)\}$/.exec(literal)
      : /^<<([^>]*)>>$/.exec(literal);
  if (!match) throw new Error(`${name} is not one ${shape} literal`);
  const tokens = match[1]!.match(/"[^"\\]*"|,|\S+/g) ?? [];
  const out: string[] = [];
  tokens.forEach((token, i) => {
    const want = i % 2 === 0 ? "string" : "comma";
    if (want === "comma" ? token !== "," : !token.startsWith('"'))
      throw new Error(`${name}: expected a ${want} at ${token}`);
    if (want === "string") out.push(token.slice(1, -1));
  });
  if (tokens.length > 0 && tokens.length % 2 === 0)
    throw new Error(`${name}: trailing comma`);
  return out;
}

function set(name: string): string[] {
  const out = strings(name, "set");
  if (new Set(out).size !== out.length)
    throw new Error(`${name} lists a member twice`);
  return [...out].sort();
}

function number(name: string): number {
  const literal = definition(name);
  if (!/^\d+$/.test(literal)) throw new Error(`${name} is not a number`);
  return Number(literal);
}

// Every name the block defines.
const NAMES = [...block().matchAll(/^(\w+)\s*==/gm)].map((m) => m[1]!);

describe("SecretProxy.tla copies the proxy's constants", () => {
  it("copies each constant exactly", () => {
    expect(set("NO_INJECT_METHODS")).toEqual([...NO_INJECT_METHODS].sort());
    expect(number("MIN_SCRUB_LENGTH")).toBe(MIN_SCRUB_LENGTH);
    expect(set("SCRUB_ENCODINGS")).toEqual([...SCRUB_ENCODINGS].sort());
    expect(number("TERMINATE_PORT")).toBe(TERMINATE_PORT);
    // Order too: the cache key hashes the fields in this order.
    expect(strings("CACHE_KEY_FIELDS", "tuple")).toEqual([...CACHE_KEY_FIELDS]);
  });

  // A copied constant that the model never reads proves nothing.
  it("uses every name of the block in the model", () => {
    expect(NAMES.length).toBeGreaterThan(0);
    const model = code(source.slice(source.indexOf(END) + END.length));
    const unused = NAMES.filter(
      (name) => !new RegExp(`\\b${name}\\b`).test(model),
    );
    expect(unused).toEqual([]);
  });
});

// The agent's edits of a saved secret, through the secrets handlers and the
// real store: the model lets an agent do exactly the patches in
// AGENT_ALLOWED_PATCHES and none in AGENT_REFUSED_PATCHES.

const HUMAN: Identity = {
  scope: "user",
  userId: "u1",
  role: "owner",
  capabilities: USER_CAPABILITIES,
};
const AGENT: Identity = {
  scope: "agent",
  userId: "u1",
  agentId: "agent-1",
  capabilities: PRIVILEGED_AGENT_CAPABILITIES,
} as Identity;
const SCOPE = { kind: "user" as const, userId: "u1" };

const EXCHANGE: ExchangeSpec = {
  url: "https://tok.example.com/oauth/token",
  body: { kind: "oauth", clientAuth: "basic" },
  id: "client-fake-0001",
  params: {},
  tokenField: "access_token",
  expiryField: "expires_in",
};
const PLAIN = {
  name: "API_KEY",
  value: "fake-conformance-value-0001",
  hosts: ["api.example.com", "other.example.com"],
  form: { kind: "authorization" },
};
const EXCHANGED = {
  ...PLAIN,
  name: "APP_SECRET",
  hosts: ["tok.example.com", "api.example.com"],
  exchange: EXCHANGE,
};
const QUERY = {
  ...EXCHANGED,
  name: "QUERY_SECRET",
  form: { kind: "query", param: "access_token" },
};

// One patch kind of the block: a saved secret and a patch that is that kind
// of edit and nothing else. `stored` is what the store must hold after the
// patch is applied.
interface Case {
  secret: Record<string, unknown> & { name: string };
  patch: Record<string, unknown>;
  stored: Record<string, unknown>;
}
const CASES: Record<string, Case[]> = {
  addHost: [
    {
      secret: PLAIN,
      patch: { hosts: [...PLAIN.hosts, "evil.example.com"] },
      stored: {
        hosts: ["api.example.com", "evil.example.com", "other.example.com"],
      },
    },
  ],
  addApp: [
    {
      secret: { ...PLAIN, apps: [] },
      patch: { apps: ["bot"] },
      stored: {},
    },
  ],
  changeExchange: [
    {
      secret: EXCHANGED,
      patch: { exchange: { ...EXCHANGE, id: "client-fake-0002" } },
      stored: { exchange: { ...EXCHANGE, id: "client-fake-0002" } },
    },
    {
      secret: EXCHANGED,
      patch: { exchange: null },
      stored: { exchange: undefined },
    },
  ],
  queryMove: [
    {
      secret: EXCHANGED,
      patch: { form: { kind: "query", param: "access_token" } },
      stored: { form: { kind: "query", param: "access_token" } },
    },
    {
      secret: QUERY,
      patch: { form: { kind: "authorization" } },
      stored: { form: { kind: "authorization" } },
    },
  ],
  narrowHosts: [
    {
      secret: PLAIN,
      patch: { hosts: ["api.example.com"] },
      stored: { hosts: ["api.example.com"] },
    },
  ],
  // Any header name, and back: the member's place is not kept.
  formSwitch: [
    {
      secret: PLAIN,
      patch: { form: { kind: "header", header: "x-echo-me" } },
      stored: { form: { kind: "header", header: "x-echo-me" } },
    },
    {
      secret: { ...PLAIN, form: { kind: "header", header: "x-api-key" } },
      patch: { form: { kind: "header", header: "x-other" } },
      stored: { form: { kind: "header", header: "x-other" } },
    },
    {
      secret: { ...PLAIN, form: { kind: "header", header: "x-api-key" } },
      patch: { form: { kind: "authorization" } },
      stored: { form: { kind: "authorization" } },
    },
  ],
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "isomux-secret-proxy-formal-"));
  roots.push(root);
  const store = createSecretStore(root);
  const handlers = secretsHandlers({
    store,
    userIdForUsername: (username) => (username === "morgan" ? "u1" : null),
    isOfficeOwnerUserId: () => true,
    auditReveal: () => {},
    onChanged: async () => {},
    appFor: (name) =>
      name === "bot" ? { name: "bot", createdAt: 1000, userId: "u1" } : null,
  });
  const as =
    (identity: Identity) =>
    (
      op: keyof typeof handlers,
      body: unknown,
      name = "",
    ): Promise<HandlerResult> =>
      Promise.resolve(
        handlers[op]({
          identity,
          params: { username: "morgan", name },
          body,
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        } as RouteHandlerContext),
      );
  // What the proxy and the apps read of the secret.
  const stored = (name: string) => {
    const values = store.readSecretValues(SCOPE, name);
    const apps = store.list(SCOPE).find((s) => s.name === name)?.apps;
    return { ...values, apps };
  };
  return { human: as(HUMAN), agent: as(AGENT), stored };
}

const outcome = (result: HandlerResult) =>
  result.kind === "error" ? { status: result.status, code: result.code } : "ok";

// Saves the case's secret as a human and applies its patch as `who`.
async function apply(who: "human" | "agent", c: Case) {
  const t = setup();
  const created = await t.human("secrets.create", c.secret);
  if (created.kind === "error")
    throw new Error(`fixture not saved: ${JSON.stringify(outcome(created))}`);
  const before = t.stored(c.secret.name);
  const result = await t[who]("secrets.update", c.patch, c.secret.name);
  return { result, before, after: t.stored(c.secret.name) };
}

describe("SecretProxy.tla copies the agent's edit rules", () => {
  it("names every patch kind once, in one of the two sets", () => {
    const refused = set("AGENT_REFUSED_PATCHES");
    const allowed = set("AGENT_ALLOWED_PATCHES");
    expect(refused.filter((p) => allowed.includes(p))).toEqual([]);
    expect([...refused, ...allowed].sort()).toEqual(Object.keys(CASES).sort());
  });

  // A human's same patch saves, so the refusal is the agent rule and not a
  // patch the store refuses from anyone.
  it("refuses each patch in AGENT_REFUSED_PATCHES to an agent only", async () => {
    for (const kind of set("AGENT_REFUSED_PATCHES"))
      for (const c of CASES[kind]!) {
        const agent = await apply("agent", c);
        expect({ kind, outcome: outcome(agent.result) }).toMatchObject({
          kind,
          outcome: { status: 403 },
        });
        expect({ kind, after: agent.after }).toEqual({
          kind,
          after: agent.before,
        });
        const human = await apply("human", c);
        expect({ kind, outcome: outcome(human.result) }).toEqual({
          kind,
          outcome: "ok",
        });
        expect({ kind, same: human.after }).not.toEqual({
          kind,
          same: human.before,
        });
      }
  });

  it("lets an agent make each patch in AGENT_ALLOWED_PATCHES", async () => {
    for (const kind of set("AGENT_ALLOWED_PATCHES"))
      for (const c of CASES[kind]!) {
        const agent = await apply("agent", c);
        expect({ kind, outcome: outcome(agent.result) }).toEqual({
          kind,
          outcome: "ok",
        });
        expect({ kind, after: agent.after }).toEqual({
          kind,
          after: { ...agent.before, ...c.stored },
        });
      }
  });
});
