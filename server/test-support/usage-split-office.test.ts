// The usage split end to end (GitHub #109, task fd6aaeff): the front door
// counts the office calls an agent's or a run's token makes, a turn's ledger
// write gives its tokens to who started it and takes the counts and the
// tracker's estimates, and GET /api/usage reports the lifetime split per agent
// and for the office.
//
// Seam: the harness server (real front door, real agent manager, real
// sessions.json) over a FakeBackend whose turns play the engine's events.
// The split rules themselves: server/usage-split.test.ts.
// Zero LLM calls.

import { afterEach, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { waitFor } from "./process-markers.ts";
import { getAgentTokenRaw, mintRunToken } from "../identity/tokens.ts";
import { loadSessionsMap } from "../persistence.ts";
import { runOfficeCallKey, takeOfficeCalls } from "../usage-split.ts";
import type { NormalizedEvent, TokenUsage } from "../backends/types.ts";
import type {
  UsageReportWire,
  UsageSplitWire,
} from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const bearer = (agentId: string) => ({
  Authorization: `Bearer ${getAgentTokenRaw(agentId)!}`,
});

async function spawn(srv: TestServer, name: string, desk: number) {
  const roomId = srv.agentManager.getRooms()[0].id;
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    desk,
    undefined,
    roomId,
  );
  if (!info) throw new Error(`spawn ${name} failed`);
  return info;
}

// The stored split of the agent's current session.
function storedSplit(srv: TestServer, agentId: string) {
  const sid = srv.fakeBackend.sessionForAgent(agentId)?.sessionId;
  return sid ? loadSessionsMap(agentId)[sid]?.split : undefined;
}

async function splitWritten(srv: TestServer, agentId: string) {
  expect(await waitFor(() => storedSplit(srv, agentId) !== undefined)).toBe(
    true,
  );
  return storedSplit(srv, agentId)!;
}

const zero = { in: 0, out: 0, costUSD: 0 };

