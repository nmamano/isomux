import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getBackend } from "../index.ts";
import type { CreateSessionOptions } from "../types.ts";
import {
  buildOpenCodePromptParts,
  createOpenCodeBackend,
  OPENCODE_ONE_SHOT_DIR,
} from "./adapter.ts";
import { OpenCodeFreeLimitError } from "./errors.ts";
import { OneShotUsageLimitError } from "../one-shot-errors.ts";
import { OPENCODE_EVENT_STREAM_DEADLINE_MS } from "./catalog.ts";
import {
  OPENCODE_AUTH_FAILURE,
  openCodeModelUnavailableFailure,
} from "./transport-failures.ts";
import { STATE_ROOT } from "../../config.ts";
import { parseProcessMarker, PROCESS_MARKER_ENV } from "../../process-guard.ts";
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
import { removeStateDir } from "../../test-support/temp-state.ts";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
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

  it("keeps the break between the text parts of a one-shot reply", async () => {
    // Two parts in one message, then one in the message after it.
    const harness = oneShotHarness(
      [
        oneShotTurn([
          oneShot.stepStarted("msg_one"),
          oneShot.textDelta("msg_one", "# Heading", 0),
          oneShot.textEnded("msg_one", "# Heading", 0),
          oneShot.textDelta("msg_one", "First paragraph.", 1),
          oneShot.textEnded("msg_one", "First paragraph.", 1),
          oneShot.stepEnded("msg_one"),
          oneShot.stepStarted("msg_two"),
          oneShot.textDelta("msg_two", "Second ", 0),
          oneShot.textDelta("msg_two", "paragraph.", 0),
          oneShot.textEnded("msg_two", "Second paragraph.", 0),
          oneShot.stepEnded("msg_two"),
          oneShot.succeeded(),
        ]),
      ],
      2_000,
    );
    expect(
      await harness.backend.oneShotPrompt("summarize", {
        modelFamily: "gate/free",
      }),
    ).toBe("# Heading\n\nFirst paragraph.\n\nSecond paragraph.");
  });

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

    // Task 48109646: a turn stopped or closed before its prompt goes out was
    // reported as taken, and nobody sent it again. MUTANT for the early
    // close: the receipt read from the state of the turn before.
    for (const [end, when] of [
      ["abort", "before the prompt"],
      ["close", "before the prompt"],
      ["close", "before the turn begins"],
    ] as const) {
      it(`says the input was not taken after ${end}() ${when}`, async () => {
        let hold = false;
        let held = false;
        let answer = () => {};
        const { fake, session } = settleHarness([], {
          pendingInputs: false,
          turns: [oneShotTurn([oneShot.succeeded()])],
          override: (route) => {
            if (route !== "model.select" || !hold) return undefined;
            held = true;
            return new Promise<Response>((resolve) => {
              answer = () => resolve(new Response(null, { status: 204 }));
            });
          },
        });
        expect(await session.send("taken")).toEqual({ inputId: fake.input(1) });
        expect((await untilCompleted(session))?.status).toBe("completed");
        hold = true;
        const second = session.send("cut");
        if (when === "before the prompt") while (!held) await Bun.sleep(2);
        const ended = session[end]();
        answer();
        await ended;
        expect(await second).toEqual({ taken: false });
        expect(fake.prompts()).toBe(1);
      });
    }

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
  // Task b353f52a: no reset ends it, so the topic and summary do not wait for
  // one, and the error says what OpenCode said.
  it("rejects a one-shot refused for a key with no plan or no balance with OpenCode's words, not as a usage limit", async () => {
    for (const [provider, error] of [
      [
        "opencode",
        { type: "provider.quota", status: 402, message: "Balance is empty." },
      ],
      [
        "opencode-go",
        { type: "provider.go-access", status: 403, message: "Go has ended." },
      ],
    ] as const) {
      const harness = oneShotHarness(
        [oneShotTurn([oneShot.failed(error)])],
        2_000,
        {
          models: () => [
            modelRow(provider, "paid", {
              cost: [{ input: 1, output: 1, cache: { read: 0, write: 0 } }],
            }),
          ],
        },
      );
      const failed = await rejected(
        harness.backend.oneShotPrompt("label", {
          cwd: "/tmp",
          modelFamily: `${provider}/paid`,
          systemPrompt: "label only",
        }),
      );
      expect(failed.message).toContain(error.message);
      expect(failed instanceof OneShotUsageLimitError).toBe(false);
    }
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
    const firstEnv = { MEMBER_VARIABLE: "first" };
    const first = backend.createSession({
      ...opts,
      modelFamily: "alpha/model-one",
      env: firstEnv,
    });
    firstEnv.MEMBER_VARIABLE = "changed after the start";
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
    // Each also names its own session to the process guard.
    const environments = bySession("PUT", /\/environment$/).map(
      ([session, body]) => {
        const { [PROCESS_MARKER_ENV]: marker, ...variables } = (
          body as { variables: Record<string, string> }
        ).variables;
        return { sent: [session, { variables }], marker };
      },
    );
    const markers = environments.map(({ marker }) => marker);
    expect(new Set(markers).size).toBe(4);
    expect(markers.map((marker) => parseProcessMarker(marker))).toEqual(
      markers.map(() => ({
        office: expect.any(String),
        kind: "session",
        owner: opts.agentId,
      })),
    );
    expect(environments.map((e) => e.sent)).toEqual([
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
});

// Agent steers reach a busy OpenCode session through its inbox, without an
// abort (internal-docs/steer-delivery-design.md §3.5). The transport owns the
// wire behavior (transport-steer.test.ts); the live tier
// owns the path through the orchestrator
// (agent-manager.opencode.live.test.ts).
describe("OpenCode session steer", () => {
  it("the OpenCode backend delivers agent steers without aborting", () => {
    // The enqueue path reads this flag; without it every steer still aborts.
    expect(getBackend("opencode").toolBoundaryDelivery).toBe(true);
  });
});
