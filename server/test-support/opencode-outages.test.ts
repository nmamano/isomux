// The shared card for an OpenCode model or key that stops many agents (task
// 454d4d15) on the real server: failed turns and schedule runs of a fake
// engine, GET /api/asks, the failure record that the Inbox reads, and the
// records in the state folder over a cold boot. The rules of the card are in
// server/opencode-outages.test.ts; which failure has which cause is in
// server/backends/opencode/transport-provider-failure.test.ts.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { OPENCODE_OUTAGES_FILE } from "../office-opencode-outages.ts";
import type { TurnOutage } from "../backends/types.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type {
  AgentBackendType,
  AgentFailure,
  AskMemberWire,
  LogEntry,
} from "../../shared/types.ts";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const MODEL = "opencode/paid-model";
const REFUSED = "Refused canary.";
const NO_KEY: TurnOutage = {
  reason: "key_missing",
  freeModels: ["opencode/free-model"],
};

let server: TestServer | null = null;
// The server's own env counts as the office's key.
const ownKey = process.env.OPENCODE_API_KEY;
beforeEach(() => {
  delete process.env.OPENCODE_API_KEY;
});
afterEach(async () => {
  if (ownKey === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = ownKey;
  await server?.stop();
  server = null;
});

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(5);
  }
}

async function office() {
  // How every OpenCode turn ends now: with this cause, "plain" for a failure
  // of its own, or null for a good end.
  const engine = {
    end: { reason: "model_gone" } as TurnOutage | "plain" | null,
    signIn: false,
  };
  const fakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: {
      onSend: (_text, _attachments, s) => {
        const { end, signIn } = engine;
        if (s.opts.modelFamily !== MODEL || end === null)
          return s.completeTurn({ text: "ok" });
        if (signIn) s.push({ kind: "auth_needed" });
        s.push({
          kind: "turn_completed",
          status: "failed",
          error: REFUSED,
          ...(end === "plain" ? {} : { outage: end }),
        });
      },
    },
  });
  server = await startTestServer({ fakeBackend });
  const owner = await server.seedOwner("Nil");
  const kim = await server.seedMember("Kim");
  const kimId = getUserByName("Kim")!.id;
  updateUserById(kimId, {
    allowedRooms: [server.agentManager.getRooms()[0].id],
  });
  const call = async (
    who: { rawSessionId: string },
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const res = await server!.http(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      rawSessionId: who.rawSessionId,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(res.status).toBeLessThan(300);
    return res.text();
  };
  const spawn = async (
    name: string,
    engineType: AgentBackendType = "opencode",
  ) => {
    const info = await server!.agentManager.spawn(
      name,
      server!.workDir,
      // The mode that a schedule's maker needs.
      "bypassPermissions",
      undefined,
      undefined,
      server!.agentManager.getRooms()[0].id,
      undefined,
      engineType === "opencode" ? MODEL : undefined,
      undefined,
      "Kim",
      engineType,
      undefined,
      kimId,
    );
    if (!info) throw new Error("spawn returned null");
    return info.id;
  };
  const agentNow = (id: string) => server!.agentManager.getAgent(id)!;
  // A turn that Kim starts, to its end.
  const turn = async (id: string) => {
    const sent = fakeBackend.sessions.flatMap((s) => s.sent).length;
    server!.agentManager.enqueueMessage(id, {
      sender: { kind: "user", username: "Kim" },
      text: "go",
    });
    await waitUntil(
      () =>
        fakeBackend.sessions.flatMap((s) => s.sent).length > sent &&
        ["error", "waiting_for_response"].includes(agentNow(id).state),
      "the turn ends",
    );
  };
  const schedule = (
    name: string,
    over: {
      agentType?: AgentBackendType;
      cwd?: string;
      createdByAgentId?: string;
    } = {},
  ) => {
    const agentType = over.agentType ?? "opencode";
    return server!.cronjobManager.addCronjob({
      name,
      schedule: { type: "none" },
      prompt: "do the thing",
      cwd: server!.workDir,
      agentType,
      ...(agentType === "opencode" ? { modelFamily: MODEL } : {}),
      username: "Kim",
      userId: kimId,
      ...over,
    }).id;
  };
  // A run that nobody started by hand, to its end.
  const run = async (jobId: string) => {
    const started = server!.cronjobManager.runCronjobFromWebhook(
      jobId,
      {
        webhookId: "wh_0123456789abcdef",
        webhookName: "pr-review",
        deliveryRowId: "d_00000001",
      },
      "Webhook block",
    )!;
    const now = () => server!.cronjobManager.findRun(jobId, started.id)!.status;
    await waitUntil(() => now() !== "running", "the run ends");
    expect(now()).toBe(engine.end === null ? "completed" : "failed");
    return server!.cronjobManager.findRun(jobId, started.id)!;
  };
  // The open office asks of a member, by feature.
  const asks = async (who: { rawSessionId: string } = kim) =>
    (JSON.parse(await call(who, "GET", "/api/asks")) as AskMemberWire[]).filter(
      (ask) => ask.office,
    );
  const features = async () =>
    (await asks()).map((ask) => ask.office!.feature).sort();
  // The messages an agent got from a schedule.
  const told = (id: string) =>
    server!.agentManager
      .getAgentLogs(id)
      .filter(
        (e: LogEntry) =>
          e.kind === "user_message" && e.content.includes("Nightly"),
      ).length;
  return {
    engine,
    owner,
    kim,
    kimId,
    call,
    spawn,
    agentNow,
    turn,
    schedule,
    run,
    asks,
    features,
    told,
  };
}

