// agents.abort from an agent token (task f4452169). Every agent may stop an
// agent in its manager's rooms (task 9d6ea9e9; the refusal outside them is
// message-outside-rooms.test.ts); such a stop shares the steer window (3 per
// minute per receiver) and leaves the receiver a one-time note on its next
// turn, so the backend's "interrupted by user" text is not read as a member
// decision. Members keep the operator path: no limit, no note.
//
// Morgan, an office owner, manages every agent here, so each agent reaches
// every room.
//
// Zero LLM: parkingBackend parks each turn in "thinking" until it is stopped.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { AGENT_STOP_NOTE, BACKEND_STOP_NOTE } from "../agent-manager.ts";
import type { AgentInfo } from "../../shared/types.ts";

let server: TestServer | null = null;

let ownerSeed: { rawSessionId: string } | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
  ownerSeed = null;
});

async function ensureOwner(srv: TestServer): Promise<{ rawSessionId: string }> {
  ownerSeed ??= await srv.seedOwner("Morgan");
  return ownerSeed;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Durable sessions: a stop replaces the session, and only a resumable one
// continues the conversation the notice explains. A lost one starts a fresh
// conversation, where the conversation reset drops the notice.
function parkingBackend(): FakeBackend {
  return new FakeBackend({
    storedSessionState: "durable",
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
  });
}

async function waitUntil(
  pred: () => boolean,
  timeoutMs = 3000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

function agentOf(srv: TestServer, id: string): AgentInfo {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === id);
  if (!a) throw new Error(`agent ${id} not found`);
  return a;
}

async function spawnAgent(
  srv: TestServer,
  name: string,
  roomId: string,
): Promise<AgentInfo> {
  await ensureOwner(srv);
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    "Morgan",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// Every prompt the backend received for this agent, across the sessions an
// abort replaces.
function sentTexts(srv: TestServer, agentId: string): string[] {
  return srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));
}

async function post(
  srv: TestServer,
  path: string,
  auth: { bearer?: string; rawSessionId?: string },
  body: unknown = {},
): Promise<{ status: number; code?: string; body: unknown }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (auth.bearer) headers["Authorization"] = `Bearer ${auth.bearer}`;
  const res = await srv.http(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    rawSessionId: auth.rawSessionId,
  });
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return {
    status: res.status,
    code: (parsed as { error?: { code?: string } } | null)?.error?.code,
    body: parsed,
  };
}

const abortAs = (srv: TestServer, targetId: string, senderId: string) =>
  post(srv, `/api/agents/${targetId}/abort`, {
    bearer: getAgentTokenRaw(senderId)!,
  });

// Starts a parked turn on `targetId` with a message from `senderId`.
async function startTurn(
  srv: TestServer,
  targetId: string,
  senderId: string,
  text: string,
): Promise<void> {
  const r = await post(
    srv,
    `/api/agents/${targetId}/messages`,
    { bearer: getAgentTokenRaw(senderId)! },
    { text },
  );
  expect(r.status).toBe(200);
  await waitUntil(
    () => agentOf(srv, targetId).state === "thinking",
    3000,
    `turn "${text}" running`,
  );
}

describe("agents.abort from an ordinary agent", () => {
  it("from an owner's agent, stops a busy agent in another room", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const r2 = server.agentManager.createRoom("Elsewhere");
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r2);
    await startTurn(server, target.id, stopper.id, "work");

    const r = await abortAs(server, target.id, stopper.id);
    expect(r.status).toBe(204);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
      3000,
      "target stopped",
    );
  });

  it("denies a permission prompt the target is parked on, as an operator's stop does", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);
    await startTurn(server, target.id, stopper.id, "run something");
    server.fakeBackend.sessionForAgent(target.id)!.push({
      kind: "approval_request",
      approvalId: "ap-1",
      toolName: "Bash",
      input: { command: "ls" },
    });
    await waitUntil(
      () => agentOf(server!, target.id).pendingPrompt === "permission",
      3000,
      "target parked on a permission prompt",
    );

    const r = await abortAs(server, target.id, stopper.id);
    expect(r.status).toBe(204);
    const approvals = server.fakeBackend.sessions
      .filter((s) => s.opts.agentId === target.id)
      .flatMap((s) => s.approvals);
    expect(approvals.map((a) => a.decision.kind)).toEqual(["deny"]);
    expect(agentOf(server, target.id).pendingPrompt).toBe(null);
  });
});

