import { describe, expect, it } from "bun:test";
import { homedir, tmpdir } from "node:os";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { ProviderAccountManager } from "./provider-account-manager.ts";
import type { ClaudeCloudEntry, ProviderLoginWire } from "../shared/types.ts";
import { ClaudeAccountClient } from "./backends/claude/account.ts";
import { ISOMUX_CODEX_HOME } from "./backends/codex/native-bin.ts";
import {
  managedUserEnvExists,
  removeManagedUserEnv,
  writeManagedUserEnv,
} from "./user-env.ts";
import { MemberClosedError, beginMemberRemoval } from "./member-removal.ts";
import { tagMemberEnv } from "./agent-host.ts";
import { isMemberEnv } from "./member-hosts.ts";
import { setMemberSwitchPhase } from "./agent-host-work.ts";
import { isolateMember } from "./test-support/member-host-fixture.ts";
import { createMember, deleteUserById } from "./users.ts";
import {
  setProviderFallbackForTests,
  type ProviderFallback,
} from "./provider-fallback.ts";

// The office fallback's account changes (task 2008c993): a member's own
// sign-in or sign-out ends their fallback entry for that provider. Runs `body`
// with a fallback that records each change, and puts the office's back.
async function withFallbackChanges(
  body: (changes: Array<[string, string]>) => Promise<void>,
): Promise<void> {
  const changes: Array<[string, string]> = [];
  const recording: ProviderFallback = {
    isEnabled: () => true,
    setEnabled: () => {},
    entry: () => null,
    start: () => {},
    accountChanged: (userId, provider) => {
      changes.push([userId, provider]);
    },
  };
  const previous = setProviderFallbackForTests(recording);
  try {
    await body(changes);
  } finally {
    setProviderFallbackForTests(previous);
  }
}

const disconnectedAccountClient = () => ({
  start: async () => {},
  read: async () => ({ connected: false }),
  close: async () => {},
});

