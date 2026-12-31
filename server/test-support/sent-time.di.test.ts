// Task 00cd2494: every message an agent gets says when it was sent, once,
// after the sender label (or first, with none), in the zone the agent's
// session runs in. A message that waited or is sent again keeps its first
// time. The chat does not hold the stamp, so an edit must find the engine's
// message without it.
//
// Seam: createAgentManager + FakeBackend. The clock stands still and moves
// only when a test moves it. The fake engine keeps each input as it got it,
// and its history gives them back: that is what an edit searches. The office
// zone is Los Angeles and the server runs in Kolkata, so a time in the
// server's zone goes red. The text of the stamp: server/sent-time.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALL_NOTE, CALL_UNREAD_NOTE } from "../../shared/identity.ts";
import { failedEditText } from "../../shared/failed-edit.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AskRef, QueuedMessage } from "../../shared/types.ts";
import { createAgentManager } from "../agent-manager.ts";
import type { NormalizedMessage } from "../backends/types.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { loadMessageQueuesRaw, saveMessageQueues } from "../persistence.ts";
import {
  CALL_WORDS_NOTE,
  CARRIED_NOTE_ONE,
  MEMBER_INTERRUPT_NOTE,
  QUEUED_NOTE_ONE,
} from "../turn-notes.ts";
import {
  FakeBackend,
  sentStampsIn,
  type FakeBackendConfig,
  type FakeSession,
  type FakeSessionConfig,
} from "./fake-backend.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { removeStateDir } from "./temp-state.ts";

// 14:05 in Los Angeles; hour n is n hours later.
const T0 = Date.UTC(2026, 11, 31, 22, 5);
const HOUR = 3_600_000;
const at = (hour: number) => `[2026-12-31 ${14 + hour}:05 PST] `;
const clockTo = (hour: number) => setSystemTime(new Date(T0 + hour * HOUR));

const CLAUDE_HOME = join(STATE_ROOT, "claude-home");
const FORK = "forked-1";
const SKILL_BODY = "SKILL-BODY-MARKER";

let savedZone: string | undefined;
beforeAll(() => {
  savedZone = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
});
afterAll(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});

const fakes: FakeBackend[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  const skill = join(STATE_ROOT, "skills", "stampskill");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), SKILL_BODY);
  setTestManagedOfficeEnv({
    TZ: "America/Los_Angeles",
    CLAUDE_CONFIG_DIR: CLAUDE_HOME,
  });
  clockTo(0);
});
afterEach(() => {
  setSystemTime();
  for (const fake of fakes.splice(0))
    for (const s of fake.sessions) {
      s.close();
      s.endStream();
    }
  clearTestManagedOfficeEnv();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Date stands still here, so the wait counts its steps.
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (pred()) return;
    await sleep(5);
  }
  throw new Error(`waitUntil timed out: ${label}`);
}

interface OfficeOpts {
  session?: FakeSessionConfig;
  backend?: Partial<FakeBackendConfig>;
  agentType?: "claude" | "opencode";
}

