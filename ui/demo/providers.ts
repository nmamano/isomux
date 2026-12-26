// The demo's engine sign-ins, the viewer's and a member's.
import type {
  ProviderAccountProvider,
  ProviderAccountScope,
  ProviderAccountWire,
  ProviderCloudWire,
  ClaudeCloudEntry,
  ProviderLoginWire,
} from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import { type DemoCall, NO_ROUTE, sessionContext, users } from "./state.ts";

// The demo's provider sign-ins in progress, by provider and scope. Like the
// server, each one rides on its account's wire and goes out in a push.
const demoProviderLogins = new Map<string, ProviderLoginWire>();
// The office sign-ins the visitor signed out. Both start signed in, with the
// account the demo's Usage card shows.
const demoOfficeSignedOut = new Set<ProviderAccountProvider>();
// A member's own sign-ins, by "<user id>:<provider>", as an owner changed
// them (task f183fac3): a sign-in in progress, or "signedOut".
const demoMemberSignIns = new Map<
  string,
  ProviderLoginWire | "signedIn" | "signedOut"
>();
// The members' own sign-ins at the start: Claude, but for these. One member
// each for Codex alone, both and neither; Lena's Claude may end soon.
const DEMO_MEMBER_SIGN_INS: Record<
  string,
  readonly ProviderAccountProvider[] | undefined
> = { Ines: ["codex"], Jonas: ["claude", "codex"], Kai: [] };
export const demoMemberSignedIn = (
  name: string,
): readonly ProviderAccountProvider[] =>
  DEMO_MEMBER_SIGN_INS[name] ?? ["claude"];
// The Claude and Codex API keys set on the cards (tasks 2abdc171, b34bf45c):
// only which "<provider>:<scope>" has one (scope "office", "personal", or a
// member's user id), never the key.
const demoApiKeys = new Set<string>();
// The Claude cloud routes set on the cards (task e1aabe70), by scope
// ("office", "personal", or a member's user id): what the wire says only.
const demoClouds = new Map<string, ProviderCloudWire>();

// The cloud a demo entry shows; null for an entry the demo refuses (the
// server's rule is claude-cloud-entries.ts; the demo checks the shape only).
function demoCloudWire(entry: unknown): ProviderCloudWire | null {
  const e = entry as Partial<ClaudeCloudEntry> | null;
  if (!e || typeof e.region !== "string" || !e.region) return null;
  if (e.cloud === "bedrock")
    return { name: "bedrock", region: e.region, from: "entry" };
  if (e.cloud === "vertex" && typeof e.projectId === "string" && e.projectId)
    return {
      name: "vertex",
      region: e.region,
      projectId: e.projectId,
      from: "entry",
    };
  return null;
}

// The server's rule for a key (provider-api-keys.ts): 1 to 512 characters,
// no whitespace or control character.
function demoApiKeyRefused(key: unknown): boolean {
  return (
    typeof key !== "string" ||
    key.length === 0 ||
    key.length > 512 ||
    // eslint-disable-next-line no-control-regex
    /[\s\u0000-\u001f\u007f-\u009f]/.test(key)
  );
}

export function demoProviderAccounts(): ProviderAccountWire[] {
  const pairs = [
    ["codex", "office"],
    ["codex", "personal"],
    ["claude", "office"],
    ["claude", "personal"],
  ] as const satisfies ReadonlyArray<
    readonly [ProviderAccountProvider, ProviderAccountScope]
  >;
  return pairs.map(([provider, scope]) => {
    const login = demoProviderLogins.get(`${provider}:${scope}`);
    return {
      provider,
      scope,
      ...demoOfficeStatus(provider, scope),
      ...(demoOwnRoute(provider, "personal") === (scope === "personal")
        ? { effective: true }
        : {}),
      loginStatus: login ? "waiting_external" : "idle",
      ...(login ? { login } : {}),
      // The personal Claude home is never shared; the others are.
      ...(provider === "claude" && scope === "personal"
        ? {}
        : { shared: scope === "office" }),
      ...(demoApiKeys.has(`${provider}:${scope}`) ? { apiKey: true } : {}),
      ...(provider === "claude" && demoClouds.has(scope)
        ? { cloud: demoClouds.get(scope) }
        : {}),
      canBrowserLogin: true,
    };
  });
}

// Only the office's sign-ins are signed in.
function demoOfficeStatus(
  provider: ProviderAccountProvider,
  scope: ProviderAccountScope,
): Pick<ProviderAccountWire, "accountStatus" | "accountLabel"> {
  return scope === "office" && !demoOfficeSignedOut.has(provider)
    ? { accountStatus: "connected", accountLabel: "office@example.com" }
    : { accountStatus: "not_connected" };
}

// Whether a member's agents leave the office sign-in for a key or a cloud of
// their own. `member`: "personal" for the visitor, else the member's user id.
function demoOwnRoute(
  provider: ProviderAccountProvider,
  member: string,
): boolean {
  return (
    demoApiKeys.has(`${provider}:${member}`) ||
    (provider === "claude" && demoClouds.has(member))
  );
}

