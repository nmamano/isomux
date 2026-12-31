// Which of a member's Claude and Codex agents run on one tab of the Model
// providers page (task 92c30c31). The server's `effective` alone says which
// sign-in an engine uses; whether that sign-in works is a second question. A
// personal sign-in stays in use after it expired, so "not connected" never
// means "not used".

import { describe, expect, it } from "bun:test";
import type { ProviderAccountWire } from "../../shared/types.ts";
import { providerRemovalEffect, providerScopeUse } from "./provider-use.ts";

type Provider = "claude" | "codex";
type Scope = "office" | "personal";

const wire = (
  provider: Provider,
  scope: Scope,
  over: Partial<ProviderAccountWire> = {},
): ProviderAccountWire => ({
  provider,
  scope,
  accountStatus: "connected",
  loginStatus: "idle",
  canBrowserLogin: true,
  ...over,
});
const inUse = (
  provider: Provider,
  scope: Scope,
  over: Partial<ProviderAccountWire> = {},
) => wire(provider, scope, { effective: true, ...over });
const out = { accountStatus: "not_connected" } as const;

const both = (accounts: ProviderAccountWire[]) => ({
  office: providerScopeUse(accounts, "office"),
  personal: providerScopeUse(accounts, "personal"),
});
const used = (works: Provider[], broken: Provider[] = []) => ({
  state: "used" as const,
  works,
  broken,
});
const notUsed = { state: "notUsed" as const };
const unknown = { state: "unknown" as const };

describe("providerScopeUse", () => {
  it.each([
    [
      "each engine on its own sign-in",
      [
        inUse("codex", "office"),
        wire("codex", "personal", out),
        wire("claude", "office"),
        inUse("claude", "personal"),
      ],
      { office: used(["codex"]), personal: used(["claude"]) },
    ],
    [
      "both on the office's, Claude first whatever the order of the wires",
      [
        inUse("codex", "office"),
        inUse("claude", "office"),
        wire("codex", "personal"),
        wire("claude", "personal"),
      ],
      { office: used(["claude", "codex"]), personal: notUsed },
    ],
    [
      "an expired personal sign-in beside a connected office one",
      [
        wire("claude", "office"),
        inUse("claude", "personal", out),
        inUse("codex", "office"),
        wire("codex", "personal", out),
      ],
      { office: used(["codex"]), personal: used([], ["claude"]) },
    ],
    [
      "nothing signed in: the office's needs it",
      [
        inUse("claude", "office", out),
        wire("claude", "personal", out),
        inUse("codex", "office", out),
        wire("codex", "personal", out),
      ],
      { office: used([], ["claude", "codex"]), personal: notUsed },
    ],
    [
      "one works and one does not, on the same sign-in tab",
      [inUse("claude", "office", out), inUse("codex", "office")],
      { office: used(["codex"], ["claude"]), personal: notUsed },
    ],
    [
      "an API key, a cloud or a variable's key works with no account",
      [
        inUse("codex", "personal", { ...out, apiKey: true }),
        inUse("claude", "office", {
          ...out,
          cloud: { name: "bedrock", region: "us-west-2", from: "entry" },
        }),
      ],
      { office: used(["claude"]), personal: used(["codex"]) },
    ],
    [
      // The server puts apiKeySource on the wires of both scopes.
      "a variable's key counts on the sign-in in use only",
      [
        wire("claude", "office", { ...out, apiKeySource: "member_variable" }),
        inUse("claude", "personal", {
          ...out,
          apiKeySource: "member_variable",
        }),
        inUse("codex", "personal"),
      ],
      { office: notUsed, personal: used(["claude", "codex"]) },
    ],
    [
      "an account check that failed asks for no sign-in",
      [
        inUse("claude", "office", { accountStatus: "unavailable" }),
        inUse("codex", "office"),
      ],
      { office: used(["claude", "codex"]), personal: notUsed },
    ],
    [
      "an engine whose sign-in in use cannot be told: no claim where only it could be",
      [
        inUse("codex", "office"),
        wire("claude", "office"),
        wire("claude", "personal"),
      ],
      { office: used(["codex"]), personal: unknown },
    ],
    ["no wires", [], { office: unknown, personal: unknown }],
  ] as [string, ProviderAccountWire[], ReturnType<typeof both>][])(
    "%s",
    (_name, accounts, expected) => {
      expect(both(accounts)).toStrictEqual(expected);
    },
  );
});

