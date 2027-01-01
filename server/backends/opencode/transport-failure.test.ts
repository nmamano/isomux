// How an OpenCode 2.1.4 turn fails before or at its prompt (task e47be82a):
// the failed step, the lease, and what the log and the member see. A silent
// stream: transport-silence.test.ts. What the end of a turn cleans up:
// transport-turn-end.test.ts.
import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import { createOpenCodeBackend } from "./adapter.ts";
import { OPENCODE_EVENT_STREAM_LOST_FAILURE } from "./failure-texts.ts";
import { OpenCodeTransport } from "./transport.ts";
import type {
  OpenCodeErrorContext,
  OpenCodeTurnStep,
  SafeOpenCodeError,
} from "./transport-types.ts";
import {
  FAKE_CWD,
  FAKE_PROFILE,
  drivenClock,
  fakeOpenCode,
  fakeSupervisor,
  fakeToolEnvironment,
  framesOf,
  settleUntil,
} from "./fake-opencode-v2.ts";
import { openCodeLogPath } from "./profile-paths.ts";
import type { OpenCodeSupervisor } from "./supervisor.ts";
import type { NormalizedEvent } from "../types.ts";
import { createAgentManager } from "../../agent-manager.ts";
import { OfficeState } from "../../../shared/office-state.ts";
import { STATE_ROOT } from "../../config.ts";
import { setClearDelayForTests } from "../../restart-wake.ts";

const CANARY = "LOCAL_FAILURE_HEADER_SECRET_CANARY";
const secretFailure = Object.assign(
  new Error(`Authorization: Bearer ${CANARY}`),
  { code: "ConnectionRefused", headers: { authorization: CANARY } },
);

const cleanups: (() => void | Promise<void>)[] = [];
// The wait before a line or a recovery that a server stop would cancel.
const CLEAR_DELAY_MS = 100;
beforeAll(() => setClearDelayForTests(CLEAR_DELAY_MS));
afterAll(() => setClearDelayForTests(null));

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// ---------------------------------------------------------------------------
// The failed step of a turn that fails before or at its prompt.

type Stage =
  | "acquire"
  | "session"
  | "session-json"
  | "begin"
  | "events"
  | "recover"
  | "environment"
  | "mcp"
  | "config"
  | "plugin"
  | "instructions"
  | "model"
  | "body"
  | "reader"
  | "prompt"
  | "end"
  | "race";

function stageHarness(stage: Stage) {
  let ended = 0;
  let settles = 0;
  let recoveries = 0;
  const fake = fakeOpenCode({
    sessionId: "failure-session",
    status: {
      ...(stage === "session" ? { "session.create": 503 } : {}),
      ...(stage === "events" || stage === "recover" ? { event: 502 } : {}),
      ...(stage === "environment" ? { "session.environment": 503 } : {}),
      ...(stage === "mcp" ? { "mcp.list": 503 } : {}),
      ...(stage === "config" ? { config: 503 } : {}),
      ...(stage === "plugin" ? { plugin: 503 } : {}),
      ...(stage === "instructions" ? { instructions: 503 } : {}),
      ...(stage === "model" ? { "model.select": 503 } : {}),
      ...(stage === "prompt" ? { prompt: 504 } : {}),
    },
    override: (route, { init }) => {
      if (stage === "session-json" && route === "session.create")
        return new Response("{");
      if (route !== "event" && route !== "prompt") return undefined;
      if (route === "event" && stage === "body") return new Response(null);
      if (route === "event" && (stage === "reader" || stage === "end"))
        return new Response(
          new ReadableStream({
            start(controller) {
              if (stage === "reader") controller.error(secretFailure);
              else controller.close();
            },
          }),
        );
      if (route === "prompt" && stage === "race") {
        fake.failStreams();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        });
      }
      return undefined;
    },
  });
  cleanups.push(fake.restore);
  const supervisor = {
    profileDir: FAKE_PROFILE,
    toolEnvironment: async (
      env: Record<string, string | undefined> | undefined,
    ) => fakeToolEnvironment(env),
    acquire: async () => {
      if (stage === "acquire") throw secretFailure;
      let held = true;
      const endHold = () => {
        if (held) settles++;
        held = false;
      };
      const lease = (await fakeSupervisor().supervisor.acquire()) as object;
      // A live pid: the manager path activates the authority broker on it.
      return Object.assign(lease, {
        pid: process.pid,
        settle: endHold,
        beginTurn: async () => {
          if (stage === "begin") throw secretFailure;
        },
        recoverBeforePrompt: async () => {
          recoveries++;
          if (stage === "recover") throw secretFailure;
        },
        endTurn: () => {
          ended++;
        },
        release: endHold,
      });
    },
  } as unknown as OpenCodeSupervisor;
  return {
    fake,
    supervisor,
    ended: () => ended,
    settles: () => settles,
    recoveries: () => recoveries,
  };
}

