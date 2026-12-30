// The supervisors, mock providers and scratch folders of the OpenCode
// supervisor tests (supervisor*.test.ts). Each test file passes
// stopSupervisors to its own afterEach.

import { spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localAgentHost, setOfficeAgentHost } from "../../agent-host.ts";
import { OpenCodeSupervisor, openCodeDefaultConfig } from "./supervisor.ts";
import type { OpenCodeServerHealth } from "./server-health.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";

// Opt-in live tier (bun run test:opencode), same switch as adapter.live.test.ts.
export const LIVE = process.env.ISOMUX_TEST_OPENCODE === "1";

// The runner's env is the base of the launch env, and a Gemini name there
// adds a google layer to the config. Blank reads as unset.
export const NO_GEMINI = {
  GEMINI_API_KEY: "",
  GOOGLE_GENERATIVE_AI_API_KEY: "",
};

export const supervisors: OpenCodeSupervisor[] = [];
export const scratch: string[] = [];
export const mocks: ReturnType<typeof Bun.serve>[] = [];

// Each test file passes this to its own afterEach.
export async function stopSupervisors(): Promise<void> {
  await Promise.all(
    supervisors.splice(0).map((supervisor) => supervisor.shutdown()),
  );
  for (const mock of mocks.splice(0)) await mock.stop(true);
  await Promise.all(
    scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
}

export async function root(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "isomux-opencode-supervisor-"));
  scratch.push(path);
  return path;
}

// A start that must fail: its error, and the service log's lines about it.
export async function failedStart(start: () => Promise<unknown>) {
  const logged: Record<string, unknown>[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args) => {
    if (args[0] !== "[opencode]") return;
    const line = JSON.parse(String(args[1])) as Record<string, unknown>;
    if (line.event === "server_start_failed") logged.push(line);
  });
  try {
    await start();
  } catch (error) {
    return { error, message: (error as Error).message, logged };
  } finally {
    spy.mockRestore();
  }
  throw new Error("the start did not fail");
}

export function mockProvider(delayMs = 0) {
  const mock = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/v1/models") {
        return Response.json({
          object: "list",
          data: [{ id: "gate-model", object: "model" }],
        });
      }
      if (url.pathname !== "/v1/chat/completions")
        return new Response("not found", { status: 404 });
      if (delayMs) await Bun.sleep(delayMs);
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
  mocks.push(mock);
  return mock;
}

export function gateConfig(
  mock: ReturnType<typeof Bun.serve>,
): Record<string, unknown> {
  // The 2.1.4 provider shape the gate probes used (2026-10-25).
  return {
    ...openCodeDefaultConfig(),
    model: "gate/gate-model",
    providers: {
      gate: {
        name: "Gate mock",
        env: [],
        package: "@opencode/ai/providers/openai-compatible",
        settings: {
          apiKey: "test-only",
          baseURL: `http://127.0.0.1:${mock.port}/v1`,
        },
        models: { "gate-model": { name: "Gate model" } },
      },
    },
  };
}

export function makeSupervisor(
  path: string,
  config?: Record<string, unknown>,
  idleShutdownMs = 1000,
  launchEnv: Record<string, string | undefined> = {},
  binary?: string,
  stopGraceMsForTests?: number,
) {
  const supervisor = new OpenCodeSupervisor({
    profileDir: join(path, "profile"),
    serverCwd: path,
    config,
    idleShutdownMs,
    stopGraceMsForTests,
    // Never the OS user's real OpenCode folder: the start makes this one.
    launchEnv: {
      OPENCODE_CONFIG_DIR: join(path, "member-opencode"),
      ...NO_GEMINI,
      ...launchEnv,
    },
    binary,
  });
  supervisors.push(supervisor);
  return supervisor;
}

