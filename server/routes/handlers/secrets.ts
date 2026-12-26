// Secret handlers (opIds secrets.* and officeSecrets.*). Design:
// internal-docs/secrets-design.md, section 1.
//
// The route table gates them as the variables are: cap integration:manage,
// which a human, an API token and a privileged agent hold; member secrets for
// the member or an office owner (integrationSelfOrOwner), office secrets
// owner-only (integrationOfficeOwner), and the office list for members too
// (integrationOfficeReader), as a summary. Only a caller with Show on the
// scope may add a host or an app to a saved secret, or change its exchange:
// an agent holds the placeholder and can read an app's environment (task
// c7007f8b), and an owner on a member's secret never reads it (task
// 5fb58a38). Only Show returns a value: cap secret:show, which no agent
// holds, the member's own (selfUserOrApi) or an office one for an owner. No error echoes any input: a value pasted into the wrong field
// does not come back.
//
// Every failure is answered here, never rethrown: the executor logs a thrown
// error in full. The log line is fixed text.

import {
  bytes,
  created,
  fail,
  noContent,
  ok,
  type HandlerResult,
  type RouteHandler,
} from "../executor.ts";
import {
  SecretStoreUnreadableError,
  type AppGrant,
  type SecretChange,
  type SecretUpdateChange,
  type SecretScope,
  type SecretStore,
} from "../../secret-store.ts";
import { hasCredentialShape } from "../../log-redaction.ts";
import { MemberClosedError } from "../../member-removal.ts";
import {
  SECRET_EXCHANGE_CHANGE_REFUSED,
  SECRET_FORM_CHANGE_REFUSED,
  secretFieldErrorMessage,
} from "../../../shared/secret-hosts.ts";
import type {
  OfficeSecretSummaryWire,
  SecretCreateReq,
  SecretRotateReq,
  SecretUpdateReq,
  SecretUsedBy,
  SecretWire,
} from "../../../shared/contract-shapes.ts";
import { callerIsIntegrationOwner, memberSubject } from "./member-subject.ts";
import {
  pushOpenCodeSettings,
  type PushOpenCodeSettings,
} from "./opencode-settings.ts";

export interface SecretsDeps {
  store: SecretStore;
  userIdForUsername: (username: string) => string | null;
  isOfficeOwnerUserId: (userId: string) => boolean;
  // The audit row of a Show: a GET, which the executor does not audit.
  // Targets are names only, never the value. It throws when the row is not
  // written, and the Show then fails.
  auditReveal: (
    ctx: Parameters<RouteHandler>[0],
    operation: "secrets.reveal" | "officeSecrets.reveal",
    targets: string[],
  ) => void;
  // After a change is stored: the secrets runtime pushes it to the proxy
  // and marks the agents that must restart. The store write is the commit
  // point, so a failure here is logged and the route still answers success;
  // the proxy child gets a full snapshot at its next start.
  onChanged?: () => Promise<void>;
  // After the runtime took the change, so the push reads the new secrets.
  pushOpenCodeSettings?: PushOpenCodeSettings;
  // A live app by name, for the apps field (task c7007f8b): its creation
  // time binds the grant, its owner limits member secrets. Null when no live
  // app has the name.
  appFor?: (
    name: string,
  ) => { name: string; createdAt: number; userId: string | null } | null;
  // What else uses each secret of the scope, by the secret's name (task
  // 07fddc2a). It throws when it cannot tell.
  usedBy?: (scope: SecretScope) => (name: string) => SecretUsedBy;
}

const CREATE_KEYS: string[] = [
  "name",
  "value",
  "hosts",
  "form",
  "exchange",
  "note",
  "apps",
] satisfies (keyof SecretCreateReq)[];
const ROTATE_KEYS: string[] = ["value"] satisfies (keyof SecretRotateReq)[];
const UPDATE_KEYS: string[] = [
  "hosts",
  "form",
  "exchange",
  "note",
  "apps",
] satisfies (keyof SecretUpdateReq)[];

// The body as an object with only the allowed keys, or null.
function bodyWith(
  body: unknown,
  allowed: string[],
): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (!keys.every((key) => allowed.includes(key))) return null;
  return body as Record<string, unknown>;
}

// A member's view of an office secret, by allowlist: a field added to
// SecretWire later does not reach members.
function officeSecretSummary(secret: SecretWire): OfficeSecretSummaryWire {
  return { name: secret.name, hosts: [...secret.hosts], note: secret.note };
}

// The rows with what uses each one, or as they are when that cannot be read:
// a part of it would say that nothing else uses a secret.
function withUsedBy(
  deps: SecretsDeps,
  scope: SecretScope,
  secrets: SecretWire[],
): SecretWire[] {
  if (!deps.usedBy) return secrets;
  try {
    const usedBy = deps.usedBy(scope);
    return secrets.map((s) => ({ ...s, usedBy: usedBy(s.name) }));
  } catch {
    console.error("[secrets] what uses the secrets could not be read");
    return secrets;
  }
}

