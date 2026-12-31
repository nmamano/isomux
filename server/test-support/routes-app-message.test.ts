// POST /api/app/message - the loop closing: a registered app messaging the agent
// that built it. See internal-docs/agent-apps-design.md section 5.
//
// What these pin that a unit test cannot:
//   - a real app token, minted by a real registration and read out of the
//     environment file the supervisor wrote, reaches this route. Who else may
//     call it is pinned in routes-table-apps.test.ts; a deleted app's token (401) in
//     routes-apps-tokens.test.ts.
//   - the message arrives LABELLED as an app's, both in the receiver's queue and
//     in the prompt the model is handed - and it survives a restart, because the
//     durable queue's validator is a separate boundary from the live queue.
//   - the rate limit answers 429 with a time, and the two budgets are spent at
//     different moments (driven at the handler seam, where a fake limiter can
//     record what was called).
//
// The supervisor is the harness FAKE - systemd is machine-global. Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { officeAuditStore } from "../audit-store.ts";
import { formatAppSenderPrefix } from "../../shared/identity.ts";
import {
  APP_MESSAGE_BURST_LIMIT,
  APP_MESSAGE_DAILY_CAP,
  APP_MESSAGE_MAX_CHARS,
  createAppMessageLimiter,
  type AppMessageLimiter,
} from "../app-message-limits.ts";
import { appsHandlers, type AppsDeps } from "../routes/handlers/apps.ts";
import type { RouteHandlerContext } from "../routes/executor.ts";
import type { AgentInfo, AppRecord, LogEntry } from "../../shared/types.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

// A backend that parks every turn in "thinking" - so a receiver can be held busy
// and its QUEUE inspected. An idle receiver flushes asynchronously, which makes a
// queue assertion a race rather than a test.
const parkingBackend = () =>
  new FakeBackend({
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
  });

interface Res {
  status: number;
  body: unknown;
}

async function post(
  srv: TestServer,
  path: string,
  bearer: string,
  payload?: unknown,
): Promise<Res> {
  const res = await srv.http(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const errOf = (r: Res) =>
  (
    r.body as {
      error?: { code?: string; message?: string; retryAfterSec?: number };
    } | null
  )?.error;

async function spawnAgent(srv: TestServer, name: string): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    // Morgan manages it, as the app owner: an app has its owner agent's reach
    // only when they share the manager.
    "Morgan",
    // Codex: a boot-replay wake starts a FRESH session instead of tripping
    // Claude's resume preflight on the fake session id.
    "codex",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// Seed an office, an agent, and an app that agent registered. Returns the app's
// REAL token - read out of the environment file the (fake) supervisor wrote, the
// same place the running app would read it from.
async function seedApp(
  srv: TestServer,
  appName: string,
): Promise<{
  agent: AgentInfo;
  appToken: string;
  agentToken: string;
  ownerSessionId: string;
}> {
  const owner = await srv.seedOwner("Morgan");
  const ownerId = getUserByName("Morgan")!.id;
  const agent = await spawnAgent(srv, "AppBot");
  const agentToken = mintAgentToken(agent.id, ownerId);
  const reg = await post(srv, "/api/apps", agentToken, {
    name: appName,
    command: "bun run serve.ts",
    memoryMb: 256,
    cpus: 0.5,
    cwd: srv.workDir,
  });
  expect(reg.status).toBe(201);
  const appToken = srv.appSupervisor.tokenFiles.get(appName);
  if (!appToken) throw new Error(`no token file for ${appName}`);
  return { agent, appToken, agentToken, ownerSessionId: owner.rawSessionId };
}

function queueOf(srv: TestServer, agentId: string): AgentInfo["queue"] {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === agentId);
  if (!a) throw new Error(`agent ${agentId} not found`);
  return a.queue;
}

function stateOf(srv: TestServer, agentId: string): string {
  const a = srv.agentManager.getAllAgents().find((x) => x.id === agentId);
  if (!a) throw new Error(`agent ${agentId} not found`);
  return a.state;
}

// Every send the agent's sessions received, flattened - the prompt text the model
// would actually see.
function promptsFor(srv: TestServer, agentId: string): string[] {
  return srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));
}

