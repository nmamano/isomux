// What the queue watchdog needs from an OpenCode send (task 20832b49): every
// request before the prompt has a limit, the send says where it is and whether
// it waits for the shared server, and a close ends it with one answer.

import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { UNTAKEN_SEND_STUCK_MS } from "../../delivery-attempt.ts";
import type { NormalizedEvent } from "../types.ts";
import { createOpenCodeBackend } from "./adapter.ts";
import { DEADLINE_MS, drivenTurn, unresponsive } from "./driven-turn.ts";
import {
  FAKE_CWD,
  FAKE_SESSION,
  fakeOpenCode,
  fakeSupervisor,
  fixtureTurn,
  framesOf,
  settleUntil,
  type FakeLeaseOptions,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import { OPENCODE_ADOPTION_HEALTH_TIMEOUT_MS as PROBE_MS } from "./server-health.ts";
import type { OpenCodeTurnEntry } from "./supervisor.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  setSystemTime();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const f = framesOf(FAKE_SESSION);

// The stream lives (heartbeats), so its own silence check does not end the
// turn: only the request's own limit does.
describe("a request before the prompt that never answers, on a server that stopped answering", () => {
  for (const route of [
    "session.environment",
    "session.patch",
    "session.agent",
    "instructions",
    "model.select",
  ] as const)
    it(`${route}: the turn fails and its server is marked`, async () => {
      const turn = drivenTurn(cleanups, {
        fake: { hold: { [route]: "always" }, health: "silent" },
        transport: { toolEnvironment: async () => ({}) },
      });
      void turn.send();
      // The turn goes once more, and its request never answers either.
      for (const attempt of [1, 2]) {
        await settleUntil(() => turn.fake.count(route) === attempt);
        expect(turn.fake.count(route)).toBe(attempt);
        expect(turn.completions).toEqual([]);
        await turn.beat(DEADLINE_MS + PROBE_MS);
      }
      await settleUntil(() => turn.completions.length > 0);
      expect(turn.completions).toEqual([unresponsive]);
      expect(turn.lease.marked).toEqual([
        { pid: 4242, afterPrompt: false },
        { pid: 4242, afterPrompt: false },
      ]);
      expect(turn.fake.prompts()).toBe(0);
    });
});

function open(options: { fake?: FakeOptions; lease?: FakeLeaseOptions } = {}) {
  const fake = fakeOpenCode(options.fake);
  cleanups.push(fake.restore);
  const entries: (OpenCodeTurnEntry | undefined)[] = [];
  const gate = options.lease?.beginTurnGate;
  const lease = fakeSupervisor({
    ...options.lease,
    beginTurnGate: (entry) => {
      entries.push(entry);
      return gate?.(entry);
    },
  });
  const session = createOpenCodeBackend({
    supervisor: lease.supervisor,
  }).resumeSession(FAKE_SESSION, {
    agentId: "agent-1",
    cwd: FAKE_CWD,
    systemPrompt: "system",
    modelFamily: "provider/model",
    effort: "high",
    permissionMode: "default",
  });
  // A close stops the turn at the server: let its requests reach this fake.
  cleanups.push(async () => {
    session.close();
    await settleUntil(() => false, 50);
  });
  const events: NormalizedEvent[] = [];
  void (async () => {
    for await (const event of session.stream()) events.push(event);
  })();
  const ended = () => events.some((e) => e.kind === "turn_completed");
  return { fake, session, entries, events, ended };
}

describe("a send that waits for the shared server", () => {
  it("says so for as long as it waits, and keeps how long it waited", async () => {
    const gate = Promise.withResolvers<void>();
    const h = open({
      fake: { turns: [fixtureTurn("text-reasoning")] },
      lease: {
        beginTurnGate: async (entry) => {
          entry?.onWait?.(true);
          await gate.promise;
          entry?.onWait?.(false);
        },
      },
    });
    expect(h.session.serverWait!()).toEqual({ waiting: false, waitedMs: 0 });
    void h.session.send("hello");
    await settleUntil(() => h.entries.length > 0);
    expect(h.session.sendStep!()).toBe("begin_turn");
    expect(h.session.serverWait!().waiting).toBe(true);
    setSystemTime(new Date(Date.now() + 60_000));
    expect(h.session.serverWait!().waitedMs).toBeGreaterThanOrEqual(60_000);
    gate.resolve();
    await settleUntil(h.ended, 2_000);
    expect(h.session.serverWait!().waiting).toBe(false);
    // A schedule run gives its turn this time back.
    expect(h.session.serverWait!().waitedMs).toBeGreaterThanOrEqual(60_000);
    expect(h.session.sendStep!()).toBeNull();
  });

  it("ends its wait, and sends nothing, when its session closes", async () => {
    const h = open({
      lease: {
        beginTurnGate: (entry) =>
          new Promise<void>((_, reject) =>
            entry?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            ),
          ),
      },
    });
    let receipt: unknown = "still waits";
    void h.session.send("hello").then((r) => (receipt = r));
    await settleUntil(() => h.entries.length > 0);
    h.session.close();
    await settleUntil(() => receipt !== "still waits");
    expect(receipt).toEqual({ taken: false });
    expect(h.fake.prompts()).toBe(0);
  });
});