async function office(opts: OfficeOpts = {}) {
  // What the engine recorded, in order, across its sessions.
  const history: NormalizedMessage[] = [];
  const fake = new FakeBackend({
    storedSessionState: "durable",
    sessionMessages: history,
    forkResult: {
      kind: "fork",
      sessionId: FORK,
      forkedFromSessionId: "fake-session-1",
    },
    session: {
      // A turn runs until the test ends it when its text has HOLD.
      onSend: (text, _a, s) => {
        const n = history.length;
        history.push(
          { uuid: `u-${n}`, role: "user", text: s.sent.at(-1)!.raw },
          { uuid: `a-${n}`, role: "assistant", text: "ok" },
        );
        if (!text.includes("HOLD")) s.completeTurn({ text: "ok" });
      },
      ...opts.session,
    },
    ...opts.backend,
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
  const agentType = opts.agentType ?? "claude";
  const spawn = async (name: string) => {
    const info = await mgr.spawn(
      name,
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
      undefined,
      agentType === "opencode" ? "opencode/fake" : undefined,
      undefined,
      undefined,
      agentType,
    );
    if (!info) throw new Error("spawn returned null");
    return info;
  };
  const { id, cwd } = await spawn("Worker");
  const sessions = () => fake.sessions.filter((s) => s.opts.agentId === id);
  const session = () => sessions().at(-1)!;
  // What the engine got, with the stamps.
  const raws = () => sessions().flatMap((s) => s.sent.map((m) => m.raw));
  const rawOf = async (body: string) => {
    await waitUntil(() => raws().some((r) => r.includes(body)), `got ${body}`);
    return raws().findLast((r) => r.includes(body))!;
  };
  const idle = () =>
    waitUntil(() => {
      const a = mgr.getAllAgents().find((x) => x.id === id);
      return a?.state === "waiting_for_response" && !a.queue?.length;
    }, "the agent rests");
  const entry = (content: string) =>
    mgr
      .getAgentLogs(id)
      .findLast((e) => e.kind === "user_message" && e.content === content);
  return {
    fake,
    history,
    mgr,
    id,
    cwd,
    spawn,
    sessions,
    session,
    raws,
    rawOf,
    idle,
    entry,
  };
}
type Office = Awaited<ReturnType<typeof office>>;

const member = { kind: "user", username: "Nil" } as const;
type Queued = Parameters<Office["mgr"]["enqueueMessage"]>[1];

// ---- Each kind of message ------------------------------------------------

describe("a message to an agent has the time it was sent", () => {
  const self = (o: Office) =>
    ({
      kind: "agent",
      agentId: o.id,
      agentName: "Worker",
      roomName: "room-a",
    }) as const;
  const ask: AskRef = { id: "ask-1", prompt: "Which one?" };
  // These agents have no manager, so the notice about rooms comes too.
  const OUTSIDE = /^\[[^\]]*cannot see your room[^\]]*\] $/;
  // `before` stands before the stamp, `after` between the stamp and the body.
  const rows: {
    name: string;
    item: (o: Office) => Omit<Queued, "text"> | Promise<Omit<Queued, "text">>;
    before: string | RegExp;
    after?: RegExp;
  }[] = [
    {
      name: "a member, whose device is in another zone",
      item: () => ({
        sender: { ...member, device: "Phone", timeZone: "Europe/Berlin" },
      }),
      before: "[Nil (Phone, Europe/Berlin)] ",
    },
    {
      name: "a member on a call",
      item: () => ({ sender: { ...member, call: true, callHeard: "I will" } }),
      before: "[Nil] ",
      after: /^\[Spoken on a call: .*"I will".*\] $/,
    },
    {
      name: "a member's answer to an ask",
      item: () => ({ sender: member, ask }),
      before: "[Nil] ",
      after: /^\[[^\]]*"Which one\?"[^\]]*\] $/,
    },
    {
      name: "another agent",
      item: async (o) => ({
        sender: {
          kind: "agent",
          agentId: (await o.spawn("Other")).id,
          agentName: "Other",
          roomName: "room-a",
        },
      }),
      before: /^"Other" \(agent id: [^)]+\) from Room "room-a" $/,
      after: OUTSIDE,
    },
    {
      name: "another agent's scheduled message",
      item: async (o) => ({
        sender: {
          kind: "agent",
          agentId: (await o.spawn("Other")).id,
          agentName: "Other",
          roomName: "room-a",
        },
        scheduledFor: T0 - HOUR,
      }),
      before: /^"Other" \(agent id: [^)]+\) from Room "room-a" $/,
      after: new RegExp(
        `${OUTSIDE.source.slice(0, -1)}\\[[^\\]]*1:05 PM PST[^\\]]*\\] $`,
      ),
    },
    {
      name: "its own scheduled message",
      item: (o) => ({ sender: self(o), scheduledFor: T0 - HOUR }),
      before: "",
      after: /^\[[^\]]*1:05 PM PST[^\]]*\] $/,
    },
    {
      name: "its own handoff brief",
      item: (o) => ({ sender: self(o), handoff: true }),
      before: "",
      after: /^\[Handoff from your previous session\] $/,
    },
    {
      name: "a schedule",
      item: () => ({
        sender: { kind: "cronjob", cronjobId: "job-1", cronjobName: "Daily" },
      }),
      before: '[Schedule "Daily"] ',
    },
    {
      name: "a webhook",
      item: () => ({
        sender: { kind: "webhook", webhookId: "hook-1", webhookName: "ci" },
      }),
      before: '[Webhook "ci"] ',
    },
    {
      name: "a messaging contact",
      item: () => ({
        sender: {
          kind: "messaging",
          app: "whatsapp",
          routeId: "route-1",
          routeName: "Mom",
        },
      }),
      before: '[WhatsApp "Mom"] ',
    },
    {
      name: "an office notice",
      item: () => ({ sender: member, notice: true }),
      before: "",
    },
    {
      name: "the resume after a usage limit",
      item: (o) => ({ sender: self(o), limitResume: true }),
      before: "",
    },
    {
      name: "the wake after a restart",
      item: (o) => ({ sender: self(o), restartWake: true }),
      before: "",
    },
    {
      name: "the continue on the office sign-in",
      item: (o) => ({ sender: self(o), fallbackContinue: true }),
      before: "",
    },
  ];
  for (const row of rows)
    it(`once, in the agent's zone: ${row.name}`, async () => {
      const o = await office();
      // The items that continue a turn need a conversation.
      await o.mgr.sendMessage(o.id, "opening", "Nil");
      await o.idle();
      clockTo(1);
      const item = await row.item(o);
      expect(o.mgr.enqueueMessage(o.id, { ...item, text: "BODY" }).ok).toBe(
        true,
      );
      const raw = await o.rawOf("BODY");
      expect(sentStampsIn(raw)).toEqual([at(1)]);
      const [before, rest] = raw.split(at(1));
      if (typeof row.before === "string") expect(before).toBe(row.before);
      else expect(before).toMatch(row.before);
      expect(rest.endsWith("BODY")).toBe(true);
      const after = rest.slice(0, -"BODY".length);
      if (row.after) expect(after).toMatch(row.after);
      else expect(after).toBe("");
    });

  it("a member's message, skill, edit and ask reply that go out at once", async () => {
    const o = await office();
    seedFork(o);
    await o.mgr.sendMessage(o.id, "hello", "Nil", "Phone", undefined, {
      deviceTimeZone: "Europe/Berlin",
    });
    await o.idle();
    clockTo(1);
    await o.mgr.sendMessage(o.id, "/stampskill now", "Nil");
    await o.idle();
    clockTo(2);
    await o.mgr.sendMessage(o.id, "yes", "Nil", undefined, undefined, { ask });
    await o.idle();
    clockTo(3);
    await o.mgr.editMessage(o.id, o.entry("yes")!.id, "no", "Nil", "Phone");
    await o.idle();
    const raws = o.raws();
    expect(raws).toHaveLength(4);
    expect(raws[0]).toBe(`[Nil (Phone, Europe/Berlin)] ${at(0)}hello`);
    expect(raws[1].startsWith(`[Nil] ${at(1)}`)).toBe(true);
    expect(raws[1]).toContain(SKILL_BODY);
    expect(raws[2].startsWith(`[Nil] ${at(2)}[`)).toBe(true);
    expect(raws[3]).toBe(`[Nil (Phone)] ${at(3)}no`);
    expect(raws.flatMap(sentStampsIn)).toEqual([at(0), at(1), at(2), at(3)]);
    // The chat's own text and the page's records stay as they were.
    expect(JSON.stringify(o.mgr.getAgentLogs(o.id))).not.toContain("PST]");
  });

  it("an agent's command reads the same at once and after a turn", async () => {
    const o = await office();
    const other = await o.spawn("Other");
    const sender = {
      kind: "agent",
      agentId: other.id,
      agentName: "Other",
      roomName: "room-a",
    } as const;
    await o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.idle();
    clockTo(1);
    expect((await o.mgr.runCommand(o.id, "/stampskill now", sender)).ok).toBe(
      true,
    );
    const direct = await o.rawOf(SKILL_BODY);
    await o.idle();
    const count = o.raws().length;
    void o.mgr.sendMessage(o.id, "HOLD", "Nil");
    await o.rawOf("HOLD");
    expect((await o.mgr.runCommand(o.id, "/stampskill now", sender)).ok).toBe(
      true,
    );
    o.session().completeTurn({ text: "ok" });
    await waitUntil(() => o.raws().length === count + 2, "the queued one");
    const queued = o.raws().at(-1)!;
    expect(sentStampsIn(direct)).toEqual([at(1)]);
    expect(direct).toMatch(/^"Other" \([^)]+\) from Room "room-a" \[2026/);
    // Behind the note that it waited.
    expect(queued.endsWith(direct)).toBe(true);
  });

  it("an engine's own command stays as typed, at once and from the queue", async () => {
    const o = await office({ session: { slashCommands: ["engine-cmd"] } });
    await o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.idle();
    await o.mgr.sendMessage(o.id, "/engine-cmd keep names", "Nil");
    await o.idle();
    void o.mgr.sendMessage(o.id, "HOLD", "Nil");
    await o.rawOf("HOLD");
    await o.mgr.sendMessage(o.id, "/engine-cmd again", "Nil");
    o.session().completeTurn({ text: "ok" });
    expect(await o.rawOf("again")).toBe("/engine-cmd again");
    expect(await o.rawOf("keep names")).toBe("/engine-cmd keep names");
  });

  it("the brief turn of /handoff has the time of the member's request", async () => {
    const o = await office();
    await o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.idle();
    void o.mgr.sendMessage(o.id, "HOLD", "Nil");
    await o.rawOf("HOLD");
    clockTo(1);
    await o.mgr.sendMessage(o.id, "/handoff NOTE-X", "Nil");
    clockTo(2);
    const old = o.session();
    old.completeTurn({ text: "ok" });
    const brief = await o.rawOf("NOTE-X");
    expect(brief.startsWith(`[Nil] ${at(1)}`)).toBe(true);
    expect(sentStampsIn(brief)).toEqual([at(1)]);
  });
});