describe("ProviderAccountManager", () => {
  it("evicts a timed-out shared probe so a second read starts a fresh probe", async () => {
    let starts = 0;
    const timeouts: Array<() => void> = [];
    const manager = new ProviderAccountManager(
      () => {},
      (() => ({
        start: () => {
          starts++;
          return new Promise<void>(() => {});
        },
        read: async () => ({ connected: false }),
        close: async () => {},
      })) as never,
      undefined,
      (id) => id,
      () => ({}),
      disconnectedAccountClient as never,
      () => ({}),
      () => ({}),
      () => ({}),
      () => [{ id: "member" }],
      () => "/tmp/timed-out-probe",
      () => "/tmp/timed-out-probe",
      () => false,
      () => {},
      () => {},
      (onTimeout) => {
        timeouts.push(onTimeout);
        return () => {
          const index = timeouts.indexOf(onTimeout);
          if (index >= 0) timeouts.splice(index, 1);
        };
      },
    );

    const first = manager.list("member");
    await Promise.resolve();
    expect(starts).toBe(1);
    timeouts.shift()!();
    const firstAccounts = await first;
    expect(
      firstAccounts.find(
        (account) => account.provider === "codex" && account.scope === "office",
      ),
    ).toMatchObject({
      accountStatus: "unavailable",
      canBrowserLogin: true,
      error: "",
    });

    const second = manager.list("member");
    await Promise.resolve();
    expect(starts).toBe(2);
    timeouts.shift()!();
    await second;
  });

  for (const selector of [
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
  ]) {
    // Task e1aabe70: the member's own cloud is their personal entry (its
    // save turned the personal scope on), no longer a variable.
    it(`probes a personal ${selector} entry without signing in an OAuth home`, async () => {
      let connected = true;
      let probes = 0;
      const entry: ClaudeCloudEntry =
        selector === "CLAUDE_CODE_USE_BEDROCK"
          ? {
              cloud: "bedrock",
              region: "us-east-1",
              credential: { kind: "machine" },
            }
          : {
              cloud: "vertex",
              projectId: "proj-cloud-1",
              region: "global",
              credential: { kind: "machine" },
            };
      const manager = new ProviderAccountManager(
        () => {},
        disconnectedAccountClient as never,
        undefined,
        (id) => id,
        () => ({ [selector]: "1" }),
        (() => ({
          start: async () => {
            probes++;
          },
          read: async () => ({ connected }),
          close: async () => {},
        })) as never,
        () => ({}),
        () => ({}),
        () => ({}),
        () => [{ id: "cloud-member" }],
        () => "/tmp/cloud-personal",
        () => "/tmp/cloud-personal",
        () => true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        (owner) => ("userId" in owner ? entry : null),
        () => null,
      );
      const personal = (accounts: Awaited<ReturnType<typeof manager.list>>) =>
        accounts.find(
          (value) => value.provider === "claude" && value.scope === "personal",
        );
      expect(personal(await manager.list("cloud-member"))?.accountStatus).toBe(
        "connected",
      );
      expect(manager.effectiveTarget("cloud-member", "claude").scope).toBe(
        "personal",
      );
      expect(probes).toBe(2);
      expect(
        personal((await manager.cachedList("cloud-member"))!)?.accountStatus,
      ).toBe("connected");
      expect((await manager.memberStatuses("cloud-member"))[0].status).toBe(
        "connected",
      );
      connected = false;
      expect(
        personal(await manager.list("cloud-member", true))?.accountStatus,
      ).toBe("not_connected");
    });

    it(`keeps office ${selector} out of the personal account probe`, async () => {
      const seen: Array<Record<string, string | undefined>> = [];
      const manager = new ProviderAccountManager(
        () => {},
        disconnectedAccountClient as never,
        undefined,
        (id) => id,
        () => ({ [selector]: "1" }),
        ((env: Record<string, string | undefined>) => {
          seen.push(env);
          return disconnectedAccountClient();
        }) as never,
        () => ({ [selector]: "1" }),
        () => ({}),
        () => ({}),
        () => [{ id: "cloud-member" }],
        () => "/tmp/cloud-personal",
        () => "/tmp/cloud-personal",
        () => true,
      );
      await manager.list("cloud-member");
      expect(manager.effectiveTarget("cloud-member", "claude").scope).toBe(
        "office",
      );
      expect(seen).toHaveLength(2);
      expect(
        seen.find((env) => env.CLAUDE_CONFIG_DIR === "/tmp/cloud-personal")?.[
          selector
        ],
      ).toBe("");
      expect(
        seen.find((env) => env.CLAUDE_CONFIG_DIR !== "/tmp/cloud-personal")?.[
          selector
        ],
      ).toBe("1");
    });
  }

  // Task e1aabe70: the card names the scope the merge picks the cloud entry
  // from. A member's own config folder makes it theirs, from a variable or a
  // secret, without the personal scope turned on.
  for (const [folderSource, scope] of [
    ["member_secret", "personal"],
    ["member_variable", "personal"],
    ["office_secret", "office"],
    [null, "office"],
  ] as const) {
    it(`names the ${scope} cloud entry for a ${folderSource ?? "missing"} config folder`, () => {
      const entry: ClaudeCloudEntry = {
        cloud: "bedrock",
        region: "us-east-1",
        credential: { kind: "machine" },
      };
      const manager = new ProviderAccountManager(
        () => {},
        disconnectedAccountClient as never,
        undefined,
        (id) => id,
        () => ({ CLAUDE_CODE_USE_BEDROCK: "1" }),
        undefined,
        () => ({}),
        () => ({}),
        () => ({}),
        () => [{ id: "cloud-member" }],
        () => "/tmp/cloud-personal",
        () => "/tmp/cloud-personal",
        () => false,
        undefined,
        undefined,
        undefined,
        (_userId, name) => (name === "CLAUDE_CONFIG_DIR" ? folderSource : null),
        undefined,
        undefined,
        () => entry,
        () => null,
      );
      expect(manager.effectiveTarget("cloud-member", "claude").scope).toBe(
        scope,
      );
    });
  }

  it("resolves managed CODEX_HOME and CLAUDE_CONFIG_DIR as explicitDirectory", async () => {
    const id = "managed-directory-member";
    const codexDir = resolve("/tmp/managed-member-codex");
    const claudeDir = resolve("/tmp/managed-member-claude");
    const seen: Array<Record<string, string | undefined>> = [];
    const client = (env: Record<string, string | undefined>) => {
      seen.push(env);
      return disconnectedAccountClient();
    };
    const manager = new ProviderAccountManager(
      () => {},
      client as never,
      undefined,
      (userId) => userId,
      () => ({}),
      client as never,
      () => ({}),
      () => ({}),
      undefined,
      () => [{ id }],
    );
    try {
      writeManagedUserEnv(id, {
        CODEX_HOME: codexDir,
        CLAUDE_CONFIG_DIR: claudeDir,
      });
      const accounts = await manager.list(id);
      for (const provider of ["codex", "claude"] as const) {
        expect(
          accounts.find(
            (account) =>
              account.provider === provider && account.scope === "personal",
          ),
        ).toMatchObject({
          explicitDirectory: true,
          accountStatus: "not_connected",
        });
      }
      expect(seen.some((env) => env.CODEX_HOME === codexDir)).toBe(true);
      expect(seen.some((env) => env.CLAUDE_CONFIG_DIR === claudeDir)).toBe(
        true,
      );
    } finally {
      removeManagedUserEnv(id);
    }
  });

  // Task 5beaa7a5: the office Codex card reads the office's sign-in on the
  // office host. A member env (tagged for an isolated member) sent its
  // reader to the member's runner, which cannot write the office Codex home.
  it("reads the office Codex card with the office env, the personal card with the member's", async () => {
    const user = createMember("IsolatedCodexCard", { role: "member" });
    if (!user.ok) throw new Error(user.error);
    const { id } = user.user;
    const iso = await isolateMember(id);
    const officeDir = resolve("/tmp/t-5beaa7a5-office-codex");
    const personalDir = resolve("/tmp/t-5beaa7a5-personal-codex");
    const memberEnv = tagMemberEnv(
      { MEMBER_SENTINEL: "member-only", PATH: "/usr/bin" },
      id,
    );
    expect(isMemberEnv(memberEnv)).toBe(true);
    const seen: Array<Record<string, string | undefined>> = [];
    const codex = (env: Record<string, string | undefined>) => {
      seen.push(env);
      return disconnectedAccountClient();
    };
    const manager = new ProviderAccountManager(
      () => {},
      codex as never,
      undefined,
      (userId) => userId,
      () => memberEnv,
      disconnectedAccountClient as never,
      () => ({ CODEX_HOME: officeDir, PATH: "/usr/bin" }),
      () => ({}),
      () => ({}),
      () => [{ id }],
      () => personalDir,
      () => personalDir,
      () => true,
      () => {},
      () => {},
      undefined,
      () => null,
    );
    const personalStarts = () =>
      seen.filter((env) => env.CODEX_HOME === personalDir).length;
    try {
      await manager.list(id);
      // An env of a host that the member left starts nothing.
      const before = personalStarts();
      iso.dispose();
      const after = await manager.list(id, true);
      expect(personalStarts()).toBe(before);
      expect(
        after
          .filter((account) => account.provider === "codex")
          .map((account) => [account.scope, account.accountStatus]),
      ).toEqual([
        ["office", "not_connected"],
        ["personal", "unavailable"],
      ]);
    } finally {
      iso.dispose();
      deleteUserById(id);
    }
    const office = seen.filter((env) => env.CODEX_HOME === officeDir);
    const personal = seen.filter((env) => env.CODEX_HOME === personalDir);
    expect(office.length).toBeGreaterThan(0);
    expect(personal.length).toBeGreaterThan(0);
    for (const env of office) {
      expect(isMemberEnv(env)).toBe(false);
      expect(env.MEMBER_SENTINEL).toBeUndefined();
    }
    for (const env of personal) {
      expect(isMemberEnv(env)).toBe(true);
      expect(env.MEMBER_SENTINEL).toBe("member-only");
    }
  });

  // Task 9666533c: the member's host is switched. The office's card is on the
  // office's host, which no switch changes.
  it("starts no personal check while the member's host is switched, and keeps no answer of that time", async () => {
    const id = "switched-codex-member";
    const officeDir = resolve("/tmp/t-9666533c-office-codex");
    const personalDir = resolve("/tmp/t-9666533c-personal-codex");
    const started: Array<string | undefined> = [];
    const client = (env: Record<string, string | undefined>) => {
      started.push(env.CODEX_HOME);
      return {
        start: async () => {},
        read: async () => ({ connected: true }),
        close: async () => {},
      };
    };
    const manager = new ProviderAccountManager(
      () => {},
      client as never,
      undefined,
      (userId) => userId,
      () => ({}),
      disconnectedAccountClient as never,
      () => ({ CODEX_HOME: officeDir }),
      () => ({}),
      () => ({}),
      () => [{ id }],
      () => personalDir,
      () => personalDir,
      (_userId, provider) => provider === "codex",
      () => {},
      () => {},
      undefined,
      () => null,
    );
    const codex = async () =>
      Object.fromEntries(
        (await manager.list(id))
          .filter((account) => account.provider === "codex")
          .map((account) => [account.scope, account.accountStatus]),
      );
    try {
      setMemberSwitchPhase(id, "moving");
      expect(await codex()).toEqual({
        office: "connected",
        personal: "unavailable",
      });
      expect(started).toEqual([officeDir]);
      setMemberSwitchPhase(id, null);
      expect(await codex()).toEqual({
        office: "connected",
        personal: "connected",
      });
      expect(started).toEqual([officeDir, personalDir]);
    } finally {
      setMemberSwitchPhase(id, null);
    }
  });

  it("rejects another member's managed account directory for both providers", async () => {
    const id = "managed-collision-member-a";
    const otherId = "managed-collision-member-b";
    const manager = new ProviderAccountManager(
      () => {},
      disconnectedAccountClient as never,
      undefined,
      (userId) => userId,
      () => ({}),
      disconnectedAccountClient as never,
      () => ({}),
      () => ({}),
      undefined,
      () => [{ id }, { id: otherId }],
    );
    const values = {
      CODEX_HOME: "/tmp/managed-collision-codex",
      CLAUDE_CONFIG_DIR: "/tmp/managed-collision-claude",
    };
    try {
      writeManagedUserEnv(id, values);
      writeManagedUserEnv(otherId, values);
      const personal = async (provider: "codex" | "claude") =>
        (await manager.list(id, true)).find(
          (entry) => entry.provider === provider && entry.scope === "personal",
        );
      for (const provider of ["codex", "claude"] as const)
        expect(await personal(provider)).toMatchObject({
          accountStatus: "unavailable",
          canBrowserLogin: false,
          error: expect.any(String),
        });
      // Positive control: the same directories are fine once the other
      // member no longer claims them.
      removeManagedUserEnv(otherId);
      for (const provider of ["codex", "claude"] as const)
        expect(await personal(provider)).toMatchObject({
          accountStatus: "not_connected",
          canBrowserLogin: true,
        });
    } finally {
      removeManagedUserEnv(id);
      removeManagedUserEnv(otherId);
    }
  });

  it("maps a rejected probe to unknown and keeps the other provider", async () => {
    // Only the active Codex home reaches the environment key, which throws.
    const manager = new ProviderAccountManager(
      () => {},
      disconnectedAccountClient as never,
      undefined,
      () => {
        throw new Error("environment key unreadable");
      },
      () => ({}),
      disconnectedAccountClient as never,
      () => ({}),
      () => ({}),
      () => ({}),
      () => [{ id: "member" }],
      (id, provider) => `/tmp/rejected-probe-${provider}-${id}`,
      undefined,
      (_id, provider) => provider === "codex",
    );
    expect(await manager.memberStatuses("member")).toEqual([
      { provider: "claude", status: "not_connected" },
      { provider: "codex", status: "unknown" },
    ]);
  });

  it("marks external CLI directories by resolved path for both providers", async () => {
    const fake = () => ({
      start: async () => {},
      read: async () => ({ connected: false }),
      close: async () => {},
    });
    const external = new ProviderAccountManager(
      () => {},
      fake as never,
      undefined,
      undefined,
      () => ({}),
      fake as never,
      () => ({
        CODEX_HOME: resolve(homedir(), ".codex"),
        CLAUDE_CONFIG_DIR: resolve(homedir(), ".claude"),
      }),
    );
    const managed = new ProviderAccountManager(
      () => {},
      fake as never,
      undefined,
      undefined,
      () => ({}),
      fake as never,
      () => ({
        CODEX_HOME: "/tmp/isomux-codex",
        CLAUDE_CONFIG_DIR: "/tmp/isomux-claude",
      }),
    );

    const office = async (manager: ProviderAccountManager) =>
      (await manager.list("user-a"))
        .filter((account) => account.scope === "office")
        .map((account) => [account.provider, account.externalCli]);
    expect(await office(external)).toEqual([
      ["codex", true],
      ["claude", true],
    ]);
    expect(await office(managed)).toEqual([
      ["codex", false],
      ["claude", false],
    ]);
  });

  it("invalidates and emits an office disconnect for every member", async () => {
    let connected = true;
    const emitted: Array<{ userId: string; connected: boolean }> = [];
    const fake = () => ({
      start: async () => {},
      read: async () => ({ connected }),
      logout: async () => {
        connected = false;
      },
      close: async () => {},
    });
    const manager = new ProviderAccountManager(
      (userId, accounts) =>
        emitted.push({
          userId,
          connected:
            accounts.find(
              (account) =>
                account.provider === "codex" && account.scope === "office",
            )?.accountStatus === "connected",
        }),
      fake as never,
      undefined,
      (userId) => userId,
      () => ({}),
      fake as never,
      () => ({ CODEX_HOME: "/tmp/isomux-codex" }),
      () => ({}),
      () => ({}),
      () => [{ id: "user-a" }, { id: "user-b" }],
    );
    // Usage readings of the account in this directory go stale (task 967a09d1).
    const changed: Array<[string, string]> = [];
    manager.onAccountChanged = (provider, dir) => changed.push([provider, dir]);
    await manager.list("user-a");
    await manager.list("user-b");

    let result!: Awaited<ReturnType<typeof manager.disconnect>>;
    await withFallbackChanges(async (changes) => {
      result = await manager.disconnect("user-a", "codex", "office");
      // The office sign-in is no member's own account.
      expect(changes).toEqual([]);
    });
    expect(changed).toEqual([["codex", "/tmp/isomux-codex"]]);

    expect(result.ok).toBe(true);
    if (result.ok)
      expect(
        result.value.accounts.find(
          (account) =>
            account.provider === "codex" && account.scope === "office",
        )?.accountStatus,
      ).toBe("not_connected");
    expect(emitted.slice(-2)).toEqual([
      { userId: "user-a", connected: false },
      { userId: "user-b", connected: false },
    ]);
    expect(
      (await manager.list("user-b")).find(
        (account) => account.provider === "codex" && account.scope === "office",
      )?.accountStatus,
    ).toBe("not_connected");
  });

  it("verifies Claude removal before deactivation and accepts an absent credential", async () => {
    const root = mkdtempSync(join(tmpdir(), "provider-disconnect-"));
    const home = resolve(root, "user-a", "claude");
    mkdirSync(home, { recursive: true });
    writeFileSync(resolve(home, ".credentials.json"), "fixture");
    const order: string[] = [];
    const claude = () => ({
      start: async () => {},
      read: async () => {
        const connected = existsSync(resolve(home, ".credentials.json"));
        order.push(`read:${connected}`);
        return { connected };
      },
      close: async () => {},
    });
    const codex = () => ({
      start: async () => {},
      read: async () => ({ connected: false }),
      close: async () => {},
    });
    const manager = new ProviderAccountManager(
      () => {},
      codex as never,
      undefined,
      undefined,
      () => ({}),
      claude as never,
      () => ({}),
      () => ({}),
      () => ({}),
      () => [{ id: "user-a" }],
      () => home,
      () => home,
      () => true,
      () => {},
      () => order.push("deactivate"),
    );
    const changed: Array<[string, string]> = [];
    manager.onAccountChanged = (provider, dir) => changed.push([provider, dir]);

    let result!: Awaited<ReturnType<typeof manager.disconnect>>;
    await withFallbackChanges(async (changes) => {
      result = await manager.disconnect("user-a", "claude", "personal");
      expect(changes).toEqual([["user-a", "claude"]]);
    });
    expect(changed).toEqual([["claude", home]]);

    expect(result.ok).toBe(true);
    if (result.ok)
      expect(
        result.value.accounts.find(
          (account) =>
            account.provider === "claude" && account.scope === "personal",
        )?.accountStatus,
      ).toBe("not_connected");
    expect(order.slice(0, 2)).toEqual(["read:false", "deactivate"]);
    expect(existsSync(resolve(home, ".credentials.json"))).toBe(false);
    expect((await manager.disconnect("user-a", "claude", "personal")).ok).toBe(
      true,
    );
    rmSync(root, { recursive: true });
  });
  it("allows only one login process for a shared credential directory", async () => {
    let starts = 0;
    let cancels = 0;
    const fake = () => ({
      start: async () => {
        starts++;
      },
      login: async () => ({
        loginId: "login-1",
        authUrl: "https://auth.openai.com/",
      }),
      waitForCompletion: () => new Promise(() => {}),
      read: async () => ({ connected: false }),
      cancel: async () => {
        cancels++;
      },
      close: async () => {},
    });
    const manager = new ProviderAccountManager(
      () => {},
      fake as never,
      undefined,
      undefined,
      () => ({}),
      disconnectedAccountClient as never,
      () => ({}),
      () => ({}),
      () => ({}),
      () => [
        { id: "user-a", name: "Ana" },
        { id: "user-b", name: "Ben" },
      ],
    );
    const first = await manager.startLogin(
      "user-a",
      "codex",
      "office",
      "browser",
    );
    const second = await manager.startLogin(
      "user-b",
      "codex",
      "office",
      "browser",
    );
    expect(first.ok).toBe(true);
    expect(second).toEqual({
      ok: false,
      status: 409,
      code: "shared_login_in_progress",
      detail: {
        holderName: "Ana",
        startedAt: expect.any(Number),
      },
    });
    expect(
      (await manager.list("user-b")).find(
        (account) => account.provider === "codex" && account.scope === "office",
      )?.loginQueue,
    ).toEqual({ holderName: "Ana", startedAt: expect.any(Number) });
    expect(starts).toBe(1);
    expect(await manager.cancel("user-b", "codex", "office")).toBe(false);
    expect(await manager.cancel("user-b", "codex", "office", true)).toBe(true);
    expect(cancels).toBe(1);
    for (const userId of ["user-a", "user-b"]) {
      const account = (await manager.list(userId)).find(
        (candidate) =>
          candidate.provider === "codex" && candidate.scope === "office",
      );
      expect(account?.loginQueue).toBeUndefined();
      expect(account?.loginStatus).toBe("idle");
    }
  });

  it("returns the same operation when its user starts it again", async () => {
    let starts = 0;
    const fake = () => ({
      start: async () => {
        starts++;
      },
      login: async () => ({
        loginId: "login-1",
        authUrl: "https://auth.openai.com/",
      }),
      waitForCompletion: () => new Promise(() => {}),
      read: async () => ({ connected: false }),
      cancel: async () => {},
      close: async () => {},
    });
    const manager = new ProviderAccountManager(
      () => {},
      fake as never,
      undefined,
      undefined,
      () => ({}),
      disconnectedAccountClient as never,
    );
    const first = await manager.startLogin(
      "user-a",
      "codex",
      "office",
      "browser",
    );
    const again = await manager.startLogin(
      "user-a",
      "codex",
      "office",
      "browser",
    );
    expect(again).toEqual(first);
    expect(starts).toBe(1);
  });

  // The completion's own success is not enough: a fresh client must read
  // the account. The login client itself always reads not connected.
  for (const [method, verified, expected] of [
    [
      "device",
      true,
      {
        loginStatus: "succeeded",
        accountStatus: "connected",
        accountLabel: "signed-in@example.com",
        error: undefined,
      },
    ],
    [
      "browser",
      false,
      {
        loginStatus: "failed",
        accountStatus: "not_connected",
        error: expect.any(String),
      },
    ],
  ] as const) {
    it(`verifies a Codex ${method} completion in a fresh client (${verified ? "connected" : "not connected"})`, async () => {
      let complete!: (value: {
        loginId: string | null;
        success: boolean;
        error: null;
      }) => void;
      let clients = 0;
      const emitted: unknown[] = [];
      const manager = new ProviderAccountManager(
        (_userId, accounts) =>
          emitted.push(
            accounts.find(
              (account) =>
                account.provider === "codex" && account.scope === "office",
            ),
          ),
        (() => {
          const client = ++clients;
          return {
            start: async () => {},
            login: async () => ({
              loginId: "login-1",
              authUrl: "https://auth.openai.com/",
              userCode: "ABCD",
            }),
            waitForCompletion: () =>
              new Promise((resolve) => {
                complete = resolve;
              }),
            read: async () =>
              client > 1 && verified
                ? { connected: true, label: "signed-in@example.com" }
                : { connected: false },
            cancel: async () => {},
            close: async () => {},
          };
        }) as never,
        undefined,
        undefined,
        () => ({}),
        disconnectedAccountClient as never,
      );

      await manager.startLogin("user-a", "codex", "office", method);
      complete({ loginId: null, success: true, error: null });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(emitted.at(-1)).toMatchObject(expected);
    });
  }

  it("does not reuse a pre-logout probe for a refresh", async () => {
    let connected = true;
    let release!: () => void;
    let reads = 0;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const manager = new ProviderAccountManager(
      () => {},
      (() => ({
        start: async () => {},
        read: async () => {
          const snapshot = connected;
          reads++;
          if (reads === 1) await held;
          return { connected: snapshot };
        },
        logout: async () => {
          connected = false;
        },
        close: async () => {},
      })) as never,
      undefined,
      (userId) => userId,
      () => ({}),
      (() => ({
        start: async () => {},
        read: async () => ({ connected: false }),
        close: async () => {},
      })) as never,
      () => ({ CODEX_HOME: "/tmp/provider-refresh-codex" }),
      () => ({}),
      () => ({}),
      () => [{ id: "user-a" }],
    );

    const oldProbe = manager.list("user-a");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const disconnect = manager.disconnect("user-a", "codex", "office");
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    const result = await disconnect;
    await oldProbe;

    expect(result.ok).toBe(true);
    if (result.ok)
      expect(
        result.value.accounts.find(
          (account) =>
            account.provider === "codex" && account.scope === "office",
        )?.accountStatus,
      ).toBe("not_connected");
    expect(
      (await manager.list("user-a")).find(
        (account) => account.provider === "codex" && account.scope === "office",
      )?.accountStatus,
    ).toBe("not_connected");
  });

  it("does not let a canceled operation settle later", async () => {
    let complete!: (value: {
      loginId: string;
      success: boolean;
      error: null;
    }) => void;
    const emitted: string[] = [];
    const fake = () => ({
      start: async () => {},
      login: async () => ({
        loginId: "login-1",
        authUrl: "https://auth.openai.com/",
      }),
      waitForCompletion: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
      read: async () => ({ connected: true }),
      cancel: async () => {},
      close: async () => {},
    });
    const manager = new ProviderAccountManager(
      (_userId, accounts) => emitted.push(accounts[0]?.loginStatus ?? "none"),
      fake as never,
      undefined,
      undefined,
      () => ({}),
      disconnectedAccountClient as never,
    );
    await manager.startLogin("user-a", "codex", "office", "browser");
    await manager.cancel("user-a", "codex", "office");
    complete({ loginId: "login-1", success: true, error: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The start and the cancel publish; the late completion publishes nothing.
    expect(emitted).toEqual(["waiting_external", "idle"]);
  });

  it("closes and releases a shared credential directory after the login deadline", async () => {
    let starts = 0;
    let loginCloses = 0;
    const emitted: Array<[string, string | undefined]> = [];
    const fake = () => {
      let loggedIn = false;
      return {
        start: async () => {
          starts++;
        },
        login: async () => {
          loggedIn = true;
          return {
            loginId: `login-${starts}`,
            authUrl: "https://auth.openai.com/",
          };
        },
        waitForCompletion: () => new Promise(() => {}),
        read: async () => ({ connected: false }),
        cancel: async () => {},
        close: async () => {
          if (loggedIn) loginCloses++;
        },
      };
    };
    const manager = new ProviderAccountManager(
      (userId, accounts) =>
        emitted.push([
          userId,
          accounts.find(
            (account) =>
              account.provider === "codex" && account.scope === "office",
          )?.loginStatus,
        ]),
      fake as never,
      5,
      undefined,
      () => ({}),
      disconnectedAccountClient as never,
      () => ({}),
      () => ({}),
      () => ({}),
      () => [{ id: "user-a" }, { id: "user-b" }],
    );
    expect(
      (await manager.startLogin("user-a", "codex", "office", "browser")).ok,
    ).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(loginCloses).toBe(1);
    expect(emitted.at(-1)).toEqual(["user-a", "interrupted"]);
    const second = await manager.startLogin(
      "user-b",
      "codex",
      "office",
      "browser",
    );
    expect(second.ok).toBe(true);
    expect(starts).toBe(2);
    await manager.cancel("user-b", "codex", "office");
  });

  // The cache key carries the member's environment source, so a changed env
  // file or secret reads the status again. Only the personal card reads with
  // the member's env (task 5beaa7a5).
  it("reads a personal Codex card again when the user's environment source changes", async () => {
    const personalDir = resolve("/tmp/t-5beaa7a5-env-source-codex");
    let revision = "r1";
    let starts = 0;
    const fake = (env?: Record<string, string | undefined>) => ({
      start: async () => {
        if (env?.CODEX_HOME === personalDir) starts++;
      },
      read: async () =>
        env?.SOURCE_REVISION === "r2"
          ? { connected: true, label: "API key" }
          : { connected: false },
      close: async () => {},
    });
    const manager = new ProviderAccountManager(
      () => {},
      fake as never,
      undefined,
      () => revision,
      () => ({ SOURCE_REVISION: revision }),
      disconnectedAccountClient as never,
      () => ({}),
      () => ({}),
      () => ({ CODEX_HOME: personalDir }),
      () => [{ id: "user-a" }],
    );
    const personal = (accounts: Awaited<ReturnType<typeof manager.list>>) =>
      accounts.find(
        (account) =>
          account.provider === "codex" && account.scope === "personal",
      );
    expect(personal(await manager.list("user-a"))).toMatchObject({
      accountStatus: "not_connected",
    });
    expect(personal(await manager.list("user-a"))).toMatchObject({
      accountStatus: "not_connected",
    });
    expect(starts).toBe(1);
    revision = "r2";
    expect(personal(await manager.list("user-a"))).toMatchObject({
      accountStatus: "connected",
      accountLabel: "API key",
    });
    expect(starts).toBe(2);
  });

  for (const value of [undefined, "   "] as const) {
    it(`auto-provisions Claude personal login for ${value === undefined ? "missing" : JSON.stringify(value)}`, async () => {
      let ensured = 0;
      const own: Record<string, string> =
        value === undefined ? {} : { CLAUDE_CONFIG_DIR: value };
      const manager = new ProviderAccountManager(
        () => {},
        (() => ({
          start: async () => {},
          read: async () => ({ connected: false }),
          close: async () => {},
        })) as never,
        undefined,
        undefined,
        () => ({}),
        (() => ({
          start: async () => {},
          login: async () => ({ authUrl: "https://claude.com/oauth/" }),
          waitForCompletion: () => new Promise(() => {}),
          read: async () => ({ connected: false }),
          close: async () => {},
        })) as never,
        () => ({}),
        () => ({}),
        () => own,
        () => [{ id: "user-a" }],
        (userId, provider) => `/tmp/provider-homes/${userId}/${provider}`,
        (userId, provider) => {
          ensured++;
          return `/tmp/provider-homes/${userId}/${provider}`;
        },
        () => false,
        () => {},
      );
      const result = await manager.startLogin(
        "user-a",
        "claude",
        "personal",
        "browser",
      );
      expect(result.ok).toBe(true);
      expect(ensured).toBe(1);
    });
  }

  it("publishes a clean successful Claude sign-in after a rejected duplicate callback", async () => {
    let complete!: () => void;
    let clients = 0;
    let submissions = 0;
    const emitted: Array<
      Array<{ provider: string; loginStatus: string; scope: string }>
    > = [];
    const createClaude = () => {
      clients++;
      if (clients === 1)
        return {
          start: async () => {},
          login: async () => ({ authUrl: "https://claude.com/oauth/" }),
          submitCode: async () => {
            if (++submissions > 1)
              throw new Error("Claude rejected this sign-in code.");
          },
          waitForCompletion: () =>
            new Promise<void>((resolvePromise) => {
              complete = resolvePromise;
            }),
          read: async () => ({ connected: false }),
          close: async () => {},
        };
      return {
        start: async () => {},
        read: async () => ({
          connected: true,
          label: "person@example.com",
        }),
        close: async () => {},
      };
    };
    const manager = new ProviderAccountManager(
      (_userId, accounts) => emitted.push(accounts),
      (() => ({
        start: async () => {},
        read: async () => ({ connected: false }),
        close: async () => {},
      })) as never,
      undefined,
      undefined,
      () => ({ CLAUDE_CONFIG_DIR: "/tmp/user-a-claude" }),
      createClaude as never,
      () => ({}),
      () => ({}),
      () => ({ CLAUDE_CONFIG_DIR: "/tmp/user-a-claude" }),
      () => [{ id: "user-a" }],
    );
    await manager.startLogin("user-a", "claude", "personal", "browser");
    const submitted = await manager.submitCode(
      "user-a",
      "claude",
      "personal",
      "code#state",
    );
    expect(submitted.ok).toBe(true);
    const submittedAgain = await manager.submitCode(
      "user-a",
      "claude",
      "personal",
      "code#state",
    );
    expect(submittedAgain).toMatchObject({
      ok: false,
      message: "Claude rejected this sign-in code.",
    });
    complete();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    const claude = emitted
      .at(-1)
      ?.find(
        (account) =>
          account.provider === "claude" && account.scope === "personal",
      );
    expect(claude).toMatchObject({
      accountStatus: "connected",
      loginStatus: "succeeded",
      error: undefined,
    });
  });

  // The Claude CLI answers claude_oauth_wait_for_completion and
  // claude_oauth_callback from one OAuth flow, in the order they were sent,
  // one reply per line. finish() sent the wait at login start, so its reply
  // lands first and finish() closes the client while the callback reply is
  // still in flight; the SDK then rejects the callback ("Query closed before
  // response received"). Nil saw that as a rejected code after a good
  // sign-in (task 5b0f2234).
  for (const accepted of [true, false]) {
    it(`answers a Claude code ${accepted ? "accepted" : "refused"} by the flow ${accepted ? "as submitted when the client closes before its reply" : "as a failure"}`, async () => {
      let settleFlow!: () => void;
      const flow = new Promise<void>((resolveFlow, rejectFlow) => {
        settleFlow = () =>
          accepted
            ? resolveFlow()
            : rejectFlow(new Error("Request failed with status code 400"));
      });
      flow.catch(() => {});
      const pending = new Map<(error: Error) => void, string>();
      const sent: string[] = [];
      const cutByClose: string[] = [];
      const reply = (name: string) => {
        const slot = sent.push(name) - 1;
        return new Promise<unknown>((resolveReply, rejectReply) => {
          const fail = (error: Error) => {
            if (!pending.delete(fail)) return;
            rejectReply(error);
          };
          pending.set(fail, name);
          // Reply n goes out n lines after the first.
          const after = () =>
            slot === 0
              ? Promise.resolve()
              : new Promise((resolveTick) => setTimeout(resolveTick, 0));
          flow.then(
            () =>
              after().then(() => {
                if (pending.delete(fail)) resolveReply({ account: {} });
              }),
            (error: Error) => after().then(() => fail(error)),
          );
        });
      };
      const cli = {
        claudeAuthenticate: async () => ({
          manualUrl: "https://claude.com/oauth/?state=state",
        }),
        claudeOAuthWaitForCompletion: () => reply("wait"),
        claudeOAuthCallback: (_code: string, _state: string) => {
          const answer = reply("callback");
          settleFlow();
          return answer;
        },
        accountInfo: async () => ({ tokenSource: "none" }),
        close: () => {
          for (const [fail, name] of [...pending]) {
            cutByClose.push(name);
            fail(new Error("Query closed before response received"));
          }
        },
      };
      const emitted: Array<
        Array<{
          provider: string;
          loginStatus: string;
          scope: string;
          error?: string;
        }>
      > = [];
      let clients = 0;
      const createClaude = (env: Record<string, string | undefined>) => {
        clients++;
        if (clients === 1) return new ClaudeAccountClient(env, () => cli);
        return {
          start: async () => {},
          read: async () => ({
            connected: true,
            label: "person@example.com",
          }),
          close: async () => {},
        };
      };
      const manager = new ProviderAccountManager(
        (_userId, accounts) => emitted.push(accounts),
        disconnectedAccountClient as never,
        undefined,
        undefined,
        () => ({ CLAUDE_CONFIG_DIR: "/tmp/user-a-claude" }),
        createClaude as never,
        () => ({}),
        () => ({}),
        () => ({ CLAUDE_CONFIG_DIR: "/tmp/user-a-claude" }),
        () => [{ id: "user-a" }],
      );
      await manager.startLogin("user-a", "claude", "personal", "browser");
      const submitted = await manager.submitCode(
        "user-a",
        "claude",
        "personal",
        "code#state",
      );
      const claude = () =>
        emitted
          .at(-1)
          ?.find(
            (account) =>
              account.provider === "claude" && account.scope === "personal",
          );
      const loginStatus = () => claude()?.loginStatus;
      for (
        let tick = 0;
        tick < 50 && loginStatus() === "waiting_external";
        tick++
      )
        await new Promise((resolveTick) => setTimeout(resolveTick, 0));
      expect(sent).toEqual(["wait", "callback"]);
      if (accepted) {
        // The race this guards: the close cut the callback reply off.
        expect(cutByClose).toEqual(["callback"]);
        expect(submitted).toEqual({ ok: true, value: { submitted: true } });
        expect(loginStatus()).toBe("succeeded");
      } else {
        expect(submitted).toMatchObject({ ok: false, status: 502 });
        expect(loginStatus()).toBe("interrupted");
        // One refused code, one reason: the sign-in ends with the callback's
        // error, not the SDK's raw HTTP line beside it (task 457a18a6).
        expect(claude()?.error).toBe(
          submitted.ok ? "not a failure" : submitted.message,
        );
      }
    });
  }

  it("activates an auto-provisioned personal home only after verified connection", async () => {
    let complete!: () => void;
    const activated: Array<[string, string]> = [];
    let clients = 0;
    const manager = new ProviderAccountManager(
      () => {},
      (() => ({
        start: async () => {},
        read: async () => ({ connected: false }),
        close: async () => {},
      })) as never,
      undefined,
      undefined,
      () => ({}),
      (() => {
        clients++;
        if (clients === 1)
          return {
            start: async () => {},
            login: async () => ({ authUrl: "https://claude.com/oauth/" }),
            waitForCompletion: () =>
              new Promise<void>((resolvePromise) => {
                complete = resolvePromise;
              }),
            read: async () => ({ connected: false }),
            close: async () => {},
          };
        return {
          start: async () => {},
          read: async () => ({ connected: true }),
          close: async () => {},
        };
      }) as never,
      () => ({}),
      () => ({}),
      () => ({}),
      () => [{ id: "user-a" }],
      (userId, provider) => `/tmp/provider-homes/${userId}/${provider}`,
      (userId, provider) => `/tmp/provider-homes/${userId}/${provider}`,
      () => false,
      (userId, provider) => activated.push([userId, provider]),
    );
    const changed: Array<[string, string]> = [];
    manager.onAccountChanged = (provider, dir) => changed.push([provider, dir]);
    await withFallbackChanges(async (changes) => {
      await manager.startLogin("user-a", "claude", "personal", "browser");
      expect(activated).toEqual([]);
      // Starting a sign-in changes no account; completing it does.
      expect(changed).toEqual([]);
      expect(changes).toEqual([]);
      complete();
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
      expect(activated).toEqual([["user-a", "claude"]]);
      expect(changed).toEqual([
        ["claude", "/tmp/provider-homes/user-a/claude"],
      ]);
      expect(changes).toEqual([["user-a", "claude"]]);
    });
  });

  it("starts office Claude browser login in the effective office directory", async () => {
    const loginDirs: Array<string | undefined> = [];
    const manager = new ProviderAccountManager(
      () => {},
      disconnectedAccountClient as never,
      undefined,
      undefined,
      () => ({}),
      ((env?: Record<string, string | undefined>) => ({
        start: async () => {},
        login: async () => {
          loginDirs.push(env?.CLAUDE_CONFIG_DIR);
          return { authUrl: "https://claude.com/oauth/" };
        },
        waitForCompletion: () => new Promise(() => {}),
        read: async () => ({ connected: false }),
        close: async () => {},
      })) as never,
      () => ({ CLAUDE_CONFIG_DIR: "/tmp/office-claude" }),
    );
    try {
      expect(
        (await manager.startLogin("user-a", "claude", "office", "browser")).ok,
      ).toBe(true);
      expect(loginDirs).toEqual(["/tmp/office-claude"]);
    } finally {
      await manager.cancel("user-a", "claude", "office");
    }
  });

  // A personal directory that collides with the office's, another member's or
  // the box's CLI directory, or that is not absolute, is refused before any
  // client is built. Each row collides with one source only; the explicit
  // directory test below is the positive control on the same fixture.
  const refusals: Array<
    [
      provider: "claude" | "codex",
      name: string,
      value: string,
      officeFile: Record<string, string>,
      processValue: string | undefined,
    ]
  > = [
    [
      "claude",
      "the box's CLI directory",
      resolve(homedir(), ".claude"),
      {},
      undefined,
    ],
    [
      "claude",
      "the resolved office directory",
      "/tmp/office-claude",
      {},
      undefined,
    ],
    [
      "claude",
      "the office env file",
      "/tmp/office-file-claude",
      { CLAUDE_CONFIG_DIR: "/tmp/office-file-claude" },
      undefined,
    ],
    [
      "claude",
      "the process environment",
      "/tmp/process-claude",
      {},
      "/tmp/process-claude",
    ],
    [
      "claude",
      "another member's variable",
      "/tmp/other-user-claude",
      {},
      undefined,
    ],
    [
      "claude",
      "another member's provisioned home",
      "/tmp/provider-homes/user-b/claude",
      {},
      undefined,
    ],
    ["claude", "a non-absolute path", "~/.claude", {}, undefined],
    [
      "codex",
      "the box's CLI directory",
      resolve(homedir(), ".codex"),
      {},
      undefined,
    ],
    ["codex", "the isomux office directory", ISOMUX_CODEX_HOME, {}, undefined],
    [
      "codex",
      "the resolved office directory",
      "/tmp/office-codex",
      {},
      undefined,
    ],
    [
      "codex",
      "the office env file",
      "/tmp/office-file-codex",
      { CODEX_HOME: "/tmp/office-file-codex" },
      undefined,
    ],
    [
      "codex",
      "the process environment",
      "/tmp/process-codex",
      {},
      "/tmp/process-codex",
    ],
    [
      "codex",
      "another member's variable",
      "/tmp/other-user-codex",
      {},
      undefined,
    ],
    [
      "codex",
      "another member's provisioned home",
      "/tmp/provider-homes/user-b/codex",
      {},
      undefined,
    ],
    ["codex", "a non-absolute path", "~/.codex", {}, undefined],
  ];
  // Refusal tests must never fall back to the real account clients: if the
  // refusal regresses, a real client spawns the provider CLI on the refused
  // directory (for Codex, the box's ~/.codex), merges isomux's safety hook into
  // it and starts a real login there.
  const personalLoginManager = (
    provider: "claude" | "codex",
    value: string,
    officeFile: Record<string, string> = {},
  ) => {
    const variable = provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const loginDirs: Array<string | undefined> = [];
    const client = (env?: Record<string, string | undefined>) => ({
      start: async () => {},
      login: async () => {
        loginDirs.push(env?.[variable]);
        return { authUrl: "https://example.com/oauth/", loginId: "login" };
      },
      waitForCompletion: () => new Promise(() => {}),
      read: async () => ({ connected: false }),
      cancel: async () => {},
      close: async () => {},
    });
    let built = 0;
    const factory = ((env?: Record<string, string | undefined>) => {
      built++;
      return client(env);
    }) as never;
    const manager = new ProviderAccountManager(
      () => {},
      factory,
      undefined,
      undefined,
      () => ({}),
      factory,
      () => ({
        CLAUDE_CONFIG_DIR: "/tmp/office-claude",
        CODEX_HOME: "/tmp/office-codex",
      }),
      () => officeFile,
      (userId): Record<string, string> =>
        userId === "user-a"
          ? { [variable]: value }
          : {
              CLAUDE_CONFIG_DIR: "/tmp/other-user-claude",
              CODEX_HOME: "/tmp/other-user-codex",
            },
      () => [{ id: "user-a" }, { id: "user-b" }],
      (userId, selected) => `/tmp/provider-homes/${userId}/${selected}`,
      undefined,
      () => true,
    );
    return { manager, built: () => built, loginDirs };
  };

  for (const [provider, name, value, officeFile, processValue] of refusals) {
    it(`refuses ${provider} personal login on ${name}`, async () => {
      const variable =
        provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
      const previous = process.env[variable];
      if (processValue) process.env[variable] = processValue;
      else delete process.env[variable];
      try {
        const { manager, built } = personalLoginManager(
          provider,
          value,
          officeFile,
        );
        expect(
          await manager.startLogin("user-a", provider, "personal", "browser"),
        ).toMatchObject({
          ok: false,
          status: 422,
          code: "browser_login_unavailable",
        });
        expect(built()).toBe(0);
      } finally {
        if (previous === undefined) delete process.env[variable];
        else process.env[variable] = previous;
      }
    });
  }

  // The positive control, and an explicit directory wins over an activated
  // managed home.
  for (const provider of ["claude", "codex"] as const) {
    it(`starts ${provider} personal login in a unique explicit directory`, async () => {
      const explicit = `/tmp/explicit-${provider}`;
      const { manager, loginDirs } = personalLoginManager(provider, explicit);
      try {
        expect(
          (await manager.startLogin("user-a", provider, "personal", "browser"))
            .ok,
        ).toBe(true);
        expect(loginDirs).toEqual([explicit]);
      } finally {
        await manager.cancel("user-a", provider, "personal");
      }
    });
  }

  // The Claude card names where the viewer's agents get a model key when the
  // CLI gets it (behind a base URL, engine-env.ts). Codex signs in with no
  // env key (task b34bf45c), so a Codex wire never carries a source. The
  // source is the viewer's, read on every read.
  describe("Claude API key source", () => {
    type Source = ReturnType<
      NonNullable<ConstructorParameters<typeof ProviderAccountManager>[16]>
    >;
    const BEHIND_BASE_URL = {
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: "https://llm.example.com",
    };
    const keyManager = (options: {
      source: (userId: string) => Source;
      claude?: () => unknown;
      claudeEnv?: Record<string, string>;
    }) => {
      const claudeEnv = options.claudeEnv ?? BEHIND_BASE_URL;
      let probes = 0;
      const claude =
        options.claude ??
        (() => ({
          start: async () => {
            probes++;
          },
          read: async () => ({ connected: true, label: "office@example.com" }),
          close: async () => {},
        }));
      const manager = new ProviderAccountManager(
        () => {},
        disconnectedAccountClient as never,
        undefined,
        (id) => id,
        // The env a Codex engine starts on holds a model key too: it never
        // names a source.
        () => ({ OPENAI_API_KEY: "sk-test" }),
        claude as never,
        () => ({}),
        () => ({}),
        () => ({}),
        () => [
          { id: "user-a", name: "Ana" },
          { id: "user-b", name: "Ben" },
        ],
        (id, provider) => `/tmp/api-key-source-personal-${provider}-${id}`,
        (id, provider) => `/tmp/api-key-source-personal-${provider}-${id}`,
        () => true,
        () => {},
        () => {},
        undefined,
        options.source,
        undefined,
        () => claudeEnv,
      );
      return { manager, probes: () => probes };
    };
    const sources = (
      accounts: Array<{
        provider: string;
        scope: string;
        apiKeySource?: string;
      }>,
    ) =>
      Object.fromEntries(
        accounts.map((account) => [
          `${account.provider}:${account.scope}`,
          account.apiKeySource ?? null,
        ]),
      );

    it("follows the viewer's source on every read, warm cache included; never on a Codex wire", async () => {
      let current: Source = "member_variable";
      const { manager, probes } = keyManager({
        source: () => current,
      });
      const first = await manager.list("user-a");
      expect(sources(first)).toEqual({
        "codex:office": null,
        "codex:personal": null,
        "claude:office": "member_variable",
        "claude:personal": "member_variable",
      });
      // The probe still reports the stored sign-in.
      expect(
        first.find((a) => a.provider === "claude" && a.scope === "office"),
      ).toMatchObject({ accountStatus: "connected" });
      const probed = probes();
      expect(probed).toBeGreaterThan(0);

      current = "office_secret";
      const second = await manager.list("user-a");
      expect(probes()).toBe(probed);
      expect(sources(second)["claude:office"]).toBe("office_secret");
      expect(sources(second)["claude:personal"]).toBe("office_secret");
      expect(sources((await manager.cachedList("user-a"))!)).toEqual({
        "codex:office": null,
        "codex:personal": null,
        "claude:office": "office_secret",
        "claude:personal": "office_secret",
      });

      current = null;
      const third = await manager.list("user-a");
      expect(probes()).toBe(probed);
      for (const account of [
        ...third,
        ...(await manager.cachedList("user-a"))!,
      ])
        expect("apiKeySource" in account).toBe(false);
    });

    it("leaves the field off when the source cannot be read", async () => {
      const { manager } = keyManager({
        source: () => {
          throw new Error("env file waits for import");
        },
      });
      const accounts = await manager.list("user-a");
      expect(accounts).toHaveLength(4);
      expect(
        accounts.find((a) => a.provider === "claude" && a.scope === "office"),
      ).toMatchObject({ accountStatus: "connected" });
      const cached = await manager.cachedList("user-a");
      expect(cached).toHaveLength(4);
      for (const account of [...accounts, ...cached!])
        expect("apiKeySource" in account).toBe(false);
    });

    it("carries each viewer's own source through a sign-in in progress", async () => {
      const { manager } = keyManager({
        source: (userId) =>
          userId === "user-a" ? "member_secret" : "office_variable",
        claude: () => ({
          start: async () => {},
          login: async () => ({ authUrl: "https://claude.test/oauth" }),
          submitCode: async () => {},
          waitForCompletion: () => new Promise(() => {}),
          read: async () => ({ connected: false }),
          close: async () => {},
        }),
      });
      const started = await manager.startLogin(
        "user-a",
        "claude",
        "office",
        "browser",
      );
      expect(started.ok).toBe(true);
      if (!started.ok) return;
      expect(started.value.account).toMatchObject({
        apiKeySource: "member_secret",
      });
      expect(started.value.account.loginStatus).not.toBe("idle");
      const holder = (await manager.list("user-a")).find(
        (a) => a.provider === "claude" && a.scope === "office",
      );
      expect(holder).toMatchObject({ apiKeySource: "member_secret" });
      expect(holder?.loginStatus).not.toBe("idle");
      // Ben waits in Ana's queue and sees his own source, not hers.
      const queued = (await manager.list("user-b")).find(
        (a) => a.provider === "claude" && a.scope === "office",
      );
      expect(queued?.loginQueue?.holderName).toBe("Ana");
      expect(queued?.apiKeySource).toBe("office_variable");
      const cachedQueued = (await manager.cachedList("user-b"))?.find(
        (a) => a.provider === "claude" && a.scope === "office",
      );
      expect(cachedQueued?.loginQueue?.holderName).toBe("Ana");
      expect(cachedQueued?.apiKeySource).toBe("office_variable");
      expect(await manager.cancel("user-a", "claude", "office")).toBe(true);
    });

    it("leaves the field off when the CLI does not get the key (no base URL)", async () => {
      const { manager } = keyManager({
        source: () => "member_variable",
        claudeEnv: { ANTHROPIC_API_KEY: "sk-ant-test" },
      });
      const listed = await manager.list("user-a");
      expect(listed.filter((a) => a.provider === "claude")).toHaveLength(2);
      for (const account of [
        ...listed,
        ...(await manager.cachedList("user-a"))!,
      ])
        expect("apiKeySource" in account).toBe(false);
    });
  });
});

// A refresh reads every pair, and the Codex probes it forces take seconds.
// A sign-in step that publishes while those probes run must not be followed
// by the refresh's older view of that sign-in: the card keeps the last
// snapshot it gets. Nil saw a sign-in stuck on Waiting for provider until a
// reload (task 457a18a6).
describe("a refresh that overlaps a sign-in step", () => {
  type Accounts = Awaited<ReturnType<ProviderAccountManager["list"]>>;
  const claudeOffice = (accounts: Accounts | undefined) =>
    accounts?.find(
      (account) => account.provider === "claude" && account.scope === "office",
    );
  const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 0));
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) await tick();
    expect(condition()).toBe(true);
  };

  const personalHome = (id: string, provider: string) =>
    `/tmp/t-457a18a6-${id}-${provider}`;

  function fixture() {
    const emitted: Accounts[] = [];
    // Every push with the member it went to.
    const pushes: Array<{ userId: string; accounts: Accounts }> = [];
    let gate: Promise<void> | null = null;
    let codexHeld = 0;
    let signedIn = false;
    let complete!: () => void;
    const flow = new Promise<void>((resolveFlow) => {
      complete = resolveFlow;
    });
    // Set: the next submitCode waits for its release.
    let submitGate: Promise<void> | null = null;
    const manager = new ProviderAccountManager(
      (userId, accounts) => {
        pushes.push({ userId, accounts });
        if (userId === "owner") emitted.push(accounts);
      },
      (() => ({
        start: () => {
          if (!gate) return Promise.resolve();
          codexHeld++;
          return gate;
        },
        read: async () => ({ connected: false }),
        close: async () => {},
      })) as never,
      undefined,
      (id) => id,
      () => ({}),
      // One client plays every Claude role: probe, login and verifier.
      (() => ({
        start: async () => {},
        login: async () => ({ authUrl: "https://claude.com/oauth/" }),
        submitCode: () => submitGate ?? Promise.resolve(),
        waitForCompletion: () => flow,
        read: async () =>
          signedIn
            ? { connected: true, label: "owner@example.com" }
            : { connected: false },
        close: async () => {},
      })) as never,
      () => ({ CLAUDE_CONFIG_DIR: "/tmp/t-457a18a6-office-claude" }),
      () => ({}),
      () => ({}),
      () => [{ id: "owner" }, { id: "member", name: "Member" }],
      personalHome,
      personalHome,
      () => false,
      () => {},
      () => {},
      () => () => {},
      () => null,
    );
    return {
      manager,
      emitted,
      pushes,
      codexHeld: () => codexHeld,
      // Holds the next submitCode in the provider until the release.
      holdSubmit() {
        let release!: () => void;
        submitGate = new Promise<void>((resolveGate) => {
          release = resolveGate;
        });
        return () => {
          submitGate = null;
          release();
        };
      },
      // Holds every Codex probe that starts from now until the release.
      holdCodex() {
        let release!: () => void;
        gate = new Promise<void>((resolveGate) => {
          release = resolveGate;
        });
        return () => {
          gate = null;
          release();
        };
      },
      complete() {
        signedIn = true;
        complete();
      },
    };
  }

  function refreshOf(manager: ProviderAccountManager) {
    const state = { settled: false };
    const accounts = manager.list("owner", true).finally(() => {
      state.settled = true;
    });
    return { accounts, state };
  }

  it("returns a sign-in the provider finished during the refresh as connected", async () => {
    const f = fixture();
    expect(
      (await f.manager.startLogin("owner", "claude", "office", "browser")).ok,
    ).toBe(true);
    expect(
      (await f.manager.submitCode("owner", "claude", "office", "code#state"))
        .ok,
    ).toBe(true);
    const release = f.holdCodex();
    const refresh = refreshOf(f.manager);
    await until(() => f.codexHeld() === 1);
    f.complete();
    await until(
      () => claudeOffice(f.emitted.at(-1))?.loginStatus === "succeeded",
    );
    // The overlap under test: the sign-in published before the refresh read
    // returned.
    expect(refresh.state.settled).toBe(false);
    release();
    expect(claudeOffice(await refresh.accounts)).toMatchObject({
      accountStatus: "connected",
      accountLabel: "owner@example.com",
      loginStatus: "succeeded",
    });
  });

  it("returns a sign-in that started during the refresh as waiting", async () => {
    const f = fixture();
    await f.manager.list("owner");
    const release = f.holdCodex();
    const refresh = refreshOf(f.manager);
    await until(() => f.codexHeld() === 1);
    try {
      expect(
        (await f.manager.startLogin("owner", "claude", "office", "browser")).ok,
      ).toBe(true);
      expect(claudeOffice(f.emitted.at(-1))?.loginStatus).toBe(
        "waiting_external",
      );
      expect(refresh.state.settled).toBe(false);
      release();
      expect(claudeOffice(await refresh.accounts)?.loginStatus).toBe(
        "waiting_external",
      );
    } finally {
      release();
      await f.manager.cancel("owner", "claude", "office");
    }
  });

  it("returns a sign-in cancelled during the refresh as ended", async () => {
    const f = fixture();
    await f.manager.list("owner");
    expect(
      (await f.manager.startLogin("owner", "claude", "office", "browser")).ok,
    ).toBe(true);
    const release = f.holdCodex();
    const refresh = refreshOf(f.manager);
    await until(() => f.codexHeld() === 1);
    expect(await f.manager.cancel("owner", "claude", "office")).toBe(true);
    expect(claudeOffice(f.emitted.at(-1))?.loginStatus).toBe("idle");
    expect(refresh.state.settled).toBe(false);
    release();
    expect(claudeOffice(await refresh.accounts)?.loginStatus).toBe("idle");
  });

  // The sign-in phase rides on the holder's own wire (task da3fcc0b): the
  // card draws its controls from it, so every read the card can get - the
  // push, the start's answer, a forced or cached list - carries the same
  // phase, and nobody else's wire carries the link.
  it("carries the holder's sign-in phase on every read, and never on another member's wire", async () => {
    const f = fixture();
    const started = await f.manager.startLogin(
      "owner",
      "claude",
      "office",
      "browser",
    );
    const waiting: ProviderLoginWire = {
      phase: "waiting",
      authUrl: "https://claude.com/oauth/",
    };
    expect(started.ok && started.value.account.login).toEqual(waiting);
    expect(claudeOffice(f.emitted.at(-1))?.login).toEqual(waiting);
    expect(claudeOffice(await f.manager.list("owner", true))?.login).toEqual(
      waiting,
    );
    const fresh = await f.manager.list("owner");
    expect(claudeOffice(fresh)?.login).toEqual(waiting);
    // The snapshot the agent manager publishes after a selected read.
    expect(
      claudeOffice(
        (await f.manager.cachedList(
          "owner",
          fresh.map((account) => ({ ...account, login: undefined })),
        )) ?? undefined,
      )?.login,
    ).toEqual(waiting);

    const queued = claudeOffice(await f.manager.list("member"));
    expect(queued?.loginQueue?.holderName).toBe("owner");
    expect(queued?.loginStatus).toBe("waiting_external");
    expect(queued?.login).toBeUndefined();
    expect(JSON.stringify(queued)).not.toContain("oauth");
    await f.manager.cancel("owner", "claude", "office");
  });

  it("moves the holder's wire to verifying when Claude takes the code, and ends it on the account", async () => {
    const f = fixture();
    await f.manager.startLogin("owner", "claude", "office", "browser");
    const pushed = f.emitted.length;
    expect(
      (await f.manager.submitCode("owner", "claude", "office", "code#state"))
        .ok,
    ).toBe(true);
    // The card that sent the code reads the phase from this push.
    expect(f.emitted.length).toBeGreaterThan(pushed);
    expect(claudeOffice(f.emitted.at(-1))).toMatchObject({
      loginStatus: "waiting_external",
      login: { phase: "verifying" },
    });
    expect(claudeOffice(await f.manager.list("owner"))?.login).toEqual({
      phase: "verifying",
    });

    f.complete();
    await until(
      () => claudeOffice(f.emitted.at(-1))?.accountStatus === "connected",
    );
    expect(claudeOffice(f.emitted.at(-1))).toMatchObject({
      loginStatus: "succeeded",
      accountLabel: "owner@example.com",
    });
    expect(claudeOffice(f.emitted.at(-1))?.login).toBeUndefined();
    // The cached status after the sign-in left the directory.
    const after = claudeOffice(await f.manager.list("owner"));
    expect(after?.accountStatus).toBe("connected");
    expect(after?.login).toBeUndefined();
  });

  it("does not reopen a sign-in that ended while Claude still held the code", async () => {
    const f = fixture();
    await f.manager.startLogin("owner", "claude", "office", "browser");
    const release = f.holdSubmit();
    const submitted = f.manager.submitCode(
      "owner",
      "claude",
      "office",
      "code#state",
    );
    f.complete();
    await until(
      () => claudeOffice(f.emitted.at(-1))?.accountStatus === "connected",
    );
    release();
    expect((await submitted).ok).toBe(true);
    await tick();
    for (const accounts of [
      f.emitted.at(-1),
      await f.manager.list("owner"),
      await f.manager.list("owner", true),
    ]) {
      expect(claudeOffice(accounts)?.accountStatus).toBe("connected");
      expect(claudeOffice(accounts)?.login).toBeUndefined();
    }
  });

  it("returns the phase Claude reached during the refresh, not the one before it", async () => {
    const f = fixture();
    await f.manager.startLogin("owner", "claude", "office", "browser");
    const release = f.holdCodex();
    const refresh = refreshOf(f.manager);
    await until(() => f.codexHeld() === 1);
    try {
      expect(
        (await f.manager.submitCode("owner", "claude", "office", "code#state"))
          .ok,
      ).toBe(true);
      expect(claudeOffice(f.emitted.at(-1))?.login?.phase).toBe("verifying");
      // The overlap under test: the phase moved before the refresh returned.
      expect(refresh.state.settled).toBe(false);
      release();
      expect(claudeOffice(await refresh.accounts)?.login).toEqual({
        phase: "verifying",
      });
    } finally {
      release();
      await f.manager.cancel("owner", "claude", "office");
    }
  });
});

