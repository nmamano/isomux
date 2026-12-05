// Which proxy connection swaps which secret, and which app reads which vault
// secret as a raw value (row 13 of internal-docs/policy-core-design.md, task
// 00d83732 slice 13).
//
// - secret.swap: the server decides it for each connection kind when it
//   builds the proxy snapshot (secret-proxy/runtime.ts), and the snapshot
//   carries the result as placeholder sets (swapSets). The proxy child only
//   picks the set of a connection's uid: it reads no rule and loads no
//   engine (secrets-design 2.2: it reads only /proc/net/tcp*).
// - secret.appRead: app-secrets.ts envFor, for each secret of the office
//   scope and the owner's scope that no OAuth registration owns. envFor reads
//   no other scope (lookup economy: it reads no other member's values); the
//   owner arm decides for the scopes it reads.
//
// Cedar decides (rules/secret.cedar); the TS rules it replaced are frozen in
// server/test-support/secrets-frozen.ts. A failure answer leaves the secret
// out: a decision failure never breaks a snapshot or an app's file.

import type { AppGrant, SecretScope } from "../secret-store.ts";
import type { ProxySecret, SwapSets } from "../secret-proxy/proxy.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyRequest,
} from "./core.ts";

export type SecretRequest = Extract<
  PolicyRequest,
  { action: "secret.swap" | "secret.appRead" }
>;

// The one key of an app in a grant: the app's name and its creation time.
// The app's facts and each grant's use it, so the two cannot drift.
export function grantKey(name: string, createdAt: number): string {
  return JSON.stringify([name, createdAt]);
}

// The scope and member of a proxy secret (its scope is scopeId(): "office"
// or "user:<id>"). Any other text goes through as it is, and
// secret-facts-invalid refuses it.
function proxySecretFacts(secret: Pick<ProxySecret, "scope">): {
  scope: string;
  secretUser: string;
} {
  if (secret.scope.startsWith("user:"))
    return { scope: "user", secretUser: secret.scope.slice("user:".length) };
  return { scope: secret.scope, secretUser: "" };
}

// The facts of secret.swap. `userIds`: the members tied to the connection's
// uid, or null for a connection that is not a member's ("all").
export function loadSwapFacts(
  userIds: readonly string[] | null,
  secret: Pick<ProxySecret, "scope">,
): SecretRequest {
  return {
    action: "secret.swap",
    principal: {
      member: userIds !== null,
      userIds: userIds === null ? [] : [...userIds].sort(),
    },
    resource: { ...proxySecretFacts(secret), grants: [] },
    context: {},
  };
}

// The facts of secret.appRead: `app` reads a secret of `scope` with the
// grant list `grants`.
export function loadAppReadFacts(
  app: { name: string; createdAt: number; userId: string | null },
  scope: SecretScope,
  grants: readonly AppGrant[],
): SecretRequest {
  return {
    action: "secret.appRead",
    principal: {
      appKey: grantKey(app.name, app.createdAt),
      appOwner: app.userId ?? "",
    },
    resource: {
      scope: scope.kind,
      secretUser: scope.kind === "user" ? scope.userId : "",
      grants: [
        ...new Set(grants.map((g) => grantKey(g.name, g.createdAt))),
      ].sort(),
    },
    context: {},
  };
}

// The answer of rules/secret.cedar.
function allowed(req: SecretRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// May a connection whose uid ties `userIds` (null: not a member's) swap
// `secret`?
export function swapAllowed(
  userIds: readonly string[] | null,
  secret: Pick<ProxySecret, "scope">,
): DecisionAnswer {
  return allowed(loadSwapFacts(userIds, secret));
}

// May `app` read a secret of `scope` whose grant list is `grants`?
export function appReadAllowed(
  app: { name: string; createdAt: number; userId: string | null },
  scope: SecretScope,
  grants: readonly AppGrant[],
): DecisionAnswer {
  return allowed(loadAppReadFacts(app, scope, grants));
}

// The placeholders each connection kind swaps, for the proxy snapshot:
// `all` for a connection that is not a member's, and one entry for every
// uid in `members` (an empty set too, so a member uid never falls back to
// `all`). Only an answer of true puts a placeholder in a set; a refusal or a
// failure leaves it out. Never throws for a decision.
export function swapSets(
  secrets: readonly Pick<ProxySecret, "scope" | "placeholder">[],
  members: readonly { uid: number; userId: string }[],
): SwapSets {
  const tied = new Map<number, string[]>();
  for (const { uid, userId } of members) {
    const userIds = tied.get(uid) ?? [];
    if (!userIds.includes(userId)) userIds.push(userId);
    tied.set(uid, userIds);
  }
  const setOf = (userIds: readonly string[] | null): string[] =>
    secrets
      .filter((secret) => swapAllowed(userIds, secret) === true)
      .map((secret) => secret.placeholder);
  return {
    all: setOf(null),
    byUid: [...tied].map(([uid, userIds]) => ({
      uid,
      placeholders: setOf(userIds),
    })),
  };
}
