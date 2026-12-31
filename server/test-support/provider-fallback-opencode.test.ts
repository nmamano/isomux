// Fallback to the office's OpenCode key, after a plan limit or the free usage
// limit. Seam as in provider-fallback.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { STATE_ROOT } from "../config.ts";
import { english } from "../i18n.ts";
import { writeManagedUserEnv } from "../user-env.ts";
import { OPENCODE_FALLBACK_RETRY_MS } from "../provider-fallback.ts";
import { OpenCodeFreeLimitError } from "../backends/opencode/errors.ts";
import { getBackend } from "../backends/index.ts";
import { setTestManagedOfficeEnv } from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { type FakeBackendConfig, type FakeSession } from "./fake-backend.ts";
import { settle } from "./settle.ts";
import {
  BACK,
  type Harness,
  MEMBER_KEY,
  OFFICE_KEY,
  STOPPED,
  TO_OFFICE,
  accountOf,
  aliceId,
  atOf,
  cleanUpMember,
  continuesTo,
  endTurn,
  isContinue,
  lines,
  makeHarness,
  makeOffice,
  memberTurn,
  persisted,
  sentTo,
  sessionWith,
  setUpMember,
  spawn,
  stateOf,
  waitUntil,
} from "./provider-fallback-fixture.ts";

beforeEach(setUpMember);
afterEach(cleanUpMember);

// Later files in the same bun process: no Alice of ours and none of her
// files (a member with office files makes go-on plan a move).
afterAll(() => resetStateRoot(STATE_ROOT));

// OpenCode signs in with OPENCODE_API_KEY; all of a member's OpenCode agents
// share one server, which starts with one key.
describe("OpenCode", () => {
  async function refusedTurn(h: Harness, id: string): Promise<FakeSession> {
    void h.mgr.sendMessage(id, "work", "Alice");
    await waitUntil(
      () =>
        stateOf(h, id) === "thinking" &&
        sentTo(h, id).some((t) => t.endsWith("work")),
      "turn running",
    );
    const s = sessionWith(h, id, (t) => t.endsWith("work"))!;
    // OpenCode Zen or Go refused the request: no reset time.
    s.push({ kind: "usage_limit_stop" });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: "Quota exceeded for this plan.",
    });
    return s;
  }
  const refusalLines = (h: Harness) =>
    h.logs.filter(
      (e) => e.kind === "error" && e.content.includes("Quota exceeded"),
    );

  // The real OpenCode capabilities: since task 7357b4b9 OpenCode resumes
  // after a usage limit that names its reset. A refusal here names none, so
  // the office key's hour is a guess, and no resume waits for it.
  const openCodeHarness = () =>
    makeHarness(makeOffice(), [], {
      capabilities: getBackend("opencode").capabilities,
    });

  it("a refusal of the member's key moves her OpenCode agents to the office key, and tries her key again after an hour", async () => {
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = openCodeHarness();
    const other = await spawn(h, "opencode", { name: "Other" });
    const first = await memberTurn(h, other.id, "first", "claude", false);
    await endTurn(h, other.id, first);
    const info = await spawn(h, "opencode");
    const stoppedAt = h.office.clock.now();
    const s = await refusedTurn(h, info.id);
    expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);

    await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
    const after = sessionWith(h, info.id, isContinue)!;
    expect(accountOf(after, "opencode")).toBe(OFFICE_KEY);
    // A new environment revision: the member's server starts again with the
    // office key.
    expect(after.opts.environmentRevision).not.toBe(s.opts.environmentRevision);
    expect(h.office.store.entry(aliceId(), "opencode")?.until).toBe(
      stoppedAt + OPENCODE_FALLBACK_RETRY_MS,
    );
    const switched = lines(h, info.id, TO_OFFICE);
    expect(switched.map((e) => atOf(e))).toEqual([
      stoppedAt + OPENCODE_FALLBACK_RETRY_MS,
    ]);
    expect(lines(h, info.id, STOPPED)).toEqual([]);
    expect(persisted(info.id)?.limitResumeAt).toBeUndefined();

    // Her other OpenCode agent uses the office key from its next turn.
    void h.mgr.sendMessage(other.id, "next", "Alice");
    await waitUntil(
      () => !!sessionWith(h, other.id, (t) => t.endsWith("next")),
      "other agent's turn sent",
    );
    expect(
      accountOf(
        sessionWith(h, other.id, (t) => t.endsWith("next")),
        "opencode",
      ),
    ).toBe(OFFICE_KEY);

    // A refusal of the office key is no new stop of hers: it stays the
    // turn's error, and the agent moves back at its first turn after the
    // hour.
    await waitUntil(() => stateOf(h, info.id) === "thinking", "continue runs");
    const refusalsBefore = refusalLines(h).length;
    after.push({ kind: "usage_limit_stop" });
    after.push({
      kind: "turn_completed",
      status: "failed",
      error: "Quota exceeded for this plan.",
    });
    await waitUntil(
      () => refusalLines(h).length === refusalsBefore + 1,
      "refusal shown",
    );
    await settle();
    expect(h.office.store.entry(aliceId(), "opencode")?.until).toBe(
      stoppedAt + OPENCODE_FALLBACK_RETRY_MS,
    );
    expect(continuesTo(h, info.id)).toBe(1);
    expect(persisted(info.id)?.limitResumeAt).toBeUndefined();

    await h.office.clock.advance(OPENCODE_FALLBACK_RETRY_MS);
    void h.mgr.sendMessage(info.id, "after the hour", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("after the hour")),
      "turn after the hour sent",
    );
    expect(
      accountOf(
        sessionWith(h, info.id, (t) => t.endsWith("after the hour")),
        "opencode",
      ),
    ).toBe(MEMBER_KEY);
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });

  const unchanged: [string, (h: Harness) => void][] = [
    ["the switch is off", (h) => h.office.store.setEnabled(false)],
    [
      "her key is the office key",
      () => writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: OFFICE_KEY }),
    ],
    [
      "she has no key of her own",
      () => setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY }),
    ],
  ];
  for (const [why, given] of unchanged) {
    it(`${why}: a refusal stays the turn's error, as today`, async () => {
      if (why !== "she has no key of her own")
        writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
      const h = openCodeHarness();
      given(h);
      const info = await spawn(h, "opencode");
      await refusedTurn(h, info.id);
      await waitUntil(() => refusalLines(h).length === 1, "refusal shown");
      await settle();
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
      expect(lines(h, info.id, STOPPED)).toEqual([]);
      expect(persisted(info.id)?.limitResumeAt).toBeUndefined();
      expect(stateOf(h, info.id)).toBe("error");
    });
  }
});

