// The OpenCode shared server when it is busy, frozen or gone, for turns and
// model lists.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OPENCODE_INTERACTIVE_BYPASS_AGENT,
  OpenCodeSupervisor,
} from "./supervisor.ts";
import { OPENCODE_EVENT_STREAM_DEADLINE_MS } from "./catalog.ts";
import { OPENCODE_SERVER_STOPPED_FAILURE } from "./failure-texts.ts";
import { OPENCODE_SERVER_UNRESPONSIVE_FAILURE } from "./transport-failures.ts";
import { OpenCodeTransport } from "./transport.ts";
import type { NormalizedEvent } from "../types.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import { alive } from "../../test-support/opencode-server-process.ts";
import {
  LIVE,
  gateConfig,
  heldProvider,
  makeSupervisor,
  mockProvider,
  root,
  stopSupervisors,
  supervisors,
  within,
} from "./supervisor-fixture.ts";

afterEach(stopSupervisors);

async function sendTurn(
  transport: OpenCodeTransport,
): Promise<Extract<NormalizedEvent, { kind: "turn_completed" }>> {
  const done =
    Promise.withResolvers<
      Extract<NormalizedEvent, { kind: "turn_completed" }>
    >();
  await transport.send([{ type: "text", text: "go" }], (event) => {
    if (event.kind === "turn_completed") done.resolve(event);
  });
  return done.promise;
}

async function serverRecord(
  supervisor: OpenCodeSupervisor,
): Promise<{ pid: number; port: number; password: string }> {
  return JSON.parse(await readFile(supervisor.recordPath, "utf8"));
}

async function recordedPid(supervisor: OpenCodeSupervisor): Promise<number> {
  return (await serverRecord(supervisor)).pid;
}

// A stopped process models a server that cannot answer: the socket accepts,
// nothing replies, and a health probe times out. The caller asserts the stop
// took effect; the probe under test is the only one, so each costs its
// timeout once.
async function freezeBusy(supervisor: OpenCodeSupervisor): Promise<{
  pid: number;
  stopped: boolean;
  thaw: () => void;
}> {
  const record = await serverRecord(supervisor);
  process.kill(record.pid, "SIGSTOP");
  const state = () =>
    readFileSync(`/proc/${record.pid}/stat`, "utf8").split(" ")[2];
  const deadline = Date.now() + 2000;
  while (state() !== "T" && Date.now() < deadline) await Bun.sleep(5);
  return {
    pid: record.pid,
    stopped: state() === "T",
    thaw: () => {
      try {
        process.kill(record.pid, "SIGCONT");
      } catch {
        /* Already gone. */
      }
    },
  };
}

