// Route table: who reaches single routes that no other routes-table file
// covers.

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

// GET /agents (agents.discovery) and an agent's avatar (agents.avatar): every
// office identity, and an API token only with api:discover-agents. Room access
// is granted here, so the capability is the only thing that can refuse; the
// avatar's room half and the app arms are in routes-agent-avatar.test.ts and
// the app-reach walk in routes-table-apps.test.ts.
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
