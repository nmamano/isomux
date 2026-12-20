import {
  decisionRefusal,
  fail,
  type HandlerErrorStatus,
  memberIdOf,
  ok,
  type RouteHandler,
} from "../executor.ts";
import type { GuardDeps } from "../../identity/guards.ts";
import { memberSubject } from "./member-subject.ts";
import type {
  ClaudeCloudEntry,
  ProviderAccountProvider,
  ProviderAccountScope,
  ProviderAccountWire,
} from "../../../shared/types.ts";
import { accountScopeAllowed } from "../../policy/calls.ts";
import { claudeCloudEntryProblem } from "../../claude-cloud-entries.ts";
import {
  providerApiKeyProblem,
  type ProviderApiKeyProvider,
} from "../../provider-api-keys.ts";

// Never the entry's credential, nor a parser's message.
const INVALID_CLOUD_ENTRY =
  "The Bedrock or Vertex AI settings are not valid. Check the region, the project ID and the key.";

// Never the key itself.
const INVALID_API_KEY =
  "An API key is 1 to 512 characters, with no spaces or control characters.";

type Result =
  | { ok: true; value: unknown }
  | {
      ok: false;
      status: HandlerErrorStatus;
      code: string;
      message?: string;
      detail?: Record<string, unknown>;
    };

export interface ProviderAccountsDeps {
  list(userId: string): Promise<ProviderAccountWire[]>;
  refresh(userId: string): Promise<ProviderAccountWire[]>;
  start(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    method: "browser" | "device",
  ): Promise<Result>;
  callback(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    code: string,
  ): Promise<Result>;
  cancel(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    allowForeign: boolean,
  ): Promise<boolean>;
  disconnect(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
  ): Promise<Result>;
  // The Claude or Codex API key of a scope (tasks 2abdc171, b34bf45c). The
  // handler checks the provider, the scope rule and the key's shape first.
  setApiKey(
    userId: string,
    provider: ProviderApiKeyProvider,
    scope: ProviderAccountScope,
    key: string,
  ): Promise<Result>;
  removeApiKey(
    userId: string,
    provider: ProviderApiKeyProvider,
    scope: ProviderAccountScope,
  ): Promise<Result>;
  // The Claude cloud route of a scope (task e1aabe70). The handler checks
  // the provider, the scope rule and the entry's shape first.
  setCloud(
    userId: string,
    scope: ProviderAccountScope,
    entry: ClaudeCloudEntry,
  ): Promise<Result>;
  removeCloud(userId: string, scope: ProviderAccountScope): Promise<Result>;
}

function provider(value: string): ProviderAccountProvider | null {
  return value === "codex" || value === "claude" ? value : null;
}

function scope(value: unknown): ProviderAccountScope | null {
  return value === "office" || value === "personal" ? value : null;
}

// A member route acts on the member's personal sign-in only: the body may
// leave the scope out or name "personal", never the office.
function personalOnly(body: unknown): boolean {
  const value = (body as { scope?: unknown } | undefined)?.scope;
  return value === undefined || value === "personal";
}

function method(value: unknown): "browser" | "device" | null {
  return value === undefined || value === "browser"
    ? "browser"
    : value === "device"
      ? "device"
      : null;
}

function answer(result: Result) {
  return result.ok
    ? ok(result.value)
    : fail(result.status, result.code, result.message, result.detail);
}