// A removed member's own sign-ins (task 548d607b): signOutRemovedMember
// deletes the credential files in their provider homes and cancels their
// sign-ins in progress, with no provider process and no wait on a hung one.
describe("signing out a removed member", () => {
  type Client = Record<string, unknown>;
  const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 0));
  const never = <T>() => new Promise<T>(() => {});
  const credentialFile = { claude: ".credentials.json", codex: "auth.json" };

  function fixture(clients: {
    claude?: (env: Record<string, string | undefined>) => Client | undefined;
    codex?: (env: Record<string, string | undefined>) => Client | undefined;
    // The personal home is ready only when it resolves, as on a member's host.
    homeReady?: () => Promise<void>;
  }) {
    const root = mkdtempSync(join(tmpdir(), "isomux-signout-"));
    const home = (userId: string, provider: "claude" | "codex") =>
      join(root, userId, provider);
    // A probe reports what is on disk: connected while the credential file
    // is there.
    const probe = (provider: "claude" | "codex") => (env: Client) => ({
      start: async () => {},
      read: async () => {
        const dir = env[
          provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"
        ] as string;
        return {
          connected: existsSync(join(dir, credentialFile[provider])),
        };
      },
      close: async () => {},
    });
    let created = 0;
    const timeouts: Array<() => void> = [];
    const activated: string[] = [];
    const deactivated: string[] = [];
    const manager = new ProviderAccountManager(
      () => {},
      ((env: Record<string, string | undefined>) => {
        created++;
        return clients.codex?.(env) ?? probe("codex")(env);
      }) as never,
      undefined,
      (id) => id,
      () => ({}),
      ((env: Record<string, string | undefined>) => {
        created++;
        return clients.claude?.(env) ?? probe("claude")(env);
      }) as never,
      () => ({ CLAUDE_CONFIG_DIR: join(root, "office-claude") }),
      () => ({}),
      () => ({}),
      () => [{ id: "user-a" }, { id: "user-b" }],
      home,
      async (userId, provider) => {
        await clients.homeReady?.();
        mkdirSync(home(userId, provider), { recursive: true });
        return home(userId, provider);
      },
      () => true,
      (userId, provider) => activated.push(`${userId}/${provider}`),
      (userId, provider) => deactivated.push(`${userId}/${provider}`),
      (onTimeout) => {
        timeouts.push(onTimeout);
        return () => {
          const index = timeouts.indexOf(onTimeout);
          if (index >= 0) timeouts.splice(index, 1);
        };
      },
      () => null,
    );
    const changed: string[] = [];
    manager.onAccountChanged = (provider, dir) =>
      changed.push(`${provider}:${dir}`);
    const seed = (userId: string, provider: "claude" | "codex") => {
      const dir = home(userId, provider);
      mkdirSync(join(dir, "conversations"), { recursive: true });
      writeFileSync(join(dir, credentialFile[provider]), "{}");
      writeFileSync(join(dir, "conversations", "s.jsonl"), "{}");
    };
    const signedIn = (userId: string, provider: "claude" | "codex") =>
      existsSync(join(home(userId, provider), credentialFile[provider]));
    // Runs the sign-out to its end, firing the bounded waits it schedules.
    const settle = async (run: Promise<void>) => {
      const run$: { state: "pending" | "done" | "failed" } = {
        state: "pending",
      };
      run.then(
        () => (run$.state = "done"),
        () => (run$.state = "failed"),
      );
      for (let i = 0; i < 200 && run$.state === "pending"; i++) {
        for (const fire of timeouts.splice(0)) fire();
        await tick();
      }
      return run$.state;
    };
    const personal = async (provider: "claude" | "codex") =>
      (await manager.list("user-a")).find(
        (a) => a.provider === provider && a.scope === "personal",
      )?.accountStatus;
    return {
      root,
      manager,
      home,
      seed,
      signedIn,
      settle,
      personal,
      activated,
      deactivated,
      changed,
      created: () => created,
    };
  }

  it("deletes both sign-ins, keeps the conversations and other members' sign-ins, and starts no provider process", async () => {
    const f = fixture({});
    try {
      for (const provider of ["claude", "codex"] as const) {
        f.seed("user-a", provider);
        f.seed("user-b", provider);
      }
      // The status a member page shows before: both connected, and cached.
      expect(await f.personal("claude")).toBe("connected");
      expect(await f.personal("codex")).toBe("connected");
      const before = f.created();

      await withFallbackChanges(async (changes) => {
        expect(await f.settle(f.manager.signOutRemovedMember("user-a"))).toBe(
          "done",
        );
        expect(changes.sort()).toEqual([
          ["user-a", "claude"],
          ["user-a", "codex"],
        ]);
      });
      expect(f.created()).toBe(before);
      for (const provider of ["claude", "codex"] as const) {
        expect(f.signedIn("user-a", provider)).toBe(false);
        expect(
          existsSync(join(f.home("user-a", provider), "conversations/s.jsonl")),
        ).toBe(true);
        expect(f.signedIn("user-b", provider)).toBe(true);
      }
      expect(f.deactivated.sort()).toEqual(["user-a/claude", "user-a/codex"]);
      expect(f.changed.sort()).toEqual([
        `claude:${resolve(f.home("user-a", "claude"))}`,
        `codex:${resolve(f.home("user-a", "codex"))}`,
      ]);
      // The cached "connected" went with the sign-in.
      expect(await f.personal("claude")).toBe("not_connected");
      expect(await f.personal("codex")).toBe("not_connected");

      // Nothing left to delete is not an error.
      expect(await f.settle(f.manager.signOutRemovedMember("user-a"))).toBe(
        "done",
      );
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("fails when a sign-in file cannot be deleted, so the removal fails and a retry finishes", async () => {
    const f = fixture({});
    try {
      // A directory in the file's place: the delete fails with EISDIR.
      mkdirSync(join(f.home("user-a", "claude"), ".credentials.json", "x"), {
        recursive: true,
      });
      expect(await f.settle(f.manager.signOutRemovedMember("user-a"))).toBe(
        "failed",
      );
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("cancels the member's sign-ins in progress, closes a hung one without waiting on it, and leaves another member's", async () => {
    let codexLogin: Client | null = null;
    const cancelled: string[] = [];
    let codexClosed = 0;
    const holds: Record<string, () => void> = {};
    const claudeLogins: string[] = [];
    const f = fixture({
      codex: (env) => {
        if (codexLogin || env.CODEX_HOME !== resolve(f.home("user-a", "codex")))
          return undefined;
        codexLogin = {
          start: async () => {},
          login: async () => ({
            authUrl: "https://example.com",
            loginId: "l-1",
          }),
          waitForCompletion: () => never(),
          read: async () => ({ connected: false }),
          cancel: (loginId: string) => {
            cancelled.push(loginId);
            return never();
          },
          close: () => {
            codexClosed++;
            return never();
          },
        };
        return codexLogin;
      },
      claude: (env) => {
        const dir = env.CLAUDE_CONFIG_DIR;
        const user = ["user-a", "user-b"].find(
          (id) => dir === resolve(f.home(id, "claude")),
        );
        if (!user || holds[user]) return undefined;
        return {
          start: () =>
            new Promise<void>((release) => {
              holds[user] = release;
            }),
          login: async () => {
            claudeLogins.push(user);
            return { authUrl: "https://example.com" };
          },
          waitForCompletion: () => never(),
          read: async () => ({ connected: false }),
          close: async () => {},
        };
      },
    });
    try {
      f.seed("user-a", "claude");
      f.seed("user-a", "codex");
      // The Claude ones first: a running sign-in is never probed, so the
      // Codex start's status read does not reach their held clients.
      const claudeA = f.manager.startLogin(
        "user-a",
        "claude",
        "personal",
        "browser",
      );
      void f.manager.startLogin("user-b", "claude", "personal", "browser");
      for (let i = 0; i < 50 && !(holds["user-a"] && holds["user-b"]); i++)
        await tick();
      expect(
        (await f.manager.startLogin("user-a", "codex", "personal", "device"))
          .ok,
      ).toBe(true);
      // The condition: both Claude sign-ins are starting, Codex's started.
      expect(Object.keys(holds).sort()).toEqual(["user-a", "user-b"]);

      expect(await f.settle(f.manager.signOutRemovedMember("user-a"))).toBe(
        "done",
      );
      expect(cancelled).toEqual(["l-1"]);
      // A hung cancel still gets the process closed.
      expect(codexClosed).toBeGreaterThan(0);
      expect(f.signedIn("user-a", "claude")).toBe(false);
      expect(f.signedIn("user-a", "codex")).toBe(false);

      // The starting Claude sign-in sees it was cancelled and never logs in.
      holds["user-a"]();
      expect(await claudeA).toMatchObject({
        ok: false,
        code: "login_cancelled",
      });
      expect(claudeLogins).toEqual([]);
      // Another member's sign-in is still in progress.
      expect(await f.manager.cancel("user-b", "claude", "personal")).toBe(true);
      holds["user-b"]();
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  // Task 8c96f4bc: each of these waits for the member's provider home, and
  // the removal can end in that time.
  for (const [what, run] of [
    [
      "an API key",
      (m: ProviderAccountManager) =>
        m.setApiKey("user-a", "claude", "personal", "fake-key-after-removal"),
    ],
    [
      "a cloud route",
      (m: ProviderAccountManager) =>
        m.setCloud("user-a", "personal", {
          cloud: "bedrock",
          region: "us-east-1",
          credential: {
            kind: "bedrock_api_key",
            apiKey: "fake-bearer-after-removal",
          },
        }),
    ],
    [
      "a sign-in",
      (m: ProviderAccountManager) =>
        m.startLogin("user-a", "codex", "personal", "device"),
    ],
  ] as const)
    it(`${what} that waited for the home while the member was removed is neither stored nor started`, async () => {
      const asked = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<void>();
      const f = fixture({
        homeReady: async () => {
          asked.resolve();
          await ready.promise;
        },
      });
      try {
        const pending = run(f.manager).then(
          () => null,
          (error: unknown) => error,
        );
        await asked.promise;
        const begun = beginMemberRemoval("user-a", "user-b");
        if (!begun.ok) throw new Error("the member did not close");
        try {
          expect(await f.settle(f.manager.signOutRemovedMember("user-a"))).toBe(
            "done",
          );
          const before = f.created();
          ready.resolve();
          expect(await pending).toBeInstanceOf(MemberClosedError);
          expect(managedUserEnvExists("user-a")).toBe(false);
          expect(f.activated).toEqual([]);
          expect(f.created()).toBe(before);
        } finally {
          begun.removal.end();
        }
      } finally {
        removeManagedUserEnv("user-a");
        rmSync(f.root, { recursive: true, force: true });
      }
    });

  it("a sign-in that finishes during the sign-out does not sign the member in again", async () => {
    let complete!: () => void;
    let answerRead!: (account: { connected: boolean }) => void;
    let verifying = false;
    let loginClient = false;
    const f = fixture({
      claude: (env) => {
        if (env.CLAUDE_CONFIG_DIR !== resolve(f.home("user-a", "claude")))
          return undefined;
        if (!loginClient) {
          loginClient = true;
          return {
            start: async () => {},
            login: async () => ({ authUrl: "https://example.com" }),
            waitForCompletion: () =>
              new Promise<void>((resolveDone) => {
                complete = resolveDone;
              }),
            read: async () => ({ connected: false }),
            close: async () => {},
          };
        }
        if (verifying) return undefined;
        // The verifier, held at its read.
        return {
          start: async () => {},
          read: () => {
            verifying = true;
            return new Promise((resolveRead) => {
              answerRead = resolveRead;
            });
          },
          close: async () => {},
        };
      },
    });
    try {
      expect(
        (await f.manager.startLogin("user-a", "claude", "personal", "browser"))
          .ok,
      ).toBe(true);
      complete();
      for (let i = 0; i < 50 && !verifying; i++) await tick();
      // The condition: the sign-in is in its verify window.
      expect(verifying).toBe(true);

      expect(await f.settle(f.manager.signOutRemovedMember("user-a"))).toBe(
        "done",
      );
      answerRead({ connected: true });
      for (let i = 0; i < 10; i++) await tick();
      expect(f.activated).toEqual([]);
      expect(await f.personal("claude")).not.toBe("connected");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});

// Task 3abb740b: each wire says whether it is the account the member's
// agents use now (effectiveTarget), so the chat card leads with it. A member's
// personal sign-in stays active after it expires, so "connected" alone cannot
// tell.
describe("the effective account flag", () => {
  const OFFICE = {
    claude: resolve("/tmp/effective-flag-office-claude"),
    codex: resolve("/tmp/effective-flag-office-codex"),
  };
  const PERSONAL = {
    claude: resolve("/tmp/effective-flag-personal-claude"),
    codex: resolve("/tmp/effective-flag-personal-codex"),
  };
  type Provider = "claude" | "codex";

  // `active`: the providers whose personal sign-in is active. `connected`:
  // the account directories that report a connected account. `claudeDir`
  // overrides where the member's agents point CLAUDE_CONFIG_DIR.
  function managerFor(state: {
    active: Provider[];
    connected: string[];
    claudeDir?: string;
  }) {
    const client =
      (variable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME") =>
      (env: Record<string, string | undefined>) => ({
        start: async () => {},
        read: async () => ({
          connected: state.connected.includes(resolve(env[variable] ?? "")),
        }),
        close: async () => {},
      });
    const dir = (provider: Provider) =>
      state.active.includes(provider) ? PERSONAL[provider] : OFFICE[provider];
    return new ProviderAccountManager(
      () => {},
      client("CODEX_HOME") as never,
      undefined,
      (id) => id,
      () => ({
        CLAUDE_CONFIG_DIR: state.claudeDir ?? dir("claude"),
        CODEX_HOME: dir("codex"),
      }),
      client("CLAUDE_CONFIG_DIR") as never,
      () => ({ CLAUDE_CONFIG_DIR: OFFICE.claude, CODEX_HOME: OFFICE.codex }),
      () => ({}),
      () => ({}),
      () => [{ id: "member" }],
      (_id, provider) => PERSONAL[provider],
      (_id, provider) => PERSONAL[provider],
      (_id, provider) => state.active.includes(provider),
    );
  }
  const effective = (
    accounts: Array<{ provider: string; scope: string; effective?: boolean }>,
  ) =>
    accounts
      .filter((a) => a.effective === true)
      .map((a) => `${a.provider}:${a.scope}`)
      .sort();

  it("marks the office accounts when no personal sign-in is active", async () => {
    const manager = managerFor({
      active: [],
      connected: [OFFICE.claude, OFFICE.codex],
    });
    expect(effective(await manager.list("member"))).toEqual([
      "claude:office",
      "codex:office",
    ]);
  });

  it("marks an active personal sign-in that is not connected, not the connected office one", async () => {
    const manager = managerFor({
      active: ["claude"],
      connected: [OFFICE.claude, OFFICE.codex],
    });
    const accounts = await manager.list("member");
    // The condition this case is for: office connected, personal not.
    expect(
      accounts
        .filter((a) => a.provider === "claude")
        .map((a) => [a.scope, a.accountStatus]),
    ).toEqual([
      ["office", "connected"],
      ["personal", "not_connected"],
    ]);
    expect(manager.effectiveTarget("member", "claude").scope).toBe("personal");
    expect(effective(accounts)).toEqual(["claude:personal", "codex:office"]);
    // The snapshot pushed to the browser carries the same flag.
    expect(effective((await manager.cachedList("member"))!)).toEqual([
      "claude:personal",
      "codex:office",
    ]);
  });

  it("marks no account of a provider whose directory maps to no scope", async () => {
    const manager = managerFor({
      active: [],
      connected: [OFFICE.claude, OFFICE.codex],
      claudeDir: resolve("/tmp/effective-flag-elsewhere"),
    });
    expect(() => manager.effectiveTarget("member", "claude")).toThrow();
    expect(effective(await manager.list("member"))).toEqual(["codex:office"]);
  });
});