// A long turn, an env change, and a server the next turn may replace.
export async function pendingReplacement(
  path: string,
  options: {
    providerDelayMs?: number;
    turnHealthCheck?: () => Promise<OpenCodeServerHealth>;
    ensureServerSink?: () => void;
  } = {},
) {
  const { binary } = await makeHealthOnlyBinary(path, options.providerDelayMs);
  const memberDir = join(path, "member-opencode");
  const supervisor = new OpenCodeSupervisor({
    profileDir: join(path, "profile"),
    serverCwd: path,
    config: { share: "disabled" },
    idleShutdownMs: 1000,
    launchEnv: { OPENCODE_CONFIG_DIR: memberDir },
    binary,
    ...(options.turnHealthCheck
      ? { turnHealthCheck: options.turnHealthCheck }
      : {}),
    ...(options.ensureServerSink
      ? { ensureServerSink: options.ensureServerSink }
      : {}),
  });
  supervisors.push(supervisor);
  const long = await supervisor.acquire();
  await long.beginTurn();
  supervisor.updateLaunchEnvironment(
    { OPENCODE_CONFIG_DIR: memberDir, S4_ENV_CANARY: "after" },
    "revision-after",
  );
  return { supervisor, long, priorPid: long.pid };
}

// Holds each server start or stop at the agent host while its kind is
// held, until the test opens it, and can fail every start. The caller
// restores localAgentHost.
export function gateServerRuns() {
  type Kind = "start" | "stop";
  const held: Record<Kind, boolean> = { start: false, stop: false };
  const waiting: Record<Kind, (() => void)[]> = { start: [], stop: [] };
  const finished: Record<Kind, number> = { start: 0, stop: 0 };
  let failStarts = false;
  let failStops = false;
  setOfficeAgentHost({
    ...localAgentHost,
    run: async (argv, options) => {
      const kind: Kind =
        options?.env?.OPENCODE_SERVER_ACTION === "stop" ? "stop" : "start";
      if (kind === "start" && failStarts)
        return {
          exitCode: 1,
          stdout: JSON.stringify({ failure: "test start failure" }),
          stderr: "",
        };
      if (kind === "stop" && failStops) throw new Error("test stop failure");
      if (held[kind])
        await new Promise<void>((resolve) => waiting[kind].push(resolve));
      try {
        return await localAgentHost.run(argv, options);
      } finally {
        finished[kind]++;
      }
    },
  });
  return {
    hold(kind: Kind) {
      held[kind] = true;
    },
    async waiting(kind: Kind) {
      while (waiting[kind].length < 1) await Bun.sleep(5);
    },
    open(kind: Kind) {
      held[kind] = false;
      for (const run of waiting[kind].splice(0)) run();
    },
    finished: (kind: Kind) => finished[kind],
    failStarts() {
      failStarts = true;
    },
    failStops() {
      failStops = true;
    },
  };
}

export interface ProviderToolCall {
  name: string;
  args: Record<string, unknown>;
}

// A provider that answers when released, or calls a tool once: bash with a
// command, a given call, or the call the request's system messages select.
export function heldProvider(
  toolCommand?: string,
  toolCall?:
    ProviderToolCall | ((system: string) => ProviderToolCall | undefined),
) {
  const fixed =
    typeof toolCall === "function"
      ? undefined
      : (toolCall ??
        (toolCommand
          ? {
              name: "shell",
              args: { command: toolCommand },
            }
          : undefined));
  const held = toolCall === undefined && toolCommand === undefined;
  const release = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  let prompts = 0;
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: "held",
      object: "chat.completion.chunk",
      created: 1,
      model: "gate-model",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  const sse = (body: string) =>
    new Response(body, { headers: { "content-type": "text/event-stream" } });
  const mock = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/chat/completions"))
        return Response.json({ object: "list", data: [] });
      const body = (await request.json()) as { messages: { role: string }[] };
      const call =
        typeof toolCall === "function"
          ? toolCall(
              JSON.stringify(body.messages.filter((m) => m.role === "system")),
            )
          : fixed;
      if (call && !body.messages.some((m) => m.role === "tool"))
        return sse(
          chunk(
            {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_silent",
                  type: "function",
                  function: {
                    name: call.name,
                    arguments: JSON.stringify(call.args),
                  },
                },
              ],
            },
            null,
          ) +
            chunk({}, "tool_calls") +
            "data: [DONE]\n\n",
        );
      prompts++;
      requested.resolve();
      if (held) await release.promise;
      return sse(
        chunk({ role: "assistant", content: "held reply" }, null) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
      );
    },
  });
  mocks.push(mock);
  return {
    mock,
    requested: () => requested.promise,
    prompts: () => prompts,
    release: () => release.resolve(),
  };
}

export function within<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | string> {
  return Promise.race([
    promise,
    Bun.sleep(ms).then(() => `still pending at ${ms / 1000} s`),
  ]);
}