// The last column is the step the journal line names (task 8d9561a5).
const stages: Array<
  [Stage, string | null, string, number | undefined, OpenCodeTurnStep]
> = [
  ["acquire", "OpenCode turn failed", "Error", undefined, "acquire"],
  ["session", "OpenCode turn failed", "Error", 503, "session"],
  ["session-json", "OpenCode turn failed", "SyntaxError", undefined, "session"],
  ["begin", "OpenCode turn failed", "Error", undefined, "begin_turn"],
  ["events", "OpenCode turn failed", "Error", 502, "event_stream"],
  ["body", "OpenCode turn failed", "Error", undefined, "event_stream"],
  ["recover", "OpenCode turn failed", "Error", undefined, "recovery"],
  ["environment", "OpenCode turn failed", "Error", 503, "environment"],
  ["mcp", "OpenCode turn failed", "Error", 503, "mcp"],
  ["config", "OpenCode turn failed", "Error", 503, "config"],
  ["plugin", "OpenCode turn failed", "Error", 503, "safety_plugin"],
  ["instructions", "OpenCode turn failed", "Error", 503, "instructions"],
  ["model", "OpenCode turn failed", "Error", 503, "model"],
  // null: the stream was lost (a read error or an end), and the member reads
  // the lost-stream line; the cause stays in the error sink (task 69853093).
  ["reader", null, "Error", undefined, "event_stream"],
  ["prompt", "OpenCode turn failed", "Error", 504, "prompt"],
  ["end", null, "Error", undefined, "event_stream"],
  ["race", null, "Error", undefined, "event_stream"],
];

for (const [stage, context, name, statusCode, step] of stages) {
  it(`reports ${stage} failure once with safe class, status and step`, async () => {
    const harness = stageHarness(stage);
    const errors: SafeOpenCodeError[] = [];
    const steps: (OpenCodeTurnStep | undefined)[] = [];
    const events: NormalizedEvent[] = [];
    const transport = new OpenCodeTransport({
      supervisor: harness.supervisor,
      cwd: FAKE_CWD,
      model: "provider/model",
      systemPrompt: "system",
      toolEnvironment: async () => ({ PATH: "/usr/bin:/bin" }),
      // No time passes: the catalog load that a 503 leaves waiting must not
      // ask again during a later case.
      deadlineScheduler: drivenClock().scheduler,
      safeErrorSink: (error, context) => {
        errors.push(error);
        steps.push(context?.step);
      },
    });
    cleanups.push(() => transport.close());
    await transport.send([{ type: "text", text: "go" }], (event) =>
      events.push(event),
    );
    await settleUntil(() => events.some((e) => e.kind === "turn_completed"));
    const code = ["acquire", "begin", "reader", "recover"].includes(stage)
      ? "ConnectionRefused"
      : stage === "race"
        ? "ECONNRESET"
        : undefined;
    expect(errors, "safe error projection").toEqual([
      {
        name,
        ...(code ? { code } : {}),
        ...(statusCode === undefined ? {} : { statusCode }),
      },
    ]);
    expect(
      events.filter((event) => event.kind === "turn_completed"),
      "single failed completion",
    ).toEqual([
      {
        kind: "turn_completed",
        status: "failed",
        error:
          context === null
            ? OPENCODE_EVENT_STREAM_LOST_FAILURE
            : `${context} (${name}${code ? `/${code}` : ""}; HTTP status: ${statusCode ?? "unavailable"}).`,
        ...(context === null ? { engineDied: true } : {}),
      },
    ]);
    expect(steps, "the journal names the failed step").toEqual([step]);
    expect(
      JSON.stringify({ errors, events }),
      "no raw error fields",
    ).not.toContain(CANARY);
    expect(harness.ended(), "balanced turn lease").toBe(
      ["acquire", "session", "session-json", "begin"].includes(stage) ? 0 : 1,
    );
    // Task 8d9561a5: the hold an acquire takes keeps a pending server
    // replacement waiting.
    expect(harness.settles(), "the acquire's hold ended").toBe(
      stage === "acquire" ? 0 : 1,
    );
    expect(harness.fake.prompts(), "no prompt after an early failure").toBe(
      stage === "prompt" || stage === "race" ? 1 : 0,
    );
    expect(harness.recoveries(), "recovery stays before the prompt").toBe(
      ["events", "body", "recover"].includes(stage) ? 1 : 0,
    );
  });
}

