// BackendSession.startEarly on OpenCode (task b8ae3a53): the shared server
// starts with no turn, and the first send runs as ever. The office's part is in
// server/test-support/call-wake.di.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { createOpenCodeBackend } from "./adapter.ts";
import {
  FAKE_CWD,
  FAKE_SESSION,
  fakeOpenCode,
  fakeSupervisor,
  fixtureTurn,
  settleUntil,
  type FakeLeaseOptions,
} from "./fake-opencode-v2.ts";
import {
  cleanups,
  closeTransports,
  kinds,
  until,
} from "./transport-fixture.ts";
import type { NormalizedEvent } from "../types.ts";

afterEach(closeTransports);

function asleep(options: FakeLeaseOptions = {}) {
  const fake = fakeOpenCode({ turns: [fixtureTurn("text-reasoning")] });
  cleanups.push(fake.restore);
  const lease = fakeSupervisor(options);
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
  cleanups.push(() => session.close());
  const events: NormalizedEvent[] = [];
  void (async () => {
    for await (const event of session.stream()) events.push(event);
  })();
  const use = () => ({
    acquires: lease.acquires(),
    settles: lease.settles(),
    turns: lease.turnsBegun(),
    releases: lease.releases(),
  });
  const prompts = () => fake.calls("POST", /\/prompt$/).length;
  const firstWords = async () => {
    await session.send("hello");
    await until(() => kinds(events, "turn_completed").length > 0);
    expect(kinds(events, "turn_completed")).toMatchObject([
      { status: "completed" },
    ]);
    expect(prompts()).toBe(1);
  };
  return { session, events, use, prompts, firstWords };
}

describe("the early start of an OpenCode session", () => {
  // settles: the hold of the start ends, or a server that a saved setting
  // replaces waits for it.
  it("starts the server with no turn, and the first words use that start", async () => {
    const h = asleep();
    h.session.startEarly!();
    await until(() => h.use().settles > 0);
    expect(h.use()).toEqual({ acquires: 1, settles: 1, turns: 0, releases: 0 });
    expect(h.prompts()).toBe(0);
    await h.firstWords();
    expect(h.use()).toMatchObject({ acquires: 1, turns: 1 });
    h.session.close();
    expect(h.use().releases).toBe(1);
  });

  it("shares its start with first words that come during it", async () => {
    const gate = Promise.withResolvers<void>();
    const h = asleep({ acquireGate: () => gate.promise });
    h.session.startEarly!();
    const answered = h.firstWords();
    await settleUntil(() => h.use().acquires > 1, 20);
    expect(h.use()).toMatchObject({ acquires: 1, turns: 0 });
    gate.resolve();
    await answered;
    expect(h.use()).toMatchObject({ acquires: 1, settles: 1, turns: 1 });
  });

  it("says nothing when it fails, and the first words start the server", async () => {
    let fails = true;
    const h = asleep({
      acquireGate: async () => {
        if (fails) throw new Error("no server");
      },
    });
    h.session.startEarly!();
    await settleUntil(() => h.events.length > 0, 20);
    expect(h.use().acquires).toBe(1);
    expect(h.events).toEqual([]);
    fails = false;
    await h.firstWords();
    expect(h.use()).toMatchObject({ acquires: 2, turns: 1 });
  });

  it("keeps no hold on the server when the session closes during it", async () => {
    const gate = Promise.withResolvers<void>();
    const h = asleep({ acquireGate: () => gate.promise });
    h.session.startEarly!();
    await settleUntil(() => h.use().acquires > 0);
    h.session.close();
    gate.resolve();
    await until(() => h.use().releases > 0);
    expect(h.use()).toEqual({ acquires: 1, settles: 0, turns: 0, releases: 1 });
  });
});
