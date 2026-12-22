// Which of a member's Claude and Codex agents run on one tab of the Model
// providers page (task 92c30c31). The server's `effective` alone says which
// sign-in an engine uses; whether that sign-in works is a second question. A
// personal sign-in stays in use after it expired, so "not connected" never
// means "not used".

import { describe, expect, it } from "bun:test";
import type { ProviderAccountWire } from "../../shared/types.ts";
import { providerScopeUse } from "./provider-use.ts";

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