// ---------------------------------------------------------------------------
// Leases and initialization, which no protocol change touches.

function gatedSupervisor(acquireGate?: Promise<void>) {
  let acquires = 0;
  let releases = 0;
  let settles = 0;
  let ended = 0;
  const supervisor = {
    acquire: async () => {
      acquires++;
      if (acquireGate) await acquireGate;
      let held = true;
      const endHold = () => {
        if (held) settles++;
        held = false;
      };
      const lease = (await fakeSupervisor().supervisor.acquire()) as object;
      return Object.assign(lease, {
        settle: endHold,
        endTurn: () => {
          ended++;
        },
        release: () => {
          endHold();
          releases++;
        },
      });
    },
  } as unknown as OpenCodeSupervisor;
  return {
    supervisor,
    acquires: () => acquires,
    releases: () => releases,
    settles: () => settles,
    ended: () => ended,
  };
}

// Task 63efb5b1: the supervisor counts a lease until its release.
it("releases a lease that an acquire returns after close", async () => {
  const fake = fakeOpenCode();
  cleanups.push(fake.restore);
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const lease = gatedSupervisor(gate);
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
  });
  const read = transport.getSessionMessages().then(
    () => "read",
    () => "rejected",
  );
  transport.close();
  open();
  expect(await read).toBe("rejected");
  expect(lease.acquires()).toBe(1);
  expect(lease.releases()).toBe(1);
});

it("releases the lease of a failed initialization when the next one acquires", async () => {
  const fake = fakeOpenCode({ status: { "session.create": 503 } });
  cleanups.push(fake.restore);
  const lease = gatedSupervisor();
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
  });
  for (let attempt = 0; attempt < 2; attempt++)
    expect(
      await transport.getSessionMessages().then(
        () => "read",
        () => "rejected",
      ),
    ).toBe("rejected");
  expect(lease.acquires()).toBe(2);
  expect(lease.releases()).toBe(1);
  transport.close();
  expect(lease.releases()).toBe(2);
});

// Task 63efb5b1: two initializations in flight both acquired.
it("shares one acquire between two callers in flight, and only its owner ends the hold", async () => {
  const fake = fakeOpenCode({ hold: { messages: "always" } });
  cleanups.push(fake.restore);
  let openAcquire = () => {};
  const lease = gatedSupervisor(
    new Promise<void>((resolve) => (openAcquire = resolve)),
  );
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
  });
  cleanups.push(() => transport.close());
  let read = false;
  const owner = transport.getSessionMessages().then(() => {
    read = true;
  });
  const joiner = transport.deleteSession();
  openAcquire();
  await joiner;
  expect(lease.acquires()).toBe(1);
  expect(read, "the owner's work still runs").toBe(false);
  expect(lease.settles(), "the joiner ends no hold").toBe(0);
  await settleUntil(() => fake.heldCount("messages") > 0);
  fake.release("messages");
  await owner;
  expect(lease.settles()).toBe(1);
});

it("starts a turn that waited for another caller's initialization with the session", async () => {
  const fake = fakeOpenCode({ sessionId: "failure-session" });
  cleanups.push(fake.restore);
  let openAcquire = () => {};
  const lease = gatedSupervisor(
    new Promise<void>((resolve) => (openAcquire = resolve)),
  );
  const events: NormalizedEvent[] = [];
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
  });
  cleanups.push(() => transport.close());
  const read = transport.getSessionMessages();
  const sent = transport.send([{ type: "text", text: "go" }], (event) =>
    events.push(event),
  );
  openAcquire();
  await Promise.all([read, sent]);
  expect(lease.acquires()).toBe(1);
  expect(events.filter((event) => event.kind === "system_init")).toEqual([
    {
      kind: "system_init",
      sessionId: "failure-session",
      model: "provider/model",
    },
  ]);
  expect(fake.prompts(), "the turn began and sent its prompt").toBe(1);
});