// user_message entries carrying app provenance, read from the agent's PERSISTED
// log on disk (STATE_ROOT/logs/<agentId>/<session>.jsonl) - the boundary the UI
// reads back, not the live wire.
function appMessageLogEntries(srv: TestServer, agentId: string): LogEntry[] {
  const dir = join(srv.stateRoot, "logs", agentId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf-8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as LogEntry),
    )
    .filter(
      (e) =>
        e.kind === "user_message" && e.metadata?.sender_app_name !== undefined,
    );
}

// One app message over HTTP, for the tests that only care about the status.
const sendAppMessage = (srv: TestServer, appToken: string, text: string) =>
  post(srv, "/api/app/message", appToken, { text });

// --- the happy path, end to end ---------------------------------------------

describe("POST /api/app/message: an app messages the agent that built it", () => {
  it("delivers to that agent, labelled as an app, and survives a restart", async () => {
    let srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { agent, appToken, ownerSessionId } = await seedApp(srv, "habits");

    // Hold the receiver BUSY through the human path, so the message queues
    // instead of flushing while the assertion runs.
    const seeded = await srv.http(`/api/agents/${agent.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "kickoff" }),
      rawSessionId: ownerSessionId,
    });
    expect(seeded.status).toBeLessThan(400);
    await waitUntil(() => stateOf(srv, agent.id) === "thinking", 3000, "busy");

    const sent = await post(srv, "/api/app/message", appToken, {
      text: "nightly run finished: 3 habits logged",
    });
    expect(sent.status).toBe(200);
    expect((sent.body as { queued?: boolean }).queued).toBe(true);

    // THE LABEL, in the queue: the app's name, and no agent or user identity.
    await waitUntil(() => queueOf(srv, agent.id).length === 1, 3000, "queued");
    expect(queueOf(srv, agent.id)[0].sender).toEqual({
      kind: "app",
      appName: "habits",
    });

    // THE DURABLE BOUNDARY. The queue's on-disk validator is separate code from
    // the live queue, so an app-sender item is replayed only if that validator
    // knows the kind. Without its arm this message vanishes at boot, silently.
    srv = await srv.restart();
    server = srv;
    await waitUntil(
      () =>
        promptsFor(srv, agent.id).some((t) =>
          t.includes("nightly run finished"),
        ),
      5000,
      "replayed delivery",
    );

    // THE LABEL, in the prompt the model is handed.
    const prompt = promptsFor(srv, agent.id).find((t) =>
      t.includes("nightly run finished"),
    )!;
    expect(prompt).toContain(
      `${formatAppSenderPrefix("habits")} nightly run finished: 3 habits logged`,
    );
    // Not a member, and not an agent.
    expect(prompt).not.toContain("[Morgan]");
    expect(prompt).not.toContain("agent id:");

    // THE LABEL, in the PERSISTENT log - the surface a human scrolls back
    // through, read off disk rather than off the wire. sender_app_name is what
    // the UI maps to the app label and to "not editable"
    // (describeMessageSender), so a delivery that reached the model correctly
    // but persisted as an anonymous user_message would still read as the member
    // asking for something.
    await waitUntil(
      () => appMessageLogEntries(srv, agent.id).length === 1,
      3000,
      "persisted user_message",
    );
    const persisted = appMessageLogEntries(srv, agent.id)[0];
    expect(persisted.metadata?.sender_app_name).toBe("habits");
    // ...and NOT the metadata of either other sender kind, which is what the
    // UI's human/agent branches key on.
    expect(persisted.metadata?.sender_agent_name).toBeUndefined();
    expect(persisted.metadata?.username).toBeUndefined();
  });
});

// What the apps-server reference tells an app to do after a timeout. The key's
// own rules (a repeat during the first call, a changed body, a failed call) are
// pinned in route-executor.test.ts.
describe("POST /api/app/message: an app sends a message again", () => {
  it("queues the message once per Idempotency-Key", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { agent, appToken, ownerSessionId } = await seedApp(srv, "retrier");
    // A busy receiver keeps each message in its queue.
    const seeded = await srv.http(`/api/agents/${agent.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "kickoff" }),
      rawSessionId: ownerSessionId,
    });
    expect(seeded.status).toBeLessThan(400);
    await waitUntil(() => stateOf(srv, agent.id) === "thinking", 3000, "busy");

    const send = async (key: string) => {
      const res = await srv.http("/api/app/message", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${appToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ text: "backup failed" }),
      });
      expect(res.status).toBe(200);
      const { messageId } = (await res.json()) as { messageId: string };
      return { messageId, replayed: res.headers.get("Idempotency-Replayed") };
    };
    const first = await send("alert-1");
    const repeat = await send("alert-1");
    const next = await send("alert-2");

    // The later message is in the queue, so a second copy of the first one
    // would be there too.
    const queuedIds = () => queueOf(srv, agent.id).map((m) => m.id);
    await waitUntil(
      () => queuedIds().includes(next.messageId),
      3000,
      "the message with the new key",
    );
    expect(queuedIds()).toEqual([first.messageId, next.messageId]);
    expect(repeat).toEqual({ messageId: first.messageId, replayed: "true" });
  });
});

