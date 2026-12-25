// Route table: who reaches the variables, secrets, MCP servers and connection
// lists of a member and of the office.

import { describe, it, expect } from "bun:test";
import { API_ROUTES } from "../routes/table.ts";
import { runAuthorize } from "../routes/executor.ts";
import type { Capability, Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";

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
      "officeVoice.update",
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
      "officeVoice.get",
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
