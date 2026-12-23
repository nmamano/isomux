// Route table: who reaches the model provider sign-in routes, and what their
// handlers pass on.

import { describe, it, expect } from "bun:test";
import { API_ROUTES } from "../routes/table.ts";
import { runAuthorize } from "../routes/executor.ts";
import type { Identity } from "../identity/index.ts";
import { providerAccountsHandlers } from "../routes/handlers/provider-accounts.ts";
import { userCapabilities, agentCapabilities } from "../policy/capabilities.ts";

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
