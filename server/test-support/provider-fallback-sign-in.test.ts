// Which sign-in an agent runs on, and what the member is told of it. Seam as
// in provider-fallback.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { getSessionClaudeConfigDir, loadAgents } from "../persistence.ts";
import { removeManagedUserEnv, writeManagedUserEnv } from "../user-env.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import { WEEK_MS } from "../office-usage.ts";
import { getBackend } from "../backends/index.ts";
import { setTestManagedOfficeEnv } from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import type { SubscriptionUsageResult } from "../backends/types.ts";
import {
  BACK,
  type Engine,
  HOUR,
  type Harness,
  MEMBER_KEY,
  OFFICE_KEY,
  TO_OFFICE,
  accountOf,
  aliceId,
  blocksIn,
  cleanUpMember,
  continuesTo,
  conversationAt,
  endTurn,
  isContinue,
  lines,
  makeHarness,
  makeOffice,
  memberDir,
  memberTurn,
  officeDir,
  persisted,
  personal,
  sentTo,
  sessionWith,
  setUpMember,
  spawn,
  stateOf,
  stopTurn,
  texts,
  toOffice,
  waitUntil,
} from "./provider-fallback-fixture.ts";

beforeEach(setUpMember);
afterEach(cleanUpMember);

// Later files in the same bun process: no Alice of ours and none of her
// files (a member with office files makes go-on plan a move).
afterAll(() => resetStateRoot(STATE_ROOT));

