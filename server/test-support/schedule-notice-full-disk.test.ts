// A failing schedule's notice on a disk that is full for the office's own
// files too (task 1a0756f5): the message to the maker agent needs
// message-queues.json and the member's ask needs asks.json. Seam:
// startTestServer() with the real queue, asks store and schedule files; the
// test drives the schedule tick. What the manager does with a refused notice
// is in cronjob-failure-notice.di.test.ts.

import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getUserByName } from "../users.ts";
import type { AskEntry } from "../../shared/types.ts";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  for (const f of undo.splice(0).reverse()) f();
  await server?.stop();
  server = null;
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "schedule-notice-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The office with its schedule tick in the test's hands: the manager binds
// setTimeout and setInterval when the office makes it, so both are wrapped
// first. Only the timers that startCronjobScheduler sets are held back.
async function office() {
  let holding = false;
  const intervals: (() => void)[] = [];
  const realInterval = globalThis.setInterval;
  const realTimeout = globalThis.setTimeout;
  const spies = [
    spyOn(globalThis, "setInterval").mockImplementation(((
      fn: () => void,
      ms: number,
      ...args: []
    ) => {
      if (!holding) return realInterval(fn, ms, ...args);
      intervals.push(fn);
      return 0;
    }) as unknown as typeof setInterval),
    spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: () => void,
      ms: number,
      ...args: []
    ) =>
      holding
        ? 0
        : realTimeout(fn, ms, ...args)) as unknown as typeof setTimeout),
  ];
  const fakeBackend = new FakeBackend({
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
  let srv: TestServer;
  try {
    srv = server = await startTestServer({ fakeBackend });
    holding = true;
    srv.cronjobManager.startCronjobScheduler();
  } finally {
    holding = false;
    for (const spy of spies) spy.mockRestore();
  }
  expect(intervals).toHaveLength(1);
  const owner = await srv.seedOwner("Morgan");
  const userId = getUserByName(owner.username)!.id;
  const maker = await srv.agentManager.spawn(
    "Maker",
    tempDir(),
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    owner.username,
    "claude",
    undefined,
    userId,
  );
  if (!maker) throw new Error("spawn failed");
  return {
    maker,
    userId,
    tick: intervals[0],
    // A run of a schedule whose folder is gone fails as it starts.
    failRun: (createdByAgentId?: string, member = true) => {
      const job = srv.cronjobManager.addCronjob({
        name: "Nightly canary",
        schedule: { type: "none" },
        prompt: "do the thing",
        cwd: join(srv.workDir, "gone"),
        agentType: "claude",
        username: member ? owner.username : "",
        userId: member ? userId : null,
        ...(createdByAgentId ? { createdByAgentId } : {}),
      });
      const run = srv.cronjobManager.runCronjobFromWebhook(
        job.id,
        {
          webhookId: "wh_0123456789abcdef",
          webhookName: "pr-review",
          deliveryRowId: "d_00000001",
        },
        "Webhook block",
      );
      expect(run?.status).toBe("failed");
    },
    // Every write of the file fails while a directory stands where the
    // atomic write puts its temp file. Returns the undo.
    block: (file: string) => {
      const tmp = join(srv.stateRoot, `${file}.tmp`);
      mkdirSync(tmp);
      const unblock = () => rmSync(tmp, { recursive: true, force: true });
      undo.push(unblock);
      return unblock;
    },
    messages: () =>
      fakeBackend.sessions
        .flatMap((s) => s.sent)
        .filter((m) => m.text.includes("Nightly canary")).length,
    asks: () => {
      let text: string;
      try {
        text = readFileSync(join(srv.stateRoot, "asks.json"), "utf8");
      } catch {
        return [];
      }
      return (JSON.parse(text) as AskEntry[])
        .filter((e) => e.office?.feature === "schedules")
        .map((e) => ({ member: e.memberUserId, raises: e.page?.raiseCount }));
    },
  };
}

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 1_500;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(10);
  }
}

// MUTANT: reportFailure in office-managers.ts does not answer (dies here and
// in the next test).
it("the maker's message waits while neither the queue nor the asks can be saved, and goes out once", async () => {
  const o = await office();
  const unblock = [o.block("message-queues.json"), o.block("asks.json")];
  o.failRun(o.maker.id);
  o.tick();
  await Bun.sleep(50);
  expect([o.messages(), o.asks()]).toEqual([0, []]);
  for (const f of unblock) f();
  o.tick();
  await waitUntil(() => o.messages() > 0, "the maker hears");
  o.tick();
  o.tick();
  await Bun.sleep(50);
  expect([o.messages(), o.asks()]).toEqual([1, []]);

  // A schedule with no member has no ask to fall back on: the queue alone
  // holds its notice up. MUTANT: messageAgent answers persist_failed as a
  // plain refusal (dies here).
  const unblockQueue = o.block("message-queues.json");
  o.failRun(o.maker.id, false);
  o.tick();
  unblockQueue();
  o.tick();
  await waitUntil(() => o.messages() > 1, "the maker hears again");
  expect(o.messages()).toBe(2);
});

it("the member's ask waits while the asks cannot be saved, and opens once", async () => {
  const o = await office();
  const unblock = o.block("asks.json");
  o.failRun();
  o.tick();
  expect(o.asks()).toEqual([]);
  unblock();
  o.tick();
  const opened = o.asks();
  expect(opened.map((a) => a.member)).toEqual([o.userId]);
  o.tick();
  o.tick();
  // No second raise of the same ask.
  expect(o.asks()).toEqual(opened);
  expect(o.messages()).toBe(0);
});