describe("office calls at the front door", () => {
  it("counts each request an agent's token or a run's token makes, messages among them", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alpha = await spawn(srv, "Alpha", 0);
    const beta = await spawn(srv, "Beta", 1);
    takeOfficeCalls(alpha.id);

    expect(
      (await srv.http("/agents", { headers: bearer(alpha.id) })).status,
    ).toBe(200);
    const send = (to: string) =>
      srv.http(`/api/agents/${to}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...bearer(alpha.id) },
        body: JSON.stringify({ text: "ping" }),
      });
    expect((await send(beta.id)).status).toBeLessThan(300);
    // A refused call cost the agent its tokens too.
    expect((await send("agent-missing")).status).toBe(404);
    // A member's request is nobody's office call.
    expect(
      (await srv.http("/api/usage", { rawSessionId: owner.rawSessionId }))
        .status,
    ).toBe(200);

    expect(takeOfficeCalls(alpha.id)).toEqual({
      officeCalls: 3,
      agentMessageCalls: 2,
    });

    const runToken = mintRunToken("job-k", "run-k", null);
    takeOfficeCalls(runOfficeCallKey("job-k", "run-k"));
    const runRes = await srv.http("/agents", {
      headers: { Authorization: `Bearer ${runToken}` },
    });
    expect(runRes.status).not.toBe(401);
    expect(takeOfficeCalls(runOfficeCallKey("job-k", "run-k"))).toEqual({
      officeCalls: 1,
      agentMessageCalls: 0,
    });
  });
});

describe("a turn's split", () => {
  const WORK = "WORK-A";
  const workUsage: TokenUsage = {
    inputTokens: 100,
    outputTokens: 450,
    cacheReadInputTokens: 30_000,
    cacheCreationInputTokens: 900,
  };
  const replyUsage: TokenUsage = {
    inputTokens: 7,
    outputTokens: 3,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };

  it("gives each turn to who started it, counts the office work, and reports it in GET /api/usage", async () => {
    let alphaId = "";
    let betaId = "";
    // Alpha's work turn: two real office calls through the front door (one a
    // message to Beta), then the engine's events for them: one model call
    // that made only office calls, and one that wrote the final text.
    const work = async (session: FakeSession) => {
      const auth = bearer(alphaId);
      await server!.http("/agents", { headers: auth });
      await server!.http(`/api/agents/${betaId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({ text: "please review" }),
      });
      const look: NormalizedEvent = {
        kind: "tool_call",
        toolUseId: "look",
        name: "Bash",
        input: {
          command: `curl -s localhost:4000/agents -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN"`,
        },
      };
      const tell: NormalizedEvent = {
        kind: "tool_call",
        toolUseId: "tell",
        name: "Bash",
        input: {
          command: `curl -s -X POST localhost:4000/api/agents/${betaId}/messages -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -H "Content-Type: application/json" -d '{"text":"please review"}'`,
        },
      };
      session.pushAll([
        look,
        tell,
        { kind: "model_call", inputTokens: 1_000, outputTokens: 400 },
        { kind: "tool_result", toolUseId: "look", content: "a".repeat(4_000) },
        { kind: "tool_result", toolUseId: "tell", content: "{}" },
        { kind: "assistant_text", text: "Sent to Beta." },
        { kind: "model_call", inputTokens: 30_000, outputTokens: 50 },
        {
          kind: "turn_completed",
          status: "completed",
          usage: workUsage,
          cost: 0.2,
        },
      ]);
    };
    const fake = new FakeBackend({
      session: {
        onSend: (text, _a, session) => {
          if (text.includes(WORK)) void work(session);
          else
            session.completeTurn({ text: "ok", usage: replyUsage, cost: 0.01 });
        },
      },
    });
    const srv = await startTestServer({ fakeBackend: fake });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const alpha = await spawn(srv, "Alpha", 0);
    const beta = await spawn(srv, "Beta", 1);
    const gamma = await spawn(srv, "Gamma", 2);
    const idle = await spawn(srv, "Delta", 3);
    alphaId = alpha.id;
    betaId = beta.id;
    for (const id of [alpha.id, beta.id, gamma.id]) takeOfficeCalls(id);

    // A member starts Alpha's turn.
    await srv.agentManager.sendMessage(alpha.id, `${WORK} go`, owner.username);
    const a = await splitWritten(srv, alpha.id);
    const workIn =
      workUsage.inputTokens +
      workUsage.cacheReadInputTokens +
      workUsage.cacheCreationInputTokens;
    expect(a.startedBy).toEqual({
      member: { in: workIn, out: 450, costUSD: 0.2 },
      agent: zero,
      schedule: zero,
      outside: zero,
      office: zero,
    });
    expect(a.officeCalls).toBe(2);
    expect(a.agentMessageCalls).toBe(1);
    // The first call made only office calls: all its output.
    expect(a.office.out).toBe(400);
    expect(a.agentMessages.out).toBeGreaterThan(0);
    expect(a.agentMessages.out).toBeLessThan(400);
    // The second call read the office reply (about 1,000 tokens).
    expect(a.office.in).toBeGreaterThanOrEqual(1_000);
    expect(a.office.in).toBeLessThan(workIn);

    // Alpha's message starts Beta's turn: an agent's.
    const b = await splitWritten(srv, beta.id);
    expect(b.startedBy.agent).toEqual({ in: 7, out: 3, costUSD: 0.01 });
    expect(b.startedBy.member).toEqual(zero);
    // Beta read Alpha's message: message text in its context.
    expect(b.context?.messageChars ?? 0).toBeGreaterThan(0);

    // An app starts Gamma's first turn, a scheduled message its second.
    expect(
      srv.agentManager.enqueueMessage(gamma.id, {
        sender: { kind: "app", appName: "tracker" },
        text: "build finished",
      }).ok,
    ).toBe(true);
    const g1 = await splitWritten(srv, gamma.id);
    expect(g1.startedBy.outside).toEqual({ in: 7, out: 3, costUSD: 0.01 });
    expect(
      srv.agentManager.enqueueMessage(gamma.id, {
        sender: {
          kind: "agent",
          agentId: alpha.id,
          agentName: "Alpha",
          roomName: "Lobby",
        },
        text: "reminder",
        scheduledFor: Date.now(),
      }).ok,
    ).toBe(true);
    expect(
      await waitFor(
        () => (storedSplit(srv, gamma.id)?.startedBy.schedule.in ?? 0) > 0,
      ),
    ).toBe(true);
    // A cumulative cost: the second turn's report (0.01 again) added nothing.
    expect(storedSplit(srv, gamma.id)!.startedBy.schedule).toEqual({
      in: 7,
      out: 3,
      costUSD: 0,
    });

    const res = await srv.http("/api/usage", {
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as UsageReportWire;
    const row = (id: string) => body.agents.find((r) => r.id === id)!;
    const wire = row(alpha.id).split!;
    // The wire carries the counts and estimates, not the stored context.
    expect(Object.keys(wire).sort()).toEqual(
      [
        "agentMessageCalls",
        "agentMessages",
        "office",
        "officeCalls",
        "startedBy",
      ].sort(),
    );
    expect(wire.officeCalls).toBe(2);
    expect(wire.office).toEqual(a.office);
    expect(wire.startedBy).toEqual(a.startedBy);
    expect(row(idle.id).split).toBeUndefined();

    // The office total sums the agents.
    const splits = [alpha.id, beta.id, gamma.id].map((id) => row(id).split!);
    const sum = (f: (s: UsageSplitWire) => number) =>
      splits.reduce((n, s) => n + f(s), 0);
    const total = body.total.split!;
    expect(total.officeCalls).toBe(sum((s) => s.officeCalls));
    expect(total.agentMessageCalls).toBe(sum((s) => s.agentMessageCalls));
    expect(total.office.in).toBe(sum((s) => s.office.in));
    expect(total.agentMessages.out).toBe(sum((s) => s.agentMessages.out));
    expect(total.startedBy.member.in).toBe(workIn);
    expect(total.startedBy.agent.in).toBe(7);
    expect(total.startedBy.outside.in).toBe(7);
    expect(total.startedBy.schedule.in).toBe(7);
  });
});
