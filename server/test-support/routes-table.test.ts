// Phase 2.3 - Route table contract tests (TDD red→green for NEW code).
//
// Structural invariants over the typed route table (the skeleton that REPLACES
// the dispatchCommand switch in Phase 3): unique opIds + method/path, every
// `emits` resolves to a registry event, every capability route has a valid
// capability + guard id, and a `public` route carries neither.
//
// T0: the table is data exercised directly, with no LLM. One test boots the
// harness server: the dispatcher answers a row only when it has a registered
// handler, so a dropped handler is a silent 404 that no table walk can see.

import { describe, it, expect, spyOn } from "bun:test";
import { startTestServer } from "./harness.ts";
import {
  API_ROUTES,
  PUBLIC_ROUTES,
  ALL_ROUTES,
  type RouteAuth,
  type RoutePrecondition,
} from "../routes/table.ts";
import { isEventId, type EventId } from "../events/registry.ts";
import { passesRouteStageOne } from "../identity/dispatch.ts";
import { GUARD_FACTS } from "../policy/route-guard.ts";
import { runAuthorize } from "../routes/executor.ts";
import { type Capability, type Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import { AGENT_WRITE_FIT_TABLE } from "../identity/agent-fit.ts";
import { decide } from "../policy/core.ts";
import { routeRequest } from "../policy/facts.ts";
import {
  API_TOKEN_AREAS,
  API_TOKEN_PRESETS,
} from "../../shared/api-token-limits.ts";
import { belowStandard } from "../../shared/agent-access.ts";
import { MEMBER_CEILING_STOPS } from "../../shared/pack-fit.ts";
import { providerAccountsHandlers } from "../routes/handlers/provider-accounts.ts";
import {
  appIdentityFromToken,
  type AppOwnerAgentResolver,
  type AppTokenStore,
} from "../app-tokens.ts";
import {
  AGENT_ROUTE_REFERENCE_EXEMPTIONS,
  AGENT_ROUTE_REFERENCE_TOPICS,
  agentReferenceContent,
} from "../agent-reference.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";

const ALL_CAPS = new Set<Capability>([
  ...userCapabilities(),
  ...agentCapabilities(false),
  ...agentCapabilities(true),
  ...runCapabilities(),
  // app:message, app:ask and pager:raise today; listed so a capability added to the APP
  // set has to be a real Capability, and so this union does not quietly go
  // stale.
  ...appCapabilities(null),
  ...apiCapabilities(),
]);

function capsOf(auth: RouteAuth): readonly Capability[] {
  if (auth.kind !== "capability") return [];
  return typeof auth.requiredCapability === "string"
    ? [auth.requiredCapability]
    : auth.requiredCapability;
}

describe("route table: identity invariants", () => {
  it("opIds are unique across the whole table", () => {
    const ids = ALL_ROUTES.map((r) => r.opId);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("(method, path) pairs are unique across the whole table", () => {
    const keys = ALL_ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("provider account routes", () => {
  it("rejects an agent token before it can read a sign-in secret", () => {
    const route = API_ROUTES.find((r) => r.opId === "providerAccounts.start")!;
    const identity: Identity = {
      scope: "agent",
      role: "member",
      userId: "u1",
      agentId: "a1",
      capabilities: agentCapabilities(false),
    };
    const result = runAuthorize(
      route.auth,
      identity,
      { provider: "codex" },
      undefined,
      {
        hasRoomAccess: () => true,
        roomIdForAgent: () => null,
        userIdForUsername: () => null,
        cronjobCreatorUserId: () => null,
        cronjobCreatorAgentId: () => null,
        agentSpawnerAgentId: () => null,
        appOwnerUserId: () => null,
        webhookOwnerUserId: () => null,
        webhookCreatorAgentId: () => null,
        isOfficeOwnerUserId: () => false,
        agentManagerUserId: () => null,
        killedAgentManagerUserId: () => null,
        killedAgentLastRoomId: () => null,
        roomExists: () => false,
        cronRunVisibleTo: () => false,
        apiTokenHeardFrom: () => false,
      },
    );
    expect(result).toEqual({ ok: false, status: 403, code: "forbidden" });
  });

  it("carries the explicit provider and scope into every login act", async () => {
    const calls: string[] = [];
    const handlers = providerAccountsHandlers({
      list: async () => [],
      refresh: async () => [],
      start: async (_userId, provider, scope, method) => {
        calls.push(`start:${provider}:${scope}:${method}`);
        return { ok: true, value: { account: {} } };
      },
      callback: async (_userId, provider, scope, code) => {
        calls.push(`callback:${provider}:${scope}:${code}`);
        return { ok: true, value: { submitted: true } };
      },
      cancel: async (_userId, provider, scope, allowForeign) => {
        calls.push(`cancel:${provider}:${scope}:${allowForeign}`);
        return true;
      },
      disconnect: async () => ({ ok: true, value: { accounts: [] } }),
      setApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      removeApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      setCloud: async () => ({ ok: true, value: { accounts: [] } }),
      removeCloud: async () => ({ ok: true, value: { accounts: [] } }),
    });
    const context = (body: unknown) =>
      ({
        identity: {
          scope: "user",
          role: "member",
          userId: "u1",
          capabilities: userCapabilities(),
        },
        memberId: "u1",
        params: { provider: "claude" },
        body,
      }) as never;
    await handlers["providerAccounts.start"](
      context({ scope: "personal", method: "browser" }),
    );
    await handlers["providerAccounts.callback"](
      context({ scope: "personal", code: "code#state" }),
    );
    await handlers["providerAccounts.cancel"](context({ scope: "personal" }));
    expect(calls).toEqual([
      "start:claude:personal:browser",
      "callback:claude:personal:code#state",
      "cancel:claude:personal:false",
    ]);
  });

  it("passes owner authority to cancel without granting it to a member", async () => {
    const allowForeign: boolean[] = [];
    const handlers = providerAccountsHandlers({
      list: async () => [],
      refresh: async () => [],
      start: async () => ({ ok: true, value: {} }),
      callback: async () => ({ ok: true, value: {} }),
      cancel: async (_userId, _provider, _scope, allowed) => {
        allowForeign.push(allowed);
        return true;
      },
      disconnect: async () => ({ ok: true, value: { accounts: [] } }),
      setApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      removeApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      setCloud: async () => ({ ok: true, value: { accounts: [] } }),
      removeCloud: async () => ({ ok: true, value: { accounts: [] } }),
    });
    const request = (role: "owner" | "member") =>
      handlers["providerAccounts.cancel"]({
        identity: {
          scope: "user",
          role,
          userId: "u1",
          capabilities: userCapabilities(),
        },
        memberId: "u1",
        params: { provider: "codex" },
        body: { scope: "office" },
      } as never);

    await request("member");
    await request("owner");
    expect(allowForeign).toEqual([false, true]);
  });

  it("lets only an owner sign the office account in or out", async () => {
    const calls: string[] = [];
    const handlers = providerAccountsHandlers({
      list: async () => [],
      refresh: async () => [],
      start: async (_userId, _provider, scope) => {
        calls.push(`start:${scope}`);
        return { ok: true, value: {} };
      },
      callback: async (_userId, _provider, scope) => {
        calls.push(`callback:${scope}`);
        return { ok: true, value: { submitted: true } };
      },
      cancel: async () => true,
      disconnect: async (_userId, _provider, scope) => {
        calls.push(`disconnect:${scope}`);
        return { ok: true, value: { accounts: [] } };
      },
      setApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      removeApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      setCloud: async () => ({ ok: true, value: { accounts: [] } }),
      removeCloud: async () => ({ ok: true, value: { accounts: [] } }),
    });
    const bodies = {
      "providerAccounts.start": { method: "browser" },
      "providerAccounts.callback": { code: "code#state" },
      "providerAccounts.disconnect": {},
    } as const;
    const request = (
      opId: keyof typeof bodies,
      role: "owner" | "member",
      scope: "office" | "personal",
    ) =>
      handlers[opId]({
        identity: {
          scope: "user",
          role,
          userId: "u1",
          capabilities: userCapabilities(),
        },
        memberId: "u1",
        params: { provider: "claude" },
        body: { ...bodies[opId], scope },
      } as never);

    for (const opId of Object.keys(bodies) as (keyof typeof bodies)[]) {
      calls.length = 0;
      expect(await request(opId, "member", "office")).toMatchObject({
        kind: "error",
        status: 403,
        code: "forbidden",
      });
      expect(calls).toEqual([]);
      expect(await request(opId, "owner", "office")).toMatchObject({
        kind: "json",
      });
      expect(await request(opId, "member", "personal")).toMatchObject({
        kind: "json",
      });
      const act = opId.split(".")[1];
      expect(calls).toEqual([`${act}:office`, `${act}:personal`]);
    }
  });

  it("keeps shared-login holder data structured in a 409", async () => {
    const handlers = providerAccountsHandlers({
      list: async () => [],
      refresh: async () => [],
      start: async () => ({
        ok: false,
        status: 409,
        code: "shared_login_in_progress",
        detail: { holderName: "Ana", startedAt: 1_700_000_000_000 },
      }),
      callback: async () => ({ ok: true, value: {} }),
      cancel: async () => true,
      disconnect: async () => ({ ok: true, value: { accounts: [] } }),
      setApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      removeApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      setCloud: async () => ({ ok: true, value: { accounts: [] } }),
      removeCloud: async () => ({ ok: true, value: { accounts: [] } }),
    });
    const result = await handlers["providerAccounts.start"]({
      identity: {
        scope: "user",
        role: "owner",
        userId: "u2",
        capabilities: userCapabilities(),
      },
      memberId: "u2",
      params: { provider: "claude" },
      body: { scope: "office" },
    } as never);

    expect(result).toMatchObject({
      kind: "error",
      status: 409,
      code: "shared_login_in_progress",
      message: undefined,
      detail: { holderName: "Ana", startedAt: 1_700_000_000_000 },
    });
  });

  it("rejects a login act without an explicit scope", async () => {
    let started = false;
    const handlers = providerAccountsHandlers({
      list: async () => [],
      refresh: async () => [],
      start: async () => {
        started = true;
        return { ok: true, value: {} };
      },
      callback: async () => ({ ok: true, value: {} }),
      cancel: async () => true,
      disconnect: async () => ({ ok: true, value: { accounts: [] } }),
      setApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      removeApiKey: async () => ({ ok: true, value: { accounts: [] } }),
      setCloud: async () => ({ ok: true, value: { accounts: [] } }),
      removeCloud: async () => ({ ok: true, value: { accounts: [] } }),
    });
    const result = await handlers["providerAccounts.start"]({
      identity: {
        scope: "user",
        role: "member",
        userId: "u1",
        capabilities: userCapabilities(),
      },
      memberId: "u1",
      params: { provider: "codex" },
      body: { method: "browser" },
    } as never);
    expect(result).toEqual({
      kind: "error",
      status: 422,
      code: "invalid_scope",
      message: undefined,
    });
    expect(started).toBe(false);
  });
});

describe("route table: plain-text form", () => {
  it("only the one-block-of-text routes take a text/plain body", () => {
    const optedIn = ALL_ROUTES.filter((r) => r.plainText).map((r) => [
      r.opId,
      Object.keys(r.plainText!.params),
    ]);
    expect(optedIn).toEqual([
      ["agents.sendMessage", ["steer", "deliverAt", "clientMessageId"]],
      [
        "agents.createAsk",
        [
          "member",
          "room",
          "page",
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
      [
        "agents.editAsk",
        [
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
      ["asks.reply", []],
      ["messaging.reply", ["channelId", "replyTo", "files"]],
      ["apiTokenInbox.send", []],
      [
        "asks.appCreate",
        [
          "member",
          "room",
          "page",
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
      [
        "asks.appEdit",
        [
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
    ]);
  });
});

describe("route table: emits resolve to the event registry", () => {
  it("every emitted id is a real registry event", () => {
    for (const r of ALL_ROUTES) {
      for (const id of r.emits) {
        expect(isEventId(id)).toBe(true);
      }
    }
  });
});

describe("route table: capability routes are well-formed", () => {
  it("every capability route has a valid capability (any-of allowed) + a guard", () => {
    for (const r of API_ROUTES) {
      if (r.auth.kind !== "capability") continue;
      const caps = capsOf(r.auth);
      expect(caps.length).toBeGreaterThan(0);
      for (const c of caps) expect(ALL_CAPS.has(c)).toBe(true);
      expect(Object.hasOwn(GUARD_FACTS, r.auth.guard)).toBe(true);
    }
  });
  it("authenticated routes carry a guard but no capability (e.g. sessions.logout)", () => {
    const authnRoutes = API_ROUTES.filter(
      (r) => r.auth.kind === "authenticated",
    );
    expect(authnRoutes.length).toBeGreaterThan(0);
    for (const r of authnRoutes) {
      // kind "authenticated" → no requiredCapability field, has a guard.
      expect("requiredCapability" in r.auth).toBe(false);
      if (r.auth.kind !== "authenticated") throw new Error(r.opId);
      expect(Object.hasOwn(GUARD_FACTS, r.auth.guard)).toBe(true);
    }
  });
});

describe("route table: public routes carry no guard", () => {
  it("every API route is authenticated/capability - none public", () => {
    for (const r of API_ROUTES) {
      expect(r.auth.kind).not.toBe("public");
    }
  });
  it("every public route carries NO capability and NO guard", () => {
    expect(PUBLIC_ROUTES.length).toBeGreaterThan(0);
    for (const r of PUBLIC_ROUTES) {
      expect(r.auth.kind).toBe("public");
      expect("requiredCapability" in r.auth).toBe(false);
      expect("guard" in r.auth).toBe(false);
    }
  });
});

describe("route table: managed env values are self-only", () => {
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: (name) => (name === "self" ? "u1" : "u2"),
    cronjobCreatorUserId: () => null,
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => null,
    webhookOwnerUserId: () => null,
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => false,
    agentManagerUserId: () => "u1",
    killedAgentManagerUserId: () => "u1",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  const identities: Record<string, Identity> = {
    user: {
      scope: "user",
      userId: "u1",
      role: "member",
      capabilities: userCapabilities(),
    },
    api: {
      scope: "api",
      userId: "u1",
      role: "member",
      apiTokenId: "p1",
      apiTokenName: "API",
      capabilities: apiCapabilities(),
    },
    agent: {
      scope: "agent",
      userId: "u1",
      role: "member",
      agentId: "a1",
      capabilities: agentCapabilities(false),
    },
    privilegedAgent: {
      scope: "agent",
      userId: "u1",
      role: "member",
      agentId: "a2",
      capabilities: agentCapabilities(true),
    },
  };

  // A privileged agent reaches its manager's items on the integration:manage
  // routes (Nil, 2026-10-14), never a value route; an ordinary agent reaches
  // none of them.
  const isIntegrationRoute = (opId: string) => {
    const auth = API_ROUTES.find((r) => r.opId === opId)!.auth;
    return (
      auth.kind === "capability" &&
      auth.requiredCapability === "integration:manage"
    );
  };
  it("admits the owning user and API identity, and a privileged agent on the integration routes only", () => {
    // The pager settings and the voice choice take the secrets gate (task
    // 7a3b4114): a privileged agent reaches them, the masked URL is all it
    // reads. Push devices stay self-only: they are the member's own devices.
    for (const opId of [
      "userEnv.get",
      "userEnv.replace",
      "secrets.list",
      "secrets.create",
      "secrets.rotate",
      "secrets.update",
      "secrets.delete",
      "secrets.reissue",
      "secrets.test",
      "secrets.reveal",
      "userEnv.set",
      "userEnv.remove",
      "mcpServers.list",
      "mcpServers.create",
      "mcpServers.update",
      "mcpServers.delete",
      "mcpServers.test",
      "mcpServers.signIn",
      "pagerSettings.get",
      "pagerSettings.update",
      "pagerSettings.test",
      "memberVoice.get",
      "memberVoice.update",
      "memberChat.update",
      "memberRecordingWords.get",
      "pushDevices.list",
      "pushDevices.add",
      "pushDevices.remove",
      "pushDevices.test",
    ]) {
      const route = API_ROUTES.find((candidate) => candidate.opId === opId)!;
      expect(
        runAuthorize(
          route.auth,
          identities.user,
          { username: "self" },
          undefined,
          deps,
        ).ok,
      ).toBe(true);
      expect(
        runAuthorize(
          route.auth,
          identities.api,
          { username: "self" },
          undefined,
          deps,
        ).ok,
      ).toBe(true);
      expect(
        runAuthorize(
          route.auth,
          identities.user,
          { username: "other" },
          undefined,
          deps,
        ).ok,
      ).toBe(false);
      expect(
        runAuthorize(
          route.auth,
          identities.api,
          { username: "other" },
          undefined,
          deps,
        ).ok,
      ).toBe(false);
      expect(
        runAuthorize(
          route.auth,
          identities.agent,
          { username: "self" },
          undefined,
          deps,
        ).ok,
      ).toBe(false);
      expect([
        opId,
        runAuthorize(
          route.auth,
          identities.privilegedAgent,
          { username: "self" },
          undefined,
          deps,
        ).ok,
      ]).toEqual([opId, isIntegrationRoute(opId)]);
      expect(
        runAuthorize(
          route.auth,
          identities.privilegedAgent,
          { username: "other" },
          undefined,
          deps,
        ).ok,
      ).toBe(false);
    }
  });

  // Nil, 2026-10-13: an office owner manages every member's integrations, by
  // cookie or by their own API token, but never reads a member's variable
  // values (Lead's option B) or secret values (ruling 1). The owner's
  // privileged agent has the same reach on the integration routes (Nil,
  // 2026-10-14); an ordinary agent of the owner has none.
  const OWNER_MANAGES = [
    "userEnv.set",
    "userEnv.remove",
    "secrets.list",
    "secrets.create",
    "secrets.rotate",
    "secrets.update",
    "secrets.delete",
    "secrets.reissue",
    "secrets.test",
    "mcpServers.list",
    "mcpServers.create",
    "mcpServers.update",
    "mcpServers.delete",
    "mcpServers.test",
    "mcpServers.signIn",
    // Nil, 2026-11-01 (task 7a3b4114): every Integrations setting.
    "pagerSettings.get",
    "pagerSettings.update",
    "pagerSettings.test",
    "memberVoice.get",
    "memberVoice.update",
    "memberRecordingWords.get",
    // A member's chat choice (task e7579473), behind the same gate.
    "memberChat.update",
  ];
  const SELF_ONLY = [
    "userEnv.get",
    "userEnv.replace",
    "secrets.reveal",
    "pushDevices.list",
    "pushDevices.add",
    "pushDevices.remove",
    "pushDevices.test",
  ];
  it("admits an office owner on another member's items, except their values", () => {
    const ownerDeps: GuardDeps = { ...deps, isOfficeOwnerUserId: () => true };
    const ownerCookie: Identity = { ...identities.user, role: "owner" };
    const ownerApi: Identity = { ...identities.api, role: "owner" };
    const allowed = (opId: string, who: Identity) =>
      runAuthorize(
        API_ROUTES.find((r) => r.opId === opId)!.auth,
        who,
        { username: "other" },
        undefined,
        ownerDeps,
      ).ok;
    for (const opId of OWNER_MANAGES) {
      expect([opId, allowed(opId, ownerCookie)]).toEqual([opId, true]);
      expect([opId, allowed(opId, ownerApi)]).toEqual([opId, true]);
    }
    for (const opId of SELF_ONLY) {
      expect([opId, allowed(opId, ownerCookie)]).toEqual([opId, false]);
      expect([opId, allowed(opId, ownerApi)]).toEqual([opId, false]);
    }
    for (const opId of [...OWNER_MANAGES, ...SELF_ONLY]) {
      expect([opId, allowed(opId, identities.agent)]).toEqual([opId, false]);
      expect([opId, allowed(opId, identities.privilegedAgent)]).toEqual([
        opId,
        isIntegrationRoute(opId),
      ]);
    }
    expect(isIntegrationRoute("mcpServers.signIn")).toBe(false);
  });

  // The integrations list carries sign-in accounts and variable names, so it
  // keeps providerAccounts.list's gate: a cookie user of either role, never an
  // agent or an API token, even one whose user is an office owner.
  it("opens connections.list to cookie users only", () => {
    const route = API_ROUTES.find((r) => r.opId === "connections.list")!;
    const ownerDeps: GuardDeps = { ...deps, isOfficeOwnerUserId: () => true };
    for (const who of [
      identities.user,
      { ...identities.user, role: "owner" } as Identity,
    ])
      expect(runAuthorize(route.auth, who, {}, undefined, deps).ok).toBe(true);
    for (const who of [
      identities.api,
      { ...identities.api, role: "owner" } as Identity,
      identities.agent,
      identities.privilegedAgent,
    ])
      expect(runAuthorize(route.auth, who, {}, undefined, ownerDeps).ok).toBe(
        false,
      );
  });

  // "Changed for you" (task 7a3b4114): the member's own list, read by their
  // cookie or their own API token; no agent, ordinary or privileged.
  it("opens integrationChanges.list to a human and their API token only", () => {
    const route = API_ROUTES.find((r) => r.opId === "integrationChanges.list")!;
    const ownerDeps: GuardDeps = { ...deps, isOfficeOwnerUserId: () => true };
    for (const who of [
      identities.user,
      { ...identities.user, role: "owner" } as Identity,
      identities.api,
    ])
      expect(runAuthorize(route.auth, who, {}, undefined, deps).ok).toBe(true);
    for (const who of [identities.agent, identities.privilegedAgent])
      expect(runAuthorize(route.auth, who, {}, undefined, ownerDeps).ok).toBe(
        false,
      );
  });

  // The agents' connections and their notes (integrations A4): agent tokens,
  // ordinary or privileged, and nobody else.
  it("opens agentConnections.list to agent tokens only", () => {
    const route = API_ROUTES.find((r) => r.opId === "agentConnections.list")!;
    for (const who of [identities.agent, identities.privilegedAgent])
      expect(runAuthorize(route.auth, who, {}, undefined, deps).ok).toBe(true);
    for (const who of [
      identities.user,
      { ...identities.user, role: "owner" } as Identity,
      identities.api,
    ])
      expect(runAuthorize(route.auth, who, {}, undefined, deps).ok).toBe(false);
  });

  // The name-only read is the ONE managed-env route whose subject is somebody
  // else, so it swaps selfUserOrApi for integrationOfficeOwner: office owners
  // only, by cookie, their own API token or their privileged agent. Walked
  // here at the guard level; the wire behaviour is in
  // routes-user-env-rest.test.ts.
  it("opens userEnv.names to office owners only, cookie, API token or privileged agent", () => {
    const route = API_ROUTES.find((r) => r.opId === "userEnv.names")!;
    const ownerDeps: GuardDeps = { ...deps, isOfficeOwnerUserId: () => true };
    const ownerCookie: Identity = { ...identities.user, role: "owner" };
    const ownerApi: Identity = { ...identities.api, role: "owner" };
    // An owner reads ANOTHER user's names - the whole point of the route.
    for (const who of [ownerCookie, ownerApi]) {
      expect(
        runAuthorize(
          route.auth,
          who,
          { username: "other" },
          undefined,
          ownerDeps,
        ).ok,
      ).toBe(true);
    }
    // A member is refused even for their OWN names: they read values through
    // userEnv.get, so nothing here is theirs to reach.
    for (const who of [
      identities.user,
      identities.api,
      identities.agent,
      identities.privilegedAgent,
    ]) {
      for (const username of ["self", "other"]) {
        expect(
          runAuthorize(route.auth, who, { username }, undefined, deps).ok,
        ).toBe(false);
      }
    }
    // An agent whose manager IS the office owner passes only when
    // privileged: stage 1 keeps the ordinary agent out.
    for (const [who, expected] of [
      [identities.agent, false],
      [identities.privilegedAgent, true],
    ] as const) {
      expect(
        runAuthorize(
          route.auth,
          who,
          { username: "other" },
          undefined,
          ownerDeps,
        ).ok,
      ).toBe(expected);
    }
  });
});

describe("route table: managed office env is owner-only", () => {
  const deps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => null,
    cronjobCreatorUserId: () => null,
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => null,
    webhookOwnerUserId: () => null,
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: (id: string) => id === "owner",
    agentManagerUserId: () => null,
    killedAgentManagerUserId: () => null,
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  } satisfies GuardDeps;
  const identity = (
    scope: Identity["scope"],
    userId: string | null,
    role: "owner" | "member",
    capabilities: readonly Capability[],
  ): Identity => ({
    scope,
    userId,
    role,
    capabilities,
    ...(scope === "agent" ? { agentId: "a1" } : {}),
    ...(scope === "app" ? { appName: "app" } : {}),
    ...(scope === "cron-run" ? { cronjobId: "j1", runId: "run1" } : {}),
  });

  it("allows owner users and owner API tokens, an owner's privileged agent on the integration routes, and refuses every other scope", () => {
    // Office secrets have the office variables' gate (ruling 10).
    for (const opId of [
      "officeEnv.get",
      "officeEnv.replace",
      "officeEnv.set",
      "officeEnv.remove",
      "officeSecrets.reveal",
      "officeSecrets.create",
      "officeSecrets.rotate",
      "officeSecrets.update",
      "officeSecrets.delete",
      "officeSecrets.reissue",
      "officeSecrets.test",
      "officeMcpServers.create",
      "officeMcpServers.update",
      "officeMcpServers.delete",
      "officeMcpServers.test",
      "officeMcpServers.signIn",
    ]) {
      const route = API_ROUTES.find((r) => r.opId === opId)!;
      const allowed = (candidate: Identity) =>
        runAuthorize(route.auth, candidate, {}, undefined, deps).ok;
      expect(
        allowed(identity("user", "owner", "owner", userCapabilities())),
      ).toBe(true);
      expect(
        allowed(identity("user", "member", "member", userCapabilities())),
      ).toBe(false);
      expect(
        allowed(identity("api", "owner", "owner", apiCapabilities())),
      ).toBe(true);
      expect(
        allowed(identity("api", "member", "member", apiCapabilities())),
      ).toBe(false);
      expect(
        allowed(identity("agent", "owner", "member", agentCapabilities(false))),
      ).toBe(false);
      const integration =
        route.auth.kind === "capability" &&
        route.auth.requiredCapability === "integration:manage";
      expect([
        opId,
        allowed(identity("agent", "owner", "member", agentCapabilities(true))),
      ]).toEqual([opId, integration]);
      expect(
        allowed(identity("agent", "member", "member", agentCapabilities(true))),
      ).toBe(false);
      expect(
        allowed(identity("app", "owner", "member", appCapabilities(null))),
      ).toBe(false);
      expect(
        allowed(identity("cron-run", "owner", "member", runCapabilities())),
      ).toBe(false);
    }
  });

  // Members read the office integrations as names, hosts and notes (Nil,
  // 2026-10-13); the handlers pick the shape. A privileged agent reads them
  // as its manager does (Nil, 2026-10-14). No ordinary agent, app or run.
  it("lets every human, their API token and privileged agent read the office lists", () => {
    for (const opId of [
      "officeEnv.names",
      "officeSecrets.list",
      "officeMcpServers.list",
    ]) {
      const route = API_ROUTES.find((r) => r.opId === opId)!;
      const allowed = (candidate: Identity) =>
        runAuthorize(route.auth, candidate, {}, undefined, deps).ok;
      for (const who of [
        identity("user", "owner", "owner", userCapabilities()),
        identity("user", "member", "member", userCapabilities()),
        identity("api", "owner", "owner", apiCapabilities()),
        identity("api", "member", "member", apiCapabilities()),
        identity("agent", "owner", "member", agentCapabilities(true)),
        identity("agent", "member", "member", agentCapabilities(true)),
      ])
        expect([opId, who.scope, who.role, allowed(who)]).toEqual([
          opId,
          who.scope,
          who.role,
          true,
        ]);
      for (const who of [
        identity("agent", "owner", "member", agentCapabilities(false)),
        identity("app", "owner", "member", appCapabilities(null)),
        identity("cron-run", "owner", "member", runCapabilities()),
      ])
        expect([opId, who.scope, allowed(who)]).toEqual([
          opId,
          who.scope,
          false,
        ]);
    }
  });
});

describe("route table: users.create admits an owner's proxies for a plain member only", () => {
  const deps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => null,
    cronjobCreatorUserId: () => null,
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => null,
    webhookOwnerUserId: () => null,
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: (id: string) => id === "owner",
    agentManagerUserId: () => null,
    killedAgentManagerUserId: () => null,
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  } satisfies GuardDeps;
  const identity = (
    scope: Identity["scope"],
    userId: string | null,
    role: "owner" | "member",
    capabilities: readonly Capability[],
  ): Identity => ({
    scope,
    userId,
    role,
    capabilities,
    ...(scope === "agent" ? { agentId: "a1" } : {}),
    ...(scope === "app" ? { appName: "app" } : {}),
    ...(scope === "cron-run" ? { cronjobId: "j1", runId: "run1" } : {}),
  });
  const route = API_ROUTES.find((r) => r.opId === "users.create")!;
  const allowed = (candidate: Identity, body: unknown) =>
    runAuthorize(route.auth, candidate, {}, body, deps).ok;
  const plain = { name: "Yu", role: "member" };
  const ownerUser = identity("user", "owner", "owner", userCapabilities());
  const ownerApi = identity("api", "owner", "owner", apiCapabilities());
  const ownerPrivileged = identity(
    "agent",
    "owner",
    "member",
    agentCapabilities(true),
  );

  it("a human owner keeps the full create: owner role and room grants", () => {
    expect(allowed(ownerUser, plain)).toBe(true);
    expect(allowed(ownerUser, { name: "Yu", role: "owner" })).toBe(true);
    expect(
      allowed(ownerUser, { name: "Yu", role: "member", allowedRooms: ["r1"] }),
    ).toBe(true);
  });

  it("an owner's privileged agent or API token creates a plain member", () => {
    for (const proxy of [ownerPrivileged, ownerApi]) {
      expect({ scope: proxy.scope, ok: allowed(proxy, plain) }).toEqual({
        scope: proxy.scope,
        ok: true,
      });
      expect({
        scope: proxy.scope,
        ok: allowed(proxy, { ...plain, allowedRooms: [] }),
      }).toEqual({ scope: proxy.scope, ok: true });
      expect({
        scope: proxy.scope,
        ok: allowed(proxy, { ...plain, allowedRooms: ["r1"] }),
      }).toEqual({ scope: proxy.scope, ok: true });
    }
  });

  it("a proxy cannot create an owner or send no role", () => {
    for (const proxy of [ownerPrivileged, ownerApi]) {
      for (const body of [
        { name: "Yu", role: "owner" },
        { name: "Yu" },
        undefined,
      ]) {
        expect({ scope: proxy.scope, body, ok: allowed(proxy, body) }).toEqual({
          scope: proxy.scope,
          body,
          ok: false,
        });
      }
    }
  });

  it("refuses a member's proxies, ordinary agents, members, apps and runs", () => {
    for (const who of [
      identity("user", "member", "member", userCapabilities()),
      identity("api", "member", "member", apiCapabilities()),
      identity("agent", "member", "member", agentCapabilities(true)),
      identity("agent", "owner", "member", agentCapabilities(false)),
      identity("app", "owner", "member", appCapabilities(null)),
      identity("cron-run", "owner", "member", runCapabilities()),
    ]) {
      expect({ who, ok: allowed(who, plain) }).toEqual({ who, ok: false });
    }
  });
});

describe("route table: agent reference coverage", () => {
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u1",
    cronjobCreatorUserId: () => "u1",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u1",
    webhookOwnerUserId: () => "u1",
    // The agent made the hook, so the maker-only rotate counts as reachable.
    webhookCreatorAgentId: () => "a1",
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u1",
    killedAgentManagerUserId: () => "u1",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  const identities: Identity[] = [
    {
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities: agentCapabilities(false),
    },
    {
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities: agentCapabilities(true),
    },
  ];
  const params = {
    id: "a1",
    roomId: "r1",
    username: "user",
    scheduledId: "scheduled",
    runId: "run",
    name: "app",
  };
  const body = {
    roomId: "r1",
    targetRoomId: "r1",
    username: "user",
    senderAgentId: "a1",
    scope: "agent",
    // users.create admits an owner's agent only for a member-role body.
    role: "member",
  };

  it("maps every agent-authorized route to one topic or an explicit exemption", () => {
    for (const route of API_ROUTES) {
      const reachable = identities.some(
        (identity) => runAuthorize(route.auth, identity, params, body, deps).ok,
      );
      if (!reachable) continue;
      expect(
        route.opId in AGENT_ROUTE_REFERENCE_TOPICS ||
          route.opId in AGENT_ROUTE_REFERENCE_EXEMPTIONS,
        `${route.method} ${route.path} (${route.opId}) lacks a reference or exemption`,
      ).toBe(true);
    }
  });

  // Tasks eb98cff1 and 841fee18: every route an ordinary agent may call is on
  // a reference page it can read, so it never reaches a route with no contract.
  it("puts every route an ordinary agent reaches on a page it reads", () => {
    // An agent's role is always "member" (Identity.role); its manager is an
    // office owner by the deps.
    const ordinaries: Identity[] = [identities[0]!];
    // The agent spawned the target, so the spawner-only kill counts.
    const ownChild: GuardDeps = { ...deps, agentSpawnerAgentId: () => "a1" };
    const reached = new Set<string>();
    const unreadable: string[] = [];
    for (const ordinary of ordinaries) {
      for (const route of API_ROUTES) {
        if (!runAuthorize(route.auth, ordinary, params, body, ownChild).ok) {
          continue;
        }
        reached.add(route.opId);
        if (route.opId in AGENT_ROUTE_REFERENCE_EXEMPTIONS) continue;
        const topic = (AGENT_ROUTE_REFERENCE_TOPICS as Record<string, string>)[
          route.opId
        ];
        const page = topic ? agentReferenceContent(ordinary, topic) : null;
        if (
          typeof page !== "string" ||
          !page.includes(`\`${route.method} ${route.path}\``)
        ) {
          unreadable.push(`${ordinary.role} ${route.opId} -> ${topic}`);
        }
      }
    }
    // The permissive deps reach the routes this guards.
    for (const opId of [
      "agents.spawn",
      "agents.kill",
      "backends.listModels",
      "agents.readInstructions",
      "users.readInstructions",
    ]) {
      expect(reached.has(opId), `${opId} not reached`).toBe(true);
    }
    expect(unreadable).toEqual([]);
  });

  // Task e340753f: an agent that spawns reads the models route on the page
  // that teaches the spawn, so it gives modelFamily a listed value and never
  // guesses from the models running agents use.
  it("teaches the models route on the spawn's page to an ordinary agent", () => {
    const topics = AGENT_ROUTE_REFERENCE_TOPICS as Record<string, string>;
    expect("backends.listModels" in AGENT_ROUTE_REFERENCE_EXEMPTIONS).toBe(
      false,
    );
    expect(topics["backends.listModels"]).toBe(topics["agents.spawn"]);
    const page = agentReferenceContent(identities[0], topics["agents.spawn"]);
    expect(page).toContain("`POST /api/backends/:agentType/models`");
  });

  it("pins each mapped route's exact method and path in its topic", () => {
    const privileged = identities[1];
    for (const [opId, topic] of Object.entries(AGENT_ROUTE_REFERENCE_TOPICS)) {
      const route = API_ROUTES.find((candidate) => candidate.opId === opId);
      expect(route, `${opId} is not declared`).toBeDefined();
      const markdown = agentReferenceContent(privileged, topic);
      expect(typeof markdown).toBe("string");
      expect(
        markdown,
        `${topic} omits ${route!.method} ${route!.path}`,
      ).toContain(`\`${route!.method} ${route!.path}\``);
    }
  });
});

// The spec's per-route capability + emits, restated INDEPENDENTLY (like
// event-registry's SPEC_AUDIENCES). The table must match this exactly - a
// wrong-but-VALID emit or capability (a regression neither isEventId nor
// ALL_CAPS can catch) fails here. `caps: []` marks an `authenticated`-kind
// route (identity required, no capability).
const SPEC_ROUTE_CONTRACT: Record<
  string,
  { caps: Capability[]; emits: EventId[] }
> = {
  "agentReference.list": { caps: [], emits: [] },
  "agentReference.get": { caps: [], emits: [] },
  // GET /agents, the office directory.
  "agents.discovery": { caps: [], emits: [] },
  // An agent's face as an image: the directory's readers, per agent room.
  "agents.avatar": { caps: [], emits: [] },
  // Agents - lifecycle
  // Any-of: an operator or member through agent:manage, every agent through
  // agent:spawn (task eb98cff1; kill only of an agent it spawned).
  "agents.spawn": {
    caps: ["agent:manage", "agent:spawn"],
    emits: ["agent_added"],
  },
  "agents.kill": {
    caps: ["agent:manage", "agent:spawn"],
    emits: ["agent_removed", "killed_agent_added"],
  },
  "agents.revive": {
    caps: ["agent:manage"],
    emits: ["agent_added", "killed_agent_removed"],
  },
  // Any-of: an operator stops agents it can reach, and every agent stops any
  // agent it may message (task f4452169).
  "agents.abort": {
    caps: ["agent:manage", "agent:send-as-self"],
    emits: [],
  },
  "agents.update": { caps: ["agent:manage"], emits: ["agent_updated"] },
  // caps: [] = `authenticated`-kind (task 68891fa1): every agent may READ the
  // blob + version; only the WRITE (agents.update) is capability-gated.
  "agents.readInstructions": { caps: [], emits: [] },
  // The write pair of readInstructions: agents.update's capability and event.
  "agents.setInstructions": {
    caps: ["agent:manage"],
    emits: ["agent_updated"],
  },
  "agents.readSystemPrompt": { caps: [], emits: [] },
  // Same envelope as readSystemPrompt, computed from unsaved form fields;
  // the room guard on the body is the access check, nothing is written.
  "agents.previewSystemPrompt": { caps: [], emits: [] },
  "agents.setPrivileged": {
    caps: ["agent:privilege"],
    emits: ["agent_updated"],
  },
  // The access slider (task e77304b1): the same double gate.
  "agents.setAccess": {
    caps: ["agent:privilege"],
    emits: ["agent_updated"],
  },
  // A transfer clears the chat and moves the apps, schedules and webhooks
  // the agent made (task 6a9deaba).
  "agents.setManager": {
    caps: ["agent:manage"],
    emits: [
      "agent_updated",
      "clear_logs",
      "app_upserted",
      "cronjob_updated",
      "webhook_upserted",
    ],
  },
  "agents.move": { caps: ["agent:manage"], emits: ["agent_updated"] },
  "agents.setTopic": { caps: ["agent:manage"], emits: ["agent_updated"] },
  "agents.regenerateTopic": {
    caps: ["agent:manage"],
    emits: ["agent_updated"],
  },
  "rooms.swapDesks": { caps: ["agent:manage"], emits: ["agent_updated"] },
  // Agents - conversation
  "agents.sendMessage": {
    caps: [
      "agent:converse",
      "agent:send-as-self",
      "agent:send-as-cron",
      "api:send-message",
    ],
    // A member's own send moves their Recent list (task 5dac6b9b).
    emits: [
      "log_entry",
      "interaction_added",
      "agent_updated",
      "user_admin_updated",
      "user_self_updated",
    ],
  },
  "agents.respondInteraction": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["interaction_removed", "agent_updated", "log_entry", "clear_logs"],
  },
  "agents.editMessage": { caps: ["agent:converse"], emits: ["log_entry"] },
  // Task e17989e0: a USER or privileged agent cancels through converse, an
  // AGENT sender takes back its own item through send-as-self. Reading a queue
  // has the session list's capability and guard.
  "agents.cancelQueued": {
    caps: ["agent:converse", "agent:send-as-self"],
    emits: [],
  },
  "agents.readQueue": { caps: ["log:read"], emits: [] },
  // Agents - scheduled messages (task 8ff369b5). Same any-of pair as
  // sendMessage: a USER manages via converse rights, an AGENT via
  // send-as-self; the scheduledMessagesOwner guard then scopes the AGENT
  // branch to its OWN outbox. No emits: pending entries have no UI surface
  // yet (post-fire they ride the normal queue events).
  "agents.listScheduledMessages": {
    caps: ["agent:converse", "agent:send-as-self"],
    emits: [],
  },
  "agents.cancelScheduledMessage": {
    caps: ["agent:converse", "agent:send-as-self"],
    emits: [],
  },
  "agents.sendNow": { caps: ["agent:converse"], emits: ["log_entry"] },
  // newConversation: a USER or a PRIVILEGED agent clears via converse rights; an
  // ORDINARY agent clears ONLY itself via self:affordance. conversationReset
  // scopes the agent branch (privileged → room access; ordinary → self).
  "agents.newConversation": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["clear_logs"],
  },
  // handoff: same conversationReset split as newConversation (operator → room
  // access; ordinary agent → self). Resets (clear_logs) then delivers the brief
  // into the fresh session (log_entry).
  "agents.handoff": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["clear_logs", "log_entry"],
  },
  // runCommand: same conversationReset split (operator -> room access;
  // ordinary agent -> self). Runs a skill or an engine command (log_entry).
  "agents.runCommand": {
    caps: ["agent:converse", "self:affordance"],
    emits: ["log_entry"],
  },
  "agents.resume": { caps: ["agent:converse"], emits: ["log_entry"] },
  "agents.listSessions": { caps: ["log:read"], emits: [] },
  "agents.terminal": { caps: ["log:read"], emits: [] },
  // Agents - self-affordances
  "agents.readFile": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.diff": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.editFile": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.terminalCommand": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.secretRequest": {
    caps: ["self:affordance"],
    emits: ["ask_upserted"],
  },
  "secretRequests.save": {
    caps: ["user:env"],
    emits: ["log_entry", "ask_removed", "discord_status", "telegram_status"],
  },
  "secretRequests.decline": {
    caps: ["user:env"],
    emits: ["log_entry", "ask_removed"],
  },
  "agents.sudoRequest": {
    caps: ["self:affordance"],
    emits: ["ask_upserted"],
  },
  // Browser sessions only: neither agents nor API tokens hold user:admin.
  "sudoRequests.run": {
    caps: ["user:admin"],
    emits: ["log_entry", "ask_removed"],
  },
  "sudoRequests.decline": {
    caps: ["user:admin"],
    emits: ["log_entry", "ask_removed"],
  },
  "agents.createAsk": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "agents.listAsks": { caps: ["self:affordance"], emits: [] },
  "agents.getAsk": { caps: ["self:affordance"], emits: [] },
  "agents.getAskFile": { caps: ["self:affordance"], emits: [] },
  "agents.askHistory": { caps: ["log:read"], emits: [] },
  "agents.askEvents": { caps: ["log:read"], emits: [] },
  // An ask change also reaches office owners as another member's ask
  // (task a49856f7); a secret request never does.
  "agents.editAsk": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "agents.deleteAsk": {
    caps: ["self:affordance"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  "asks.list": {
    caps: ["agent:converse", "api:send-message"],
    emits: [],
  },
  // Other members' open asks, for an office owner (task a49856f7): the
  // handler refuses anyone else.
  "asks.listOthers": {
    caps: ["agent:converse", "api:send-message"],
    emits: [],
  },
  "asks.reply": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  "asks.dismiss": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // A paged ask's alarm stops; the ask stays open (task 74e8fc07).
  "asks.ack": {
    caps: ["agent:converse", "api:send-message"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The member picks the priority on the card (task a3c2da07).
  "asks.setPriority": {
    caps: ["agent:converse", "api:send-message"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The ask stays open (task 30915188).
  "asks.simplify": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The ask stays open (task fc2021b7).
  "asks.simplifyUndo": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The ask stays open (task 1466ea8b).
  "asks.rewrite": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The ask closes (task 1466ea8b).
  "asks.postpone": {
    caps: ["agent:converse", "api:send-message"],
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
  },
  // The member runs the step's own route from the card (task e3d1bc63); the
  // run's change closes the ask.
  "asks.runAction": {
    caps: ["agent:converse"],
    emits: ["agent_updated", "ask_removed", "others_ask_removed", "log_entry"],
  },
  // The member runs one of the ask's commands (task c3b91695): terminal
  // panel users only. The run's end, and a close on success, come after the
  // 202.
  "asks.runCommand": {
    caps: ["terminal:use"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The member answers a computer prompt card (task 1557fc23): user:self in
  // user scope, a browser session only. The card closes later, on the
  // companion's promptClosed, through the store.
  "asks.computerAnswer": {
    caps: ["user:self"],
    emits: [],
  },
  // The member runs a refused command from its card (task 0faacc4e): the
  // ask Run's gate. The run's end comes as a log entry after the 202.
  "agents.runDeniedCommand": {
    caps: ["terminal:use"],
    emits: ["log_entry"],
  },
  // Any agent's ask by its id (task 03f5c534): the reach of its logs,
  // checked in the handler against the ask's agent.
  "asks.get": { caps: ["log:read"], emits: [] },
  // A file an open ask references where it is (task 37a660e8): read-only,
  // for the member who answers.
  "asks.getFile": {
    caps: ["agent:converse", "api:send-message"],
    emits: [],
  },
  "agents.previewUrl": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.browser": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.computer": { caps: ["self:affordance"], emits: ["log_entry"] },
  "agents.contextUsage": { caps: ["log:read"], emits: [] },
  "agents.subscriptionUsage": { caps: ["log:read"], emits: [] },
  // Conversation-log search + retrieval. Its OWN capability, deliberately NOT
  // office:read (which plain agent tokens do not carry) and not self:affordance
  // (the scope reaches past the caller's own chat). Read-only, so no emits.
  "agents.logs": { caps: ["log:read"], emits: [] },
  // Agents - editor
  "agents.openFile": {
    caps: ["editor:use"],
    emits: ["editor_external_change"],
  },
  "agents.saveFile": { caps: ["editor:use"], emits: [] },
  "agents.closeFile": { caps: ["editor:use"], emits: [] },
  // Agents - uploads / files
  "agents.upload": { caps: ["file:upload"], emits: [] },
  "agents.getFile": { caps: ["office:read"], emits: [] },
  // The chat UI's attachment paths (/api/upload, /api/files, /api/images).
  "chatFiles.upload": { caps: [], emits: [] },
  "chatFiles.get": { caps: [], emits: [] },
  "chatFiles.getImage": { caps: [], emits: [] },
  "membersChat.page": { caps: ["chat:room"], emits: [] },
  "membersChat.post": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.pin": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.thumbsUp": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.edit": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "membersChat.delete": {
    caps: ["chat:room"],
    emits: ["room_chat_deleted"],
  },
  "membersChat.markRead": {
    caps: ["chat:room"],
    emits: ["room_chat_read"],
  },
  "membersChat.upload": { caps: ["chat:room"], emits: [] },
  "membersChat.getFile": { caps: ["chat:room"], emits: [] },
  "roomChat.page": { caps: ["chat:room"], emits: [] },
  "roomChat.post": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.pin": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.thumbsUp": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.edit": {
    caps: ["chat:room"],
    emits: ["room_chat_message"],
  },
  "roomChat.delete": {
    caps: ["chat:room"],
    emits: ["room_chat_deleted"],
  },
  "roomChat.markRead": {
    caps: ["chat:room"],
    emits: ["room_chat_read"],
  },
  "roomChat.upload": { caps: ["chat:room"], emits: [] },
  "roomChat.getFile": { caps: ["chat:room"], emits: [] },
  // 1:1 chats between two members (task 019e4d7c): chat:members, which
  // people, API tokens and privileged agents hold; the pair check is in the
  // handler.
  "memberDms.list": { caps: ["chat:members"], emits: [] },
  "memberDms.page": { caps: ["chat:members"], emits: [] },
  "memberDms.post": { caps: ["chat:members"], emits: ["dm_message"] },
  "memberDms.thumbsUp": { caps: ["chat:members"], emits: ["dm_message"] },
  "memberDms.edit": { caps: ["chat:members"], emits: ["dm_message"] },
  "memberDms.delete": { caps: ["chat:members"], emits: ["dm_deleted"] },
  "memberDms.markRead": { caps: ["chat:members"], emits: ["dm_read"] },
  "memberDms.upload": { caps: ["chat:members"], emits: [] },
  "memberDms.getFile": { caps: ["chat:members"], emits: [] },
  // Floors: the lobby elevator's links to other offices
  "floors.list": { caps: ["office:read"], emits: [] },
  "floors.add": { caps: ["room:manage"], emits: ["floors_updated"] },
  "floors.name": { caps: ["room:manage"], emits: [] },
  "floors.remove": { caps: ["room:manage"], emits: ["floors_updated"] },
  // Rooms
  "rooms.create": { caps: ["room:manage"], emits: ["room_created"] },
  "rooms.close": {
    caps: ["room:manage"],
    emits: ["room_closed", "user_updated", "users_list"],
  },
  "rooms.rename": {
    caps: ["room:manage"],
    emits: [
      "room_renamed",
      "room_pet_updated",
      "room_skin_updated",
      "room_decor_updated",
      "room_cwd_updated",
    ],
  },
  "rooms.getSettings": { caps: ["room:manage"], emits: [] },
  // A room's GitHub issue link (task 7fc83592): an office owner's reach.
  "githubSync.get": { caps: ["task:read"], emits: [] },
  "githubSync.set": { caps: ["task:write"], emits: [] },
  "githubSync.delete": { caps: ["task:write"], emits: [] },
  "rooms.readInstructions": { caps: ["room:manage"], emits: [] },
  "rooms.setInstructions": {
    caps: ["room:manage"],
    emits: ["room_settings_updated"],
  },
  // View preferences
  "view.setOrder": { caps: ["view:manage"], emits: ["full_state"] },
  "view.setShown": {
    caps: ["view:manage"],
    emits: ["full_state", "user_updated"],
  },
  "view.setNotifRooms": { caps: ["view:manage"], emits: ["user_updated"] },
  "view.setTucked": {
    caps: ["view:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "view.setPushRooms": {
    caps: ["view:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "view.setPinned": {
    caps: ["view:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // The Inbox seen marks (task 64d3950a): a record field, user:self as
  // prefs.update.
  "view.markInboxSeen": {
    caps: ["user:self"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "view.listRooms": { caps: ["view:manage"], emits: [] },
  // The member's own browsers and computers (task 1901f7af): the member, or
  // their agent acting for them (device:manage); no API token, run or app.
  "browser.download": { caps: ["device:manage"], emits: [] },
  "browser.get": { caps: ["device:manage"], emits: [] },
  "browser.pair": { caps: ["device:manage"], emits: [] },
  "browser.revoke": { caps: ["device:manage"], emits: [] },
  "browser.revokeOne": { caps: ["device:manage"], emits: [] },
  "browser.reload": { caps: ["device:manage"], emits: [] },
  // The Apply of a browser-access ask (task 09e2ea81): user:self in user
  // scope, a member's browser session only.
  "browser.setAccess": { caps: ["user:self"], emits: [] },
  "computer.download": { caps: ["device:manage"], emits: [] },
  "computer.downloadMac": { caps: ["device:manage"], emits: [] },
  "computer.get": { caps: ["device:manage"], emits: [] },
  "computer.pair": { caps: ["device:manage"], emits: [] },
  "computer.revokeOne": { caps: ["device:manage"], emits: [] },
  // Personal preferences (task 49d4e2f6). user:self, NOT view:manage - these
  // are record fields, and user:self is the capability that already means
  // "edit a user record" while staying out of both agent capability sets.
  "prefs.update": {
    caps: ["user:self"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // The member's own WhatsApp link (task d03a61d8): never an agent, an API
  // token or an owner acting for them. The status can carry the linking QR.
  "whatsapp.status": { caps: ["user:self"], emits: [] },
  "whatsapp.link": { caps: ["user:self"], emits: ["whatsapp_status"] },
  "whatsapp.unlink": { caps: ["user:self"], emits: ["whatsapp_status"] },
  // The member's own contact rows and the chats their WhatsApp saw (slice 2).
  "whatsapp.chats": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.list": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.create": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.update": { caps: ["user:self"], emits: [] },
  "whatsappRoutes.delete": { caps: ["user:self"], emits: [] },
  // The member's own Telegram bot and routes, as Discord's: the member or
  // their privileged agent; only the member connects with a raw token.
  "telegram.status": { caps: ["integration:manage"], emits: [] },
  "telegram.connect": { caps: ["user:self"], emits: ["telegram_status"] },
  "telegram.disconnect": {
    caps: ["integration:manage"],
    emits: ["telegram_status"],
  },
  "telegram.chats": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.list": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.create": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.update": { caps: ["integration:manage"], emits: [] },
  "telegramRoutes.delete": { caps: ["integration:manage"], emits: [] },
  // The member's own Discord bots and routes (task 7fd44c30): never an
  // agent, an API token or an owner acting for them. A connect or a
  // disconnect changes the bots the member's card shows.
  "discord.list": { caps: ["integration:manage"], emits: [] },
  "discord.connect": { caps: ["user:self"], emits: ["discord_status"] },
  "discord.disconnect": {
    caps: ["integration:manage"],
    emits: ["discord_status"],
  },
  "discord.guilds": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.list": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.create": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.update": { caps: ["integration:manage"], emits: [] },
  "discordRoutes.delete": { caps: ["integration:manage"], emits: [] },
  // A reply draft (slice 2b): the row's own agent only, as an ask to the
  // row's member. The handler refuses every other agent with 404.
  "messaging.reply": {
    caps: ["self:affordance"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  // The row's own agent reads its chat (task 682fd65a); the handler refuses
  // every other agent with 404.
  "messaging.read": { caps: ["self:affordance"], emits: [] },
  // The agent's own routes (task 682fd65a).
  "messaging.routes": { caps: ["self:affordance"], emits: [] },
  // Voice input spends the caller's user's OPENAI_API_KEY; it changes no state.
  "voice.status": { caps: ["voice:use"], emits: [] },
  "voice.transcribe": { caps: ["voice:use"], emits: [] },
  "voice.speak": { caps: ["voice:use"], emits: [] },
  // A member's voice choice, set by the member or an owner (task 7a3b4114).
  "memberVoice.get": { caps: ["integration:manage"], emits: [] },
  // A member's recording mode words, read by the member or an owner for the
  // OCR check of a demo video (task 6e08239a).
  "memberRecordingWords.get": { caps: ["integration:manage"], emits: [] },
  "memberVoice.update": {
    caps: ["integration:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // A member's chat choice, set by the member or an owner (task e7579473).
  "memberChat.update": {
    caps: ["integration:manage"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  "userEnv.get": { caps: ["user:env"], emits: [] },
  "userEnv.replace": { caps: ["user:env"], emits: [] },
  "userEnv.names": { caps: ["integration:manage"], emits: [] },
  "userEnv.set": { caps: ["integration:manage"], emits: [] },
  "userEnv.remove": { caps: ["integration:manage"], emits: [] },
  "officeEnv.names": { caps: ["integration:manage"], emits: [] },
  "officeEnv.get": { caps: ["user:env"], emits: [] },
  "officeEnv.replace": { caps: ["user:env"], emits: [] },
  "officeEnv.set": { caps: ["integration:manage"], emits: [] },
  "officeEnv.remove": { caps: ["integration:manage"], emits: [] },
  "secrets.list": { caps: ["integration:manage"], emits: [] },
  "secrets.create": { caps: ["integration:manage"], emits: [] },
  "secrets.rotate": { caps: ["integration:manage"], emits: [] },
  "secrets.update": { caps: ["integration:manage"], emits: [] },
  "secrets.delete": { caps: ["integration:manage"], emits: [] },
  "secrets.test": { caps: ["integration:manage"], emits: [] },
  "secrets.reissue": { caps: ["integration:manage"], emits: [] },
  "secrets.reveal": { caps: ["secret:show"], emits: [] },
  "officeSecrets.list": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.create": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.rotate": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.update": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.delete": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.test": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.reissue": { caps: ["integration:manage"], emits: [] },
  "officeSecrets.reveal": { caps: ["secret:show"], emits: [] },
  "mcpServers.list": { caps: ["integration:manage"], emits: [] },
  "mcpServers.create": { caps: ["integration:manage"], emits: [] },
  "mcpServers.update": { caps: ["integration:manage"], emits: [] },
  "mcpServers.delete": { caps: ["integration:manage"], emits: [] },
  "mcpServers.test": { caps: ["integration:manage"], emits: [] },
  "mcpServers.signIn": { caps: ["user:env"], emits: [] },
  "mcpOAuth.callback": { caps: ["user:env"], emits: [] },
  "officeMcpServers.list": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.create": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.update": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.delete": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.test": { caps: ["integration:manage"], emits: [] },
  "officeMcpServers.signIn": { caps: ["user:env"], emits: [] },
  "pagerSettings.get": { caps: ["integration:manage"], emits: [] },
  // A paged ask's send records are on no wire (task 74e8fc07).
  "pagerSettings.update": { caps: ["integration:manage"], emits: [] },
  "pagerSettings.test": { caps: ["integration:manage"], emits: [] },
  // The member's own "changed for you" list: a human or their own token.
  "integrationChanges.list": { caps: ["user:env"], emits: [] },
  "pushDevices.list": { caps: ["user:env"], emits: [] },
  "pushDevices.add": { caps: ["user:env"], emits: [] },
  "pushDevices.remove": { caps: ["user:env"], emits: [] },
  "pushDevices.test": { caps: ["user:env"], emits: [] },
  "apiTokens.list": { caps: ["user:self"], emits: [] },
  "apiTokens.mint": { caps: ["user:self"], emits: [] },
  "apiTokens.revoke": { caps: ["user:self"], emits: [] },
  "apiTokens.adminList": { caps: ["user:admin"], emits: [] },
  "apiTokens.adminRevoke": { caps: ["user:admin"], emits: [] },
  "providerAccounts.list": { caps: ["user:self"], emits: [] },
  "openCode.status": { caps: ["user:self"], emits: [] },
  "connections.list": { caps: ["user:self"], emits: [] },
  "agentConnections.list": { caps: [], emits: [] },
  "memberConnections.list": { caps: ["integration:manage"], emits: [] },
  // A member's own sign-ins, for an owner (task f183fac3): the manager
  // pushes to the member, as for the /api/me routes.
  "memberProviderAccounts.list": { caps: ["integration:manage"], emits: [] },
  // The account usage card (task 3e70b6d4), for every member's session: the
  // office's accounts and their own (task faf036ad).
  "accountUsage.list": { caps: ["user:self"], emits: [] },
  "accountUsage.read": { caps: ["user:self"], emits: [] },
  "memberProviderAccounts.refresh": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.start": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.callback": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.cancel": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.disconnect": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.setApiKey": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.removeApiKey": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.setCloud": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "memberProviderAccounts.removeCloud": {
    caps: ["integration:manage"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.start": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.callback": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.refresh": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.cancel": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.disconnect": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.setApiKey": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.removeApiKey": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.setCloud": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "providerAccounts.removeCloud": {
    caps: ["user:self"],
    emits: ["provider_accounts_updated"],
  },
  "apiTokenInbox.send": {
    caps: ["agent:send-to-api-token"],
    emits: ["log_entry"],
  },
  "apiTokenInbox.drain": { caps: ["api:drain-inbox"], emits: [] },
  // Users
  "users.create": {
    caps: ["user:admin", "user:create"],
    emits: ["users_list"],
  },
  // Authenticated: who reads is the room-overlap guard (memberSharesRoom).
  // The profile has the instructions' reach (task b94dfd25 4b).
  "users.read": { caps: [], emits: [] },
  // A member's own OS user for the owner's page (task b94dfd25 4c-i): read
  // only, an office owner's reach (memberOsUserOwner).
  "users.osUser.get": { caps: ["office:read"], emits: [] },
  // The owner's Run (4c-iii): the sudo password goes to root, so only
  // a browser session with user:admin.
  "users.osUser.run": { caps: ["user:admin"], emits: [] },
  "users.readInstructions": { caps: [], emits: [] },
  // Writes only the text, so no role change and no full_state.
  "users.setInstructions": {
    caps: ["user:self", "user:admin", "user:prompt"],
    emits: ["user_updated", "users_list"],
  },
  // Any member's sidebar Pinned list (task 35596be5): an owner's reach, whose
  // guard (memberPinsOwner) refuses everyone else. The PUT sends the target's
  // private record, as view.setPinned does.
  "users.readPinned": { caps: ["user:pins"], emits: [] },
  "users.setPinned": {
    caps: ["user:pins"],
    emits: ["user_admin_updated", "user_self_updated"],
  },
  // A privileged agent renames a member (user:rename, name only); no API
  // token edits a member record. Instructions are users.setInstructions.
  "users.update": {
    caps: ["user:self", "user:admin", "user:rename"],
    emits: [
      "user_updated",
      "users_list",
      "user_admin_updated",
      "user_self_updated",
      "full_state",
      "invites_list",
    ],
  },
  "users.setAccess": {
    caps: ["user:admin"],
    emits: ["user_admin_updated", "user_self_updated", "full_state"],
  },
  "users.delete": {
    caps: ["user:self", "user:admin"],
    emits: ["users_list", "session_expired", "invites_list"],
  },
  // Removed members (task 321e7b8e): owner only, cookie USER only.
  "users.removedList": { caps: ["user:admin"], emits: [] },
  "users.restore": {
    caps: ["user:admin"],
    emits: ["users_list", "removed_members"],
  },
  "users.purge": { caps: ["user:admin"], emits: ["removed_members"] },
  // Sessions, invites, access
  "invites.mint": { caps: ["invite:manage"], emits: ["invites_list"] },
  "invites.mintSelf": { caps: ["invite:manage"], emits: ["invites_list"] },
  "invites.mintRecovery": {
    caps: ["invite:manage"],
    emits: ["invites_list"],
  },
  "invites.list": { caps: ["invite:manage"], emits: [] },
  // Member sign-in email and the office's mail account (task 3be8a01f):
  // invite:manage, so no agent, app or API token reaches them.
  "memberEmail.get": { caps: ["invite:manage"], emits: [] },
  "memberEmail.set": { caps: ["invite:manage"], emits: ["invites_list"] },
  "memberEmail.remove": { caps: ["invite:manage"], emits: ["invites_list"] },
  "memberEmail.sendSignInLink": {
    caps: ["invite:manage"],
    emits: ["invites_list"],
  },
  "unknownEmailCards.get": { caps: ["invite:manage"], emits: [] },
  "mailSettings.get": { caps: ["invite:manage"], emits: [] },
  "mailSettings.set": { caps: ["invite:manage"], emits: [] },
  "mailSettings.remove": { caps: ["invite:manage"], emits: [] },
  "mailSettings.test": { caps: ["invite:manage"], emits: ["invites_list"] },
  "emailSignIn.get": { caps: ["invite:manage"], emits: [] },
  "emailSignIn.set": { caps: ["invite:manage"], emits: [] },
  "invites.extend": { caps: ["invite:manage"], emits: ["invites_list"] },
  "invites.revoke": {
    caps: ["invite:manage"],
    emits: ["invite_revoked", "invites_list"],
  },
  "sessions.list": { caps: ["session:manage"], emits: [] },
  "sessions.listForMember": { caps: [], emits: [] },
  "invites.listForMember": { caps: [], emits: [] },
  "sessions.revoke": {
    caps: ["session:manage"],
    emits: ["session_revoked", "sessions_active_list", "session_expired"],
  },
  "sessions.logout": { caps: [], emits: ["session_expired"] },
  "office.getAccess": { caps: ["office:admin"], emits: [] },
  "office.setAccess": { caps: ["office:admin"], emits: ["invites_list"] },
  // In-UI update trigger (release channel): owner-only, no emits - the
  // update_status event is fed by the checker, never by these routes.
  "office.updateInfo": { caps: ["office:admin"], emits: [] },
  "office.triggerUpdate": { caps: ["office:admin"], emits: [] },
  // A finished check goes to every tab (task 24605cc1).
  "office.checkForRelease": {
    caps: ["office:rescue"],
    emits: ["update_status"],
  },
  // The rescue kit inside the office (task cdd7883d): owners and their agents
  // lock and start an export; only an owner's session downloads it.
  "office.lockdown": { caps: ["office:rescue"], emits: [] },
  "office.restart": { caps: ["office:rescue"], emits: [] },
  "office.startExport": { caps: ["office:rescue"], emits: [] },
  "office.exportStatus": { caps: ["office:rescue"], emits: [] },
  "office.downloadExport": { caps: ["office:admin"], emits: [] },
  // Moving the office (task 78733adf): only an owner's session mints the move
  // code (it gives a full copy of the office); owners and their agents read
  // and cancel the move before the lock.
  "office.mintMoveCode": { caps: ["office:admin"], emits: [] },
  "office.getMove": { caps: ["office:rescue"], emits: [] },
  "office.cancelMove": { caps: ["office:rescue"], emits: [] },
  // The new office's side of a move (slice 2b): only an owner's session
  // starts it and sends the lock (both replace this office with another);
  // owners and their agents read it, run the preflight or the pull again,
  // and cancel it.
  "office.startMoveIn": { caps: ["office:admin"], emits: [] },
  "office.lockMoveIn": { caps: ["office:admin"], emits: [] },
  "office.finishMoveIn": { caps: ["office:admin"], emits: [] },
  "office.getMoveIn": { caps: ["office:rescue"], emits: [] },
  "office.rerunMoveInPreflight": { caps: ["office:rescue"], emits: [] },
  "office.copyMoveInLive": { caps: ["office:rescue"], emits: [] },
  "office.retryMoveIn": { caps: ["office:rescue"], emits: [] },
  "office.cancelMoveIn": { caps: ["office:rescue"], emits: [] },
  // Office settings, validation, backends
  "office.getSettings": { caps: ["office:settings"], emits: [] },
  "office.getMemberUsageStatus": { caps: ["office:settings"], emits: [] },
  "office.setSettings": {
    caps: ["office:settings"],
    emits: ["office_settings_updated"],
  },
  "office.readInstructions": { caps: ["office:settings"], emits: [] },
  "office.setInstructions": {
    caps: ["office:settings"],
    emits: ["office_settings_updated"],
  },
  "office.enterprise.get": { caps: ["office:settings"], emits: [] },
  "office.enterprise.setEnabled": { caps: ["office:settings"], emits: [] },
  "office.enterprise.setSecret": { caps: ["office:settings"], emits: [] },
  "office.enterprise.check": { caps: ["office:settings"], emits: [] },
  "validate.cwd": { caps: ["agent:manage"], emits: [] },
  "validate.env": { caps: ["office:read"], emits: [] },
  // Any-of, like agents.spawn: an agent picks a model for the agents it
  // spawns, inside its own folder (task e340753f).
  "backends.listModels": { caps: ["agent:manage", "agent:spawn"], emits: [] },
  // Tasks
  "audit.list": { caps: ["audit:read"], emits: [] },
  "terminalRecordings.list": { caps: ["audit:read"], emits: [] },
  "terminalRecordings.get": { caps: ["audit:read"], emits: [] },
  "tasks.history": { caps: ["task:read"], emits: [] },
  "tasks.restore": { caps: ["audit:read"], emits: ["tasks"] },
  "tasks.list": { caps: ["task:read"], emits: [] },
  "tasks.get": { caps: ["task:read"], emits: [] },
  "tasks.create": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.update": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.claim": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.done": { caps: ["task:write"], emits: ["tasks"] },
  "tasks.delete": { caps: ["task:write"], emits: ["tasks"] },
  // Pager. pager:raise is held by AGENT and APP (source and target come from
  // the raising token); reads and ack/resolve follow the ask's rules in the
  // handler. A page is a paged ask (task 74e8fc07): each route emits what the
  // ask route it matches emits.
  "pager.raise": {
    caps: ["pager:raise"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "pager.list": { caps: ["pager:read"], emits: [] },
  "pager.get": { caps: ["pager:read"], emits: [] },
  "pager.ack": {
    caps: ["pager:write"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "pager.resolve": {
    caps: ["pager:write"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  // GET /auth/app, the app sign-in mint for a member's browser session.
  "apps.mintSignIn": { caps: [], emits: [] },
  // Apps (agent-built web apps isomux runs). app:read / app:write are BASELINE
  // agent capabilities - an agent registering the app it just built IS the
  // feature - so the object-level scoping is carried by the
  // appOwnerOrOfficeOwner guard, not by capability absence. No emits until the
  // Apps tab exists.
  "apps.list": { caps: ["app:read"], emits: [] },
  "apps.widget": { caps: ["app:read"], emits: [] },
  "apps.manifest": { caps: ["app:read"], emits: [] },
  "apps.get": { caps: ["app:read"], emits: [] },
  "apps.getThumbnail": { caps: ["app:read"], emits: [] },
  "apps.setThumbnail": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.register": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.update": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.delete": { caps: ["app:write"], emits: ["app_deleted"] },
  "apps.logs": { caps: ["app:read"], emits: [] },
  // The recovery verbs are app:write, not app:read: they change what is
  // running on the box.
  "apps.start": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.stop": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.restart": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.reload": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.archive": { caps: ["app:write"], emits: ["app_upserted"] },
  "apps.unarchive": { caps: ["app:write"], emits: ["app_upserted"] },
  // The app-SELF route. app:message is held by APP scope alone, so this is the
  // one line in this table whose capability no human and no agent carries.
  "apps.sendMessage": { caps: ["app:message"], emits: ["log_entry"] },
  // The app pager routes: an app raises and resolves its own pages.
  "pager.appRaise": {
    caps: ["pager:raise"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "pager.appResolve": {
    caps: ["pager:raise"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  // The app ask routes: an app opens and manages its own asks, in its target
  // agent's name. app:ask is held by APP scope alone, as app:message is.
  "asks.appCreate": {
    caps: ["app:ask"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "asks.appList": { caps: ["app:ask"], emits: [] },
  "asks.appGet": { caps: ["app:ask"], emits: [] },
  "asks.appEdit": {
    caps: ["app:ask"],
    emits: ["ask_upserted", "others_ask_upserted"],
  },
  "asks.appDelete": {
    caps: ["app:ask"],
    emits: ["ask_removed", "others_ask_removed"],
  },
  // Webhooks. The secret routes are webhook:write AND a human session.
  "webhooks.list": { caps: ["webhook:read"], emits: [] },
  "webhooks.get": { caps: ["webhook:read"], emits: [] },
  "webhooks.create": { caps: ["webhook:write"], emits: ["webhook_upserted"] },
  "webhooks.update": { caps: ["webhook:write"], emits: ["webhook_upserted"] },
  "webhooks.delete": { caps: ["webhook:write"], emits: ["webhook_deleted"] },
  "webhooks.deliveries": { caps: ["webhook:read"], emits: [] },
  "webhooks.dryRun": { caps: ["webhook:read"], emits: [] },
  "webhooks.readSecret": { caps: ["webhook:write"], emits: [] },
  "webhooks.rotateSecret": {
    caps: ["webhook:write"],
    emits: ["webhook_upserted"],
  },
  // Cronjobs
  "cron.list": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.get": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.readSystemPrompt": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.create": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_added"],
  },
  "cron.update": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_updated"],
  },
  "cron.delete": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_deleted"],
  },
  "cron.runNow": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cronjob_run_updated"],
  },
  "cron.readInstructions": { caps: ["cron:manage"], emits: [] },
  "cron.setInstructions": {
    caps: ["cron:manage"],
    emits: ["cronjobs_prompt_updated"],
  },
  "cron.listRuns": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.listAllRuns": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.getRun": { caps: ["cron:read", "cron:own"], emits: [] },
  "cron.runMessage": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cron_run_log_entry"],
  },
  "cron.editRunMessage": {
    caps: ["cron:manage", "cron:own"],
    emits: ["cron_run_log_entry"],
  },
  "cron.runReadFile": {
    caps: ["self:affordance"],
    emits: ["cron_run_log_entry"],
  },
  "cron.runDiff": { caps: ["self:affordance"], emits: ["cron_run_log_entry"] },
  // System
  "system.backupStatus": { caps: ["office:read"], emits: [] },
  // Task e9776386: where the office's full archive goes is the owner's call.
  "system.setBackupSettings": { caps: ["office:admin"], emits: [] },
  "system.version": { caps: [], emits: [] },
  // Storage (task 2366ccb0). usage reads like backupStatus (office:read, agents
  // included - it is a size report); prune deletes, so office:admin + owner.
  "storage.usage": { caps: ["office:read"], emits: [] },
  "usage.read": { caps: ["office:read"], emits: [] },
  "storage.prune": { caps: ["office:admin"], emits: [] },
  "storage.compress": { caps: ["office:admin"], emits: [] },
  "storage.retention": { caps: ["office:read"], emits: [] },
  "storage.setRetention": { caps: ["office:admin"], emits: [] },
  // Memory (isomux-memory)
  "memory.read": { caps: ["memory:read"], emits: [] },
  "memory.append": { caps: ["memory:write"], emits: [] },
  "memory.replace": { caps: ["memory:write"], emits: [] },
  // Skill usage (per-user Skill-menu sort counts; task f1769b1a). office:read
  // keeps plain agent tokens out; counts are identity-keyed, so no resource
  // guard beyond authenticated.
  "skills.usageCounts": { caps: ["office:read"], emits: [] },
  // Skills page: read needs only an operational identity; save and create
  // take editor:use, the editor panel's save capability.
  "skills.catalog": { caps: [], emits: [] },
  "skills.readFile": { caps: [], emits: [] },
  "skills.saveFile": { caps: ["editor:use"], emits: ["slash_commands"] },
  "skills.deleteFile": { caps: ["editor:use"], emits: ["slash_commands"] },
  "skills.create": { caps: ["editor:use"], emits: ["slash_commands"] },
};

describe("route table: per-route capability + emits match the spec exactly", () => {
  it("covers exactly the API route opIds (no missing/extra)", () => {
    expect(new Set(API_ROUTES.map((r) => r.opId))).toEqual(
      new Set(Object.keys(SPEC_ROUTE_CONTRACT)),
    );
  });
  it("every route's required capabilities match the spec", () => {
    for (const r of API_ROUTES) {
      const spec = SPEC_ROUTE_CONTRACT[r.opId];
      if (!spec) throw new Error(`no spec for ${r.opId}`);
      expect(new Set(capsOf(r.auth))).toEqual(new Set(spec.caps));
    }
  });
  it("every route's emits match the spec (wrong-but-valid emit fails here)", () => {
    for (const r of API_ROUTES) {
      const spec = SPEC_ROUTE_CONTRACT[r.opId];
      if (!spec) throw new Error(`no spec for ${r.opId}`);
      expect(new Set(r.emits)).toEqual(new Set(spec.emits));
    }
  });
});

// The live-state semantic preconditions each route's Phase-3 handler must
// enforce (kept out of the pure route guard). Pinned as typed data so the
// audit surface is machine-readable and Phase 3 cannot silently drop a check.
// Routes not listed must carry NO preconditions.
const SPEC_PRECONDITIONS: Record<string, RoutePrecondition[]> = {
  "agents.revive": ["reviveLastRoomAccess"],
  "agents.sendMessage": [
    "messageRecipientExists",
    "messagePendingPermissionBindsParam",
    // The lock, except a member's answer to a running turn's permission prompt.
    "officeNotEnterpriseLockedOrPermissionAnswer",
  ],
  // The Enterprise Contract lock (task f1304a60): every route where a
  // caller's request puts text into an agent's conversation or starts an
  // agent turn. Webhooks, schedules firing and queued messages stay out.
  "agents.editMessage": ["officeNotEnterpriseLocked"],
  "agents.handoff": ["officeNotEnterpriseLocked"],
  "agents.runCommand": ["officeNotEnterpriseLocked"],
  "apps.sendMessage": ["officeNotEnterpriseLocked"],
  "asks.reply": ["officeNotEnterpriseLocked"],
  "asks.dismiss": ["officeNotEnterpriseLocked"],
  "asks.simplify": ["officeNotEnterpriseLocked"],
  "asks.rewrite": ["officeNotEnterpriseLocked"],
  "asks.postpone": ["officeNotEnterpriseLocked"],
  "asks.setPriority": ["officeNotEnterpriseLocked"],
  "asks.simplifyUndo": ["officeNotEnterpriseLocked"],
  "asks.runCommand": ["officeNotEnterpriseLocked"],
  "agents.runDeniedCommand": ["officeNotEnterpriseLocked"],
  "cron.runNow": ["officeNotEnterpriseLocked"],
  "cron.runMessage": ["officeNotEnterpriseLocked"],
  "cron.editRunMessage": ["officeNotEnterpriseLocked"],
  "apiTokenInbox.send": ["apiTokenInboxTargetAvailable"],
  "invites.revoke": ["inviteOwnerOrSelf"],
  "sessions.revoke": ["sessionOwnerOrSelf"],
  "users.delete": ["userDeleteNotSelfOwner", "userDeleteNotLastOwner"],
  "validate.env": ["validateEnvBodySelfSubject"],
  "webhooks.create": ["webhookTargetAllowed"],
  "webhooks.update": ["webhookTargetAllowed"],
};

describe("route table: typed preconditions are pinned (Phase 3 can't forget)", () => {
  it("exactly the documented routes carry preconditions", () => {
    const withPre = API_ROUTES.filter(
      (r) => (r.preconditions?.length ?? 0) > 0,
    ).map((r) => r.opId);
    expect(new Set(withPre)).toEqual(new Set(Object.keys(SPEC_PRECONDITIONS)));
  });
  it("each route's preconditions match the spec exactly", () => {
    for (const r of API_ROUTES) {
      const expected = SPEC_PRECONDITIONS[r.opId] ?? [];
      expect(new Set(r.preconditions ?? [])).toEqual(new Set(expected));
    }
  });
});

// --- APP scope reaches EXACTLY THE APP-SELF ROUTES ---------------------------
//
// The invariant that bounds what an app token is worth: of every route in the
// table, an app identity authorizes the app-self message route and the two app
// pager routes. Walked
// over the whole table rather than asserted per route, so a route added later -
// or an existing one whose guard is loosened - trips this without anyone
// remembering to think about apps.
//
// The allowlist below is the ONLY place a route becomes reachable by an app, and
// editing it is meant to feel like a decision. It grew from [] to one entry when
// app-to-agent messaging landed, and to three when apps could page their owner
// (PM ruling, pager loop P3), and to eight when apps could open asks (Nil,
// 2026-10-31, task 1f453011); anything joining it should have as much argument
// behind it as that did.

const APP_REACHABLE_OPIDS = [
  "apps.sendMessage",
  "pager.appRaise",
  "pager.appResolve",
  "asks.appCreate",
  "asks.appList",
  "asks.appGet",
  "asks.appEdit",
  "asks.appDelete",
];

describe("route table: an APP identity authorizes exactly the app-self routes", () => {
  // Maximally permissive deps: every room accessible, every ownership lookup
  // answering with the app's own owner. Anything that gets through here got
  // through on scope, which is the only thing that should ever gate an app.
  const generousDeps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u-owner",
    cronjobCreatorUserId: () => "u-owner",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u-owner",
    webhookOwnerUserId: () => "u-owner",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u-owner",
    killedAgentManagerUserId: () => "u-owner",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  const appIdentity: Identity = {
    scope: "app",
    userId: "u-owner",
    appName: "hello",
    role: "member",
    capabilities: appCapabilities(null),
  };
  // Every OTHER scope, each carrying its real capability set and the SAME owner
  // id the app has - so a pass below could only ever come from scope or
  // capability, not from an ownership coincidence.
  const ownerIdentity: Identity = {
    scope: "user",
    userId: "u-owner",
    role: "owner",
    capabilities: userCapabilities(),
  };
  const memberIdentity: Identity = {
    scope: "user",
    userId: "u-owner",
    role: "member",
    capabilities: userCapabilities(),
  };
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u-owner",
    agentId: "a-1",
    role: "member",
    capabilities: agentCapabilities(false),
  };
  const privilegedAgentIdentity: Identity = {
    scope: "agent",
    userId: "u-owner",
    agentId: "a-1",
    role: "member",
    capabilities: agentCapabilities(true),
  };
  const runIdentity: Identity = {
    scope: "cron-run",
    userId: "u-owner",
    cronjobId: "j1",
    runId: "run-1",
    role: "member",
    capabilities: runCapabilities(),
  };

  it("denies every API route but the app-self routes", () => {
    const allowed: string[] = [];
    for (const r of API_ROUTES) {
      if (r.auth.kind === "public") continue;
      const outcome = runAuthorize(
        r.auth,
        appIdentity,
        {
          id: "a-1",
          name: "hello",
          username: "alice",
          roomId: "r1",
          sessionPrefix: "abc",
          cronjobId: "j1",
          runId: "run-1",
          taskId: "t1",
          scheduledId: "s1",
        },
        { senderAgentId: "a-1", roomId: "r1" },
        generousDeps,
      );
      if (outcome.ok) allowed.push(r.opId);
    }
    // Named in the failure rather than counted, so a break says WHICH route.
    expect(allowed).toEqual(APP_REACHABLE_OPIDS);
  });

  // The other half of the same invariant, and the reason the list above is not
  // just "whatever the table happens to allow": each app-self route must be
  // reachable by an app and by NOTHING else. A guard swapped for
  // `authenticated` passes the test above and fails here (app:message handed
  // to agents is caught by identity-tokens.test.ts, which pins each set). The
  // pager routes lean on appScope alone, since agents hold pager:raise too.
  it("and those routes are reachable by an app identity ONLY", () => {
    for (const opId of APP_REACHABLE_OPIDS) {
      const route = API_ROUTES.find((r) => r.opId === opId)!;
      for (const other of [
        { label: "office owner", identity: ownerIdentity },
        { label: "member", identity: memberIdentity },
        { label: "agent", identity: agentIdentity },
        { label: "privileged agent", identity: privilegedAgentIdentity },
        { label: "cron run", identity: runIdentity },
      ]) {
        expect({
          opId,
          label: other.label,
          outcome: runAuthorize(
            route.auth,
            other.identity,
            {},
            undefined,
            generousDeps,
          ),
        }).toEqual({
          opId,
          label: other.label,
          outcome: { ok: false, status: 403, code: "forbidden" },
        });
      }
    }
  });

  it("is denied for the RIGHT reason - 403, not 401 (isomux knows whose token it is)", () => {
    const someRoute = API_ROUTES.find((r) => r.opId === "apps.list")!;
    expect(
      runAuthorize(someRoute.auth, appIdentity, {}, undefined, generousDeps),
    ).toEqual({ ok: false, status: 403, code: "forbidden" });
  });
});

// --- an APP has its live OWNER AGENT's reach --------------------------------
//
// Nil, 2026-10-18: an app has the exact reach of the agent that owns it, read
// live, except for the routes below (Lead ruling, task c0204eb6). Walked over the
// whole table with identities built by the shipping resolver, so the
// manager-match and killed-owner branches are the ones under test.

// Allowed to the owner agent, refused to its app: the app would be recorded as
// a member or as the agent, or the route acts in the agent's own chat,
// session, outbox or token.
const APP_REFUSED_OPIDS = [
  // No chat, session, outbox or token of its own.
  "agents.readFile",
  "agents.diff",
  "agents.editFile",
  "agents.terminalCommand",
  "agents.secretRequest",
  "agents.sudoRequest",
  "agents.createAsk",
  "agents.listAsks",
  "agents.getAsk",
  "agents.getAskFile",
  "agents.editAsk",
  "agents.deleteAsk",
  "agents.previewUrl",
  "agents.browser",
  "agents.computer",
  "agents.handoff",
  "agents.runCommand",
  "agents.listScheduledMessages",
  "agents.cancelScheduledMessage",
  "agentConnections.list",
  "apiTokenInbox.send",
  "pager.raise",
  // A WhatsApp reply speaks as the row's agent, to a contact (slice 2b).
  "messaging.reply",
  // A chat's messages are the row's agent's to read (task 682fd65a).
  "messaging.read",
  "messaging.routes",
  // No app shape in the record: it would name the member.
  "agents.sendMessage",
  "agents.editMessage",
  "agents.respondInteraction",
  "agents.sendNow",
  "membersChat.page",
  "membersChat.post",
  "membersChat.pin",
  "membersChat.thumbsUp",
  "membersChat.edit",
  "membersChat.delete",
  "membersChat.markRead",
  "membersChat.upload",
  "membersChat.getFile",
  "roomChat.page",
  "roomChat.post",
  "roomChat.pin",
  "roomChat.thumbsUp",
  "roomChat.edit",
  "roomChat.delete",
  "roomChat.markRead",
  "roomChat.upload",
  "roomChat.getFile",
  "memberDms.list",
  "memberDms.page",
  "memberDms.post",
  "memberDms.thumbsUp",
  "memberDms.edit",
  "memberDms.delete",
  "memberDms.markRead",
  "memberDms.upload",
  "memberDms.getFile",
  "cron.create",
  "cron.runNow",
  "cron.runMessage",
  "cron.editRunMessage",
  // The stop note would name a member.
  "agents.abort",
  // App code does not read the agent reference.
  "agentReference.list",
  "agentReference.get",
  // A browser session's routes, which `authenticated` keeps from every app.
  "sessions.logout",
  "validate.env",
  // Chat attachments: `authenticated` keeps every app out, as the legacy wall
  // did (opening a route class to apps is its own decision).
  "chatFiles.upload",
  "chatFiles.get",
  "chatFiles.getImage",
  // App code serves strangers: it neither locks the office nor starts an
  // export of it (task cdd7883d), nor restarts it (task d3d229a8).
  "office.lockdown",
  "office.restart",
  "office.checkForRelease",
  "office.startExport",
  "office.exportStatus",
  // Nor does it read or cancel a move of the office (task 78733adf).
  "office.getMove",
  "office.cancelMove",
  "office.getMoveIn",
  "office.rerunMoveInPreflight",
  "office.copyMoveInLive",
  "office.retryMoveIn",
  "office.cancelMoveIn",
  // The member's browsers and computers (task 1901f7af): `authenticated`
  // keeps every app out; nobody asked for app code to pair a member's device.
  "browser.download",
  "browser.get",
  "browser.pair",
  "browser.revoke",
  "browser.revokeOne",
  "browser.reload",
  "computer.download",
  "computer.downloadMac",
  "computer.get",
  "computer.pair",
  "computer.revokeOne",
];

// An ORDINARY agent may also clear its own conversation, and take back its own
// queued messages (task e17989e0); an app has no conversation and sends under
// no agent id of its own.
// An app does not get its ordinary owner's agent:spawn either (task eb98cff1):
// app code serves strangers. A privileged owner's app keeps agent:manage.
const APP_REFUSED_SELF_ONLY_OPIDS = [
  "agents.newConversation",
  "agents.cancelQueued",
  "agents.spawn",
  // Nor its model listing, which agent:spawn opens (task e340753f).
  "backends.listModels",
];

describe("route table: an APP has its live owner agent's reach", () => {
  const generousDeps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u-owner",
    cronjobCreatorUserId: () => "u-owner",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u-owner",
    webhookOwnerUserId: () => "u-owner",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u-owner",
    killedAgentManagerUserId: () => "u-owner",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  // :id is the owner agent itself, so every self-bound route is open to the
  // agent and the walk shows what the app does NOT get.
  const params = {
    id: "a-owner",
    name: "hello",
    username: "alice",
    roomId: "r1",
    sessionPrefix: "abc",
    cronjobId: "j1",
    runId: "run-1",
    taskId: "t1",
    scheduledId: "s1",
    askId: "k1",
    interactionId: "i1",
    logEntryId: "l1",
    messageId: "m1",
    tokenId: "tok1",
  };
  const body = { senderAgentId: "a-owner", roomId: "r1", role: "member" };
  const store = {
    lookup: () => ({ appName: "hello", userId: "u-owner" }),
  } as unknown as AppTokenStore;
  const owned = () => ({ userId: "u-owner", createdByAgentId: "a-owner" });
  const ownerAgent =
    (priv: boolean, userId: string | null = "u-owner"): AppOwnerAgentResolver =>
    (agentId) =>
      agentId === "a-owner"
        ? { agentId, userId, access: priv ? "privileged" : "standard" }
        : null;
  const appWith = (resolveAgent: AppOwnerAgentResolver): Identity =>
    appIdentityFromToken("raw", store, owned, resolveAgent)!;
  const agent = (privileged: boolean): Identity => ({
    scope: "agent",
    userId: "u-owner",
    agentId: "a-owner",
    role: "member",
    capabilities: agentCapabilities(privileged),
  });
  const reach = (identity: Identity): Set<string> =>
    new Set(
      API_ROUTES.filter(
        (r) =>
          r.auth.kind !== "public" &&
          runAuthorize(r.auth, identity, params, body, generousDeps).ok,
      ).map((r) => r.opId),
    );

  for (const privileged of [false, true]) {
    const label = privileged ? "a privileged" : "an ordinary";
    it(`equals ${label} owner agent's reach, minus the refused routes, plus the app-self routes`, () => {
      const app = appWith(ownerAgent(privileged));
      // The enabling condition: the resolver found the owner.
      expect(app.ownerAgentId).toBe("a-owner");
      const appReach = reach(app);
      const agentReach = reach(agent(privileged));
      const onlyAgent = [...agentReach].filter((op) => !appReach.has(op));
      const onlyApp = [...appReach].filter((op) => !agentReach.has(op));
      const refused = [
        ...APP_REFUSED_OPIDS,
        ...(privileged ? [] : APP_REFUSED_SELF_ONLY_OPIDS),
      ];
      expect(onlyAgent.sort()).toEqual(
        refused.filter((op) => agentReach.has(op)).sort(),
      );
      expect(onlyApp.sort()).toEqual([...APP_REACHABLE_OPIDS].sort());
    });
  }

  it("names no refused route that the privileged owner agent cannot reach", () => {
    const agentReach = reach(agent(true));
    expect(APP_REFUSED_OPIDS.filter((op) => !agentReach.has(op))).toEqual([]);
  });

  it("falls back to the app-self routes when the owner is gone, has another manager, or the app has no manager", () => {
    for (const resolveAgent of [
      (() => null) as AppOwnerAgentResolver,
      ownerAgent(true, "u-other"),
    ]) {
      const app = appWith(resolveAgent);
      expect(app.ownerAgentId).toBeUndefined();
      expect([...reach(app)].sort()).toEqual([...APP_REACHABLE_OPIDS].sort());
    }
    // An app built by an agent with no manager: both user ids are null, and
    // two nulls are not the same manager.
    const orphan = appIdentityFromToken(
      "raw",
      store,
      () => ({ userId: null, createdByAgentId: "a-owner" }),
      ownerAgent(true, null),
    )!;
    expect(orphan.ownerAgentId).toBeUndefined();
    expect(orphan.capabilities).toEqual(appCapabilities(null));
  });

  // For every owner set, the property in rules/capability.cedar (slice 23).
  it("never holds secret:show", () => {
    expect(appWith(ownerAgent(true)).capabilities).not.toContain("secret:show");
  });

  // Task 1901f7af: `authenticated` already refuses an app on the device
  // routes; the set keeps it out as well, so a later guard change does not
  // hand a member's devices to app code.
  it("never holds device:manage, though its owner agent does", () => {
    expect(agentCapabilities(false)).toContain("device:manage");
    expect(appWith(ownerAgent(false)).capabilities).not.toContain(
      "device:manage",
    );
  });
});

// listSessions, readQueue and terminal share liveAgentReadAccess (task 11d010ab).
describe("agents.listSessions / readQueue / cancelQueued / terminal non-agent service scopes", () => {
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "room-1",
    userIdForUsername: () => "owner-1",
    cronjobCreatorUserId: () => "owner-1",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "owner-1",
    webhookOwnerUserId: () => "owner-1",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "owner-1",
    killedAgentManagerUserId: () => "owner-1",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };

  it("refuses cron-run and app identities even with accessible-room dependencies", () => {
    for (const opId of [
      "agents.listSessions",
      "agents.readQueue",
      "agents.cancelQueued",
      "agents.terminal",
    ]) {
      expectRefused(opId);
    }
  });

  function expectRefused(opId: string) {
    const route = API_ROUTES.find((candidate) => candidate.opId === opId)!;
    expect(route, opId).toBeDefined();
    const run: Identity = {
      scope: "cron-run",
      userId: "owner-1",
      role: "member",
      cronjobId: "job-1",
      runId: "run-1",
      capabilities: runCapabilities(),
    };
    const app: Identity = {
      scope: "app",
      userId: "owner-1",
      role: "member",
      appName: "hello",
      capabilities: appCapabilities(null),
    };
    expect(
      runAuthorize(route.auth, run, { id: "agent-1" }, undefined, deps).ok,
    ).toBe(false);
    expect(
      runAuthorize(route.auth, app, { id: "agent-1" }, undefined, deps).ok,
    ).toBe(false);
  }
});

// Written before the API guards were widened (task d1908202). This is the
// intended remote-member surface, not a snapshot of whatever today's guards let
// through. The first run against the old guards is deliberately red.
const API_REACHABLE_OPIDS = [
  "audit.list",
  "terminalRecordings.list",
  "terminalRecordings.get",
  "tasks.history",
  "tasks.restore",
  "agentReference.list",
  "agentReference.get",
  "agents.discovery",
  "agents.avatar",
  "agents.spawn",
  "agents.kill",
  "agents.revive",
  "agents.abort",
  "agents.update",
  "agents.readInstructions",
  "agents.setInstructions",
  "agents.readSystemPrompt",
  "agents.previewSystemPrompt",
  "agents.setManager",
  "agents.move",
  "agents.setTopic",
  "agents.regenerateTopic",
  "rooms.swapDesks",
  "agents.sendMessage",
  "agents.respondInteraction",
  "agents.listScheduledMessages",
  "agents.cancelScheduledMessage",
  "agents.editMessage",
  "agents.cancelQueued",
  "agents.readQueue",
  "agents.sendNow",
  "agents.newConversation",
  "agents.handoff",
  "agents.runCommand",
  "agents.resume",
  "agents.listSessions",
  "agents.terminal",
  "secretRequests.save",
  "secretRequests.decline",
  "agents.askHistory",
  "agents.askEvents",
  "asks.list",
  "asks.listOthers",
  "asks.get",
  "asks.reply",
  "asks.dismiss",
  "asks.simplify",
  "asks.rewrite",
  "asks.postpone",
  "asks.ack",
  "asks.setPriority",
  "asks.simplifyUndo",
  "asks.getFile",
  "agents.contextUsage",
  "agents.subscriptionUsage",
  "agents.logs",
  "agents.openFile",
  "agents.saveFile",
  "agents.closeFile",
  "agents.upload",
  "agents.getFile",
  "membersChat.page",
  "membersChat.post",
  "membersChat.pin",
  "membersChat.thumbsUp",
  "membersChat.edit",
  "membersChat.delete",
  "membersChat.markRead",
  "membersChat.upload",
  "membersChat.getFile",
  "roomChat.page",
  "roomChat.post",
  "roomChat.pin",
  "roomChat.thumbsUp",
  "roomChat.edit",
  "roomChat.delete",
  "roomChat.markRead",
  "roomChat.upload",
  "roomChat.getFile",
  "memberDms.list",
  "memberDms.page",
  "memberDms.post",
  "memberDms.thumbsUp",
  "memberDms.edit",
  "memberDms.delete",
  "memberDms.markRead",
  "memberDms.upload",
  "memberDms.getFile",
  "floors.list",
  "floors.add",
  "floors.name",
  "floors.remove",
  "rooms.create",
  "rooms.close",
  "rooms.rename",
  "rooms.getSettings",
  "githubSync.get",
  "githubSync.set",
  "githubSync.delete",
  "rooms.readInstructions",
  "rooms.setInstructions",
  "voice.status",
  "voice.transcribe",
  "voice.speak",
  "memberVoice.get",
  "memberRecordingWords.get",
  "memberVoice.update",
  "memberChat.update",
  "userEnv.get",
  "userEnv.replace",
  "userEnv.set",
  "userEnv.remove",
  "userEnv.names",
  "officeEnv.names",
  "officeEnv.get",
  "officeEnv.replace",
  "officeEnv.set",
  "officeEnv.remove",
  "secrets.list",
  "secrets.create",
  "secrets.rotate",
  "secrets.reveal",
  "secrets.update",
  "secrets.delete",
  "secrets.reissue",
  "secrets.test",
  "officeSecrets.list",
  "officeSecrets.create",
  "officeSecrets.rotate",
  "officeSecrets.reveal",
  "officeSecrets.update",
  "officeSecrets.delete",
  "officeSecrets.reissue",
  "officeSecrets.test",
  "mcpServers.list",
  "mcpServers.create",
  "mcpServers.update",
  "mcpServers.delete",
  "mcpServers.test",
  "mcpServers.signIn",
  "officeMcpServers.list",
  "officeMcpServers.create",
  "officeMcpServers.update",
  "officeMcpServers.delete",
  "officeMcpServers.test",
  "officeMcpServers.signIn",
  "pagerSettings.get",
  "pagerSettings.update",
  "pagerSettings.test",
  "pushDevices.list",
  "pushDevices.add",
  "pushDevices.remove",
  "pushDevices.test",
  "integrationChanges.list",
  "apiTokenInbox.drain",
  "users.readInstructions",
  "users.read",
  "users.osUser.get",
  "users.setInstructions",
  "users.readPinned",
  "users.setPinned",
  "office.getSettings",
  "office.getMemberUsageStatus",
  "office.setSettings",
  "office.enterprise.get",
  "office.enterprise.setEnabled",
  "office.enterprise.setSecret",
  "office.enterprise.check",
  "office.readInstructions",
  "office.setInstructions",
  "validate.cwd",
  "backends.listModels",
  "tasks.list",
  "tasks.get",
  "tasks.create",
  "tasks.update",
  "tasks.claim",
  "tasks.done",
  "tasks.delete",
  "pager.list",
  "pager.get",
  "pager.ack",
  "pager.resolve",
  "apps.list",
  "apps.widget",
  "apps.manifest",
  "apps.get",
  "apps.getThumbnail",
  "apps.setThumbnail",
  "apps.register",
  "apps.update",
  "apps.delete",
  "apps.logs",
  "apps.start",
  "apps.stop",
  "apps.restart",
  "apps.reload",
  "apps.archive",
  "apps.unarchive",
  "webhooks.list",
  "webhooks.get",
  "webhooks.create",
  "webhooks.update",
  "webhooks.delete",
  "webhooks.deliveries",
  "webhooks.dryRun",
  "memory.read",
  "memory.append",
  "memory.replace",
  "skills.usageCounts",
  "skills.catalog",
  "skills.readFile",
  "skills.saveFile",
  "skills.deleteFile",
  "skills.create",
  "cron.list",
  "cron.get",
  "cron.readSystemPrompt",
  "cron.create",
  "cron.update",
  "cron.delete",
  "cron.runNow",
  "cron.listRuns",
  "cron.listAllRuns",
  "cron.getRun",
  "cron.runMessage",
  "cron.editRunMessage",
  "system.backupStatus",
  "system.version",
  "storage.usage",
  "usage.read",
  "storage.retention",
];

describe("route table: usage checks use log-read scope", () => {
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u-owner",
    cronjobCreatorUserId: () => "u-owner",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u-owner",
    webhookOwnerUserId: () => "u-owner",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => false,
    agentManagerUserId: () => "u-owner",
    killedAgentManagerUserId: () => "u-owner",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  const identities: Identity[] = [
    {
      scope: "user",
      userId: "u-owner",
      role: "member",
      capabilities: userCapabilities(),
    },
    {
      scope: "api",
      userId: "u-owner",
      role: "member",
      apiTokenId: "pat-1",
      apiTokenName: "Remote",
      capabilities: apiCapabilities(),
    },
    {
      scope: "agent",
      userId: "u-owner",
      role: "member",
      agentId: "a-caller",
      capabilities: agentCapabilities(false),
    },
    {
      scope: "cron-run",
      userId: "u-owner",
      role: "member",
      cronjobId: "job-1",
      runId: "run-1",
      capabilities: runCapabilities(),
    },
    {
      scope: "app",
      userId: "u-owner",
      role: "member",
      appName: "hello",
      capabilities: appCapabilities(null),
    },
  ];

  it("allows user, API and agent scopes; denies cron-run and app scopes", () => {
    for (const opId of ["agents.contextUsage", "agents.subscriptionUsage"]) {
      const route = API_ROUTES.find((candidate) => candidate.opId === opId)!;
      const outcomes = identities.map(
        (identity) =>
          runAuthorize(route.auth, identity, { id: "a-target" }, {}, deps).ok,
      );
      expect(outcomes).toEqual([true, true, true, false, false]);
    }
  });
});

describe("route table: an API identity authorizes exactly the remote-member surface", () => {
  const apiIdentity: Identity = {
    scope: "api",
    userId: "u-owner",
    role: "owner",
    apiTokenId: "pat-1",
    apiTokenName: "Laptop",
    capabilities: apiCapabilities(),
  };
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u-owner",
    cronjobCreatorUserId: () => "u-owner",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u-owner",
    webhookOwnerUserId: () => "u-owner",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u-owner",
    killedAgentManagerUserId: () => "u-owner",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  it("reaches the independently declared operational routes", () => {
    const allowed: string[] = [];
    for (const route of API_ROUTES) {
      const outcome = runAuthorize(
        route.auth,
        apiIdentity,
        {
          id: "a-1",
          name: "hello",
          username: "alice",
          roomId: "r1",
          scheduledId: "s1",
          runId: "run-1",
        },
        {
          text: "hi",
          senderAgentId: "a-1",
          roomId: "r1",
          targetRoomId: "r1",
          username: "alice",
        },
        deps,
      );
      if (outcome.ok) allowed.push(route.opId);
    }
    expect(allowed).toEqual(API_REACHABLE_OPIDS);
  });
});

describe("member prompt route authority", () => {
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: (name) => (name === "manager" ? "u1" : "u2"),
    cronjobCreatorUserId: () => "u1",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u1",
    webhookOwnerUserId: () => "u1",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => false,
    agentManagerUserId: () => "u1",
    killedAgentManagerUserId: () => "u1",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  it("opens only the member prompt and rename routes to a privileged member's agent", () => {
    const identity: Identity = {
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities: agentCapabilities(true),
    };
    const reachable = API_ROUTES.filter(
      (route) =>
        route.opId.startsWith("users.") &&
        runAuthorize(
          route.auth,
          identity,
          { username: "manager" },
          { instructions: "draft", version: "v" },
          deps,
        ).ok,
    )
      .map((r) => r.opId)
      .sort();
    expect(reachable).toEqual([
      "users.read",
      "users.readInstructions",
      "users.setInstructions",
      "users.update",
    ]);
    for (const opId of reachable) {
      const route = API_ROUTES.find((r) => r.opId === opId)!;
      expect(
        runAuthorize(
          route.auth,
          identity,
          { username: "other" },
          { instructions: "draft", version: "v" },
          deps,
        ).ok,
      ).toBe(false);
      expect(
        runAuthorize(
          route.auth,
          identity,
          { username: "other" },
          { instructions: "draft", version: "v" },
          { ...deps, isOfficeOwnerUserId: () => true },
        ).ok,
      ).toBe(true);
    }
  });
});

// No fallback in defineRoute: a new write must declare audit ownership and its
// resolver, or state why it is a read/bookkeeping operation. Removing a resolver fails this walk.
it("every executor write declares audit ownership or an explicit exclusion", () => {
  for (const route of API_ROUTES) {
    if (["GET", "HEAD"].includes(route.method)) continue;
    expect(route.audit, route.opId).toBeDefined();
    if (route.audit?.owner === "executor")
      expect(typeof route.audit.targets, route.opId).toBe("function");
    else if (route.audit?.owner === "none")
      expect(route.audit.reason.length, route.opId).toBeGreaterThan(0);
    else expect(route.audit?.owner, route.opId).toBe("store");
  }
});
it("audit and restore reject member-owned API tokens and admit owner proxies", () => {
  for (const opId of [
    "audit.list",
    "terminalRecordings.list",
    "terminalRecordings.get",
    "tasks.restore",
  ]) {
    const route = API_ROUTES.find((route) => route.opId === opId)!;
    for (const scope of ["api", "agent"] as const) {
      const identity: Identity = {
        scope,
        userId: "member",
        role: "member",
        capabilities:
          scope === "api" ? apiCapabilities() : agentCapabilities(true),
        ...(scope === "api" ? { apiTokenId: "token" } : { agentId: "agent" }),
      };
      const deps: GuardDeps = {
        hasRoomAccess: () => true,
        roomIdForAgent: () => null,
        userIdForUsername: () => null,
        cronjobCreatorUserId: () => null,
        cronjobCreatorAgentId: () => null,
        agentSpawnerAgentId: () => null,
        appOwnerUserId: () => null,
        webhookOwnerUserId: () => null,
        webhookCreatorAgentId: () => null,
        agentManagerUserId: () => null,
        killedAgentManagerUserId: () => null,
        killedAgentLastRoomId: () => null,
        roomExists: () => false,
        cronRunVisibleTo: () => false,
        apiTokenHeardFrom: () => false,
        isOfficeOwnerUserId: (id) => id === "owner",
      };
      expect(
        runAuthorize(route.auth, identity, {}, undefined, deps),
      ).toMatchObject({ ok: false, status: 403 });
      expect(
        runAuthorize(
          route.auth,
          { ...identity, userId: "owner" },
          {},
          undefined,
          deps,
        ).ok,
      ).toBe(true);
      if (scope === "agent")
        expect(
          runAuthorize(
            route.auth,
            {
              ...identity,
              userId: "owner",
              capabilities: agentCapabilities(false),
            },
            {},
            undefined,
            deps,
          ),
        ).toMatchObject({ ok: false, status: 403 });
    }
  }
});

// Task d0d38eb9: GET /agents and GET /auth/app are table routes outside /api.
// The dispatcher matches the table on every path, so a row outside /api
// answers before the static UI: a new one would shadow a page silently.
describe("route table: rows outside /api", () => {
  it("are exactly the office directory and the app sign-in mint", () => {
    expect(
      API_ROUTES.filter((r) => !r.path.startsWith("/api/"))
        .map((r) => `${r.method} ${r.path}`)
        .sort(),
    ).toEqual(["GET /agents", "GET /auth/app"]);
  });
});

// The dispatcher takes an API_ROUTES match only when the row has a registered
// handler (server/isomux-office.ts); a row without one falls through, before
// the auth wall, to the /api 404 or the static serve. So a request with no
// identity answers 401 on every row that has a handler, and anything else
// names a row whose handler is missing.
describe("route table: every API route has a handler", () => {
  it("answers 401 unauthenticated to a request with no identity on every row", async () => {
    const srv = await startTestServer();
    try {
      await srv.seedOwner("Morgan");
      // The auth wall logs each cookie-less browser path once.
      const log = spyOn(console, "log").mockImplementation(() => {});
      const missing: string[] = [];
      try {
        for (const route of API_ROUTES) {
          const res = await srv.http(route.path.replace(/:\w+/g, "x"), {
            method: route.method,
          });
          const text = await res.text();
          let code: string | undefined;
          try {
            code = (JSON.parse(text) as { error?: { code?: string } }).error
              ?.code;
          } catch {
            code = undefined;
          }
          if (res.status !== 401 || code !== "unauthenticated")
            missing.push(`${route.opId} -> ${res.status} ${code ?? "no code"}`);
        }
      } finally {
        log.mockRestore();
      }
      expect(missing).toEqual([]);
    } finally {
      await srv.stop();
    }
  });
});

// GET /agents (agents.discovery) and an agent's avatar (agents.avatar): every
// office identity, and an API token only with api:discover-agents. Room access
// is granted here, so the capability is the only thing that can refuse; the
// avatar's room half and the app arms are in routes-agent-avatar.test.ts and
// the app-reach walk above.
for (const opId of ["agents.discovery", "agents.avatar"]) {
  describe(`route table: ${opId} reach`, () => {
    const route = API_ROUTES.find((r) => r.opId === opId)!;
    const deps: GuardDeps = {
      hasRoomAccess: () => true,
      roomIdForAgent: () => "r1",
      userIdForUsername: () => null,
      cronjobCreatorUserId: () => null,
      cronjobCreatorAgentId: () => null,
      agentSpawnerAgentId: () => null,
      appOwnerUserId: () => null,
      webhookOwnerUserId: () => null,
      webhookCreatorAgentId: () => null,
      isOfficeOwnerUserId: () => false,
      agentManagerUserId: () => null,
      killedAgentManagerUserId: () => null,
      killedAgentLastRoomId: () => null,
      roomExists: () => false,
      cronRunVisibleTo: () => false,
      apiTokenHeardFrom: () => false,
    };
    const allowed = (identity: Identity): boolean =>
      runAuthorize(route.auth, identity, { id: "a1" }, undefined, deps).ok;
    const api = (capabilities: readonly Capability[]): Identity => ({
      scope: "api",
      userId: "u1",
      role: "member",
      apiTokenId: "pat-1",
      apiTokenName: "Laptop",
      capabilities: [...capabilities],
    });

    it("admits a member, an agent and a cron run", () => {
      expect(route).toBeDefined();
      expect(
        allowed({
          scope: "user",
          userId: "u1",
          role: "member",
          capabilities: userCapabilities(),
        }),
      ).toBe(true);
      expect(
        allowed({
          scope: "agent",
          userId: "u1",
          role: "member",
          agentId: "a1",
          capabilities: agentCapabilities(false),
        }),
      ).toBe(true);
      expect(
        allowed({
          scope: "cron-run",
          userId: "u1",
          role: "member",
          cronjobId: "job-1",
          runId: "run-1",
          capabilities: runCapabilities(),
        }),
      ).toBe(true);
    });

    it("admits an API token only while it holds api:discover-agents", () => {
      // The enabling condition: the full API set holds it.
      expect(apiCapabilities()).toContain("api:discover-agents");
      expect(allowed(api(apiCapabilities()))).toBe(true);
      expect(
        allowed(
          api(apiCapabilities().filter((c) => c !== "api:discover-agents")),
        ),
      ).toBe(false);
    });
  });
}

// Voice input (task 4481e64b): each call spends the caller's user's
// OPENAI_API_KEY. A member, their API token and their agents may spend it; a
// cron run and an app with no owner agent may not. (An app with a live owner
// agent inherits it through appCapabilities, pinned by the owner-reach suite.)
describe("route table: voice routes reach", () => {
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u1",
    cronjobCreatorUserId: () => "u1",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u1",
    webhookOwnerUserId: () => "u1",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u1",
    killedAgentManagerUserId: () => "u1",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  const who: Record<string, Identity> = {
    member: {
      scope: "user",
      userId: "u1",
      role: "member",
      capabilities: userCapabilities(),
    },
    api: {
      scope: "api",
      userId: "u1",
      role: "member",
      apiTokenId: "pat-1",
      apiTokenName: "Laptop",
      capabilities: apiCapabilities(),
    },
    agent: {
      scope: "agent",
      userId: "u1",
      agentId: "a1",
      role: "member",
      capabilities: agentCapabilities(false),
    },
    privilegedAgent: {
      scope: "agent",
      userId: "u1",
      agentId: "a1",
      role: "member",
      capabilities: agentCapabilities(true),
    },
    cronRun: {
      scope: "cron-run",
      userId: "u1",
      cronjobId: "job-1",
      runId: "run-1",
      role: "member",
      capabilities: runCapabilities(),
    },
    app: {
      scope: "app",
      userId: "u1",
      appName: "hello",
      role: "member",
      capabilities: appCapabilities(null),
    },
  };

  it("admits a member, an API token and agents; refuses a cron run and a plain app", () => {
    for (const opId of ["voice.status", "voice.transcribe", "voice.speak"]) {
      const route = API_ROUTES.find((r) => r.opId === opId)!;
      const outcome = Object.fromEntries(
        Object.entries(who).map(([label, identity]) => [
          label,
          runAuthorize(route.auth, identity, {}, undefined, deps),
        ]),
      );
      // toEqual, not toMatchObject: every allowed outcome is the one frozen
      // ALLOW object, and bun 1.4.2's toMatchObject passes a second, different
      // expectation for an actual object it has already matched once.
      const refused = { ok: false, status: 403, code: "forbidden" } as const;
      expect({ opId, outcome }).toEqual({
        opId,
        outcome: {
          member: { ok: true },
          api: { ok: true },
          agent: { ok: true },
          privilegedAgent: { ok: true },
          cronRun: refused,
          app: refused,
        },
      });
    }
  });
});

// Fine-grained API token limits (task 23339bea). The executor refuses a
// limited token any route whose tokenArea its limits do not grant, and any
// route without one; these pin the table side of that contract.
describe("route table: API token areas", () => {
  const apiIdentity: Identity = {
    scope: "api",
    userId: "u-owner",
    role: "owner",
    apiTokenId: "pat-1",
    apiTokenName: "Laptop",
    capabilities: apiCapabilities(),
  };
  const apiStageOne = API_ROUTES.filter((route) =>
    passesRouteStageOne(route.auth, apiIdentity),
  );
  // A route an API token or an agent reaches. The rest are a member's own
  // pages, "always" for a member with a pack (routes-member-pack.test.ts).
  const tokenOrAgentReaches = (route: (typeof API_ROUTES)[number]) =>
    passesRouteStageOne(route.auth, apiIdentity) ||
    passesRouteStageOne(route.auth, {
      scope: "agent",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities: agentCapabilities(true),
    });
  const byOpId = (opId: string) => {
    const route = API_ROUTES.find((r) => r.opId === opId);
    expect(route, opId).toBeDefined();
    return route!;
  };
  // "always" routes a token or an agent reaches only through a capability no
  // limited caller holds (task 259ec6b4). users.update is "always" for a
  // member with a pack, who edits their own record; an agent reaches it only
  // through user:rename, and the test below keeps every holder unlimited.
  const UNLIMITED_ONLY = ["users.update"];

  it("every route an API token passes stage 1 on declares a known area", () => {
    // Authenticated rows pass stage 1 for every identity, so they count too.
    expect(apiStageOne.length).toBeGreaterThan(100);
    const missing = apiStageOne
      .filter((route) => route.tokenArea === undefined)
      .map((route) => route.opId);
    expect(missing).toEqual([]);
    const unknown = API_ROUTES.filter(
      (route) =>
        typeof route.tokenArea === "object" &&
        !(API_TOKEN_AREAS as readonly string[]).includes(route.tokenArea.area),
    ).map((route) => route.opId);
    expect(unknown).toEqual([]);
  });

  it("a route that changes state declares write", () => {
    // A write marked read would let a Read only token change the office.
    // Non-GET routes whose audit owner is "none" are reads or bookkeeping
    // (a preview, a dry run, a drain) and may declare either level.
    const wrong = API_ROUTES.filter(
      (route) =>
        !["GET", "HEAD"].includes(route.method) &&
        route.audit?.owner !== "none" &&
        route.tokenArea !== undefined &&
        (route.tokenArea === "always"
          ? tokenOrAgentReaches(route) && !UNLIMITED_ONLY.includes(route.opId)
          : route.tokenArea.level !== "write"),
    ).map((route) => route.opId);
    expect(wrong).toEqual([]);
  });

  it("only the token's own inbox and the agent reference bypass the limits", () => {
    const always = API_ROUTES.filter(
      (route) =>
        route.tokenArea === "always" &&
        tokenOrAgentReaches(route) &&
        !UNLIMITED_ONLY.includes(route.opId),
    )
      .map((route) => route.opId)
      .sort();
    expect(always).toEqual(
      [
        "agentReference.get",
        "agentReference.list",
        "apiTokenInbox.drain",
      ].sort(),
    );
  });

  it("no caller with limits reaches an unlimited-only route", () => {
    // Limits fall on an API token, an agent below Standard (its token) and
    // the agents of a member with a pack (withMemberPack). A pack's agent
    // ceiling is below Standard, so every Privileged agent is unlimited, and
    // only a Privileged agent (or its app) passes stage 1 here.
    for (const stop of MEMBER_CEILING_STOPS)
      expect([stop, belowStandard(stop)]).toEqual([stop, true]);
    const agent = (capabilities: readonly Capability[]): Identity => ({
      scope: "agent",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities,
    });
    const app = (capabilities: readonly Capability[]): Identity => ({
      scope: "app",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities,
    });
    for (const opId of UNLIMITED_ONLY) {
      const auth = byOpId(opId).auth;
      expect([
        opId,
        passesRouteStageOne(auth, apiIdentity),
        passesRouteStageOne(auth, agent(agentCapabilities(false))),
        passesRouteStageOne(auth, app(appCapabilities(false))),
        passesRouteStageOne(auth, agent(agentCapabilities(true))),
      ]).toEqual([opId, false, false, false, true]);
    }
  });

  it("Read only reaches no route that shows a log, a file, a secret or an assembled prompt", () => {
    // Agent and schedule logs, terminals, the audit log (prompt text), chat
    // and editor files, app output, env values and secret values: each can
    // show a secret. A system prompt assembles memory and every instructions
    // layer, so it would read memory around the memory area.
    const showsSecrets = [
      "agents.logs",
      "agents.listSessions",
      "agents.terminal",
      "agents.askHistory",
      "agents.askEvents",
      "terminalRecordings.list",
      "terminalRecordings.get",
      "audit.list",
      "agents.openFile",
      "agents.getFile",
      "chatFiles.get",
      "chatFiles.getImage",
      "agents.readSystemPrompt",
      "agents.previewSystemPrompt",
      "cron.readSystemPrompt",
      "cron.getRun",
      "apps.logs",
      "userEnv.get",
      "officeEnv.get",
      "secrets.reveal",
      "officeSecrets.reveal",
      "webhooks.readSecret",
    ];
    const reached = showsSecrets.filter(
      (opId) =>
        decide(
          routeRequest(
            "route.area",
            API_TOKEN_PRESETS.readOnly,
            byOpId(opId).tokenArea,
          ),
        ).allow,
    );
    expect(reached).toEqual([]);
    // The preset itself is not empty: it does reach a plain read.
    expect(
      decide(
        routeRequest(
          "route.area",
          API_TOKEN_PRESETS.readOnly,
          byOpId("agents.discovery").tokenArea,
        ),
      ).allow,
    ).toBe(true);
  });

  it("a replies-only token may answer only with a send, an abort or a queue cancel, each on one agent", () => {
    // Task 23339bea, slice 3: every other agents write route (a new
    // conversation, a handoff, send now, an edit, an upload) is an order, not
    // a reply, and the executor refuses it to a replies-only token.
    const reply = API_ROUTES.filter(
      (route) => typeof route.tokenArea === "object" && route.tokenArea.reply,
    );
    expect(reply.map((route) => route.opId).sort()).toEqual(
      ["agents.abort", "agents.cancelQueued", "agents.sendMessage"].sort(),
    );
    for (const route of reply) {
      expect({
        opId: route.opId,
        tokenArea: route.tokenArea,
        agentParam: route.path.startsWith("/api/agents/:id/"),
      }).toEqual({
        opId: route.opId,
        tokenArea: { area: "agents", level: "write", reply: true },
        agentParam: true,
      });
    }
  });

  it("every route an agent passes stage 1 on declares a known area, so a pack limits it", () => {
    // Task e77304b1: an agent below Standard carries its pack as token limits,
    // and the executor refuses a route without an area. An agent route with
    // none is closed to every pack, so a pack could not grant it.
    const agentIdentity: Identity = {
      scope: "agent",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    const agentStageOne = API_ROUTES.filter((route) =>
      passesRouteStageOne(route.auth, agentIdentity),
    );
    expect(agentStageOne.length).toBeGreaterThan(100);
    const missing = agentStageOne
      .filter((route) => route.tokenArea === undefined)
      .map((route) => route.opId);
    expect(missing).toEqual([]);
  });

  it("an agent's own asks are the asks area, at write", () => {
    // The asks write grant is what lets a pack open, list, edit and delete
    // the agent's own asks; answering stays member-only (memberScope).
    for (const opId of [
      "agents.createAsk",
      "agents.listAsks",
      "agents.getAsk",
      "agents.getAskFile",
      "agents.editAsk",
      "agents.deleteAsk",
    ]) {
      expect({ opId, tokenArea: byOpId(opId).tokenArea }).toEqual({
        opId,
        tokenArea: { area: "asks", level: "write" },
      });
    }
  });

  it("every agents and agentManagement write says which agent the pack rule checks", () => {
    // Task 134b8f77: the executor checks the agent a write reaches against the
    // sender's pack. A write route missing from the table would skip the rule,
    // so the table covers exactly these routes.
    const writes = API_ROUTES.filter(
      (route) =>
        typeof route.tokenArea === "object" &&
        (route.tokenArea.area === "agents" ||
          route.tokenArea.area === "agentManagement") &&
        route.tokenArea.level === "write",
    );
    expect(writes.length).toBeGreaterThan(10);
    expect(Object.keys(AGENT_WRITE_FIT_TABLE).sort()).toEqual(
      writes.map((route) => route.opId).sort(),
    );
    for (const route of writes) {
      const fit = AGENT_WRITE_FIT_TABLE[route.opId];
      expect({
        opId: route.opId,
        well: !fit
          ? "missing"
          : fit.kind === "param"
            ? route.path.includes(`/:${fit.name}`)
            : fit.kind === "exempt"
              ? fit.reason.trim().length > 0
              : true,
      }).toEqual({ opId: route.opId, well: true });
    }
    // A reply route checks the agent it answers; a spawn or a revive checks
    // the agent it makes.
    for (const opId of [
      "agents.sendMessage",
      "agents.abort",
      "agents.cancelQueued",
      "agents.cancelScheduledMessage",
    ]) {
      expect({ opId, fit: AGENT_WRITE_FIT_TABLE[opId] }).toEqual({
        opId,
        fit: { kind: "param", name: "id" },
      });
    }
    for (const opId of ["agents.spawn", "agents.revive"]) {
      expect({ opId, kind: AGENT_WRITE_FIT_TABLE[opId]?.kind }).toEqual({
        opId,
        kind: "result",
      });
    }
  });

  it("a room's GitHub link is an environment write", () => {
    // The link points an office secret at a repo the caller names, so the
    // token would read private issues through the member's GitHub token.
    for (const opId of ["githubSync.set", "githubSync.delete"]) {
      expect({ opId, tokenArea: byOpId(opId).tokenArea }).toEqual({
        opId,
        tokenArea: { area: "environment", level: "write" },
      });
    }
  });
});