// Which sign-in the agent runs on (task 0ae91893): its member's own
// ("individual") or the office's ("office"). The subscription reading says
// it, and the agent's next turn says when it changes.
describe("the sign-in an agent runs on", () => {
  // Credentials in the run's env would decide the sign-in for every case.
  const NO_CREDENTIAL = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CODEX_API_KEY: "",
    OPENAI_API_KEY: "",
  };
  beforeEach(() => setTestManagedOfficeEnv(NO_CREDENTIAL));

  const signIn = async (h: Harness, id: string) =>
    (await h.mgr.getAgentSubscriptionUsage(id)).signIn;

  const blocksTo = (h: Harness, id: string) => sentTo(h, id).flatMap(blocksIn);
  const sentWith = (h: Harness, id: string, text: string) =>
    sentTo(h, id).find((t) => t.endsWith(text));

  async function turn(h: Harness, id: string, text: string): Promise<string> {
    void h.mgr.sendMessage(id, text, "Alice");
    await waitUntil(() => !!sentWith(h, id, text), `"${text}" sent`);
    return sentWith(h, id, text)!;
  }

  // The continue on the office sign-in is refused by the member usage cap,
  // so the notice armed by the move waits for the next send.
  function refuseOffice(): void {
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read() {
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
  }
  async function movedButNotSent(h: Harness): Promise<string> {
    refuseOffice();
    const info = await spawn(h);
    const s = await memberTurn(h, info.id, "work");
    stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR });
    await waitUntil(
      () => lines(h, info.id, TO_OFFICE).length === 1,
      "moved to the office",
    );
    await waitUntil(
      () => h.logs.some((e) => e.agentId === info.id && e.kind === "error"),
      "the cap refused the continue",
    );
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    expect(continuesTo(h, info.id)).toBe(0);
    setMemberUsageCapForTests(null);
    return info.id;
  }

  describe("the reading", () => {
    it("an agent whose member has no own sign-in, or that has no member, reads office", async () => {
      personal.claude = false;
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        CLAUDE_CONFIG_DIR: officeDir("claude"),
      });
      const h = makeHarness();
      for (const owner of ["alice", null] as const) {
        const info = await spawn(h, "claude", {
          name: `Owner ${owner}`,
          owner,
        });
        expect({ owner, before: await signIn(h, info.id) }).toEqual({
          owner,
          before: "office",
        });
        await turn(h, info.id, `hello ${owner}`);
        expect({ owner, live: await signIn(h, info.id) }).toEqual({
          owner,
          live: "office",
        });
      }
    });

    // A token in the env that the engine signs in with picks the account
    // whatever the folder: the one who set it pays. (A Claude key in
    // Variables reaches only commands: task 36683fb5.)
    const CLAUDE_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";
    it("claude: a token she set reads individual without her own sign-in", async () => {
      personal.claude = false;
      writeManagedUserEnv(aliceId(), { [CLAUDE_TOKEN]: "alice-key" });
      const h = makeHarness();
      const info = await spawn(h, "claude");
      expect(await signIn(h, info.id)).toBe("individual");
      await turn(h, info.id, "hello");
      expect(await signIn(h, info.id)).toBe("individual");
    });

    it("claude: a token the office set reads office beside her own sign-in", async () => {
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        [CLAUDE_TOKEN]: "office-key",
      });
      const h = makeHarness();
      const info = await spawn(h, "claude");
      expect(await signIn(h, info.id)).toBe("office");
      await turn(h, info.id, "hello");
      // The session runs in her own folder, but on the office's token.
      expect(
        accountOf(
          sessionWith(h, info.id, (t) => t.endsWith("hello")),
          "claude",
        ),
      ).toBe(memberDir("claude"));
      expect(await signIn(h, info.id)).toBe("office");
    });

    // Codex signs in with no key from the env (task b34bf45c): a model key
    // in Variables picks no account, and the folder decides.
    it("codex: a model key in Variables picks no account: hers reads office without her own sign-in, the office's reads individual beside it", async () => {
      personal.codex = false;
      writeManagedUserEnv(aliceId(), {
        OPENAI_API_KEY: "alice-key",
        CODEX_API_KEY: "alice-key-2",
      });
      const h = makeHarness();
      const mine = await spawn(h, "codex");
      expect(await signIn(h, mine.id)).toBe("office");
      await turn(h, mine.id, "hello");
      expect(await signIn(h, mine.id)).toBe("office");

      removeManagedUserEnv(aliceId());
      personal.codex = true;
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        OPENAI_API_KEY: "office-key",
        CODEX_API_KEY: "office-key-2",
      });
      const h2 = makeHarness();
      const theirs = await spawn(h2, "codex", { name: "Second agent" });
      expect(await signIn(h2, theirs.id)).toBe("individual");
      await turn(h2, theirs.id, "hello again");
      expect(await signIn(h2, theirs.id)).toBe("individual");
    });

    it("opencode: her key reads individual, and the office key office", async () => {
      writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
      const h = makeHarness(makeOffice(), [], {
        capabilities: getBackend("opencode").capabilities,
      });
      const info = await spawn(h, "opencode");
      expect(await signIn(h, info.id)).toBe("individual");
      const s = await memberTurn(h, info.id, "work", "claude", false);
      expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);
      expect(await signIn(h, info.id)).toBe("individual");
      s.push({ kind: "usage_limit_stop" });
      s.push({
        kind: "turn_completed",
        status: "failed",
        error: "Quota exceeded for this plan.",
      });
      await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
      expect(accountOf(sessionWith(h, info.id, isContinue), "opencode")).toBe(
        OFFICE_KEY,
      );
      expect(await signIn(h, info.id)).toBe("office");

      // Without a key of hers, the office key.
      removeManagedUserEnv(aliceId());
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        OPENCODE_API_KEY: OFFICE_KEY,
      });
      const other = await spawn(h, "opencode", { name: "Other" });
      expect(await signIn(h, other.id)).toBe("office");
    });
  });

  // An agent with no live session shows the reading of the account its next
  // turn runs on, and names that sign-in (task 98d8e31a). Each account's
  // reading is taken by an agent running there.
  describe("the reading of an agent with no session", () => {
    const OFFICE_PERCENT = 39;
    const HER_PERCENT = 12;
    // The office's own agents run in the office account folders.
    beforeEach(() =>
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        CLAUDE_CONFIG_DIR: officeDir("claude"),
        CODEX_HOME: officeDir("codex"),
      }),
    );

    // Every session reads `percent` (null: nothing learned).
    function readings() {
      let percent: number | null = null;
      // Readings order by when they are taken, not by the wall clock at
      // commit, which can step back (task d9d4b821).
      let last = 0;
      const subscriptionUsage = async (): Promise<SubscriptionUsageResult> =>
        percent === null
          ? { kind: "unknown" }
          : {
              kind: "usage",
              observedAtMs: (last = Math.max(Date.now(), last + 1)),
              usage: {
                plan: "max",
                windows: [
                  {
                    label: "Weekly",
                    shortLabel: "WK",
                    durationMins: 10080,
                    usedPercent: percent,
                    resetsAtMs: null,
                  },
                ],
              },
            };
      return {
        opts: { subscriptionUsage },
        set: (next: number | null) => {
          percent = next;
        },
      };
    }
    type Readings = ReturnType<typeof readings>;

    // The reply, and the agent's info after it. `idle`: the reply was served
    // with no live session.
    async function view(h: Harness, id: string) {
      const reply = await h.mgr.getAgentSubscriptionUsage(id);
      const info = h.mgr.getAgent(id);
      return {
        signIn: reply.signIn,
        percent: reply.available ? reply.windows[0]?.usedPercent : null,
        notMeasured: !reply.available && reply.reason === "not_yet_measured",
        idle:
          reply.available &&
          reply.freshness === "cached" &&
          reply.staleReason === "no_session",
        infoSignIn: info?.signIn,
        infoPercent: info?.subscriptionUsage?.windows[0]?.usedPercent ?? null,
      };
    }
    const office = {
      signIn: "office",
      percent: OFFICE_PERCENT,
      notMeasured: false,
      idle: true,
      infoSignIn: "office",
      infoPercent: OFFICE_PERCENT,
    } as const;
    const hers = {
      signIn: "individual",
      percent: HER_PERCENT,
      notMeasured: false,
      idle: true,
      infoSignIn: "individual",
      infoPercent: HER_PERCENT,
    } as const;

    // A turn on `owner`'s account that reads `percent`.
    async function takeReading(
      h: Harness,
      r: Readings,
      engine: Engine,
      owner: "alice" | null,
      name = owner ? "Her taker" : "Office taker",
    ): Promise<void> {
      const taker = await spawn(h, engine, { name, owner });
      r.set(owner ? HER_PERCENT : OFFICE_PERCENT);
      const s = await memberTurn(h, taker.id, `reading ${owner}`, engine);
      expect(accountOf(s, engine)).toBe(
        owner ? memberDir(engine) : officeDir(engine),
      );
      await endTurn(h, taker.id, s);
      r.set(null);
    }

    // An agent of hers stops on her own sign-in, continues on the office's,
    // and rests with no session.
    async function restsOnOffice(
      h: Harness,
      engine: Engine,
    ): Promise<{ id: string; sessionId: string; reset: number }> {
      const info = await spawn(h, engine);
      const reset = h.office.clock.now() + HOUR;
      const { after } = await toOffice(h, info.id, engine, reset);
      expect(accountOf(after, engine)).toBe(officeDir(engine));
      await endTurn(h, info.id, after);
      expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
      expect(persisted(info.id)?.officeFallback).toBe(true);
      // Its conversation is in the office account folder.
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(info.id, after.sessionId)).toBe(
          officeDir("claude"),
        );
      expect(
        conversationAt(engine, officeDir(engine), after.sessionId),
      ).not.toBeNull();
      return { id: info.id, sessionId: after.sessionId, reset };
    }

    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: the office's reading while her fallback lasts, and hers when it ends with no event`, async () => {
        const r = readings();
        const h = makeHarness(makeOffice(), [], r.opts);
        await takeReading(h, r, engine, "alice");
        await takeReading(h, r, engine, null);
        const { id, sessionId, reset } = await restsOnOffice(h, engine);
        expect(await view(h, id)).toEqual(office);

        // The entry ends by time alone. The conversation is still in the
        // office folder; the next turn moves it home.
        const sent = sentTo(h, id).length;
        await h.office.clock.advance(reset - h.office.clock.now());
        expect(h.office.store.entry(aliceId(), engine)).toBeNull();
        expect(await view(h, id)).toEqual(hers);
        expect(sentTo(h, id).length).toBe(sent);
        expect(h.mgr.getCurrentSessionId(id)).toBe(sessionId);
        expect(persisted(id)?.officeFallback).toBe(true);

        // Her fallback starts and ends again by time. Nobody reads the
        // agent: a new reading of her account reaches its info, and the
        // sign-in moves with it.
        const reset2 = h.office.clock.now() + HOUR;
        h.office.store.start(aliceId(), engine, { until: reset2 });
        expect(await view(h, id)).toEqual(office);
        await h.office.clock.advance(reset2 - h.office.clock.now());
        await takeReading(h, r, engine, "alice", "Her second taker");
        expect({
          signIn: h.mgr.getAgent(id)?.signIn,
          percent:
            h.mgr.getAgent(id)?.subscriptionUsage?.windows[0]?.usedPercent,
        }).toEqual({ signIn: "individual", percent: HER_PERCENT });

        // That next turn runs on her own sign-in.
        await turn(h, id, "later");
        expect(
          accountOf(
            sessionWith(h, id, (t) => t.endsWith("later")),
            engine,
          ),
        ).toBe(memberDir(engine));
      });

      it(`${engine}: the office fallback switched off and on with no event moves the reading with it`, async () => {
        const r = readings();
        const h = makeHarness(makeOffice(), [], r.opts);
        await takeReading(h, r, engine, "alice");
        await takeReading(h, r, engine, null);
        const { id, sessionId } = await restsOnOffice(h, engine);
        expect(await view(h, id)).toEqual(office);
        h.office.store.setEnabled(false);
        expect(await view(h, id)).toEqual(hers);
        h.office.store.setEnabled(true);
        expect(await view(h, id)).toEqual(office);
        expect(h.mgr.getCurrentSessionId(id)).toBe(sessionId);
      });
    }

    it("claude: her own account has no reading yet: not measured, never the office's", async () => {
      const r = readings();
      const h = makeHarness(makeOffice(), [], r.opts);
      await takeReading(h, r, "claude", null);
      const { id, sessionId, reset } = await restsOnOffice(h, "claude");
      expect(await view(h, id)).toEqual(office);
      const sent = sentTo(h, id).length;
      await h.office.clock.advance(reset - h.office.clock.now());
      expect(await view(h, id)).toEqual({
        signIn: "individual",
        percent: null,
        notMeasured: true,
        idle: false,
        infoSignIn: "individual",
        infoPercent: null,
      });
      expect(sentTo(h, id).length).toBe(sent);
      expect(h.mgr.getCurrentSessionId(id)).toBe(sessionId);
    });

    // A conversation born in the office folder before she had her own
    // sign-in (task e4de1be4): once she signs in, its reading is hers, and
    // its next turn moves it there.
    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: a conversation kept in the office folder from before her own sign-in reads hers, and its next turn moves there`, async () => {
        const r = readings();
        const h = makeHarness(makeOffice(), [], r.opts);
        personal[engine] = false;
        const info = await spawn(h, engine, { name: "Old" });
        r.set(OFFICE_PERCENT);
        const s = await memberTurn(h, info.id, "before", engine);
        expect(accountOf(s, engine)).toBe(officeDir(engine));
        await endTurn(h, info.id, s);
        r.set(null);
        expect(await h.mgr.demoteToLazy(info.id)).toBe(true);

        personal[engine] = true;
        h.mgr.providerAccountChanged(engine, memberDir(engine));
        await takeReading(h, r, engine, "alice");
        if (engine === "claude")
          expect(getSessionClaudeConfigDir(info.id, s.sessionId)).toBe(
            officeDir("claude"),
          );
        expect(
          conversationAt(engine, officeDir(engine), s.sessionId),
        ).not.toBeNull();
        expect(persisted(info.id)?.officeFallback).toBeFalsy();
        expect(h.office.store.entry(aliceId(), engine)).toBeNull();
        expect(await view(h, info.id)).toEqual(hers);

        await turn(h, info.id, "after");
        expect(
          accountOf(
            sessionWith(h, info.id, (t) => t.endsWith("after")),
            engine,
          ),
        ).toBe(memberDir(engine));
      });
    }

    // Her fallback starts while this agent rests in her own folder: its
    // next turn moves to the office's sign-in, and its pill shows that at
    // once.
    it("claude: an agent resting on her own sign-in shows the office's reading when her fallback starts", async () => {
      const r = readings();
      const h = makeHarness(makeOffice(), [], r.opts);
      await takeReading(h, r, "claude", null);
      const b = await spawn(h, "claude", { name: "B" });
      r.set(HER_PERCENT);
      const s = await memberTurn(h, b.id, "first");
      await endTurn(h, b.id, s);
      r.set(null);
      expect(await h.mgr.demoteToLazy(b.id)).toBe(true);
      expect(await view(h, b.id)).toEqual(hers);

      const a = await spawn(h, "claude", { name: "A" });
      await toOffice(h, a.id, "claude", h.office.clock.now() + HOUR);
      expect(getSessionClaudeConfigDir(b.id, s.sessionId)).toBe(
        memberDir("claude"),
      );
      // Before anyone reads B.
      expect(h.mgr.getAgent(b.id)?.signIn).toBe("office");
      expect(
        h.mgr.getAgent(b.id)?.subscriptionUsage?.windows[0]?.usedPercent,
      ).toBe(OFFICE_PERCENT);
      expect(await view(h, b.id)).toEqual(office);
    });
  });

  describe("the notice", () => {
    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: the agent that stopped is told once on the continue, and once when it moves back`, async () => {
        const h = makeHarness();
        const info = await spawn(h, engine);
        const reset = h.office.clock.now() + HOUR;
        const { after } = await toOffice(h, info.id, engine, reset);
        const continued = texts(after).find(isContinue)!;
        // One account note on the continue: the block, not a second one in
        // the continue text.
        expect(blocksIn(continued)).toHaveLength(1);
        const out = blocksIn(continued)[0];
        expect(out).toContain("office");
        await endTurn(h, info.id, after);

        // Still on the office sign-in: no new block.
        expect(blocksIn(await turn(h, info.id, "again"))).toEqual([]);
        await endTurn(
          h,
          info.id,
          sessionWith(h, info.id, (t) => t.endsWith("again"))!,
        );

        await h.office.clock.advance(reset - h.office.clock.now());
        const later = await turn(h, info.id, "later");
        expect(lines(h, info.id, BACK)).toHaveLength(1);
        expect(blocksIn(later)).toHaveLength(1);
        const back = blocksIn(later)[0];
        expect(back).not.toContain("office");
        await endTurn(
          h,
          info.id,
          sessionWith(h, info.id, (t) => t.endsWith("later"))!,
        );

        expect(blocksIn(await turn(h, info.id, "after"))).toEqual([]);
        expect(blocksTo(h, info.id)).toEqual([out, back]);
      });

      it(`${engine}: another agent of hers is told at the turn that moves it`, async () => {
        const h = makeHarness();
        const b = await spawn(h, engine, { name: "B" });
        const s = await memberTurn(h, b.id, "first", engine);
        await endTurn(h, b.id, s);
        const a = await spawn(h, engine, { name: "A" });
        const { after } = await toOffice(
          h,
          a.id,
          engine,
          h.office.clock.now() + HOUR,
        );
        const out = blocksIn(texts(after).find(isContinue)!);
        expect(out).toHaveLength(1);

        expect(blocksTo(h, b.id)).toEqual([]);
        const moved = await turn(h, b.id, "from Alice");
        expect(lines(h, b.id, TO_OFFICE)).toHaveLength(1);
        expect(blocksIn(moved)).toEqual(out);
        await endTurn(
          h,
          b.id,
          sessionWith(h, b.id, (t) => t.endsWith("from Alice"))!,
        );
        expect(blocksIn(await turn(h, b.id, "again"))).toEqual([]);
      });
    }

    it("a notice not yet sent is withdrawn when the agent moves back first", async () => {
      const h = makeHarness();
      const id = await movedButNotSent(h);
      await h.office.clock.advance(HOUR);
      const later = await turn(h, id, "later");
      expect(lines(h, id, BACK)).toHaveLength(1);
      expect(blocksIn(later)).toEqual([]);
      expect(blocksTo(h, id)).toEqual([]);
    });

    it("a notice not yet sent survives a new conversation", async () => {
      const h = makeHarness();
      const id = await movedButNotSent(h);
      await h.mgr.newConversation(id);
      const fresh = await turn(h, id, "fresh");
      expect(sessionWith(h, id, (t) => t.endsWith("fresh"))?.isResume).toBe(
        false,
      );
      expect(blocksIn(fresh)).toHaveLength(1);
      expect(blocksIn(fresh)[0]).toContain("office");
      expect(blocksTo(h, id)).toHaveLength(1);
    });
  });

  // The usage pill reads the sign-in from the agent's info (task a715382d).
  // The info follows each change without a reading asked for, and an
  // unchanged sign-in sends no update.
  describe("on the agent's info", () => {
    const infoOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.signIn;
    const updatesOf = (h: Harness, id: string) =>
      h.signIns.filter((u) => u.agentId === id).map((u) => u.signIn);

    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: follows the move to the office sign-in and back, with one update per change`, async () => {
        const h = makeHarness();
        const info = await spawn(h, engine);
        expect(infoOf(h, info.id)).toBe("individual");
        expect(await signIn(h, info.id)).toBe("individual");
        const reset = h.office.clock.now() + HOUR;
        const { after } = await toOffice(h, info.id, engine, reset);
        expect(infoOf(h, info.id)).toBe("office");
        await endTurn(h, info.id, after);

        // Still on the office sign-in: a turn and a reading change nothing.
        await turn(h, info.id, "again");
        await endTurn(
          h,
          info.id,
          sessionWith(h, info.id, (t) => t.endsWith("again"))!,
        );
        expect(await signIn(h, info.id)).toBe("office");

        await h.office.clock.advance(reset - h.office.clock.now());
        await turn(h, info.id, "later");
        expect(infoOf(h, info.id)).toBe("individual");
        expect(await signIn(h, info.id)).toBe("individual");
        expect(updatesOf(h, info.id)).toEqual([
          "individual",
          "office",
          "individual",
        ]);
      });

      it(`${engine}: another agent of hers moves at its release, before anyone reads it`, async () => {
        const h = makeHarness();
        const b = await spawn(h, engine, { name: "B" });
        const s = await memberTurn(h, b.id, "first", engine);
        await endTurn(h, b.id, s);
        const a = await spawn(h, engine, { name: "A" });
        await toOffice(h, a.id, engine, h.office.clock.now() + HOUR);

        // B's live session is still on her own sign-in.
        expect(accountOf(s, engine)).toBe(memberDir(engine));
        expect(infoOf(h, b.id)).toBe("individual");
        expect(await signIn(h, b.id)).toBe("individual");
        expect(await h.mgr.demoteToLazy(b.id)).toBe(true);
        expect(infoOf(h, b.id)).toBe("office");
        expect(await signIn(h, b.id)).toBe("office");
        expect(updatesOf(h, b.id)).toEqual(["individual", "office"]);
      });
    }

    it("another agent of hers moves when its process ends by itself", async () => {
      const h = makeHarness();
      const b = await spawn(h, "claude", { name: "B" });
      const s = await memberTurn(h, b.id, "first");
      await endTurn(h, b.id, s);
      const a = await spawn(h, "claude", { name: "A" });
      await toOffice(h, a.id, "claude", h.office.clock.now() + HOUR);
      expect(infoOf(h, b.id)).toBe("individual");
      s.endStream();
      await waitUntil(() => infoOf(h, b.id) === "office", "B on office");
      expect(await signIn(h, b.id)).toBe("office");
    });

    it("a sign-out of her own account moves the agent to office", async () => {
      const h = makeHarness();
      const info = await spawn(h);
      expect(infoOf(h, info.id)).toBe("individual");
      personal.claude = false;
      h.mgr.providerAccountChanged("claude", memberDir("claude"));
      expect(infoOf(h, info.id)).toBe("office");
      expect(await signIn(h, info.id)).toBe("office");
    });

    it("an office key set while the agent has no session moves it to office", async () => {
      const h = makeHarness();
      const info = await spawn(h);
      await turn(h, info.id, "hello");
      await endTurn(
        h,
        info.id,
        sessionWith(h, info.id, (t) => t.endsWith("hello"))!,
      );
      expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
      expect(infoOf(h, info.id)).toBe("individual");
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        CLAUDE_CODE_OAUTH_TOKEN: "office-token",
      });
      h.mgr.envChanged("all");
      expect(infoOf(h, info.id)).toBe("office");
      expect(await signIn(h, info.id)).toBe("office");
    });

    it("a move the cap stopped before the continue shows at once", async () => {
      const h = makeHarness();
      const id = await movedButNotSent(h);
      expect(infoOf(h, id)).toBe("office");
      expect(updatesOf(h, id)).toEqual(["individual", "office"]);
      expect(await signIn(h, id)).toBe("office");
    });

    it("a restored agent has the sign-in it boots on, before anyone reads it", async () => {
      const h1 = makeHarness();
      const info = await spawn(h1);
      expect(infoOf(h1, info.id)).toBe("individual");
      // Signed out while the server was down: a value carried over from
      // before the restart would still say individual.
      personal.claude = false;
      const h2 = makeHarness(h1.office, loadAgents());
      await h2.mgr.restoreAgents();
      expect(infoOf(h2, info.id)).toBe("office");
      expect(await signIn(h2, info.id)).toBe("office");
    });
  });
});

// Task 2abdc171 (GitHub #120), task 36683fb5: a Claude key a member or the
// office saved as a variable never reaches the engine, with or without a
// Claude sign-in in the agent's config folder
// (server/backends/claude/engine-env.ts). The reading says who pays (signIn)
// and how the engine signs in (auth). A sign-in or sign-out at the folder
// changes nothing in the engine env, so it releases no agent. The fake
// backend gets the env before the spawn step, so a key in a session's env
// here is the variable, not proof of the engine's sign-in.
describe("a Claude key variable and the agent's sign-in", () => {
  const NO_CREDENTIAL = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CODEX_API_KEY: "",
    OPENAI_API_KEY: "",
  };
  // An office folder with no sign-in, so the box's own ~/.claude never
  // stands in.
  beforeEach(() => {
    mkdirSync(officeDir("claude"), { recursive: true });
    setTestManagedOfficeEnv({
      ...NO_CREDENTIAL,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
    });
  });

  const credentialsIn = (dir: string) => join(dir, ".credentials.json");
  function signInAt(dir: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      credentialsIn(dir),
      JSON.stringify({
        claudeAiOauth: { accessToken: "a", refreshToken: "r" },
      }),
    );
  }
  const reading = async (h: Harness, id: string) => {
    const { signIn, auth } = await h.mgr.getAgentSubscriptionUsage(id);
    return { signIn, auth };
  };
  async function turn(h: Harness, id: string, text: string) {
    void h.mgr.sendMessage(id, text, "Alice");
    await waitUntil(
      () => !!sessionWith(h, id, (t) => t.endsWith(text)),
      `"${text}" sent`,
    );
    return sessionWith(h, id, (t) => t.endsWith(text))!;
  }

  it("her key beside her own sign-in: her subscription", async () => {
    signInAt(memberDir("claude"));
    writeManagedUserEnv(aliceId(), { ANTHROPIC_API_KEY: "alice-key" });
    const h = makeHarness();
    const info = await spawn(h);
    expect(await reading(h, info.id)).toEqual({
      signIn: "individual",
      auth: "subscription",
    });
    const s = await memberTurn(h, info.id, "hello", "claude", false);
    // The enabling conditions: her folder, and her key in the env.
    expect([accountOf(s), s.opts.env?.ANTHROPIC_API_KEY]).toEqual([
      memberDir("claude"),
      "alice-key",
    ]);
    expect(await reading(h, info.id)).toEqual({
      signIn: "individual",
      auth: "subscription",
    });
  });

  it("the office key beside her own sign-in: her subscription, not the office's key", async () => {
    signInAt(memberDir("claude"));
    setTestManagedOfficeEnv({
      ...NO_CREDENTIAL,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
      ANTHROPIC_API_KEY: "office-key",
    });
    const h = makeHarness();
    const info = await spawn(h);
    const s = await memberTurn(h, info.id, "hello", "claude", false);
    expect([accountOf(s), s.opts.env?.ANTHROPIC_API_KEY]).toEqual([
      memberDir("claude"),
      "office-key",
    ]);
    expect(await reading(h, info.id)).toEqual({
      signIn: "individual",
      auth: "subscription",
    });
  });

  it("her key with no Claude sign-in does not sign in: no API billing", async () => {
    personal.claude = false;
    writeManagedUserEnv(aliceId(), { ANTHROPIC_API_KEY: "alice-key" });
    const h = makeHarness();
    const info = await spawn(h);
    const s = await memberTurn(h, info.id, "hello", "claude", false);
    // The enabling conditions: no sign-in in the folder, her key in the env.
    expect([
      accountOf(s),
      existsSync(credentialsIn(officeDir("claude"))),
      s.opts.env?.ANTHROPIC_API_KEY,
    ]).toEqual([officeDir("claude"), false, "alice-key"]);
    expect((await reading(h, info.id)).auth).toBe("subscription");
  });

  it("a sign-in or a sign-out at her folder releases no agent that has her key", async () => {
    mkdirSync(memberDir("claude"), { recursive: true });
    writeManagedUserEnv(aliceId(), { ANTHROPIC_API_KEY: "alice-key" });
    const h = makeHarness();
    const info = await spawn(h);
    const first = await memberTurn(h, info.id, "before");
    await endTurn(h, info.id, first);
    expect(first.opts.env?.ANTHROPIC_API_KEY).toBe("alice-key");
    signInAt(memberDir("claude"));
    h.mgr.providerAccountChanged("claude", memberDir("claude"));
    rmSync(credentialsIn(memberDir("claude")));
    h.mgr.providerAccountChanged("claude", memberDir("claude"));
    const next = await turn(h, info.id, "after");
    expect([next === first, first.closed]).toEqual([true, false]);
    expect((await reading(h, info.id)).auth).toBe("subscription");
  });

  it("a sign-out does not release an agent with no key variable", async () => {
    signInAt(memberDir("claude"));
    const h = makeHarness();
    const info = await spawn(h);
    const first = await memberTurn(h, info.id, "before");
    await endTurn(h, info.id, first);
    rmSync(credentialsIn(memberDir("claude")));
    h.mgr.providerAccountChanged("claude", memberDir("claude"));
    const next = await turn(h, info.id, "after");
    expect([next === first, first.closed]).toEqual([true, false]);
  });
});
