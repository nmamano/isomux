// Route table: every route an agent reaches is on an agent reference page, or
// exempt by name.

import { describe, it, expect } from "bun:test";
import { API_ROUTES } from "../routes/table.ts";
import { runAuthorize } from "../routes/executor.ts";
import type { Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import {
  AGENT_ROUTE_REFERENCE_EXEMPTIONS,
  AGENT_ROUTE_REFERENCE_TOPICS,
  agentReferenceContent,
} from "../agent-reference.ts";
import { agentCapabilities } from "../policy/capabilities.ts";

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