describe("POST /api/app/message: an app messages its configured target", () => {
  it("delivers to the reassigned agent instead of the creator", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { agent, appToken, agentToken } = await seedApp(srv, "alerts");
    const target = await spawnAgent(srv, "AlertOwner");

    const patched = await srv.http("/api/apps/alerts", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${agentToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ messageTargetAgentId: target.id }),
    });
    expect(patched.status).toBe(200);

    const sent = await post(srv, "/api/app/message", appToken, {
      text: "production alert",
    });
    expect(sent.status).toBe(200);
    await waitUntil(
      () =>
        promptsFor(srv, target.id).some((text) =>
          text.includes("production alert"),
        ),
      3000,
      "target delivery",
    );
    expect(promptsFor(srv, agent.id)).not.toContainEqual(
      expect.stringContaining("production alert"),
    );
  });
});

// --- an app names its own target -------------------------------------------
//
// With a live owner agent the app reaches what that agent's own send reaches:
// any live agent. Without one it can message only its configured target.

async function spawnIn(
  srv: TestServer,
  name: string,
  roomId: string,
): Promise<AgentInfo> {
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
    "codex",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

const sendTo = (
  srv: TestServer,
  appToken: string,
  targetAgentId: unknown,
  text: string,
) => post(srv, "/api/app/message", appToken, { text, targetAgentId });

// The targets of the newest apps.sendMessage audit row.
const latestAuditTargets = () =>
  officeAuditStore().list({ operation: "apps.sendMessage", limit: 1 }).items[0]
    ?.targets ?? [];

describe("POST /api/app/message: an app names its target", () => {
  it("delivers to an agent in another room, labelled as the app, and the audit row names it", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { agent, appToken } = await seedApp(srv, "dispatch");
    const elsewhere = srv.agentManager.createRoom("Elsewhere");
    const worker = await spawnIn(srv, "Worker", elsewhere);
    // The enabling condition: the target is outside the owner agent's room.
    expect(worker.roomId).not.toBe(agent.roomId);

    const r = await sendTo(srv, appToken, worker.id, "task for worker");
    expect(r.status).toBe(200);
    await waitUntil(
      () =>
        promptsFor(srv, worker.id).some((t) => t.includes("task for worker")),
      3000,
      "named delivery",
    );
    const prompt = promptsFor(srv, worker.id).find((t) =>
      t.includes("task for worker"),
    )!;
    expect(prompt).toContain(formatAppSenderPrefix("dispatch"));
    expect(promptsFor(srv, agent.id).some((t) => t.includes("task for"))).toBe(
      false,
    );
    expect(latestAuditTargets()).toContain(worker.id);
    expect(latestAuditTargets()).not.toContain(agent.id);

    // A default send's row names the configured target.
    expect((await sendAppMessage(srv, appToken, "default")).status).toBe(200);
    expect(latestAuditTargets()).toContain(agent.id);
  });

  it("refuses a non-string or empty targetAgentId with 400", async () => {
    const srv = await startTestServer();
    server = srv;
    const { appToken } = await seedApp(srv, "bad-target");
    for (const targetAgentId of ["", 7, null, ["x"], { id: "x" }]) {
      const r = await sendTo(srv, appToken, targetAgentId, "hi");
      expect({ targetAgentId, status: r.status, code: errOf(r)?.code }).toEqual(
        { targetAgentId, status: 400, code: "invalid_target" },
      );
    }
  });

  it("answers an unknown or killed target as the owner agent's own send does", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { agent, appToken, agentToken } = await seedApp(srv, "prober");
    const doomed = await spawnIn(srv, "Doomed", agent.roomId);
    await srv.agentManager.kill(doomed.id);

    for (const id of ["agent-does-not-exist", doomed.id]) {
      const byApp = await sendTo(srv, appToken, id, "probe");
      const res = await srv.http(`/api/agents/${id}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${agentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "probe" }),
      });
      const byAgent = { status: res.status, body: await res.json() };
      // The enabling condition: the owner's send refuses it too.
      expect(byAgent.status).toBeGreaterThanOrEqual(400);
      expect({ status: byApp.status, code: errOf(byApp)?.code }).toEqual({
        status: byAgent.status,
        code: errOf(byAgent)?.code,
      });
    }
  });

  it("refuses a named target once the owner agent is gone, and still delivers to the configured one", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { agent, appToken, ownerSessionId } = await seedApp(
      srv,
      "orphan-named",
    );
    const peer = await spawnIn(srv, "Survivor", agent.roomId);
    const patched = await srv.http("/api/apps/orphan-named", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageTargetAgentId: peer.id }),
      rawSessionId: ownerSessionId,
    });
    expect(patched.status).toBe(200);
    expect((await sendTo(srv, appToken, peer.id, "alive")).status).toBe(200);

    await srv.agentManager.kill(agent.id);
    const named = await sendTo(srv, appToken, peer.id, "orphaned");
    expect(named.status).toBe(403);
    expect((await sendAppMessage(srv, appToken, "configured")).status).toBe(
      200,
    );
  });
});

// Who may call it: routes-table-apps.test.ts ("those routes are reachable by an
// app identity ONLY"); a deleted app's token: routes-apps-tokens.test.ts.

// --- what it refuses --------------------------------------------------------

describe("POST /api/app/message: text validation", () => {
  it("refuses missing, empty and whitespace-only text", async () => {
    const srv = await startTestServer();
    server = srv;
    const { appToken } = await seedApp(srv, "validation-app");
    for (const payload of [{}, { text: "" }, { text: "   \n\t " }] as const) {
      const r = await post(srv, "/api/app/message", appToken, payload);
      expect({ payload, status: r.status, code: errOf(r)?.code }).toEqual({
        payload,
        status: 400,
        code: "invalid_text",
      });
    }
  });

  it("refuses text past the cap, and accepts text at it", async () => {
    const srv = await startTestServer();
    server = srv;
    const { appToken } = await seedApp(srv, "length-app");
    const tooLong = await post(srv, "/api/app/message", appToken, {
      text: "x".repeat(APP_MESSAGE_MAX_CHARS + 1),
    });
    expect(tooLong.status).toBe(400);
    expect(errOf(tooLong)?.code).toBe("text_too_long");

    const atCap = await post(srv, "/api/app/message", appToken, {
      text: "x".repeat(APP_MESSAGE_MAX_CHARS),
    });
    expect(atCap.status).toBe(200);
  });
});

describe("POST /api/app/message: the rate limit", () => {
  it("answers 429 with a retry time once the burst is spent", async () => {
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { appToken } = await seedApp(srv, "burst-app");

    for (let i = 0; i < APP_MESSAGE_BURST_LIMIT; i++) {
      const r = await post(srv, "/api/app/message", appToken, {
        text: `msg ${i}`,
      });
      expect({ i, status: r.status }).toEqual({ i, status: 200 });
    }
    const over = await post(srv, "/api/app/message", appToken, {
      text: "one too many",
    });
    expect(over.status).toBe(429);
    expect(errOf(over)?.code).toBe("rate_limited");
    // A number to back off by, not just prose.
    expect(errOf(over)?.retryAfterSec).toBeGreaterThan(0);
  });

  it("does not follow the NAME to the next app that takes it", async () => {
    // Deleting an app frees its name, so a budget keyed by name outlives the app
    // that spent it. Since anyone can register a freed name, an inherited budget
    // is one user's app denying another user's app for up to a day.
    const srv = await startTestServer({ fakeBackend: parkingBackend() });
    server = srv;
    const { appToken, agentToken } = await seedApp(srv, "reused-name");
    for (let i = 0; i < APP_MESSAGE_BURST_LIMIT; i++) {
      await post(srv, "/api/app/message", appToken, { text: `msg ${i}` });
    }
    expect(
      (await post(srv, "/api/app/message", appToken, { text: "over" })).status,
    ).toBe(429);

    const del = await srv.http("/api/apps/reused-name", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    expect(del.status).toBe(204);
    const reg = await post(srv, "/api/apps", agentToken, {
      name: "reused-name",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: srv.workDir,
    });
    expect(reg.status).toBe(201);

    // A different app under the same name, with its own token and its own
    // budget - the clock has not moved, so an inherited one would still block.
    const reborn = srv.appSupervisor.tokenFiles.get("reused-name")!;
    expect(
      (await post(srv, "/api/app/message", reborn, { text: "hi" })).status,
    ).toBe(200);
  });
});

describe("POST /api/app/message: nobody to message", () => {
  it("404s with an actionable message when the agent that registered it is gone", async () => {
    const srv = await startTestServer();
    server = srv;
    const { agent, appToken } = await seedApp(srv, "orphan-app");
    await srv.agentManager.kill(agent.id);

    const r = await post(srv, "/api/app/message", appToken, { text: "hi" });
    expect(r.status).toBe(404);
    expect(errOf(r)?.code).toBe("target_gone");
  });

  it("409s when a PERSON registered the app - there is no agent attached", async () => {
    const srv = await startTestServer();
    server = srv;
    const ownerSession = await srv.seedOwner("Morgan");
    const reg = await srv.http("/api/apps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "human-app",
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: srv.workDir,
      }),
      rawSessionId: ownerSession.rawSessionId,
    });
    expect(reg.status).toBe(201);
    const appToken = srv.appSupervisor.tokenFiles.get("human-app")!;

    const r = await post(srv, "/api/app/message", appToken, { text: "hi" });
    expect(r.status).toBe(409);
    expect(errOf(r)?.code).toBe("no_target");
  });
});

// --- the two budgets, at the handler seam -----------------------------------
//
// WHEN each budget is spent is the load-bearing rule, and it needs a delivery
// that FAILS - which the REST surface cannot stage without killing an agent
// mid-request. Driven through appsHandlers directly, with a limiter that records.

describe("routes/apps: the burst is spent on every attempt, the day only on delivery", () => {
  const record: AppRecord = {
    name: "habits",
    hostLabel: "habits",
    hostGen: 1,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/tmp",
    dataDir: "/tmp/data/habits",
    userId: "u-alice",
    username: "alice",
    createdBy: "AppBot",
    createdByAgentId: "a-1",
    createdAt: 1,
  };

  function recordingLimiter(): {
    limiter: AppMessageLimiter;
    calls: string[];
  } {
    const inner = createAppMessageLimiter();
    const calls: string[] = [];
    return {
      calls,
      limiter: {
        takeBurst: (name) => {
          calls.push(`burst:${name}`);
          return inner.takeBurst(name);
        },
        holdDaily: (name) => {
          calls.push(`hold:${name}`);
          inner.holdDaily(name);
        },
        commitDaily: (name) => {
          calls.push(`daily:${name}`);
          inner.commitDaily(name);
        },
        releaseDaily: (name) => {
          calls.push(`release:${name}`);
          inner.releaseDaily(name);
        },
        forget: (name) => {
          calls.push(`forget:${name}`);
          inner.forget(name);
        },
      },
    };
  }

  const deps = (over: Partial<AppsDeps>): AppsDeps => ({
    appHostingUnsupportedReason: () => null,
    list: () => [record],
    get: () => record,
    register: () => record,
    remove: () => record,
    serverResources: () => ({ memoryMb: 16384, cpus: 8 }),
    update: () => record,
    resolveMessageTarget: () => "ok",
    resolveCreator: () => "unavailable",
    isPrivilegedAgent: () => false,
    // No fit lookup: a slider owner's chosen target never fits here.
    guardDeps: () => ({}) as ReturnType<AppsDeps["guardDeps"]>,
    attributionFor: () => ({ createdBy: "AppBot", username: "alice" }),
    validateCwd: (cwd: string) => ({ ok: true as const, resolved: cwd }),
    projectForList: (_identity, _record, wire) => wire,
    publicUrl: () => null,
    shortUrl: () => null,
    canAccess: () => true,
    registrationGeneration: (app) => app.hostGen,
    thumbnails: {
      write: () => {},
      read: () => null,
      remove: () => {},
      removeRegistration: () => {},
    },
    resolveAgentPath: () => null,
    readThumbnailFile: async () => ({ ok: false }),
    now: () => 1,
    announce: () => {},
    announceRemoved: () => {},
    provisionToken: () => true,
    revokeToken: () => {},
    retireRegistration: () => {},
    invalidateRegistration: () => {},
    install: () => {},
    reinstall: () => {},
    teardown: () => {},
    start: () => {},
    stop: () => {},
    keepOff: () => {},
    restart: () => {},
    states: () => new Map(),
    provablyNotRunning: () => {
      throw new Error("not implemented");
    },
    logs: () => [],
    sendAsApp: () => ({ ok: true as const, messageId: "m-1" }),
    limiter: createAppMessageLimiter(),
    ...over,
  });

  const appCtx = (body: unknown): RouteHandlerContext => ({
    identity: {
      scope: "app",
      userId: "u-alice",
      appName: "habits",
      role: "member",
      capabilities: ["app:message"],
    },
    params: {},
    body,
    rawBody: JSON.stringify(body ?? {}),
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  });

  it("spends both when the receiver accepts", async () => {
    const rec = recordingLimiter();
    const h = appsHandlers(deps({ limiter: rec.limiter }));
    const out = await h["apps.sendMessage"](appCtx({ text: "hi" }));
    expect((out as { kind: string }).kind).toBe("json");
    expect(rec.calls).toEqual(["burst:habits", "hold:habits", "daily:habits"]);
  });

  it("spends the burst but NOT the day when the receiver refuses", async () => {
    const rec = recordingLimiter();
    const h = appsHandlers(
      deps({
        limiter: rec.limiter,
        sendAsApp: () => ({
          ok: false as const,
          status: 409 as const,
          code: "agent_stopped",
          message: "agent_stopped",
        }),
      }),
    );
    const out = await h["apps.sendMessage"](appCtx({ text: "hi" }));
    expect(out).toMatchObject({ kind: "error", status: 409 });
    // The loop is still arrested (burst spent), but a stopped agent has not
    // eaten the app's day - it woke nobody and burned no model tokens.
    expect(rec.calls).toEqual([
      "burst:habits",
      "hold:habits",
      "release:habits",
    ]);
  });

  it("spends NEITHER on a request that was never valid", async () => {
    const rec = recordingLimiter();
    const h = appsHandlers(deps({ limiter: rec.limiter }));
    expect(await h["apps.sendMessage"](appCtx({ text: "  " }))).toMatchObject({
      kind: "error",
      status: 400,
    });
    expect(rec.calls).toEqual([]);
  });

  it("takes the burst slot BEFORE reading the registry, so a doomed loop still pays", async () => {
    const rec = recordingLimiter();
    let reads = 0;
    const h = appsHandlers(
      deps({
        limiter: rec.limiter,
        get: () => {
          reads++;
          return null; // deleted between token resolution and here
        },
      }),
    );
    const out = await h["apps.sendMessage"](appCtx({ text: "hi" }));
    expect(out).toMatchObject({ kind: "error", status: 404 });
    expect(rec.calls).toEqual([
      "burst:habits",
      "hold:habits",
      "release:habits",
    ]);
    expect(reads).toBe(1);
  });

  // Delivery awaits (the member usage cap reads the provider), so the last
  // daily slot is held while a send is in flight.
  function oneSlotLeft(): AppMessageLimiter {
    let t = 0;
    const limiter = createAppMessageLimiter({ now: () => (t += 1) });
    for (let i = 0; i < APP_MESSAGE_DAILY_CAP - 1; i++)
      limiter.commitDaily("habits");
    return limiter;
  }

  it("lets only one of two concurrent sends take the last daily slot", async () => {
    const deliveries: (() => void)[] = [];
    const h = appsHandlers(
      deps({
        limiter: oneSlotLeft(),
        sendAsApp: () =>
          new Promise((resolve) => {
            deliveries.push(() =>
              resolve({ ok: true as const, messageId: "m-1" }),
            );
          }),
      }),
    );
    const first = h["apps.sendMessage"](appCtx({ text: "hi" }));
    const second = h["apps.sendMessage"](appCtx({ text: "hi" }));
    // A refused second call settles at once; an admitted one would wait on
    // its own delivery, so the race reads "pending" instead of hanging.
    const secondOutcome = await Promise.race([
      second,
      new Promise((r) => setTimeout(() => r("pending"), 200)),
    ]);
    expect(deliveries).toHaveLength(1);
    expect(secondOutcome).toMatchObject({
      kind: "error",
      status: 429,
      code: "daily_cap_reached",
    });
    deliveries.forEach((deliver) => deliver());
    expect(await first).toMatchObject({ kind: "json" });
  });

  it("gives the held slot back when the receiver refuses", async () => {
    let refuse = true;
    const h = appsHandlers(
      deps({
        limiter: oneSlotLeft(),
        sendAsApp: async () =>
          refuse
            ? {
                ok: false as const,
                status: 429 as const,
                code: "usage_cap",
                message: "usage_cap",
              }
            : { ok: true as const, messageId: "m-2" },
      }),
    );
    expect(await h["apps.sendMessage"](appCtx({ text: "hi" }))).toMatchObject({
      kind: "error",
      code: "usage_cap",
    });
    refuse = false;
    expect(await h["apps.sendMessage"](appCtx({ text: "hi" }))).toMatchObject({
      kind: "json",
    });
  });

  it("a named target without an owner agent spends the burst but not the day, and never reaches delivery", async () => {
    const rec = recordingLimiter();
    let sends = 0;
    const h = appsHandlers(
      deps({
        limiter: rec.limiter,
        sendAsApp: () => {
          sends++;
          return { ok: true as const, messageId: "m-1" };
        },
      }),
    );
    const out = await h["apps.sendMessage"](
      appCtx({ text: "hi", targetAgentId: "a-2" }),
    );
    expect(out).toMatchObject({ kind: "error", status: 403 });
    expect(sends).toBe(0);
    expect(rec.calls).toEqual([
      "burst:habits",
      "hold:habits",
      "release:habits",
    ]);
  });
});