// ---- A message that waited, or goes again --------------------------------

describe("a message that waited", () => {
  it("has the time the office took it, each in one turn with its own", async () => {
    const o = await office();
    void o.mgr.sendMessage(o.id, "HOLD", "Nil");
    await o.rawOf("HOLD");
    clockTo(1);
    void o.mgr.sendMessage(o.id, "ONE", "Nil");
    await waitUntil(() => queueOf(o).length === 1, "one waits");
    clockTo(2);
    void o.mgr.sendMessage(o.id, "TWO", "Nil");
    await waitUntil(() => queueOf(o).length === 2, "two wait");
    clockTo(3);
    o.session().completeTurn({ text: "ok" });
    const raw = await o.rawOf("TWO");
    expect(raw.endsWith(`[Nil] ${at(1)}ONE\n\n[Nil] ${at(2)}TWO`)).toBe(true);
    expect(sentStampsIn(raw)).toHaveLength(2);
  });

  it("has it at a tool boundary, on a hook and on a push", async () => {
    for (const push of [false, true]) {
      const o = await office({
        session: { steerPush: push },
        backend: { toolBoundaryDelivery: true },
      });
      const other = await o.spawn("Other");
      clockTo(0);
      void o.mgr.sendMessage(o.id, "HOLD", "Nil");
      await o.rawOf("HOLD");
      const s = o.session();
      s.push({ kind: "tool_call", toolUseId: "t1", name: "Bash", input: {} });
      await waitUntil(
        () => o.mgr.getAgent(o.id)?.state === "tool_executing",
        "a tool runs",
      );
      clockTo(1);
      const r = o.mgr.enqueueMessage(
        o.id,
        {
          sender: {
            kind: "agent",
            agentId: other.id,
            agentName: "Other",
            roomName: "room-a",
          },
          text: "STEER",
        },
        { steer: true },
      );
      expect(r.ok).toBe(true);
      const raw = push ? s.steerCalls[0].raw : s.toolBoundaryRaw()!;
      expect(raw).toMatch(/ from Room "room-a" \[2026-12-31 15:05 PST\] \[/);
      expect(raw.endsWith("STEER")).toBe(true);
      expect(sentStampsIn(raw)).toHaveLength(1);
    }
  });
});

const queueOf = (o: Office): QueuedMessage[] =>
  o.mgr.getAllAgents().find((a) => a.id === o.id)?.queue ?? [];

describe("a message sent again has its first time", () => {
  // Each send waits for the test, and the engine saved none of them.
  const cutOffice = (session: FakeSessionConfig = {}) =>
    office({
      agentType: "opencode",
      session: {
        manualSend: true,
        inputIds: true,
        settleInputs: async () => new Set(),
        onSend: () => {},
        ...session,
      },
    });
  const cut = (s: FakeSession) => s.failSends(new Error("session is closed"));
  // The engine takes the input, and its turn does not end.
  const take = async (s: FakeSession) => {
    s.releaseSends();
    await sleep(20);
  };
  const cases: [string, FakeSessionConfig, (s: FakeSession) => unknown][] = [
    ["cut before the engine took it", {}, cut],
    ["taken, and the engine did not save it", {}, take],
    [
      "taken by a process that named no session",
      { autoSystemInit: false },
      take,
    ],
  ];
  // The second round carries an item that went back once before.
  for (const [name, session, end] of cases)
    it(`through two resends: ${name}`, async () => {
      const o = await cutOffice(session);
      const send = (text: string, sendNow = false) =>
        void o.mgr.sendMessage(o.id, text, "Nil", undefined, undefined, {
          sendNow,
        });
      const sessionN = async (n: number) => {
        await waitUntil(
          () => (o.sessions()[n]?.sent.length ?? 0) > 0,
          `session ${n} got a message`,
        );
        return o.sessions()[n];
      };
      const next = async (s: FakeSession, text: string) => {
        if (end === take) await end(s);
        send(text, true);
        await waitUntil(() => s.closed, "the engine is replaced");
        if (end !== take) await end(s);
      };
      send("FIRST");
      const one = await sessionN(0);
      expect(one.sent[0].raw).toBe(`[Nil] ${at(0)}FIRST`);
      clockTo(1);
      await next(one, "SECOND");
      const two = await sessionN(1);
      clockTo(2);
      await next(two, "THIRD");
      const three = await sessionN(2);
      expect(three.sent[0].raw).toContain(
        `[Nil] ${at(0)}FIRST\n\n[Nil] ${at(1)}SECOND\n\n[Nil] ${at(2)}THIRD`,
      );
    });

  // The time is the member's send, not the end of a wait inside it.
  it("a message that waited for a settings change before it went out", async () => {
    const o = await cutOffice({ hangOnClose: true });
    void o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.rawOf("opening");
    const old = o.session();
    await take(old);
    old.completeTurn({ text: "ok" });
    await o.idle();
    void o.mgr.editAgent(o.id, { effort: "low" }, "Nil");
    await waitUntil(() => old.closed, "the change closes the engine");
    clockTo(1);
    void o.mgr.sendMessage(o.id, "WAITED", "Nil");
    await sleep(20);
    // Enabling condition: it is held inside the send, not in the queue.
    expect([o.raws().length, queueOf(o).length]).toEqual([1, 0]);
    clockTo(2);
    old.endStream();
    expect(await o.rawOf("WAITED")).toEndWith(`[Nil] ${at(1)}WAITED`);
    const next = o.session();
    await take(next);
    clockTo(3);
    void o.mgr.sendMessage(o.id, "LATER", "Nil", undefined, undefined, {
      sendNow: true,
    });
    await waitUntil(() => next.closed, "replaced");
    next.endStream();
    const raw = await o.rawOf("LATER");
    expect(raw).toEndWith(`[Nil] ${at(1)}WAITED\n\n[Nil] ${at(3)}LATER`);
  });

  it("a skill cut before the engine took it", async () => {
    const o = await cutOffice();
    void o.mgr.sendMessage(o.id, "/stampskill now", "Nil");
    const one = () => o.sessions()[0];
    await waitUntil(() => (one()?.sent.length ?? 0) > 0, "sent");
    clockTo(1);
    void o.mgr.sendMessage(o.id, "LATER", "Nil", undefined, undefined, {
      sendNow: true,
    });
    await waitUntil(() => one().closed, "replaced");
    cut(one());
    const raw = await o.rawOf("LATER");
    expect(raw).toContain(`[Nil] ${at(0)}`);
    expect(sentStampsIn(raw)).toEqual([at(0), at(1)]);
  });

  it("an edited message cut before the engine took it", async () => {
    const o = await office({ session: { manualSend: true } });
    seedFork(o);
    void o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.rawOf("opening");
    o.session().releaseSends();
    await o.idle();
    clockTo(1);
    void o.mgr.editMessage(o.id, o.entry("opening")!.id, "EDITED HOLD", "Nil");
    expect(await o.rawOf("EDITED HOLD")).toBe(`[Nil] ${at(1)}EDITED HOLD`);
    const forked = o.session();
    clockTo(2);
    void o.mgr.sendMessage(o.id, "LATER", "Nil", undefined, undefined, {
      sendNow: true,
    });
    await waitUntil(() => forked.closed, "replaced");
    cut(forked);
    const raw = await o.rawOf("LATER");
    expect(
      raw.endsWith(`[Nil] ${at(1)}EDITED HOLD\n\n[Nil] ${at(2)}LATER`),
    ).toBe(true);
  });

  // The queue file: a boot reads the first time, and an item of a file from
  // before this field, or with a damaged one, has only `queuedAt`.
  it("after a restart, from the stored queue", async () => {
    const o = await office({ agentType: "opencode" });
    await o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.idle();
    const item = (n: number, sentAt?: unknown) => ({
      id: `0000000${n}`,
      sender: member,
      text: `STORED-${n}`,
      queuedAt: T0 + 2 * HOUR,
      ...(sentAt === undefined ? {} : { sentAt }),
    });
    saveMessageQueues({
      ...loadMessageQueuesRaw(),
      [o.id]: { queue: [item(1, T0 + HOUR), item(2), item(3, "soon")] },
    } as never);
    const persisted = o.mgr.getAgent(o.id)!;
    clockTo(3);
    const fake = new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    });
    fakes.push(fake);
    const mgr = createAgentManager({
      resolveBackend: () => fake,
      officeState: new OfficeState({
        rooms: [{ id: "room-a", name: "room-a", prompt: null }],
      }),
      initialRooms: [
        {
          id: "room-a",
          name: "room-a",
          prompt: null,
          agents: [
            {
              id: o.id,
              name: persisted.name,
              desk: 0,
              cwd: STATE_ROOT,
              outfit: persisted.outfit,
              permissionMode: "default",
              modelFamily: "opencode/fake",
              agentType: "opencode",
              lastSessionId: o.session().sessionId,
              topic: null,
              customInstructions: null,
              userId: null,
            },
          ],
        },
      ],
    });
    mgr.configureAgentTurnDeps();
    await mgr.restoreAgents();
    await waitUntil(() => !!fake.lastSession?.sent.length, "replayed");
    expect(fake.lastSession!.sent[0].raw).toContain(
      `[Nil] ${at(1)}STORED-1\n\n[Nil] ${at(2)}STORED-2\n\n[Nil] ${at(2)}STORED-3`,
    );
  });
});

