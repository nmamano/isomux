// Task 76f52938: every agent manager keeps its own copy of
// message-queues.json and writes the whole file from it. A stopped manager
// (a harness server stopped in a process that boots the next one) must not
// write it: a late event would put its stale copy over the next office's
// records. Seam: two DI managers with FakeBackends in the one state dir; A
// is stopped, B is the live office, and each case drives one write path of A
// after the stop. Each case first shows that the same path DOES write before
// the stop, so a green run is not a path that never writes.
//
// MUTANTS:
// - the acceptance write (persistQueueStateThrow) without the stop check:
//   "a send after the stop" dies on the ok:false line.
// - persistQueueState without its own stop check (it leans on the throw):
//   "a late queue change" dies on the log lines.
// - both of them without the check: "a late queue change" dies on the
//   B-record line.
// - a cancel that saves best-effort: "a cancel after the stop" dies on the
//   refusal.
// - removeQueueRecord without the stop check: "a kill after the stop" dies on
//   the B-record line.
// - the restore prune without the stop check: "a restore the stop overtakes"
//   dies on the B-record line.

import { afterEach, describe, it, expect } from "bun:test";
import { captureConsole, restoreConsole } from "./console-lines.ts";
import { FakeBackend } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { RoomWire } from "../../shared/types.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager } from "../agent-manager.ts";
import { loadMessageQueuesRaw, saveMessageQueues } from "../persistence.ts";

type Manager = ReturnType<typeof createAgentManager>;