describe("agents.abort rate limit for agent callers", () => {
  it("refuses the fourth stop of one receiver inside the window with 429; a stop that found nothing does not count", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);

    for (let i = 0; i < 3; i++) {
      const idle = await abortAs(server, target.id, stopper.id);
      expect(idle.code).toBe("nothing_to_abort");
    }
    const outcomes: (number | string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      await startTurn(server, target.id, stopper.id, `turn-${i}`);
      const r = await abortAs(server, target.id, stopper.id);
      outcomes.push(r.status === 204 ? 204 : r.code);
    }
    expect(outcomes).toEqual([204, 204, 204, "rate_limited"]);
    // The refused stop interrupted nothing.
    expect(agentOf(server, target.id).state).toBe("thinking");
  });

  it("shares the window with steers", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);

    await startTurn(server, target.id, stopper.id, "kickoff");
    for (let i = 0; i < 3; i++) {
      // Each steer cuts a parked turn and starts the next one.
      await waitUntil(
        () =>
          agentOf(server!, target.id).state === "thinking" &&
          agentOf(server!, target.id).queue.length === 0,
        3000,
        `turn before steer ${i}`,
      );
      const s = await post(
        server,
        `/api/agents/${target.id}/messages`,
        { bearer: getAgentTokenRaw(stopper.id)! },
        { text: `steer-${i}`, steer: true },
      );
      expect((s.body as { steered?: boolean }).steered).toBe(true);
    }
    await waitUntil(
      () => agentOf(server!, target.id).state === "thinking",
      3000,
      "turn after the steers",
    );
    const r = await abortAs(server, target.id, stopper.id);
    expect(r.status).toBe(429);
    expect(r.code).toBe("rate_limited");
  });

  // abort() sets its in-flight flag synchronously, so calls made in one tick
  // join the first: deterministic without timing.
  it("counts stops that join one in flight once", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);

    await startTurn(server, target.id, stopper.id, "turn-0");
    const joined = await Promise.all([
      server.agentManager.abortByAgent(target.id),
      server.agentManager.abortByAgent(target.id),
      server.agentManager.abortByAgent(target.id),
    ]);
    expect(joined.map((r) => r.ok)).toEqual([true, true, true]);

    // One slot spent above, so two more fit and the third is refused.
    const outcomes: (number | string | undefined)[] = [];
    for (let i = 1; i <= 3; i++) {
      await startTurn(server, target.id, stopper.id, `turn-${i}`);
      const r = await abortAs(server, target.id, stopper.id);
      outcomes.push(r.status === 204 ? 204 : r.code);
    }
    expect(outcomes).toEqual([204, 204, "rate_limited"]);
  });

  it("does not limit a member", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await ensureOwner(server);
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const sender = await spawnAgent(server, "Sender", r1.id);

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      await startTurn(server, target.id, sender.id, `turn-${i}`);
      const r = await post(server, `/api/agents/${target.id}/abort`, {
        rawSessionId: owner.rawSessionId,
      });
      statuses.push(r.status);
    }
    expect(statuses).toEqual([204, 204, 204, 204]);
  });
});

