// A provider-remove ask (task e45ae707), through the real server: the member
// removes one credential of a Claude or Codex account - its sign-in, its API
// key or its cloud entry - of their own or of the office. Apply sends the
// Model providers page's own request as the member, and the ask closes when
// the credential is gone, by the card or by hand. A sign-in that cannot be
// told is not gone: its check failed, or a new sign-in waits or was cut.
//
// Seam: startTestServer() with fake account clients. A Claude folder is
// signed in when its credentials file is there, a Codex one when `codexIn`
// holds it.

import { beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { actionAskOffice, outcome } from "./action-ask-office.ts";
import {
  readClaudeCloudEntry,
  removeClaudeCloudEntry,
} from "../claude-cloud-entries.ts";
import {
  readProviderApiKey,
  removeProviderApiKey,
} from "../provider-api-keys.ts";
import {
  activatePersonalProvider,
  personalProviderHome,
} from "../provider-homes.ts";

const start = actionAskOffice();

type Provider = "claude" | "codex";
type Scope = "personal" | "office";
type Credential = "sign-in" | "api-key" | "cloud";

const codexIn = new Set<string>();
// Set: every account check fails.
let checksFail = false;
let checks = 0;
// Ends the Codex sign-in that waits, with an error.
let cutLogin: () => void = () => {};
beforeEach(() => {
  codexIn.clear();
  checksFail = false;
  checks = 0;
  // The office's stores are shared by the cases of this process.
  removeClaudeCloudEntry({ office: true });
  for (const p of ["claude", "codex"] as const)
    removeProviderApiKey(p, { office: true });
});

const claudeFile = (dir: string) => join(dir, ".credentials.json");
const read = (connected: boolean) => async () => {
  checks++;
  if (checksFail) throw new Error("the check failed");
  return { connected };
};
async function office() {
  const o = await start({
    startServer: {
      createClaudeAccountClient: (env) =>
        ({
          start: async () => {},
          read: async () =>
            read(existsSync(claudeFile(env?.CLAUDE_CONFIG_DIR ?? "")))(),
          close: async () => {},
        }) as never,
      createCodexAccountClient: (env) => {
        const dir = env?.CODEX_HOME ?? "";
        return {
          start: async () => {},
          login: async () => ({ loginId: "l", authUrl: "https://x.test/" }),
          waitForCompletion: () =>
            new Promise((_, reject) => {
              cutLogin = () => reject(new Error("cut"));
            }),
          cancel: async () => {},
          logout: async () => void codexIn.delete(dir),
          read: async () => read(codexIn.has(dir))(),
          close: async () => {},
        } as never;
      },
    },
  });
  const me = (
    path: string,
    body: unknown,
    who: "Morgan" | "Casey" = "Morgan",
  ) =>
    o.asSession(
      o.members[who].session,
      "POST",
      `/api/me/provider-accounts/${path}`,
      body,
    );
  return {
    ...o,
    me,
    // The member's own sign-in of an engine.
    signIn(provider: Provider, who: "Morgan" | "Casey" = "Morgan") {
      const { id } = o.members[who];
      const home = personalProviderHome(id, provider);
      mkdirSync(home, { recursive: true });
      if (provider === "claude") writeFileSync(claudeFile(home), "{}");
      else codexIn.add(home);
      activatePersonalProvider(id, provider);
      return () =>
        provider === "claude"
          ? existsSync(claudeFile(home))
          : codexIn.has(home);
    },
    async setKey(provider: Provider, scope: Scope) {
      const res = await me(`${provider}/api-key`, {
        scope,
        key: "sk-test-0000000000000001",
      });
      expect(res.status).toBe(200);
      const owner =
        scope === "office"
          ? { office: true as const }
          : { userId: o.members.Morgan.id };
      return () => readProviderApiKey(provider, owner) !== null;
    },
    async setCloud(scope: Scope) {
      const res = await me("claude/cloud", {
        scope,
        entry: {
          cloud: "bedrock",
          region: "us-west-2",
          credential: { kind: "machine" },
        },
      });
      expect(res.status).toBe(200);
      const owner =
        scope === "office"
          ? { office: true as const }
          : { userId: o.members.Morgan.id };
      return () => readClaudeCloudEntry(owner) !== null;
    },
  };
}

const remove = (
  provider: unknown,
  credential: unknown,
  scope?: unknown,
): Record<string, unknown> => ({
  kind: "provider-remove",
  provider,
  credential,
  ...(scope === undefined ? {} : { scope }),
});
// The page's own request that removes it.
const PATHS: Record<Credential, string> = {
  "sign-in": "disconnect",
  "api-key": "api-key/remove",
  cloud: "cloud/remove",
};

describe("a provider-remove ask", () => {
  it("is done (409 step_done) for a credential that is not there, whatever the other scope or engine has", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setKey("claude", "office");
    await o.setCloud("office");
    o.signIn("codex");
    for (const step of [
      remove("claude", "api-key", "personal"),
      remove("claude", "cloud", "personal"),
      remove("claude", "sign-in", "personal"),
      remove("codex", "api-key", "office"),
      remove("codex", "sign-in", "office"),
    ])
      expect({ step, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        step,
        status: 409,
        code: "step_done",
      });
  });

  it.each([
    ["claude", "sign-in", "personal"],
    ["codex", "sign-in", "personal"],
    ["claude", "api-key", "personal"],
    ["codex", "api-key", "office"],
    ["claude", "cloud", "personal"],
    ["claude", "cloud", "office"],
  ] as [Provider, Credential, Scope][])(
    "opens for a %s %s (%s) and changes nothing; Apply removes it alone and closes the ask; one removed by hand closes it too",
    async (provider, credential, scope) => {
      const o = await office();
      const asker = await o.spawn("Asker");
      const make = async () =>
        credential === "sign-in"
          ? o.signIn(provider)
          : credential === "api-key"
            ? await o.setKey(provider, scope)
            : await o.setCloud(scope);
      const there = await make();
      // Another credential of the same scope, which stays.
      const other =
        credential === "api-key"
          ? o.signIn(provider)
          : await o.setKey(provider, scope);
      const step = remove(provider, credential, scope);

      const entry = await o.opened(asker.id, step);
      expect(entry.step as unknown).toEqual(step);
      await o.staysOpen(asker.id, entry.id);
      expect(there()).toBe(true);
      expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
      expect([there(), other()]).toEqual([false, true]);
      await o.closesDone(asker.id, entry.id);
      expect(o.stepLines(asker.id).length).toBe(1);

      await make();
      // The office keeps an account's status for a while.
      if (credential === "sign-in")
        expect((await o.me("refresh", {})).status).toBe(200);
      const byHand = await o.opened(asker.id, step);
      expect(
        (await o.me(`${provider}/${PATHS[credential]}`, { scope })).status,
      ).toBe(200);
      await o.closesDone(asker.id, byHand.id);
    },
  );

  it("refuses a step that is not well formed: 400 invalid_request; with no scope it is the member's own", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setKey("claude", "personal");
    const bad: [string, Record<string, unknown>][] = [
      ["an unknown provider", remove("opencode", "api-key")],
      ["no provider", { kind: "provider-remove", credential: "api-key" }],
      ["an unknown credential", remove("claude", "password")],
      ["no credential", { kind: "provider-remove", provider: "claude" }],
      ["a cloud entry of Codex", remove("codex", "cloud")],
      ["an unknown scope", remove("claude", "api-key", "room")],
      ["an extra key", { ...remove("claude", "api-key"), key: "sk" }],
    ];
    for (const [label, step] of bad)
      expect({ label, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        label,
        status: 400,
        code: "invalid_request",
      });
    const entry = await o.opened(asker.id, remove("claude", "api-key"));
    expect(entry.step as unknown).toEqual(
      remove("claude", "api-key", "personal"),
    );
  });

  it("asks who a sign-in ask may ask: the manager for their own, an office owner for the office's; a refusal does not say what is there", async () => {
    const o = await office();
    const caseys = await o.spawn("CaseyAgent", "Casey");
    const { Morgan } = o.members;
    const personal = remove("claude", "api-key", "personal");
    const shared = remove("claude", "api-key", "office");
    const refused = async () => [
      await o.ask(caseys.id, personal, Morgan.name),
      await o.ask(caseys.id, shared),
    ];
    const none = await refused();
    expect(none.map(outcome)).toEqual([
      { status: 400, code: "invalid_request" },
      { status: 403, code: "member_not_allowed" },
    ]);
    await o.setKey("claude", "personal");
    await o.setKey("claude", "office");
    expect(await refused()).toEqual(none);
    // The owner, asked by another manager's agent.
    await o.opened(caseys.id, shared, Morgan.name);
  });

  it("an owner who is one no more cannot Apply an office removal: refused, the key kept, the ask open", async () => {
    const o = await office();
    const { Morgan, Casey } = o.members;
    const asker = await o.spawn("Asker", "Casey");
    const role = async (to: string) =>
      (
        await o.asSession(Morgan.session, "PATCH", `/api/users/${Casey.name}`, {
          role: to,
        })
      ).status;
    expect(await role("owner")).toBe(200);
    const there = await o.setKey("codex", "office");
    const entry = await o.opened(
      asker.id,
      remove("codex", "api-key", "office"),
    );
    expect(await role("member")).toBe(200);
    expect((await o.apply("Casey", entry.id)).status).toBe(403);
    expect(there()).toBe(true);
    await o.staysOpen(asker.id, entry.id);
  });

  it("asks no account for a key or a cloud entry", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setKey("claude", "personal");
    await o.setCloud("personal");
    for (const credential of ["api-key", "cloud"]) {
      const before = checks;
      await o.opened(asker.id, remove("claude", credential));
      expect({ credential, checks: checks - before }).toEqual({
        credential,
        checks: 0,
      });
    }
  });
});

