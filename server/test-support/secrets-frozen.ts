// The TS secret decisions as they decided before the switch (task 00d83732,
// slice 13), copied verbatim from main 6f8efb0b2 apart from names:
// mayUse with its ConnectionSet (secret-proxy/proxy.ts), and envFor's scope
// selection and grant test (app-secrets.ts). TEST ONLY: no production file
// imports it, and it imports types only, so the oracle does not move with
// the live code. It is the oracle of the secret grid
// (server/policy/secrets.test.ts). A later change to a secret rule edits
// rules/secret.cedar and this copy in the same commit.

import type { ProxySecret } from "../secret-proxy/proxy.ts";
import type { AppGrant, SecretScope } from "../secret-store.ts";

// proxy.ts: the secrets one connection may swap: every secret, or, for a
// connection from a member OS user, the office's and those of the members
// tied to that uid.
export type FrozenConnectionSet =
  { kind: "all" } | { kind: "member"; userIds: ReadonlySet<string> };

// proxy.ts mayUse.
export function frozenMayUse(
  set: FrozenConnectionSet,
  secret: Pick<ProxySecret, "scope">,
): boolean {
  return (
    set.kind === "all" ||
    secret.scope === "office" ||
    (secret.scope.startsWith("user:") &&
      set.userIds.has(secret.scope.slice("user:".length)))
  );
}

// app-secrets.ts envFor: the scopes it reads for `app`.
export function frozenAppScopes(app: { userId: string | null }): SecretScope[] {
  const scopes: SecretScope[] = [{ kind: "office" }];
  // A member secret goes only to an app that member owns.
  if (app.userId) scopes.push({ kind: "user", userId: app.userId });
  return scopes;
}

// app-secrets.ts envFor: true when a secret of `scope` with grant list
// `apps` reaches `app` (the owned skip and the clash drop are not part of
// the decision). A scope outside frozenAppScopes(app) is never read.
export function frozenAppReads(
  app: { name: string; createdAt: number; userId: string | null },
  scope: SecretScope,
  apps: readonly AppGrant[] | undefined,
): boolean {
  const read = frozenAppScopes(app).some(
    (s) =>
      s.kind === scope.kind &&
      (s.kind === "office" ||
        (scope.kind === "user" && s.userId === scope.userId)),
  );
  if (!read) return false;
  const granted = (apps ?? []).some(
    (grant) => grant.name === app.name && grant.createdAt === app.createdAt,
  );
  return granted;
}
