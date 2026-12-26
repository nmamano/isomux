// Task 3be3bafc: the unsaved record (message-queues.json) and the agent's
// session (agents.json) are two files, and a restart can find them apart. The
// first message must still reach the agent, once, and a message that somebody
// cleared with the chat must not come back. The same holds for a message whose
// sender took it back (task bb1adfc9).
//
// Seam: the DI manager with a FakeBackend, the real store files, and a second
// manager that reads them. crash() freezes both files as they are; block()
// makes every write of one file fail until then. A stop between the two
// writes leaves the same files as a failed second write, so it has no test of
// its own. The flows inside one server run, and a boot where the two files
// agree, are in unsaved-delivery.di.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FakeBackend,
  type FakeSession,
  type FakeSessionConfig,
} from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager } from "../agent-manager.ts";
import {
  loadAgents,
  loadMessageQueuesRaw,
  saveMessageQueues,
} from "../persistence.ts";
import { requireSafeId } from "../safe-id.ts";
import { blockAtomicFileReplacement, removeStateDir } from "./temp-state.ts";

type Manager = ReturnType<typeof createAgentManager>;
type StateFile = "agents.json" | "message-queues.json";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

// The files whose writes fail now, with the content they keep.
const blocked = new Map<StateFile, Buffer>();
const pathOf = (file: StateFile) => join(STATE_ROOT, file);

function block(file: StateFile): void {
  blocked.set(file, readFileSync(pathOf(file)));
  blockAtomicFileReplacement(pathOf(file));
}

function unblockAll(): void {
  for (const [file, content] of blocked) {
    removeStateDir(pathOf(file));
    writeFileSync(pathOf(file), content);
  }
  blocked.clear();
}

const managers: Manager[] = [];
const backends: FakeBackend[] = [];

afterEach(() => {
  for (const mgr of managers.splice(0)) mgr.stop();
  for (const fake of backends.splice(0))
    for (const session of fake.sessions) session.close();
  unblockAll();
});

// The server dies here: the files stay as they are now, whatever the old
// manager still does.
function crash(mgr: Manager): void {
  const files = (["agents.json", "message-queues.json"] as const).map(
    (file) => [file, blocked.get(file) ?? readFileSync(pathOf(file))] as const,
  );
  mgr.stop();
  unblockAll();
  for (const [file, content] of files) writeFileSync(pathOf(file), content);
}

function boot(
  fake: FakeBackend,
  room: string,
  initialRooms: ReturnType<typeof loadAgents> = [],
): Manager {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: room, name: room, prompt: null }],
    }),
    initialRooms,
  });
  mgr.configureAgentTurnDeps();
  managers.push(mgr);
  backends.push(fake);
  return mgr;
}

const OLD_TALK = "old talk";
const BRIEF = "the brief";

// The first server run: a new agent. Its engine reports a session only when
// the test says so (report), and ends only the turn of OLD_TALK.
async function newAgent(
  room: string,
  session: Pick<FakeSessionConfig, "manualSend" | "settleInputs"> = {},
): Promise<{ fake: FakeBackend; mgr: Manager; id: string }> {
  const fake = new FakeBackend({
    newSessionId: () => `${room}-s${fake.sessions.length + 1}`,
    session: {
      settleInputs: async () => new Set(),
      ...session,
      autoSystemInit: false,
      inputIds: true,
      onSend: (text, _a, s) => {
        if (text.includes(OLD_TALK)) s.completeTurn({ text: "ok" });
      },
    },
  });
  const mgr = boot(fake, room);
  const info = await mgr.spawn(
    room,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    room,
    undefined,
    "opencode/fake",
    "high",
    undefined,
    "opencode",
  );
  if (!info) throw new Error("spawn returned null");
  return { fake, mgr, id: info.id };
}

function report(session: FakeSession, sessionId = session.sessionId): void {
  session.push({ kind: "system_init", sessionId, slashCommands: [] });
}

