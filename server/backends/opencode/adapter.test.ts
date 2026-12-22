import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getBackend } from "../index.ts";
import type { CreateSessionOptions, NormalizedEvent } from "../types.ts";
import {
  buildOpenCodePromptParts,
  createOpenCodeBackend,
  OPENCODE_ONE_SHOT_DIR,
} from "./adapter.ts";
import { folderPath } from "./catalog.ts";
import { OpenCodeSupervisor } from "./supervisor.ts";
import { OpenCodeFreeLimitError } from "./errors.ts";
import { OneShotUsageLimitError } from "../one-shot-errors.ts";
import {
  OPENCODE_AUTH_FAILURE,
  OPENCODE_EVENT_STREAM_DEADLINE_MS,
  openCodeModelUnavailableFailure,
} from "./transport.ts";
import { STATE_ROOT } from "../../config.ts";
import { evaluateProposedAction } from "../../safety-policy.ts";
import {
  REPEAT_REFUSAL_LIMIT,
  REPEAT_REFUSAL_STOP,
} from "../../repeat-refusal.ts";
import { AGENT_ROOT } from "../../split/roots.ts";
import {
  fakeOpenCode,
  fakeSupervisor,
  fakeToolEnvironment,
  framesOf,
  modelRow,
  type FakeOptions,
  type FakeTurn,
  type Frame,
} from "./fake-opencode-v2.ts";
import {
  livePhase,
  openCodeLiveConfig,
  OPENCODE_LIVE_MODELS_CATALOG,
  openCodeLiveLaunchEnv,
  openCodeMockProvider,
} from "../../test-support/opencode-live-config.ts";
import { removeStateDir } from "../../test-support/temp-state.ts";

const LIVE = process.env.ISOMUX_TEST_OPENCODE === "1";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const liveCleanup: Array<() => Promise<void> | void> = [];
const liveProviderTargets = new Map<string, string>();
let liveServer: Promise<OpenCodeSupervisor> | undefined;
// A live case registers its provider path before it asks for the shared server.
// Default runs never call this function and therefore never start this fixture.
function liveSupervisor(): Promise<OpenCodeSupervisor> {
  return (liveServer ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), "isomux-opencode-live-"));
    liveCleanup.push(() => rm(root, { recursive: true, force: true }));
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const [, key, ...path] = url.pathname.split("/");
        const target = liveProviderTargets.get(key);
        if (!target)
          return new Response("Unknown live provider path", { status: 404 });
        return fetch(
          new Request(`${target}/${path.join("/")}${url.search}`, request),
        );
      },
    });
    liveCleanup.push(() => proxy.stop(true));
    const provider = (path: string) =>
      openCodeMockProvider(`http://127.0.0.1:${proxy.port}/${path}/v1`, {
        modelConfig: {
          limit: { context: 100000, output: 10000 },
          variants: ["high", "low", "none", "thinking"].map((id) => ({ id })),
        },
      });
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(root, "profile"),
      serverCwd: root,
      idleShutdownMs: 100,
      launchEnv: openCodeLiveLaunchEnv(join(root, "profile")),
      modelsCatalog: OPENCODE_LIVE_MODELS_CATALOG,
      config: openCodeLiveConfig("gate/gate-model", {
        gate: provider("reply"),
        tools: provider("tools"),
      }),
    });
    liveCleanup.push(() =>
      livePhase("shared server teardown", () => supervisor.shutdown()),
    );
    const lease = await livePhase("shared server start", () =>
      supervisor.acquire(),
    );
    liveCleanup.push(() => lease.release());
    return supervisor;
  })());
}
afterAll(async () => {
  if (!LIVE)
    expect(
      liveServer,
      "Default adapter tests must not start the live OpenCode fixture",
    ).toBeUndefined();
  for (const dispose of liveCleanup.splice(0).reverse()) await dispose();
});

const opts: CreateSessionOptions = {
  agentId: "agent-opencode-tracer",
  cwd: "/tmp",
  systemPrompt: "test",
  modelFamily: "opencode/fake",
  effort: "high",
  permissionMode: "default",
};

async function rejected(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("Expected promise to reject.");
}

describe("OpenCode auth detection", () => {
  // A login card for a model the account cannot use would mislead.
  it("reads only the authentication failure as an auth error", () => {
    const backend = getBackend("opencode");
    expect(backend.detectAuthError(OPENCODE_AUTH_FAILURE)).toBe(true);
    expect(
      backend.detectAuthError(
        openCodeModelUnavailableFailure("opencode-go/deepseek-v4-pro"),
      ),
    ).toBe(false);
  });
});

