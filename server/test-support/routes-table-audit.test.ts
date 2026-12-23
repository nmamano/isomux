// Route table: which writes the audit log records, and who reads it.

import { it, expect } from "bun:test";
import { API_ROUTES } from "../routes/table.ts";
import { runAuthorize } from "../routes/executor.ts";
import type { Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import { apiCapabilities, agentCapabilities } from "../policy/capabilities.ts";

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