describe("OpenCode shared server under load and loss", () => {
  // The two cases on a frozen server each wait out one health probe (2 s), so
  // their runs go at the same time. Each case reads its own.
  async function acquireOnFrozen() {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const first = await supervisor.acquire();
    const busy = await freezeBusy(supervisor);
    try {
      const second = await supervisor.acquire();
      const seen = { pid: second.pid, alive: alive(busy.pid) };
      second.release();
      return { busy, seen };
    } finally {
      busy.thaw();
      first.release();
    }
  }

  async function turnOnFrozen() {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    let ensures = 0;
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(path, "profile"),
      serverCwd: path,
      config: gateConfig(mockProvider()),
      binary,
      ensureServerSink: () => ensures++,
    });
    supervisors.push(supervisor);
    const lease = await supervisor.acquire();
    const busy = await freezeBusy(supervisor);
    try {
      await lease.beginTurn();
      const seen = { ensures, pid: lease.pid, alive: alive(busy.pid) };
      lease.endTurn();
      return { busy, seen };
    } finally {
      busy.thaw();
      lease.release();
    }
  }

  async function runBothOnFrozen() {
    const [acquired, turned] = await Promise.all([
      acquireOnFrozen(),
      turnOnFrozen(),
    ]);
    return { acquired, turned };
  }
  let frozen: ReturnType<typeof runBothOnFrozen> | undefined;
  const onFrozen = () => (frozen ??= runBothOnFrozen());

  it("adopts a busy server instead of stopping it when another session acquires", async () => {
    const { busy, seen } = (await onFrozen()).acquired;
    expect(busy.stopped, "the server cannot answer").toBe(true);
    expect(seen).toEqual({ pid: busy.pid, alive: true });
  }, 20_000);

  it("begins a turn on a busy server without starting the helper", async () => {
    const { busy, seen } = (await onFrozen()).turned;
    expect(busy.stopped, "the server cannot answer").toBe(true);
    // The one ensure is the first acquire's.
    expect(seen).toEqual({ ensures: 1, pid: busy.pid, alive: true });
  }, 20_000);

  it("replaces a server marked after a prompt at the next turn entry, even with another turn active", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const active = await supervisor.acquire();
    const entering = await supervisor.acquire();
    await active.beginTurn();
    const markedPid = active.pid;
    entering.markUnresponsive(markedPid, true);

    await entering.beginTurn();

    expect(entering.pid).not.toBe(markedPid);
    expect(active.pid).toBe(entering.pid);
    expect(alive(markedPid)).toBe(false);
    expect(active.serverStopped(markedPid)).toBe(true);
    expect(active.serverStopped(entering.pid)).toBe(false);
    active.endTurn();
    entering.endTurn();
    active.release();
    entering.release();
  }, 20_000);

  it("keeps a marked live server another turn is on at pre-prompt recovery, and replaces it once that turn ends", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const active = await supervisor.acquire();
    const recovering = await supervisor.acquire();
    await active.beginTurn();
    await recovering.beginTurn();
    const markedPid = recovering.pid;
    recovering.markUnresponsive(markedPid, false);

    await expectRejection(
      recovering.recoverBeforePrompt(),
      /another active turn/,
    );
    expect(recovering.pid, "the guard kept the server").toBe(markedPid);
    expect(alive(markedPid)).toBe(true);

    active.endTurn();
    await recovering.recoverBeforePrompt();
    expect(recovering.pid).not.toBe(markedPid);
    expect(alive(markedPid)).toBe(false);
    recovering.endTurn();
    active.release();
    recovering.release();
  }, 20_000);

  it("keeps a server marked before a prompt at every later entry while another turn is on it", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(
      path,
      gateConfig(mockProvider()),
      1000,
      {},
      binary,
    );
    const a = await supervisor.acquire();
    const b = await supervisor.acquire();
    const c = await supervisor.acquire();
    await a.beginTurn();
    await b.beginTurn();
    const markedPid = b.pid;
    b.markUnresponsive(markedPid, false);
    await expectRejection(b.recoverBeforePrompt(), /another active turn/);
    b.endTurn();

    await c.beginTurn();
    expect(c.pid, "a later turn entry keeps it").toBe(markedPid);
    const d = await supervisor.acquire();
    expect(d.pid, "a later acquisition keeps it").toBe(markedPid);
    expect(alive(markedPid)).toBe(true);
    c.endTurn();
    expect(alive(markedPid), "still kept while A is active").toBe(true);

    a.endTurn();
    await c.beginTurn();
    expect(c.pid, "replaced once no other turn is on it").not.toBe(markedPid);
    expect(alive(markedPid)).toBe(false);
    c.endTurn();
    for (const lease of [a, b, c, d]) lease.release();
  }, 20_000);

  // A killed server resets the stream before its process is reaped: the
  // transport maps that to the stop text too (task e68394c4).
  it("fails an in-flight turn in member words when its server dies, and the next turn completes", async () => {
    const path = await root();
    const provider = heldProvider();
    const supervisor = makeSupervisor(path, gateConfig(provider.mock));
    const transport = new OpenCodeTransport({
      cwd: path,
      model: "gate/gate-model",
      supervisor,
      systemPrompt: "Test.",
    });
    try {
      const inFlight = sendTurn(transport);
      // The provider sees the prompt only after the stream is open.
      await provider.requested();
      const deadPid = await recordedPid(supervisor);
      process.kill(deadPid, "SIGKILL");

      expect(await inFlight).toMatchObject({
        status: "failed",
        error: OPENCODE_SERVER_STOPPED_FAILURE,
        engineDied: true,
      });
      provider.release();
      expect((await sendTurn(transport)).status).toBe("completed");
      expect(await recordedPid(supervisor)).not.toBe(deadPid);
    } finally {
      provider.release();
      transport.close();
    }
  }, 60_000);

  // Task 439afbc8: one turn's silent stream marked the shared server after its
  // prompt, and the next acquire replaced it under every other turn.
  it("keeps the shared server and another agent's turn when one turn's stream goes silent on a server that answers", async () => {
    const path = await root();
    const provider = heldProvider();
    const supervisor = makeSupervisor(path, gateConfig(provider.mock));
    const silentFolder = join(path, "silent");
    const otherFolder = join(path, "other");
    await mkdir(silentFolder);
    await mkdir(otherFolder);
    // The silent turn's deadlines move only when the test fires them. Its
    // polls of the plugin list (250 ms) run on the real clock.
    const timers = new Map<number, { callback: () => void; ms?: number }>();
    const polls = new Map<number, ReturnType<typeof setTimeout>>();
    let nextTimer = 1;
    const clock = {
      setTimeout: (callback: () => void, ms?: number) => {
        const timer = nextTimer++;
        if ((ms ?? 0) < 1000)
          polls.set(
            timer,
            setTimeout(() => {
              polls.delete(timer);
              callback();
            }, ms),
          );
        else timers.set(timer, { callback, ms });
        return timer;
      },
      clearTimeout: (timer: unknown) => {
        timers.delete(timer as number);
        clearTimeout(polls.get(timer as number));
        polls.delete(timer as number);
      },
    };
    const silent = new OpenCodeTransport({
      cwd: silentFolder,
      model: "gate/gate-model",
      supervisor,
      systemPrompt: "Test.",
      deadlineScheduler: clock,
    });
    const other = new OpenCodeTransport({
      cwd: otherFolder,
      model: "gate/gate-model",
      supervisor,
      systemPrompt: "Test.",
    });
    // The silent turn's event stream stops passing frames on; the server and
    // its other streams go on. 2.1.4 has one stream for every folder, so the
    // silent turn opens the first one before the other turn starts.
    let silenced = false;
    let streams = 0;
    const originalFetch = globalThis.fetch;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const response = await originalFetch(input, init);
      if (url.pathname !== "/api/event" || ++streams > 1 || !response.body)
        return response;
      const source = response.body.getReader();
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            const read = await source.read();
            if (silenced) return new Promise<void>(() => {});
            if (read.done) controller.close();
            else controller.enqueue(read.value);
          },
          cancel: () => source.cancel(),
        }),
        { headers: response.headers },
      );
    }) as typeof fetch);
    try {
      const silentTurn = sendTurn(silent);
      while (streams < 1) await Bun.sleep(25);
      const otherTurn = sendTurn(other);
      while (provider.prompts() < 2) await Bun.sleep(25);
      const pid = await recordedPid(supervisor);
      silenced = true;
      // Firing the silent turn's one stream deadline starts the recovery,
      // whose own bounds stay pending. Its progress check (T9) waits too.
      const deadlines = [...timers].filter(
        ([, timer]) => timer.ms === OPENCODE_EVENT_STREAM_DEADLINE_MS,
      );
      expect(deadlines).toHaveLength(1);
      const [[deadline, { callback: missed }]] = deadlines;
      timers.delete(deadline);
      missed();
      // The other turn's stream, then the silent turn's new one.
      while (streams < 3) await Bun.sleep(25);
      // Any agent's next acquire replaced a marked server.
      const next = await supervisor.acquire();
      expect(next.pid).toBe(pid);
      next.release();
      provider.release();
      expect(await within(otherTurn, 30_000)).toMatchObject({
        status: "completed",
      });
      expect(await within(silentTurn, 30_000)).toMatchObject({
        status: "completed",
      });
      expect(await recordedPid(supervisor)).toBe(pid);
      expect(alive(pid)).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      provider.release();
      silent.close();
      other.close();
    }
  }, 60_000);

  // Wall-clock deadline proofs against the real server run in the live tier;
  // default runs cover the deadline with a driven clock (transport-failure).
  // A healthy turn can be silent up to one heartbeat (10 s), so a shorter
  // test deadline would fail the turn on the replacement server.
  const TEST_DEADLINE_MS = 15_000;
  it.skipIf(!LIVE)(
    "fails a turn on a server frozen mid-turn at the deadline, and the next turn replaces the server",
    async () => {
      const path = await root();
      const provider = heldProvider();
      const supervisor = makeSupervisor(path, gateConfig(provider.mock));
      const transport = new OpenCodeTransport({
        cwd: path,
        model: "gate/gate-model",
        supervisor,
        systemPrompt: "Test.",
        eventStreamDeadlineMs: TEST_DEADLINE_MS,
      });
      let frozenPid: number | undefined;
      try {
        const inFlight = sendTurn(transport);
        // The provider sees the prompt only after the stream is open.
        await provider.requested();
        const busy = await freezeBusy(supervisor);
        frozenPid = busy.pid;
        expect(busy.stopped, "the frozen server does not answer").toBe(true);

        expect(await within(inFlight, 40_000)).toMatchObject({
          status: "failed",
          error: OPENCODE_SERVER_UNRESPONSIVE_FAILURE,
        });
        provider.release();
        expect(await within(sendTurn(transport), 40_000)).toMatchObject({
          status: "completed",
        });
        expect(await recordedPid(supervisor)).not.toBe(frozenPid);
        expect(alive(frozenPid)).toBe(false);
      } finally {
        provider.release();
        transport.close();
        if (frozenPid !== undefined && alive(frozenPid))
          process.kill(frozenPid, "SIGKILL");
      }
    },
    150_000,
  );

  it.skipIf(!LIVE)(
    "recovers a retained turn on a server frozen before the turn onto a replacement, before its prompt",
    async () => {
      const path = await root();
      const provider = heldProvider();
      provider.release();
      const supervisor = makeSupervisor(path, gateConfig(provider.mock));
      const transport = new OpenCodeTransport({
        cwd: path,
        model: "gate/gate-model",
        supervisor,
        systemPrompt: "Test.",
        eventStreamDeadlineMs: TEST_DEADLINE_MS,
      });
      let frozenPid: number | undefined;
      try {
        expect((await sendTurn(transport)).status).toBe("completed");
        const busy = await freezeBusy(supervisor);
        frozenPid = busy.pid;
        expect(busy.stopped, "the frozen server does not answer").toBe(true);

        expect(await within(sendTurn(transport), 60_000)).toMatchObject({
          status: "completed",
        });
        expect(await recordedPid(supervisor)).not.toBe(frozenPid);
        expect(alive(frozenPid)).toBe(false);
      } finally {
        transport.close();
        if (frozenPid !== undefined && alive(frozenPid))
          process.kill(frozenPid, "SIGKILL");
      }
    },
    150_000,
  );

  // The deadline must never fail a healthy turn that shows no output: OpenCode
  // keeps sending heartbeats while a tool runs silently.
  it.skipIf(!LIVE)(
    "keeps a turn alive through a silent 90 s tool call under the default deadline",
    async () => {
      const path = await root();
      const provider = heldProvider("sleep 90");
      const supervisor = makeSupervisor(path, gateConfig(provider.mock));
      // The non-asking agent: the transport allows the shell ask itself.
      const transport = new OpenCodeTransport({
        cwd: path,
        model: "gate/gate-model",
        supervisor,
        systemPrompt: "Test.",
        agent: OPENCODE_INTERACTIVE_BYPASS_AGENT,
      });
      try {
        const started = performance.now();
        const completion = await sendTurn(transport);
        expect(completion.status).toBe("completed");
        expect(performance.now() - started).toBeGreaterThan(90_000);
      } finally {
        transport.close();
      }
    },
    150_000,
  );
});