// ---- Edits ---------------------------------------------------------------

function seedFork(o: Office): void {
  const dir = claudeProjectDir(o.cwd, { CLAUDE_CONFIG_DIR: CLAUDE_HOME });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${FORK}.jsonl`), "");
}

describe("an edit finds the message the engine has", () => {
  const send =
    (text: string, ...rest: [device?: string, opts?: object]) =>
    async (o: Office) => {
      void o.mgr.sendMessage(o.id, text, "Nil", rest[0], undefined, rest[1]);
    };
  // The message comes while another turn runs, which then ends.
  const behindTurn =
    (first: Record<string, unknown>, opts: Record<string, unknown> = {}) =>
    async (o: Office) => {
      void o.mgr.sendMessage(o.id, "HOLD", "Nil", undefined, undefined, first);
      await o.rawOf("HOLD");
      const s = o.session();
      if (first.call) {
        s.push({ kind: "tool_call", toolUseId: "t1", name: "Bash", input: {} });
        await waitUntil(
          () => o.mgr.getAgent(o.id)?.state === "tool_executing",
          "a tool runs",
        );
      }
      void o.mgr.sendMessage(o.id, "TARGET", "Nil", undefined, undefined, opts);
      await waitUntil(() => queueOf(o).length === 1, "it waits");
      s.completeTurn({ text: "ok" });
    };
  // It cuts the turn that runs.
  const cutsTurn =
    (first: Record<string, unknown>, opts: Record<string, unknown>) =>
    async (o: Office) => {
      void o.mgr.sendMessage(o.id, "HOLD", "Nil", undefined, undefined, first);
      await o.rawOf("HOLD");
      void o.mgr.sendMessage(o.id, "TARGET", "Nil", undefined, undefined, opts);
    };
  const askOf = (o: Office | null): AskRef => ({
    id: "ask-1",
    prompt: "Which one?",
    sessionId: o ? o.session().sessionId : "an-older-session",
  });
  const rows: {
    name: string;
    run: (o: Office) => Promise<void>;
    content?: string;
    // What the engine's text has besides label and body: the case is real.
    has: string[];
  }[] = [
    { name: "plain", run: send("TARGET"), has: [`[Nil] ${at(1)}TARGET`] },
    {
      name: "from a device in another zone",
      run: send("TARGET", "Phone", { deviceTimeZone: "Europe/Berlin" }),
      has: ["(Phone, Europe/Berlin)", at(1)],
    },
    {
      name: "on a call",
      run: send("TARGET", undefined, { call: true, callHeard: "I will" }),
      has: [CALL_NOTE, '"I will"', at(1)],
    },
    {
      name: "a skill",
      run: send("/stampskill TARGET"),
      content: "/stampskill TARGET",
      has: [SKILL_BODY, at(1)],
    },
    {
      name: "a time the member wrote",
      run: send(`${at(5)}TARGET`),
      content: `${at(5)}TARGET`,
      has: [`${at(1)}${at(5)}TARGET`],
    },
    {
      name: "behind a turn",
      run: behindTurn({}),
      has: [QUEUED_NOTE_ONE, at(1)],
    },
    {
      name: "behind a turn, from a device in another zone",
      run: behindTurn({}, { deviceTimeZone: "Europe/Berlin" }),
      has: [QUEUED_NOTE_ONE, "(Europe/Berlin)", at(1)],
    },
    {
      name: "that cut a turn",
      run: cutsTurn({}, { sendNow: true }),
      has: [MEMBER_INTERRUPT_NOTE, at(1)],
    },
    {
      name: "on a call, behind its own turn",
      run: behindTurn({ call: true }, { call: true }),
      has: [CALL_UNREAD_NOTE, at(1)],
    },
    {
      name: "on a call, that cut its own turn",
      run: cutsTurn({ call: true }, { call: true }),
      has: [CALL_WORDS_NOTE, at(1)],
    },
    {
      name: "carried to a new conversation",
      run: async (o) => {
        void o.mgr.sendMessage(o.id, "HOLD", "Nil");
        await o.rawOf("HOLD");
        void o.mgr.sendMessage(o.id, "TARGET", "Nil");
        await waitUntil(() => queueOf(o).length === 1, "it waits");
        await o.mgr.newConversation(o.id);
      },
      has: [CARRIED_NOTE_ONE, at(1)],
    },
    {
      name: "an answer to an ask of this session",
      run: async (o) => {
        await send("TARGET", undefined, { ask: askOf(o) })(o);
      },
      has: ['"Which one?"', at(1)],
    },
    {
      name: "an answer to an ask of an older session",
      run: async (o) => {
        await send("TARGET", undefined, { ask: askOf(null) })(o);
      },
      has: ['"Which one?"', "an-older-session", at(1)],
    },
  ];
  for (const { name, run, content = "TARGET", has } of rows)
    it(name, async () => {
      const o = await office();
      seedFork(o);
      await o.mgr.sendMessage(o.id, "opening", "Nil");
      await o.idle();
      clockTo(1);
      await run(o);
      const raw = await o.rawOf("TARGET");
      for (const part of has) expect(raw).toContain(part);
      await waitUntil(() => !!o.entry(content), "it is in the chat");
      await o.idle();
      clockTo(2);
      const target = o.history.findLast((m) => m.text.includes("TARGET"))!;
      await o.mgr.editMessage(o.id, o.entry(content)!.id, "FIXED", "Nil");
      expect(errorsOf(o)).toEqual([]);
      expect(o.fake.lastForkTarget).toBe(target.uuid);
      expect(o.raws().at(-1)).toBe(`[Nil] ${at(2)}FIXED`);
    });

  it("in a conversation from before the stamp", async () => {
    const o = await office();
    seedFork(o);
    await o.mgr.sendMessage(o.id, "opening", "Nil");
    await o.idle();
    await send("TARGET", "Phone")(o);
    await o.rawOf("TARGET");
    await o.idle();
    for (const m of o.history)
      for (const stamp of sentStampsIn(m.text))
        m.text = m.text.replace(stamp, "");
    const target = o.history.findLast((m) => m.role === "user")!;
    expect(target.text).toBe("[Nil (Phone)] TARGET");
    await o.mgr.editMessage(o.id, o.entry("TARGET")!.id, "FIXED", "Nil");
    expect(errorsOf(o)).toEqual([]);
    expect(o.fake.lastForkTarget).toBe(target.uuid);
  });

  it("the second of two with the same text and another time", async () => {
    const o = await office();
    seedFork(o);
    for (const hour of [0, 1, 2]) {
      clockTo(hour);
      await o.mgr.sendMessage(o.id, "go on", "Nil");
      await o.idle();
    }
    const users = o.history.filter((m) => m.role === "user");
    const entries = o.mgr
      .getAgentLogs(o.id)
      .filter((e) => e.kind === "user_message");
    expect([users.length, entries.length]).toEqual([3, 3]);
    await o.mgr.editMessage(o.id, entries[1].id, "FIXED", "Nil");
    expect(errorsOf(o)).toEqual([]);
    expect(o.fake.lastForkTarget).toBe(users[1].uuid);
  });

  // The engine has the two as one message: it cannot go back between them.
  it("but not one of two that went in one turn, and the edited text is kept", async () => {
    const o = await office();
    seedFork(o);
    void o.mgr.sendMessage(o.id, "HOLD", "Nil");
    await o.rawOf("HOLD");
    void o.mgr.sendMessage(o.id, "ONE", "Nil");
    void o.mgr.sendMessage(o.id, "TWO", "Nil");
    await waitUntil(() => queueOf(o).length === 2, "two wait");
    o.session().completeTurn({ text: "ok" });
    await o.rawOf("TWO");
    await o.idle();
    await o.mgr.editMessage(o.id, o.entry("TWO")!.id, "FIXED", "Nil");
    expect(o.fake.forkCount).toBe(0);
    expect(errorsOf(o).map((e) => failedEditText(e.metadata))).toEqual([
      "FIXED",
    ]);
  });
});

const errorsOf = (o: Office) =>
  o.mgr.getAgentLogs(o.id).filter((e) => e.kind === "error");