function send(mgr: Manager, id: string, text: string): void {
  expect(
    mgr.enqueueMessage(id, {
      sender: { kind: "user", username: "tester" },
      text,
    }).ok,
  ).toBe(true);
}

interface StoredRecord {
  sessionId: string | null;
  items: { text: string }[];
  open?: true;
}
const record = (id: string) =>
  (loadMessageQueuesRaw()[id] as { unsaved?: StoredRecord } | undefined)
    ?.unsaved;
const storedSession = (id: string) =>
  loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id)?.lastSessionId ?? null;

const sentCount = (fake: FakeBackend, text: string) =>
  fake.sessions
    .flatMap((s) => s.sent.map((m) => m.text))
    .filter((t) => t.includes(text)).length;

// The agent's process took the brief, and the record on disk holds it.
async function sendBrief(
  fake: FakeBackend,
  mgr: Manager,
  id: string,
): Promise<FakeSession> {
  send(mgr, id, BRIEF);
  await waitUntil(
    () => sentCount(fake, BRIEF) === 1 && record(id)?.items[0]?.text === BRIEF,
    "the record holds the brief",
  );
  return fake.lastSession!;
}

// An earlier conversation of the agent, with its turn over and its session in
// agents.json, that the member then left for a new one.
async function talkAndClear(
  fake: FakeBackend,
  mgr: Manager,
  id: string,
  beforeClear?: () => void,
): Promise<string> {
  send(mgr, id, OLD_TALK);
  await waitUntil(() => fake.sessions.length === 1, "the first process");
  report(fake.sessions[0]);
  await waitUntil(
    () =>
      storedSession(id) === fake.sessions[0].sessionId &&
      record(id) === undefined &&
      mgr.getAgent(id)?.state === "waiting_for_response",
    "the earlier conversation is over",
  );
  beforeClear?.();
  await mgr.newConversation(id);
  return fake.sessions[0].sessionId;
}

// The next server run on the files the crash left. `state` is what the engine
// stored of the session that took the brief; `held` are the inputs its
// conversations hold. Every turn gets an answer.
async function restart(
  room: string,
  engine: {
    session?: string;
    state?: "empty" | "durable";
    held?: string[];
  } = {},
): Promise<{ fake: FakeBackend; mgr: Manager }> {
  const fake = new FakeBackend({
    storedSessionState: (sid) =>
      sid === engine.session ? (engine.state ?? "durable") : "durable",
    newSessionId: () => `${room}-after${fake.sessions.length + 1}`,
    session: {
      inputIds: true,
      settleInputs: async (ids) =>
        new Set(ids.filter((i) => engine.held?.includes(i))),
      onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
    },
  });
  const mgr = boot(fake, room, loadAgents());
  await mgr.restoreAgents();
  return { fake, mgr };
}

// A new message is delivered and its turn ends: whatever the boot had to send
// went before it.
async function deliverLater(fake: FakeBackend, mgr: Manager, id: string) {
  send(mgr, id, "later");
  await waitUntil(
    () =>
      sentCount(fake, "later") === 1 &&
      record(id) === undefined &&
      mgr.getAgent(id)?.state === "waiting_for_response",
    "the new message has its turn",
  );
}

const chatCount = (mgr: Manager, id: string, text: string) =>
  mgr
    .getAgentLogs(id)
    .filter((e) => e.kind === "user_message" && e.content.includes(text))
    .length;

