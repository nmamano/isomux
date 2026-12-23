// The end of a Claude sign-in in the account manager (task e37cfbbf): what a
// new sign-in over a live one shows while it runs and when it fails, when the
// end monitor (claude-sign-in-end.ts) is told, the signInEnd field of a wire,
// and the list of sign-ins the monitor reads.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeSignInEnd } from "./claude-sign-in-end.ts";
import { ProviderAccountManager } from "./provider-account-manager.ts";
import {
  removeProviderApiKey,
  saveProviderApiKey,
} from "./provider-api-keys.ts";
import type { ProviderAccountWire } from "../shared/types.ts";

const root = mkdtempSync(join(tmpdir(), "sign-in-end-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const OFFICE_DIR = join(root, "office");
const homeOf = (userId: string) => join(root, `${userId}-claude`);
const OLD = "old@example.test";
const NEW = "new@example.test";
const END = Date.parse("2027-01-19T22:43:00Z");

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
  expect(condition()).toBe(true);
};
const pick = (
  accounts: readonly ProviderAccountWire[] | undefined,
  scope: "office" | "personal" = "office",
  provider: "claude" | "codex" = "claude",
) => accounts?.find((a) => a.provider === provider && a.scope === scope);

// One client plays every Claude role; `account` is what Claude reports now.
function fixture() {
  const s = {
    account: OLD as string | null,
    personal: false,
    officeEnv: {} as Record<string, string>,
    memberEnv: {} as Record<string, string>,
    ownEnv: {} as Record<string, Record<string, string>>,
    readFails: false,
  };
  const pushes: { userId: string; wire: ProviderAccountWire | undefined }[] =
    [];
  const flows: { resolve: () => void; reject: (err: Error) => void }[] = [];
  const manager = new ProviderAccountManager(
    (userId, accounts) => pushes.push({ userId, wire: pick(accounts) }),
    (() => ({
      start: async () => {},
      read: async () => ({ connected: true, label: "codex@example.test" }),
      close: async () => {},
    })) as never,
    undefined,
    (id) => id,
    () => ({ ...s.officeEnv, ...s.memberEnv }),
    (() => ({
      start: async () => {},
      login: async () => ({ authUrl: "https://claude.com/oauth/" }),
      submitCode: async () => {},
      waitForCompletion: () =>
        new Promise<void>((resolve, reject) => flows.push({ resolve, reject })),
      read: async () => {
        if (s.readFails) throw new Error("no answer");
        return s.account === null
          ? { connected: false }
          : { connected: true, label: s.account };
      },
      close: async () => {},
    })) as never,
    () => ({ ...s.officeEnv, CLAUDE_CONFIG_DIR: OFFICE_DIR }),
    () => ({}),
    (userId) => s.ownEnv[userId] ?? {},
    () => [{ id: "owner", name: "Owner" }, { id: "member" }],
    (userId, provider) => join(root, `${userId}-${provider}`),
    (userId, provider) => join(root, `${userId}-${provider}`),
    (userId) => s.personal && userId === "member",
    (userId) => {
      if (userId === "member") s.personal = true;
    },
    () => {},
    () => () => {},
    () => null,
  );
  // What the monitor says for each folder, and when it was told.
  const ends = new Map<string, ClaudeSignInEnd>();
  const told: { dir: string; signedIn: unknown; pushes: number }[] = [];
  // The folders the monitor can read while it is told.
  const readable: string[][] = [];
  let hold: Promise<void> | null = null;
  manager.signInEnds = {
    endOf: (dir) => ends.get(dir) ?? null,
    changed: async (dir, signedIn) => {
      told.push({ dir, signedIn, pushes: pushes.length });
      readable.push(
        manager
          .claudeSignIns()
          .flatMap((signIn) => (signIn.state === "on" ? [signIn.dir] : [])),
      );
      await hold;
      ends.delete(dir);
    },
  };
  return {
    s,
    manager,
    pushes,
    flows,
    ends,
    told,
    readable,
    holdChanged() {
      let release!: () => void;
      hold = new Promise((resolve) => (release = resolve));
      return release;
    },
    start: () => manager.startLogin("owner", "claude", "office", "browser"),
    office: async (userId = "owner") => pick(await manager.list(userId)),
  };
}

describe("a sign-in over a connected account", () => {
  it("stays connected with its account while it waits, for the holder and for the others", async () => {
    const f = fixture();
    // No read before it: the page may be open longer than a status is kept.
    const started = await f.start();
    const still = { accountStatus: "connected", accountLabel: OLD };
    const waiting = { loginStatus: "waiting_external", ...still };
    expect(started.ok && started.value.account).toMatchObject({
      ...waiting,
      login: { phase: "waiting" },
    });
    expect(await f.office()).toMatchObject(waiting);
    const other = await f.office("member");
    expect(other).toMatchObject({
      loginStatus: "waiting_external",
      accountStatus: "connected",
      loginQueue: { holderName: "Owner" },
    });
    await f.manager.submitCode("owner", "claude", "office", "code#state");
    expect(await f.office()).toMatchObject({
      ...waiting,
      login: { phase: "verifying" },
    });
    await f.manager.cancel("owner", "claude", "office");
    expect(await f.office()).toMatchObject({ loginStatus: "idle", ...still });
  });

  it("that fails says so on the account that still works, and tells the monitor nothing", async () => {
    const f = fixture();
    await f.start();
    f.flows[0].reject(new Error("Claude did not accept this code."));
    await until(() => f.pushes.at(-1)?.wire?.loginStatus === "interrupted");
    expect(f.pushes.at(-1)?.wire).toMatchObject({
      accountStatus: "connected",
      accountLabel: OLD,
      error: "Claude did not accept this code.",
    });
    expect(f.told).toEqual([]);
  });

  it("of a signed-out folder shows not connected until it completes", async () => {
    const f = fixture();
    f.s.account = null;
    await f.start();
    expect((await f.office())?.accountStatus).toBe("not_connected");
    f.flows[0].reject(new Error("no"));
    await until(() => f.pushes.at(-1)?.wire?.loginStatus === "interrupted");
    expect(f.pushes.at(-1)?.wire?.accountStatus).toBe("not_connected");
  });
});

describe("the end monitor", () => {
  it("hears of a completed sign-in, with its email, before the accounts are published", async () => {
    const f = fixture();
    f.ends.set(OFFICE_DIR, { state: "may_end", at: END });
    await f.start();
    f.s.account = NEW;
    f.flows[0].resolve();
    await until(() => f.pushes.at(-1)?.wire?.loginStatus === "succeeded");
    expect(f.told.map(({ dir, signedIn }) => ({ dir, signedIn }))).toEqual([
      { dir: OFFICE_DIR, signedIn: { email: NEW } },
    ]);
    const succeeded = f.pushes.filter(
      (p) => p.wire?.loginStatus === "succeeded",
    );
    expect(succeeded.length).toBeGreaterThan(0);
    for (const { wire } of succeeded) {
      expect(wire).toMatchObject({
        accountStatus: "connected",
        accountLabel: NEW,
      });
      expect(wire?.signInEnd).toBeUndefined();
    }
  });

  // A member's scope is off until their first sign-in completes. Told while
  // it is still off, the monitor could not read the new sign-in.
  it("can read a member's first own sign-in when it hears of it", async () => {
    const f = fixture();
    f.s.account = null;
    await f.manager.startLogin("member", "claude", "personal", "browser");
    f.s.account = NEW;
    f.flows[0].resolve();
    await until(() => f.readable.length === 1);
    expect(f.told[0]).toMatchObject({
      dir: homeOf("member"),
      signedIn: { email: NEW },
    });
    expect(f.readable[0]).toContain(homeOf("member"));
  });

  it("holds no sign-in open: one cancelled while the monitor reads it does not end as succeeded", async () => {
    const f = fixture();
    const release = f.holdChanged();
    await f.start();
    f.flows[0].resolve();
    await until(() => f.told.length === 1);
    expect(await f.manager.cancel("owner", "claude", "office")).toBe(true);
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(f.pushes.map((p) => p.wire?.loginStatus)).not.toContain("succeeded");
    expect((await f.office())?.loginStatus).toBe("idle");
  });

  it("hears of a sign-out before the accounts are published", async () => {
    const f = fixture();
    f.s.account = null;
    await f.manager.disconnect("owner", "claude", "office");
    expect(f.told).toEqual([
      { dir: OFFICE_DIR, signedIn: undefined, pushes: 0 },
    ]);
    expect(f.pushes.map((p) => p.userId).sort()).toEqual(["member", "owner"]);
    // Codex has no such end.
    await f.manager.disconnect("owner", "codex", "office");
    expect(f.told).toHaveLength(1);
  });
});

describe("signInEnd on a wire", () => {
  it("is may_end on a connected account only, read at each list, and never on Codex", async () => {
    const f = fixture();
    expect((await f.office())?.signInEnd).toBeUndefined();
    // The status of the account is cached; its end is not.
    f.ends.set(OFFICE_DIR, { state: "may_end", at: END });
    const accounts = await f.manager.list("owner");
    expect(pick(accounts)).toMatchObject({
      accountStatus: "connected",
      signInEnd: { state: "may_end", at: END },
    });
    expect(
      accounts.filter((a) => a.signInEnd).map((a) => [a.provider, a.scope]),
    ).toEqual([["claude", "office"]]);
    f.s.account = null;
    const out = pick(await f.manager.list("owner", true));
    expect(out?.accountStatus).toBe("not_connected");
    expect(out?.signInEnd).toBeUndefined();
  });

  it("is expired on an account that is not connected only, with the last email as its label", async () => {
    const f = fixture();
    f.ends.set(OFFICE_DIR, { state: "expired", email: OLD });
    const connected = await f.office();
    expect(connected?.accountStatus).toBe("connected");
    expect(connected?.signInEnd).toBeUndefined();
    f.s.account = null;
    const out = pick(await f.manager.list("owner", true));
    expect(out).toMatchObject({
      accountStatus: "not_connected",
      accountLabel: OLD,
      signInEnd: { state: "expired" },
    });
    // The email is the label, on no second field.
    expect(JSON.stringify(out).split(OLD)).toHaveLength(2);
    f.ends.set(OFFICE_DIR, { state: "expired", email: null });
    const unnamed = await f.office();
    expect(unnamed?.signInEnd).toEqual({ state: "expired" });
    expect(unnamed?.accountLabel ?? null).toBeNull();
  });
});

describe("the sign-ins the monitor reads", () => {
  const states = (f: ReturnType<typeof fixture>) =>
    Object.fromEntries(
      f.manager
        .claudeSignIns()
        .map((signIn) => [
          signIn.scope.kind === "office" ? "office" : signIn.scope.userId,
          signIn.state === "on" ? signIn.dir : signIn.state,
        ]),
    );

  it("are the office's and each member's own while it is on", () => {
    const f = fixture();
    expect(states(f)).toEqual({
      office: OFFICE_DIR,
      owner: "off",
      member: "off",
    });
    f.s.personal = true;
    f.s.ownEnv.owner = { CLAUDE_CONFIG_DIR: join(root, "mine") };
    expect(states(f)).toEqual({
      office: OFFICE_DIR,
      owner: join(root, "mine"),
      member: homeOf("member"),
    });
    // The office's own folder as a member's: it maps to no scope.
    f.s.ownEnv.owner = { CLAUDE_CONFIG_DIR: OFFICE_DIR };
    expect(states(f).owner).toBe("unresolved");
  });

  it("are off where Claude signs in with a token, a cloud or a key", () => {
    const f = fixture();
    f.s.personal = true;
    f.s.memberEnv = { CLAUDE_CODE_OAUTH_TOKEN: "t" };
    expect(states(f)).toMatchObject({ office: OFFICE_DIR, member: "off" });
    // A model key in a variable goes to the agent's commands, not to Claude.
    f.s.memberEnv = { ANTHROPIC_API_KEY: "sk-ant-api03-variable" };
    expect(states(f).member).toBe(homeOf("member"));
    f.s.memberEnv = {};
    const routes: Record<string, string>[] = [
      { CLAUDE_CODE_OAUTH_TOKEN: "t" },
      { CLAUDE_CODE_USE_BEDROCK: "1" },
      { ANTHROPIC_BASE_URL: "https://proxy.test", ANTHROPIC_AUTH_TOKEN: "t" },
    ];
    for (const route of routes) {
      f.s.officeEnv = route;
      expect([route, states(f).office]).toEqual([route, "off"]);
    }
    f.s.officeEnv = {};
    const key = "sk-ant-api03-test";
    saveProviderApiKey("claude", { office: true }, key);
    try {
      // The office's key: a member's own sign-in still runs their agents.
      expect(states(f)).toMatchObject({
        office: "off",
        member: homeOf("member"),
      });
      saveProviderApiKey("claude", { userId: "member" }, key);
      expect(states(f)).toMatchObject({ office: "off", member: "off" });
    } finally {
      removeProviderApiKey("claude", { office: true });
      removeProviderApiKey("claude", { userId: "member" });
    }
    expect(states(f)).toMatchObject({
      office: OFFICE_DIR,
      member: homeOf("member"),
    });
  });

  it("give their email, and null when it cannot be read or a sign-in runs on the folder", async () => {
    const f = fixture();
    const office = f.manager
      .claudeSignIns()
      .find((signIn) => signIn.scope.kind === "office");
    if (office?.state !== "on") throw new Error("the office sign-in is off");
    expect(await f.manager.claudeSignInEmail(office)).toBe(OLD);
    await f.start();
    expect(await f.manager.claudeSignInEmail(office)).toBeNull();
    await f.manager.cancel("owner", "claude", "office");

    const g = fixture();
    g.s.readFails = true;
    expect(await g.manager.claudeSignInEmail(office)).toBeNull();
  });
});
