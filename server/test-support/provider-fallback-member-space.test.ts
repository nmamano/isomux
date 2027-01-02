// Fallback to the office sign-in for an isolated member: the office's sign-in
// in her own space. Seam as in provider-fallback.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import { WEEK_MS } from "../office-usage.ts";
import { setTestManagedOfficeEnv } from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { type OfficeAuth, type OfficeLoginSync } from "../office-login-sync.ts";
import { effectiveProviderDirectory } from "../provider-folders.ts";
import { type FakeSession } from "./fake-backend.ts";
import { settle } from "./settle.ts";
import {
  type Engine,
  HOUR,
  type Harness,
  TO_OFFICE,
  accountOf,
  aliceId,
  cleanUpMember,
  continuesTo,
  conversationAt,
  endTurn,
  lines,
  makeHarness,
  memberDir,
  memberTurn,
  officeDir,
  persisted,
  personal,
  sessionWith,
  setUpMember,
  spawn,
  stopTurn,
  toOffice,
  waitUntil,
} from "./provider-fallback-fixture.ts";

beforeEach(setUpMember);
afterEach(cleanUpMember);

// Later files in the same bun process: no Alice of ours and none of her
// files (a member with office files makes go-on plan a move).
afterAll(() => resetStateRoot(STATE_ROOT));