function rooms(id: string): RoomWire[] {
  return [{ id, name: id, prompt: null, canCloseWhenEmpty: false }];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

// manualSend parks each send, so a flush stays running and later sends wait
// in the queue: the record then holds queued items that cancelQueued can take,
// and releasing the parked send drains its item (a best-effort write).
// Otherwise each send ends its turn, so the agent is idle again.
const backendOf = new WeakMap<Manager, FakeBackend>();
function manager(room: string, manualSend = false): Manager {
  const fake = new FakeBackend({
    session: manualSend
      ? { manualSend }
      : { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: rooms(room) }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  backendOf.set(mgr, fake);
  return mgr;
}

async function spawn(mgr: Manager, room: string, name = room): Promise<string> {
  const info = await mgr.spawn(
    name,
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
  return info.id;
}

function send(mgr: Manager, id: string, text: string, clientMessageId: string) {
  return mgr.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text,
    clientMessageId,
  });
}

// The agent's stored record, as the next boot reads it.
const stored = (id: string) => loadMessageQueuesRaw()[id];
const storedQueueTexts = (id: string): string[] =>
  ((stored(id) as { queue?: { text: string }[] } | undefined)?.queue ?? []).map(
    (m) => m.text,
  );

// The live office: an agent whose accepted send leaves a dedupe key, so its
// record stays on disk.
async function liveOffice(room: string): Promise<string> {
  const b = manager(room);
  const id = await spawn(b, room);
  expect(send(b, id, "b message", `${room}-b`).ok).toBe(true);
  // B's turn has ended, so B writes nothing more that could put its record
  // back after A's write.
  await waitUntil(
    () =>
      b.getAgent(id)?.state === "waiting_for_response" &&
      stored(id) !== undefined,
    "B idle with its record stored",
  );
  return id;
}

// An agent of A with "a0" in flight (parked) and the other texts queued.
async function busyAgent(
  a: Manager,
  room: string,
  queued: string[],
  name = room,
): Promise<{ id: string; ids: Map<string, string> }> {
  const id = await spawn(a, room, name);
  expect(send(a, id, "a0", `${room}-a0`).ok).toBe(true);
  const ids = new Map<string, string>();
  for (const text of queued) {
    const res = send(a, id, text, `${room}-${text}`);
    if (!res.ok || !("messageId" in res) || typeof res.messageId !== "string")
      throw new Error(`send ${text} not queued: ${JSON.stringify(res)}`);
    ids.set(text, res.messageId);
  }
  await waitUntil(
    () => queued.every((t) => storedQueueTexts(id).includes(t)),
    "A's queued items stored",
  );
  return { id, ids };
}

describe("a stopped manager does not write message-queues.json", () => {
  afterEach(restoreConsole);

  it("a late queue change (best-effort write) leaves the live office's records", async () => {
    const room = "room-mqstop-late";
    const a = manager(room, true);
    const { id: early } = await busyAgent(a, room, ["a1"], "early");
    const { id: aId } = await busyAgent(a, room, ["a1"]);
    // The engine takes the parked send, so its item leaves the queue.
    const accept = async (id: string) => {
      backendOf.get(a)!.sessionForAgent(id)!.releaseSends();
      await waitUntil(
        () =>
          a
            .readQueue(id)
            ?.map((m) => m.text)
            .join() === "a1",
        "the item left the queue in memory",
      );
    };

    // Enabling condition: before the stop, that drain writes the file.
    await accept(early);
    expect(storedQueueTexts(early)).toEqual(["a1"]);
    expect(storedQueueTexts(aId)).toEqual(["a0", "a1"]);

    a.stop();
    const bId = await liveOffice(`${room}-b`);

    // A skipped write is not a failed one: it logs nothing.
    const lines = captureConsole();
    await accept(aId);
    await sleep(20);
    restoreConsole();
    expect(stored(bId)).toBeDefined();
    // A's write did not happen: the file still holds a0.
    expect(storedQueueTexts(aId)).toEqual(["a0", "a1"]);
    expect(lines.filter((line) => line.includes(aId))).toEqual([]);
  });

  // The next office has the message on disk and delivers it, so nobody may
  // read here that it is taken back.
  it("a cancel after the stop is refused and writes nothing", async () => {
    const room = "room-mqstop-cancel";
    const a = manager(room, true);
    const { id: aId, ids } = await busyAgent(a, room, ["a1", "a2"]);
    // Enabling condition: before the stop, a cancel is done and stored.
    expect(a.cancelQueued(aId, ids.get("a2")!).ok).toBe(true);
    expect(storedQueueTexts(aId)).toEqual(["a0", "a1"]);

    a.stop();
    const bId = await liveOffice(`${room}-b`);

    expect(a.cancelQueued(aId, ids.get("a1")!)).toEqual({
      ok: false,
      reason: "persist_failed",
    });
    expect(stored(bId)).toBeDefined();
    expect(storedQueueTexts(aId)).toEqual(["a0", "a1"]);
  });

  it("a send after the stop is refused and writes nothing", async () => {
    const room = "room-mqstop-send";
    const a = manager(room);
    const aId = await spawn(a, room);
    // Enabling condition: before the stop, an accepted send is stored.
    expect(send(a, aId, "before", `${room}-before`).ok).toBe(true);
    await waitUntil(() => stored(aId) !== undefined, "A's record stored");

    a.stop();
    const bId = await liveOffice(`${room}-b`);
    const aBefore = JSON.stringify(stored(aId));

    const res = send(a, aId, "after", `${room}-after`);
    expect(res).toMatchObject({ ok: false, error: "persist_failed" });
    expect(stored(bId)).toBeDefined();
    expect(JSON.stringify(stored(aId))).toBe(aBefore);
    // The refused send is not kept as a dedupe hit: a retry is refused too.
    expect(send(a, aId, "after", `${room}-after`)).toMatchObject({
      ok: false,
      error: "persist_failed",
    });
  });

  it("a kill after the stop leaves the live office's records", async () => {
    const room = "room-mqstop-kill";
    const a = manager(room);
    const gone = await spawn(a, room, `${room}-gone`);
    const aId = await spawn(a, room);
    expect(send(a, gone, "x", `${room}-gone`).ok).toBe(true);
    expect(send(a, aId, "y", `${room}-a`).ok).toBe(true);
    await waitUntil(
      () => stored(gone) !== undefined && stored(aId) !== undefined,
      "A's records stored",
    );
    await waitUntil(
      () =>
        a.getAgent(gone)?.state === "waiting_for_response" &&
        a.getAgent(aId)?.state === "waiting_for_response",
      "A's agents idle",
    );
    // Enabling condition: before the stop, a kill removes the record.
    await a.kill(gone);
    expect(stored(gone)).toBeUndefined();

    a.stop();
    const bId = await liveOffice(`${room}-b`);

    await a.kill(aId);
    expect(stored(bId)).toBeDefined();
    expect(stored(aId)).toBeDefined();
  });

  it("a restore the stop overtakes does not prune the live office's records", async () => {
    const room = "room-mqstop-restore";
    const ghost = (key: string) =>
      saveMessageQueues({
        ...loadMessageQueuesRaw(),
        [key]: { queue: [], dedupe: { k: Date.now() + 60_000 } },
      });

    // Enabling condition: a restore that runs to its end prunes a record of
    // an agent it does not hold.
    ghost("ghost-before");
    const c = manager(room);
    await c.restoreAgents();
    expect(stored("ghost-before")).toBeUndefined();

    const bId = await liveOffice(`${room}-b`);
    ghost("ghost-after");
    const a = manager(room);
    const restoring = a.restoreAgents();
    a.stop();
    await restoring;
    expect(stored(bId)).toBeDefined();
    expect(stored("ghost-after")).toBeDefined();
  });
});
