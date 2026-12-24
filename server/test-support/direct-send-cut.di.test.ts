// Task 694ad993: a member's message waits before the engine gets it (here: for
// the usage cap's reading). A cut in that wait - the process ends, a settings
// change, a new conversation, a move, Send now - puts the message back in the
// queue, and the next session gets it once. A member's Stop ends it.
//
// Seam: createAgentManager + FakeBackend, with a usage cap that is on and
// holds the admission of the message until the test answers it. A send cut
// inside the engine's send() is codex-clear-then-send.test.ts; a queued batch
// cut in its wait is queue.test.ts.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { OfficeState } from "../../shared/office-state.ts";
import { createAgentManager } from "../agent-manager.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { STATE_ROOT } from "../config.ts";
import {
  setMemberUsageCapForTests,
  type Admission,
  type MemberUsageCap,
} from "../member-usage-cap.ts";
import { loadLog } from "../persistence.ts";
import { FakeBackend } from "./fake-backend.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { removeStateDir } from "./temp-state.ts";

// A name no test makes a user: direct input from it is capped.
const MEMBER = "Cap Member 694ad993";
const DEVICE = "phone";
// Not the zone of the test process, so the member label names it.
const ZONE = "Pacific/Chatham";
const FORK_SID = "forked-694ad993";
const SKILL_BODY = "CUT-SKILL-BODY";
const claudeHome = () => join(STATE_ROOT, "claude-home");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

let restoreCap: MemberUsageCap | null | undefined;
const fakes: FakeBackend[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
});
afterEach(() => {
  if (restoreCap !== undefined) setMemberUsageCapForTests(restoreCap);
  restoreCap = undefined;
  for (const fake of fakes.splice(0)) for (const s of fake.sessions) s.close();
  clearTestManagedOfficeEnv();
});

async function setup() {
  const admission = { hold: false, held: [] as Array<() => void> };
  restoreCap = setMemberUsageCapForTests({
    isEnabled: () => true,
    setEnabled() {},
    share: () => 80,
    setShare() {},
    admit: () =>
      new Promise<Admission>((res) => {
        const admit = () => res({ kind: "admitted" });
        if (admission.hold) admission.held.push(admit);
        else admit();
      }),
    peek: () => null,
    status: async () => [],
    invalidate() {},
    close() {},
  });
  const skillDir = join(STATE_ROOT, "skills", "cutskill");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), SKILL_BODY);

  const fake = new FakeBackend({
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    forkResult: {
      kind: "fork",
      sessionId: FORK_SID,
      forkedFromSessionId: "fake-session-1",
    },
    sessionMessages: [
      { uuid: "u-1", role: "user", text: `[${MEMBER} (${DEVICE})] one` },
      { uuid: "a-1", role: "assistant", text: "ok" },
    ],
  });
  fakes.push(fake);
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: "room-a", name: "room-a", prompt: null }],
    }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  const info = await mgr.spawn(
    "Worker",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
  );
  if (!info) throw new Error("spawn returned null");
  const id = info.id;
  const forkDir = claudeProjectDir(info.cwd, {
    CLAUDE_CONFIG_DIR: claudeHome(),
  });
  mkdirSync(forkDir, { recursive: true });
  writeFileSync(join(forkDir, `${FORK_SID}.jsonl`), "");

  // Every text an engine session got, with the sessions in order.
  const sent = () => fake.sessions.flatMap((s) => s.sent.map((m) => m.text));
  const state = () => mgr.getAgent(id)?.state;
  const queue = () => mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
  const settled = () =>
    waitUntil(
      () => state() === "waiting_for_response" && queue().length === 0,
      "agent waits with an empty queue",
    );
  const shown = (text: string) =>
    mgr
      .getAgentLogs(id)
      .filter((e) => e.kind === "user_message" && e.content === text).length;
  const shownKeys = () =>
    mgr
      .getAgentLogs(id)
      .flatMap((e) => e.message ?? [])
      .flatMap((part) => (typeof part === "string" ? [] : [part.key]));

  await mgr.sendMessage(id, "one", MEMBER, DEVICE);
  await settled();
  expect(sent()).toHaveLength(1);

  // Starts a send and returns once it waits for its admission. Later
  // admissions answer at once.
  const holdSend = async (start: () => Promise<unknown>) => {
    admission.hold = true;
    const done = start();
    await waitUntil(() => admission.held.length === 1, "admission asked");
    admission.hold = false;
    expect(state()).toBe("thinking");
    expect(sent()).toHaveLength(1);
    return {
      endWait: async () => {
        admission.held[0]!();
        await done;
      },
    };
  };
  const holdMessage = (text: string) =>
    holdSend(() =>
      mgr.sendMessage(id, text, MEMBER, DEVICE, undefined, {
        deviceTimeZone: ZONE,
      }),
    );
  return {
    admission,
    fake,
    mgr,
    id,
    sent,
    state,
    queue,
    settled,
    shown,
    shownKeys,
    holdSend,
    holdMessage,
  };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const live = (ctx: Ctx) => ctx.fake.sessionForAgent(ctx.id)!;