export function providerAccountsHandlers(
  deps: ProviderAccountsDeps,
): Record<string, RouteHandler> {
  return {
    "providerAccounts.list": async (ctx) => {
      const id = memberIdOf(ctx);
      return ok({ accounts: await deps.list(id) });
    },
    "providerAccounts.start": async (ctx) => {
      const id = memberIdOf(ctx);
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      const body = (ctx.body ?? {}) as { method?: unknown; scope?: unknown };
      const selectedScope = scope(body.scope);
      if (!selectedScope) return fail(422, "invalid_scope");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      if (
        body.method !== undefined &&
        body.method !== "browser" &&
        body.method !== "device"
      )
        return fail(422, "invalid_method", "method must be browser or device");
      const result = await deps.start(
        id,
        selectedProvider,
        selectedScope,
        body.method === "device" ? "device" : "browser",
      );
      return result.ok
        ? ok(result.value)
        : fail(result.status, result.code, result.message, result.detail);
    },
    "providerAccounts.callback": async (ctx) => {
      const id = memberIdOf(ctx);
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      const body = (ctx.body ?? {}) as { scope?: unknown; code?: unknown };
      const selectedScope = scope(body.scope);
      if (!selectedScope || typeof body.code !== "string" || !body.code.trim())
        return fail(422, "invalid_callback");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      const result = await deps.callback(
        id,
        selectedProvider,
        selectedScope,
        body.code,
      );
      return result.ok
        ? ok(result.value)
        : fail(result.status, result.code, result.message);
    },
    "providerAccounts.refresh": async (ctx) => {
      const id = memberIdOf(ctx);
      return ok({ accounts: await deps.refresh(id) });
    },
    "providerAccounts.cancel": async (ctx) => {
      const id = memberIdOf(ctx);
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      const selectedScope = scope(
        (ctx.body as { scope?: unknown } | undefined)?.scope,
      );
      if (!selectedScope) return fail(422, "invalid_scope");
      return (await deps.cancel(
        id,
        selectedProvider,
        selectedScope,
        ctx.identity.role === "owner",
      ))
        ? ok({ canceled: true })
        : fail(409, "no_login_in_progress");
    },
    "providerAccounts.disconnect": async (ctx) => {
      const id = memberIdOf(ctx);
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      const selectedScope = scope(
        (ctx.body as { scope?: unknown } | undefined)?.scope,
      );
      if (!selectedScope) return fail(422, "invalid_scope");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      const result = await deps.disconnect(id, selectedProvider, selectedScope);
      return result.ok
        ? ok(result.value)
        : fail(result.status, result.code, result.message);
    },
    "providerAccounts.setApiKey": async (ctx) => {
      const id = memberIdOf(ctx);
      const keyProvider = provider(ctx.params.provider);
      if (!keyProvider) return fail(404, "provider_not_found");
      const body = (ctx.body ?? {}) as { scope?: unknown; key?: unknown };
      const selectedScope = scope(body.scope);
      if (!selectedScope) return fail(422, "invalid_scope");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      if (providerApiKeyProblem(body.key) !== null)
        return fail(422, "invalid_api_key", INVALID_API_KEY);
      return answer(
        await deps.setApiKey(
          id,
          keyProvider,
          selectedScope,
          body.key as string,
        ),
      );
    },
    "providerAccounts.removeApiKey": async (ctx) => {
      const id = memberIdOf(ctx);
      const keyProvider = provider(ctx.params.provider);
      if (!keyProvider) return fail(404, "provider_not_found");
      const selectedScope = scope(
        (ctx.body as { scope?: unknown } | undefined)?.scope,
      );
      if (!selectedScope) return fail(422, "invalid_scope");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      return answer(await deps.removeApiKey(id, keyProvider, selectedScope));
    },
    "providerAccounts.setCloud": async (ctx) => {
      const id = memberIdOf(ctx);
      // Only Claude has a cloud route.
      if (ctx.params.provider !== "claude")
        return fail(404, "provider_not_found");
      const body = (ctx.body ?? {}) as { scope?: unknown; entry?: unknown };
      const selectedScope = scope(body.scope);
      if (!selectedScope) return fail(422, "invalid_scope");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      if (claudeCloudEntryProblem(body.entry) !== null)
        return fail(422, "invalid_cloud_entry", INVALID_CLOUD_ENTRY);
      return answer(
        await deps.setCloud(id, selectedScope, body.entry as ClaudeCloudEntry),
      );
    },
    "providerAccounts.removeCloud": async (ctx) => {
      const id = memberIdOf(ctx);
      if (ctx.params.provider !== "claude")
        return fail(404, "provider_not_found");
      const selectedScope = scope(
        (ctx.body as { scope?: unknown } | undefined)?.scope,
      );
      if (!selectedScope) return fail(422, "invalid_scope");
      const refused = decisionRefusal(
        accountScopeAllowed(ctx.identity, selectedScope),
        "forbidden",
      );
      if (refused) return refused;
      return answer(await deps.removeCloud(id, selectedScope));
    },
  };
}

