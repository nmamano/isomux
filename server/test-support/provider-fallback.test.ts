// Fallback to the office sign-in when a member's own sign-in reaches its usage
// limit (server/provider-fallback.ts, task 2008c993). Seam: the DI manager
// (createAgentManager + FakeBackend) with an injected clock, fallback store and
// office account, as in server/test-support/limit-resume.test.ts. The member
// "Alice" has her own Claude and Codex sign-in (the personal provider homes);
// the office's are folders under the state root. A conversation's account is
// the CLAUDE_CONFIG_DIR / CODEX_HOME / OPENCODE_API_KEY its session started
// with, and its files are real files that the move copies. The store's own
// rules are in server/provider-fallback.test.ts and the file move in
// server/session-account-move.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { CLAUDE_SIGNED_IN } from "./claude-credentials.ts";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { english } from "../i18n.ts";
import {
  getSessionClaudeConfigDir,
  loadAgents,
  loadMessageQueuesRaw,
  saveLimitResume,
} from "../persistence.ts";
import {
  removeProviderApiKey,
  saveProviderApiKey,
} from "../provider-api-keys.ts";
import { writeManagedUserEnv } from "../user-env.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import { WEEK_MS } from "../office-usage.ts";
import {
  FALLBACK_CONTINUE_TEXT,
  SIGN_IN_NOTICE_TEXT,
  type FallbackFamily,
} from "../provider-fallback.ts";
import { LIMIT_RESUME_DELAY_MS, LIMIT_RESUME_TEXT } from "../limit-resume.ts";
import { getBackend } from "../backends/index.ts";
import { setTestManagedOfficeEnv } from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { type FakeSession } from "./fake-backend.ts";
import { type ReportedBackgroundTask } from "../../shared/types.ts";
import { settle } from "./settle.ts";
import {
  BACK,
  type Engine,
  HOUR,
  type Harness,
  MEMBER_KEY,
  OFFICE_KEY,
  type Office,
  STOPPED,
  TO_OFFICE,
  accountOf,
  aliceId,
  atOf,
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
  sessionsOf,
  setUpMember,
  spawn,
  stateOf,
  stopTurn,
  texts,
  toOffice,
  waitUntil,
} from "./provider-fallback-fixture.ts";

const OTHER = {
  kind: "agent" as const,
  agentId: "agent-other",
  agentName: "Other",
  roomName: "room-a",
};

beforeEach(setUpMember);
afterEach(cleanUpMember);

// Later files in the same bun process: no Alice of ours and none of her
// files (a member with office files makes go-on plan a move).
afterAll(() => resetStateRoot(STATE_ROOT));

const TO_OWN = "systemEntries.providerFallback.toOwn";