function pushDemoProviderAccounts(): { accounts: ProviderAccountWire[] } {
  const accounts = demoProviderAccounts();
  shimEmit({ type: "provider_accounts_updated", accounts });
  return { accounts };
}

export function providerRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    case "GET /api/me/provider-accounts":
      return { accounts: demoProviderAccounts() };
    case "POST /api/me/provider-accounts/codex/login":
    case "POST /api/me/provider-accounts/claude/login": {
      const selectedProvider = route.includes("/claude/") ? "claude" : "codex";
      const selectedScope =
        (body as { scope?: "office" | "personal" } | undefined)?.scope ??
        "office";
      const authUrl =
        selectedProvider === "claude"
          ? "https://claude.com/"
          : "https://auth.openai.com/";
      const userCode = selectedProvider === "codex" ? "ABCD-EFGH" : undefined;
      demoProviderLogins.set(`${selectedProvider}:${selectedScope}`, {
        phase: "waiting",
        authUrl,
        ...(userCode ? { userCode } : {}),
      });
      const { accounts } = pushDemoProviderAccounts();
      return {
        account: accounts.find(
          (account) =>
            account.provider === selectedProvider &&
            account.scope === selectedScope,
        ),
        authUrl,
        userCode,
      };
    }
    case "POST /api/me/provider-accounts/codex/cancel":
    case "POST /api/me/provider-accounts/claude/cancel": {
      const selectedProvider = route.includes("/claude/") ? "claude" : "codex";
      const selectedScope =
        (body as { scope?: "office" | "personal" } | undefined)?.scope ??
        "office";
      demoProviderLogins.delete(`${selectedProvider}:${selectedScope}`);
      pushDemoProviderAccounts();
      return { canceled: true };
    }
    case "POST /api/me/provider-accounts/codex/disconnect":
    case "POST /api/me/provider-accounts/claude/disconnect":
      if ((body as { scope?: unknown } | undefined)?.scope === "office")
        demoOfficeSignedOut.add(route.includes("/codex/") ? "codex" : "claude");
      return pushDemoProviderAccounts();
    // The demo has no Claude to verify the code: the sign-in waits on.
    case "POST /api/me/provider-accounts/claude/callback": {
      const selectedScope =
        (body as { scope?: "office" | "personal" } | undefined)?.scope ??
        "office";
      if (demoProviderLogins.has(`claude:${selectedScope}`))
        demoProviderLogins.set(`claude:${selectedScope}`, {
          phase: "verifying",
        });
      pushDemoProviderAccounts();
      return { submitted: true };
    }
    case "POST /api/me/provider-accounts/refresh":
      return pushDemoProviderAccounts();
    case "POST /api/me/provider-accounts/claude/api-key":
    case "POST /api/me/provider-accounts/claude/api-key/remove":
    case "POST /api/me/provider-accounts/codex/api-key":
    case "POST /api/me/provider-accounts/codex/api-key/remove": {
      const b = (body ?? {}) as { scope?: unknown; key?: unknown };
      if (b.scope !== "office" && b.scope !== "personal")
        throw new ApiError(422, "invalid_scope", "Invalid scope");
      if (b.scope === "office" && sessionContext?.role !== "owner")
        throw new ApiError(403, "forbidden", "Forbidden");
      const provider = route.includes("/codex/") ? "codex" : "claude";
      if (route.endsWith("/remove"))
        demoApiKeys.delete(`${provider}:${b.scope}`);
      else {
        if (demoApiKeyRefused(b.key))
          throw new ApiError(422, "invalid_api_key", "Invalid API key");
        demoApiKeys.add(`${provider}:${b.scope}`);
      }
      return pushDemoProviderAccounts();
    }
    case "POST /api/me/provider-accounts/claude/cloud":
    case "POST /api/me/provider-accounts/claude/cloud/remove": {
      const b = (body ?? {}) as { scope?: unknown; entry?: unknown };
      if (b.scope !== "office" && b.scope !== "personal")
        throw new ApiError(422, "invalid_scope", "Invalid scope");
      if (b.scope === "office" && sessionContext?.role !== "owner")
        throw new ApiError(403, "forbidden", "Forbidden");
      if (route.endsWith("/remove")) demoClouds.delete(b.scope);
      else {
        const cloud = demoCloudWire(b.entry);
        if (!cloud)
          throw new ApiError(422, "invalid_cloud_entry", "Invalid entry");
        demoClouds.set(b.scope, cloud);
      }
      return pushDemoProviderAccounts();
    }
  }
  // Param routes (matched by shape, since the id/agentType segment varies).
  // backends.listModels - the demo has no backend process to probe; an empty
  // list makes the model dialog fall back to its hardcoded CODEX_MODELS list.
  if (method === "POST" && /^\/api\/backends\/[^/]+\/models$/.test(pathname)) {
    return { models: [] };
  }
  // memberProviderAccounts.* - an owner signs a member in to or out of their
  // own Claude and Codex (task f183fac3). They start signed in as
  // memberConnections.list says; a sign-out or a sign-in here changes only
  // the demo's memory.
  const memberSignInMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/provider-accounts(?:\/refresh|\/(claude|codex)\/(login|callback|cancel|disconnect|api-key\/remove|api-key|cloud\/remove|cloud))?$/,
  );
  if (memberSignInMatch) {
    if (sessionContext?.role !== "owner")
      throw new ApiError(403, "forbidden", "Forbidden");
    const uname = decodeURIComponent(memberSignInMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing)
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    const selected = memberSignInMatch[2] as "claude" | "codex" | undefined;
    const action = memberSignInMatch[3];
    const key = (provider: string) => `${existing.id}:${provider}`;
    if (selected && action === "login") {
      demoMemberSignIns.set(key(selected), {
        phase: "waiting",
        authUrl:
          selected === "claude"
            ? "https://claude.com/"
            : "https://auth.openai.com/",
        ...(selected === "codex" ? { userCode: "ABCD-EFGH" } : {}),
      });
    } else if (selected && action === "cancel")
      demoMemberSignIns.delete(key(selected));
    else if (selected && action === "disconnect")
      demoMemberSignIns.set(key(selected), "signedOut");
    // A code finishes the sign-in: the member's Claude reads as signed in.
    else if (selected && action === "callback")
      demoMemberSignIns.set(key(selected), "signedIn");
    else if (action === "api-key" || action === "api-key/remove") {
      if (!selected) throw new ApiError(404, "provider_not_found", "Not found");
      if (action === "api-key/remove")
        demoApiKeys.delete(`${selected}:${existing.id}`);
      else {
        if (demoApiKeyRefused((body as { key?: unknown } | undefined)?.key))
          throw new ApiError(422, "invalid_api_key", "Invalid API key");
        demoApiKeys.add(`${selected}:${existing.id}`);
      }
    } else if (action === "cloud" || action === "cloud/remove") {
      if (selected !== "claude")
        throw new ApiError(404, "provider_not_found", "Not found");
      if (action === "cloud/remove") demoClouds.delete(existing.id);
      else {
        const cloud = demoCloudWire(
          (body as { entry?: unknown } | undefined)?.entry,
        );
        if (!cloud)
          throw new ApiError(422, "invalid_cloud_entry", "Invalid entry");
        demoClouds.set(existing.id, cloud);
      }
    }
    const own: ProviderAccountWire[] = (["claude", "codex"] as const).map(
      (provider) => {
        const state =
          demoMemberSignIns.get(key(provider)) ??
          (demoMemberSignedIn(existing.name).includes(provider)
            ? "signedIn"
            : "signedOut");
        const base = {
          provider,
          scope: "personal" as const,
          canBrowserLogin: true,
          ...(demoApiKeys.has(`${provider}:${existing.id}`)
            ? { apiKey: true }
            : {}),
          ...(provider === "claude" && demoClouds.has(existing.id)
            ? { cloud: demoClouds.get(existing.id) }
            : {}),
        };
        if (typeof state !== "string")
          return {
            ...base,
            accountStatus: "not_connected",
            loginStatus: "waiting_external",
            login: state,
          };
        return state === "signedIn"
          ? {
              ...base,
              accountStatus: "connected",
              loginStatus: "idle",
              accountLabel: `${existing.name.toLowerCase()}@example.com`,
              ...(existing.name === "Lena" && provider === "claude"
                ? {
                    signInEnd: {
                      state: "may_end" as const,
                      at: Date.now() + 3 * 24 * 60 * 60_000,
                    },
                  }
                : {}),
            }
          : { ...base, accountStatus: "not_connected", loginStatus: "idle" };
      },
    );
    // The office wires too, with `effective` as this member's agents run.
    const accounts = own.flatMap((wire): ProviderAccountWire[] => {
      const usesOwn =
        wire.accountStatus === "connected" ||
        demoOwnRoute(wire.provider, existing.id);
      return [
        { ...wire, ...(usesOwn ? { effective: true } : {}) },
        {
          provider: wire.provider,
          scope: "office",
          ...demoOfficeStatus(wire.provider, "office"),
          loginStatus: "idle",
          canBrowserLogin: true,
          ...(usesOwn ? {} : { effective: true }),
        },
      ];
    });
    if (action === "login") {
      const account = own.find((entry) => entry.provider === selected);
      const login = account?.login;
      return {
        account,
        ...(login?.phase === "waiting"
          ? { authUrl: login.authUrl, userCode: login.userCode }
          : {}),
      };
    }
    if (action === "callback") return { submitted: true };
    if (action === "cancel") return { canceled: true };
    return { accounts };
  }
  return NO_ROUTE;
}