// Task 8d9561a5: a turn that failed inside acquire had no lease.
it("names OpenCode's log when the turn fails before acquire returns a lease", async () => {
  const contexts: (OpenCodeErrorContext | undefined)[] = [];
  const transport = new OpenCodeTransport({
    supervisor: {
      profileDir: "/profiles/acquire-failure",
      acquire: async () => {
        throw new Error("replacement failed");
      },
    } as unknown as OpenCodeSupervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
    agentId: "agent-acquire",
    safeErrorSink: (_error, context) => contexts.push(context),
  });
  cleanups.push(() => transport.close());
  await transport.send([{ type: "text", text: "go" }], () => {});
  expect(contexts).toEqual([
    expect.objectContaining({
      agentId: "agent-acquire",
      step: "acquire",
      openCodeLog: openCodeLogPath("/profiles/acquire-failure"),
    }),
  ]);
});

it("drops unreviewed exception fields and still settles if the error observer throws", async () => {
  const error = Object.assign(new Error(CANARY), {
    name: CANARY,
    code: CANARY,
    status: Infinity,
    headers: { secret: CANARY },
  });
  const errors: SafeOpenCodeError[] = [];
  const events: NormalizedEvent[] = [];
  const transport = new OpenCodeTransport({
    supervisor: {
      acquire: async () => {
        throw error;
      },
    } as unknown as OpenCodeSupervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
    safeErrorSink: (safe) => {
      errors.push(safe);
      throw new Error(CANARY);
    },
  });
  cleanups.push(() => transport.close());
  const consoleSpy = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => consoleSpy.mockRestore());
  await transport.send([{ type: "text", text: "go" }], (event) =>
    events.push(event),
  );
  expect(errors).toEqual([{ name: "UnknownError", code: "UnknownCode" }]);
  expect(events).toEqual([
    {
      kind: "turn_completed",
      status: "failed",
      error:
        "OpenCode turn failed (UnknownError/UnknownCode; HTTP status: unavailable).",
    },
  ]);
  expect(consoleSpy.mock.calls).toEqual([["OpenCode error sink failed."]]);
});

it("does not recover when closure aborts the initial event subscription", async () => {
  const fake = fakeOpenCode({ hold: { event: "always" } });
  cleanups.push(fake.restore);
  const lease = fakeSupervisor();
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
  });
  const sending = transport.send([{ type: "text", text: "go" }], () => {});
  await settleUntil(() => fake.heldCount("event") > 0);
  transport.close();
  await sending;
  expect(lease.recoveries()).toBe(0);
});