describe("agents.json missed the session that took the first message", () => {
  // MUTANT: a boot that reads agents.json alone (dies on every row).
  for (const { name, state, held, again } of [
    { name: "never saved", state: "empty", held: false, again: 1 },
    { name: "saved without it", state: "durable", held: false, again: 1 },
    { name: "saved with it", state: "durable", held: true, again: 0 },
  ] as const)
    it(`a session the engine ${name}: sent again ${again} time(s)`, async () => {
      const room = `restart-agents-${state}-${held}`;
      const { fake, mgr, id } = await newAgent(room);
      const session = await sendBrief(fake, mgr, id);
      block("agents.json");
      report(session);
      await waitUntil(
        () => record(id)?.sessionId === session.sessionId,
        "the record has the session",
      );
      crash(mgr);
      expect(storedSession(id)).toBeNull();

      const after = await restart(room, {
        session: session.sessionId,
        state,
        held: held ? session.receipts : [],
      });
      await deliverLater(after.fake, after.mgr, id);
      expect(sentCount(after.fake, BRIEF)).toBe(again);
      expect(chatCount(after.mgr, id, BRIEF)).toBe(1);
      // The conversation goes on in the session, if there is one to go on in,
      // and agents.json has it from now on.
      const goesOn = after.fake.lastSession!.sessionId;
      expect(goesOn === session.sessionId).toBe(state === "durable");
      expect(storedSession(id)).toBe(goesOn);
    });

  // Codex can report its session before the send resolves: the record then
  // has the id from its first write.
  it("also when the session is reported before the engine takes the message", async () => {
    const room = "restart-agents-early-report";
    const { fake, mgr, id } = await newAgent(room, { manualSend: true });
    block("agents.json");
    send(mgr, id, BRIEF);
    await waitUntil(() => sentCount(fake, BRIEF) === 1, "the send is out");
    const session = fake.lastSession!;
    report(session);
    await waitUntil(
      () => mgr.getCurrentSessionId(id) === session.sessionId,
      "the session is reported",
    );
    expect(record(id)).toBeUndefined();
    session.releaseSends();
    await waitUntil(
      () => record(id)?.sessionId === session.sessionId,
      "the record has the session",
    );
    crash(mgr);

    const after = await restart(room, {
      session: session.sessionId,
      state: "empty",
    });
    await deliverLater(after.fake, after.mgr, id);
    expect(sentCount(after.fake, BRIEF)).toBe(1);
  });

  // agents.json still names the conversation the member left. MUTANT: the
  // record's session taken only when agents.json has none (dies on the
  // count).
  it("also when agents.json missed the clear before it", async () => {
    const room = "restart-agents-missed-clear";
    const { fake, mgr, id } = await newAgent(room);
    const old = await talkAndClear(fake, mgr, id, () => block("agents.json"));
    const session = await sendBrief(fake, mgr, id);
    report(session);
    await waitUntil(
      () => record(id)?.sessionId === session.sessionId,
      "the record has the session",
    );
    crash(mgr);
    expect(storedSession(id)).toBe(old);

    const after = await restart(room, { session: session.sessionId });
    await deliverLater(after.fake, after.mgr, id);
    expect(sentCount(after.fake, BRIEF)).toBe(1);
    expect(after.fake.sessions.map((s) => s.sessionId)).toEqual([
      session.sessionId,
    ]);
  });

  // The same process goes on in a new session (a fresh Codex thread) while
  // its turn runs. MUTANT: the record keeps its first id (dies on the
  // session).
  it("also when the process moved to a new session", async () => {
    const room = "restart-agents-new-thread";
    const { fake, mgr, id } = await newAgent(room);
    const session = await sendBrief(fake, mgr, id);
    report(session);
    await waitUntil(
      () => storedSession(id) === session.sessionId,
      "the first id is stored",
    );
    block("agents.json");
    const moved = `${room}-moved`;
    report(session, moved);
    await waitUntil(
      () => mgr.getCurrentSessionId(id) === moved,
      "the second id is reported",
    );
    crash(mgr);

    const after = await restart(room, { session: moved });
    await deliverLater(after.fake, after.mgr, id);
    expect(after.fake.lastSession!.sessionId).toBe(moved);
    expect(sentCount(after.fake, BRIEF)).toBe(1);
  });
});