// An isolated member (own OS user, internal-docs/member-os-user-design.md
// 1.6, task 56b68f0f): the office sign-in reaches her as it reaches any
// member, through her member office folder (server/office-login-sync.ts),
// which Isomux keeps signed in with the office's current credential. The
// office's own folder never reaches her agents' env. The properties:
// - the fallback and the default (no sign-in of her own) run there, and her
//   agent reads the office sign-in, as a member without her own OS user;
// - each Claude launch there (session, one-shot) comes after a sync of her
//   file; each Codex launch there carries the office login (officeAuth),
//   after her own auth.json, if any, moved away; her own sign-in gets
//   neither;
// - the member usage cap counts a turn there as the office's;
// - a Claude key the office set wins there as for anyone.
describe("an isolated member: the office sign-in in her own space", () => {
  const AUTH: OfficeAuth = {
    tokens: async () => ({
      accessToken: "office-codex-access",
      chatgptAccountId: "acct-office",
      chatgptPlanType: "plus",
    }),
    refresh: async () => {
      throw new Error("not used");
    },
  };
  // The sync, recording each call with the number of sessions made before
  // it.
  function recordingSync() {
    const calls: { op: string; userId: string; sessions: number }[] = [];
    let harness: Harness | undefined;
    const sessions = () => harness?.fake.sessions.length ?? 0;
    const sync: OfficeLoginSync = {
      syncClaude: async (userId) => {
        calls.push({ op: "claude", userId, sessions: sessions() });
      },
      prepareCodex: async (userId) => {
        calls.push({ op: "codex", userId, sessions: sessions() });
      },
      codexOfficeAuth: () => AUTH,
      start: () => {},
      close: () => {},
    };
    return {
      sync,
      calls,
      attach(h: Harness) {
        harness = h;
      },
      // Whether `engine`'s sync for Alice ran before session `s` was made.
      before(h: Harness, s: FakeSession, engine: Engine): boolean {
        const index = h.fake.sessions.indexOf(s);
        return calls.some(
          (c) =>
            c.op === engine && c.userId === aliceId() && c.sessions <= index,
        );
      },
    };
  }
  function isolatedHarness(opts: Parameters<typeof makeHarness>[2] = {}): {
    h: Harness;
    rec: ReturnType<typeof recordingSync>;
  } {
    const rec = recordingSync();
    const h = makeHarness(undefined, [], {
      ...opts,
      officeLoginSync: rec.sync,
    });
    rec.attach(h);
    return { h, rec };
  }
  // Her default Claude root and Codex home (memberOfficeFolder, whose own
  // test is in server/office-login-sync.test.ts).
  const folder = (iso: IsolatedMember, engine: Engine) =>
    engine === "claude"
      ? join(iso.home, ".claude")
      : join(iso.member.host.agentRoot(), "codex-home");
  // The folder the engine reads in a session's env.
  const effective = (
    env: { [key: string]: string | undefined } | undefined,
    engine: Engine,
  ) => effectiveProviderDirectory(engine, env ?? {});
  const everyEnv = (h: Harness) =>
    h.fake.sessions.flatMap((x) => Object.values(x.opts.env ?? {}));

  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: a stop on her own sign-in continues on her member office folder, with the conversation moved there`, async () => {
      const iso = await isolateMember(aliceId());
      try {
        const { h, rec } = isolatedHarness();
        const info = await spawn(h, engine);
        const reset = h.office.clock.now() + 5 * HOUR;
        const { before, after } = await toOffice(h, info.id, engine, reset);
        expect({
          // The enabling condition: her turn ran on her own sign-in.
          before: effective(before.opts.env, engine),
          beforeLogin: before.opts.officeAuth,
          after: effective(after.opts.env, engine),
          // That Claude folder is the default one of her own home: with the
          // variable set, her MCP servers would be missing (task d1da64f7).
          claudeVariable: after.opts.env?.CLAUDE_CONFIG_DIR,
          afterLogin: after.opts.officeAuth === AUTH,
          prepared: rec.before(h, after, engine),
          sameConversation:
            after.sessionId === before.sessionId && after.isResume,
          conversation: conversationAt(
            engine,
            folder(iso, engine),
            before.sessionId,
          ),
          officeFolder: everyEnv(h).includes(officeDir(engine)),
        }).toEqual({
          before: memberDir(engine),
          beforeLogin: undefined,
          after: folder(iso, engine),
          claudeVariable: engine === "claude" ? undefined : memberDir("claude"),
          // Claude reads its file; only Codex logs in.
          afterLogin: engine === "codex",
          prepared: true,
          sameConversation: true,
          conversation: `conversation ${before.sessionId}\n`,
          officeFolder: false,
        });
        expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
        expect((await h.mgr.getAgentSubscriptionUsage(info.id)).signIn).toBe(
          "office",
        );
      } finally {
        iso.dispose();
      }
    });

    it(`${engine}: with no sign-in of her own, her agents run on her member office folder and read the office sign-in, as a member without her own OS user`, async () => {
      personal[engine] = false;
      // The same member without her own OS user: the office sign-in.
      const plain = makeHarness();
      const p = await spawn(plain, engine, { name: "Plain" });
      const plainSession = await memberTurn(
        plain,
        p.id,
        "plain",
        engine,
        false,
      );
      const plainSignIn = (await plain.mgr.getAgentSubscriptionUsage(p.id))
        .signIn;
      expect(plainSession.opts.officeAuth).toBeUndefined();

      const iso = await isolateMember(aliceId());
      try {
        const { h, rec } = isolatedHarness();
        const info = await spawn(h, engine);
        const s = await memberTurn(h, info.id, "work", engine, false);
        expect({
          plainSignIn,
          dir: effective(s.opts.env, engine),
          login: s.opts.officeAuth === AUTH,
          prepared: rec.before(h, s, engine),
          signIn: (await h.mgr.getAgentSubscriptionUsage(info.id)).signIn,
          officeFolder: everyEnv(h).includes(officeDir(engine)),
        }).toEqual({
          plainSignIn: "office",
          dir: folder(iso, engine),
          login: engine === "codex",
          prepared: true,
          signIn: "office",
          officeFolder: false,
        });
      } finally {
        iso.dispose();
      }
    });

    it(`${engine}: her topic runs on her member office folder while her agents do, and on her own sign-in otherwise`, async () => {
      // Claude: a token the office set signs every topic in, so the topic's
      // sign-in check passes on both folders; the folder and the login are
      // the route's. (A Claude key in Variables signs nothing in: task
      // 36683fb5.) Codex: her own sign-in is an auth.json in her personal
      // home; the member office folder holds none, as in the office (the
      // office tokens log in, officeAuth), and a model key in Variables signs
      // nothing in (task b34bf45c), so the topic's sign-in check must count
      // the office login.
      setTestManagedOfficeEnv({
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-office",
      });
      const iso = await isolateMember(aliceId());
      if (engine === "codex") {
        mkdirSync(memberDir("codex"), { recursive: true });
        writeFileSync(join(memberDir("codex"), "auth.json"), "{}");
      }
      try {
        const topics: {
          dir: string;
          login: boolean;
          synced: boolean;
        }[] = [];
        const ref: { rec?: ReturnType<typeof recordingSync> } = {};
        const made = isolatedHarness({
          oneShot: async (_prompt, opts) => {
            topics.push({
              dir: effective(opts.env, engine),
              login: opts.officeAuth === AUTH,
              synced: ref.rec!.calls.some(
                (c) => c.op === engine && c.userId === aliceId(),
              ),
            });
            return "A label";
          },
        });
        ref.rec = made.rec;
        const h = made.h;
        // Her own sign-in first.
        const info = await spawn(h, engine);
        await memberTurn(h, info.id, "work", engine, false);
        await waitUntil(() => topics.length === 1, "first topic");
        // Then none of her own.
        personal[engine] = false;
        const other = await spawn(h, engine, { name: "Other agent" });
        await memberTurn(h, other.id, "more", engine, false);
        await waitUntil(() => topics.length === 2, "second topic");
        expect(topics).toEqual([
          { dir: memberDir(engine), login: false, synced: false },
          { dir: folder(iso, engine), login: engine === "codex", synced: true },
        ]);
      } finally {
        iso.dispose();
      }
    });
  }

  it("the member usage cap counts a continue on her member office folder as the office's", async () => {
    const reads = { count: 0 };
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read() {
            reads.count++;
            return {
              kind: "weekly",
              usedPercent: 99,
              resetsAtMs: Date.now() + WEEK_MS / 2,
              observedAtMs: Date.now(),
            };
          },
          invalidate() {},
          close() {},
        },
        officeDir: (provider) => officeDir(provider),
        load: () => true,
        save: () => {},
        loadShare: () => 80,
        saveShare: () => {},
      }),
    );
    const iso = await isolateMember(aliceId());
    try {
      const { h } = isolatedHarness();
      const info = await spawn(h);
      const s = await memberTurn(h, info.id, "work");
      stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR });
      await waitUntil(
        () => lines(h, info.id, TO_OFFICE).length === 1,
        "moved to the office",
      );
      await waitUntil(
        () =>
          h.logs.some(
            (e) =>
              e.kind === "error" &&
              (e.message ?? []).some(
                (p) =>
                  typeof p === "object" &&
                  p.key === "systemEntries.usageCap.pace",
              ),
          ),
        "the cap refused the continue",
      );
      await settle();
      expect([reads.count > 0, continuesTo(h, info.id)]).toEqual([true, 0]);
    } finally {
      iso.dispose();
    }
  });

  it("a Claude key the office set reaches her member office folder session, as it reaches any member", async () => {
    personal.claude = false;
    setTestManagedOfficeEnv({ ANTHROPIC_API_KEY: "sk-ant-office" });
    const iso = await isolateMember(aliceId());
    try {
      const { h } = isolatedHarness();
      const info = await spawn(h);
      const s = await memberTurn(h, info.id, "work", "claude", false);
      expect([
        effective(s.opts.env, "claude"),
        s.opts.env?.ANTHROPIC_API_KEY,
      ]).toEqual([folder(iso, "claude"), "sk-ant-office"]);
    } finally {
      iso.dispose();
    }
  });

  // An agent that went to the office sign-in before its member was
  // isolated keeps officeFallback = true (and, for Claude, a pin on the
  // office folder) in its record. Neither may bring the office's own folder
  // into her env.
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: an agent left on the office's folder from before the isolation never runs there again`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const reset = h.office.clock.now() + 5 * HOUR;
      const { after } = await toOffice(h, info.id, engine, reset);
      await endTurn(h, info.id, after);
      expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
      // The enabling condition: the record says the office sign-in.
      expect(persisted(info.id)?.officeFallback).toBe(true);
      expect(accountOf(after, engine)).toBe(officeDir(engine));

      const iso = await isolateMember(aliceId());
      try {
        const before = h.fake.sessions.length;
        void h.mgr.sendMessage(info.id, "isolated", "Alice");
        await waitUntil(
          () => !!sessionWith(h, info.id, (t) => t.endsWith("isolated")),
          "the turn after the isolation sent",
        );
        const next = sessionWith(h, info.id, (t) => t.endsWith("isolated"))!;
        expect(h.fake.sessions.indexOf(next)).toBeGreaterThanOrEqual(before);
        expect(Object.values(next.opts.env ?? {})).not.toContain(
          officeDir(engine),
        );
      } finally {
        iso.dispose();
      }
    });
  }
});