it("persists reader failure class, code and status in the agent log", async () => {
  const harness = stageHarness("reader");
  const errors: SafeOpenCodeError[] = [];
  const backend = createOpenCodeBackend({
    supervisor: harness.supervisor,
    safeErrorSink: (error) => errors.push(error),
  });
  const settled = Promise.withResolvers<void>();
  let agentId = "";
  const streamed: string[] = [];
  const mgr = createAgentManager({
    resolveBackend: () => ({
      ...backend,
      oneShotPrompt: async () => "test topic",
    }),
    officeState: new OfficeState({
      rooms: [{ id: "failure-room", name: "Failure room", prompt: null }],
    }),
    initialRooms: [],
    eventSink: (event) => {
      if (event.type === "log_entry" && event.entry.agentId === agentId)
        streamed.push(event.entry.content);
      if (
        event.type === "agent_updated" &&
        event.agentId === agentId &&
        event.changes.state === "error"
      )
        settled.resolve();
    },
  });
  mgr.configureAgentTurnDeps();
  const info = await mgr.spawn(
    "Failure tracer",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "failure-room",
    undefined,
    "provider/model",
    "high",
    undefined,
    "opencode",
  );
  agentId = info!.id;
  try {
    mgr.enqueueMessage(agentId, {
      sender: { kind: "user", username: "tester" },
      text: "go",
    });
    await settled.promise;
    const expected = OPENCODE_EVENT_STREAM_LOST_FAILURE;
    // A cut stream could be the server's stop: its line waits
    // CLEAR_DELAY_MS for the stop to show (task 51c187f4).
    const deadline = Date.now() + CLEAR_DELAY_MS + 2000;
    while (!streamed.includes(expected) && Date.now() < deadline)
      await Bun.sleep(20);
    expect(errors, "manager safe error sink").toEqual([
      { name: "Error", code: "ConnectionRefused" },
    ]);
    expect(JSON.stringify(mgr.getAgentLogs(agentId))).not.toContain(CANARY);
    expect(streamed, "live agent error trace").toContain(expected);
    expect(
      mgr
        .getAgentLogs(agentId)
        .filter((entry) => entry.kind === "error")
        .map((entry) => entry.content),
      "cached agent error trace",
    ).toEqual([expected]);
    let persisted = "";
    for await (const path of new Bun.Glob("**/*.jsonl").scan(
      join(STATE_ROOT, "logs", agentId),
    )) {
      persisted += await Bun.file(
        join(STATE_ROOT, "logs", agentId, path),
      ).text();
    }
    expect(persisted, "persisted agent error trace").toContain(expected);
    expect(persisted, "persisted trace scrubs raw message").not.toContain(
      CANARY,
    );
    expect(harness.fake.prompts(), "reader failure prevents the prompt").toBe(
      0,
    );
  } finally {
    await mgr.kill(agentId);
  }
});

it("does not report intentional closure as a turn failure", async () => {
  const holder: { transport?: OpenCodeTransport } = {};
  const fake = fakeOpenCode({
    override: (route, { init }) => {
      if (route !== "prompt") return undefined;
      holder.transport?.close();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
        if (init?.signal?.aborted)
          reject(new DOMException("aborted", "AbortError"));
      });
    },
  });
  cleanups.push(fake.restore);
  const errors: SafeOpenCodeError[] = [];
  const events: NormalizedEvent[] = [];
  const transport = new OpenCodeTransport({
    supervisor: fakeSupervisor().supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    systemPrompt: "system",
    safeErrorSink: (error) => errors.push(error),
  });
  holder.transport = transport;
  await transport.send([{ type: "text", text: "go" }], (event) =>
    events.push(event),
  );
  expect(errors).toEqual([]);
  expect(events.filter((event) => event.kind === "turn_completed")).toEqual([]);
});

// Nil, 2026-10-19 (task 9251ff1d): a request that reaches the transport after
// its turn settled gets no card, and OpenCode gets a reject.
for (const agent of [undefined, "build"]) {
  it(`refuses a request that arrives after the turn settles${agent ? " in agent mode" : ""}`, async () => {
    const f = framesOf("failure-session");
    const fake = fakeOpenCode({
      sessionId: "failure-session",
      override: (route, { emit }) => {
        if (route !== "prompt") return undefined;
        const response = new Response(null);
        Object.defineProperty(response, "ok", {
          get() {
            // The frame reaches the reader before send() handles the failed
            // prompt answer.
            emit(f.asked("late", "pwd"));
            throw secretFailure;
          },
        });
        return response;
      },
    });
    cleanups.push(fake.restore);
    const events: NormalizedEvent[] = [];
    const transport = new OpenCodeTransport({
      supervisor: fakeSupervisor().supervisor,
      cwd: FAKE_CWD,
      model: "provider/model",
      systemPrompt: "system",
      ...(agent ? { agent } : {}),
    });
    cleanups.push(() => transport.close());
    await transport.send([{ type: "text", text: "go" }], (event) =>
      events.push(event),
    );
    await settleUntil(
      () =>
        fake.replies.length > 0 ||
        events.some((event) => event.kind === "approval_request"),
    );
    expect(
      events.map((event) => event.kind),
      "the turn failed first, and no card followed it",
    ).toEqual(["system_init", "turn_completed"]);
    // MUTANT (agent mode): the safety handler allows the late request.
    expect(fake.replies.map((r) => [r.id, r.body])).toEqual([
      ["late", { decision: "reject" }],
    ]);
    await transport.approve("late", { kind: "allow_once" });
    expect(
      fake.replies,
      "an answer after the refusal sends nothing",
    ).toHaveLength(1);
  });
}