const engineSaved = (ctx: Ctx, saved: boolean) =>
  ctx.fake.setStoredSessionState(
    live(ctx).sessionId,
    saved ? "durable" : "missing",
  );

async function endProcess(ctx: Ctx): Promise<void> {
  live(ctx).endStream();
  await waitUntil(
    () => ctx.state() === "waiting_for_response",
    "the ended process is released",
  );
}
async function endProcessWithError(ctx: Ctx): Promise<void> {
  live(ctx).push({ kind: "error", message: "engine broke" });
  live(ctx).endStream();
  await waitUntil(() => ctx.state() === "error", "the error is shown");
  await waitUntil(
    () => ctx.mgr.getAgent(ctx.id)?.dormant === true,
    "the ended process is released",
  );
}
async function changeSettings(ctx: Ctx): Promise<void> {
  const before = ctx.fake.sessions.length;
  await ctx.mgr.editAgent(ctx.id, { effort: "low" }, MEMBER);
  expect(ctx.fake.sessions.length).toBe(before + 1);
}

describe("a direct send cut while it waits before the engine", () => {
  const cuts: { name: string; cut: (ctx: Ctx) => Promise<unknown> }[] = [
    { name: "the process ends", cut: endProcess },
    { name: "the process ends after an error", cut: endProcessWithError },
    { name: "a settings change", cut: changeSettings },
    { name: "a new conversation", cut: (c) => c.mgr.newConversation(c.id) },
    {
      name: "a new conversation, then a settings change",
      cut: async (c) => {
        await c.mgr.newConversation(c.id);
        await c.mgr.editAgent(c.id, { effort: "low" }, MEMBER);
      },
    },
    { name: "a move", cut: (c) => c.mgr.holdAgentForMove(c.id) },
    // The cut drops a conversation the engine lost, which empties the chat.
    {
      name: "the process ends, its conversation gone",
      cut: async (c) => {
        engineSaved(c, false);
        await endProcess(c);
      },
    },
    {
      name: "the process ends after an error, its conversation gone",
      cut: async (c) => {
        engineSaved(c, false);
        await endProcessWithError(c);
      },
    },
    {
      name: "a settings change, the conversation gone",
      cut: async (c) => {
        engineSaved(c, false);
        await changeSettings(c);
      },
    },
  ];
  for (const { name, cut } of cuts) {
    it(`goes to the next session once and shows once: ${name}`, async () => {
      const ctx = await setup();
      const { endWait } = await ctx.holdMessage("two");
      await cut(ctx);
      await endWait();
      ctx.mgr.releaseAgentMove(ctx.id);
      await waitUntil(() => ctx.sent().length > 1, "the message is sent");
      await ctx.settled();
      const got = ctx.sent().slice(1);
      expect(got).toHaveLength(1);
      // As typed, under the same member label as a send with no cut.
      expect(got[0]).toEndWith(`[${MEMBER} (${DEVICE}, ${ZONE})] two`);
      expect(ctx.shown("two")).toBe(1);
      // The cut came before the engine, so no response was interrupted.
      expect(ctx.shownKeys()).not.toContain(
        "systemEntries.previousInterrupted",
      );
    });
  }

  it("goes to the next session once: a skill", async () => {
    const ctx = await setup();
    const { endWait } = await ctx.holdSend(() =>
      ctx.mgr.sendMessage(ctx.id, "/cutskill", MEMBER, DEVICE),
    );
    await endProcess(ctx);
    await endWait();
    await waitUntil(() => ctx.sent().length > 1, "the skill is sent");
    await ctx.settled();
    expect(ctx.sent().slice(1)).toEqual([expect.stringContaining(SKILL_BODY)]);
    expect(ctx.shown("/cutskill")).toBe(1);
  });

  it("goes to the next session once: an edited message", async () => {
    const ctx = await setup();
    const target = loadLog(ctx.id, "fake-session-1").find(
      (e) => e.kind === "user_message",
    )!;
    const { endWait } = await ctx.holdSend(() =>
      ctx.mgr.editMessage(ctx.id, target.id, "one, edited", MEMBER, DEVICE),
    );
    // The wait is the edited turn's: the fork is installed.
    expect(live(ctx).sessionId).toBe(FORK_SID);
    await endProcess(ctx);
    await endWait();
    await waitUntil(() => ctx.sent().length > 1, "the edit is sent");
    await ctx.settled();
    expect(ctx.sent().slice(1)).toEqual([
      expect.stringContaining("one, edited"),
    ]);
    expect(live(ctx).sessionId).toBe(FORK_SID);
    expect(ctx.shown("one, edited")).toBe(1);
  });

  // Task 48109646. The reading for "two" never comes: Send now ends that wait.
  // MUTANT: the flush waits for the reading (dies on the first waitUntil).
  it("goes with a later message sent by Send now, in one turn and in order, and a third waits behind them", async () => {
    const ctx = await setup();
    const { endWait } = await ctx.holdMessage("two");
    ctx.admission.hold = true;
    void ctx.mgr.sendMessage(ctx.id, "later", MEMBER, DEVICE, undefined, {
      sendNow: true,
    });
    // The flush now asks for a reading of its own, with the desk idle.
    await waitUntil(
      () => ctx.admission.held.length === 2,
      "the flush asks for its admission",
    );
    expect(ctx.state()).toBe("waiting_for_response");
    ctx.admission.hold = false;
    void ctx.mgr.sendMessage(ctx.id, "third", MEMBER, DEVICE);
    await sleep(20);
    expect(ctx.sent()).toHaveLength(1);
    ctx.admission.held[1]!();
    await waitUntil(
      () =>
        ctx
          .sent()
          .slice(1)
          .some((t) => t.includes("] third")),
      "the third message is sent",
    );
    await ctx.settled();
    const got = ctx.sent().slice(1);
    expect(got).toHaveLength(2);
    expect(got[0]).toMatch(/\] two[\s\S]*\] later$/);
    expect(got[1]).toEndWith("] third");
    for (const text of ["two", "later", "third"])
      expect(ctx.shown(text)).toBe(1);
    await endWait();
    await sleep(20);
    expect(ctx.sent()).toHaveLength(3);
  });

  const stops: { name: string; cut: (ctx: Ctx) => Promise<unknown> }[] = [
    { name: "a Stop", cut: (c) => c.mgr.abort(c.id) },
    {
      name: "a Stop, then a settings change",
      cut: async (c) => {
        expect(await c.mgr.abort(c.id)).toEqual({ ok: true });
        await changeSettings(c);
      },
    },
  ];
  for (const { name, cut } of stops) {
    it(`stays unsent after ${name}`, async () => {
      const ctx = await setup();
      const { endWait } = await ctx.holdMessage("two");
      await cut(ctx);
      await endWait();
      expect(ctx.queue()).toHaveLength(0);
      // A later message goes out alone.
      await ctx.mgr.sendMessage(ctx.id, "three", MEMBER, DEVICE);
      await ctx.settled();
      const got = ctx.sent().slice(1);
      expect(got).toHaveLength(1);
      expect(got[0]).toEndWith("] three");
      expect(ctx.shown("two")).toBe(1);
    });
  }
});