// The process that took the message is gone, and the next one moves to a new
// session. The record's own session is then not the agent's any more. MUTANT:
// the record stays open (dies on the session: the boot goes back).
it("a new session of another process stays after a restart", async () => {
  const room = "restart-other-process-moved";
  const { fake, mgr, id } = await newAgent(room, {
    settleInputs: async () => null,
  });
  const session = await sendBrief(fake, mgr, id);
  report(session);
  await waitUntil(
    () => record(id)?.sessionId === session.sessionId,
    "the record has the session",
  );
  await mgr.resume(id, requireSafeId(session.sessionId));
  expect(fake.sessions).toHaveLength(2);
  const moved = `${room}-moved`;
  report(fake.lastSession!, moved);
  await waitUntil(() => storedSession(id) === moved, "the new id is stored");
  expect(record(id)?.sessionId).toBe(session.sessionId);
  crash(mgr);

  const after = await restart(room);
  await deliverLater(after.fake, after.mgr, id);
  expect(after.fake.sessions.map((s) => s.sessionId)).toEqual([moved]);
});

describe("the record missed the session that agents.json has", () => {
  // MUTANT: a record with no session sent again without the question (dies on
  // the row the engine holds).
  for (const { name, held, again } of [
    { name: "holds", held: true, again: 0 },
    { name: "does not hold", held: false, again: 1 },
  ])
    it(`a message the engine ${name} is sent again ${again} time(s)`, async () => {
      const room = `restart-queue-${held}`;
      const { fake, mgr, id } = await newAgent(room);
      const session = await sendBrief(fake, mgr, id);
      block("message-queues.json");
      report(session);
      await waitUntil(
        () => storedSession(id) === session.sessionId,
        "agents.json has the session",
      );
      crash(mgr);
      expect(record(id)?.sessionId).toBeNull();

      const after = await restart(room, {
        session: session.sessionId,
        held: held ? session.receipts : [],
      });
      await deliverLater(after.fake, after.mgr, id);
      expect(after.fake.lastSession!.sessionId).toBe(session.sessionId);
      expect(sentCount(after.fake, BRIEF)).toBe(again);
    });
});

describe("a conversation change while the first turn runs", () => {
  // MUTANT: a change that leaves the record's conversation open (dies on the
  // sent count: the boot goes back to the cleared session).
  it("a cleared message does not come back after a restart", async () => {
    const room = "restart-clear-named";
    const { fake, mgr, id } = await newAgent(room);
    const session = await sendBrief(fake, mgr, id);
    report(session);
    await waitUntil(
      () => storedSession(id) === session.sessionId,
      "agents.json has the session",
    );
    await mgr.newConversation(id);
    crash(mgr);
    expect(storedSession(id)).toBeNull();

    const after = await restart(room, { session: session.sessionId });
    await deliverLater(after.fake, after.mgr, id);
    expect(sentCount(after.fake, BRIEF)).toBe(0);
    expect(after.fake.lastSession!.isResume).toBe(false);
  });

  // MUTANT: a change that leaves a record with no session (dies on both).
  for (const restarts of [false, true])
    it(`a message cleared before its session is reported does not come back ${restarts ? "after a restart" : "with the next message"}`, async () => {
      const room = `restart-clear-nameless-${restarts}`;
      const { fake, mgr, id } = await newAgent(room);
      await sendBrief(fake, mgr, id);
      await mgr.newConversation(id);
      if (restarts) {
        crash(mgr);
        const after = await restart(room);
        await deliverLater(after.fake, after.mgr, id);
        expect(sentCount(after.fake, BRIEF)).toBe(0);
        return;
      }
      send(mgr, id, "later");
      await waitUntil(() => sentCount(fake, "later") === 1, "later is sent");
      expect(sentCount(fake, BRIEF)).toBe(1);
    });

  // MUTANTS: a resume that leaves the record open (dies on the session of the
  // first row); one that leaves a record with no session (dies on the count
  // of the second).
  for (const reported of [true, false])
    it(`a resume of another conversation stays, ${reported ? "after" : "before"} the session is reported`, async () => {
      const room = `restart-resume-${reported}`;
      const { fake, mgr, id } = await newAgent(room);
      const other = await talkAndClear(fake, mgr, id);
      const session = await sendBrief(fake, mgr, id);
      if (reported) {
        report(session);
        await waitUntil(
          () => record(id)?.sessionId === session.sessionId,
          "the record has the session",
        );
      }
      await mgr.resume(id, requireSafeId(other));
      crash(mgr);
      expect(storedSession(id)).toBe(other);

      const after = await restart(room);
      await deliverLater(after.fake, after.mgr, id);
      expect(after.fake.sessions.map((s) => s.sessionId)).toEqual([other]);
      expect(sentCount(after.fake, BRIEF)).toBe(0);
    });

  // The member goes back to the conversation: its message was not thrown
  // away. MUTANT: a change that removes a record with a session (dies on the
  // count).
  it("a resume back to the conversation still sends what its engine never saved", async () => {
    const room = "restart-resume-back";
    const { fake, mgr, id } = await newAgent(room);
    const other = await talkAndClear(fake, mgr, id);
    const session = await sendBrief(fake, mgr, id);
    report(session);
    await waitUntil(
      () => record(id)?.sessionId === session.sessionId,
      "the record has the session",
    );
    await mgr.resume(id, requireSafeId(other));
    expect(sentCount(fake, BRIEF)).toBe(1);
    await mgr.resume(id, requireSafeId(session.sessionId));
    await waitUntil(
      () => sentCount(fake, BRIEF) === 2,
      "the message went out again",
    );
    expect(fake.lastSession!.sessionId).toBe(session.sessionId);
  });
});