it("one failed turn gives the manager one card with every agent and schedule on the model, in place of the Failed card, over a restart, until a turn works", async () => {
  const o = await office();
  const [first, second] = [await o.spawn("Ada"), await o.spawn("Bo")];
  o.schedule("Nightly");
  server!.cronjobManager.updateCronjob(o.schedule("Paused"), {
    enabled: false,
  });
  const socket = await server!.connectWs(o.kim.rawSessionId);
  await socket.waitFor("full_state");
  await o.turn(first);

  const [card, ...more] = await o.asks();
  expect(more.length).toBe(0);
  expect(card).toMatchObject({ office: { feature: "opencode-model" } });
  for (const name of ["Ada", "Bo", "Nightly", MODEL.split("/")[1]])
    expect(card.prompt.replaceAll("\\", "")).toContain(name);
  expect(card.prompt).not.toContain("Paused");
  expect(await o.asks(o.owner)).toEqual([]);

  // The first failure that a browser gets says it already: no Failed card
  // comes and goes.
  const failure = o.agentNow(first).failure!;
  expect(failure.toldOnCard).toBe(o.kimId);
  const pushed = () =>
    (socket.messages as Record<string, unknown>[]).flatMap((m) => {
      const { failure: at } = (m.changes ?? {}) as {
        failure?: AgentFailure | null;
      };
      return m.type === "agent_updated" && m.agentId === first && at
        ? [at]
        : [];
    });
  await waitUntil(() => pushed().length > 0, "the failure on the socket");
  expect(pushed()).toEqual([failure]);
  socket.close();
  await o.turn(second);
  expect((await o.asks()).map((ask) => ask.id)).toEqual([card.id]);

  expect(statSync(OPENCODE_OUTAGES_FILE).mode & 0o777).toBe(0o600);
  server = await server!.restart();
  expect(o.agentNow(first).failure).toEqual(failure);
  // The same card goes on, and follows the agents.
  await o.call(o.kim, "PATCH", `/api/agents/${second}`, { name: "Cleo" });
  const [after] = await o.asks();
  expect(after.id).toBe(card.id);
  expect(after.prompt).toContain("Cleo");
  expect(after.prompt).toContain("Ada");

  o.engine.end = null;
  await o.turn(second);
  expect(await o.asks()).toEqual([]);
});

it("a turn that asks for a sign-in gives the card too, and a saved key closes it", async () => {
  const o = await office();
  o.engine.end = NO_KEY;
  o.engine.signIn = true;
  const id = await o.spawn("Ada");
  await o.turn(id);
  // Such a turn leaves no failure record, so no Failed card told it.
  expect(o.agentNow(id).state).toBe("waiting_for_response");
  expect(await o.features()).toEqual(["opencode-key"]);
  await o.call(o.kim, "PUT", "/api/users/Kim/env", {
    values: { OPENCODE_API_KEY: "key-canary" },
  });
  expect(await o.features()).toEqual([]);
});

it("an agent on the key of the server's own env, with no variable of Isomux's, gives the card", async () => {
  const o = await office();
  process.env.OPENCODE_API_KEY = "key-canary";
  o.engine.end = {
    reason: "key_cannot_pay",
    freeModels: ["opencode/free-model"],
  };
  const id = await o.spawn("Ada");
  await o.turn(id);
  expect(await o.features()).toEqual(["opencode-key"]);
  expect(o.agentNow(id).failure!.toldOnCard).toBe(o.kimId);
});

it("a schedule on the card gets no ask of its own, and its maker still hears of it", async () => {
  const o = await office();
  const maker = await o.spawn("Maker", "claude");
  const job = o.schedule("Nightly", { createdByAgentId: maker });
  expect((await o.run(job)).errorReason).toContain(REFUSED);
  expect(await o.features()).toEqual(["opencode-model"]);
  await waitUntil(() => o.told(maker) === 1, "the maker hears");

  // One that failed for another reason first: its own ask goes.
  const own = o.schedule("Weekly");
  o.engine.end = "plain";
  await o.run(own);
  expect(await o.features()).toEqual(["opencode-model", "schedules"]);
  o.engine.end = { reason: "model_gone" };
  await o.run(own);
  expect(await o.features()).toEqual(["opencode-model"]);

  o.engine.end = null;
  await o.run(own);
  expect(await o.features()).toEqual([]);
});

// The gap of the task: the notice counted as told when an agent that cannot
// work took it.
it("a maker that is down itself gets no message: the member's card or ask tells the failure", async () => {
  const o = await office();
  const maker = await o.spawn("Maker");
  await o.turn(maker);
  const covered = o.schedule("Nightly on the card", {
    createdByAgentId: maker,
  });
  expect((await o.run(covered)).errorReason).toContain(REFUSED);
  expect(await o.features()).toEqual(["opencode-model"]);

  o.engine.end = "plain";
  await o.run(
    o.schedule("Nightly of its own", {
      agentType: "claude",
      cwd: join(server!.workDir, "gone"),
      createdByAgentId: maker,
    }),
  );
  expect(await o.features()).toEqual(["opencode-model", "schedules"]);
  await Bun.sleep(30);
  expect(o.told(maker)).toBe(0);
});