describe("OpenCode pinned transport", () => {
  function controlledBackstop(delayMs: number) {
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let callback: (() => void) | undefined;
    let handle: ReturnType<typeof setTimeout> | undefined;
    let now = 0;
    let armed = false;
    let cleared = false;
    let captures = 0;
    // 1cc892ff: only the one-shot budget is virtual. Transport timers with
    // other delays and Bun.sleep (SSE delivery/cleanup) retain their real clocks.
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: Bun.TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms !== delayMs) return realSetTimeout(fn, ms, ...args);
      captures++;
      callback = () => fn(...args);
      armed = true;
      // A real handle preserves clearTimeout's contract without a live deadline.
      handle = realSetTimeout(() => {}, 2_147_483_647);
      return handle;
    }) as typeof setTimeout);
    const clear = spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
      if (handle !== undefined && id === handle) {
        armed = false;
        cleared = true;
      }
      // Bun, Node and DOM contribute separate overloads for this same native
      // function. The spy accepts their union and forwards the handle unchanged.
      (realClearTimeout as (value: typeof id) => void)(id);
    });
    cleanup.push(() => {
      timer.mockRestore();
      clear.mockRestore();
      if (handle !== undefined) realClearTimeout(handle);
    });
    return {
      advance(ms: number) {
        now += ms;
        expect(captures).toBe(1);
        if (armed && now >= delayMs) {
          armed = false;
          callback!();
        }
      },
      expectCleared() {
        expect(captures).toBe(1);
        expect(cleared).toBe(true);
        expect(armed).toBe(false);
      },
    };
  }

  // A 2.1.4 stand-in for one-shot and session tests. Its models: one paid,
  // two free, each with a 200k context and a 10k output limit.
  const ONE_SHOT_SESSION = "one-shot-session";
  const oneShot = framesOf(ONE_SHOT_SESSION);
  const gateModels = () => [
    modelRow("gate", "paid", { name: "Paid" }),
    modelRow("gate", "alternate", {
      name: "Another free model",
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
    }),
    modelRow("gate", "free", {
      name: "Free",
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
    }),
  ];
  // A turn of the one-shot session: the fake swaps INBOX for its input id.
  const oneShotTurn = (frames: object[]): FakeTurn => ({
    frames: [oneShot.delivered("INBOX"), ...frames] as Frame[],
    session: ONE_SHOT_SESSION,
    inbox: "INBOX",
  });

  function oneShotHarness(
    turns: FakeTurn[],
    timeoutMs = 100,
    options: FakeOptions = {},
  ) {
    const fake = fakeOpenCode({
      sessionId: ONE_SHOT_SESSION,
      models: gateModels,
      turns,
      ...options,
    });
    cleanup.push(fake.restore);
    const { supervisor } = fakeSupervisor();
    return {
      fake,
      backend: createOpenCodeBackend({
        supervisor,
        oneShotTimeoutMs: timeoutMs,
      }),
      deletes: () => fake.count("delete"),
    };
  }

  async function untilCompleted(
    session: ReturnType<
      ReturnType<typeof createOpenCodeBackend>["createSession"]
    >,
  ) {
    for await (const event of session.stream())
      if (event.kind === "turn_completed") return event;
    return undefined;
  }

  it("logs redacted provider errors through the default production sink", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    cleanup.push(() => logged.mockRestore());
    const harness = oneShotHarness(
      [
        oneShotTurn([
          oneShot.failed({
            type: "provider.error",
            status: 503,
            message:
              "Incorrect API key provided: sk-abcdefghijklmnopqrstuvwxyz123456",
          }),
        ]),
      ],
      2_000,
    );
    const session = harness.backend.createSession({
      ...opts,
      modelFamily: "gate/free",
    });
    cleanup.push(() => session.close());
    await session.send("fail");
    expect((await untilCompleted(session))?.status).toBe("failed");
    const entry = logged.mock.calls.find((args) => args[0] === "[opencode]");
    expect(entry).toBeDefined();
    const cause = JSON.parse(String(entry![1]));
    expect(cause).toMatchObject({ name: "provider.error", statusCode: 503 });
    expect(cause.message).toContain("REDACTED");
    expect(cause.message).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
  });

  it("journals a silent event stream through the default production sink", async () => {
    // The stream deadline is virtual; every other timer keeps its real clock.
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const deadlines = new Map<unknown, () => void>();
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: Bun.TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms !== OPENCODE_EVENT_STREAM_DEADLINE_MS)
        return realSetTimeout(fn, ms, ...args);
      // A real handle keeps clearTimeout's contract without a live deadline.
      const handle = realSetTimeout(() => {}, 2_147_483_647);
      deadlines.set(handle, () => (fn as (...a: unknown[]) => void)(...args));
      return handle;
    }) as typeof setTimeout);
    const clear = spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
      deadlines.delete(id);
      (realClearTimeout as (value: typeof id) => void)(id);
    });
    const logged = spyOn(console, "error").mockImplementation(() => {});
    cleanup.push(() => {
      for (const handle of deadlines.keys())
        realClearTimeout(handle as ReturnType<typeof setTimeout>);
      timer.mockRestore();
      clear.mockRestore();
      logged.mockRestore();
    });
    // OpenCode takes the input and then sends nothing. The health probe
    // gets a 404, so the silence ends with the server marked. The taken
    // input keeps the turn from a retry (task 824be3df).
    const harness = oneShotHarness([oneShotTurn([])], 100, {
      status: { info: 404 },
    });
    const session = harness.backend.createSession({
      ...opts,
      modelFamily: "gate/free",
    });
    cleanup.push(() => session.close());
    await session.send("wait");
    // The delivery frame re-arms the deadline: fire the one armed after it.
    await harness.fake.played();
    const until = Date.now() + 2_000;
    while (harness.fake.prompts() === 0 || deadlines.size !== 1) {
      if (Date.now() > until) break;
      await Bun.sleep(5);
    }
    expect(harness.fake.prompts(), "the prompt went out").toBe(1);
    expect(deadlines.size, "one armed stream deadline").toBe(1);
    for (const fire of [...deadlines.values()]) fire();
    expect((await untilCompleted(session))?.status).toBe("failed");
    const silences = logged.mock.calls.filter(
      (args) =>
        args[0] === "[opencode]" &&
        JSON.parse(String(args[1])).event === "event_stream_silent",
    );
    expect(silences).toHaveLength(1);
  });

  // Task 69853093: a drop before OpenCode answered the prompt fails at once,
  // with its line.
  it("journals a dropped event stream through the default production sink", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    cleanup.push(() => logged.mockRestore());
    const harness = oneShotHarness([oneShotTurn([])], 100, {
      override: (route, { init }) => {
        if (route !== "prompt") return undefined;
        harness.fake.failStreams();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        });
      },
    });
    const session = harness.backend.createSession({
      ...opts,
      modelFamily: "gate/free",
    });
    cleanup.push(() => session.close());
    await session.send("drop");
    expect((await untilCompleted(session))?.status).toBe("failed");
    const drops = logged.mock.calls.filter(
      (args) =>
        args[0] === "[opencode]" &&
        JSON.parse(String(args[1])).event === "event_stream_dropped",
    );
    expect(drops).toHaveLength(1);
  });

  const topicTurn = () =>
    oneShotTurn([
      oneShot.stepStarted("msg_topic"),
      oneShot.textDelta("msg_topic", "Topic label"),
      oneShot.textEnded("msg_topic", "Topic label"),
      oneShot.stepEnded("msg_topic"),
      oneShot.succeeded(),
    ]);

  for (const modelFamily of ["gate/paid", "gate/free"]) {
    it(`routes one-shot marker only to selected model ${modelFamily}`, async () => {
      const harness = oneShotHarness([topicTurn()], 2_000);
      const marker = "SYNTHETIC_TOPIC_ROUTING_MARKER";
      const result = await harness.backend
        .oneShotPrompt(marker, { modelFamily })
        .catch((error: unknown) => error);
      // Check every HTTP body before checking the reply or the error text.
      expect(
        harness.fake.requests
          .filter((request) =>
            JSON.stringify(request.body ?? "").includes(marker),
          )
          .map((request) => request.path),
      ).toEqual([`/api/session/${ONE_SHOT_SESSION}/prompt`]);
      expect(harness.fake.calls("POST", /\/model$/).map((r) => r.body)).toEqual(
        [
          {
            model: expect.objectContaining({
              providerID: "gate",
              id: modelFamily.split("/")[1],
            }),
          },
        ],
      );
      expect(result).toBe("Topic label");
    });
  }

  it("runs a topic label in the neutral one-shot folder, never the agent's folder", async () => {
    const harness = oneShotHarness([topicTurn()], 2_000);
    const agentFolder = "/srv/member-project";
    expect(
      await harness.backend.oneShotPrompt("label", {
        cwd: agentFolder,
        modelFamily: "gate/free",
      }),
    ).toBe("Topic label");
    expect(
      JSON.stringify(
        harness.fake.requests.map((r) => [r.path, r.query.toString(), r.body]),
      ),
    ).not.toContain(agentFolder);
    const folders = new Set(
      harness.fake.requests.flatMap((request) => {
        const folder = request.query.get("location[directory]");
        return folder === null ? [] : [folder];
      }),
    );
    expect([...folders]).toEqual([OPENCODE_ONE_SHOT_DIR]);
    expect(
      harness.fake.calls("POST", /^\/api\/session$/)[0].body,
    ).toMatchObject({
      location: { directory: OPENCODE_ONE_SHOT_DIR },
    });
    expect(
      OPENCODE_ONE_SHOT_DIR.startsWith(`${AGENT_ROOT}/`),
      "in agent space",
    ).toBe(true);
  });

  for (const modelFamily of ["retired/preference", ""]) {
    it(`skips one-shot marker for unavailable selection ${JSON.stringify(modelFamily)}`, async () => {
      const harness = oneShotHarness([topicTurn()], 2_000);
      const marker = "SYNTHETIC_TOPIC_SKIP_MARKER";
      const result = await harness.backend
        .oneShotPrompt(marker, { modelFamily })
        .catch((error: unknown) => error);
      expect(
        harness.fake.requests.filter((request) =>
          JSON.stringify(request.body ?? "").includes(marker),
        ),
      ).toEqual([]);
      expect(harness.fake.count("session.create")).toBe(0);
      expect(result).toBeInstanceOf(Error);
    });
  }

  // 2.1.4's input leaves out the cache and its output leaves out reasoning,
  // so a step's context is the sum of the five counts.
  const measuredTurn = (...steps: [string, object][]) =>
    oneShotTurn([
      ...steps.map(([message, tokens]) =>
        oneShot.stepEnded(message, tokens as never),
      ),
      oneShot.succeeded(),
    ]);

  // Task de7a5f14: the prompt answer names the input, and a frozen server
  // keeps an answered input as a pending inbox row that a later prompt
  // promotes (task 824be3df). So an input the conversation does not hold
  // is withdrawn before the office sends it again.
  describe("input ids and settleInputs", () => {
    function settleHarness(held: unknown[], options: FakeOptions = {}) {
      const harness = oneShotHarness([], 2_000, {
        pendingInputs: true,
        messages: () => held,
        ...options,
      });
      const session = harness.backend.resumeSession(ONE_SHOT_SESSION, {
        ...opts,
        modelFamily: "gate/free",
      });
      cleanup.push(() => session.close());
      return { ...harness, session };
    }
    const cancels = (fake: ReturnType<typeof fakeOpenCode>) =>
      fake
        .calls("DELETE", /\/inbox\/[^/]+$/)
        .map((request) => decodeURIComponent(request.path.split("/").pop()!));

    // MUTANTS: send returning nothing (dies on the receipt); a held input
    // withdrawn anyway (dies on the cancels).
    it("names an input with the prompt answer's id; one the conversation holds stays", async () => {
      const held: unknown[] = [];
      const { fake, session } = settleHarness(held);
      const receipt = await session.send("taken");
      expect(receipt).toEqual({ inputId: fake.input(1) });
      held.push({ id: fake.input(1), type: "user" });
      expect(await session.settleInputs!([fake.input(1)])).toEqual(
        new Set([fake.input(1)]),
      );
      expect(cancels(fake)).toEqual([]);
    });

    // MUTANT: no withdraw for an input the conversation lacks (dies on the
    // row state: the resend would go in beside it).
    it("withdraws an input the conversation does not hold", async () => {
      const { fake, session } = settleHarness([]);
      await session.send("lost");
      expect(fake.inboxRow(fake.input(1))?.state).toBe("pending");
      expect(await session.settleInputs!([fake.input(1)])).toEqual(new Set());
      expect(fake.inboxRow(fake.input(1))?.state).toBe("cancelled");
    });

    // MUTANTS: a failed withdraw answered as "not saved" (dies on null); a
    // failed message read answered the same.
    for (const route of ["inbox.list", "messages"] as const) {
      it(`cannot tell when ${route} fails`, async () => {
        const { fake, session } = settleHarness([], {
          status: { [route]: 500 },
        });
        await session.send("lost");
        expect(await session.settleInputs!([fake.input(1)])).toBeNull();
      });
    }
  });

  it("reports context fullness from the latest complete OpenCode step", async () => {
    const harness = oneShotHarness([
      measuredTurn(
        [
          "msg_earlier",
          {
            input: 577_000,
            output: 682,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        ],
        [
          "msg_latest",
          {
            input: 913,
            output: 79,
            reasoning: 0,
            cache: { read: 28_928, write: 0 },
          },
        ],
      ),
    ]);
    const session = harness.backend.createSession({
      ...opts,
      modelFamily: "gate/free",
    });
    cleanup.push(() => session.close());
    await session.send("measure");
    await untilCompleted(session);
    expect(await session.getContextUsage()).toEqual({
      model: "gate/free",
      totalTokens: 29_920,
      maxTokens: 200_000,
      percentage: 14.96,
      categories: [
        { name: "Input", tokens: 913 },
        { name: "Cached input", tokens: 28_928 },
        { name: "Cache creation", tokens: 0 },
        { name: "Output", tokens: 79 },
        { name: "Reasoning", tokens: 0 },
      ],
      // OpenCode keeps 15% of the window free.
      compactAtTokens: 170_000,
    });
  });

  it("degrades a failed lazy model-limit lookup to no context sample", async () => {
    const harness = oneShotHarness(
      [
        measuredTurn([
          "msg_a",
          { input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        ]),
      ],
      100,
      { status: { catalog: 500 } },
    );
    const session = harness.backend.createSession({
      ...opts,
      modelFamily: "gate/free",
    });
    cleanup.push(() => session.close());
    await session.send("measure");
    await untilCompleted(session);
    expect(await session.getContextUsage()).toBeNull();
  });

  it("reports context fullness after resuming an OpenCode session", async () => {
    const harness = oneShotHarness([
      measuredTurn([
        "msg_a",
        {
          input: 1_000,
          output: 500,
          reasoning: 100,
          cache: { read: 48_400, write: 0 },
        },
      ]),
    ]);
    const session = harness.backend.resumeSession(ONE_SHOT_SESSION, {
      ...opts,
      modelFamily: "gate/free",
    });
    cleanup.push(() => session.close());
    await session.send("resume and measure");
    await untilCompleted(session);
    expect(await session.getContextUsage()).toMatchObject({
      model: "gate/free",
      totalTokens: 50_000,
      maxTokens: 200_000,
      percentage: 25,
    });
  });

  it("denies unattended one-shot tool requests with a reason before the timeout backstop", async () => {
    const timeoutMs = 100;
    const clock = controlledBackstop(timeoutMs);
    const asked = oneShot.asked("per_one_shot", "printf one-shot");
    const harness = oneShotHarness(
      [{ ...oneShotTurn([asked]), waitForReplies: true }],
      timeoutMs,
    );
    const result = rejected(
      harness.backend.oneShotPrompt("label", {
        cwd: "/tmp",
        modelFamily: "gate/free",
        systemPrompt: "label only",
      }),
    );
    // A failed prompt also ends this wait, so an early backstop fails the
    // reply assertion instead of hanging on a reply that can never arrive.
    const replied = (async () => {
      while (harness.fake.replies.length === 0) await Bun.sleep(2);
    })();
    await Promise.race([replied, result]);
    clock.advance(timeoutMs);
    const error = await result;
    // R1: the reason goes to OpenCode, so the model reads why.
    expect(harness.fake.replies.map((r) => r.body)).toEqual([
      { decision: "reject", message: expect.stringMatching(/\S/) },
    ]);
    expect(error).toHaveProperty("message", expect.stringMatching(/timed out/));
    clock.expectCleared();
    expect(harness.deletes()).toBe(1);
  });

  it("fails unattended one-shot questions instead of waiting", async () => {
    const timeoutMs = 100;
    const clock = controlledBackstop(timeoutMs);
    const harness = oneShotHarness(
      [
        oneShotTurn([
          {
            type: "form.created",
            created: 1_500,
            data: {
              form: {
                id: "frm_one_shot",
                sessionID: ONE_SHOT_SESSION,
                title: "Questions",
                metadata: {
                  kind: "question",
                  tool: { messageID: "msg_q", id: "call_q" },
                },
                fields: [],
              },
            },
          },
        ]),
      ],
      timeoutMs,
    );
    expect(
      await rejected(
        harness.backend.oneShotPrompt("label", {
          cwd: "/tmp",
          modelFamily: "gate/free",
          systemPrompt: "label only",
        }),
      ),
    ).toHaveProperty(
      "message",
      expect.stringContaining("requested interactive input"),
    );
    clock.expectCleared();
    expect(harness.deletes()).toBe(1);
  });

  it("bounds a one-shot that emits no terminal event", async () => {
    const harness = oneShotHarness([oneShotTurn([])], 10);
    const timer = spyOn(globalThis, "setTimeout");
    cleanup.push(() => timer.mockRestore());
    expect(
      await rejected(
        harness.backend.oneShotPrompt("label", {
          cwd: "/tmp",
          modelFamily: "gate/free",
          systemPrompt: "label only",
        }),
      ),
    ).toHaveProperty("message", expect.stringContaining("timed out"));
    // Check the backstop budget without depending on CPU scheduling.
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 10);
    expect(harness.deletes()).toBe(1);
  });
  // Task a5c551e4: the office's check of the free models stops at the free
  // usage limit, which every free model shares. The one-shot names it with a
  // type, so no caller reads OpenCode's sentence.
  it("rejects a one-shot refused with the free usage limit as OpenCodeFreeLimitError, and another refusal not", async () => {
    const freeModels = () => [
      modelRow("opencode", "free", {
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      }),
    ];
    const refusedWith = async (type: string) => {
      const harness = oneShotHarness(
        [
          oneShotTurn([
            oneShot.failed({
              type,
              status: 429,
              message: "Free usage limit reached.",
            }),
          ]),
        ],
        2_000,
        { models: freeModels },
      );
      return rejected(
        harness.backend.oneShotPrompt("label", {
          cwd: "/tmp",
          modelFamily: "opencode/free",
          systemPrompt: "label only",
        }),
      );
    };
    expect(
      (await refusedWith("provider.free-limit")) instanceof
        OpenCodeFreeLimitError,
    ).toBe(true);
    expect(
      (await refusedWith("provider.quota")) instanceof OpenCodeFreeLimitError,
    ).toBe(false);
  });
  // Task 7357b4b9: every plan limit rejects a one-shot as a usage limit,
  // with the reset when OpenCode gives one, so the topic and summary wait
  // for it. Another refusal stays a plain failure.
  it("rejects a one-shot refused with a plan limit as OneShotUsageLimitError with its reset", async () => {
    const resetsAt = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString();
    const refusedWith = async (error: Record<string, unknown>) => {
      const harness = oneShotHarness(
        [oneShotTurn([oneShot.failed(error)])],
        2_000,
        {
          models: () => [
            modelRow("opencode", "paid", {
              cost: [{ input: 1, output: 1, cache: { read: 0, write: 0 } }],
            }),
          ],
        },
      );
      return rejected(
        harness.backend.oneShotPrompt("label", {
          cwd: "/tmp",
          modelFamily: "opencode/paid",
          systemPrompt: "label only",
        }),
      );
    };
    const go = await refusedWith({
      type: "provider.go-limit",
      status: 402,
      message: "OpenCode Go weekly usage limit reached.",
      response: { body: JSON.stringify({ error: { resetsAt } }) },
    });
    expect(go instanceof OneShotUsageLimitError).toBe(true);
    expect(go instanceof OpenCodeFreeLimitError).toBe(false);
    expect((go as OneShotUsageLimitError).resetsAtMs).toBe(
      Date.parse(resetsAt),
    );
    // A plan limit with no reset is still a usage limit, with none.
    const quota = await refusedWith({
      type: "provider.quota",
      status: 429,
      message: "Quota exceeded for this plan.",
    });
    expect(quota instanceof OneShotUsageLimitError).toBe(true);
    expect((quota as OneShotUsageLimitError).resetsAtMs).toBeUndefined();
    // One model's budget leaves the other models: no usage limit.
    const model = await refusedWith({
      type: "provider.model-budget-limit",
      status: 402,
      message: "Model budget reached.",
    });
    expect(model instanceof OneShotUsageLimitError).toBe(false);
    expect(model).toHaveProperty("message", expect.stringMatching(/\S/));
  });
  it("uses the shared attachment notice contract and fails empty input safe", async () => {
    const agentId = `opencode-attachment-${Date.now()}`;
    const files = join(STATE_ROOT, "logs", agentId, "files");
    await mkdir(files, { recursive: true });
    await writeFile(join(files, "proof.txt"), "proof");
    cleanup.push(() => removeStateDir(join(STATE_ROOT, "logs", agentId)));
    expect(
      buildOpenCodePromptParts(
        "inspect",
        [
          {
            filename: "proof.txt",
            originalName: "proof.txt",
            mediaType: "text/plain",
            size: 5,
          },
          {
            filename: "missing.txt",
            originalName: "missing.txt",
            mediaType: "text/plain",
            size: 1,
          },
        ],
        agentId,
      ),
    ).toEqual([
      { type: "text", text: "inspect" },
      {
        type: "text",
        text: expect.stringContaining(
          '[Attachment: "proof.txt" (text/plain, 5 B) saved at ',
        ),
      },
    ]);
    expect(buildOpenCodePromptParts("", undefined, agentId)).toEqual([
      { type: "text", text: "" },
    ]);
  });

  it("refuses every entry without stable environment identity", async () => {
    const backend = createOpenCodeBackend();
    const refusal = "OpenCode session environment identity is required.";
    expect(() =>
      backend.createSession({ ...opts, modelFamily: "gate/gate-model" }),
    ).toThrow(refusal);
    expect(() => backend.inspectStoredSession("stored", opts)).toThrow(refusal);
    const listed = await backend.listModels({ cwd: "/tmp" }).then(
      () => null,
      (error: unknown) => (error as Error).message,
    );
    expect(listed).toBe(refusal);
  });

  // Task eecaaedc: a session with no model set gets its own refusal, not the
  // one for a malformed model id: a path that starts a session without the
  // office's default fill must tell the member to pick a model.
  it("refuses a session with no model with its own error, not the malformed-model one", () => {
    const backend = createOpenCodeBackend();
    const thrown = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("expected a throw");
    };
    const malformed = thrown(() =>
      backend.createSession({ ...opts, modelFamily: "no-slash" }),
    );
    for (const start of [
      () => backend.createSession({ ...opts, modelFamily: "" }),
      () => backend.resumeSession("stored", { ...opts, modelFamily: "" }),
    ]) {
      const unset = thrown(start);
      expect(unset).not.toBe(malformed);
      expect(unset).not.toBe(
        "OpenCode session environment identity is required.",
      );
    }
  });

  // R7: the 2.1.4 prompt carries no agent, model or system prompt. Each
  // session runs its turn with its own model, instructions and the agent of
  // its current permission mode, also when it was created in another mode.
  it("runs each session's turn with its model, its instructions and the agent of its mode", async () => {
    let nextSession = 0;
    const fake = fakeOpenCode({
      nextSessionId: () => `session-${++nextSession}`,
      models: () => [
        modelRow("alpha", "model-one"),
        modelRow("beta", "model-two"),
        modelRow("gamma", "model-three"),
      ],
    });
    cleanup.push(fake.restore);
    const backend = createOpenCodeBackend({
      supervisor: fakeSupervisor().supervisor,
    });
    const first = backend.createSession({
      ...opts,
      modelFamily: "alpha/model-one",
      env: { MEMBER_VARIABLE: "first" },
    });
    const second = backend.createSession({
      ...opts,
      modelFamily: "beta/model-two",
      permissionMode: "bypassPermissions",
      interactive: true,
      env: { MEMBER_VARIABLE: "second" },
    });
    // Created in the default mode elsewhere (the fake's sessions start as
    // build), resumed here.
    const resumed = backend.resumeSession("session-3", {
      ...opts,
      systemPrompt: "updated after resume",
      modelFamily: "gamma/model-three",
    });
    // An unattended bypass caller (a cron run) gets the narrower profile,
    // though its session was created as build.
    const unattended = backend.resumeSession("session-cron", {
      ...opts,
      modelFamily: "alpha/model-one",
      permissionMode: "bypassPermissions",
    });
    for (const session of [first, second, resumed, unattended])
      cleanup.push(() => session.close());
    const firstInit = first.stream()[Symbol.asyncIterator]().next();
    const secondInit = second.stream()[Symbol.asyncIterator]().next();
    const resumedInit = resumed.stream()[Symbol.asyncIterator]().next();
    await first.send("first");
    await second.send("second");
    await resumed.send("resumed");
    await unattended.send("unattended");
    expect((await firstInit).value).toEqual({
      kind: "system_init",
      sessionId: "session-1",
      model: "alpha/model-one",
    });
    expect((await secondInit).value).toEqual({
      kind: "system_init",
      sessionId: "session-2",
      model: "beta/model-two",
    });
    expect((await resumedInit).value).toEqual({
      kind: "system_init",
      sessionId: "session-3",
      model: "gamma/model-three",
    });
    // MUTANT: the agent set only at create leaves the cron run on build.
    expect(fake.promptLog).toEqual([
      { session: "session-1", text: "first", agent: "build" },
      {
        session: "session-2",
        text: "second",
        agent: "isomux-interactive-bypass",
      },
      { session: "session-3", text: "resumed", agent: "build" },
      { session: "session-cron", text: "unattended", agent: "isomux-cron" },
    ]);
    const bySession = (method: string, pattern: RegExp) =>
      fake
        .calls(method, pattern)
        .map((r) => [
          r.path.split("/")[r.path.split("/").indexOf("session") + 1],
          r.body,
        ]);
    expect(bySession("POST", /\/model$/)).toEqual([
      [
        "session-1",
        { model: { providerID: "alpha", id: "model-one", variant: "high" } },
      ],
      [
        "session-2",
        { model: { providerID: "beta", id: "model-two", variant: "high" } },
      ],
      [
        "session-3",
        { model: { providerID: "gamma", id: "model-three", variant: "high" } },
      ],
      [
        "session-cron",
        { model: { providerID: "alpha", id: "model-one", variant: "high" } },
      ],
    ]);
    // 1010dd4b: each conversation's shell commands get the tool environment
    // of the env it started with, from the supervisor.
    // MUTANT: one environment per server, or the member's env as it is.
    expect(bySession("PUT", /\/environment$/)).toEqual([
      [
        "session-1",
        { variables: fakeToolEnvironment({ MEMBER_VARIABLE: "first" }) },
      ],
      [
        "session-2",
        { variables: fakeToolEnvironment({ MEMBER_VARIABLE: "second" }) },
      ],
      ["session-3", { variables: fakeToolEnvironment(undefined) }],
      ["session-cron", { variables: fakeToolEnvironment(undefined) }],
    ]);
    expect(bySession("PUT", /instructions\/entries\/isomux$/)).toEqual([
      ["session-1", { value: "test" }],
      ["session-2", { value: "test" }],
      ["session-3", { value: "updated after resume" }],
      ["session-cron", { value: "test" }],
    ]);
  }, 10_000);

  // Real subprocess contract: run with bun run test:opencode.
  const replyScenario = (async function* () {
    const root = await mkdtemp(join(tmpdir(), "isomux-opencode-adapter-"));
    liveCleanup.push(() => rm(root, { recursive: true, force: true }));
    const providerRequests: Array<{ path: string; body: string }> = [];
    const mock = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        providerRequests.push({
          path: url.pathname,
          body: await request.clone().text(),
        });
        if (url.pathname === "/v1/models") {
          return Response.json({
            object: "list",
            data: [{ id: "gate-model", object: "model" }],
          });
        }
        if (url.pathname !== "/v1/chat/completions")
          return new Response("not found", { status: 404 });
        const stream = new ReadableStream({
          start(controller) {
            const send = (value: unknown) =>
              controller.enqueue(
                `data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`,
              );
            send({
              id: "gate",
              object: "chat.completion.chunk",
              created: 1,
              model: "gate-model",
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    content: "OpenCode real tracer reply.",
                  },
                  finish_reason: null,
                },
              ],
            });
            send({
              id: "gate",
              object: "chat.completion.chunk",
              created: 1,
              model: "gate-model",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            });
            send("[DONE]");
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    liveCleanup.push(() => mock.stop(true));
    liveProviderTargets.set("reply", `http://127.0.0.1:${mock.port}`);
    const supervisor = await liveSupervisor();
    const contractShapes: string[] = [];
    const bindingAgents: Array<{ sessionId: string; agent?: string }> = [];
    const backend = createOpenCodeBackend({
      supervisor,
      contractShapeSink: (shape) => contractShapes.push(shape),
      bindingAgentSink: (sessionId, agent) =>
        bindingAgents.push({ sessionId, agent }),
    });
    const discovered = await backend.listModels({ cwd: root });
    // The mock declares cost {input: 0, output: 0}, so free detection must
    // mark it - a discovery result WITHOUT isFree here would mean the
    // measured-cost predicate silently stopped reading the payload.
    const gateModel = discovered.find(
      (model) => model.id === "gate/gate-model",
    );
    expect(gateModel).toMatchObject({
      id: "gate/gate-model",
      // 2.1.4 model rows name the provider by its id.
      label: "gate - Gate model",
      isFree: true,
      // Task ef863241: the gate provider is set up in OpenCode config, and
      // the real server says so (GET /api/provider activation "enabled").
      providerFromConfig: true,
    });
    expect(gateModel?.supportedEfforts).toContainEqual({ level: "low" });
    expect(gateModel?.supportedEfforts).toContainEqual({ level: "high" });
    expect(
      gateModel?.supportedEfforts.some(({ level }) => level === "none"),
    ).toBe(false);
    expect(
      gateModel?.supportedEfforts.some(({ level }) => level === "thinking"),
    ).toBe(false);
    expect(discovered.some((model) => model.id.startsWith("offline/"))).toBe(
      false,
    );
    // Task 51aa8b13: the server read the supervisor's empty models catalog,
    // so only the config's providers list models. With the models.dev
    // catalog, its providers that need no key (OpenCode's own) list too.
    expect(
      [...new Set(discovered.map((model) => model.id.split("/")[0]))].sort(),
    ).toStrictEqual(["gate", "tools"]);
    expect(JSON.stringify(discovered)).not.toContain("test-only");
    const skippedMarker = "SYNTHETIC_RETIRED_TOPIC_MARKER";
    const beforeSkipped = providerRequests.length;
    const skipped = await backend
      .oneShotPrompt(skippedMarker, {
        cwd: root,
        modelFamily: "retired/preference",
        systemPrompt: "You only label.",
      })
      .catch((error: unknown) => error);
    expect(
      providerRequests.filter((request) =>
        request.body.includes(skippedMarker),
      ),
    ).toEqual([]);
    expect(
      providerRequests
        .slice(beforeSkipped)
        .some((request) => request.path === "/v1/chat/completions"),
    ).toBe(false);
    expect(skipped).toBeInstanceOf(Error);
    yield; // Discovery and rejected model are complete.
    expect(
      await backend.oneShotPrompt("label this conversation", {
        cwd: root,
        modelFamily: "gate/gate-model",
        systemPrompt: "You only label.",
      }),
    ).toBe("OpenCode real tracer reply.");
    const discoveryLease = await supervisor.acquire();
    const discoveryPid = discoveryLease.pid;
    discoveryLease.release();
    const session = backend.createSession({
      ...opts,
      cwd: root,
      modelFamily: "gate/gate-model",
      permissionMode: "bypassPermissions",
      interactive: true,
    });
    const eventsPromise = (async () => {
      const events: NormalizedEvent[] = [];
      for await (const event of session.stream()) {
        events.push(event);
        if (event.kind === "turn_completed") return events;
      }
      return events;
    })();
    await session.send("hello from Isomux");
    const events = await eventsPromise;
    expect(events[0]).toMatchObject({
      kind: "system_init",
      model: "gate/gate-model",
    });
    expect(events.filter((event) => event.kind === "assistant_text")).toEqual([
      { kind: "assistant_text", text: "OpenCode real tracer reply." },
    ]);
    expect(events.at(-1)).toMatchObject({
      kind: "turn_completed",
      status: "completed",
    });
    const sessionLease = await supervisor.acquire();
    expect(sessionLease.pid).toBe(discoveryPid);
    sessionLease.release();
    expect([...new Set(contractShapes)].sort()).toEqual(
      await Bun.file(
        join(import.meta.dir, "fixtures", "s1b-text-contract.json"),
      ).json(),
    );
    yield; // Reply and the captured transport contract are complete.
    const secondTurn = (async () => {
      const turn: NormalizedEvent[] = [];
      for await (const event of session.stream()) {
        turn.push(event);
        if (event.kind === "turn_completed") return turn;
      }
      return turn;
    })();
    await session.send("second parent turn");
    await secondTurn;
    const parentBefore = await backend.getSessionMessages(
      events[0].kind === "system_init" ? events[0].sessionId! : "",
      root,
    );
    const parentId =
      events[0].kind === "system_init" ? events[0].sessionId! : "";
    const defaultReplacement = backend.resumeSession(parentId, {
      ...opts,
      cwd: root,
      modelFamily: "gate/gate-model",
      permissionMode: "default",
      interactive: true,
    });
    defaultReplacement.close();
    expect(
      await backend.getSessionMessages(parentId, root, {
        cwd: root,
        modelFamily: "gate/gate-model",
        permissionMode: "default",
        interactive: true,
        environmentKey: "rebound",
        environmentRevision: "rebound",
      }),
    ).toEqual(parentBefore);
    const target = parentBefore.filter((message) => message.role === "user")[1];
    if (!target)
      throw new Error("OpenCode parent did not record a second user turn");
    const fork = await backend.forkSessionBeforeMessage(parentId, target.uuid, {
      cwd: root,
      modelFamily: "gate/gate-model",
      permissionMode: "default",
      interactive: true,
      environmentKey: "rebound",
      environmentRevision: "rebound",
    });
    expect(fork.kind).toBe("fork");
    if (fork.kind !== "fork") throw new Error("OpenCode fork was not linked");
    expect(
      bindingAgents.findLast((binding) => binding.sessionId === parentId),
    ).toEqual({ sessionId: parentId, agent: undefined });
    expect(
      bindingAgents.findLast((binding) => binding.sessionId === fork.sessionId),
    ).toEqual({ sessionId: fork.sessionId, agent: undefined });
    expect(bindingAgents).not.toContainEqual({
      sessionId: fork.sessionId,
      agent: "isomux-interactive-bypass",
    });
    const childBefore = await backend.getSessionMessages(fork.sessionId, root);
    expect(childBefore.map((message) => message.text)).toEqual([
      "hello from Isomux",
      "OpenCode real tracer reply.",
    ]);
    session.close();
    const child = backend.resumeSession(fork.sessionId, {
      ...opts,
      cwd: root,
      modelFamily: "gate/gate-model",
    });
    const childTurn = (async () => {
      for await (const event of child.stream()) {
        if (event.kind === "turn_completed") return;
      }
    })();
    await child.send("edited second turn");
    await childTurn;
    child.close();
    const parentAfter = await backend.getSessionMessages(parentId, root);
    expect(parentAfter).toEqual(parentBefore);
    yield; // Parent history, fork, and child reply are complete.
  })();
  let completedReplySteps = 0;
  const replySteps = [
    "discovers models and rejects a retired model through the real OpenCode contract",
    "returns one reply through the real OpenCode HTTP and SSE contract",
    "preserves history and forks a child through the real OpenCode contract",
  ];
  for (const [index, name] of replySteps.entries()) {
    it.skipIf(!LIVE)(
      name,
      async () => {
        expect(
          completedReplySteps,
          `Requires successful real OpenCode step ${index}: ${replySteps[index - 1] ?? "initial state"}`,
        ).toBe(index);
        const step = await livePhase(name, () => replyScenario.next());
        expect(
          step.done,
          `Real OpenCode step ${index + 1} did not reach its completion event`,
        ).toBe(false);
        completedReplySteps++;
      },
      40_000,
    );
  }

  // 2.4.4 answers /api/model at once, with no model or a short list until
  // the folder's plugins finish setup (upstream #63814), and /api/plugin
  // lists no row until then (tasks 2f759503, be6635ff). With the empty live
  // models catalog the short list is empty, so this case cannot tell a kept
  // short list from a full one: catalog.test.ts does that over the fake.
  it.skipIf(!LIVE)(
    "lists every model in a folder whose plugin setup is slow",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "isomux-opencode-slow-"));
      liveCleanup.push(() => rm(root, { recursive: true, force: true }));
      await mkdir(join(root, ".opencode", "plugins"), { recursive: true });
      await writeFile(
        join(root, ".opencode", "plugins", "slow.js"),
        'export default { id: "isomux.test.slow", async setup() { await new Promise((r) => setTimeout(r, 6000)); } };\n',
      );
      const supervisor = await liveSupervisor();
      // The folder's plugin row count when the listing sent its first
      // request, read by the test itself just before that request.
      let rowsAtStart: number | undefined;
      const realFetch = globalThis.fetch;
      const spy = spyOn(globalThis, "fetch").mockImplementation((async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (
          rowsAtStart === undefined &&
          url.searchParams.get("location[directory]") === root
        ) {
          const plugins = await realFetch(
            new URL(folderPath("/api/plugin", root), url.origin),
            { headers: init?.headers },
          );
          const body = (await plugins.json()) as { data?: unknown };
          rowsAtStart = Array.isArray(body.data) ? body.data.length : -1;
        }
        return realFetch(input, init);
      }) as typeof fetch);
      cleanup.push(() => spy.mockRestore());
      const models = await livePhase("slow plugin folder listing", () =>
        createOpenCodeBackend({ supervisor }).listModels({ cwd: root }),
      );
      // The condition: the listing began before the folder's plugins were
      // active.
      expect(rowsAtStart, "plugin rows when the listing began").toBe(0);
      // MUTANT: no wait for the plugin rows.
      expect(models.map((model) => model.id)).toContain("gate/gate-model");
    },
    40_000,
  );

  // 2.4.4 runs every subagent in the background (upstream #63382): the
  // owned turn ends with the agent's "started" reply, and when the child goes
  // idle OpenCode wakes the agent's session with the child's result and runs
  // an execution Isomux did not send. It shows as a turn of its own
  // (Backend.engineTurns, task be6635ff). Each case has its own server and
  // model mock: the mock tells the agent's first request, the child's, the
  // agent's request after the tool and the woken one apart, and records which
  // of the child's and the woken requests were cut.
  const GRANDCHILD_TASK = "NESTED-TASK go";
  async function liveSubagentSession(
    name: string,
    // child "after the turn": each request of the child waits for the end of
    // the agent's own turn. grandchild: how long the subagent works that the
    // child starts with childTool (its prompt is GRANDCHILD_TASK).
    delays: {
      child: number | "after the turn";
      afterTool: number;
      woken: number;
      grandchild?: number;
    },
    // The child's first answer calls this tool, and its next one is text.
    childTool?: { name: string; args: Record<string, unknown> },
    // Who answers every request with childTool, without end (task
    // bf05ce14): the child, or the agent itself, which then starts no child.
    repeat?: "child" | "agent",
  ) {
    const root = await mkdtemp(join(tmpdir(), `isomux-opencode-${name}-`));
    liveCleanup.push(() => rm(root, { recursive: true, force: true }));
    const START = `START-HELPER-${name}`;
    const CHILD_TASK = `CHILD-TASK-${name}`;
    const seen = {
      child: 0,
      childCut: 0,
      // The agent's own requests with childTool (repeat: "agent").
      agentRepeats: 0,
      woken: 0,
      wokenCut: 0,
      // The subagent of the child, and the child woken by its report.
      grandchild: 0,
      grandchildCut: 0,
      childWoken: 0,
      childWokenCut: 0,
      // What the child's request after its tool carries, and the turn ends
      // shown when it came.
      childToolResults: [] as string[],
      endsAtChildToolResult: -1,
      // The woken request's message.
      wokenText: "",
    };
    // Waits `ms`, and counts a request the server cut meanwhile.
    const wait = async (request: Request, ms: number, cut: () => void) => {
      await Promise.race([
        Bun.sleep(ms),
        new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        ),
      ]);
      if (request.signal.aborted) cut();
    };
    const mock = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/v1/models")
          return Response.json({
            object: "list",
            data: [{ id: "gate-model", object: "model" }],
          });
        if (url.pathname !== "/v1/chat/completions")
          return new Response("not found", { status: 404 });
        const body = (await request.json()) as {
          messages?: Array<{ role?: string; content?: unknown }>;
          tools?: Array<{ function?: { name?: string } }>;
        };
        const messages = body.messages ?? [];
        const lastUser = messages.findLastIndex((m) => m.role === "user");
        const userText = JSON.stringify(messages[lastUser]?.content ?? "");
        const afterTool = messages
          .slice(lastUser + 1)
          .some((m) => m.role === "tool");
        const offersSubagent = (body.tools ?? []).some(
          (tool) => tool.function?.name === "subagent",
        );
        let delta: Record<string, unknown>;
        let finish = "stop";
        const ofChild = messages.some(
          (m) =>
            m.role === "user" && JSON.stringify(m.content).includes(CHILD_TASK),
        );
        if (userText.includes(GRANDCHILD_TASK)) {
          seen.grandchild++;
          await wait(
            request,
            delays.grandchild ?? 0,
            () => seen.grandchildCut++,
          );
          delta = { content: "GRANDCHILD-OWN-TEXT" };
        } else if (ofChild && userText.includes("background-result")) {
          seen.childWoken++;
          await wait(request, delays.woken, () => seen.childWokenCut++);
          delta = { content: "CHILD-WOKE" };
        } else if (userText.includes("background-result")) {
          seen.woken++;
          seen.wokenText = userText;
          await wait(request, delays.woken, () => seen.wokenCut++);
          delta = { content: "PARENT-WOKE" };
        } else if (userText.includes(CHILD_TASK)) {
          seen.child++;
          if (delays.child === "after the turn") {
            const deadline = Date.now() + 20_000;
            while (ends() === 0 && Date.now() < deadline) await Bun.sleep(20);
          } else await wait(request, delays.child, () => seen.childCut++);
          if (childTool && (!afterTool || repeat === "child")) {
            if (afterTool)
              for (const m of messages.slice(lastUser + 1))
                if (m.role === "tool")
                  seen.childToolResults.push(
                    typeof m.content === "string"
                      ? m.content
                      : JSON.stringify(m.content),
                  );
            finish = "tool_calls";
            delta = {
              tool_calls: [
                {
                  index: 0,
                  id: "call_child_tool",
                  type: "function",
                  function: {
                    name: childTool.name,
                    arguments: JSON.stringify(childTool.args),
                  },
                },
              ],
            };
          } else {
            if (afterTool) {
              seen.endsAtChildToolResult = ends();
              for (const m of messages.slice(lastUser + 1))
                if (m.role === "tool")
                  seen.childToolResults.push(
                    typeof m.content === "string"
                      ? m.content
                      : JSON.stringify(m.content),
                  );
            }
            delta = { content: "CHILD-OWN-TEXT" };
          }
        } else if (
          childTool &&
          repeat === "agent" &&
          userText.includes(START)
        ) {
          seen.agentRepeats++;
          finish = "tool_calls";
          delta = {
            tool_calls: [
              {
                index: 0,
                id: `call_agent_${seen.agentRepeats}`,
                type: "function",
                function: {
                  name: childTool.name,
                  arguments: JSON.stringify(childTool.args),
                },
              },
            ],
          };
        } else if (userText.includes(`NEXT-${name}`)) {
          delta = { content: "NEXT-ANSWER" };
        } else if (offersSubagent && !afterTool && userText.includes(START)) {
          finish = "tool_calls";
          delta = {
            tool_calls: [
              {
                index: 0,
                id: "call_subagent",
                type: "function",
                function: {
                  name: "subagent",
                  arguments: JSON.stringify({
                    agent: "general",
                    description: "live helper",
                    prompt: CHILD_TASK,
                  }),
                },
              },
            ],
          };
        } else {
          if (afterTool) await wait(request, delays.afterTool, () => {});
          delta = { content: afterTool ? "STARTED-HELPER" : "Live title" };
        }
        const base = {
          id: "gate",
          object: "chat.completion.chunk",
          created: 1,
          model: "gate-model",
        };
        const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
        return new Response(
          chunk({
            ...base,
            choices: [
              { index: 0, delta: { role: "assistant" }, finish_reason: null },
            ],
          }) +
            chunk({
              ...base,
              choices: [{ index: 0, delta, finish_reason: null }],
            }) +
            chunk({
              ...base,
              choices: [{ index: 0, delta: {}, finish_reason: finish }],
              usage: {
                prompt_tokens: 1,
                completion_tokens: 1,
                total_tokens: 2,
              },
            }) +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    liveCleanup.push(() => mock.stop(true));
    const supervisor = new OpenCodeSupervisor({
      profileDir: join(root, "profile"),
      serverCwd: root,
      idleShutdownMs: 100,
      launchEnv: openCodeLiveLaunchEnv(join(root, "profile")),
      modelsCatalog: OPENCODE_LIVE_MODELS_CATALOG,
      config: openCodeLiveConfig("gate/gate-model", {
        gate: openCodeMockProvider(`http://127.0.0.1:${mock.port}/v1`, {
          modelConfig: { limit: { context: 100000, output: 10000 } },
        }),
      }),
    });
    liveCleanup.push(() =>
      livePhase(`${name} server teardown`, () => supervisor.shutdown()),
    );
    const session = createOpenCodeBackend({ supervisor }).createSession({
      agentId: `opencode-live-${name}-${process.pid}`,
      cwd: root,
      systemPrompt: "Isomux live test.",
      modelFamily: "gate/gate-model",
      effort: "high",
      // The interactive bypass agent may start subagents; the cron one
      // may not (supervisor.ts).
      permissionMode: "bypassPermissions",
      interactive: true,
    });
    cleanup.push(() => session.close());
    const events: NormalizedEvent[] = [];
    void (async () => {
      for await (const event of session.stream()) events.push(event);
    })();
    // What the member sees, in order: the agent's text, each turn's start
    // and end, and the background list (by label; "none" when it empties).
    const shown = () =>
      events.flatMap((event) =>
        event.kind === "assistant_text"
          ? [`text:${event.text}`]
          : event.kind === "turn_started"
            ? ["start"]
            : event.kind === "turn_completed"
              ? [`end:${event.status}`]
              : event.kind === "background_tasks"
                ? [
                    `background:${event.tasks.map((task) => task.label).join(",") || "none"}`,
                  ]
                : [],
      );
    const ends = () =>
      events.filter((event) => event.kind === "turn_completed").length;
    return {
      session,
      seen,
      shown,
      ends,
      events,
      start: `${START} go`,
      next: `NEXT-${name} go`,
    };
  }

  it.skipIf(!LIVE)(
    "shows the agent's answer to a background subagent's result as a turn of its own",
    async () => {
      // The owned turn ends before the child does.
      const h = await liveSubagentSession("subagent", {
        child: 1_500,
        afterTool: 0,
        woken: 0,
      });
      await livePhase("background subagent turn", async () => {
        await h.session.send(h.start);
        const deadline = Date.now() + 30_000;
        while (h.ends() < 2 && Date.now() < deadline) await Bun.sleep(100);
      });
      // The conditions: the real server ran the child, and woke the agent
      // with its result.
      expect(h.seen.child, "the child's model request").toBeGreaterThan(0);
      expect(h.seen.woken, "the woken model request").toBeGreaterThan(0);
      // MUTANT: the transport stops reading at the owned turn's end; no
      // background list; no turn start before the woken turn's output.
      expect(h.shown()).toEqual([
        "background:live helper",
        "text:STARTED-HELPER",
        "end:completed",
        "background:none",
        "start",
        "text:PARENT-WOKE",
        "end:completed",
      ]);
    },
    60_000,
  );

  // Interrupting the agent's session leaves its children running, and a
  // child's end, cancelled or not, wakes the agent's session (2.4.4). A Stop
  // ends the child, and the wake its cancel starts shows no turn.
  it.skipIf(!LIVE)(
    "a Stop during the owned turn ends its background subagent, and no turn follows",
    async () => {
      const h = await liveSubagentSession("subagent-stop", {
        child: 20_000,
        afterTool: 3_000,
        woken: 3_000,
      });
      const shown = h.shown;
      void h.session.send(h.start);
      await livePhase("child starts", async () => {
        const deadline = Date.now() + 20_000;
        while (
          !(h.seen.child > 0 && shown().includes("background:live helper")) &&
          Date.now() < deadline
        )
          await Bun.sleep(50);
      });
      // The condition: the Stop comes while the owned turn and its child run.
      expect(h.seen.child, "the child's model request").toBeGreaterThan(0);
      expect(h.ends(), "the owned turn's end").toBe(0);
      await h.session.abort();
      await livePhase("after the stop", async () => {
        let deadline = Date.now() + 10_000;
        while (!(h.ends() > 0 && h.seen.childCut > 0) && Date.now() < deadline)
          await Bun.sleep(50);
        // The cancel's report wakes the agent's session: long enough for
        // that wake to start and be cut.
        deadline = Date.now() + 6_000;
        while (
          !(h.seen.woken > 0 && h.seen.wokenCut === h.seen.woken) &&
          Date.now() < deadline
        )
          await Bun.sleep(50);
        await Bun.sleep(1_000);
      });
      // MUTANT: the stop does not cancel the child.
      expect(h.seen.childCut, "the child's request cut").toBe(h.seen.child);
      // MUTANT: the cancel's wake is not interrupted.
      expect(h.seen.wokenCut, "woken requests cut").toBe(h.seen.woken);
      // MUTANT: the list empties after the turn's end, so the agent manager
      // waits for a wake that the stop cut.
      expect(shown()).toEqual([
        "background:live helper",
        "background:none",
        "end:interrupted",
      ]);
    },
    60_000,
  );

  // Task d4f350f0: since 2.6.0 a subagent starts subagents of its own by
  // default. Here the child's run ended and its subagent works. The Stop's
  // cancel makes the subagent report to the child, which wakes and reports to
  // the agent, which wakes too: each is cut at its start. The cases without a
  // real server are in nested-subagents.test.ts.
  it.skipIf(!LIVE)(
    "a Stop ends a subagent's own subagent, wakes nobody, and the next message runs",
    async () => {
      const h = await liveSubagentSession(
        "subagent-nested",
        { child: 0, afterTool: 6_000, woken: 3_000, grandchild: 20_000 },
        {
          name: "subagent",
          args: {
            agent: "general",
            description: "live nested helper",
            prompt: GRANDCHILD_TASK,
          },
        },
      );
      void h.session.send(h.start);
      await livePhase("nested subagent starts", async () => {
        const deadline = Date.now() + 20_000;
        while (
          !(
            h.seen.grandchild > 0 &&
            h.shown().at(-1) === "background:live nested helper"
          ) &&
          Date.now() < deadline
        )
          await Bun.sleep(50);
      });
      // The conditions: the child's subagent works, the child is idle, and
      // the agent's own turn is open.
      expect(h.seen.grandchild, "the nested model request").toBeGreaterThan(0);
      expect(h.shown().at(-1)).toBe("background:live nested helper");
      expect(h.ends(), "the owned turn's end").toBe(0);
      const before = h.shown().length;
      await h.session.abort();
      await livePhase("after the stop", async () => {
        const deadline = Date.now() + 10_000;
        while (
          !(h.ends() > 0 && h.seen.grandchildCut > 0) &&
          Date.now() < deadline
        )
          await Bun.sleep(10);
      });
      // At once: the reports are still on their way.
      await h.session.send(h.next);
      await livePhase("next message", async () => {
        const deadline = Date.now() + 20_000;
        while (h.ends() < 2 && Date.now() < deadline) await Bun.sleep(50);
        // Longer than a woken request takes.
        await Bun.sleep(4_000);
      });
      // MUTANT: the Stop reaches the agent's own subagents only.
      expect(h.seen.grandchildCut, "nested requests cut").toBe(
        h.seen.grandchild,
      );
      // MUTANT: only the agent's wakes are cut.
      expect(h.seen.childWokenCut, "woken child's requests cut").toBe(
        h.seen.childWoken,
      );
      // MUTANT: the message's execution is cut as a report's; or a report
      // opens a turn after the Stop.
      expect(h.shown().slice(before)).toEqual([
        "background:none",
        "end:interrupted",
        "text:NEXT-ANSWER",
        "end:completed",
      ]);
    },
    60_000,
  );

  // GitHub #95: a safety refusal inside a subagent. The child reads the cause
  // and goes on, the agent's turn is not cut, and the agent gets the child's
  // result. The refusal is the issue's: a search that reaches the secret
  // store.
  it.skipIf(!LIVE)(
    "a safety refusal in a subagent goes to the subagent, and the agent's turn goes on",
    async () => {
      const command = `grep -r e6b7ba09-marker ${STATE_ROOT}`;
      const refusal = evaluateProposedAction(
        { kind: "shell", command },
        { cwd: STATE_ROOT },
      );
      // The condition: the policy refuses the child's command.
      expect(refusal.decision).toBe("deny");
      const reason = refusal.decision === "deny" ? refusal.reason : "";
      // The agent's request after the subagent call waits, so the child's
      // refusal and its end come while the agent's turn runs: 2.4.4 then
      // hands the child's result to that turn.
      const h = await liveSubagentSession(
        "subagent-refused",
        { child: 0, afterTool: 2_500, woken: 0 },
        { name: "bash", args: { command, description: "search" } },
      );
      await livePhase("refused subagent turn", async () => {
        await h.session.send(h.start);
        const deadline = Date.now() + 30_000;
        while (!(h.ends() > 0 && h.seen.woken > 0) && Date.now() < deadline)
          await Bun.sleep(100);
        // Long enough for a second turn to show.
        await Bun.sleep(1_000);
      });
      // The conditions: the child asked again after its tool, while the
      // agent's turn ran.
      expect(h.seen.childToolResults, "the child's tool results").toHaveLength(
        1,
      );
      expect(h.seen.endsAtChildToolResult, "turn ends at the refusal").toBe(0);
      // MUTANT: the refusal does not carry its reason to the child.
      const told = h.seen.childToolResults[0];
      expect(
        told.includes(reason) ||
          told.includes(JSON.stringify(reason).slice(1, -1)),
        "the child's tool result carries the refusal",
      ).toBe(true);
      // MUTANT: a subagent's failed tool ends the agent's turn.
      expect(h.shown()).toEqual([
        "background:live helper",
        "background:none",
        "text:STARTED-HELPER",
        "text:PARENT-WOKE",
        "end:completed",
      ]);
      expect(h.seen.wokenText, "the woken request").toContain("CHILD-OWN-TEXT");
    },
    60_000,
  );

  // Task bf05ce14: 2.4.4 has no guard of its own against a model that sends
  // a refused call again and again (about 400 requests in 30 s). The safety
  // plugin stops the session that sent it at the third refusal.
  const repeated = (name: string) => {
    const command = `grep -r bf05ce14-marker ${STATE_ROOT}`;
    // The condition: the policy refuses the command.
    expect(
      evaluateProposedAction({ kind: "shell", command }, { cwd: STATE_ROOT })
        .decision,
    ).toBe("deny");
    return { name, args: { command, description: name } };
  };

  it.skipIf(!LIVE)(
    "stops a subagent that repeats a refused call, and the agent's turns go on",
    async () => {
      const h = await liveSubagentSession(
        "subagent-repeat",
        // The child outlives the agent's own turn, so its end wakes the agent
        // for a second one.
        { child: "after the turn", afterTool: 0, woken: 0 },
        repeated("bash"),
        "child",
      );
      await livePhase("repeating subagent", async () => {
        await h.session.send(h.start);
        const deadline = Date.now() + 30_000;
        while (!(h.ends() >= 2 && h.seen.woken > 0) && Date.now() < deadline)
          await Bun.sleep(100);
      });
      const child = h.seen.child;
      // A loop would go on here; a stopped child sends nothing more.
      await livePhase("after the stop", () => Bun.sleep(2_000));
      // The condition: the child got its refusals back and asked again.
      expect(h.seen.childToolResults.length).toBeGreaterThanOrEqual(2);
      // MUTANT: no stop - the child runs about 13 requests a second.
      expect(child, "the child's requests").toBeLessThanOrEqual(
        REPEAT_REFUSAL_LIMIT + 2,
      );
      expect(h.seen.child, "the child's requests after its stop").toBe(child);
      // The agent is not stopped: its owned turn and the turn its child's
      // end wakes both complete.
      // MUTANT: the plugin stops the agent's session, not the child's.
      expect(h.shown().filter((line) => line.startsWith("end:"))).toEqual([
        "end:completed",
        "end:completed",
      ]);
      expect(h.shown()).toContain("text:PARENT-WOKE");
    },
    60_000,
  );

  it.skipIf(!LIVE)(
    "stops the agent's own turn when it repeats a refused call, and the next prompt runs",
    async () => {
      const h = await liveSubagentSession(
        "agent-repeat",
        { child: 0, afterTool: 0, woken: 0 },
        repeated("bash"),
        "agent",
      );
      await livePhase("repeating agent", async () => {
        await h.session.send(h.start);
        const deadline = Date.now() + 30_000;
        while (h.ends() < 1 && Date.now() < deadline) await Bun.sleep(100);
      });
      const requests = h.seen.agentRepeats;
      await livePhase("after the stop", () => Bun.sleep(2_000));
      // MUTANT: no stop - the turn runs until the deadline.
      expect(requests, "the agent's requests").toBeGreaterThanOrEqual(
        REPEAT_REFUSAL_LIMIT,
      );
      expect(requests, "the agent's requests").toBeLessThanOrEqual(
        REPEAT_REFUSAL_LIMIT + 2,
      );
      expect(h.seen.agentRepeats, "requests after the stop").toBe(requests);
      expect(h.shown().filter((line) => line.startsWith("end:"))).toEqual([
        "end:interrupted",
      ]);
      // The member sees why: the last refused card says the session was
      // stopped.
      const cards = h.events.filter(
        (event) => event.kind === "permission_denied",
      );
      expect(cards.length).toBeGreaterThanOrEqual(REPEAT_REFUSAL_LIMIT);
      expect(
        cards.map((card) => JSON.stringify(card).includes(REPEAT_REFUSAL_STOP)),
      ).toEqual(cards.map((_, i) => i === REPEAT_REFUSAL_LIMIT - 1));
      // The session is not left broken.
      await livePhase("next prompt", async () => {
        await h.session.send(h.next);
        const deadline = Date.now() + 20_000;
        while (h.ends() < 2 && Date.now() < deadline) await Bun.sleep(100);
      });
      expect(h.shown().slice(-2)).toEqual([
        "text:NEXT-ANSWER",
        "end:completed",
      ]);
    },
    60_000,
  );

  // Real subprocess contract: run with bun run test:opencode.
  const toolsScenario = (async function* () {
    const root = await mkdtemp(join(tmpdir(), "isomux-opencode-tools-"));
    liveCleanup.push(() => rm(root, { recursive: true, force: true }));
    const toolStarted = Promise.withResolvers<void>();
    const toolStopped = Promise.withResolvers<void>();
    let toolStartObserved = false;
    let toolStopObserved = false;
    const mock = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      // The tool request stays open until the abort event closes it.
      idleTimeout: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/tool-started") {
          toolStartObserved = true;
          toolStarted.resolve();
          return new Promise<Response>((resolve) => {
            request.signal.addEventListener(
              "abort",
              () => {
                toolStopObserved = true;
                toolStopped.resolve();
                resolve(new Response("aborted"));
              },
              { once: true },
            );
            liveCleanup.push(() => resolve(new Response("cleanup")));
          });
        }
        if (url.pathname === "/v1/models")
          return Response.json({
            object: "list",
            data: [{ id: "gate-model", object: "model" }],
          });
        if (url.pathname !== "/v1/chat/completions")
          return new Response("not found", { status: 404 });
        const body = (await request.json()) as {
          messages?: Array<Record<string, unknown>>;
        };
        const messages = body.messages ?? [];
        const lastUserIndex = messages.findLastIndex(
          (message) => message.role === "user",
        );
        const content = messages[lastUserIndex]?.content;
        const prompt = typeof content === "string" ? content : "";
        const hasToolResult = messages
          .slice(lastUserIndex + 1)
          .some((message) => message.role === "tool");
        const stream = new ReadableStream({
          start(controller) {
            const send = (value: unknown) =>
              controller.enqueue(
                `data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`,
              );
            const base = {
              id: "gate",
              object: "chat.completion.chunk",
              created: 1,
              model: "gate-model",
            };
            send({
              ...base,
              choices: [
                { index: 0, delta: { role: "assistant" }, finish_reason: null },
              ],
            });
            if (!hasToolResult) {
              const quote = (value: string) =>
                "'" + value.replaceAll("'", "'\\''") + "'";
              const command = prompt.includes("ABORT")
                ? `${quote(process.execPath)} -e ${quote(`await fetch("http://127.0.0.1:${mock.port}/tool-started")`)}`
                : prompt.includes("CRON")
                  ? "printf cron > gate-cron.txt"
                  : prompt.includes("REPO")
                    ? "pwd > repo-observed.txt"
                    : prompt.includes("FAIL")
                      ? "printf failed-before-exit; exit 7"
                      : prompt.includes("DENY")
                        ? "printf denied > gate-denied.txt"
                        : "printf allowed > gate-allowed.txt";
              const edit = prompt.includes("EDIT");
              const toolName = edit ? "edit" : "shell";
              const toolInput = edit
                ? {
                    path: join(root, "gate-edit.txt"),
                    oldString: "before",
                    newString: "after",
                  }
                : { command };
              send({
                ...base,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_reused",
                          type: "function",
                          function: {
                            name: toolName,
                            arguments: JSON.stringify(toolInput),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              });
              send({
                ...base,
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              });
            } else {
              send({
                ...base,
                choices: [
                  {
                    index: 0,
                    delta: { reasoning_content: "checked tool result" },
                    finish_reason: null,
                  },
                ],
              });
              send({
                ...base,
                choices: [
                  {
                    index: 0,
                    delta: { content: "Recovered after tool." },
                    finish_reason: null,
                  },
                ],
              });
              send({
                ...base,
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              });
            }
            send("[DONE]");
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    liveCleanup.push(() => mock.stop(true));
    liveProviderTargets.set("tools", `http://127.0.0.1:${mock.port}`);
    const supervisor = await liveSupervisor();
    const backend = createOpenCodeBackend({ supervisor });
    const run = async (
      text: string,
      allow: boolean,
      repeats = 1,
      cwd = root,
      permissionMode: CreateSessionOptions["permissionMode"] = "default",
    ) => {
      const session = backend.createSession({
        ...opts,
        cwd,
        modelFamily: "tools/gate-model",
        permissionMode,
      });
      const events: NormalizedEvent[] = [];
      const turnWaiters: Array<() => void> = [];
      const consumer = (async () => {
        for await (const event of session.stream()) {
          events.push(event);
          if (event.kind === "approval_request") {
            expect(event.allowPersistentLabel).toBeUndefined();
            await session.approve(
              event.approvalId,
              allow ? { kind: "allow_once" } : { kind: "deny" },
            );
          }
          if (event.kind === "turn_completed") turnWaiters.shift()?.();
        }
      })();
      for (let index = 0; index < repeats; index++) {
        const done = new Promise<void>((resolve) => turnWaiters.push(resolve));
        await livePhase(`tool reply ${text} ${index + 1}`, async () => {
          await session.send(text);
          await done;
        });
        expect(
          events.filter((event) => event.kind === "turn_completed"),
        ).toHaveLength(index + 1);
      }
      session.close();
      await consumer;
      return events;
    };
    const cronBefore = await supervisor.acquire();
    const cronPid = cronBefore.pid;
    cronBefore.release();
    const abortAtPermission = async () => {
      const session = backend.createSession({
        ...opts,
        cwd: root,
        modelFamily: "tools/gate-model",
      });
      const events: NormalizedEvent[] = [];
      const done = (async () => {
        for await (const event of session.stream()) {
          events.push(event);
          if (event.kind === "approval_request") await session.abort();
          if (event.kind === "turn_completed") return;
        }
      })();
      await session.send("ABORT PERMISSION");
      await done;
      expect(
        events.filter((event) => event.kind === "turn_completed"),
      ).toHaveLength(1);
      session.close();
      return events;
    };
    const abortDuringTool = async () => {
      const session = backend.createSession({
        ...opts,
        cwd: root,
        modelFamily: "tools/gate-model",
      });
      const events: NormalizedEvent[] = [];
      const aborts: Promise<void>[] = [];
      const done = (async () => {
        for await (const event of session.stream()) {
          events.push(event);
          if (event.kind === "approval_request") {
            await session.approve(event.approvalId, { kind: "allow_once" });
          }
          if (event.kind === "turn_completed") return;
        }
      })();
      const abortOnStart = toolStarted.promise.then(async () => {
        expect(
          toolStartObserved,
          "Shell-start HTTP event must precede the abort",
        ).toBe(true);
        aborts.push(session.abort());
        await aborts[0];
      });
      await session.send("ABORT TOOL");
      await abortOnStart;
      await done;
      await toolStopped.promise;
      expect(
        toolStopObserved,
        "Aborting the shell must close its pending HTTP request",
      ).toBe(true);
      if (aborts.length !== 1)
        throw new Error("tool abort did not start exactly once");
      await Promise.all(aborts);
      session.close();
      return events;
    };
    const [allowed, denied, failed, cron] = await Promise.all([
      run("ALLOW", true, 2),
      run("DENY", false),
      run("FAIL", true),
      run("CRON", false, 1, root, "bypassPermissions"),
    ]);
    expect(await Bun.file(join(root, "gate-allowed.txt")).text()).toBe(
      "allowed",
    );
    expect(await Bun.file(join(root, "gate-denied.txt")).exists()).toBe(false);
    expect(
      allowed.filter((event) => event.kind === "approval_request"),
    ).toHaveLength(2);
    expect(allowed.filter((event) => event.kind === "tool_call")).toHaveLength(
      2,
    );
    expect(
      allowed.filter((event) => event.kind === "tool_result"),
    ).toHaveLength(2);
    expect(
      allowed.findLastIndex((event) => event.kind === "tool_result"),
    ).toBeLessThan(
      allowed.findLastIndex((event) => event.kind === "turn_completed"),
    );
    expect(allowed.some((event) => event.kind === "thinking")).toBe(true);
    expect(allowed.at(-1)).toMatchObject({
      kind: "turn_completed",
      status: "completed",
    });
    // The policy allows this write, so OpenCode asks and the member denies.
    // The office policy's own block runs in the safety plugin, before any
    // ask (supervisor.test.ts covers it on a real server).
    expect(
      denied.filter((event) => event.kind === "approval_request"),
    ).toHaveLength(1);
    expect(
      denied
        .filter((event) => event.kind === "tool_result")
        .map((event) => event.kind === "tool_result" && event.isError),
    ).toEqual([true]);
    expect(denied.at(-1)).toMatchObject({
      kind: "turn_completed",
      status: "completed",
    });
    expect(
      failed.some((event) => event.kind === "tool_result" && event.isError),
    ).toBe(true);
    expect(
      failed.some(
        (event) =>
          event.kind === "assistant_text" && event.text.includes("Recovered"),
      ),
    ).toBe(true);
    expect(
      cron.filter((event) => event.kind === "approval_request"),
    ).toHaveLength(0);
    expect(cron.at(-1)).toMatchObject({
      kind: "turn_completed",
      status: "completed",
    });
    expect(await Bun.file(join(root, "gate-cron.txt")).text()).toBe("cron");
    yield; // Permission outcomes are complete.
    await Bun.write(join(root, "gate-edit.txt"), "before\n");
    const edited = await run("EDIT", true);
    const [permissionAbort, toolAbort] = await Promise.all([
      abortAtPermission(),
      abortDuringTool(),
    ]);
    expect(await Bun.file(join(root, "gate-edit.txt")).text()).toBe("after\n");
    expect(
      edited.some(
        (event) => event.kind === "tool_call" && event.name === "edit",
      ),
    ).toBe(true);
    const permissionAbortCompletion = permissionAbort.at(-1);
    // Stop may precede the billed step. Accept only the two observed shapes.
    expect(permissionAbortCompletion).toEqual({
      kind: "turn_completed",
      status: "interrupted",
      ...(permissionAbortCompletion?.kind === "turn_completed" &&
      permissionAbortCompletion?.usage
        ? {
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
            cost: 0,
            costMode: "turn",
            usageId: expect.stringMatching(/^[a-f0-9]{64}$/),
          }
        : {}),
    });
    expect(
      toolAbort.filter((event) => event.kind === "tool_call"),
    ).toHaveLength(1);
    expect(
      toolAbort.filter((event) => event.kind === "tool_result"),
    ).toHaveLength(1);
    const toolAbortCompletion = toolAbort.at(-1);
    // Stop may precede the billed step. Accept only the two observed shapes.
    expect(toolAbortCompletion).toEqual({
      kind: "turn_completed",
      status: "interrupted",
      ...(toolAbortCompletion?.kind === "turn_completed" &&
      toolAbortCompletion?.usage
        ? {
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
            cost: 0,
            costMode: "turn",
            usageId: expect.stringMatching(/^[a-f0-9]{64}$/),
          }
        : {}),
    });
    yield; // Edits and both abort paths are complete.
    const repoA = join(root, "repo-a");
    const repoB = join(root, "repo-b");
    await Promise.all([mkdir(repoA), mkdir(repoB)]);
    await Promise.all([
      run("REPO A", true, 1, repoA),
      run("REPO B", true, 1, repoB),
    ]);
    const cronAfter = await supervisor.acquire();
    expect(cronAfter.pid).toBe(cronPid);
    cronAfter.release();
    expect(
      (await readFile(join(repoA, "repo-observed.txt"), "utf8")).trim(),
    ).toBe(repoA);
    expect(
      (await readFile(join(repoB, "repo-observed.txt"), "utf8")).trim(),
    ).toBe(repoB);
    yield; // Both working directories are verified.
  })();
  let completedToolsSteps = 0;
  const toolsSteps = [
    "runs and denies controlled shell tools through the real OpenCode permission route",
    "edits and aborts running tools through the real OpenCode permission route",
    "routes tools to two working directories through the real OpenCode contract",
  ];
  for (const [index, name] of toolsSteps.entries()) {
    it.skipIf(!LIVE)(
      name,
      async () => {
        expect(
          completedToolsSteps,
          `Requires successful real OpenCode tools step ${index}: ${toolsSteps[index - 1] ?? "initial state"}`,
        ).toBe(index);
        const step = await livePhase(name, () => toolsScenario.next());
        expect(
          step.done,
          `Real OpenCode tools step ${index + 1} did not reach its completion event`,
        ).toBe(false);
        completedToolsSteps++;
      },
      40_000,
    );
  }
});

// Agent steers reach a busy OpenCode session through its inbox, without an
// abort (internal-docs/steer-delivery-design.md §3.5). The transport owns the
// wire behavior (transport.test.ts, "OpenCode 2 native steer"); the live tier
// owns the path through the orchestrator
// (agent-manager.opencode.live.test.ts).
describe("OpenCode session steer", () => {
  it("the OpenCode backend delivers agent steers without aborting", () => {
    // The enqueue path reads this flag; without it every steer still aborts.
    expect(getBackend("opencode").toolBoundaryDelivery).toBe(true);
  });
});
