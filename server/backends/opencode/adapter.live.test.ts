// The OpenCode adapter against the real OpenCode server, with a mock model
// provider. Runs with ISOMUX_TEST_OPENCODE=1.

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { CreateSessionOptions, NormalizedEvent } from "../types.ts";
import { createOpenCodeBackend } from "./adapter.ts";
import { folderPath } from "./catalog.ts";
import { OpenCodeSupervisor } from "./supervisor.ts";
import { STATE_ROOT } from "../../config.ts";
import { evaluateProposedAction } from "../../safety-policy.ts";
import {
  REPEAT_REFUSAL_LIMIT,
  REPEAT_REFUSAL_STOP,
} from "../../repeat-refusal.ts";
import {
  livePhase,
  openCodeLiveConfig,
  OPENCODE_LIVE_MODELS_CATALOG,
  openCodeLiveLaunchEnv,
  openCodeMockProvider,
} from "../../test-support/opencode-live-config.ts";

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
describe("OpenCode pinned transport", () => {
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
  // The interrupt of the woken child is held back, so its report always comes
  // after the next message was sent (task f27bf552).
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
      // The Stop's interrupts, by session: the agent's own, then the child's.
      const interrupted: string[] = [];
      let sentAt = 0;
      let heldUntil = 0;
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
        const session = /\/session\/([^/]+)\/interrupt$/.exec(
          String(input),
        )?.[1];
        if (session && !interrupted.includes(session)) {
          interrupted.push(session);
          if (interrupted.length === 2) {
            const deadline = Date.now() + 10_000;
            while (sentAt === 0 && Date.now() < deadline) await Bun.sleep(5);
            await Bun.sleep(300);
            heldUntil = Date.now();
          }
        }
        return realFetch(input, init);
      }) as typeof fetch;
      liveCleanup.push(() => void (globalThis.fetch = realFetch));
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
      sentAt = Date.now();
      await h.session.send(h.next);
      await livePhase("next message", async () => {
        const deadline = Date.now() + 20_000;
        while (h.ends() < 2 && Date.now() < deadline) await Bun.sleep(50);
        // Longer than a woken request takes.
        await Bun.sleep(4_000);
      });
      // The condition: the child's interrupt went out after the message.
      expect(heldUntil, "the held interrupt").toBeGreaterThan(sentAt);
      // MUTANT: the Stop reaches the agent's own subagents only.
      expect(h.seen.grandchildCut, "nested requests cut").toBe(
        h.seen.grandchild,
      );
      // MUTANT: only the agent's wakes are cut.
      expect(h.seen.childWokenCut, "woken child's requests cut").toBe(
        h.seen.childWoken,
      );
      // MUTANT: the message's execution is cut as a report's; or the message
      // does not wait for the child's report, which then wakes the agent.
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
    // ask (supervisor-safety.test.ts covers it on a real server).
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