const invalidRequest = () =>
  fail(400, "invalid_request", "the request body has the wrong shape");

// Who met a widening refusal: an agent (or an app), or a person without
// Show on the secret, which is an office owner on a member's secret.
type Refused = "agent" | "owner";

const appAddRefused = (by: Refused = "agent") =>
  fail(
    403,
    "secret_app_add_refused",
    by === "owner"
      ? "only the member can give their secret to an app; you can remove apps"
      : "only a member can give a secret to an app; an agent can remove apps",
  );

const isHuman = (ctx: Parameters<RouteHandler>[0]): boolean =>
  ctx.identity.scope === "user" || ctx.identity.scope === "api";

// Who may widen a saved secret (add hosts or apps, change the exchange): the
// callers with Show on its scope (secrets.reveal, officeSecrets.reveal). For
// a member secret that is the member, by cookie or by their own API token;
// for an office secret, an owner (the route admits only owners). An office
// owner on a member's secret gets the agent rules: else it could send the
// value to a host of its choice (task 5fb58a38).
const mayWiden = (
  ctx: Parameters<RouteHandler>[0],
  scope: SecretScope,
): boolean =>
  isHuman(ctx) &&
  (scope.kind === "office" || ctx.identity.userId === scope.userId);

// The apps field as grants: each name a live app, and for a member secret
// an app that member owns. The store checks the rest (count, names, clash,
// who may add) in its write.
function resolveApps(
  deps: SecretsDeps,
  scope: SecretScope,
  apps: unknown,
):
  | { ok: true; grants: AppGrant[] | null }
  | { ok: false; change: SecretChange } {
  if (apps === undefined) return { ok: true, grants: null };
  const invalid = {
    ok: false as const,
    change: {
      ok: false as const,
      kind: "invalid" as const,
      error: { field: "apps" as const, reason: "invalid" as const },
    },
  };
  if (!Array.isArray(apps) || !apps.every((a) => typeof a === "string"))
    return invalid;
  const grants: AppGrant[] = [];
  for (const name of apps) {
    const app = deps.appFor?.(name) ?? null;
    if (!app) return invalid;
    if (scope.kind === "user" && app.userId !== scope.userId) return invalid;
    grants.push({ name: app.name, createdAt: app.createdAt });
  }
  return { ok: true, grants };
}

function answer(
  change: SecretChange | SecretUpdateChange,
  status: "ok" | "created" = "ok",
  refused: Refused = "agent",
) {
  if (change.ok)
    return status === "created"
      ? created({ secret: change.secret })
      : ok({ secret: change.secret });
  switch (change.kind) {
    case "invalid": {
      const { field, reason, host } = change.error;
      const message = secretFieldErrorMessage(change.error);
      if (reason === "never_listed")
        return fail(422, "host_not_allowed", message, { field, host });
      return fail(400, "invalid_secret", message, { field, reason });
    }
    case "exists":
      return fail(409, "secret_exists", "a secret with this name exists");
    case "not_found":
      return fail(404, "not_found");
    case "host_added":
      return fail(
        403,
        "secret_host_add_refused",
        refused === "owner"
          ? "only the member can add a host to their saved secret; you can remove hosts"
          : "an agent cannot add a host to a saved secret; it can remove hosts",
      );
    case "app_added":
      return appAddRefused(refused);
    case "exchange_changed":
      return fail(
        403,
        SECRET_EXCHANGE_CHANGE_REFUSED,
        refused === "owner"
          ? "only the member can change their saved secret's token exchange"
          : "only a member can change a saved secret's token exchange",
      );
    case "form_changed":
      return fail(
        403,
        SECRET_FORM_CHANGE_REFUSED,
        refused === "owner"
          ? "only the member can change their saved secret's form"
          : "only a member can change a saved secret's form",
      );
  }
}

// Tells the runtime, and then the OpenCode servers, about a change that the
// store committed.
async function committed(
  deps: SecretsDeps,
  result: HandlerResult,
  scope: SecretScope,
): Promise<HandlerResult> {
  if (result.kind === "error") return result;
  if (deps.onChanged) {
    try {
      await deps.onChanged();
    } catch {
      console.error("[secrets] the proxy did not take a change");
    }
  }
  pushOpenCodeSettings(deps.pushOpenCodeSettings, scope);
  return result;
}

function guarded(handler: RouteHandler): RouteHandler {
  return async (ctx): Promise<HandlerResult> => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof MemberClosedError) throw err;
      if (err instanceof SecretStoreUnreadableError)
        return fail(500, "secrets_unreadable", err.message);
      console.error("[secrets] a secrets request failed");
      return fail(500, "secrets_failed");
    }
  };
}

function scopedHandlers(
  deps: SecretsDeps,
  scopeOf: (ctx: Parameters<RouteHandler>[0]) => SecretScope | null,
): Record<
  "list" | "create" | "rotate" | "update" | "reissue" | "remove" | "reveal",
  RouteHandler
