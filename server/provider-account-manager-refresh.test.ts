// ProviderAccountManager: a refresh that overlaps a sign-in step.
import { describe, expect, it } from "bun:test";
import { ProviderAccountManager } from "./provider-account-manager.ts";
import type { ProviderLoginWire } from "../shared/types.ts";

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