// The new key can take hours: a member's Stop is a way out of that wait.
it("a Stop ends the wait for the shared server: the turn is interrupted, and nothing goes out", async () => {
  let waits = false;
  const turn = drivenTurn(cleanups, {
    lease: {
      beginTurnGate: (entry) =>
        new Promise<void>((_, reject) => {
          entry?.onWait?.(true);
          waits = true;
          entry?.signal?.addEventListener("abort", () => {
            entry.onWait?.(false);
            reject(new Error("aborted"));
          });
        }),
    },
  });
  void turn.send();
  await settleUntil(() => waits);
  void turn.transport.abort();
  await settleUntil(() => turn.completions.length > 0);
  expect(turn.completions).toEqual([
    { kind: "turn_completed", status: "interrupted" },
  ]);
  expect(turn.fake.prompts()).toBe(0);
  expect(turn.errors).toEqual([]);
});

describe("what a turn tells the shared server", () => {
  it("names its agent, and stops making progress after ten quiet minutes, but not while a person must answer", async () => {
    // drivenTurn: its safety check answers in this thread.
    const entries: (OpenCodeTurnEntry | undefined)[] = [];
    const h = drivenTurn(cleanups, {
      lease: { beginTurnGate: async (entry) => void entries.push(entry) },
      transport: { agentId: "agent-1" },
    });
    void h.send();
    await settleUntil(() => h.fake.prompts() > 0);
    const [entry] = entries;
    expect(entry).toMatchObject({ owner: { kind: "agent", id: "agent-1" } });
    expect(entry!.running, "a new turn may have to wait").toBeFalsy();
    h.fake.emit(f.delivered(h.fake.input(1)), f.stepStarted("msg_a"));
    await settleUntil(() => false);
    expect(entry!.progressing!()).toBe(true);
    setSystemTime(new Date(Date.now() + UNTAKEN_SEND_STUCK_MS + 60_000));
    expect(entry!.progressing!()).toBe(false);

    h.fake.emit(f.asked("per_waiting", "pwd"));
    await settleUntil(() => h.approvals.length > 0);
    expect(h.approvals).toHaveLength(1);
    setSystemTime(new Date(Date.now() + 5 * UNTAKEN_SEND_STUCK_MS));
    expect(entry!.progressing!()).toBe(true);
  });
});

// The office lets go of a send that does not end after its session closed, and
// sends the message again. A prompt that is out must therefore answer at the
// close: OpenCode can have the input.
it("answers a close at once while the prompt request is held, as a message OpenCode can have", async () => {
  const h = open({ fake: { hold: { prompt: "always" } } });
  const sent = h.session.send("hello");
  await settleUntil(() => h.fake.prompts() + h.fake.heldCount("prompt") > 0);
  h.session.close();
  const receipt = await sent;
  expect(receipt).toBeDefined();
  expect(receipt!.taken, "not refused, so it is not sent again").not.toBe(
    false,
  );
});