> {
  return {
    list: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const secrets = deps.store.list(scope);
      // A member reads the office secrets as a summary only.
      if (
        scope.kind === "office" &&
        !callerIsIntegrationOwner(ctx, deps.isOfficeOwnerUserId)
      )
        return ok({ secrets: secrets.map(officeSecretSummary) });
      return ok({ secrets: withUsedBy(deps, scope, secrets) });
    },
    reveal: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const name = ctx.params.name ?? "";
      const value = deps.store.readSecretValues(scope, name)?.value;
      if (value === undefined) return fail(404, "not_found");
      // The row first: a read that cannot be recorded returns no value.
      try {
        if (scope.kind === "office")
          deps.auditReveal(ctx, "officeSecrets.reveal", ["office", name]);
        else
          deps.auditReveal(ctx, "secrets.reveal", [
            ctx.params.username ?? "",
            name,
          ]);
      } catch {
        console.error("[secrets] a Show could not be recorded");
        return fail(500, "audit_failed");
      }
      // Bytes rather than ok(), for the no-store header: no cache keeps it.
      return bytes(
        new TextEncoder().encode(JSON.stringify({ value })),
        "application/json; charset=utf-8",
        { "Cache-Control": "no-store" },
      );
    },
    create: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const body = bodyWith(ctx.body, CREATE_KEYS);
      if (!body) return invalidRequest();
      // Only a human gives a secret to an app: an agent can read the
      // environment of any app.
      if (Array.isArray(body.apps) && body.apps.length > 0 && !isHuman(ctx))
        return appAddRefused();
      const apps = resolveApps(deps, scope, body.apps);
      if (!apps.ok) return answer(apps.change);
      // A name that looks like a credential is most likely the value in the
      // wrong field. Refuse it, so it never becomes a listed name.
      if (typeof body.name === "string" && hasCredentialShape(body.name))
        return answer({
          ok: false,
          kind: "invalid",
          error: { field: "name", reason: "invalid" },
        });
      return committed(
        deps,
        answer(
          deps.store.create(scope, {
            ...body,
            ...(apps.grants ? { apps: apps.grants } : {}),
          }),
          "created",
        ),
        scope,
      );
    },
    rotate: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const body = bodyWith(ctx.body, ROTATE_KEYS);
      if (!body) return invalidRequest();
      return committed(
        deps,
        answer(deps.store.rotate(scope, ctx.params.name ?? "", body.value)),
        scope,
      );
    },
    update: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const body = bodyWith(ctx.body, UPDATE_KEYS);
      if (!body || Object.keys(body).length === 0) return invalidRequest();
      const apps = resolveApps(deps, scope, body.apps);
      if (!apps.ok) return answer(apps.change);
      return committed(
        deps,
        answer(
          deps.store.update(
            scope,
            ctx.params.name ?? "",
            { ...body, ...(apps.grants ? { apps: apps.grants } : {}) },
            {
              // Only a caller with Show widens; every other caller (an
              // agent, an app, an owner on a member's secret) only narrows.
              addHosts: mayWiden(ctx, scope),
              addApps: mayWiden(ctx, scope),
              changeExchange: mayWiden(ctx, scope),
              changeForm: mayWiden(ctx, scope),
            },
          ),
          "ok",
          isHuman(ctx) ? "owner" : "agent",
        ),
        scope,
      );
    },
    reissue: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      if (ctx.body !== undefined && bodyWith(ctx.body, []) === null)
        return invalidRequest();
      return committed(
        deps,
        answer(deps.store.reissue(scope, ctx.params.name ?? "")),
        scope,
      );
    },
    remove: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      return deps.store.remove(scope, ctx.params.name ?? "")
        ? committed(deps, noContent(), scope)
        : fail(404, "not_found");
    },
  };
}

export function secretsHandlers(
  deps: SecretsDeps,
): Record<string, RouteHandler> {
  const member = scopedHandlers(deps, memberSubject(deps.userIdForUsername));
  // The route has checked integrationOfficeOwner, or integrationOfficeReader
  // for the list.
  const office = scopedHandlers(deps, () => ({ kind: "office" }));
  const handlers: Record<string, RouteHandler> = {
    "secrets.list": member.list,
    "secrets.create": member.create,
    "secrets.rotate": member.rotate,
    "secrets.update": member.update,
    "secrets.reissue": member.reissue,
    "secrets.delete": member.remove,
    "secrets.reveal": member.reveal,
    "officeSecrets.list": office.list,
    "officeSecrets.create": office.create,
    "officeSecrets.rotate": office.rotate,
    "officeSecrets.update": office.update,
    "officeSecrets.reissue": office.reissue,
    "officeSecrets.delete": office.remove,
    "officeSecrets.reveal": office.reveal,
  };
  return Object.fromEntries(
    Object.entries(handlers).map(([opId, h]) => [opId, guarded(h)]),
  );
}
