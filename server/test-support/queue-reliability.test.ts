// Queue reliability bundle (tasks da065287 / 9870b472 / 314ee9fb).
//
// Covers the three delivery-machinery fixes designed with Reviewer6 (see
// internal-docs/queue-reliability-design.md):
//   - da065287 layer 1: pendingTurn waiters ATTACH to the deferred's promise
//     instead of replacing the record (the lost-wakeup class), plus the
//     runConsumer clean-stream-end backstop;
//   - da065287 layer 2: bounded consumer drain in closeAndDrainSession;
//   - da065287 layer 3: the queue watchdog (sweepStuckFlushes) - gentle
//     re-trigger for missed flushes, rate-limited forced recovery for wedged
//     ones (exercised via the _testWedgeFlush seam: once layers 1–2 exist,
//     every wire-constructible wedge is already recovered by those layers
//     themselves, so the forced path is insurance for unknown wedges);
//   - 9870b472: durable per-agent queues (~/.isomux/message-queues.json) -
//     transactional acceptance, boot replay via harness restart(), dedupe
//     across restarts, clear/kill/corrupt-file behavior;
//   - 314ee9fb: wake-vs-swap serialization (the flush wake defers to a
//     mid-drain swap). A human send during a drain waits for the swap too
//     (task 082ab039, session-lifecycle.test.ts "a swap holds the slot"). The
//     setPrivileged pre-send-cancel retry itself is pinned in queue.test.ts.
//
// Seam: the WS/HTTP harness plus the FakeBackend knobs added for this bundle
// (manualSend park/fail, hangOnClose wedge) and the manager's test hooks
// (_testSetConsumerDrainTimeout, _testWedgeFlush, sweepStuckFlushes).
// Zero LLM calls.