describe("a sign-in that cannot be told is not signed out", () => {
  it("stays open while the check fails, and a new ask opens", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const there = o.signIn("claude");
    checksFail = true;
    const step = remove("claude", "sign-in");
    const entry = await o.opened(asker.id, step);
    expect((await o.me("refresh", {})).status).toBe(200);
    await o.staysOpen(asker.id, entry.id);
    checksFail = false;
    expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
    expect(there()).toBe(false);
    await o.closesDone(asker.id, entry.id);
  });

  it("stays open while a new Codex sign-in waits, and after it was cut", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const there = o.signIn("codex");
    const step = remove("codex", "sign-in");
    const entry = await o.opened(asker.id, step);
    const login = await o.me("codex/login", { scope: "personal" });
    // The wire of the sign-in that waits says not_connected.
    expect(login).toMatchObject({
      status: 200,
      body: {
        account: {
          accountStatus: "not_connected",
          loginStatus: "waiting_external",
        },
      },
    });
    await o.staysOpen(asker.id, entry.id);
    await o.opened(asker.id, step);

    cutLogin();
    await o.staysOpen(asker.id, entry.id);
    expect(there()).toBe(true);
    expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
    expect(there()).toBe(false);
    await o.closesDone(asker.id, entry.id);
  });
});

describe("a provider-remove ask from /mcp", () => {
  it("open_ask keeps the credential and the scope", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setCloud("office");
    const open = await o.mcpAsk(asker.id);
    const step = remove("claude", "cloud", "office");
    expect(await open(step)).toEqual(step);
  });
});