describe("the stop notice", () => {
  it("rides the target's next turn once after an agent's stop", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);
    await startTurn(server, target.id, stopper.id, "first");
    expect((await abortAs(server, target.id, stopper.id)).status).toBe(204);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
    );

    await startTurn(server, target.id, stopper.id, "second");
    expect((await abortAs(server, target.id, stopper.id)).status).toBe(204);
    // A member's stop arms nothing, so the third turn carries no notice even
    // though its predecessor was stopped.
    const owner = await ensureOwner(server);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
    );
    await startTurn(server, target.id, stopper.id, "third");
    expect(
      (
        await post(server, `/api/agents/${target.id}/abort`, {
          rawSessionId: owner.rawSessionId,
        })
      ).status,
    ).toBe(204);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
    );
    await startTurn(server, target.id, stopper.id, "fourth");

    const texts = sentTexts(server, target.id);
    const turn = (marker: string) => texts.find((t) => t.includes(marker))!;
    expect(turn("first")).not.toContain(AGENT_STOP_NOTE);
    expect(turn("second")).toContain(AGENT_STOP_NOTE);
    expect(turn("third")).toContain(AGENT_STOP_NOTE);
    expect(turn("fourth")).not.toContain(AGENT_STOP_NOTE);
  });

  it("keeps a member's stop unattributed when an agent joins it", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);
    await startTurn(server, target.id, stopper.id, "first");

    // The member's stop starts first; the agent's call joins it.
    const [member, agent] = await Promise.all([
      server.agentManager.abort(target.id),
      server.agentManager.abortByAgent(target.id),
    ]);
    expect(member.ok).toBe(true);
    expect(agent.ok).toBe(true);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
    );
    await startTurn(server, target.id, stopper.id, "second");
    const second = sentTexts(server, target.id).find((t) =>
      t.includes("second"),
    )!;
    expect(second).not.toContain(AGENT_STOP_NOTE);

    // The joined call spent no slot either: three fresh stops all land.
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) await startTurn(server, target.id, stopper.id, `more-${i}`);
      statuses.push((await abortAs(server, target.id, stopper.id)).status);
    }
    expect(statuses).toEqual([204, 204, 204]);
  });

  // Stops that find nothing never run abort()'s in-flight path, so both calls
  // arm before either answers. They may neither leave a note behind nor clear
  // a real one.
  it("concurrent stops that found nothing leave no note, and keep a real one", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);
    const nothingTwice = async () => {
      const results = await Promise.all([
        server!.agentManager.abortByAgent(target.id),
        server!.agentManager.abortByAgent(target.id),
      ]);
      expect(results.map((r) => (r.ok ? "ok" : r.code))).toEqual([
        "nothing_to_abort",
        "nothing_to_abort",
      ]);
    };
    const sentFor = (marker: string) =>
      sentTexts(server!, target.id).find((t) => t.includes(marker))!;

    await nothingTwice();
    await startTurn(server, target.id, stopper.id, "first");
    expect(sentFor("first")).not.toContain(AGENT_STOP_NOTE);

    expect((await abortAs(server, target.id, stopper.id)).status).toBe(204);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
    );
    await nothingTwice();
    await startTurn(server, target.id, stopper.id, "second");
    expect(sentFor("second")).toContain(AGENT_STOP_NOTE);
  });

  it("rides the flush a stop starts when messages were queued", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const stopper = await spawnAgent(server, "Stopper", r1.id);
    await startTurn(server, target.id, stopper.id, "first");
    const queued = await post(
      server,
      `/api/agents/${target.id}/messages`,
      { bearer: getAgentTokenRaw(stopper.id)! },
      { text: "waiting-in-queue" },
    );
    expect((queued.body as { queued?: boolean }).queued).toBe(true);

    expect((await abortAs(server, target.id, stopper.id)).status).toBe(204);
    await waitUntil(
      () =>
        sentTexts(server!, target.id).some((t) =>
          t.includes("waiting-in-queue"),
        ),
      3000,
      "queued message flushed",
    );
    const flushed = sentTexts(server, target.id).find((t) =>
      t.includes("waiting-in-queue"),
    )!;
    expect(flushed).toContain(AGENT_STOP_NOTE);
  });
});