describe("a stop on the member's own sign-in, with the switch on", () => {
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: the conversation moves to the office sign-in and continues there, with one line`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const reset = h.office.clock.now() + 5 * HOUR;
      const { before, after } = await toOffice(h, info.id, engine, reset);
      const sid = before.sessionId;
      expect(accountOf(before, engine)).toBe(memberDir(engine));

      // The same conversation, resumed on the office sign-in after the old
      // session was closed.
      expect(before.closed).toBe(true);
      expect(after.isResume).toBe(true);
      expect(after.sessionId).toBe(sid);
      expect(accountOf(after, engine)).toBe(officeDir(engine));
      expect(conversationAt(engine, officeDir(engine), sid)).toBe(
        `conversation ${sid}\n`,
      );
      expect(conversationAt(engine, memberDir(engine), sid)).toBeNull();
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(info.id, sid)).toBe(
          officeDir("claude"),
        );

      // The entry, and no wait for the reset.
      expect(h.office.store.entry(aliceId(), engine)?.until).toBe(reset);
      expect(persisted(info.id)?.limitResumeAt).toBeUndefined();
      expect(persisted(info.id)?.officeFallback).toBe(true);

      // The member reads the stop and the switch, not the continue text.
      expect(lines(h, info.id, STOPPED)).toHaveLength(1);
      const switched = lines(h, info.id, TO_OFFICE);
      expect(switched.map((e) => [e.kind, atOf(e)])).toEqual([
        ["system", reset],
      ]);
      expect(lines(h, info.id, BACK)).toEqual([]);
      expect(
        h.logs.some(
          (e) =>
            e.kind === "user_message" &&
            e.content.includes(FALLBACK_CONTINUE_TEXT),
        ),
      ).toBe(false);

      // Only agent sessions change: the member's env for everything else
      // (schedules, terminal, sign-in card) stays on her own sign-in.
      const env = h.mgr.buildEnvForUserId(aliceId());
      expect(
        engine === "claude" ? env?.CLAUDE_CONFIG_DIR : env?.CODEX_HOME,
      ).toBe(memberDir(engine));

      // The continue turn runs to its end on the office sign-in.
      await endTurn(h, info.id, after);
      expect(continuesTo(h, info.id)).toBe(1);
    });
  }

  it("the continue goes through the member usage cap, which counts the office sign-in", async () => {
    const reads = { count: 0 };
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read() {
            reads.count++;
            // Well ahead of any day's line.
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
    const h = makeHarness();
    const info = await spawn(h);
    // Her own sign-in is not the office's: the cap lets her turn run.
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
    expect(reads.count).toBeGreaterThan(0);
    expect(continuesTo(h, info.id)).toBe(0);
    expect(
      sessionsOf(h, info.id)
        .map((x) => accountOf(x))
        .at(-1),
    ).toBe(officeDir("claude"));
  });

  it("with the office's resume after a limit off: no continue, and the next turn runs on the office sign-in", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    saveLimitResume(false);
    const reset = h.office.clock.now() + HOUR;
    const s = await memberTurn(h, info.id, "work");
    stopTurn(s, "claude", { resetsAtMs: reset });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    await settle();
    expect(continuesTo(h, info.id)).toBe(0);
    expect(h.office.store.entry(aliceId(), "claude")?.until).toBe(reset);
    expect(persisted(info.id)?.limitResumeAt).toBeUndefined();

    void h.mgr.sendMessage(info.id, "next", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("next")),
      "next turn sent",
    );
    expect(accountOf(sessionWith(h, info.id, (t) => t.endsWith("next")))).toBe(
      officeDir("claude"),
    );
    expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
  });

  // The stop belongs to its turn (task 5433c5e1): a turn whose stream fails
  // after the stop ends with no turn_completed, and the next turn's end
  // queues no continue.
  it("a turn that fails after the stop: the next turn's end queues no continue", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    const s = await memberTurn(h, info.id, "work");
    s.push({ kind: "usage_limit_stop", resetsAtMs: reset });
    // The stop took the fallback: the member's entry started.
    await waitUntil(
      () => h.office.store.entry(aliceId(), "claude")?.until === reset,
      "fallback entry",
    );
    s.failStream(new Error("stream died"));
    await waitUntil(() => stateOf(h, info.id) !== "thinking", "turn ended");
    await settle();
    expect(continuesTo(h, info.id)).toBe(0);

    const next = await memberTurn(h, info.id, "next");
    expect(accountOf(next)).toBe(officeDir("claude"));
    next.completeTurn({ text: "done" });
    await waitUntil(
      () =>
        stateOf(h, info.id) === "waiting_for_response" ||
        continuesTo(h, info.id) > 0,
      "next turn ended",
    );
    await settle();
    expect(continuesTo(h, info.id)).toBe(0);
    expect(stateOf(h, info.id)).toBe("waiting_for_response");
  });
});

// What happens today, with nothing to fall back to: the turn waits for the
// reset.
describe("a stop with no fallback", () => {
  const cases: [string, (h: Harness) => void][] = [
    ["the switch is off", (h) => h.office.store.setEnabled(false)],
    [
      "the office has no sign-in",
      (h) => {
        h.office.accounts.claude = null;
      },
    ],
    [
      "the member has no own sign-in",
      () => {
        personal.claude = false;
        setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: officeDir("claude") });
      },
    ],
    [
      "a member variable points the agents at another folder",
      () => {
        writeManagedUserEnv(aliceId(), {
          CLAUDE_CONFIG_DIR: join(STATE_ROOT, "alice-own-folder"),
        });
      },
    ],
  ];
  for (const [why, given] of cases) {
    it(`${why}: the agent waits for the reset on the same sign-in`, async () => {
      const h = makeHarness();
      given(h);
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const s = await memberTurn(h, info.id, "work");
      const account = accountOf(s);
      stopTurn(s, "claude", { resetsAtMs: reset });
      await waitUntil(
        () =>
          persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
        "resume armed",
      );
      await settle();
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
      expect(lines(h, info.id, STOPPED)).toHaveLength(1);
      // The next turn stays in the same session.
      void h.mgr.sendMessage(info.id, "again", "Alice");
      await waitUntil(
        () => texts(s).some((t) => t.endsWith("again")),
        "next turn in the same session",
      );
      expect(sessionsOf(h, info.id).map((x) => accountOf(x))).toEqual([
        account,
      ]);
    });
  }
});

// Each turn start checks the account: every agent of the member on that
// provider moves at its next turn, whichever way the turn starts.
describe("the member's other agents", () => {
  async function onOwnSignIn(h: Harness) {
    const b = await spawn(h, "claude", { name: "B" });
    const s = await memberTurn(h, b.id, "first");
    await endTurn(h, b.id, s);
    return { b, s };
  }

  async function stopA(h: Harness, family?: FallbackFamily) {
    const a = await spawn(h, "claude", { name: "A" });
    const s = await memberTurn(h, a.id, "work");
    stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR, family });
    await waitUntil(() => continuesTo(h, a.id) === 1, "A continues");
    return a;
  }

  const starts: [string, (h: Harness, id: string) => string][] = [
    [
      "a member's message",
      (h, id) => {
        void h.mgr.sendMessage(id, "from Alice", "Alice");
        return "from Alice";
      },
    ],
    [
      "a queued message from another agent",
      (h, id) => {
        expect(
          h.mgr.enqueueMessage(id, { sender: OTHER, text: "from Other" }).ok,
        ).toBe(true);
        return "from Other";
      },
    ],
    [
      "a skill",
      (h, id) => {
        const dir = join(STATE_ROOT, "skills", "fallbackskill");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), "Skill body for the fallback.");
        void h.mgr.sendMessage(id, "/fallbackskill", "Alice");
        return "Skill body for the fallback.";
      },
    ],
  ];
  for (const [how, start] of starts) {
    it(`moves at its next turn: ${how}`, async () => {
      const h = makeHarness();
      const { b, s } = await onOwnSignIn(h);
      await stopA(h);
      expect(accountOf(s)).toBe(memberDir("claude"));

      const text = start(h, b.id);
      await waitUntil(
        () => !!sessionWith(h, b.id, (t) => t.includes(text)),
        "B's turn sent",
      );
      const moved = sessionWith(h, b.id, (t) => t.includes(text))!;
      // The turn went to the moved conversation, never to the old session.
      expect(texts(s).some((t) => t.includes(text))).toBe(false);
      expect(s.closed).toBe(true);
      expect(moved.sessionId).toBe(s.sessionId);
      expect(accountOf(moved)).toBe(officeDir("claude"));
      expect(
        conversationAt("claude", officeDir("claude"), s.sessionId),
      ).not.toBe(null);
      expect(lines(h, b.id, TO_OFFICE)).toHaveLength(1);
      // And it ends there.
      await endTurn(h, b.id, moved);
    });
  }

  // Background work (task 28093a03): the move closes the process, so the
  // agent is told which work it ended.
  const TASKS: ReportedBackgroundTask[] = [
    { id: "b1", kind: "command", label: "npm run build" },
    { id: "a1", kind: "agent", label: "Review the diff" },
  ];
  async function setBackground(h: Harness, id: string, s: FakeSession) {
    s.push({ kind: "background_tasks", tasks: TASKS });
    await waitUntil(
      () => (h.mgr.getAgent(id)?.backgroundTasks?.length ?? 0) === TASKS.length,
      "background list set",
    );
  }
  const namesEnded = (text: string) =>
    TASKS.every((task) => text.includes(task.label));
  const ENV_LINE = english.t("systemEntries.wake.env");

  it("a move that ends background work names it to the agent", async () => {
    const h = makeHarness();
    const { b, s } = await onOwnSignIn(h);
    await setBackground(h, b.id, s);
    await stopA(h);

    void h.mgr.sendMessage(b.id, "from Alice", "Alice");
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.includes("from Alice")),
      "B's turn sent",
    );
    const moved = sessionWith(h, b.id, (t) => t.includes("from Alice"))!;
    expect(s.closed).toBe(true);
    expect(accountOf(moved)).toBe(officeDir("claude"));
    expect(
      namesEnded(texts(moved).find((t) => t.includes("from Alice"))!),
    ).toBe(true);
    await endTurn(h, b.id, moved);
  });

  it("a move of an agent an environment change marked: the agent is told both, and the next turn stays on the moved process", async () => {
    const h = makeHarness();
    const { b, s } = await onOwnSignIn(h);
    await setBackground(h, b.id, s);
    // Background work holds the mark: no release yet.
    h.mgr.envChanged([{ kind: "user", userId: aliceId() }]);
    await settle();
    expect(s.closed).toBe(false);
    await stopA(h);

    // A queued message: the flush moves the account before it looks at the
    // mark.
    expect(
      h.mgr.enqueueMessage(b.id, { sender: OTHER, text: "from Other" }).ok,
    ).toBe(true);
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.includes("from Other")),
      "B's turn sent",
    );
    const moved = sessionWith(h, b.id, (t) => t.includes("from Other"))!;
    expect(s.closed).toBe(true);
    expect(accountOf(moved)).toBe(officeDir("claude"));
    const first = texts(moved).find((t) => t.includes("from Other"))!;
    expect(first).toContain(ENV_LINE);
    expect(namesEnded(first)).toBe(true);
    await endTurn(h, b.id, moved);

    // The moved process started with the current environment.
    const count = sessionsOf(h, b.id).length;
    expect(
      h.mgr.enqueueMessage(b.id, { sender: OTHER, text: "second from Other" })
        .ok,
    ).toBe(true);
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.includes("second from Other")),
      "second turn sent",
    );
    expect(
      sessionWith(h, b.id, (t) => t.includes("second from Other")) === moved,
    ).toBe(true);
    expect(sessionsOf(h, b.id)).toHaveLength(count);
    expect(moved.closed).toBe(false);
    await endTurn(h, b.id, moved);
  });

  it("a stop of one model family's weekly limit moves only that family's agents", async () => {
    const h = makeHarness();
    const sonnet = await spawn(h, "claude", {
      name: "Sonnet",
      modelFamily: "sonnet",
    });
    const s = await memberTurn(h, sonnet.id, "first");
    await endTurn(h, sonnet.id, s);
    const opus = await stopA(h, "opus");
    // The agent that stopped is on Opus, and moved.
    expect(h.office.store.entry(aliceId(), "claude", "opus")?.family).toBe(
      "opus",
    );
    expect(accountOf(sessionWith(h, opus.id, isContinue))).toBe(
      officeDir("claude"),
    );

    void h.mgr.sendMessage(sonnet.id, "still mine", "Alice");
    await waitUntil(
      () => texts(s).some((t) => t.endsWith("still mine")),
      "Sonnet's turn in its own session",
    );
    expect(sessionsOf(h, sonnet.id)).toHaveLength(1);
    expect(lines(h, sonnet.id, TO_OFFICE)).toEqual([]);
  });

  it("a new conversation and a new agent start on the office sign-in", async () => {
    const h = makeHarness();
    const { b } = await onOwnSignIn(h);
    await stopA(h);

    await h.mgr.newConversation(b.id);
    void h.mgr.sendMessage(b.id, "fresh", "Alice");
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.endsWith("fresh")),
      "fresh turn sent",
    );
    const fresh = sessionWith(h, b.id, (t) => t.endsWith("fresh"))!;
    expect(fresh.isResume).toBe(false);
    expect(accountOf(fresh)).toBe(officeDir("claude"));
    expect(lines(h, b.id, TO_OFFICE)).toHaveLength(1);

    const c = await spawn(h, "claude", { name: "C" });
    void h.mgr.sendMessage(c.id, "hello", "Alice");
    await waitUntil(
      () => !!sessionWith(h, c.id, (t) => t.endsWith("hello")),
      "C's first turn sent",
    );
    expect(sessionsOf(h, c.id).map((x) => accountOf(x))).toEqual([
      officeDir("claude"),
    ]);
    expect(lines(h, c.id, TO_OFFICE)).toHaveLength(1);
  });
});

describe("back to the member's own sign-in", () => {
  const ways: [string, (h: Harness, reset: number) => Promise<void> | void][] =
    [
      [
        "her limit resets",
        (h, reset) => h.office.clock.advance(reset - h.office.clock.now()),
      ],
      ["the switch goes off", (h) => h.office.store.setEnabled(false)],
      [
        "the office sign-in is gone",
        (h) => {
          h.office.accounts.claude = null;
        },
      ],
      [
        "her own account changes",
        (h) => h.office.store.accountChanged(aliceId(), "claude"),
      ],
    ];
  for (const [why, given] of ways) {
    it(`at the next turn after ${why}, with one line`, async () => {
      const h = makeHarness();
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const { before, after } = await toOffice(h, info.id, "claude", reset);
      await endTurn(h, info.id, after);
      const sid = before.sessionId;

      await given(h, reset);
      void h.mgr.sendMessage(info.id, "later", "Alice");
      await waitUntil(
        () => !!sessionWith(h, info.id, (t) => t.endsWith("later")),
        "later turn sent",
      );
      const back = sessionWith(h, info.id, (t) => t.endsWith("later"))!;
      expect(after.closed).toBe(true);
      expect(back.sessionId).toBe(sid);
      expect(accountOf(back)).toBe(memberDir("claude"));
      expect(conversationAt("claude", memberDir("claude"), sid)).toBe(
        `conversation ${sid}\n`,
      );
      expect(conversationAt("claude", officeDir("claude"), sid)).toBeNull();
      expect(getSessionClaudeConfigDir(info.id, sid)).toBe(memberDir("claude"));
      expect(lines(h, info.id, BACK).map((e) => e.kind)).toEqual(["system"]);
      expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
      expect(persisted(info.id)?.officeFallback).toBeUndefined();
    });
  }
});

describe("back to the member's own sign-in, from a released Codex agent", () => {
  it("finds the thread in the office home and moves it back at the next turn", async () => {
    const h = makeHarness();
    const info = await spawn(h, "codex");
    const reset = h.office.clock.now() + HOUR;
    const { before, after } = await toOffice(h, info.id, "codex", reset);
    await endTurn(h, info.id, after);
    const sid = before.sessionId;
    expect(accountOf(after, "codex")).toBe(officeDir("codex"));
    expect(conversationAt("codex", officeDir("codex"), sid)).not.toBeNull();
    // No live session tells where the thread is.
    expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    await h.office.clock.advance(reset - h.office.clock.now());

    void h.mgr.sendMessage(info.id, "later", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("later")),
      "later turn sent",
    );
    const back = sessionWith(h, info.id, (t) => t.endsWith("later"))!;
    expect(back.sessionId).toBe(sid);
    expect(accountOf(back, "codex")).toBe(memberDir("codex"));
    expect(conversationAt("codex", memberDir("codex"), sid)).toBe(
      `conversation ${sid}\n`,
    );
    expect(conversationAt("codex", officeDir("codex"), sid)).toBeNull();
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });
});

// A conversation born in the office account folder before Alice had her own
// sign-in (task e4de1be4). The office env points at the office folders, so a
// turn of hers with no own sign-in runs there and its conversation stays
// there. Once she signs in, its next turn moves it to her own sign-in, as the
// fallback's way back does, with one line.
describe("a conversation kept in the office folder from before her own sign-in", () => {
  // Credentials in the run's env would decide the sign-in for every case.
  const NO_CREDENTIAL = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CODEX_API_KEY: "",
    OPENAI_API_KEY: "",
  };
  beforeEach(() =>
    setTestManagedOfficeEnv({
      ...NO_CREDENTIAL,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
      CODEX_HOME: officeDir("codex"),
    }),
  );

  // Her agent's first turn, on the office folder while she has no own
  // sign-in; then she signs in. `live`: the agent keeps its idle session.
  async function strandedOnOffice(
    h: Harness,
    engine: Engine,
    live: boolean,
  ): Promise<{ id: string; sid: string; first: FakeSession }> {
    personal[engine] = false;
    const info = await spawn(h, engine, { name: "Old" });
    const first = await memberTurn(h, info.id, "before", engine);
    expect(accountOf(first, engine)).toBe(officeDir(engine));
    await endTurn(h, info.id, first);
    if (!live) expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    personal[engine] = true;
    h.mgr.providerAccountChanged(engine, memberDir(engine));
    const sid = first.sessionId;
    expect(conversationAt(engine, officeDir(engine), sid)).not.toBeNull();
    if (engine === "claude")
      expect(getSessionClaudeConfigDir(info.id, sid)).toBe(officeDir("claude"));
    return { id: info.id, sid, first };
  }

  // A member turn, sent; the session that got it.
  async function turn(
    h: Harness,
    id: string,
    text: string,
  ): Promise<{ session: FakeSession; sent: string }> {
    void h.mgr.sendMessage(id, text, "Alice");
    await waitUntil(
      () => !!sessionWith(h, id, (t) => t.endsWith(text)),
      `"${text}" sent`,
    );
    const session = sessionWith(h, id, (t) => t.endsWith(text))!;
    return { session, sent: texts(session).find((t) => t.endsWith(text))! };
  }
  const signIn = async (h: Harness, id: string) =>
    (await h.mgr.getAgentSubscriptionUsage(id)).signIn;

  const cases: { engine: Engine; live: boolean; switchOn: boolean }[] = [
    { engine: "claude", live: false, switchOn: true },
    { engine: "claude", live: false, switchOn: false },
    { engine: "claude", live: true, switchOn: true },
    { engine: "codex", live: false, switchOn: true },
    { engine: "codex", live: false, switchOn: false },
    { engine: "codex", live: true, switchOn: true },
  ];
  for (const { engine, live, switchOn } of cases) {
    it(`${engine}, ${live ? "with its idle session" : "with no session"}, fallback switch ${switchOn ? "on" : "off"}: the next turn resumes it on her own sign-in, with one line and one notice`, async () => {
      const h = makeHarness();
      if (!switchOn) h.office.store.setEnabled(false);
      const { id, sid, first } = await strandedOnOffice(h, engine, live);
      // With no session, the sign-in names the account the next turn
      // starts on.
      if (!live) expect(await signIn(h, id)).toBe("individual");

      const next = await turn(h, id, "after");
      expect(first.closed).toBe(true);
      expect(next.session.sessionId).toBe(sid);
      expect(next.session.isResume).toBe(true);
      expect(accountOf(next.session, engine)).toBe(memberDir(engine));
      expect(conversationAt(engine, memberDir(engine), sid)).toBe(
        `conversation ${sid}\n`,
      );
      expect(conversationAt(engine, officeDir(engine), sid)).toBeNull();
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(id, sid)).toBe(memberDir("claude"));
      expect(lines(h, id, TO_OWN).map((e) => e.kind)).toEqual(["system"]);
      expect(lines(h, id, BACK)).toEqual([]);
      expect(lines(h, id, TO_OFFICE)).toEqual([]);
      expect(blocksIn(next.sent)).toEqual([SIGN_IN_NOTICE_TEXT.individual]);
      expect(persisted(id)?.officeFallback).toBeFalsy();
      await endTurn(h, id, next.session);

      // Moved once: the turn after has no line and no notice.
      const again = await turn(h, id, "again");
      expect(accountOf(again.session, engine)).toBe(memberDir(engine));
      expect(blocksIn(again.sent)).toEqual([]);
      expect(lines(h, id, TO_OWN)).toHaveLength(1);
    });
  }

  // Task b353f52a: she stays on the office sign-in, so nothing says that the
  // agent is back on her own.
  for (const engine of ["claude", "codex"] as const)
    it(`${engine}: a sign-out during her fallback leaves the agent on the office sign-in, with no line and no notice`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const { before, after } = await toOffice(
        h,
        info.id,
        engine,
        h.office.clock.now() + HOUR,
      );
      await endTurn(h, info.id, after);
      expect(accountOf(after, engine)).toBe(officeDir(engine));

      personal[engine] = false;
      h.office.store.accountChanged(aliceId(), engine);
      h.mgr.providerAccountChanged(engine, memberDir(engine));
      for (const text of ["first", "second"]) {
        const next = await turn(h, info.id, text);
        expect(next.session.sessionId).toBe(before.sessionId);
        expect(accountOf(next.session, engine)).toBe(officeDir(engine));
        expect(blocksIn(next.sent)).toEqual([]);
        await endTurn(h, info.id, next.session);
      }
      expect(lines(h, info.id, BACK)).toEqual([]);
      expect(lines(h, info.id, TO_OWN)).toEqual([]);
      expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
      expect(persisted(info.id)?.officeFallback).toBeFalsy();
      expect(await signIn(h, info.id)).toBe("office");
    });

  it("while her fallback lasts, the conversation stays on the office folder", async () => {
    const h = makeHarness();
    const { id, sid } = await strandedOnOffice(h, "claude", false);
    h.office.store.start(aliceId(), "claude", {
      until: h.office.clock.now() + HOUR,
    });
    expect(h.office.store.entry(aliceId(), "claude")).not.toBeNull();

    const next = await turn(h, id, "after");
    expect(accountOf(next.session)).toBe(officeDir("claude"));
    expect(getSessionClaudeConfigDir(id, sid)).toBe(officeDir("claude"));
    expect(conversationAt("claude", officeDir("claude"), sid)).not.toBeNull();
    expect(lines(h, id, TO_OWN)).toEqual([]);
  });

  it("a conversation in a folder that is neither hers nor the office's stays there", async () => {
    const third = join(STATE_ROOT, "third-claude");
    setTestManagedOfficeEnv({ ...NO_CREDENTIAL, CLAUDE_CONFIG_DIR: third });
    const h = makeHarness();
    personal.claude = false;
    const info = await spawn(h, "claude");
    const first = await memberTurn(h, info.id, "before");
    expect(accountOf(first)).toBe(third);
    await endTurn(h, info.id, first);
    expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    personal.claude = true;
    h.mgr.providerAccountChanged("claude", memberDir("claude"));

    const next = await turn(h, info.id, "after");
    expect(next.session.sessionId).toBe(first.sessionId);
    expect(accountOf(next.session)).toBe(third);
    expect(getSessionClaudeConfigDir(info.id, first.sessionId)).toBe(third);
    expect(conversationAt("claude", third, first.sessionId)).not.toBeNull();
    expect(lines(h, info.id, TO_OWN)).toEqual([]);
  });

  it("a move that fails leaves it on the office folder and is not tried again until the server restarts", async () => {
    const h = makeHarness();
    const { id, sid, first } = await strandedOnOffice(h, "claude", true);
    // A file where her projects folder goes: the copy cannot write there.
    const projects = dirname(
      claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: memberDir("claude") }),
    );
    mkdirSync(dirname(projects), { recursive: true });
    writeFileSync(projects, "");

    const next = await turn(h, id, "after");
    // The check closed the idle session for the move.
    expect(first.closed).toBe(true);
    expect(next.session.sessionId).toBe(sid);
    expect(accountOf(next.session)).toBe(officeDir("claude"));
    expect(getSessionClaudeConfigDir(id, sid)).toBe(officeDir("claude"));
    expect(conversationAt("claude", officeDir("claude"), sid)).not.toBeNull();
    expect(lines(h, id, TO_OWN)).toEqual([]);
    expect(blocksIn(next.sent)).toEqual([]);
    await endTurn(h, id, next.session);

    // Not tried again: the idle session is not closed for another try.
    const sessions = sessionsOf(h, id).length;
    const again = await turn(h, id, "again");
    expect(sessionsOf(h, id).length).toBe(sessions);
    expect(next.session.closed).toBe(false);
    expect(accountOf(again.session)).toBe(officeDir("claude"));
    await endTurn(h, id, again.session);
    // With no session, the sign-in still names the office's.
    expect(await h.mgr.demoteToLazy(id)).toBe(true);
    expect(await signIn(h, id)).toBe("office");
    expect(lines(h, id, TO_OWN)).toEqual([]);

    // The next server tries again, and the move goes through.
    rmSync(projects);
    const h2 = makeHarness(h.office, loadAgents());
    await h2.mgr.restoreAgents();
    const later = await turn(h2, id, "later");
    expect(later.session.sessionId).toBe(sid);
    expect(accountOf(later.session)).toBe(memberDir("claude"));
    expect(getSessionClaudeConfigDir(id, sid)).toBe(memberDir("claude"));
    expect(lines(h2, id, TO_OWN)).toHaveLength(1);
  });
});

// The office sign-in as the office has it: its variables name the folder,
// and the folder holds the sign-in. An office variable sets the office key.
describe("the office's own sign-in", () => {
  // The process env of the run can carry a Claude credential, which would
  // count as a sign-in of every folder.
  const noClaudeCredential = {
    ANTHROPIC_API_KEY: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    ANTHROPIC_AUTH_TOKEN: "",
  };

  for (const signedIn of [true, false]) {
    it(`claude, ${signedIn ? "signed in: the stop moves the agent there" : "signed out: the agent waits for the reset"}`, async () => {
      setTestManagedOfficeEnv({
        ...noClaudeCredential,
        CLAUDE_CONFIG_DIR: officeDir("claude"),
      });
      mkdirSync(officeDir("claude"), { recursive: true });
      if (signedIn)
        writeFileSync(
          join(officeDir("claude"), ".credentials.json"),
          CLAUDE_SIGNED_IN,
        );
      const h = makeHarness(makeOffice(), [], { realOffice: true });
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const s = await memberTurn(h, info.id, "work");
      expect(accountOf(s)).toBe(memberDir("claude"));
      stopTurn(s, "claude", { resetsAtMs: reset });
      if (signedIn) {
        await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
        expect(accountOf(sessionWith(h, info.id, isContinue))).toBe(
          officeDir("claude"),
        );
      } else {
        await waitUntil(
          () =>
            persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
          "resume armed",
        );
        await settle();
        expect(continuesTo(h, info.id)).toBe(0);
        expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
      }
    });
  }

  // Task 2abdc171 part 2: an office Claude API key (Model providers) has no
  // plan windows, so the member usage cap has nothing to meter. A member's
  // stop never moves to it: it waits for her reset, as with no office
  // sign-in. The case above (signed in, no key) is the enabling control.
  // MUTANT: officeOwnFallbackAccount ignores the office key.
  it("claude, signed in with an office API key: the stop does not move to the office, it waits for the reset", async () => {
    setTestManagedOfficeEnv({
      ...noClaudeCredential,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
    });
    mkdirSync(officeDir("claude"), { recursive: true });
    writeFileSync(
      join(officeDir("claude"), ".credentials.json"),
      CLAUDE_SIGNED_IN,
    );
    saveProviderApiKey(
      "claude",
      { office: true },
      "sk-ant-api03-office-provider",
    );
    try {
      const h = makeHarness(makeOffice(), [], { realOffice: true });
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const s = await memberTurn(h, info.id, "work");
      expect(accountOf(s)).toBe(memberDir("claude"));
      stopTurn(s, "claude", { resetsAtMs: reset });
      await waitUntil(
        () =>
          persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
        "resume armed",
      );
      await settle();
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
    } finally {
      removeProviderApiKey("claude", { office: true });
    }
  });

  it("opencode: an office variable is the office key", async () => {
    setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY });
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = makeHarness(makeOffice(), [], {
      realOffice: true,
      capabilities: getBackend("opencode").capabilities,
    });
    const info = await spawn(h, "opencode");
    void h.mgr.sendMessage(info.id, "work", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("work")),
      "turn sent",
    );
    const s = sessionWith(h, info.id, (t) => t.endsWith("work"))!;
    expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);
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
  });
});

describe("a move that fails", () => {
  it("leaves the conversation on the member's sign-in, and the agent waits for the reset", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    // The conversation is not on disk, so it cannot be copied.
    const s = await memberTurn(h, info.id, "work", "claude", false);
    stopTurn(s, "claude", { resetsAtMs: reset });
    await waitUntil(
      () => persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
      "today's resume armed",
    );
    await settle();
    // The stop was the member's, with the switch on: the entry stays, so a
    // later turn tries the move again.
    expect(h.office.store.entry(aliceId(), "claude")?.until).toBe(reset);
    expect(continuesTo(h, info.id)).toBe(0);
    expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
    expect(lines(h, info.id, STOPPED)).toHaveLength(1);
    // No error line: the console has the reason.
    expect(h.logs.filter((e) => e.kind === "error")).toEqual([]);
    expect(
      sessionsOf(h, info.id).every((x) => accountOf(x) === memberDir("claude")),
    ).toBe(true);
    expect(persisted(info.id)?.officeFallback).toBeUndefined();
  });
});

describe("a stop on the office sign-in", () => {
  for (const [label, officeOffset] of [
    ["the office resets first", HOUR],
    ["the member resets first", 9 * HOUR],
  ] as const) {
    it(`waits for the earlier reset: ${label}`, async () => {
      const h = makeHarness();
      const info = await spawn(h);
      const reset = h.office.clock.now() + 5 * HOUR;
      const { after } = await toOffice(h, info.id, "claude", reset);
      const officeReset = h.office.clock.now() + officeOffset;
      stopTurn(after, "claude", { resetsAtMs: officeReset });
      const due = Math.min(reset, officeReset) + LIMIT_RESUME_DELAY_MS;
      await waitUntil(
        () => persisted(info.id)?.limitResumeAt === due,
        "resume armed",
      );
      await settle();
      // The member's entry is unchanged, and no second continue.
      expect(h.office.store.entry(aliceId(), "claude")?.until).toBe(reset);
      expect(continuesTo(h, info.id)).toBe(1);
    });
  }

  it("the resume after the member's reset runs on her own sign-in again", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    const { before, after } = await toOffice(h, info.id, "claude", reset);
    stopTurn(after, "claude", { resetsAtMs: h.office.clock.now() + 9 * HOUR });
    await waitUntil(
      () => persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
      "resume armed",
    );
    await h.office.clock.advance(
      reset + LIMIT_RESUME_DELAY_MS - h.office.clock.now(),
    );
    await waitUntil(
      () => sentTo(h, info.id).some((t) => t.includes(LIMIT_RESUME_TEXT)),
      "resume sent",
    );
    const resumed = sessionWith(h, info.id, (t) =>
      t.includes(LIMIT_RESUME_TEXT),
    )!;
    expect(resumed.sessionId).toBe(before.sessionId);
    expect(accountOf(resumed)).toBe(memberDir("claude"));
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });
});

describe("across a server restart", () => {
  // The next boot on the same state root, from agents.json and the persisted
  // queues as the office boots. The fallback state and the clock carry over
  // (the store's own persistence is in server/provider-fallback.test.ts).
  async function restart(office: Office): Promise<Harness> {
    const h = makeHarness(office, loadAgents());
    await h.mgr.restoreAgents();
    return h;
  }

  it("a continue queued before the restart moves the conversation after it, and the way back still has its line", async () => {
    const h1 = makeHarness();
    const info = await spawn(h1);
    const reset = h1.office.clock.now() + HOUR;
    const s = await memberTurn(h1, info.id, "work");
    // The restart comes before the continue's flush.
    h1.mgr._testHoldQueue(info.id);
    stopTurn(s, "claude", { resetsAtMs: reset });
    await waitUntil(
      () => stateOf(h1, info.id) === "waiting_for_response",
      "at rest",
    );
    const queued = loadMessageQueuesRaw()[info.id] as
      { queue: { text: string; fallbackContinue?: boolean }[] } | undefined;
    expect(
      (queued?.queue ?? []).map((m) => [m.text, m.fallbackContinue]),
    ).toEqual([[FALLBACK_CONTINUE_TEXT, true]]);

    const h2 = await restart(h1.office);
    await waitUntil(() => continuesTo(h2, info.id) === 1, "continue sent");
    const after = sessionWith(h2, info.id, isContinue)!;
    expect(accountOf(after)).toBe(officeDir("claude"));
    expect(lines(h2, info.id, TO_OFFICE)).toHaveLength(1);
    expect(
      h2.logs.some(
        (e) =>
          e.kind === "user_message" &&
          e.content.includes(FALLBACK_CONTINUE_TEXT),
      ),
    ).toBe(false);
    await endTurn(h2, info.id, after);

    // Still on the office sign-in after the next restart: the way back
    // writes its line.
    const h3 = await restart(h1.office);
    await h1.office.clock.advance(reset - h1.office.clock.now());
    void h3.mgr.sendMessage(info.id, "later", "Alice");
    await waitUntil(
      () => !!sessionWith(h3, info.id, (t) => t.endsWith("later")),
      "later turn sent",
    );
    expect(
      accountOf(sessionWith(h3, info.id, (t) => t.endsWith("later"))),
    ).toBe(memberDir("claude"));
    expect(lines(h3, info.id, BACK)).toHaveLength(1);
  });
});