// A member's own sign-ins, for an office owner who sets them up (task
// f183fac3). The guard admits an owner's browser session only. Every call
// takes the MEMBER's user id, so the sign-in runs in the member's personal
// home with the member's environment, exactly as if the member started it:
// the member's own card shows it too and can finish or cancel it. The scope
// is always personal.
export function memberProviderAccountsHandlers(
  deps: ProviderAccountsDeps & {
    userIdForUsername: GuardDeps["userIdForUsername"];
  },
): Record<string, RouteHandler> {
  // The member a route acts on; its audit row names the member and the
  // provider, for the member's "changed for you" list.
  const subject = memberSubject(deps.userIdForUsername);
  return {
    "memberProviderAccounts.list": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      return ok({ accounts: await deps.list(member.userId) });
    },
    "memberProviderAccounts.refresh": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      return ok({ accounts: await deps.refresh(member.userId) });
    },
    "memberProviderAccounts.start": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      const selectedMethod = method(
        (ctx.body as { method?: unknown } | undefined)?.method,
      );
      if (!selectedMethod)
        return fail(422, "invalid_method", "method must be browser or device");
      return answer(
        await deps.start(
          member.userId,
          selectedProvider,
          "personal",
          selectedMethod,
        ),
      );
    },
    "memberProviderAccounts.callback": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      const code = (ctx.body as { code?: unknown } | undefined)?.code;
      if (!personalOnly(ctx.body) || typeof code !== "string" || !code.trim())
        return fail(422, "invalid_callback");
      return answer(
        await deps.callback(member.userId, selectedProvider, "personal", code),
      );
    },
    // allowForeign stays false: the member's id matches a sign-in the member
    // started, and an office sign-in is out of reach here.
    "memberProviderAccounts.cancel": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      return (await deps.cancel(
        member.userId,
        selectedProvider,
        "personal",
        false,
      ))
        ? ok({ canceled: true })
        : fail(409, "no_login_in_progress");
    },
    "memberProviderAccounts.disconnect": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const selectedProvider = provider(ctx.params.provider);
      if (!selectedProvider) return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      return answer(
        await deps.disconnect(member.userId, selectedProvider, "personal"),
      );
    },
    "memberProviderAccounts.setApiKey": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const keyProvider = provider(ctx.params.provider);
      if (!keyProvider) return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      const key = (ctx.body as { key?: unknown } | undefined)?.key;
      if (providerApiKeyProblem(key) !== null)
        return fail(422, "invalid_api_key", INVALID_API_KEY);
      return answer(
        await deps.setApiKey(
          member.userId,
          keyProvider,
          "personal",
          key as string,
        ),
      );
    },
    "memberProviderAccounts.removeApiKey": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const keyProvider = provider(ctx.params.provider);
      if (!keyProvider) return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      return answer(
        await deps.removeApiKey(member.userId, keyProvider, "personal"),
      );
    },
    "memberProviderAccounts.setCloud": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      if (ctx.params.provider !== "claude")
        return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      const entry = (ctx.body as { entry?: unknown } | undefined)?.entry;
      if (claudeCloudEntryProblem(entry) !== null)
        return fail(422, "invalid_cloud_entry", INVALID_CLOUD_ENTRY);
      return answer(
        await deps.setCloud(
          member.userId,
          "personal",
          entry as ClaudeCloudEntry,
        ),
      );
    },
    "memberProviderAccounts.removeCloud": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      if (ctx.params.provider !== "claude")
        return fail(404, "provider_not_found");
      if (!personalOnly(ctx.body)) return fail(422, "invalid_scope");
      return answer(await deps.removeCloud(member.userId, "personal"));
    },
  };
}