// An older server wrote no `open`, so its record cannot say whether the
// message was cleared: it is not sent. MUTANT: a missing `open` read as open
// (dies on the count).
it("a record of an older server does not name the conversation", async () => {
  const room = "restart-old-record";
  const { fake, mgr, id } = await newAgent(room);
  const session = await sendBrief(fake, mgr, id);
  block("agents.json");
  report(session);
  await waitUntil(
    () => record(id)?.sessionId === session.sessionId,
    "the record has the session",
  );
  crash(mgr);
  const queues = loadMessageQueuesRaw();
  delete (queues[id] as { unsaved: StoredRecord }).unsaved.open;
  saveMessageQueues(queues);

  const after = await restart(room, { session: session.sessionId });
  await deliverLater(after.fake, after.mgr, id);
  expect(sentCount(after.fake, BRIEF)).toBe(0);
  expect(after.fake.lastSession!.isResume).toBe(false);
});

// MUTANTS: a cancel that saves best-effort (dies on the answer); a refused one
// that leaves the item out of the queue, or puts it back at the end (dies on
// the queue).
for (const { saves, answer, again } of [
  { saves: true, answer: { ok: true }, again: 0 },
  { saves: false, answer: { ok: false, reason: "persist_failed" }, again: 1 },
])
  it(`a cancel that ${saves ? "is saved: the message does not come back" : "cannot be saved is refused: the message is delivered"} after a restart`, async () => {
    const room = `restart-cancel-${saves}`;
    const { fake, mgr, id } = await newAgent(room);
    await sendBrief(fake, mgr, id);
    send(mgr, id, "taken back");
    send(mgr, id, "kept");
    const waiting = () => mgr.readQueue(id)!.map((m) => m.text);
    expect(waiting()).toEqual(["taken back", "kept"]);
    if (!saves) block("message-queues.json");
    expect(mgr.cancelQueued(id, mgr.readQueue(id)![0].id)).toMatchObject(
      answer,
    );
    expect(waiting()).toEqual(saves ? ["kept"] : ["taken back", "kept"]);
    crash(mgr);

    const after = await restart(room);
    await deliverLater(after.fake, after.mgr, id);
    expect(sentCount(after.fake, "kept")).toBe(1);
    expect(sentCount(after.fake, "taken back")).toBe(again);
  });
