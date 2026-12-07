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
import { type Identity } from "../../server/identity/index.ts";
import type { ExchangeSpec } from "../../shared/secret-hosts.ts";
import {
  afterBlock,
  num,
  parseConformanceBlock,
  stringSet,
  strings,
  type TlaValue,
} from "../tla-literal.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
} from "../../server/policy/capabilities.ts";

const source = readFileSync(join(import.meta.dir, "SecretProxy.tla"), "utf8");
const DEFS = parseConformanceBlock(source);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

const set = (name: string): string[] => stringSet(def(name), name);

// A tuple <<..>> of strings, in source order.
function tuple(name: string): string[] {
  const value = def(name);
  if (value.kind !== "seq") throw new Error(`${name} is not a tuple`);
  return strings(value, name);
}

// Every name the block defines.
const NAMES = [...DEFS.keys()];

describe("SecretProxy.tla copies the proxy's constants", () => {
  it("copies each constant exactly", () => {
    expect(set("NO_INJECT_METHODS")).toEqual([...NO_INJECT_METHODS].sort());
    expect(num(def("MIN_SCRUB_LENGTH"), "MIN_SCRUB_LENGTH")).toBe(
      MIN_SCRUB_LENGTH,
    );
    expect(set("SCRUB_ENCODINGS")).toEqual([...SCRUB_ENCODINGS].sort());
    expect(num(def("TERMINATE_PORT"), "TERMINATE_PORT")).toBe(TERMINATE_PORT);
    // Order too: the cache key hashes the fields in this order.
    expect(tuple("CACHE_KEY_FIELDS")).toEqual([...CACHE_KEY_FIELDS]);
  });

  // A copied constant that the model never reads proves nothing.
  it("uses every name of the block in the model", () => {
    expect(NAMES.length).toBeGreaterThan(0);
    const model = afterBlock(source);
    const unused = NAMES.filter(
      (name) => !new RegExp(`\\b${name}\\b`).test(model),
    );
    expect(unused).toEqual([]);
  });
});

// The agent's edits of a saved secret, through the secrets handlers and the
// real store: the model lets an agent do exactly the patches in
// AGENT_ALLOWED_PATCHES and none in AGENT_REFUSED_PATCHES. An office owner
// on a member's secret has no Show there, so it gets the same rules
// (OwnerPatches <- MCCodePatches); the member, by cookie or API token, makes
// every patch.

// Morgan (u1), the secret's member, and an office owner (u0).
const MEMBER: Identity = {
  scope: "user",
  userId: "u1",
  role: "member",
  capabilities: userCapabilities(),
};
const MEMBER_API: Identity = {
  scope: "api",
  userId: "u1",
  role: "member",
  capabilities: apiCapabilities(),
} as Identity;
const OWNER: Identity = {
  scope: "user",
  userId: "u0",
  role: "owner",
  capabilities: userCapabilities(),
};
const OWNER_API: Identity = {
  scope: "api",
  userId: "u0",
  role: "owner",
  capabilities: apiCapabilities(),
} as Identity;
const AGENT: Identity = {
  scope: "agent",
  userId: "u1",
  agentId: "agent-1",
  capabilities: agentCapabilities(true),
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
  // To any header name, between two headers, and back: the place where the
  // proxy puts the value is the member's (task 77565852).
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
    isOfficeOwnerUserId: (userId) => userId === "u0",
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
  return {
    member: as(MEMBER),
    memberApi: as(MEMBER_API),
    owner: as(OWNER),
    ownerApi: as(OWNER_API),
    agent: as(AGENT),
    stored,
  };
}

const outcome = (result: HandlerResult) =>
  result.kind === "error" ? { status: result.status, code: result.code } : "ok";

type Who = "member" | "memberApi" | "owner" | "ownerApi" | "agent";
// The callers the model's agent rules bind on morgan's secret.
const NARROWERS: Who[] = ["agent", "owner", "ownerApi"];

// The refusal each refused patch kind answers.
const REFUSAL: Record<string, string> = {
  addHost: "secret_host_add_refused",
  addApp: "secret_app_add_refused",
  changeExchange: "secret_exchange_change_refused",
  queryMove: "secret_form_change_refused",
  formSwitch: "secret_form_change_refused",
};

// Saves the case's secret as the member and applies its patch as `who`.
async function apply(who: Who, c: Case) {
  const t = setup();
  const created = await t.member("secrets.create", c.secret);
  if (created.kind === "error")
    throw new Error(`fixture not saved: ${JSON.stringify(outcome(created))}`);
  const before = t.stored(c.secret.name);
  const result = await t[who]("secrets.update", c.patch, c.secret.name);
  return { result, before, after: t.stored(c.secret.name) };
}

describe("SecretProxy.tla copies the agent's and the owner's edit rules", () => {
  it("names every patch kind once, in one of the two sets", () => {
    const refused = set("AGENT_REFUSED_PATCHES");
    const allowed = set("AGENT_ALLOWED_PATCHES");
    expect(refused.filter((p) => allowed.includes(p))).toEqual([]);
    expect([...refused, ...allowed].sort()).toEqual(Object.keys(CASES).sort());
    expect(Object.keys(REFUSAL).sort()).toEqual([...refused].sort());
  });

  // The member's same patch saves, by cookie and by API token, so the
  // refusal is the caller's rule and not a patch the store refuses from
  // anyone.
  it("refuses each patch in AGENT_REFUSED_PATCHES to an agent and to an office owner, and saves it for the member", async () => {
    for (const kind of set("AGENT_REFUSED_PATCHES"))
      for (const c of CASES[kind]!) {
        for (const who of NARROWERS) {
          const run = await apply(who, c);
          expect({ kind, who, outcome: outcome(run.result) }).toEqual({
            kind,
            who,
            outcome: { status: 403, code: REFUSAL[kind] },
          });
          expect({ kind, who, after: run.after }).toEqual({
            kind,
            who,
            after: run.before,
          });
        }
        for (const who of ["member", "memberApi"] as const) {
          const run = await apply(who, c);
          expect({ kind, who, outcome: outcome(run.result) }).toEqual({
            kind,
            who,
            outcome: "ok",
          });
          expect({ kind, who, same: run.after }).not.toEqual({
            kind,
            who,
            same: run.before,
          });
        }
      }
  });

  it("lets an agent and an office owner make each patch in AGENT_ALLOWED_PATCHES", async () => {
    for (const kind of set("AGENT_ALLOWED_PATCHES"))
      for (const c of CASES[kind]!)
        for (const who of NARROWERS) {
          const run = await apply(who, c);
          expect({ kind, who, outcome: outcome(run.result) }).toEqual({
            kind,
            who,
            outcome: "ok",
          });
          expect({ kind, who, after: run.after }).toEqual({
            kind,
            who,
            after: { ...run.before, ...c.stored },
          });
        }
  });
});