// A backend that interrupts the turn in the engine itself (Codex's watchdogs,
// its sign-in short-cut) reports turn_completed.backendStopped: the engine then
// tells the model the user stopped it, and the next turn corrects that.
describe("the stop notice after a backend's own stop", () => {
  // The no-answer watchdog's turn end: the session stays usable and the queue
  // goes next.
  const noAnswerEnd = {
    kind: "turn_completed",
    status: "failed",
    error: "The provider did not answer.",
    providerNoAnswer: true,
    backendStopped: true,
  } as const;

  function sessionOf(srv: TestServer, agentId: string) {
    const s = srv.fakeBackend.sessionForAgent(agentId);
    if (!s) throw new Error(`no session for ${agentId}`);
    return s;
  }

  it("rides the target's next turn once", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const sender = await spawnAgent(server, "Sender", r1.id);
    await startTurn(server, target.id, sender.id, "first");
    sessionOf(server, target.id).push(noAnswerEnd);
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
      3000,
      "backend stop settled",
    );
    await startTurn(server, target.id, sender.id, "second");
    sessionOf(server, target.id).completeTurn();
    await waitUntil(
      () => agentOf(server!, target.id).state === "waiting_for_response",
    );
    await startTurn(server, target.id, sender.id, "third");

    const texts = sentTexts(server, target.id);
    const turn = (marker: string) => texts.find((t) => t.includes(marker))!;
    expect(turn("first")).not.toContain(BACKEND_STOP_NOTE);
    expect(turn("second")).toContain(BACKEND_STOP_NOTE);
    expect(turn("second")).not.toContain(AGENT_STOP_NOTE);
    expect(turn("third")).not.toContain(BACKEND_STOP_NOTE);
  });

  it("rides the flush that delivers the queue after the stop", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const [r1] = server.agentManager.getRooms();
    const target = await spawnAgent(server, "Target", r1.id);
    const sender = await spawnAgent(server, "Sender", r1.id);
    await startTurn(server, target.id, sender.id, "first");
    const queued = await post(
      server,
      `/api/agents/${target.id}/messages`,
      { bearer: getAgentTokenRaw(sender.id)! },
      { text: "waiting-in-queue" },
    );
    expect((queued.body as { queued?: boolean }).queued).toBe(true);

    sessionOf(server, target.id).push(noAnswerEnd);
    await waitUntil(
      () =>
        sentTexts(server!, target.id).some((t) =>
          t.includes("waiting-in-queue"),
        ),
      3000,
      "queued message flushed",
    );
    const flushed = sentTexts(server, target.id).find((t) =>
      t.includes("waiting-in-queue"),
    )!;
    expect(flushed).toContain(BACKEND_STOP_NOTE);
  });

  // A member's or an agent's stop already sent its own interrupt, so the
  // engine's "the user interrupted" note is true for the member and is
  // corrected by AGENT_STOP_NOTE for an agent. A backend stop that ends the
  // same turn while that stop is in flight adds nothing.
  for (const who of ["member", "agent"] as const) {
    it(`a backend stop during a ${who}'s stop leaves that stop's notice`, async () => {
      server = await startTestServer({
        fakeBackend: new FakeBackend({
          storedSessionState: "durable",
          session: {
            abortInPlace: true,
            onSend: (_t, _a, s) =>
              s.push({ kind: "assistant_text", text: "..." }),
          },
        }),
      });
      const [r1] = server.agentManager.getRooms();
      const target = await spawnAgent(server, "Target", r1.id);
      const sender = await spawnAgent(server, "Sender", r1.id);
      await startTurn(server, target.id, sender.id, "first");
      const session = sessionOf(server, target.id);

      const stopping =
        who === "member"
          ? server.agentManager.abort(target.id)
          : server.agentManager.abortByAgent(target.id);
      let stopSettled = false;
      void stopping.then(() => {
        stopSettled = true;
      });
      // The engine took the interrupt; the stop now waits for the turn end.
      await waitUntil(() => session.abortCount === 1, 3000, "interrupt sent");
      expect(stopSettled).toBe(false);
      // The error watchdog ends the same turn before codex answers.
      session.push({
        kind: "turn_completed",
        status: "failed",
        error: "stream broke",
        backendStopped: true,
      });
      expect((await stopping).ok).toBe(true);
      await waitUntil(
        () => agentOf(server!, target.id).state === "waiting_for_response",
      );
      await startTurn(server, target.id, sender.id, "second");

      const second = sentTexts(server, target.id).find((t) =>
        t.includes("second"),
      )!;
      expect(second).not.toContain(BACKEND_STOP_NOTE);
      if (who === "agent") expect(second).toContain(AGENT_STOP_NOTE);
      else expect(second).not.toContain(AGENT_STOP_NOTE);
    });
  }
});