// Task a5c551e4: OpenCode's free usage limit (provider.free-limit) on a
// server without OPENCODE_API_KEY. The office's notice stands in for
// OpenCode's error, and the agent is not left in error. The transport says
// whether the server has a key (usage_limit_stop freeLimit.keyless); the
// Free Welcome Agent's case, with its sign-in cards, is in receptionist.test.ts.
describe("OpenCode free usage limit", () => {
  const FREE = "opencode/free-model";
  const REFUSAL =
    'The provider `opencode` refused the request: "Free usage limit reached."';
  const openCodeHarness = (oneShot?: FakeBackendConfig["oneShot"]) =>
    makeHarness(makeOffice(), [], {
      capabilities: getBackend("opencode").capabilities,
      ...(oneShot !== undefined ? { oneShot } : {}),
    });
  // The notice's message keys: protocol values, not copy.
  const NOTICE_WITH_FIX = "systemEntries.openCodeFreeLimit";
  const NOTICE_ABOVE_CARD = "systemEntries.openCodeFreeLimitCard";
  const notices = (h: Harness, id: string) =>
    h.logs.filter(
      (e) => e.agentId === id && e.metadata?.openCodeFreeLimit === true,
    );
  const errors = (h: Harness, id: string) =>
    h.logs.filter((e) => e.agentId === id && e.kind === "error");
  // The running turn ends as the transport ends a free usage limit refusal.
  function refuse(s: FakeSession, keyless: boolean): void {
    s.push({ kind: "usage_limit_stop", freeLimit: { keyless } });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: REFUSAL,
      providerRefusal: true,
    });
  }
  async function refusedTurn(
    h: Harness,
    id: string,
    keyless: boolean,
    text = "work",
  ): Promise<void> {
    const s = await memberTurn(h, id, text, "claude", false);
    refuse(s, keyless);
    await waitUntil(() => stateOf(h, id) !== "thinking", "turn ended");
  }

  it("writes the notice in place of the error, without sign-in cards, for an agent the office did not seed", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    await refusedTurn(h, info.id, true);
    await settle();
    expect(notices(h, info.id)).toHaveLength(1);
    expect(notices(h, info.id)[0].kind).toBe("system");
    expect(notices(h, info.id)[0].metadata?.providerLogins).toBeUndefined();
    // With no card under it, the notice keeps the text that gives the fix.
    expect(notices(h, info.id)[0].message).toEqual([{ key: NOTICE_WITH_FIX }]);
    expect(errors(h, info.id)).toEqual([]);
    expect(stateOf(h, info.id)).toBe("waiting_for_response");
  });

  // Task 1b57a9a2 (Nil at sign-off): on an office free model the sign-in
  // card gives the fix, so the notice says only that the limit is used up.
  it("writes the notice without the fix above the sign-in cards on an office free model", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    h.mgr.setOfficeFreeModel(info.id, FREE);
    await refusedTurn(h, info.id, true);
    await settle();
    expect(notices(h, info.id)).toHaveLength(1);
    const [notice] = notices(h, info.id);
    expect([...(notice.metadata?.providerLogins ?? [])].sort()).toEqual([
      "claude",
      "codex",
    ]);
    expect(notice.message).toEqual([{ key: NOTICE_ABOVE_CARD }]);
    // The English text is the short entry's, not the one with the fix.
    expect(notice.content).toBe(english.t(NOTICE_ABOVE_CARD));
    expect(notice.content).not.toBe(english.t(NOTICE_WITH_FIX));
  });

  it("keeps OpenCode's error, and no notice, on a server with a key", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    h.mgr.setOfficeFreeModel(info.id, FREE);
    await refusedTurn(h, info.id, false);
    await settle();
    expect(notices(h, info.id)).toEqual([]);
    expect(errors(h, info.id)).toHaveLength(1);
    expect(stateOf(h, info.id)).toBe("error");
  });

  // Note 1 of the task: the member's own key falls back to the office key
  // as today (task 2008c993), with no notice next to it.
  it("adds no notice when the member's key falls back to the office key", async () => {
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    const s = await memberTurn(h, info.id, "work", "claude", false);
    expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);
    refuse(s, false);
    await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
    await settle();
    expect(notices(h, info.id)).toEqual([]);
  });

  // A turn the member stops after the refusal ends with no turn_completed:
  // the next turn's own failure still gets its error line.
  it("shows the error of the next turn after a refused turn was stopped", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    const s = await memberTurn(h, info.id, "work", "claude", false);
    s.push({ kind: "usage_limit_stop", freeLimit: { keyless: true } });
    await settle();
    await h.mgr.abort(info.id);
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "stopped",
    );
    const next = await memberTurn(h, info.id, "next", "claude", false);
    next.push({ kind: "turn_completed", status: "failed", error: "Boom." });
    await waitUntil(() => stateOf(h, info.id) !== "thinking", "turn ended");
    await settle();
    expect(errors(h, info.id).map((e) => e.content)).toEqual(["Boom."]);
  });

  // Note 5 of the task: the topic's one-shot on the same free model only
  // spends the quota again, so an office-seeded agent skips it for
  // OPENCODE_FALLBACK_RETRY_MS after a refusal.
  describe("the topic", () => {
    // An empty label keeps the topic empty, so each message asks again.
    function topicHarness() {
      const asked = { count: 0 };
      const h = openCodeHarness((prompt) => {
        if (prompt.includes("topic label")) asked.count++;
        return "";
      });
      return { h, asked };
    }
    async function answeredTurn(h: Harness, id: string, text: string) {
      const s = await memberTurn(h, id, text, "claude", false);
      await endTurn(h, id, s);
    }

    it("waits OPENCODE_FALLBACK_RETRY_MS after a refusal on an office-seeded agent", async () => {
      const { h, asked } = topicHarness();
      const info = await spawn(h, "opencode", { modelFamily: FREE });
      h.mgr.setOfficeFreeModel(info.id, FREE);
      await refusedTurn(h, info.id, true);
      await settle();
      const before = asked.count;
      expect(before).toBeGreaterThan(0);
      await answeredTurn(h, info.id, "again");
      await settle();
      expect(asked.count).toBe(before);
      await h.office.clock.advance(OPENCODE_FALLBACK_RETRY_MS + 1);
      await answeredTurn(h, info.id, "later");
      await waitUntil(() => asked.count === before + 1, "topic asked again");
    });

    it("does not wait on an agent the office did not seed", async () => {
      const { h, asked } = topicHarness();
      const info = await spawn(h, "opencode", { modelFamily: FREE });
      await refusedTurn(h, info.id, true);
      await settle();
      const before = asked.count;
      await answeredTurn(h, info.id, "again");
      await waitUntil(() => asked.count === before + 1, "topic asked again");
    });
  });

  // Task a1e5ea01: the limit is per network, so one refusal on any agent is
  // the office's (server/opencode-free-limit.ts), read by the Model providers
  // tab. The record's own window rules are in server/opencode-free-limit.test.ts.
  describe("the office-wide record", () => {
    it("records a turn's refusal, with or without a key, at the manager's clock", async () => {
      for (const keyless of [true, false]) {
        const h = openCodeHarness();
        const info = await spawn(h, "opencode", { modelFamily: FREE });
        expect(h.mgr.openCodeFreeLimit.since()).toBeNull();
        await h.office.clock.advance(5 * 60 * 1000);
        const at = h.office.clock.now();
        await refusedTurn(h, info.id, keyless);
        expect({ keyless, since: h.mgr.openCodeFreeLimit.since() }).toEqual({
          keyless,
          since: at,
        });
      }
    });

    it("records a refusal of the topic's one-shot", async () => {
      const h = openCodeHarness((prompt) => {
        if (prompt.includes("topic label")) throw new OpenCodeFreeLimitError();
        return "";
      });
      const info = await spawn(h, "opencode", { modelFamily: FREE });
      expect(h.mgr.openCodeFreeLimit.since()).toBeNull();
      const s = await memberTurn(h, info.id, "work", "claude", false);
      await endTurn(h, info.id, s);
      await waitUntil(
        () => h.mgr.openCodeFreeLimit.since() !== null,
        "topic refusal recorded",
      );
      expect(h.mgr.openCodeFreeLimit.since()).toBe(h.office.clock.now());
    });
  });
});
