// ProviderAccountManager: signing out a removed member, and which account's
// flag counts for a member.
import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { ProviderAccountManager } from "./provider-account-manager.ts";
import { managedUserEnvExists, removeManagedUserEnv } from "./user-env.ts";
import { MemberClosedError, beginMemberRemoval } from "./member-removal.ts";
import { withFallbackChanges } from "./test-support/provider-account-fixture.ts";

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
