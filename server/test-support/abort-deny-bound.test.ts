// T1 seam tier: a Stop whose permission denial the backend never answers
// (task 2e18d960, from outside PR #97).
//
// A Stop on an agent parked at a permission prompt first denies the prompt
// through session.approve(). OpenCode sends that denial as a fetch with no
// timeout, so a server that takes the request and never answers kept abort()
// waiting forever: the Stop never returned, abortPromise and `aborting` stayed
// set, and the queue behind them never moved. The denial is bounded now: past
// the bound it counts as failed, the session is replaced, and the queue goes
// to the new session.
//
// The hang is modelled by an approve() that never settles, not even when the
// session closes (a fetch with no signal does not end on close either).

import { describe, it, expect, afterEach } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";

let server: TestServer | null = null;
const realClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;

afterEach(async () => {
  await server?.stop();
  server = null;
  if (realClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = realClaudeConfigDir;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The bound the tests set, and how long a Stop may take on top of it (the
// replacement drains a fake session at once).
const DENY_BOUND_MS = 300;
const STOP_BUDGET_MS = 1500;

async function waitUntil(
  pred: () => boolean,
  timeoutMs = 1500,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

// Make abort's resume of the current session pass its preflight (the fake
// backend writes no .jsonl): an empty transcript under the harness root.
// CLAUDE_CONFIG_DIR is set before the agent spawns (useClaudeConfigDir): a
// change while it runs marks its process stale, and the release at the next
// idle would start a new session that is not the Stop's replacement.
function claudeConfigDir(srv: TestServer): string {
  return join(srv.stateRoot, "claude-config");
}
function useClaudeConfigDir(srv: TestServer) {
  process.env.CLAUDE_CONFIG_DIR = claudeConfigDir(srv);
}
function stubClaudeSession(srv: TestServer, cwd: string, sessionId: string) {
  const projectDir = join(
    claudeConfigDir(srv),
    "projects",
    cwd.replace(/[^a-zA-Z0-9-]/g, "-"),
  );
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, `${sessionId}.jsonl`), "");
  srv.fakeBackend.setStoredSessionState(sessionId, "durable");
  srv.fakeBackend.setSessionResumableError(sessionId, null);
}

function agentOf(srv: TestServer, id: string): AgentInfo {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === id);
  if (!a) throw new Error(`agent ${id} not found`);
  return a;
}

async function spawnAgent(srv: TestServer, name: string) {
  const roomId = srv.agentManager.getRooms()[0].id;
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

async function sendHuman(
  srv: TestServer,
  rawSessionId: string,
  agentId: string,
  text: string,
) {
  const res = await srv.http(`/api/agents/${agentId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    rawSessionId,
  });
  if (res.status >= 400) throw new Error(`sendHuman -> ${res.status}`);
}

async function postAgentMessage(
  srv: TestServer,
  receiverId: string,
  senderId: string,
  text: string,
) {
  const res = await srv.http(`/api/agents/${receiverId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAgentTokenRaw(senderId)}`,
    },
    body: JSON.stringify({ text }),
  });
  if (res.status >= 400) throw new Error(`postAgentMessage -> ${res.status}`);
}

async function sessionIdsOf(
  srv: TestServer,
  rawSessionId: string,
  agentId: string,
): Promise<string[]> {
  const res = await srv.http(`/api/agents/${agentId}/logs`, { rawSessionId });
  const body = (await res.json()) as { sessions: { sessionId: string }[] };
  return body.sessions.map((s) => s.sessionId);
}

// How many sends, across every session the agent had, carried `text`.
function deliveries(srv: TestServer, agentId: string, text: string): number {
  return srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent)
    .filter((m) => m.text.includes(text)).length;
}

function logEntries(srv: TestServer, agentId: string): LogEntry[] {
  return srv.agentManager.getAgentLogs(agentId);
}

// The recorded outcome of each permission request, in order (a protocol value
// on the audit metadata, not chat copy).
function permissionOutcomes(srv: TestServer, agentId: string): string[] {
  return logEntries(srv, agentId)
    .map(
      (e) =>
        e.metadata?.permissionAudit as
          { event?: string; outcome?: string } | undefined,
    )
    .filter((a) => a?.event === "outcome")
    .map((a) => String(a!.outcome));
}

// Whether a chat line was written from this catalog key.
function hasLine(srv: TestServer, agentId: string, key: string): boolean {
  return logEntries(srv, agentId).some((e) =>
    JSON.stringify(e.message ?? []).includes(`"key":"${key}"`),
  );
}

type Parked = {
  owner: { rawSessionId: string };
  agentId: string;
  parked: FakeSession;
  denials: () => number;
  // Settle the abandoned denial late, as a server that answers after all.
  settleLate: (how: "resolve" | "reject") => void;
};

// An agent mid-turn with a queued follow-up, parked at a permission prompt
// whose denial the backend takes and never answers. The replacement session
// a Stop starts is viable (resume preflight stubbed).
async function parkWithHangingDenial(srv: TestServer): Promise<Parked> {
  useClaudeConfigDir(srv);
  const owner = await srv.seedOwner();
  const a = await spawnAgent(srv, "Stopped");
  const sender = await spawnAgent(srv, "Sender");

  await sendHuman(srv, owner.rawSessionId, a.id, "run something");
  await waitUntil(() => agentOf(srv, a.id).state === "thinking");
  await postAgentMessage(srv, a.id, sender.id, "queued follow-up");
  await waitUntil(() => agentOf(srv, a.id).queue.length === 1, 1500, "q=1");

  const parked = srv.fakeBackend.sessionForAgent(a.id)!;
  parked.push({
    kind: "approval_request",
    approvalId: "ap-1",
    toolName: "Bash",
    input: { command: "rm -rf /tmp/x" },
    title: "Claude wants to use Bash",
  });
  await waitUntil(
    () => agentOf(srv, a.id).pendingPrompt === "permission",
    1500,
    "parked on a permission prompt",
  );

  const sessionId = (await sessionIdsOf(srv, owner.rawSessionId, a.id))[0];
  stubClaudeSession(srv, a.cwd, sessionId);

  let denials = 0;
  let late: { resolve: () => void; reject: (e: unknown) => void } | null = null;
  parked.approve = () => {
    denials++;
    return new Promise<void>((resolve, reject) => {
      late = { resolve, reject };
    });
  };
  srv.agentManager._testSetAbortDenyTimeout(DENY_BOUND_MS);
  return {
    owner,
    agentId: a.id,
    parked,
    denials: () => denials,
    settleLate: (how) => {
      if (!late) throw new Error("no denial in flight");
      if (how === "resolve") late.resolve();
      else late.reject(new Error("late refusal from the backend"));
    },
  };
}

// Stop, and give it STOP_BUDGET_MS: a Stop parked on the denial reads as
// "still waiting" instead of hanging the test.
async function stopWithin(srv: TestServer, agentId: string) {
  return Promise.race([
    srv.agentManager.abort(agentId),
    sleep(STOP_BUDGET_MS).then(() => "Stop still waiting on the denial"),
  ]);
}

describe("a Stop whose permission denial never settles (2e18d960)", () => {
  it("a Stop mid-turn returns, replaces the session and frees the parked queue", async () => {
    server = await startTestServer({
      fakeBackend: new FakeBackend({
        session: {
          onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "." }),
        },
      }),
    });
    const p = await parkWithHangingDenial(server);
    let stopReturned = false;
    const stop = stopWithin(server, p.agentId);
    void stop.then(() => (stopReturned = true));
    await waitUntil(() => p.denials() === 1, 1500, "denial sent");
    // The watchdog's sweep starts a flush now (the prompt is cleared and the
    // desk reads idle): it parks on the stopped turn, then on the Stop.
    const flushesBefore = server.agentManager._testFlushRuns(p.agentId);
    await server.agentManager.sweepStuckFlushes(0);
    expect(server.agentManager._testFlushRuns(p.agentId)).toBe(
      flushesBefore + 1,
    );
    // The flush started while the Stop still waited on the denial.
    expect(stopReturned).toBe(false);
    expect(agentOf(server, p.agentId).queue.length).toBe(1);

    expect(await stop).toEqual({ ok: true });
    // The replacement is what ended the prompt the backend never answered,
    // and the chat says so: not denied, restarted.
    expect(server.fakeBackend.sessionForAgent(p.agentId)).not.toBe(p.parked);
    expect(permissionOutcomes(server, p.agentId)).toEqual(["failed"]);
    expect(
      hasLine(
        server,
        p.agentId,
        "systemEntries.interruptedPermissionRestarted",
      ),
    ).toBe(true);
    expect(
      hasLine(server, p.agentId, "systemEntries.interruptedPermissionDenied"),
    ).toBe(false);

    // The queue moves on: the follow-up goes to the new session, once.
    await waitUntil(
      () => deliveries(server!, p.agentId, "queued follow-up") >= 1,
      1500,
      "follow-up delivered",
    );
    const fresh = server.fakeBackend.sessionForAgent(p.agentId)!;
    expect(fresh.sent.some((m) => m.text.includes("queued follow-up"))).toBe(
      true,
    );
    await sleep(100);
    expect(deliveries(server, p.agentId, "queued follow-up")).toBe(1);
    expect(agentOf(server, p.agentId).queue.length).toBe(0);
  }, 10_000);

  it("a Stop after the turn ended (prompt still open) returns and frees the queue", async () => {
    server = await startTestServer({
      fakeBackend: new FakeBackend({
        session: {
          onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "." }),
        },
      }),
    });
    const p = await parkWithHangingDenial(server);
    // The turn ends with the prompt still open: abort's no-turn branch.
    p.parked.push({ kind: "turn_completed", status: "completed" });
    await waitUntil(
      () => agentOf(server!, p.agentId).state === "waiting_for_response",
      1500,
      "turn ended with the prompt open",
    );
    expect(agentOf(server, p.agentId).pendingPrompt).toBe("permission");
    expect(agentOf(server, p.agentId).queue.length).toBe(1);

    expect(await stopWithin(server, p.agentId)).toEqual({ ok: true });
    expect(p.denials()).toBe(1);
    // No session check here: on this branch the queue's flush releases the
    // old process and wakes a new one even after a denial that lands, so a
    // new session does not show the Stop replaced it. The outcome and the
    // line do.
    expect(permissionOutcomes(server, p.agentId)).toEqual(["failed"]);
    expect(
      hasLine(
        server,
        p.agentId,
        "systemEntries.interruptedPermissionRestarted",
      ),
    ).toBe(true);

    await waitUntil(
      () => deliveries(server!, p.agentId, "queued follow-up") === 1,
      1500,
      "follow-up delivered",
    );
    const fresh = server.fakeBackend.sessionForAgent(p.agentId)!;
    expect(fresh.sent.some((m) => m.text.includes("queued follow-up"))).toBe(
      true,
    );
  }, 10_000);

  // The abandoned denial can still settle after the bound. What the Stop
  // recorded stands: no second outcome, no second error line, no unhandled
  // rejection (bun fails the run on one).
  for (const how of ["resolve", "reject"] as const) {
    it(`a denial that settles late (${how}) changes nothing the Stop recorded`, async () => {
      server = await startTestServer({
        fakeBackend: new FakeBackend({
          session: {
            onSend: (_t, _a, s) =>
              s.push({ kind: "assistant_text", text: "." }),
          },
        }),
      });
      const p = await parkWithHangingDenial(server);
      expect(await stopWithin(server, p.agentId)).toEqual({ ok: true });
      const outcomes = permissionOutcomes(server, p.agentId);
      const errors = logEntries(server, p.agentId).filter(
        (e) => e.kind === "error",
      ).length;
      expect(outcomes).toEqual(["failed"]);

      p.settleLate(how);
      await sleep(50);

      expect(permissionOutcomes(server, p.agentId)).toEqual(outcomes);
      expect(
        logEntries(server, p.agentId).filter((e) => e.kind === "error").length,
      ).toBe(errors);
    }, 10_000);
  }
});