import {
  describe,
  it,
  expect,
  afterEach,
  setDefaultTimeout,
  setSystemTime,
  spyOn,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { createOpenCodeBackend } from "../backends/opencode/adapter.ts";
import type { OpenCodeSupervisor } from "../backends/opencode/supervisor.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { blockAtomicFileReplacement } from "./temp-state.ts";
import { formatAgentSenderPrefix } from "../../shared/identity.ts";
import { translatorForLanguage } from "../i18n.ts";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";

// Above a pause of the whole machine, which Bun's 5 s case limit counts too.
// A hang still ends sooner, at the limit of its own wait.
setDefaultTimeout(20_000);

let server: TestServer | null = null;
const realClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;

afterEach(async () => {
  await server?.stop();
  server = null;
  if (realClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = realClaudeConfigDir;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The limit counts polls, not clock time. A test machine can stop as a whole
// for seconds, and a clock limit then ends before the code under test ran.
// Here such a pause costs one poll. On a slow machine the limit takes longer
// than timeoutMs, so it cannot prove that something came before a server timer.
const POLL_MS = 10;
async function waitUntil(
  pred: () => boolean,
  timeoutMs = 3000,
  label = "condition",
): Promise<void> {
  for (let waited = 0; ; waited += POLL_MS) {
    if (pred()) return;
    if (waited >= timeoutMs) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(POLL_MS);
  }
}

function agentOf(srv: TestServer, id: string): AgentInfo {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === id);
  if (!a) throw new Error(`agent ${id} not found`);
  return a;
}

function queueOf(srv: TestServer, id: string): AgentInfo["queue"] {
  return agentOf(srv, id).queue;
}

function stateOf(srv: TestServer, id: string): string {
  return agentOf(srv, id).state;
}

function sessionsFor(srv: TestServer, id: string): FakeSession[] {
  return srv.fakeBackend.sessions.filter((s) => s.opts.agentId === id);
}

// Count of individual sends (across all of the agent's sessions) whose text
// contains `needle` - the exactly-once delivery assertion.
function deliveryCount(srv: TestServer, id: string, needle: string): number {
  return sessionsFor(srv, id).reduce(
    (n, s) => n + s.sent.filter((m) => m.text.includes(needle)).length,
    0,
  );
}

// `manager`: the member who manages the agent. A sender whose manager cannot
// reach the receiver's room (none at all, too) gets the outside-rooms notice
// (task 9d6ea9e9).
async function spawnAgent(
  srv: TestServer,
  name: string,
  roomId: string,
  agentType: AgentInfo["agentType"] = "claude",
  manager?: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    agentType === "opencode" ? "gate/gate-model" : undefined,
    undefined,
    manager,
    agentType,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

async function postAgentMessage(
  srv: TestServer,
  receiverId: string,
  senderId: string,
  text: string,
  clientMessageId?: string,
): Promise<{
  status: number;
  body: { messageId?: string; error?: { code: string; message: string } };
}> {
  const payload: Record<string, unknown> = { text };
  if (clientMessageId) payload.clientMessageId = clientMessageId;
  const res = await srv.http(`/api/agents/${receiverId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAgentTokenRaw(senderId)}`,
    },
    body: JSON.stringify(payload),
  });
  return {
    status: res.status,
    body: (await res.json()) as {
      messageId?: string;
      error?: { code: string; message: string };
    },
  };
}

async function sendHuman(
  srv: TestServer,
  rawSessionId: string,
  agentId: string,
  text: string,
): Promise<void> {
  const res = await srv.http(`/api/agents/${agentId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    rawSessionId,
  });
  if (res.status >= 400) throw new Error(`sendHuman -> ${res.status}`);
}

async function userMut(
  srv: TestServer,
  rawSessionId: string,
  method: string,
  path: string,
): Promise<void> {
  const res = await srv.http(path, { method, rawSessionId });
  if (res.status >= 400)
    throw new Error(`userMut ${method} ${path} -> ${res.status}`);
}

function logEntriesFor(sock: TestSocket, agentId: string): LogEntry[] {
  const out: LogEntry[] = [];
  for (const m of sock.messages) {
    const msg = m as { type?: string; entry?: LogEntry };
    if (msg.type === "log_entry" && msg.entry?.agentId === agentId)
      out.push(msg.entry);
  }
  return out;
}

// The durable store as persisted on disk.
function queueFile(
  srv: TestServer,
): Record<
  string,
  { queue?: { text?: string }[]; dedupe?: Record<string, number> }
> {
  const path = join(srv.stateRoot, "message-queues.json");
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf-8"));
}

function stubClaudeSession(srv: TestServer, sessionId: string): void {
  const configDir = join(srv.stateRoot, "claude-config");
  process.env.CLAUDE_CONFIG_DIR = configDir;
  const projectDir = join(
    configDir,
    "projects",
    srv.stateRoot.replace(/[^a-zA-Z0-9-]/g, "-"),
  );
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, `${sessionId}.jsonl`), "");
  srv.fakeBackend.setStoredSessionState(sessionId, "durable");
}

const hotAbortTimedOut = translatorForLanguage("en").t(
  "systemEntries.codexInterruptFallback",
);
const freshSession = translatorForLanguage("en").t(
  "systemEntries.sessionNotResumable",
);
const deliveryStalled = translatorForLanguage("en").t(
  "systemEntries.deliveryStalled",
);

// The busy-turn watchdog acts only on a turn that has been quiet for its
// deadline (minutes). A clock jump of a day passes that deadline without a
// real wait; the clock is back before the next polling await. A recovery
// inside the jump stamps its cooldown a day ahead, so a second sweep in the
// same test meets that cooldown.
async function aDayLater<T>(run: () => Promise<T>): Promise<T> {
  setSystemTime(new Date(Date.now() + 24 * 60 * 60_000));
  try {
    return await run();
  } finally {
    setSystemTime();
  }
}

// A backend that parks each turn in "thinking" on send (no turn_completed).
function parkingBackend(extra?: {
  manualSend?: boolean;
  hangOnClose?: boolean;
  abortInPlace?: boolean;
}): FakeBackend {
  return new FakeBackend({
    storedSessionState: "missing",
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
      ...extra,
    },
  });
}

// ---------------------------------------------------------------------------
// da065287 layer 1 - attach semantics + clean-stream-end backstop
// ---------------------------------------------------------------------------

describe("queue reliability: pendingTurn attach + stream-end backstop (da065287 L1)", () => {
  // The stream ends cleanly, mid-turn, with no error event - the case that
  // used to strand `await turn` forever and keep a dead session pointer.
  // The engine never saved the kickoff turn (the session is "missing"), so
  // the recovery starts a fresh session and sends the kickoff again at the
  // head of the queue.
  async function streamEndMidTurn(srv: TestServer) {
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const a = await spawnAgent(srv, "Receiver", room.id, "codex");
    const sender = await spawnAgent(srv, "Sender", room.id);
    const sock = await srv.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");

    await sendHuman(srv, owner.rawSessionId, a.id, "kickoff");
    const s1 = srv.fakeBackend.sessionForAgent(a.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "kickoff sent");
    await postAgentMessage(srv, a.id, sender.id, "queued-later");
    await waitUntil(() => queueOf(srv, a.id).length === 1, 3000, "q=1");

    s1.endStream();
    await waitUntil(() => stateOf(srv, a.id) === "error", 3000, "error state");
    // The dead session pointer was released (dormant tracks session ===
    // null), and nothing was delivered: no replacement turn raced the dying
    // caller. Read at once: the failed turn's recovery waits
    // RESTART_WAKE_CLEAR_DELAY_MS.
    expect(agentOf(srv, a.id).dormant).toBe(true);
    expect(deliveryCount(srv, a.id, "queued-later")).toBe(0);
    expect(queueOf(srv, a.id).length).toBe(1);
    expect(queueFile(srv)[a.id]?.queue?.length).toBe(1); // still durable
    const errors = () =>
      logEntriesFor(sock, a.id).filter((e) => e.kind === "error");
    return { owner, a, s1, errors };
  }

  // One line, in the shared death wording, carrying the raw text: the
  // owning caller's catch does not add the rejection as a second error, and
  // no superseded or flush error follows anywhere in the flow.
  function expectOnlyTheDeathLine(errors: LogEntry[]) {
    expect(errors).toHaveLength(1);
    expect(errors[0].content).toBe(
      translatorForLanguage("en").t(
        "systemEntries.backendFailure.stoppedDuringTurn",
      ),
    );
    expect(typeof errors[0].metadata?.backendFailureRaw).toBe("string");
  }

  it("mid-turn clean stream end fails the turn and releases the dead session; no replacement turn races the dying caller, and the queue delivers with no new message", async () => {
    // Review-pinned (final code review, blockers 2 + 3): the stream-end
    // backstop must NOT synchronously flip state when a pendingTurn existed -
    // that would fire the queue trigger and could start a replacement turn
    // before the rejected caller's catch runs (which would then stamp
    // state=error over the live replacement). The queued item stays durable
    // until the recovery, and delivers exactly once. Since task 394d8430 the
    // failed turn starts that recovery itself.
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const { a, s1, errors } = await streamEndMidTurn(server);

    await waitUntil(
      () => sessionsFor(server!, a.id).length === 2,
      3000,
      "recovered with no new message",
    );
    const s2 = server.fakeBackend.sessionForAgent(a.id)!;
    expect(s2).not.toBe(s1);
    await waitUntil(() => s2.sent.length === 1, 3000, "first send");
    // The fresh session's first send carries the kickoff, then the queued
    // item, and no second turn starts beside it.
    const first = s2.sent[0].text;
    expect(first.indexOf("kickoff")).toBeGreaterThanOrEqual(0);
    expect(first.indexOf("kickoff")).toBeLessThan(
      first.indexOf("queued-later"),
    );
    await sleep(150);
    expect(s2.sent).toHaveLength(1);

    s2.completeTurn();
    await waitUntil(() => queueOf(server!, a.id).length === 0, 3000, "drained");
    await sleep(150);
    // Each delivered once: s1 had the kickoff, s2 has it again.
    expect(deliveryCount(server, a.id, "kickoff")).toBe(2);
    expect(deliveryCount(server, a.id, "queued-later")).toBe(1);
    expect(sessionsFor(server, a.id)).toHaveLength(2);
    expectOnlyTheDeathLine(errors());
  });

  it("mid-turn clean stream end: a member message inside the recovery's wait recovers once, behind what already waited", async () => {
    // The recovery wake must PRESERVE the caller's claimed busy state -
    // flipping to waiting_for_response with a durable queue present used to
    // race a queue flush into the revive turn's pre-send window (bogus
    // "Superseded by a new turn." flush error, two concurrent sends). The
    // revive waits behind the resent kickoff and the item already queued
    // (task b94dfd25 2b-ii). The failed turn's own recovery, due a second
    // after the stream end, finds the agent recovered and adds nothing.
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const { owner, a, s1, errors } = await streamEndMidTurn(server);

    await sendHuman(server, owner.rawSessionId, a.id, "revive");
    await waitUntil(
      () => deliveryCount(server!, a.id, "revive") === 1,
      3000,
      "revive delivered",
    );
    const s2 = server.fakeBackend.sessionForAgent(a.id)!;
    expect(s2).not.toBe(s1);
    expect(s2.sent).toHaveLength(1);
    const first = s2.sent[0].text;
    expect(first.indexOf("kickoff")).toBeGreaterThanOrEqual(0);
    expect(first.indexOf("kickoff")).toBeLessThan(
      first.indexOf("queued-later"),
    );
    expect(first.indexOf("queued-later")).toBeLessThan(first.indexOf("revive"));
    // Past the failed turn's recovery: nothing else is sent, no other session.
    await waitUntil(() => errors().length === 1, 3000, "stream-end error");
    await sleep(150);
    expect(s2.sent).toHaveLength(1);
    expect(sessionsFor(server, a.id)).toHaveLength(2);

    s2.completeTurn();
    await waitUntil(() => queueOf(server!, a.id).length === 0, 3000, "drained");
    await sleep(150);
    expect(deliveryCount(server, a.id, "kickoff")).toBe(2);
    expect(deliveryCount(server, a.id, "queued-later")).toBe(1);
    expect(deliveryCount(server, a.id, "revive")).toBe(1);
    expectOnlyTheDeathLine(errors());
  });

  it("a queued message still delivers promptly when the interrupted turn's send throws (the lost-wakeup interaction)", async () => {
    // The historical wrapper-orphan wedge (see the design doc's root-cause
    // section): pre-fix, a send throw while a waiter had replaced pendingTurn
    // left the wrapper unsettled. With attach semantics the send rejection
    // settles the ONE shared deferred and every attached waiter wakes.
    //
    // Construction: a hot-abortable session that acks abort() but never emits
    // the interrupt's turn_completed, with the kickoff turn parked inside
    // session.send under test control.
    server = await startTestServer({
      fakeBackend: parkingBackend({ manualSend: true, abortInPlace: true }),
    });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    // Codex receiver: any session replacement on the way starts a FRESH
    // session instead of tripping Claude's resume preflight on the fake
    // session id (same rationale as queue.test.ts's send_now test).
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");
    const sender = await spawnAgent(server, "Sender", room.id);
    const sock = await server.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");

    // Kickoff via the agent path: accept-then-flush parks the flush turn
    // inside session.send (manualSend).
    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const s1 = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "kickoff in send window");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );

    // NOTE: with manualSend the kickoff item itself is still queued (the drain
    // runs in onSendAccepted, which fires only when session.send resolves), so
    // the queue holds kickoff + queued-2.
    await postAgentMessage(server, recv.id, sender.id, "queued-2");
    await waitUntil(() => queueOf(server!, recv.id).length === 2, 3000, "q=2");

    // Send-now -> abort() -> tryHotAbort attaches to the in-flight turn.
    await userMut(
      server,
      owner.rawSessionId,
      "POST",
      `/api/agents/${recv.id}/send-now`,
    );
    await sleep(50); // let the abort reach its attach
    // The parked send now throws (backend died taking the interrupt).
    s1.failSends(new Error("send failed during interrupt"));

    // Delivery with no permanent wedge.
    await waitUntil(
      () => deliveryCount(server!, recv.id, "queued-2") === 1,
      4000,
      "queued item delivered promptly",
    );
    // The delivery flush is parked in the new session's manualSend; release it
    // so the drain completes, proving the flush lifecycle is healthy end-to-end.
    const latest = server.fakeBackend.sessionForAgent(recv.id)!;
    latest.releaseSends();
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
    // The send throw woke the abort, not the 7 s hot-abort timeout, the only
    // (partial) rescuer pre-fix. The limit of the delivery wait cannot show
    // this, because slow polls can outlast 7 s. The timeout's own entry comes
    // before the fresh session's, and the socket keeps both conversations.
    const entries = () => logEntriesFor(sock, recv.id).map((e) => e.content);
    await waitUntil(
      () => entries().includes(freshSession),
      3000,
      "fresh session entry",
    );
    expect(entries()).not.toContain(hotAbortTimedOut);
  });
});

// ---------------------------------------------------------------------------
// da065287 layer 2 - bounded consumer drain
// ---------------------------------------------------------------------------

describe("queue reliability: bounded consumer drain (da065287 L2)", () => {
  it("a session whose stream never ends after close() cannot wedge abort/flush; delivery resumes after the drain timeout", async () => {
    server = await startTestServer({
      fakeBackend: parkingBackend({ hangOnClose: true }),
    });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");
    const sender = await spawnAgent(server, "Sender", room.id);
    server.agentManager._testSetConsumerDrainTimeout(300);

    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const s1 = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "kickoff sent");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );

    await postAgentMessage(server, recv.id, sender.id, "queued-2");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");

    // Send-now -> abort -> slow path (canAbortInPlace false) -> the drain
    // parks on the hung stream. Pre-fix this wedged abortPromise (and the
    // flush parked on it) FOREVER; now the 300ms bound lets the whole normal
    // pipeline complete: replacement installs, flush wakes, item delivers.
    await userMut(
      server,
      owner.rawSessionId,
      "POST",
      `/api/agents/${recv.id}/send-now`,
    );

    await waitUntil(
      () => deliveryCount(server!, recv.id, "queued-2") === 1,
      4000,
      "delivered past the wedged drain",
    );
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
    // Exactly once - the wedged old session never received it.
    expect(s1.sent.some((m) => m.text.includes("queued-2"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// da065287 layer 3 - queue watchdog
// ---------------------------------------------------------------------------

describe("queue reliability: activity after a completed turn", () => {
  it("keeps the agent idle and delivers a plain follow-up message", async () => {
    server = await startTestServer({
      fakeBackend: new FakeBackend({
        session: {
          onSend: (_text, _attachments, session) =>
            session.completeTurn({ text: "done" }),
        },
      }),
    });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");

    await sendHuman(server, owner.rawSessionId, recv.id, "first");
    const session = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(
      () => stateOf(server!, recv.id) === "waiting_for_response",
      3000,
      "first turn completed",
    );

    // These model the whole state-deriving late-event class. The measured
    // incident contained tool_call/tool_result; assistant_text and thinking
    // protect beginTurn's early-return invariant for future provider changes.
    session.pushAll([
      { kind: "assistant_text", text: "late text" },
      { kind: "thinking", text: "late thinking" },
      {
        kind: "tool_call",
        toolUseId: "late-tool",
        name: "Bash",
        input: { command: "true" },
      },
      {
        kind: "tool_result",
        toolUseId: "late-tool",
        content: "late result",
      },
    ]);
    await waitUntil(
      () =>
        server!.agentManager
          .getAgentLogs(recv.id)
          .some((entry) => entry.content === "late result"),
      3000,
      "late result preserved",
    );
    await sendHuman(server, owner.rawSessionId, recv.id, "plain follow-up");
    await waitUntil(
      () => deliveryCount(server!, recv.id, "plain follow-up") === 1,
      3000,
      "plain follow-up delivered",
    );
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "plain follow-up queue drained",
    );
    expect(stateOf(server, recv.id)).toBe("waiting_for_response");
    expect(server.agentManager.inFlightTurnForLogs(recv.id)).toBeNull();
  });
});

describe("queue reliability: watchdog (da065287 L3)", () => {
  it("gentle path: a message no trigger flushed is delivered by the sweep", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const sender = await spawnAgent(server, "Sender", room.id);

    // A missed trigger leaves an idle agent with a queued message and no
    // flush coming. The /model pick that answers to the current model used
    // to be the real construction; answering a prompt now flushes
    // (asks lane b1036), so the test strands the message directly.
    server.agentManager._testStrandMessage(recv.id, {
      sender: {
        kind: "agent",
        agentId: sender.id,
        agentName: "Sender",
        roomName: room.name,
      },
      text: "stranded",
    });
    await sleep(150);
    // Stranded: idle, queued, no flush coming.
    expect(queueOf(server, recv.id).length).toBe(1);
    expect(stateOf(server, recv.id)).not.toBe("thinking");

    const acted = await server.agentManager.sweepStuckFlushes(0);
    expect(acted).toBe(1);
    await waitUntil(
      () => deliveryCount(server!, recv.id, "stranded") === 1,
      3000,
      "watchdog delivered",
    );
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
  });

  it("never touches a busy agent (a long turn is not a wedge)", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const sender = await spawnAgent(server, "Sender", room.id);

    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const s1 = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "kickoff sent");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );
    await postAgentMessage(server, recv.id, sender.id, "waiting");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");

    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Thinking past the deadline is observed once per turn, but it is never
      // acted on.
      await aDayLater(async () => {
        expect(await server!.agentManager.sweepStuckFlushes(0)).toBe(0);
        expect(await server!.agentManager.sweepStuckFlushes(0)).toBe(0);
      });
      expect(
        warn.mock.calls.filter(([line]) =>
          String(line).includes("[queue-watchdog] would-act"),
        ),
      ).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
    await sleep(100);
    expect(queueOf(server, recv.id).length).toBe(1);
    expect(s1.sent.length).toBe(1);
  });

  it("does not recover a tool call that is genuinely still running past the deadline", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "claude");
    const sender = await spawnAgent(server, "Sender", room.id);

    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const session = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => session.sent.length === 1, 3000, "kickoff sent");
    session.push({
      kind: "tool_call",
      toolUseId: "still-running",
      name: "Bash",
      input: {},
    });
    await waitUntil(
      () =>
        server!.agentManager.inFlightTurnForLogs(recv.id)?.activeTool?.name ===
        "Bash",
      3000,
      "active tool visible",
    );
    await postAgentMessage(server, recv.id, sender.id, "stay queued");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    const sessionsBefore = sessionsFor(server, recv.id).length;
    expect(
      await aDayLater(() => server!.agentManager.sweepStuckFlushes()),
    ).toBe(0);
    expect(sessionsFor(server, recv.id).length).toBe(sessionsBefore);
    expect(queueOf(server, recv.id).length).toBe(1);
  });

  it("waits for the quiescence deadline and skips an abort already in progress", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "claude");
    const sender = await spawnAgent(server, "Sender", room.id);

    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const session = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => session.sent.length === 1, 3000, "kickoff sent");
    session.push({
      kind: "tool_call",
      toolUseId: "completed",
      name: "Read",
      input: {},
    });
    session.push({
      kind: "tool_result",
      toolUseId: "completed",
      content: "done",
    });
    await waitUntil(
      () =>
        stateOf(server!, recv.id) === "tool_executing" &&
        server!.agentManager.inFlightTurnForLogs(recv.id)?.activeTool === null,
      3000,
      "quiescent tool turn",
    );
    await postAgentMessage(server, recv.id, sender.id, "release me");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    stubClaudeSession(server, session.sessionId);
    const sessionsBefore = sessionsFor(server, recv.id).length;
    const mgr = server.agentManager;
    try {
      // Before the deadline: nothing to do.
      expect(await mgr.sweepStuckFlushes()).toBe(0);
      await aDayLater(async () => {
        mgr._testSetAbortInProgress(recv.id, true);
        expect(await mgr.sweepStuckFlushes()).toBe(0);
        expect(sessionsFor(server!, recv.id).length).toBe(sessionsBefore);
        mgr._testSetAbortInProgress(recv.id, false);
        expect(await mgr.sweepStuckFlushes()).toBe(1);
      });
    } finally {
      mgr._testSetAbortInProgress(recv.id, false);
    }
  });

  it("recovers a quiescent Claude tool turn, clears leaked prior-turn tools, normalizes state, and delivers the queue", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "claude");
    const sender = await spawnAgent(server, "Sender", room.id);
    const sock = await server.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");

    // First turn leaks a tool call, then settles. Per-turn cleanup must remove
    // it so it neither appears in observability nor disables later recovery.
    await sendHuman(server, owner.rawSessionId, recv.id, "first turn");
    const first = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => first.sent.length === 1, 3000, "first sent");
    first.push({
      kind: "tool_call",
      toolUseId: "leaked",
      name: "Bash",
      input: {},
    });
    await waitUntil(
      () =>
        server!.agentManager.inFlightTurnForLogs(recv.id)?.activeTool?.name ===
        "Bash",
      3000,
      "leaked tool visible during its turn",
    );
    first.completeTurn();
    await waitUntil(
      () => stateOf(server!, recv.id) === "waiting_for_response",
      3000,
      "first settled",
    );
    expect(server.agentManager.inFlightTurnForLogs(recv.id)).toBe(null);

    // Second turn reaches the measured wedge shape: formal turn owner, sticky
    // tool_executing state, but the matching result leaves no tool running.
    // The wait below needs the leaked tool gone: it reads the oldest one.
    await sendHuman(server, owner.rawSessionId, recv.id, "second turn");
    await waitUntil(() => first.sent.length === 2, 3000, "second sent");
    first.push({
      kind: "tool_call",
      toolUseId: "completed",
      name: "Read",
      input: {},
    });
    first.push({
      kind: "tool_result",
      toolUseId: "completed",
      content: "done",
    });
    await waitUntil(
      () =>
        stateOf(server!, recv.id) === "tool_executing" &&
        server!.agentManager.inFlightTurnForLogs(recv.id)?.activeTool === null,
      3000,
      "quiescent tool turn",
    );
    await postAgentMessage(server, recv.id, sender.id, "release me");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    stubClaudeSession(server, first.sessionId);

    const beforeSweep = sock.messages.length;
    expect(
      await aDayLater(() => server!.agentManager.sweepStuckFlushes()),
    ).toBe(1);
    await waitUntil(
      () => deliveryCount(server!, recv.id, "release me") === 1,
      3000,
      "busy watchdog delivered",
    );
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
    await waitUntil(
      () =>
        sock.messages.slice(beforeSweep).some((message) => {
          const event = message as {
            type?: string;
            agentId?: string;
            changes?: { state?: string };
          };
          return (
            event.type === "agent_updated" &&
            event.agentId === recv.id &&
            event.changes?.state === "waiting_for_response"
          );
        }),
      3000,
      "queue-idle state emitted",
    );
    expect(
      logEntriesFor(sock, recv.id).some(
        (entry) => entry.content === deliveryStalled,
      ),
    ).toBe(true);
  });

  it("keeps OpenCode observe-only in the busy-turn watchdog", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(
      server,
      "Receiver-opencode",
      room.id,
      "opencode",
    );
    const sender = await spawnAgent(server, "Sender-opencode", room.id);
    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const session = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => session.sent.length === 1, 3000, "kickoff sent");
    session.push({
      kind: "tool_call",
      toolUseId: "done",
      name: "Bash",
      input: {},
    });
    session.push({ kind: "tool_result", toolUseId: "done", content: "ok" });
    await waitUntil(
      () =>
        stateOf(server!, recv.id) === "tool_executing" &&
        server!.agentManager.inFlightTurnForLogs(recv.id)?.activeTool === null,
      3000,
      "Codex signature",
    );
    await postAgentMessage(server, recv.id, sender.id, "stay queued");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    const sessionsBefore = sessionsFor(server, recv.id).length;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(
        await aDayLater(() => server!.agentManager.sweepStuckFlushes()),
      ).toBe(0);
      // The enabling condition: the turn passed the deadline and was observed.
      expect(
        warn.mock.calls.filter(([line]) =>
          String(line).includes("[queue-watchdog] would-act"),
        ),
      ).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
    expect(sessionsFor(server, recv.id).length).toBe(sessionsBefore);
    expect(queueOf(server, recv.id).length).toBe(1);
    // An observation must not spend the cooldown shared by real recovery.
    expect(server.agentManager._testLastForcedRecoveryAt(recv.id)).toBe(0);
  });

  it("surfaces one repair error for a legacy OpenCode tracer without watchdog recovery", async () => {
    const fake = parkingBackend();
    const openCode = createOpenCodeBackend({
      supervisor: {} as OpenCodeSupervisor,
    });
    server = await startTestServer({
      fakeBackend: fake,
      startServer: {
        resolveBackend: (agentType) =>
          agentType === "opencode" ? openCode : fake,
      },
    });
    const room = server.agentManager.getRooms()[0];
    const receiver = await server.agentManager.spawn(
      "Legacy tracer",
      server.workDir,
      "default",
      undefined,
      undefined,
      room.id,
      undefined,
      "opencode/fake",
      undefined,
      undefined,
      "opencode",
    );
    if (!receiver) throw new Error("legacy OpenCode spawn failed");
    const sender = await spawnAgent(server, "Sender", room.id);
    await postAgentMessage(server, receiver.id, sender.id, "wake legacy");
    await waitUntil(
      () =>
        server!.agentManager
          .getAgentLogs(receiver.id)
          .some((entry) =>
            entry.content.includes(
              "Open agent settings and select a connected model",
            ),
          ),
      3000,
      "legacy repair error",
    );
    expect(stateOf(server, receiver.id)).toBe("error");
    expect(
      server.agentManager
        .getAllAgents()
        .some((agent) => agent.id === receiver.id),
    ).toBe(true);
    const errorCount = () =>
      server!.agentManager
        .getAgentLogs(receiver.id)
        .filter((entry) => entry.content.includes("Open agent settings"))
        .length;
    expect(errorCount()).toBe(1);
    expect(await server.agentManager.sweepStuckFlushes(0)).toBe(0);
    expect(await server.agentManager.sweepStuckFlushes(0)).toBe(0);
    expect(errorCount()).toBe(1);
    expect(server.agentManager._testLastForcedRecoveryAt(receiver.id)).toBe(0);
  });

  it("forced path: attempts a session-replacement recovery once, then respects the cooldown (never force-clears flushInProgress)", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    // Codex: forced recovery's auto-resume starts a fresh session (no Claude
    // resume preflight on the fake session id).
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");
    const sender = await spawnAgent(server, "Sender", room.id);
    const sock = await server.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");

    // Simulate an unknown-bug wedge: flushInProgress held with an aged start
    // stamp. (Once L1/L2 exist, every wire-constructible wedge is recovered by
    // those layers themselves; the forced path is insurance for wedges we
    // haven't found, which by definition can't be built via honest machinery.)
    server.agentManager._testWedgeFlush(recv.id, 120_000);
    // The enqueue's own flush kick is gated off by the wedged flag.
    await postAgentMessage(server, recv.id, sender.id, "behind-the-wedge");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    const sessionsBefore = sessionsFor(server, recv.id).length;

    const acted = await server.agentManager.sweepStuckFlushes(0);
    expect(acted).toBe(1);
    // Recovery ATTEMPTED: chat entry + a replacement session. The synthetic
    // wedge has no real zombie flush to settle, so the flag stays held and the
    // queue stays put - the documented honest-terminal residue; delivery is
    // NOT asserted here on purpose. flushInProgress is never force-cleared.
    await waitUntil(
      () =>
        logEntriesFor(sock, recv.id).some((e) => e.content === deliveryStalled),
      3000,
      "recovery surfaced in chat",
    );
    await waitUntil(
      () => sessionsFor(server!, recv.id).length === sessionsBefore + 1,
      3000,
      "session replaced",
    );
    expect(queueOf(server, recv.id).length).toBe(1);

    // Immediate second sweep: cooldown holds - no second replacement, no spam.
    expect(await server.agentManager.sweepStuckFlushes(0)).toBe(0);
    expect(sessionsFor(server, recv.id).length).toBe(sessionsBefore + 1);
  });

  it("loop-breaker: consecutive forced recoveries without a delivered batch suspend auto-recovery and log the loop once", async () => {
    server = await startTestServer({
      fakeBackend: parkingBackend({ manualSend: true }),
    });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");
    const sender = await spawnAgent(server, "Sender", room.id);
    const err = spyOn(console, "error").mockImplementation(() => {});

    await postAgentMessage(server, recv.id, sender.id, "loop-batch");
    const s1 = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "send parked");
    s1.completeTurn();
    await waitUntil(
      () => stateOf(server!, recv.id) === "waiting_for_response",
      3000,
      "idle behind the parked send",
    );

    const loopLines = () =>
      err.mock.calls.filter(([line]) => String(line).includes("delivery loop"))
        .length;

    // The flush stays held while the watchdog keeps replacing the session;
    // without the breaker every cooldown would recover again (the dead-backend
    // shape of the 2026-12-30 20:33Z loop: Birch, Rowan, Captcha Watch, Vega -
    // 53 forced recoveries in 85 min).
    const base = Date.now();
    try {
      for (let i = 1; i <= 3; i++) {
        if (i > 1) setSystemTime(new Date(base + i * 10 * 60_000));
        expect(await server.agentManager.sweepStuckFlushes(0)).toBe(1);
        await waitUntil(
          () => sessionsFor(server!, recv.id).length === i + 1,
          3000,
          `live run ${i} on the replacement`,
        );
        await waitUntil(
          () => stateOf(server!, recv.id) === "waiting_for_response",
          3000,
          `idle after recovery ${i}`,
        );
      }
      // Named once when the streak reached the limit.
      expect(loopLines()).toBe(1);
      const sessionsAfterThree = sessionsFor(server, recv.id).length;
      expect(sessionsAfterThree).toBe(4);

      // Past the cooldown: the breaker refuses to recycle again and does not
      // repeat the loop line every sweep.
      for (let i = 4; i <= 5; i++) {
        setSystemTime(new Date(base + i * 10 * 60_000));
        expect(await server.agentManager.sweepStuckFlushes(0)).toBe(0);
      }
      expect(sessionsFor(server, recv.id).length).toBe(sessionsAfterThree);
      expect(loopLines()).toBe(1);
      // Suspended, not lost: the message is still queued.
      expect(queueOf(server, recv.id).length).toBe(1);
    } finally {
      setSystemTime();
      err.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// 314ee9fb - wake vs. mid-drain swap
// ---------------------------------------------------------------------------

describe("queue reliability: wake vs. swap (314ee9fb gating)", () => {
  it("a message arriving during a swap's blocked drain waits and delivers exactly once into the post-swap session", async () => {
    server = await startTestServer({
      fakeBackend: parkingBackend({ hangOnClose: true }),
    });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");
    const sender = await spawnAgent(server, "Sender", room.id);

    // Agents spawn lazy - give the receiver a LIVE session (kickoff turn,
    // completed) so setPrivileged actually has a session to swap.
    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const s1 = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "kickoff sent");
    s1.completeTurn();
    await waitUntil(
      () => stateOf(server!, recv.id) === "waiting_for_response",
      3000,
      "idle with live session",
    );

    // Out-of-band swap parks on the hung drain (default 15s bound - released
    // manually below, well before it).
    const swapDone = server.agentManager.setPrivileged(recv.id, true);
    await waitUntil(
      () => agentOf(server!, recv.id).sessionSwapping === true,
      3000,
      "swap draining",
    );

    // Inbound message mid-drain: the flush wake DEFERS to the swap (no wake
    // session is installed; the item stays queued).
    await postAgentMessage(server, recv.id, sender.id, "mid-drain");
    await sleep(150);
    expect(queueOf(server, recv.id).length).toBe(1);
    expect(sessionsFor(server, recv.id).length).toBe(2); // kickoff + swap replacement only

    // Release the drain: the swap installs its replacement and its post-swap
    // kick delivers the queued item there - exactly once.
    s1.endStream();
    await swapDone;
    await waitUntil(
      () => deliveryCount(server!, recv.id, "mid-drain") === 1,
      3000,
      "delivered post-swap",
    );
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
    expect(agentOf(server, recv.id).privileged).toBe(true);
    // Into the replacement, never the wedged old session.
    expect(s1.sent.some((m) => m.text.includes("mid-drain"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 9870b472 - durable queues
// ---------------------------------------------------------------------------

describe("queue reliability: durable queues (9870b472)", () => {
  it("acceptance writes the item + dedupe key to disk; the drain empties it", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const sender = await spawnAgent(server, "Sender", room.id);

    await postAgentMessage(server, recv.id, sender.id, "kickoff");
    const s1 = server.fakeBackend.sessionForAgent(recv.id)!;
    await waitUntil(() => s1.sent.length === 1, 3000, "kickoff sent");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );

    await postAgentMessage(server, recv.id, sender.id, "durable-1", "cid-d1");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    const persisted = queueFile(server)[recv.id];
    expect(persisted?.queue?.length).toBe(1);
    expect(persisted?.queue?.[0]?.text).toBe("durable-1");
    // The key is the sender's own (task bffcd461): one sender's
    // clientMessageId never names another sender's or a timer's key.
    expect(Object.keys(persisted?.dedupe ?? {})).toEqual([
      `agent:${sender.id}:cid-d1`,
    ]);

    s1.completeTurn();
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
    await waitUntil(
      () => (queueFile(server!)[recv.id]?.queue?.length ?? 0) === 0,
      3000,
      "durable removal",
    );
  });

  it("a restart replays queued messages in order (one coalesced prompt) and the dedupe window survives", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    // Codex: the boot-replay wake starts a fresh session (no Claude resume
    // preflight against the fake session id).
    const recv = await spawnAgent(server, "Receiver", room.id, "codex");
    const sender = await spawnAgent(
      server,
      "Sender",
      room.id,
      "claude",
      "Morgan",
    );

    // Busy via the HUMAN path (no queue-store involvement), then two queued
    // agent messages that would have been dropped by a restart pre-fix.
    await sendHuman(server, owner.rawSessionId, recv.id, "kickoff");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );
    await postAgentMessage(server, recv.id, sender.id, "m-one", "cid-1");
    await postAgentMessage(server, recv.id, sender.id, "m-two", "cid-2");
    await waitUntil(() => queueOf(server!, recv.id).length === 2, 3000, "q=2");
    const sendsBefore = sessionsFor(server, recv.id).reduce(
      (n, s) => n + s.sent.length,
      0,
    );

    server = await server.restart();

    // Boot replay: the kick wakes the (dormant) agent and delivers ONE
    // coalesced prompt - plural busy-note, FIFO order, sender prefixes.
    await waitUntil(
      () => deliveryCount(server!, recv.id, "m-two") === 1,
      5000,
      "replayed delivery",
    );
    await waitUntil(
      () => queueOf(server!, recv.id).length === 0,
      3000,
      "drained",
    );
    const replaySession = sessionsFor(server, recv.id)
      .slice()
      .reverse()
      .find((s) => s.sent.some((m) => m.text.includes("m-two")))!;
    const prompt = replaySession.sent.find((m) =>
      m.text.includes("m-two"),
    )!.text;
    const prefix = formatAgentSenderPrefix(sender.id, "Sender", room.name);
    expect(
      prompt.startsWith(
        "[Note: these messages were queued while you were processing your previous turn - the sender had not seen your most recent reply when they sent them.]",
      ),
    ).toBe(true);
    expect(prompt.endsWith(`${prefix} m-one\n\n${prefix} m-two`)).toBe(true);
    // The restart cut the kickoff's turn and its session is not stored
    // (task 5d8e6cd4): it is sent again, once, ahead of the queue.
    expect(prompt.indexOf("kickoff")).toBeGreaterThan(-1);
    expect(prompt.indexOf("kickoff")).toBeLessThan(prompt.indexOf("m-one"));
    expect(deliveryCount(server, recv.id, "kickoff")).toBe(2);
    // One coalesced send, not one per item.
    const sendsAfter = sessionsFor(server, recv.id).reduce(
      (n, s) => n + s.sent.length,
      0,
    );
    expect(sendsAfter).toBe(sendsBefore + 1);

    // The dedupe window survived the restart: a sender retry with a replayed
    // clientMessageId must not deliver twice.
    const retry = await postAgentMessage(
      server,
      recv.id,
      sender.id,
      "m-one",
      "cid-1",
    );
    expect(retry.status).toBe(200);
    await sleep(150);
    expect(deliveryCount(server, recv.id, "m-one")).toBe(1);
    expect(queueOf(server, recv.id).length).toBe(0);
  });

  // Task bffcd461: the queue's dedupe keys are per sender. Before it, a
  // second sender's message with the same clientMessageId was answered as a
  // duplicate and never delivered, and an agent could send a key such as
  // "scheduled:<entry id>" and so block a scheduled message to that agent.
  it("a clientMessageId belongs to its sender: another sender's same id delivers, and no caller can name a timer's key", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const senderA = await spawnAgent(server, "SenderA", room.id);
    const senderB = await spawnAgent(server, "SenderB", room.id);

    // Busy via the human path, so the agent messages wait in the queue.
    await sendHuman(server, owner.rawSessionId, recv.id, "kickoff");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );

    const fromA = await postAgentMessage(
      server,
      recv.id,
      senderA.id,
      "from-a",
      "same-id",
    );
    const fromB = await postAgentMessage(
      server,
      recv.id,
      senderB.id,
      "from-b",
      "same-id",
    );
    const timerKey = "scheduled:sm_0000beef";
    const forged = await postAgentMessage(
      server,
      recv.id,
      senderA.id,
      "forged",
      timerKey,
    );
    // Each send was accepted as new and queued behind the busy turn: a
    // duplicate's answer has an empty messageId and no `queued`.
    expect(
      [fromA, fromB, forged].map((r) => ({
        status: r.status,
        hasId: (r.body.messageId ?? "") !== "",
        queued: (r.body as { queued?: boolean }).queued,
      })),
    ).toEqual(
      [0, 1, 2].map(() => ({ status: 200, hasId: true, queued: true })),
    );
    expect(queueOf(server, recv.id).map((m) => m.text)).toEqual([
      "from-a",
      "from-b",
      "forged",
    ]);
    // On disk, each key carries its sender; the timer's key is not there.
    expect(
      Object.keys(queueFile(server)[recv.id]?.dedupe ?? {}).sort(),
    ).toEqual(
      [
        `agent:${senderA.id}:same-id`,
        `agent:${senderB.id}:same-id`,
        `agent:${senderA.id}:${timerKey}`,
      ].sort(),
    );
  });

  // A conversation change carries the queue and keeps its disk copy until
  // delivery: handoff-queue-carry.test.ts.
  it("kill removes the agent's record from the store", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const sender = await spawnAgent(server, "Sender", room.id);

    await postAgentMessage(server, recv.id, sender.id, "kick");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );
    await postAgentMessage(server, recv.id, sender.id, "queued");
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    expect(queueFile(server)[recv.id]?.queue?.length).toBe(1);

    // No replay into a future revive.
    await server.agentManager.kill(recv.id);
    await waitUntil(
      () => queueFile(server!)[recv.id] === undefined,
      3000,
      "record removed on kill",
    );
  });

  it("a corrupt store is quarantined at boot and the server starts with empty queues", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const path = join(server.stateRoot, "message-queues.json");
    writeFileSync(path, "{ not json !!!");

    server = await server.restart();

    expect(queueOf(server, recv.id).length).toBe(0);
    const quarantined = readdirSync(server.stateRoot).filter((f) =>
      f.startsWith("message-queues.json.corrupt-"),
    );
    expect(quarantined.length).toBe(1);
  });

  it("a failed durable write rejects the send with 500 persist_failed and rolls back cleanly (dedupe key reusable)", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    const recv = await spawnAgent(server, "Receiver", room.id);
    const sender = await spawnAgent(server, "Sender", room.id);

    // Busy via the human path (no store write involved in the kickoff).
    await sendHuman(server, owner.rawSessionId, recv.id, "kickoff");
    await waitUntil(
      () => stateOf(server!, recv.id) === "thinking",
      3000,
      "busy",
    );

    // Make the durable write fail: atomicWriteFileSync renames onto the store
    // path, which cannot succeed while it is a non-empty DIRECTORY.
    const path = join(server.stateRoot, "message-queues.json");
    blockAtomicFileReplacement(path);

    const failed = await postAgentMessage(
      server,
      recv.id,
      sender.id,
      "durable",
      "cid-p",
    );
    expect(failed.status).toBe(500);
    expect(failed.body.error?.code).toBe("persist_failed");
    // Rolled back: nothing queued.
    expect(queueOf(server, recv.id).length).toBe(0);

    // Unblock the disk and retry with the SAME clientMessageId: the rollback
    // must have released the dedupe key, so the retry is accepted for real.
    rmSync(path, { recursive: true, force: true });
    const retried = await postAgentMessage(
      server,
      recv.id,
      sender.id,
      "durable",
      "cid-p",
    );
    expect(retried.status).toBe(200);
    await waitUntil(() => queueOf(server!, recv.id).length === 1, 3000, "q=1");
    expect(queueFile(server)[recv.id]?.queue?.length).toBe(1);
  });

  it("a failed acceptance leaves no phantom in the store cache: a later save for ANOTHER agent must not resurrect it", async () => {
    // Review-pinned (final code review, blocker 1): store writes are
    // copy-on-success. Pre-fix, the failed write's mutation stayed in the
    // in-memory cache, and the next successful save (for any agent)
    // serialized the whole cache - resurrecting a message whose sender was
    // told 500.
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    const room = server.agentManager.getRooms()[0];
    const recvA = await spawnAgent(server, "ReceiverA", room.id, "codex");
    const recvB = await spawnAgent(server, "ReceiverB", room.id, "codex");
    const sender = await spawnAgent(server, "Sender", room.id);

    // Busy both via the human path (no store writes involved).
    for (const r of [recvA, recvB]) {
      await sendHuman(server, owner.rawSessionId, r.id, "kickoff");
      await waitUntil(
        () => stateOf(server!, r.id) === "thinking",
        3000,
        "busy",
      );
    }

    // Block the disk; A's acceptance fails and rolls back.
    const path = join(server.stateRoot, "message-queues.json");
    blockAtomicFileReplacement(path);
    const failed = await postAgentMessage(
      server,
      recvA.id,
      sender.id,
      "phantom",
      "cid-a",
    );
    expect(failed.status).toBe(500);
    expect(queueOf(server, recvA.id).length).toBe(0);

    // Unblock and successfully persist for B.
    rmSync(path, { recursive: true, force: true });
    const okB = await postAgentMessage(
      server,
      recvB.id,
      sender.id,
      "b-real",
      "cid-b",
    );
    expect(okB.status).toBe(200);
    await waitUntil(
      () => queueOf(server!, recvB.id).length === 1,
      3000,
      "B q=1",
    );

    // B's save must not have dragged A's rolled-back record onto disk.
    // A's record holds only the kickoff its running turn accepted (task
    // 5d8e6cd4), never the rolled-back message.
    const store = queueFile(server);
    expect(store[recvB.id]?.queue?.length).toBe(1);
    expect(store[recvA.id]?.queue ?? []).toEqual([]);
    expect(JSON.stringify(store[recvA.id] ?? {})).not.toContain("phantom");

    // And it stays dead across a restart: A replays no phantom, B replays its
    // item.
    server = await server.restart();
    expect(
      queueOf(server, recvA.id).some((m) => m.text.includes("phantom")),
    ).toBe(false);
    await waitUntil(
      () => deliveryCount(server!, recvB.id, "b-real") === 1,
      5000,
      "B replayed",
    );
    expect(deliveryCount(server, recvA.id, "phantom")).toBe(0);
  });
});