// What the viewer's agents sign in with after one credential is removed (task
// e45ae707). One scope can hold a cloud entry, an API key, a variable's key
// and a sign-in; the engine takes the first of them, in that order
// (server/env-loader.ts). An own scope with nothing left goes off, and the
// office's applies.
describe("providerRemovalEffect", () => {
  type Credential = "sign-in" | "api-key" | "cloud";
  const entry = {
    cloud: { name: "bedrock", region: "us-west-2", from: "entry" },
  } as const;
  const serverCloud = {
    cloud: { name: "bedrock", region: "us-west-2", from: "server" },
  } as const;
  const key = { apiKey: true } as const;
  const variable = { apiKeySource: "member_variable" } as const;
  const unread = { accountStatus: "unavailable" } as const;
  const goesOn = (
    scope: Scope,
    credential: Credential | "variable" = "sign-in",
  ) => ({ state: "moves" as const, scope, credential });
  const unused = { state: "unused" as const };
  const none = { state: "none" as const };

  it.each([
    // The order inside one scope.
    [
      "a sign-in under a key",
      "sign-in",
      [inUse("claude", "personal", key), wire("claude", "office")],
      unused,
    ],
    [
      "a key under a cloud entry",
      "api-key",
      [inUse("claude", "personal", { ...key, ...entry })],
      unused,
    ],
    [
      "a sign-in under a variable's key",
      "sign-in",
      [inUse("claude", "personal", variable)],
      unused,
    ],
    [
      "a cloud entry over a key and a sign-in",
      "cloud",
      [inUse("claude", "personal", { ...key, ...entry })],
      goesOn("personal", "api-key"),
    ],
    [
      "a cloud entry over a sign-in",
      "cloud",
      [inUse("claude", "personal", entry)],
      goesOn("personal"),
    ],
    [
      "a key over a sign-in",
      "api-key",
      [inUse("claude", "personal", key), wire("claude", "office")],
      goesOn("personal"),
    ],
    [
      "a key over a variable's key, before the sign-in",
      "api-key",
      [inUse("claude", "personal", { ...key, ...variable })],
      goesOn("personal", "variable"),
    ],
    // The own scope goes off.
    [
      "the only personal credential: the office's sign-in applies",
      "sign-in",
      [inUse("claude", "personal"), wire("claude", "office")],
      goesOn("office"),
    ],
    [
      "the same, with an office key over the office's sign-in",
      "api-key",
      [
        inUse("claude", "personal", { ...out, ...key }),
        wire("claude", "office", key),
      ],
      goesOn("office", "api-key"),
    ],
    [
      "the same, with the server's own cloud",
      "cloud",
      [
        inUse("claude", "personal", { ...out, ...entry }),
        wire("claude", "office", serverCloud),
      ],
      goesOn("office", "cloud"),
    ],
    [
      "the same, with nothing in the office",
      "sign-in",
      [inUse("claude", "personal"), wire("claude", "office", out)],
      none,
    ],
    // The own scope stays on.
    [
      "the only credential of the member's own folder: its scope stays on",
      "sign-in",
      [
        inUse("claude", "personal", { explicitDirectory: true }),
        wire("claude", "office"),
      ],
      none,
    ],
    [
      "a key over an expired sign-in, which keeps the scope on",
      "api-key",
      [
        inUse("claude", "personal", {
          ...out,
          ...key,
          signInEnd: { state: "expired" },
        } as Partial<ProviderAccountWire>),
        wire("claude", "office"),
      ],
      none,
    ],
    // A scope that the engine does not use.
    [
      "a personal credential while the office's is in use",
      "api-key",
      [
        wire("claude", "personal", { ...out, ...key }),
        inUse("claude", "office"),
      ],
      unused,
    ],
    // No claim.
    [
      "no wire is the one in use",
      "sign-in",
      [wire("claude", "personal"), wire("claude", "office")],
      unknown,
    ],
    ["no wires", "sign-in", [], unknown],
    [
      "a key over a sign-in that could not be read",
      "api-key",
      [inUse("claude", "personal", { ...key, ...unread })],
      unknown,
    ],
    [
      "the last personal credential, and the office's could not be read",
      "sign-in",
      [inUse("claude", "personal"), wire("claude", "office", unread)],
      unknown,
    ],
    [
      "a key over a sign-in that waits: its status is a guess",
      "api-key",
      [
        inUse("claude", "personal", {
          ...out,
          ...key,
          loginStatus: "waiting_external",
        }),
        wire("claude", "office"),
      ],
      unknown,
    ],
    [
      "an account that could not be read decides nothing under a cloud entry",
      "api-key",
      [inUse("claude", "personal", { ...key, ...entry, ...unread })],
      unused,
    ],
  ] as [string, Credential, ProviderAccountWire[], unknown][])(
    "personal: %s",
    (_name, credential, accounts, expected) => {
      expect(
        // The other engine's wires change nothing.
        providerRemovalEffect([inUse("codex", "office"), ...accounts], {
          provider: "claude",
          scope: "personal",
          credential,
        }),
      ).toStrictEqual(expected as never);
    },
  );

  it.each([
    ["the key in use", "api-key", key, goesOn("office")],
    ["the only credential", "sign-in", {}, none],
    ["a sign-in under the server's cloud", "sign-in", serverCloud, unused],
  ] as [string, Credential, Partial<ProviderAccountWire>, unknown][])(
    "office: %s, and never the member's own sign-in after it",
    (_name, credential, over, expected) => {
      expect(
        providerRemovalEffect(
          [wire("claude", "personal"), inUse("claude", "office", over)],
          { provider: "claude", scope: "office", credential },
        ),
      ).toStrictEqual(expected as never);
    },
  );

  it("office: nothing changes for a viewer whose agents use their own", () => {
    expect(
      providerRemovalEffect(
        [inUse("codex", "personal"), wire("codex", "office", key)],
        { provider: "codex", scope: "office", credential: "api-key" },
      ),
    ).toStrictEqual(unused);
  });
});
